import type { WebApiV2 } from "@/lib/api/v2/contract";
import type { CabinetApi } from "@/lib/api/v2/cabinet";
import { isWebApiError, WebApiError } from "@/lib/api/v2/errors";
import type { SubmitScenario } from "@/lib/api/v2/fixture-client";
import { selectPendingRequestStore, type PendingStoreSelection } from "@/lib/api/v2/pending-store";
import {
  presentError,
  presentExecution,
  presentProjectBrand,
  presentResultError,
  presentSnapshot,
  presentThreadMessage,
  presentThreadSummary,
  presentWorkspaceProject,
  type BrandContextView,
  type ExecutionView,
  type ThreadMessageView,
  type ThreadSummaryView,
  type WorkspaceProjectView,
} from "@/lib/api/v2/presenters";
import {
  LocalSubmitGuardError,
  PendingStoreError,
  PollLimitReachedError,
  RecoveryNotPermittedError,
  RequestCoordinator,
  isLateReply,
  waitingForCapacity,
  type PendingRequestStatus,
  type RequestOutcome,
  type Sleep,
  type ThreadLock,
} from "@/lib/api/v2/requests";
import type { BusinessContext, MessageResult, SubmittedInput, Thread } from "@/lib/api/v2/types";

/**
 * AI Workspace controller (F2): the ONLY place where the Workspace talks to Web API v2.
 *
 * - Reads (`listOrganizations`, `listProjects`, `listThreads`, `getThread`, `listThreadMessages`,
 *   `getMessageResult`) go to the injected `WebApiV2` (fixture transport in the app).
 * - Everything that can start, continue or recover AI work goes through `RequestCoordinator` — submit, clarify,
 *   same-key resubmit, acknowledged new request, recovery by key, `in_flight` reconciliation and polling.
 *   This module never calls `submitMessage` / `getRequestByKey` itself (source-policy test).
 * - State handed to React is view models from `lib/api/v2/presenters.ts`; DTOs stay private here.
 *
 * Framework-agnostic (subscribe / getSnapshot) so it is testable without React and survives page navigation.
 */

export type LoadStatus = "idle" | "loading" | "ready" | "error";

export interface RequestErrorView {
  text: string;
  code: string | null;
  status: number | null;
  requestId: string | null;
  retryAfterSeconds: number | null;
  resetsAt: string | null;
}

export type RequestPhase =
  /** Nothing in progress in this tab. */
  | "idle"
  /** POST (or recovery read after it) in progress. */
  | "submitting"
  | "checking"
  /** Server reported `pending`/`running`; following it by reading. */
  | "waiting"
  /** Last request reached a durable server state (`execution` says which). */
  | "settled"
  /** POST outcome unknown and recovery did not establish a state. The thread is fenced. */
  | "unknown"
  /** The server rejected the attempt before admission (409/403/422/429…). Nothing was admitted. */
  | "rejected"
  /** Refused locally (double click, unresolved request, request in flight, storage unavailable). Nothing sent. */
  | "refused";

export interface ThreadRequestView {
  phase: RequestPhase;
  /** Server-reported state of the thread's latest request (verbatim via presenter). */
  execution: ExecutionView | null;
  /** A polling loop is active for this thread (only the open thread polls). */
  polling: boolean;
  /** The user stopped waiting. The server request was NOT cancelled. */
  stoppedWaiting: boolean;
  unknown: { reason: "status_unavailable" | "no_visible_record"; text: string } | null;
  error: RequestErrorView | null;
  /** Local refusal reason. */
  refusal: { reason: LocalSubmitGuardError["reason"] | "store_unavailable" | "not_permitted"; text: string } | null;
  /** Keys still fencing this thread locally (diagnostics only; never shown as content). */
  fencedKeys: { requestKey: string; revision: number; status: PendingRequestStatus }[];
  /** The user's own text of the latest unconfirmed request (from the stored, immutable payload). */
  pendingMessage: string | null;
}

export interface ThreadDetailView {
  status: "loading" | "ready" | "error" | "not_found";
  paginationDenied?: boolean;
  messages: ThreadMessageView[];
  previousBeforeSeq: number | null;
  olderStatus: "idle" | "loading" | "error";
  request: ThreadRequestView;
  /**
   * Set on a thread created by an explicit restart while the earlier request was still pending/running in another
   * thread. That earlier request is NOT superseded or cancelled: it stays fenced and recoverable in its own thread.
   */
  restartedFrom?: { threadId: string; title: string } | null;
}

/**
 * One project read by id (`getProject` + `getProjectBrand`) for the project page. Read-only: Web API v2 has no
 * project/brand writes in `WebApiV2` yet. `not_found` covers unknown ids, other organizations' projects and legacy
 * demo ids alike (tenant `404`s are indistinguishable by contract).
 */
export interface ProjectDetailView {
  status: "loading" | "ready" | "not_found" | "error";
  project: WorkspaceProjectView | null;
  brand: BrandContextView | null;
  /** The brand read failed while the project itself was readable (brand context shown from the project copy). */
  brandError: boolean;
}

export interface WorkspaceV2State {
  status: LoadStatus;
  /** Where pending requests live. `transient` in the public preview (no verified user). */
  storeKind: PendingStoreSelection["kind"];
  orgId: string | null;
  projects: WorkspaceProjectView[];
  threads: ThreadSummaryView[];
  details: Readonly<Record<string, ThreadDetailView>>;
  /** Project pages read by id this session (read-only). */
  projectDetails: Readonly<Record<string, ProjectDetailView>>;
  /** A thread is being created (double-click guard for "send" on a new conversation). */
  creating: boolean;
  createError: RequestErrorView | null;
}

export interface WorkspaceV2Simulation {
  /** Fixture-only: how the simulated server answers the next new request of a thread. */
  setThreadScenario(threadId: string, scenario: SubmitScenario): void;
}

export interface WorkspaceV2ControllerOptions {
  api: WebApiV2;
  threadManagement?: Pick<CabinetApi, "renameThread" | "removeThread" | "cancelPendingMessage">;
  organizationId?: string;
  /** Defaults to the transient (memory) store: there is no verified principal before real sessions exist. */
  pendingStore?: PendingStoreSelection;
  simulation?: WorkspaceV2Simulation | null;
  sleep?: Sleep;
  threadLock?: ThreadLock;
  /** Idempotency keys for `createThread`. */
  newId?: () => string;
}

const EMPTY_REQUEST: ThreadRequestView = {
  phase: "idle",
  execution: null,
  polling: false,
  stoppedWaiting: false,
  unknown: null,
  error: null,
  refusal: null,
  fencedKeys: [],
  pendingMessage: null,
};

export const SUBMISSION_UNAVAILABLE = "Отправка запросов сейчас недоступна.";

const GUARD_TEXT: Record<LocalSubmitGuardError["reason"], string> = {
  stale_draft: "Черновик уже изменён в другой вкладке. Откройте диалог заново и проверьте историю.",
  submission_in_progress: "Запрос уже отправляется. Повторное нажатие ничего не отправит.",
  request_in_flight: "В этом диалоге уже выполняется запрос. Дождитесь результата.",
  unresolved_request:
    "Исход предыдущего запроса в этом диалоге не подтверждён. Проверьте статус. Повторной отправки не будет.",
};
const STORE_TEXT: Record<PendingStoreError["reason"], string> = {
  write_failed: "Не удалось надёжно сохранить запрос перед отправкой, поэтому он не отправлен.",
  read_failed:
    "Не удалось прочитать сохранённые в этом браузере запросы (в том числе из других вкладок). Ничего не отправлено: новые запросы заблокированы, пока проверка не пройдёт.",
};
const STORE_READ_REFUSAL = { reason: "store_unavailable" as const, text: STORE_TEXT.read_failed };
const UNKNOWN_TEXT: Record<"status_unavailable" | "no_visible_record", string> = {
  status_unavailable:
    "Ответ на запрос потерян, а статус пока прочитать не удалось. Запрос не отправляется повторно — проверьте статус позже.",
  no_visible_record:
    "Сервис не нашёл запись об этом запросе. Это не доказывает, что генерация не запускалась, поэтому запрос не отправляется повторно.",
};

function errorView(error: WebApiError): RequestErrorView {
  return { ...presentError(error), code: error.code, status: error.status };
}

function toWebApiError(error: unknown): WebApiError | null {
  return isWebApiError(error) ? error : null;
}

function defaultNewId(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  throw new Error("crypto.randomUUID is required");
}

export class WorkspaceV2Controller {
  readonly coordinator: RequestCoordinator;
  private state: WorkspaceV2State;
  private readonly listeners = new Set<() => void>();
  private readonly api: WebApiV2;
  private readonly threadManagement: WorkspaceV2ControllerOptions["threadManagement"];
  private readonly organizationId?: string;
  private readonly simulation: WorkspaceV2Simulation | null;
  private readonly newId: () => string;
  /** Latest server answer per thread (DTO, private): needed to clarify / resubmit / start over. */
  private readonly refusedDrafts = new Map<string, { text: string; image: boolean; rejectedKey?: string; draftRevision?: string; memoryOnly: boolean }>();
  private readonly latest = new Map<string, MessageResult>();
  /** Thread DTOs (private). */
  private readonly threadDtos = new Map<string, Thread>();
  private readonly polls = new Map<string, AbortController>();
  private readonly loads = new Map<string, AbortController>();
  private readonly olderLoads = new Map<string, AbortController>();
  private readonly projectLoads = new Map<string, Promise<void>>();
  private openThreadId: string | null = null;
  private startPromise: Promise<void> | null = null;
  private disposed = false;

  constructor(options: WorkspaceV2ControllerOptions) {
    this.api = options.api;
    this.threadManagement = options.threadManagement;
    this.organizationId = options.organizationId;
    this.simulation = options.simulation ?? null;
    this.newId = options.newId ?? defaultNewId;
    this.coordinator = new RequestCoordinator(options.api, {
      store: options.pendingStore?.store,
      sleep: options.sleep,
      threadLock: options.threadLock,
    });
    this.state = {
      status: "idle",
      storeKind: options.pendingStore?.kind ?? "transient",
      orgId: null,
      projects: [],
      threads: [],
      details: {},
      projectDetails: {},
      creating: false,
      createError: null,
    };
  }

  /* ---------------- external store ---------------- */

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): WorkspaceV2State => this.state;

  private set(patch: Partial<WorkspaceV2State> | ((s: WorkspaceV2State) => Partial<WorkspaceV2State>)) {
    if (this.disposed) return;
    const next = typeof patch === "function" ? patch(this.state) : patch;
    this.state = { ...this.state, ...next };
    this.listeners.forEach((l) => l());
  }

  private setDetail(threadId: string, fn: (d: ThreadDetailView) => Partial<ThreadDetailView>) {
    this.set((s) => {
      const current = s.details[threadId] ?? {
        status: "loading" as const, messages: [], previousBeforeSeq: null, olderStatus: "idle" as const, request: EMPTY_REQUEST,
      };
      return { details: { ...s.details, [threadId]: { ...current, ...fn(current) } } };
    });
  }

  private setRequest(threadId: string, patch: Partial<ThreadRequestView>) {
    const fenced = this.coordinator.unresolvedRequests(threadId);
    const fencedKeys = fenced.map((r) => ({ requestKey: r.requestKey, revision: r.revision, status: r.status }));
    const pendingMessage = this.latestFencedInput(threadId)?.message ?? null;
    this.setDetail(threadId, (d) => ({ request: { ...d.request, ...patch, fencedKeys, pendingMessage } }));
  }

  /** The stored (frozen) input of the most recent fencing request, without key/revision. */
  private latestFencedInput(threadId: string): SubmittedInput | null {
    const records = this.coordinator
      .unresolvedRequests(threadId)
      .filter((r) => !r.payloadUnavailable)
      .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
    const last = records.at(-1);
    if (!last) return null;
    const { request_key: _k, revision: _r, ...input } = structuredClone(last.payload) as SubmittedInput & { request_key?: string; revision?: number };
    return input;
  }

  /* ---------------- projects & threads ---------------- */

  /** Loads organizations → projects → thread summaries once. Message history is NOT loaded here. */
  start(): Promise<void> {
    this.startPromise ??= this.load();
    return this.startPromise;
  }

  reload(): Promise<void> {
    this.startPromise = this.load();
    return this.startPromise;
  }

  private async load() {
    this.set({ status: "loading" });
    try {
      const orgs = await this.api.listOrganizations();
      const orgId = this.organizationId ?? orgs.items[0]?.organization.id ?? null;
      if (!orgId) {
        this.set({ status: "ready", orgId: null, projects: [], threads: [] });
        return;
      }
      if (!orgs.items.some(({ organization }) => organization.id === orgId)) throw new Error("Organization unavailable");
      const projects = await collectPages((cursor) => this.api.listProjects(orgId, cursor ? { cursor } : undefined));
      const lists = await Promise.all(projects.map((p) => collectPages((cursor) => this.api.listThreads(p.id, cursor ? { cursor } : undefined))));
      const threads = lists.flat();
      threads.forEach((t) => this.threadDtos.set(t.id, t));
      this.set({
        status: "ready",
        orgId,
        projects: projects.map(presentWorkspaceProject),
        threads: threads.map(presentThreadSummary).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      });
    } catch {
      this.set({ status: "error" });
    }
  }

  /**
   * Reads one project and its brand context (read-only, `getProject` + `getProjectBrand`) for the project page.
   * Never writes and never touches requests or threads. Concurrent calls for the same id share one read.
   */
  loadProject(projectId: string): Promise<void> {
    const running = this.projectLoads.get(projectId);
    if (running) return running;
    const known = this.state.projectDetails[projectId];
    if (!known || known.status !== "ready") this.setProjectDetail(projectId, { status: "loading", project: known?.project ?? null, brand: known?.brand ?? null, brandError: false });
    const task = (async () => {
      try {
        const dto = await this.api.getProject(projectId);
        const project = presentWorkspaceProject(dto);
        let brand: BrandContextView | null = null;
        let brandError = false;
        try {
          brand = presentProjectBrand(await this.api.getProjectBrand(projectId));
        } catch (error) {
          if (toWebApiError(error)?.status === 404) {
            this.setProjectDetail(projectId, { status: "not_found", project: null, brand: null, brandError: false });
            return;
          }
          brandError = true;
        }
        this.setProjectDetail(projectId, { status: "ready", project, brand, brandError });
      } catch (error) {
        const err = toWebApiError(error);
        this.setProjectDetail(projectId, { status: err?.status === 404 ? "not_found" : "error", project: null, brand: null, brandError: false });
      } finally {
        this.projectLoads.delete(projectId);
      }
    })();
    this.projectLoads.set(projectId, task);
    return task;
  }

  private setProjectDetail(projectId: string, view: ProjectDetailView) {
    this.set((s) => ({ projectDetails: { ...s.projectDetails, [projectId]: view } }));
  }

  projectById(projectId: string | null | undefined): WorkspaceProjectView | null {
    if (!projectId) return null;
    return this.state.projects.find((p) => p.project.id === projectId) ?? null;
  }

  private upsertSummary(dto: Thread) {
    this.threadDtos.set(dto.id, dto);
    const view = presentThreadSummary(dto);
    this.set((s) => ({
      threads: [view, ...s.threads.filter((t) => t.id !== dto.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    }));
  }

  async renameThread(threadId: string, title: string) {
    if (!this.threadManagement) throw new Error("Thread management unavailable");
    const updated = await this.threadManagement.renameThread(threadId, { title });
    if (!this.disposed) this.upsertSummary(updated);
  }

  async removeThread(threadId: string) {
    if (!this.threadManagement) throw new Error("Thread management unavailable");
    await this.threadManagement.removeThread(threadId);
    if (this.disposed) return;
    if (threadId === this.openThreadId) this.closeThread();
    this.refusedDrafts.delete(threadId);
    this.latest.delete(threadId);
    this.threadDtos.delete(threadId);
    this.set((state) => {
      const { [threadId]: _removed, ...details } = state.details;
      return { threads: state.threads.filter((thread) => thread.id !== threadId), details };
    });
  }

  /**
   * Opens a thread: loads its history (lazily, on open) and reconciles its request state READ-ONLY
   * (`in_flight`, latest request, local unresolved records). Only the open thread polls.
   */
  async openThread(threadId: string): Promise<void> {
    if (this.openThreadId !== threadId) this.closeThread();
    this.openThreadId = threadId;
    this.stopOlderLoad(threadId);
    this.loads.get(threadId)?.abort();
    const ctrl = new AbortController();
    this.loads.set(threadId, ctrl);
    const signal = ctrl.signal;
    const known = this.state.details[threadId];
    if (!known || known.status !== "ready") this.setDetail(threadId, () => ({ status: "loading" }));
    try {
      const thread = await this.api.getThread(threadId, { signal });
      if (signal.aborted) return;
      this.upsertSummary(thread);
      const page = await this.api.listThreadMessages(threadId, undefined, { signal });
      if (signal.aborted) return;
      const messages = page.items.map(presentThreadMessage);
      this.setDetail(threadId, (d) => {
        const firstSeq = messages[0]?.seq;
        const overlaps = firstSeq !== undefined && d.messages.some((m) => m.seq === firstSeq);
        const newer = d.messages.filter((m) => m.seq > (messages.at(-1)?.seq ?? 0));
        return {
          status: "ready",
            paginationDenied: false,
          messages: mergeMessages(overlaps ? d.messages : newer, messages),
          previousBeforeSeq: overlaps ? d.previousBeforeSeq : page.prev_before_seq,
        };
      });
      const latestUser = [...page.items].reverse().find((m) => m.role === "user");
      // The active submission/poll owns its state, including the pending Retry-After window.
      if (this.polls.has(threadId) || this.coordinator.isSubmitting(threadId)) return;
      // A reopened thread may have no local fence (e.g. after login). Wait for its receipt.
      // An empty history can also follow a definitive pre-admission rejection.
      if (thread.in_flight || latestUser) this.setRequest(threadId, { phase: "checking" });
      const report = await this.coordinator.reconcileThread(thread, { latestMessageId: latestUser?.id ?? null, signal });
      if (signal.aborted) return;
      for (const outcome of report.recovered) this.applyOutcome(threadId, outcome);
      if (report.latest) this.applyResult(threadId, report.latest, { fromReconcile: true });
      else this.setRequest(threadId, {});
      // Local records could not be re-read: the thread stays blocked for new requests until a re-check succeeds.
      if (report.storeUnavailable) this.setRequest(threadId, { refusal: STORE_READ_REFUSAL });
      if (!report.latest && !this.coordinator.isSubmitting(threadId) &&
          (report.fenced.length || ((thread.in_flight || latestUser) && !report.recovered.some(r => r.kind === "state")))) {
        this.setRequest(threadId, { phase: "unknown", unknown: this.state.details[threadId]?.request.unknown ?? { reason: "status_unavailable", text: UNKNOWN_TEXT.status_unavailable } });
      }
    } catch (error) {
      if (signal.aborted) return;
      const err = toWebApiError(error);
      if (this.accessLost(threadId, err)) return;
      this.setDetail(threadId, () => ({ status: "error" }));
    } finally {
      if (this.loads.get(threadId) === ctrl) this.loads.delete(threadId);
    }
  }

  async loadOlderMessages(threadId: string): Promise<void> {
    const detail = this.state.details[threadId];
    if (this.openThreadId !== threadId || detail?.status !== "ready" || this.olderLoads.has(threadId)) return;
    const before = detail.previousBeforeSeq;
    if (before === null) return;

    const ctrl = new AbortController();
    const { signal } = ctrl;
    this.olderLoads.set(threadId, ctrl);
    this.setDetail(threadId, () => ({ olderStatus: "loading" }));
    try {
      const page = await this.api.listThreadMessages(threadId, { before_seq: before }, { signal });
      if (signal.aborted) return;
      this.setDetail(threadId, (d) => ({
        messages: mergeMessages(page.items.map(presentThreadMessage), d.messages),
        previousBeforeSeq: page.prev_before_seq !== null && page.prev_before_seq < before ? page.prev_before_seq : null,
        olderStatus: "idle",
      }));
    } catch (error) {
      if (signal.aborted) return;
      const status = toWebApiError(error)?.status;
      if (status === 404 || status === 401 || status === 403) {
        this.setDetail(threadId, () => ({ status: status === 404 ? "not_found" : "error", paginationDenied: true,
          messages: [], previousBeforeSeq: null, olderStatus: "idle" }));
      } else {
        this.setDetail(threadId, () => ({ olderStatus: "error" }));
      }
    } finally {
      if (this.olderLoads.get(threadId) === ctrl) this.olderLoads.delete(threadId);
    }
  }

  private accessLost(threadId: string, err: WebApiError | null) {
    if (err?.status !== 401 && err?.status !== 403 && err?.status !== 404) return false;
    this.stopPolling(threadId);
    this.stopOlderLoad(threadId);
    this.loads.get(threadId)?.abort();
    this.latest.delete(threadId);
    this.refusedDrafts.delete(threadId);
    this.threadDtos.delete(threadId);
    this.setDetail(threadId, () => ({ status: "not_found", messages: [], request: EMPTY_REQUEST, previousBeforeSeq: null }));
    this.set(s => ({ threads: s.threads.filter(t => t.id !== threadId) }));
    return true;
  }

  private stopOlderLoad(threadId: string) {
    const load = this.olderLoads.get(threadId);
    if (!load) return;
    load.abort();
    this.olderLoads.delete(threadId);
    this.setDetail(threadId, () => ({ olderStatus: "idle" }));
  }

  /** Leaving a thread (or the page): stop waiting. The server request is NOT cancelled. */
  closeThread() {
    if (this.openThreadId) {
      this.stopPolling(this.openThreadId);
      this.loads.get(this.openThreadId)?.abort();
      this.stopOlderLoad(this.openThreadId);
    }
    this.openThreadId = null;
  }

  /* ---------------- requests (all through RequestCoordinator) ---------------- */

  /**
   * Creates a Copilot thread in `projectId` (fixture project ids only) and submits the first request in it.
   * Returns the new thread id immediately after creation so the UI can navigate; the request continues.
   */
  async createThreadAndSubmit(options: { competitorUrl?: string; allowDraftEdit?: boolean; projectId: string; text: string; scenario?: SubmitScenario; image?: SubmittedInput["image"] }): Promise<{ threadId: string } | { error: RequestErrorView }> {
    const text = options.text.trim();
    const project = this.projectById(options.projectId);
    if (!text || !project) return { error: { text: "Выберите проект для запроса.", code: null, status: null, requestId: null, retryAfterSeconds: null, resetsAt: null } };
    if (!project.canSubmit) return { error: { text: SUBMISSION_UNAVAILABLE, code: "forbidden", status: null, requestId: null, retryAfterSeconds: null, resetsAt: null } };
    if (this.state.creating) return { error: { text: GUARD_TEXT.submission_in_progress, code: null, status: null, requestId: null, retryAfterSeconds: null, resetsAt: null } };
    // Synchronous check-and-set first: a second click in the same tick must not pass the guard.
    this.set({ creating: true, createError: null });
    // Fail closed before creating anything when stored requests cannot be re-read.
    if (!(await this.coordinator.verifyStore())) {
      const view = { text: STORE_TEXT.read_failed, code: null, status: null, requestId: null, retryAfterSeconds: null, resetsAt: null };
      this.set({ creating: false, createError: view });
      return { error: view };
    }
    let thread: Thread;
    try {
      thread = await this.api.createThread(options.projectId, { kind: "copilot", title: titleFromText(text) }, { idempotencyKey: this.newId() });
    } catch (error) {
      const err = toWebApiError(error);
      const view = err ? errorView(err) : { text: "Не удалось создать диалог.", code: null, status: null, requestId: null, retryAfterSeconds: null, resetsAt: null };
      this.set({ creating: false, createError: view });
      return { error: view };
    }
    this.upsertSummary(thread);
    this.setDetail(thread.id, () => ({ status: "ready", messages: [] }));
    this.set({ creating: false });
    void this.submit(thread.id, options.text, options.scenario, options.image, undefined, options.allowDraftEdit, options.competitorUrl);
    return { threadId: thread.id };
  }

  /** A normal new request (new key). Refused while the thread is fenced. */
  async submit(threadId: string, text: string, scenario?: SubmitScenario, image?: SubmittedInput["image"], rejectedKey?: string, allowDraftEdit = false, competitorUrl?: string): Promise<void> {
    const message = text.trim();
    if (!message) return;
    const projectId = this.threadDtos.get(threadId)?.project_id;
    if (!this.canSubmitInProject(projectId) || !this.threadDtos.get(threadId)?.permissions.can_submit) {
      this.setRequest(threadId, { refusal: { reason: "not_permitted", text: SUBMISSION_UNAVAILABLE } });
      return;
    }
    if (this.coordinator.isSubmitting(threadId)) return;
    if (scenario) this.simulation?.setThreadScenario(threadId, scenario);
    this.refusedDrafts.set(threadId, { text, image: !!image, rejectedKey, memoryOnly: !allowDraftEdit });
    const input: SubmittedInput = { message };
    if (image) input.image = image;
    else if (competitorUrl) input.competitor_urls = [competitorUrl];
    await this.run(threadId, () => this.coordinator.submitNew(threadId, input, { projectId, composerText: text, rejectedKey,
      draftRevision: allowDraftEdit ? globalThis.crypto?.randomUUID?.() : undefined }));
    if (this.state.details[threadId]?.request.phase !== "refused") this.refusedDrafts.delete(threadId);
  }

  /** Only a definitive rejection can prefill the composer. Recovery reads never authorize a POST. */
  rejectedDraft(threadId: string) {
    const thread = this.threadDtos.get(threadId);
    const detail = this.state.details[threadId];
    if (!thread || detail?.status !== "ready" || !thread.permissions.can_submit ||
      thread.org_id !== this.state.orgId || !this.canSubmitInProject(thread.project_id)) return;
    if (detail.request.phase === "refused") return this.refusedDrafts.get(threadId);
    if (!this.canStartNormalRequest(threadId)) return;
    const rejected = this.coordinator.store.list().find((record) =>
      record.threadId === threadId && record.projectId === thread.project_id && record.status === "rejected" &&
      record.revision === 1 && !record.payloadUnavailable && record.composerText !== undefined);
    if (rejected?.composerText) return { text: rejected.composerText, image: !!rejected.payload.image, rejectedKey: rejected.requestKey,
      draftRevision: rejected.draftRevision, memoryOnly: !rejected.draftRevision };
  }

  /** Answers `NEEDS_INPUT`: same key, next revision, same message (coordinator enforces it). */
  async answerClarification(threadId: string, answer: { context?: BusinessContext; confirmStatementIds?: string[] }): Promise<void> {
    const previous = this.latest.get(threadId);
    if (!previous) return;
    const snapshotId = clarificationSnapshotId(previous);
    const confirmation =
      answer.confirmStatementIds?.length && snapshotId
        ? { snapshot_id: snapshotId, statement_ids: [...new Set(answer.confirmStatementIds)], confirmed: true as const, reference: "Подтверждаю: это описание нашего продукта" }
        : undefined;
    await this.run(threadId, () => this.coordinator.answerClarification(previous, { context: answer.context, confirmation }));
  }

  async cancelPending(threadId: string) {
    const api = this.threadManagement;
    const previous = this.latest.get(threadId);
    if (!api || !previous || this.state.details[threadId]?.request.phase !== "waiting" ||
        !presentExecution(previous).canCancelPending || !this.canSubmitInProject(previous.project_id)) return;
    this.stopPolling(threadId);
    this.setRequest(threadId, { phase: "checking", error: null });
    try {
      const result = await this.coordinator.cancelPending(previous, (id) => api.cancelPendingMessage(id));
      this.applyResult(threadId, result);
    } catch {
      // A claim can race cancellation. Only a read can establish what happened.
      try {
        this.applyResult(threadId, await this.coordinator.inspect(previous.user_message.id));
      } catch {
        this.setRequest(threadId, { phase: "unknown", unknown: {
          reason: "status_unavailable", text: "Отмена не подтверждена. Проверьте статус запроса.",
        } });
      }
    }
  }

  /** Only when the SERVER said `resubmit_same_key` for the latest request. Same key, identical payload. */
  async resubmitSameKey(threadId: string): Promise<void> {
    const previous = this.latest.get(threadId);
    if (!previous || this.state.details[threadId]?.request.phase !== "waiting" ||
        !presentExecution(previous).canResubmitSameKey || !this.canSubmitInProject(previous.project_id)) return;
    await this.run(threadId, () => this.coordinator.resubmitSameKey(previous));
  }

  /**
   * Explicit, confirmed "start a new request" (NEW key) after `ambiguous`, `expired`, an unknown outcome or a
   * failure. The caller must pass the acknowledgement the user gave in the warning dialog.
   * - Same thread (earlier request settled or its outcome unknown): earlier unresolved keys of that thread are
   *   stored as `superseded` (still recoverable by key).
   * - Earlier request still `pending` / `running` (e.g. overdue): the server allows one in-flight request per
   *   thread, so the new request goes to a NEW thread of the same project with its own fresh key. The earlier
   *   request is NOT superseded, cancelled or deleted: its thread keeps its record (still fencing) and stays
   *   independently recoverable. The new thread only links back to it (`restartedFrom`).
   */
  async startNewRequest(
    threadId: string,
    input: { text?: string },
    ack: { acknowledgeMayRegenerate: true },
    scenario?: SubmitScenario,
  ): Promise<{ threadId: string } | null> {
    if (ack?.acknowledgeMayRegenerate !== true) return null;
    const latest = this.latest.get(threadId);
    if (!this.simulation && (latest?.state === "ambiguous" || latest?.next_action !== "start_new_request" ||
        this.state.details[threadId]?.request.phase !== "settled")) return null;
    // The original request: the server's accepted input, else the stored payload of the unconfirmed request.
    const original: SubmittedInput | null = this.latestFencedInput(threadId) ?? latest?.user_message.input ?? null;
    const message = (input.text ?? original?.message ?? "").trim();
    if (!message) return null;
    const payload: SubmittedInput = input.text ? { message, ...(original?.image ? { image: original.image } : {}) }
      : { ...(original ? structuredClone(original) : {}), message };
    const projectId = this.threadDtos.get(threadId)?.project_id;
    if (!this.canSubmitInProject(projectId) || !projectId) return null;
    let target = threadId;
    if (latest && (latest.state === "running" || latest.state === "queued" || latest.state === "pending")) {
      const created = await this.api.createThread(projectId, { kind: "copilot", title: titleFromText(message) }, { idempotencyKey: this.newId() });
      this.upsertSummary(created);
      const previousTitle = this.state.threads.find((t) => t.id === threadId)?.title ?? "";
      this.setDetail(created.id, () => ({ status: "ready", messages: [], restartedFrom: { threadId, title: previousTitle } }));
      target = created.id;
    }
    if (scenario) this.simulation?.setThreadScenario(target, scenario);
    await this.run(target, () => this.coordinator.startNewRequest(target, payload, ack, { projectId }));
    return { threadId: target };
  }

  /** A peer received an uncertain outcome while this thread was already open. */
  onPeerChange = () => {
    const id = this.openThreadId;
    if (!id || this.coordinator.isSubmitting(id) || this.polls.has(id)) return;
    if (this.coordinator.unresolvedRequests(id).some(r => r.ambiguous)) {
      this.setRequest(id, { phase: "unknown", unknown: { reason: "status_unavailable", text: GUARD_TEXT.unresolved_request } });
    }
  };

  /** "Check status": read-only recovery of every fenced key. Never sends, never mints a key. */
  async checkStatus(threadId: string): Promise<void> {
    // First make the local records trustworthy again (read-only); without that nothing else is decided.
    if (!(await this.coordinator.verifyStore())) {
      this.setRequest(threadId, { refusal: STORE_READ_REFUSAL });
      return;
    }
    const records = this.coordinator.unresolvedRequests(threadId);
    this.setRequest(threadId, { phase: "checking", refusal: null });
    let last: RequestOutcome | null = null;
    for (const record of records) {
      last = await this.coordinator.recover(record);
      this.applyOutcome(threadId, last);
    }
    if (!last) {
      const latest = this.latest.get(threadId);
      if (latest) {
        // Keep an unconfirmed outcome fenced even when the status read fails again.
        try {
          this.applyResult(threadId, await this.coordinator.inspect(latest.user_message.id));
        } catch {
          this.setRequest(threadId, { phase: "unknown", unknown: {
            reason: "status_unavailable", text: "Не удалось проверить статус. Повторной отправки не было.",
          } });
        }
      } else if (this.openThreadId === threadId) {
        // A fresh browser may have only the server history, with no local record.
        await this.openThread(threadId);
        if (this.state.details[threadId]?.request.phase === "checking") this.setRequest(threadId, { phase: "idle" });
      }
    }
  }

  /** Stops waiting in this browser. Does not cancel, repeat or reclassify the request. */
  stopWaiting(threadId: string) {
    this.stopPolling(threadId);
    this.setRequest(threadId, { stoppedWaiting: true });
  }

  /** Resumes following the latest request by reading its status. */
  async resumeWaiting(threadId: string) {
    const latest = this.latest.get(threadId);
    if (!latest) return;
    this.setRequest(threadId, { stoppedWaiting: false });
    try {
      const result = await this.coordinator.inspect(latest.user_message.id);
      this.applyResult(threadId, result);
    } catch (error) {
      const err = toWebApiError(error);
      if (this.accessLost(threadId, err)) return;
      this.setRequest(threadId, { error: err ? errorView(err) : null, stoppedWaiting: true });
    }
  }

  /** Re-reads a stored result snapshot (`getMessageResult`). Read-only; failures become result states. */
  async openResult(threadId: string, messageId: string): Promise<void> {
    try {
      const snapshot = await this.api.getMessageResult(messageId);
      this.replaceResult(threadId, messageId, presentSnapshot(snapshot));
    } catch (error) {
      const err = toWebApiError(error);
      const view = err ? presentResultError(err) : null;
      if (view) this.replaceResult(threadId, messageId, view);
      else if (err) this.setRequest(threadId, { error: errorView(err) });
    }
  }

  /** Stops every poll and load (navigation away / unmount). Server requests keep running. */
  stopAll() {
    for (const id of [...this.polls.keys()]) this.stopPolling(id);
    for (const ctrl of this.loads.values()) ctrl.abort();
    this.loads.clear();
    for (const id of this.olderLoads.keys()) this.stopOlderLoad(id);
    this.openThreadId = null;
  }

  dispose() {
    this.stopAll();
    this.disposed = true;
    this.listeners.clear();
  }

  /** Whether a normal new request may be sent in this thread (UI enablement; the coordinator re-checks). */
  canStartNormalRequest(threadId: string): boolean {
    const detail = this.state.details[threadId];
    const projectId = this.threadDtos.get(threadId)?.project_id;
    if (!this.canSubmitInProject(projectId) || !this.threadDtos.get(threadId)?.permissions.can_submit || detail?.request.phase === "checking") return false;
    if (!this.coordinator.isStoreTrusted()) return false;
    if (this.coordinator.isSubmitting(threadId) || this.coordinator.unresolvedRequests(threadId).length) return false;
    const status = detail?.request.execution?.status;
    return !(detail?.request.phase === "unknown" || status === "queued" || status === "pending" || status === "running" || status === "running_overdue" || status === "ambiguous" || status === "expired");
  }

  /* ---------------- internals ---------------- */

  private canSubmitInProject(projectId: string | undefined): boolean {
    return !!projectId && !!this.projectById(projectId)?.canSubmit;
  }

  private async run(threadId: string, op: () => Promise<RequestOutcome>) {
    this.setRequest(threadId, { phase: "submitting", error: null, refusal: null, unknown: null, stoppedWaiting: false });
    try {
      this.applyOutcome(threadId, await op());
    } catch (error) {
      if (error instanceof LocalSubmitGuardError) {
        // A second click while the first is in flight must not erase the first one's progress.
        const phase = error.reason === "submission_in_progress" && this.coordinator.isSubmitting(threadId) ? "submitting" : error.reason === "unresolved_request" ? this.fencedPhase(threadId) : "refused";
        this.setRequest(threadId, { phase, refusal: { reason: error.reason, text: GUARD_TEXT[error.reason] } });
      } else if (error instanceof PendingStoreError) {
        this.setRequest(threadId, { phase: "refused", refusal: { reason: "store_unavailable", text: STORE_TEXT[error.reason] } });
      } else if (error instanceof RecoveryNotPermittedError) {
        this.setRequest(threadId, { phase: "refused", refusal: { reason: "not_permitted", text: "Это действие сейчас недоступно для запроса." } });
      } else {
        const err = toWebApiError(error);
        this.setRequest(threadId, { phase: "rejected", error: err ? errorView(err) : null });
      }
    }
  }

  private fencedPhase(threadId: string): RequestPhase {
    const status = this.state.details[threadId]?.request.execution?.status;
    if (status === "ambiguous" || status === "expired") return "settled";
    return this.coordinator.unresolvedRequests(threadId).length ? "unknown" : "refused";
  }

  private applyOutcome(threadId: string, outcome: RequestOutcome) {
    if (outcome.kind === "state") {
      this.applyResult(threadId, outcome.result);
      return;
    }
    // A late answer about a request the user already replaced must not overwrite the newer request's state.
    if (outcome.record.status === "superseded") {
      this.setRequest(threadId, {});
      return;
    }
    if (outcome.kind === "unknown") {
      this.setRequest(threadId, {
        phase: "unknown",
        unknown: { reason: outcome.reason, text: UNKNOWN_TEXT[outcome.reason] },
        error: errorView(outcome.error),
      });
      return;
    }
    this.setRequest(threadId, { phase: "rejected", error: errorView(outcome.error) });
  }

  private applyResult(threadId: string, result: MessageResult, options: { fromReconcile?: boolean } = {}) {
    const items = [presentThreadMessage(result.user_message), ...(result.assistant_message ? [presentThreadMessage(result.assistant_message)] : [])];
    this.setDetail(threadId, (d) => ({ status: d.status === "loading" ? "ready" : d.status, messages: mergeMessages(d.messages, items) }));
    // Late reply about an earlier request: its messages go into the history, but it never becomes the thread's
    // current request state (no state overwrite, no polling, no in-flight change).
    if (isLateReply(this.latest.get(threadId), result)) {
      this.setRequest(threadId, {});
      return;
    }
    this.latest.set(threadId, result);
    const execution = presentExecution(result);
    const waiting = result.state === "queued" || result.state === "pending" || result.state === "running";
    const fenced = this.coordinator.unresolvedRequests(threadId).filter((r) => r.requestKey !== result.user_message.request_key);
    this.setRequest(threadId, {
      phase: waiting ? "waiting" : fenced.length ? "unknown" : "settled",
      execution,
      ...(waiting && result.next_action === "none" ? { stoppedWaiting: true } : {}),
      ...(fenced.length ? {} : { unknown: null }),
      ...(options.fromReconcile ? {} : { error: null }),
    });
    const dto = this.threadDtos.get(threadId);
    if (dto) {
      this.upsertSummary({
        ...dto,
        // Never move a thread back in time (fixture timestamps are canned).
        updated_at: [dto.updated_at, result.assistant_message?.created_at ?? result.user_message.created_at].sort().at(-1)!,
        in_flight: waiting
          ? { message_id: result.user_message.id, request_key: result.user_message.request_key, revision: result.user_message.revision, state: result.state as "pending" | "queued" | "running", started_at: result.user_message.created_at }
          : null,
      });
    }
    // During execution even the owner can receive can_submit=false.
    // Only the server can restore that permission once the job finishes.
    if (!waiting && dto?.in_flight && !dto.permissions.can_submit) {
      const expected = this.threadDtos.get(threadId);
      void this.api.getThread(threadId).then((fresh) => {
        if (this.disposed || this.threadDtos.get(threadId) !== expected ||
            fresh.id !== threadId || fresh.project_id !== dto.project_id || fresh.org_id !== dto.org_id) return;
        this.upsertSummary(fresh);
      }).catch(() => {
        // Stay read-only until the next successful open.
      });
    }
    if ((result.next_action === "poll" || waitingForCapacity(result)) && threadId === this.openThreadId && !this.state.details[threadId]?.request.stoppedWaiting) {
      void this.startPolling(threadId, result.user_message.id);
    }
  }

  private async startPolling(threadId: string, messageId: string) {
    if (this.polls.has(threadId)) return; // never two loops for one thread
    const ctrl = new AbortController();
    this.polls.set(threadId, ctrl);
    this.setRequest(threadId, { polling: true });
    try {
      const final = await this.coordinator.poll(messageId, {
        signal: ctrl.signal,
        capacityWait: waitingForCapacity(this.latest.get(threadId)!),
        initialDelayMs: this.latest.get(threadId)?.poll_after_ms ?? undefined,
        onUpdate: (r) => {
          if (!ctrl.signal.aborted && r.next_action !== "poll" && !waitingForCapacity(r)) return; // final state applied below
          if (!ctrl.signal.aborted) this.applyResultWithoutPolling(threadId, r);
        },
      });
      if (this.polls.get(threadId) !== ctrl) return;
      this.polls.delete(threadId);
      this.setRequest(threadId, { polling: false });
      this.applyResult(threadId, final);
    } catch (error) {
      if (this.polls.get(threadId) !== ctrl) return;
      this.polls.delete(threadId);
      if (error instanceof PollLimitReachedError) {
        this.setRequest(threadId, { polling: false, stoppedWaiting: true });
        return;
      }
      this.setRequest(threadId, { polling: false, stoppedWaiting: true });
      const err = toWebApiError(error);
      if (this.accessLost(threadId, err)) return;
      if (!ctrl.signal.aborted && err && err.kind !== "aborted") this.setRequest(threadId, { error: errorView(err) });
    }
  }

  private applyResultWithoutPolling(threadId: string, result: MessageResult) {
    const saved = this.openThreadId;
    this.openThreadId = null; // suppress re-entrant polling start
    try {
      this.applyResult(threadId, result);
    } finally {
      this.openThreadId = saved;
    }
  }

  private stopPolling(threadId: string) {
    const ctrl = this.polls.get(threadId);
    if (!ctrl) return;
    ctrl.abort();
    this.polls.delete(threadId);
    this.setRequest(threadId, { polling: false });
  }

  private replaceResult(threadId: string, messageId: string, view: Extract<ThreadMessageView, { role: "assistant" }>["result"]) {
    this.setDetail(threadId, (d) => ({
      messages: d.messages.map((m) => (m.role === "assistant" && m.id === messageId ? { ...m, result: view } : m)),
    }));
  }
}

function clarificationSnapshotId(result: MessageResult): string | null {
  const snapshot = result.assistant_message?.result;
  if (snapshot?.result_kind !== "NEEDS_INPUT") return null;
  return snapshot.presentation.payload.owned_site?.snapshot_id ?? null;
}

/** Merges server messages into the list by id (server wins), keeps `seq` order, marks superseded revisions. */
export function mergeMessages(current: ThreadMessageView[], incoming: ThreadMessageView[]): ThreadMessageView[] {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  const merged = [...byId.values()].sort((a, b) => a.seq - b.seq);
  const latestRevision = new Map<string, number>();
  for (const m of merged) if (m.role === "user") latestRevision.set(m.requestKey, Math.max(latestRevision.get(m.requestKey) ?? 0, m.revision));
  return merged.map((m) => (m.role === "user" && m.isLatestRevision && m.revision < (latestRevision.get(m.requestKey) ?? 0) ? { ...m, isLatestRevision: false } : m));
}

export function titleFromText(text: string, max = 56): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max).replace(/\s+\S*$/, "")}…`;
}

async function collectPages<T extends { id: string }>(read: (cursor?: string) => Promise<{ items: T[]; next_cursor: string | null }>): Promise<T[]> {
  let cursor: string | undefined;
  const seen = new Set<string>();
  const items = new Map<string, T>();
  do {
    const page = await read(cursor);
    for (const item of page.items) items.set(item.id, item);
    cursor = page.next_cursor ?? undefined;
    if (cursor && seen.has(cursor)) throw new Error("Repeated cursor");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return [...items.values()];
}

/** App wiring: the fixture transport (only mode in F2) with the transient pending store of the public preview. */
export async function createAppWorkspaceController(api: WebApiV2): Promise<WorkspaceV2Controller> {
  const pendingStore = await selectPendingRequestStore({ principal: null });
  const simulation = isSimulation(api) ? api : null;
  return new WorkspaceV2Controller({ api, pendingStore, simulation });
}

function isSimulation(api: WebApiV2): api is WebApiV2 & WorkspaceV2Simulation {
  return api.transport === "fixture" && typeof (api as Partial<WorkspaceV2Simulation>).setThreadScenario === "function";
}
