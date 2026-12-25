import { isRequestKey } from "./request-key";
import { ERROR_CATALOG, OPERATIONS, WEB_API_V2_CONTRACT, type OperationId } from "@/lib/api/generated/web-api-v2.meta";
import type { WebApiV2 } from "./contract";
import { codeForEdgeStatus, isErrorResponse, parseRetryAfter, WebApiError, type WebApiErrorKind } from "./errors";
import type {
  AuthSession,
  BrandImportRequest,
  CallOptions,
  CsrfToken,
  Schemas,
  Me,
  MessageResult,
  OrganizationList,
  Project,
  ProjectBrand,
  ProjectBrandPatch,
  ProjectCreate,
  ProjectList,
  ProjectPatch,
  QueryOf,
  RequestKey,
  ResultSnapshot,
  SubmitMessageRequest,
  SubmitResponse,
  TelegramExchangeRequest,
  TelegramBrowserChallenge,
  Thread,
  ThreadCreate,
  ThreadList,
  ThreadMessagesPage,
} from "./types";

/**
 * HTTP transport for Brenvio Web API v2.
 *
 * The authenticated cabinet uses an operation allowlist. Demo workspace requests use the fixture transport.
 *
 * Security properties (all covered by tests):
 * - same-origin only: the base path must be a path (`/api`), never an absolute or protocol-relative URL;
 * - `credentials: "same-origin"`, `cache: "no-store"`, `redirect: "error"`, `mode: "same-origin"`;
 * - identity is the HttpOnly session cookie set by the server; the client never reads or writes cookies;
 * - `X-CSRF-Token` (kept in memory only) on every unsafe method once a session exists;
 * - no `Authorization`, bot token or `X-Telegram-User-ID` header can ever be sent;
 * - `submitMessage` and cancellation require explicit user action, even after a CSRF rejection.
 */

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface WebApiV2ClientOptions {
  /** Injected `fetch`. Required: there is no implicit global so tests and future wiring are explicit. */
  fetch: FetchLike;
  /** Same-origin public prefix. Defaults to `servers[0].url` of the contract (`/api`). */
  basePath?: string;
  /** Timeout for reads and ordinary writes. */
  timeoutMs?: number;
  /**
   * Timeout for `submitMessage`. DIRECT and single-module results are computed inside the request, bounded by
   * the backend `GRAPH_TIMEOUT_SECONDS` (300 s); the edge route allows 330 s (README §3).
   */
  submitTimeoutMs?: number;
  /** Called after a protected operation returns 401. */
  onUnauthenticated?: (sessionIssuedAt?: number) => void;
  allowedOperations?: readonly OperationId[];
}

const DEFAULT_TIMEOUT_MS = 30_000;
// Erasure waits for an off-host journal acknowledgement before it can commit.
const ERASE_TIMEOUT_MS = 60_000;
const PRE_SESSION_OPERATIONS: ReadonlySet<OperationId> = new Set([
  "exchangeTelegramLoginToken", "startTelegramLoginChallenge", "registerEmail", "resendEmailVerification",
  "verifyEmailRegistration", "loginWithEmail", "requestEmailPasswordReset", "resetEmailPassword",
]);
const DEFAULT_SUBMIT_TIMEOUT_MS = 330_000;

/** Headers a browser must never send to /v2 (AGENTS.md, README §4). Checked on every request. */
const FORBIDDEN_HEADERS = ["authorization", "x-telegram-user-id", "x-bot-token", "x-bot-backend-token", "cookie"];

type QueryValue = string | number | boolean | null | undefined;

interface CallSpec {
  path?: Record<string, string>;
  query?: Record<string, QueryValue>;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** `empty` for 204 operations. */
  expect?: "json" | "empty";
  /** Expected media type for an exported attachment. Errors still use the JSON envelope. */
  fileType?: string;
  /**
   * Shape check of a 2xx JSON body. `web_api` (default): an object whose required `schema_version` is
   * `web_api.v2`. `snapshot`: a `ResultSnapshot` object (`envelope_version: 1` + string `result_kind`; it has no
   * top-level `schema_version`). Not a full schema validation: it rejects bodies that are not /v2 envelopes.
   */
  envelope?: "web_api" | "snapshot";
  /** Retry once after `403 csrf_failed` (contract retry policy `same_request`). */
  csrfRetry?: boolean;
}

interface CallResult<T> {
  status: number;
  data: T;
}

export function assertSameOriginBasePath(basePath: string): string {
  if (!/^\/(?!\/)[A-Za-z0-9._~\-/]*$/.test(basePath) || basePath.includes("..")) {
    throw new Error(`Web API v2 base path must be a same-origin path like "/api", got "${basePath}"`);
  }
  return basePath.replace(/\/+$/, "");
}

export class WebApiV2Client implements WebApiV2 {
  readonly transport = "http" as const;
  private readonly fetchImpl: FetchLike;
  private readonly basePath: string;
  private readonly timeoutMs: number;
  private readonly submitTimeoutMs: number;
  private readonly onUnauthenticated?: WebApiV2ClientOptions["onUnauthenticated"];
  private sessionIssuedAt?: number;
  private readonly allowedOperations?: ReadonlySet<OperationId>;
  private readonly lifetime = new AbortController();
  private userId: number | null = null;
  /** Session-bound CSRF token. Memory only: never persisted, never logged. */
  private csrfToken: string | null = null;
  private csrfInFlight: Promise<string> | null = null;

  constructor(options: WebApiV2ClientOptions) {
    if (typeof options?.fetch !== "function") throw new Error("WebApiV2Client requires an injected fetch");
    this.fetchImpl = options.fetch;
    this.basePath = assertSameOriginBasePath(options.basePath ?? WEB_API_V2_CONTRACT.publicBasePath);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.submitTimeoutMs = options.submitTimeoutMs ?? DEFAULT_SUBMIT_TIMEOUT_MS;
    this.onUnauthenticated = options.onUnauthenticated;
    this.allowedOperations = options.allowedOperations && new Set(options.allowedOperations);
  }

  close() {
    this.csrfToken = null;
    this.lifetime.abort();
  }

  private notifySessionLost(issuedAt = this.sessionIssuedAt) {
    this.csrfToken = null;
    this.onUnauthenticated?.(issuedAt);
  }

  /* ---------------- auth ---------------- */

  async startTelegramLoginChallenge(body: TelegramExchangeRequest, options?: CallOptions): Promise<TelegramBrowserChallenge> {
    return (await this.call<TelegramBrowserChallenge>("startTelegramLoginChallenge", { body, signal: options?.signal })).data;
  }

  async exchangeTelegramLoginToken(body: TelegramExchangeRequest, options?: CallOptions): Promise<AuthSession> {
    // No session yet, therefore no CSRF token; the server checks Origin / Sec-Fetch-Site instead.
    const { data } = await this.call<AuthSession>("exchangeTelegramLoginToken", { body, signal: options?.signal });
    this.csrfToken = data.csrf_token;
    return data;
  }

  async registerEmail(body: Schemas["EmailRegistration"]): Promise<void> {
    await this.call<Schemas["EmailAuthAccepted"]>("registerEmail", { body });
  }

  async resendEmailVerification(body: Schemas["EmailRegistration"]): Promise<void> {
    await this.call<Schemas["EmailAuthAccepted"]>("resendEmailVerification", { body });
  }

  async loginWithEmail(body: Schemas["EmailLogin"]): Promise<AuthSession> {
    const { data } = await this.call<AuthSession>("loginWithEmail", { body });
    this.csrfToken = data.csrf_token;
    return data;
  }

  async verifyEmailRegistration(body: Schemas["EmailProofCompletion"]): Promise<AuthSession> {
    const { data } = await this.call<AuthSession>("verifyEmailRegistration", { body });
    this.csrfToken = data.csrf_token;
    return data;
  }

  async requestEmailPasswordReset(body: Schemas["EmailAddressRequest"]): Promise<void> {
    await this.call<Schemas["EmailAuthAccepted"]>("requestEmailPasswordReset", { body });
  }

  async resetEmailPassword(body: Schemas["EmailProofCompletion"]): Promise<void> {
    await this.call<void>("resetEmailPassword", { body, expect: "empty" });
  }

  async changeEmailPassword(body: Schemas["EmailPasswordChange"]): Promise<AuthSession> {
    const { data } = await this.call<AuthSession>("changeEmailPassword", { body });
    this.csrfToken = data.csrf_token;
    return data;
  }

  async startEmailAttachment(body: Schemas["EmailAddressRequest"]): Promise<void> {
    await this.call<Schemas["EmailAuthAccepted"]>("startEmailAttachment", { body });
  }

  async confirmEmailAttachment(body: Schemas["EmailAttachmentConfirmation"]): Promise<AuthSession> {
    const { data } = await this.call<AuthSession>("confirmEmailAttachment", { body });
    this.csrfToken = data.csrf_token;
    return data;
  }

  async unlinkEmailAttachment(body: Schemas["AccountLinkPassword"]): Promise<void> {
    await this.call<void>("unlinkEmailAttachment", { body, expect: "empty" });
  }

  async getAccountLinkStatus(options?: CallOptions): Promise<Schemas["AccountLinkState"]> {
    return (await this.call<Schemas["AccountLinkState"]>("getAccountLinkStatus", { signal: options?.signal })).data;
  }

  async startAccountLink(body: Schemas["AccountLinkPassword"]): Promise<Schemas["AccountLinkIssue"]> {
    return (await this.call<Schemas["AccountLinkIssue"]>("startAccountLink", { body })).data;
  }

  async proveAccountLinkEmail(body: Schemas["AccountLinkEmailProof"]): Promise<void> {
    await this.call<void>("proveAccountLinkEmail", { body, expect: "empty" });
  }

  async previewAccountLink(body: Schemas["AccountLinkToken"]): Promise<Schemas["AccountLinkPreview"]> {
    return (await this.call<Schemas["AccountLinkPreview"]>("previewAccountLink", { body })).data;
  }

  async confirmAccountLink(body: Schemas["AccountLinkConfirmation"]): Promise<void> {
    await this.call<void>("confirmAccountLink", { body, expect: "empty" });
  }

  async unlinkAccounts(body: Schemas["AccountLinkPassword"]): Promise<void> {
    await this.call<void>("unlinkAccounts", { body, expect: "empty" });
    this.csrfToken = null;
  }

  async listTelegramHistory(query: QueryOf<"listTelegramHistory">, options?: CallOptions): Promise<Schemas["LegacyHistoryPage"]> {
    return (await this.call<Schemas["LegacyHistoryPage"]>("listTelegramHistory", { query, signal: options?.signal })).data;
  }

  async getTelegramArchiveConversation(publicId: string, options?: CallOptions): Promise<Schemas["TelegramArchiveConversation"]> {
    return (await this.call<Schemas["TelegramArchiveConversation"]>("getTelegramArchiveConversation", {
      path: { public_id: publicId }, signal: options?.signal,
    })).data;
  }

  async getTelegramHistoryItem(publicId: string, options?: CallOptions): Promise<Schemas["ArchiveSavedResult"]> {
    return (await this.call<Schemas["ArchiveSavedResult"]>("getTelegramHistoryItem", {
      path: { public_id: publicId }, signal: options?.signal,
    })).data;
  }

  async getTelegramArchiveBrand(options?: CallOptions): Promise<Schemas["ArchiveTelegramBrand"]> {
    return (await this.call<Schemas["ArchiveTelegramBrand"]>("getTelegramArchiveBrand", { signal: options?.signal })).data;
  }

  async getTelegramArchiveDiscussion(
    publicId: string, query: QueryOf<"getTelegramArchiveDiscussion">, options?: CallOptions,
  ): Promise<Schemas["ArchiveDiscussion"]> {
    return (await this.call<Schemas["ArchiveDiscussion"]>("getTelegramArchiveDiscussion", {
      path: { public_id: publicId }, query, signal: options?.signal,
    })).data;
  }

  async getCsrfToken(options?: CallOptions): Promise<CsrfToken> {
    const { data } = await this.call<CsrfToken>("getCsrfToken", { signal: options?.signal });
    if (this.userId !== null) await this.getMe(options);
    this.csrfToken = data.csrf_token;
    return data;
  }

  async logout(options?: CallOptions): Promise<void> {
    try {
      await this.call<void>("logout", { signal: options?.signal, expect: "empty" });
    } finally {
      this.csrfToken = null;
    }
  }

  async listSessions(query?: QueryOf<"listSessions">, options?: CallOptions): Promise<Schemas["ActiveSessions"]> {
    return (await this.call<Schemas["ActiveSessions"]>("listSessions", { query, signal: options?.signal })).data;
  }

  async revokeSession(id: string): Promise<void> {
    await this.revokeSessions("revokeSession", { session_id: id });
  }

  async revokeOtherSessions(): Promise<void> {
    await this.revokeSessions("revokeOtherSessions");
  }

  async revokeAllSessions(): Promise<void> {
    await this.revokeSessions("revokeAllSessions");
  }

  private async revokeSessions(operation: "revokeSession" | "revokeOtherSessions" | "revokeAllSessions", path?: CallSpec["path"]) {
    const { status } = await this.call<void>(operation, { path, expect: "empty" });
    if (status !== 204) throw new WebApiError({ kind: "invalid_response", operation, status, code: null });
  }

  async exportPersonalData(query: QueryOf<"exportPersonalData">, options?: CallOptions) {
    const operation = "exportPersonalData";
    const { status, data: file } = await this.call<Blob>(operation, {
      query, fileType: "application/json", signal: options?.signal,
    });
    let payload: Partial<Schemas["PrivacyExportPage"]>;
    try {
      payload = JSON.parse(await file.text());
    } catch {
      throw new WebApiError({ kind: "invalid_response", operation, status, code: null });
    }
    const cursor = payload?.next_after;
    if (status !== 200 || payload?.schema_version !== "web_api.v2" || payload.section !== query.section ||
        !Array.isArray(payload.items) || (cursor !== null && (query.section === "profile" || typeof cursor !== "string" ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(cursor) || cursor === query.after))) {
      throw new WebApiError({ kind: "invalid_response", operation, status, code: null });
    }
    return { file, nextAfter: cursor };
  }

  async erasePersonalData(body: Schemas["PrivacyEraseConfirmation"]): Promise<void> {
    const operation = "erasePersonalData";
    const { status } = await this.call<void>(operation, {
      body, expect: "empty", csrfRetry: false, timeoutMs: ERASE_TIMEOUT_MS,
    });
    if (status !== 204) throw new WebApiError({ kind: "invalid_response", operation, status, code: null });
  }

  async getMe(options?: CallOptions): Promise<Me> {
    const { data } = await this.call<Me>("getMe", { signal: options?.signal });
    if (!Number.isSafeInteger(data.user?.id) || data.user.id <= 0) {
      throw new WebApiError({ kind: "invalid_response", operation: "getMe", status: null, code: null });
    }
    if (this.userId !== null && this.userId !== data.user.id) {
      this.notifySessionLost();
      throw new WebApiError({ kind: "http", operation: "getMe", status: 401, code: "unauthenticated" });
    }
    if (this.allowedOperations) this.userId = data.user.id;
    this.sessionIssuedAt = Date.parse(data.session.issued_at);
    return data;
  }

  /* ---------------- organizations, projects, brand ---------------- */

  async listOrganizations(options?: CallOptions): Promise<OrganizationList> {
    return (await this.call<OrganizationList>("listOrganizations", { signal: options?.signal })).data;
  }

  async getUsage(orgId: string, options?: CallOptions): Promise<Schemas["Usage"]> {
    return (await this.call<Schemas["Usage"]>("getUsage", { path: { org_id: orgId }, signal: options?.signal })).data;
  }

  async listProjects(orgId: string, query?: QueryOf<"listProjects">, options?: CallOptions): Promise<ProjectList> {
    return (await this.call<ProjectList>("listProjects", { path: { org_id: orgId }, query, signal: options?.signal })).data;
  }

  async getProject(projectId: string, options?: CallOptions): Promise<Project> {
    return (await this.call<Project>("getProject", { path: { project_id: projectId }, signal: options?.signal })).data;
  }

  async getProjectBrand(projectId: string, options?: CallOptions): Promise<ProjectBrand> {
    return (await this.call<ProjectBrand>("getProjectBrand", { path: { project_id: projectId }, signal: options?.signal })).data;
  }

  async createProject(orgId: string, body: ProjectCreate, idempotencyKey: string, options?: CallOptions): Promise<Project> {
    return (await this.call<Project>("createProject", {
      path: { org_id: orgId }, body, headers: { "Idempotency-Key": idempotencyKey }, signal: options?.signal,
    })).data;
  }

  async updateProject(projectId: string, body: ProjectPatch, options?: CallOptions): Promise<Project> {
    return (await this.call<Project>("updateProject", { path: { project_id: projectId }, body, signal: options?.signal })).data;
  }

  async updateProjectBrand(projectId: string, body: ProjectBrandPatch, options?: CallOptions): Promise<ProjectBrand> {
    return (await this.call<ProjectBrand>("updateProjectBrand", { path: { project_id: projectId }, body, signal: options?.signal })).data;
  }

  async importTelegramBrand(projectId: string, body: BrandImportRequest, options?: CallOptions): Promise<ProjectBrand> {
    return (await this.call<ProjectBrand>("importTelegramBrand", { path: { project_id: projectId }, body, signal: options?.signal })).data;
  }

  /* ---------------- workspace ---------------- */

  async listDocuments(projectId: string, query?: QueryOf<"listDocuments">, options?: CallOptions): Promise<Schemas["DocumentList"]> {
    return (await this.call<Schemas["DocumentList"]>("listDocuments", { path: { project_id: projectId }, query, signal: options?.signal })).data;
  }

  async createDocument(projectId: string, body: Schemas["DocumentCreate"], key: string, options?: CallOptions): Promise<Schemas["Document"]> {
    return (await this.call<Schemas["Document"]>("createDocument", {
      path: { project_id: projectId }, body, headers: { "Idempotency-Key": key }, signal: options?.signal,
    })).data;
  }

  async getDocument(id: string, options?: CallOptions): Promise<Schemas["Document"]> {
    return (await this.call<Schemas["Document"]>("getDocument", { path: { document_id: id }, signal: options?.signal })).data;
  }

  async saveDocument(id: string, body: Schemas["DocumentSave"], options?: CallOptions): Promise<Schemas["Document"]> {
    return (await this.call<Schemas["Document"]>("saveDocument", {
      path: { document_id: id }, body, signal: options?.signal,
    })).data;
  }

  async deleteDocument(id: string, version: number, options?: CallOptions): Promise<void> {
    await this.call<void>("deleteDocument", {
      path: { document_id: id }, query: { expected_version: version }, expect: "empty", signal: options?.signal,
    });
  }

  async listDocumentVersions(id: string, query?: QueryOf<"listDocumentVersions">, options?: CallOptions): Promise<Schemas["RevisionList"]> {
    return (await this.call<Schemas["RevisionList"]>("listDocumentVersions", {
      path: { document_id: id }, query, signal: options?.signal,
    })).data;
  }

  async getDocumentVersion(id: string, version: number, options?: CallOptions): Promise<Schemas["Revision"]> {
    return (await this.call<Schemas["Revision"]>("getDocumentVersion", {
      path: { document_id: id, version: String(version) }, signal: options?.signal,
    })).data;
  }

  async restoreDocumentVersion(id: string, version: number, expectedVersion: number, options?: CallOptions): Promise<Schemas["Document"]> {
    const body: Schemas["DocumentRestore"] = { expected_version: expectedVersion };
    return (await this.call<Schemas["Document"]>("restoreDocumentVersion", {
      path: { document_id: id, version: String(version) }, body, signal: options?.signal,
    })).data;
  }

  async exportDocument(id: string, format: NonNullable<QueryOf<"exportDocument">["format"]>, options?: CallOptions): Promise<Blob> {
    const fileType = {
      markdown: "text/markdown",
      docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      pdf: "application/pdf",
    }[format];
    return (await this.call<Blob>("exportDocument", {
      path: { document_id: id }, query: { format }, fileType,
      headers: { Accept: fileType + ", application/json" }, signal: options?.signal,
    })).data;
  }

  async listThreads(projectId: string, query?: QueryOf<"listThreads">, options?: CallOptions): Promise<ThreadList> {
    return (await this.call<ThreadList>("listThreads", { path: { project_id: projectId }, query, signal: options?.signal })).data;
  }

  async createThread(projectId: string, body: ThreadCreate, options?: CallOptions & { idempotencyKey?: string }): Promise<Thread> {
    const headers = options?.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : undefined;
    return (await this.call<Thread>("createThread", { csrfRetry: false, path: { project_id: projectId }, body, headers, signal: options?.signal })).data;
  }

  async getThread(threadId: string, options?: CallOptions): Promise<Thread> {
    return (await this.call<Thread>("getThread", { path: { thread_id: threadId }, signal: options?.signal })).data;
  }

  async getTelegramShare(threadId: string, options?: CallOptions): Promise<Schemas["TelegramShareState"]> {
    return (await this.call<Schemas["TelegramShareState"]>("getTelegramShare", {
      path: { thread_id: threadId }, signal: options?.signal,
    })).data;
  }

  async setTelegramShare(threadId: string): Promise<Schemas["TelegramShareState"]> {
    return (await this.call<Schemas["TelegramShareState"]>("setTelegramShare", { path: { thread_id: threadId } })).data;
  }

  async removeTelegramShare(threadId: string): Promise<void> {
    await this.call<void>("removeTelegramShare", { path: { thread_id: threadId }, expect: "empty" });
  }

  async getTelegramOriginEligibility(projectId: string, sourceId: string, options?: CallOptions): Promise<Schemas["TelegramOriginEligibility"]> {
    return (await this.call<Schemas["TelegramOriginEligibility"]>("getTelegramOriginEligibility", {
      path: { project_id: projectId }, query: { source_public_id: sourceId }, signal: options?.signal,
    })).data;
  }

  async attachTelegramOrigin(projectId: string, body: Schemas["TelegramOriginAttach"]): Promise<Schemas["TelegramOriginAttachment"]> {
    return (await this.call<Schemas["TelegramOriginAttachment"]>("attachTelegramOrigin", {
      path: { project_id: projectId }, body,
    })).data;
  }

  async getTelegramOriginHistory(threadId: string, query?: QueryOf<"getTelegramOriginHistory">, options?: CallOptions): Promise<Schemas["TelegramOriginHistory"]> {
    return (await this.call<Schemas["TelegramOriginHistory"]>("getTelegramOriginHistory", {
      path: { thread_id: threadId }, query, signal: options?.signal,
    })).data;
  }

  async getTelegramContinuation(threadId: string, options?: CallOptions): Promise<Schemas["TelegramShareState"]> {
    return (await this.call<Schemas["TelegramShareState"]>("getTelegramContinuation", {
      path: { thread_id: threadId }, signal: options?.signal,
    })).data;
  }

  async setTelegramContinuation(threadId: string): Promise<Schemas["TelegramShareState"]> {
    return (await this.call<Schemas["TelegramShareState"]>("setTelegramContinuation", { path: { thread_id: threadId } })).data;
  }

  async removeTelegramContinuation(threadId: string): Promise<void> {
    await this.call<void>("removeTelegramContinuation", { path: { thread_id: threadId }, expect: "empty" });
  }

  async renameThread(threadId: string, body: Schemas["ThreadRename"]): Promise<Thread> {
    return (await this.call<Thread>("renameThread", { path: { thread_id: threadId }, body })).data;
  }

  async removeThread(threadId: string): Promise<void> {
    await this.call<void>("removeThread", { path: { thread_id: threadId }, expect: "empty" });
  }

  async listThreadMessages(threadId: string, query?: QueryOf<"listThreadMessages">, options?: CallOptions): Promise<ThreadMessagesPage> {
    return (await this.call<ThreadMessagesPage>("listThreadMessages", { path: { thread_id: threadId }, query, signal: options?.signal })).data;
  }

  async submitMessage(threadId: string, body: SubmitMessageRequest, options?: CallOptions): Promise<SubmitResponse> {
    const { status, data } = await this.call<MessageResult>("submitMessage", {
      path: { thread_id: threadId },
      body,
      csrfRetry: false,
      signal: options?.signal,
      timeoutMs: this.submitTimeoutMs,
    });
    if ((status !== 200 && status !== 202) || data.thread_id !== threadId ||
        data.user_message?.request_key !== body.request_key || data.user_message.revision !== body.revision ||
        !matchesMessage(data)) {
      throw new WebApiError({ kind: "invalid_response", operation: "submitMessage", status, code: null });
    }
    return { httpStatus: status, result: data };
  }

  async getRequestByKey(threadId: string, requestKey: RequestKey, options?: CallOptions): Promise<MessageResult> {
    const { data, status } = await this.call<MessageResult>("getRequestByKey", {
      path: { thread_id: threadId, request_key: requestKey },
      signal: options?.signal,
    });
    if (data.thread_id !== threadId || data.user_message?.request_key !== requestKey || !matchesMessage(data)) {
      throw new WebApiError({ kind: "invalid_response", operation: "getRequestByKey", status, code: null });
    }
    return data;
  }

  async getMessage(messageId: string, options?: CallOptions): Promise<MessageResult> {
    const { data, status } = await this.call<MessageResult>("getMessage", { path: { message_id: messageId }, signal: options?.signal });
    if ((data.user_message?.id !== messageId && data.assistant_message?.id !== messageId) || !matchesMessage(data)) {
      throw new WebApiError({ kind: "invalid_response", operation: "getMessage", status, code: null });
    }
    return data;
  }

  async cancelPendingMessage(messageId: string): Promise<MessageResult> {
    const { data, status } = await this.call<MessageResult>("cancelPendingMessage", {
      path: { message_id: messageId }, csrfRetry: false,
    });
    if (status !== 200 || data.user_message?.id !== messageId || data.state !== "expired" ||
        (data.user_message.state_reason !== "never_admitted" && data.user_message.state_reason !== "cancelled") || !matchesMessage(data)) {
      throw new WebApiError({ kind: "invalid_response", operation: "cancelPendingMessage", status, code: null });
    }
    return data;
  }

  async getMessageResult(messageId: string, options?: CallOptions): Promise<ResultSnapshot> {
    return (await this.call<ResultSnapshot>("getMessageResult", { path: { message_id: messageId }, signal: options?.signal, envelope: "snapshot" })).data;
  }

  async getMentorExplanation(messageId: string): Promise<Schemas["MentorExplanationResult"]> {
    return (await this.call<Schemas["MentorExplanationResult"]>("getMentorExplanation", { path: { message_id: messageId } })).data;
  }

  async createMentorExplanation(messageId: string): Promise<Schemas["MentorExplanationResult"]> {
    return (await this.call<Schemas["MentorExplanationResult"]>("createMentorExplanation", {
      path: { message_id: messageId }, csrfRetry: true,
    })).data;
  }

  async listMentorQuestions(messageId: string): Promise<Schemas["MentorHistoryResult"]> {
    return (await this.call<Schemas["MentorHistoryResult"]>("listMentorQuestions", { path: { message_id: messageId } })).data;
  }

  async getMentorQuestion(messageId: string, key: RequestKey): Promise<Schemas["MentorAnswerResult"]> {
    if (!isRequestKey(key)) throw new Error("Invalid Mentor key");
    return this.mentorAnswer("getMentorQuestion", messageId, key);
  }

  async askMentorQuestion(messageId: string, body: Schemas["MentorQuestion"]): Promise<Schemas["MentorAnswerResult"]> {
    return this.mentorAnswer("askMentorQuestion", messageId, body.request_key, body);
  }

  private async mentorAnswer(operation: "getMentorQuestion" | "askMentorQuestion", messageId: string,
    key: string, body?: Schemas["MentorQuestion"]) {
    const { data, status } = await this.call<Schemas["MentorAnswerResult"]>(operation, body
      ? { path: { message_id: messageId }, body, csrfRetry: false, timeoutMs: this.submitTimeoutMs }
      : { path: { message_id: messageId, request_key: key } });
    const answer = data.answer;
    if (status !== 200 || data.message_id !== messageId || data.request_key !== key ||
        answer?.schema_version !== "case_mentor_answer.v1" || typeof answer.run_id !== "string" ||
        typeof answer.question !== "string" || !answer.question.trim() || (body && answer.question !== body.question) ||
        !["alternative", "verification", "resources", "evidence", "overview"].includes(answer.focus) ||
        !Array.isArray(answer.paragraphs) || !answer.paragraphs.length ||
        !answer.paragraphs.every((p) => typeof p === "string" && p.trim())) {
      throw new WebApiError({ kind: "invalid_response", operation, status, code: null });
    }
    return data;
  }

  /* ---------------- transport ---------------- */

  private async ensureCsrfToken(signal?: AbortSignal): Promise<string> {
    if (this.csrfToken) return this.csrfToken;
    if (!this.csrfInFlight) {
      this.csrfInFlight = this.getCsrfToken({ signal })
        .then((t) => t.csrf_token)
        .finally(() => {
          this.csrfInFlight = null;
        });
    }
    return this.csrfInFlight;
  }

  private buildUrl(operation: OperationId, spec: CallSpec): string {
    const template: string = OPERATIONS[operation].path;
    const path = template.replace(/\{([a-z_]+)\}/g, (_, name: string) => {
      const value = spec.path?.[name];
      if (value === undefined || value === "") throw new Error(`Missing path parameter "${name}" for ${operation}`);
      return encodeURIComponent(value);
    });
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(spec.query ?? {})) {
      if (v !== undefined && v !== null) qs.set(k, String(v));
    }
    const query = qs.toString();
    return `${this.basePath}${path}${query ? `?${query}` : ""}`;
  }

  private async call<T>(operation: OperationId, spec: CallSpec): Promise<CallResult<T>> {
    if (this.allowedOperations && !this.allowedOperations.has(operation)) {
      throw new Error("Web API operation is unavailable in the authenticated cabinet");
    }
    const op = OPERATIONS[operation];
    const headers: Record<string, string> = { Accept: "application/json", ...spec.headers };
    if (spec.body !== undefined) headers["Content-Type"] = "application/json";

    const preAuth = PRE_SESSION_OPERATIONS.has(operation);
    if (op.unsafe && !preAuth) {
      if (operation === "logout") {
        // Logout is idempotent and valid without a session; use a token only when we have one.
        if (this.csrfToken) headers["X-CSRF-Token"] = this.csrfToken;
      } else {
        headers["X-CSRF-Token"] = await this.ensureCsrfToken(spec.signal);
      }
    }
    assertNoForbiddenHeaders(headers);

    try {
      return await this.send<T>(operation, spec, headers);
    } catch (error) {
      if (
        error instanceof WebApiError &&
        error.code === "csrf_failed" &&
        op.unsafe &&
        !preAuth
      ) {
        if (headers["X-CSRF-Token"] === this.csrfToken) this.csrfToken = null;
        if (spec.csrfRetry === false) throw error;
        // Only operations that permit replay refresh and retry immediately.
        const token = await this.ensureCsrfToken(spec.signal);
        return this.send<T>(operation, { ...spec, csrfRetry: false }, { ...headers, "X-CSRF-Token": token });
      }
      throw error;
    }
  }

  private async send<T>(operation: OperationId, spec: CallSpec, headers: Record<string, string>): Promise<CallResult<T>> {
    const op = OPERATIONS[operation];
    const url = this.buildUrl(operation, spec);
    const timeoutMs = spec.timeoutMs ?? this.timeoutMs;
    // Cancelled before sending: nothing leaves the browser.
    if (spec.signal?.aborted || this.lifetime.signal.aborted) throw new WebApiError({ kind: "aborted", operation, status: null, code: null });

    const controller = new AbortController();
    let cause: "timeout" | "caller" | null = null;
    const onCallerAbort = () => {
      cause = "caller";
      controller.abort(spec.signal?.reason);
    };
    this.lifetime.signal.addEventListener("abort", onCallerAbort, { once: true });
    if (spec.signal?.aborted) onCallerAbort();
    else spec.signal?.addEventListener("abort", onCallerAbort, { once: true });
    const timer = setTimeout(() => {
      cause = cause ?? "timeout";
      controller.abort(new Error("timeout"));
    }, timeoutMs);

    const fail = (kind: WebApiErrorKind, extra: Partial<ConstructorParameters<typeof WebApiError>[0]> = {}) =>
      new WebApiError({ kind, operation, status: null, code: null, ...extra });

    try {
      const issuedAt = this.sessionIssuedAt;
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method: op.method,
          headers,
          body: spec.body === undefined ? undefined : JSON.stringify(spec.body),
          credentials: "same-origin",
          mode: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: controller.signal,
        });
      } catch {
        if (cause === "caller") throw fail("aborted");
        if (cause === "timeout") throw fail("timeout");
        throw fail("network");
      }

      if (controller.signal.aborted) throw fail(cause === "timeout" ? "timeout" : "aborted");
      const headerRequestId = response.headers.get("x-request-id");
      const headerRetryAfter = parseRetryAfter(response.headers.get("retry-after"));
      const contentType = response.headers.get("content-type");
      let text: string;
      try {
        if (response.ok && spec.fileType) {
          if (contentType?.split(";")[0].trim().toLowerCase() !== spec.fileType) {
            throw fail("invalid_response", { status: response.status, requestId: headerRequestId });
          }
          const data = await response.blob();
          if (controller.signal.aborted) throw fail(cause === "timeout" ? "timeout" : "aborted");
          return { status: response.status, data: data as T };
        }
        text = await response.text();
      } catch (error) {
        if (error instanceof WebApiError) throw error;
        if (cause === "caller") throw fail("aborted", { status: response.status });
        if (cause === "timeout") throw fail("timeout", { status: response.status });
        throw fail("network", { status: response.status });
      }
      if (controller.signal.aborted) throw fail(cause === "timeout" ? "timeout" : "aborted");
      const parsed = parseJson(text, contentType);

      if (response.ok) {
        if (spec.expect === "empty") return { status: response.status, data: undefined as T };
        if (!parsed.ok || !isEnvelope(parsed.value, spec.envelope ?? "web_api")) {
          throw fail("invalid_response", { status: response.status, requestId: headerRequestId });
        }
        return { status: response.status, data: parsed.value as T };
      }

      if (response.status === 401 && !PRE_SESSION_OPERATIONS.has(operation)) {
        this.notifySessionLost(issuedAt);
      }

      if (parsed.ok && isErrorResponse(parsed.value)) {
        const body = parsed.value;
        // A proxy error or a malformed rejection must never unlock another paid question.
        if (operation === "askMentorQuestion" || operation === "getMentorQuestion") {
          if (body.schema_version !== "web_api.v2" || ERROR_CATALOG[body.code].status !== response.status ||
              !/^[A-Za-z0-9_-]{8,64}$/.test(body.request_id) ||
              (body.code === "mentor_answer_rejected" && (Object.keys(body).length !== 4 ||
                !/^[0-9a-f]{32}$/.test(body.request_id) || response.headers.has("retry-after")))) {
            throw fail("invalid_response", { status: response.status });
          }
        }
        throw new WebApiError({
          kind: "http",
          operation,
          status: response.status,
          code: body.code,
          requestId: body.request_id ?? headerRequestId,
          retryAfterSeconds: body.retry_after_seconds ?? headerRetryAfter,
          quota: body.quota ?? null,
        });
      }

      // Not a /v2 error body: reverse proxy page, empty 502/504, or foreign JSON. Classified by status only.
      throw new WebApiError({
        kind: "edge",
        operation,
        status: response.status,
        code: codeForEdgeStatus(response.status),
        requestId: headerRequestId,
        retryAfterSeconds: headerRetryAfter,
      });
    } finally {
      clearTimeout(timer);
      spec.signal?.removeEventListener("abort", onCallerAbort);
      this.lifetime.signal.removeEventListener("abort", onCallerAbort);
    }
  }
}

/** Minimal envelope check for 2xx bodies: a plain object of the expected /v2 envelope, never an array. */
export function isEnvelope(value: unknown, kind: "web_api" | "snapshot"): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  if (kind === "snapshot") return obj.envelope_version === 1 && typeof obj.result_kind === "string" && !("schema_version" in obj);
  return obj.schema_version === WEB_API_V2_CONTRACT.responseSchemaVersion;
}

// An unrelated or incomplete 2xx cannot settle a paid request or unlock another key.
function matchesMessage(result: MessageResult): boolean {
  const user = result.user_message;
  const reply = result.assistant_message;
  return !!user && user.thread_id === result.thread_id && user.state === result.state &&
    (result.state !== "queued" || (user.state_reason === null && reply === null &&
      ((result.next_action === "poll" && result.poll_after_ms !== null && Number.isInteger(result.poll_after_ms) &&
        result.poll_after_ms >= 500 && result.poll_after_ms <= 60000) ||
        (result.next_action === "none" && result.poll_after_ms === null)))) &&
    ["pending", "queued", "running", "needs_input", "completed", "completed_with_limitations", "blocked", "failed", "ambiguous", "expired", "unsupported"].includes(result.state) &&
    (reply === null || !!reply && reply.thread_id === result.thread_id && reply.reply_to === user.id &&
      reply.request_key === user.request_key && reply.revision === user.revision);
}

function parseJson(text: string, contentType: string | null): { ok: true; value: unknown } | { ok: false } {
  if (!text) return { ok: false };
  const looksJson = contentType?.toLowerCase().includes("json") ?? false;
  if (!looksJson) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function assertNoForbiddenHeaders(headers: Record<string, string>) {
  for (const name of Object.keys(headers)) {
    if (FORBIDDEN_HEADERS.includes(name.toLowerCase())) {
      throw new Error(`Header "${name}" must never be sent from the browser to Web API v2`);
    }
  }
}
