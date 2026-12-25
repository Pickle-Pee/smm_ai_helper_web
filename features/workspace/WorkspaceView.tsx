"use client";

import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { DOCUMENT_AI_PROMPT_LIMIT } from "@/features/documents/documentAi";
import { FlaskConical, History, Info, MessageSquarePlus, PanelRight, SearchX, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Select } from "@/components/ui/Form";
import { EmptyState, ErrorState, LoadingRegion, Skeleton } from "@/components/ui/States";
import { useToast } from "@/components/ui/Toast";
import { LogoMark } from "@/components/brand/Logo";
import { useAccount } from "@/features/account/store";
import { useLegacyDemoProjects } from "@/features/projects/store";
import { threadAttention, useProjectContext } from "@/features/projects/context";
import type { SubmitScenario } from "@/lib/api/v2/fixture-client";
import type { ThreadMessageView, ThreadSummaryView } from "@/lib/api/v2/presenters";
import { formatTime, quoted } from "@/lib/format";
import { cx } from "@/lib/cx";
import type { ID, ScenarioId } from "@/lib/types";
import { DraftSession, useComposerDrafts, type CabinetComposerDraft } from "./ComposerDrafts";
import { allowedScopes, reconcileTabDrafts, removeSubmittedDraft, saveTabDraft } from "./tabDrafts";
import { useWorkspace } from "./store";
import { competitorSource, scenarioById, scenarioPrompt, scenarios } from "./scenarios";
import { useWorkspaceV2 } from "./v2/provider";
import { SUBMISSION_UNAVAILABLE, type ThreadDetailView, type WorkspaceV2Controller } from "./v2/controller";
import { defaultFixtureAnswer, FIXTURE_ANSWERS, FIXTURE_LABEL } from "./v2/simulation";
import { ClarificationForm } from "./components/ClarificationForm";
import { Composer, type ComposerHandle } from "./components/Composer";
import { ContextPanel } from "./components/ContextPanel";
import { RequestStatus, StartNewRequestDialog } from "./components/RequestStatus";
import { ThreadList, type ThreadListItem } from "./components/ThreadList";
import { ThreadActions } from "./components/ThreadActions";
import { WorkspaceResultCard } from "./components/WorkspaceResultCard";
import styles from "./Workspace.module.css";
import stateStyles from "./components/RequestState.module.css";

const PREVIEW_NOTE =
  "Тестовый режим: запросы обрабатывает тестовый сервер Web API v2 прямо в браузере. AI не подключён, данные сбрасываются при перезагрузке страницы.";

/**
 * AI Workspace (F2): projects, threads, history and AI requests come from Web API v2 through the
 * `WorkspaceV2Controller` (fixture transport only). The legacy workspace store is used here ONLY to receive
 * drafts prepared on other screens and to recognise links to its demo threads.
 *
 * F3: the project of a new conversation comes, in this order, from a handed-over draft, the `?project=` deep link,
 * the session's selected brand (`useProjectContext`), else the first active project. A draft or link whose project
 * does not resolve leaves the selector EMPTY with a notice — another project is never chosen for it.
 */
export function WorkspaceView() {
  const legacy = useWorkspace();
  const { byId: legacyProjects } = useLegacyDemoProjects();
  const { selectedProjectId, selectProject } = useProjectContext();
  const account = useAccount();
  return <WorkspaceScreen selectedProjectId={selectedProjectId} selectProject={selectProject} preview={{ legacy, legacyProjects, account }} />;
}

interface PreviewWorkspace {
  legacy: ReturnType<typeof useWorkspace>;
  legacyProjects: ReturnType<typeof useLegacyDemoProjects>["byId"];
  account: Pick<ReturnType<typeof useAccount>, "demoView" | "setDemoView">;
}

type AssistantMessageView = Extract<ThreadMessageView, { role: "assistant" }>;
const EMPTY_COMPOSER_DRAFT: CabinetComposerDraft = { text: "", image: false, scenario: null };

export function WorkspaceScreen({ selectedProjectId, selectProject, preview, chatEnabled = false, imagesEnabled = false, renderMentor, renderDocument, documentEdit, renderThreadShare }: {
  selectedProjectId: string | null;
  selectProject: (id: string | null) => void;
  preview?: PreviewWorkspace;
  chatEnabled?: boolean;
  imagesEnabled?: boolean;
  renderMentor?: (messageId: string) => ReactNode;
  renderThreadShare?: (thread: ThreadSummaryView) => ReactNode;
  renderDocument?: (projectId: string, message: AssistantMessageView) => ReactNode;
  documentEdit?: {
    id: string;
    projectId: string;
    prompt: string;
    origin: { label: string; href: string };
    onThreadCreated: (threadId: string) => void;
  };
}) {
  const router = useRouter();
  const params = useSearchParams();
  const { notify } = useToast();
  const { legacy, legacyProjects, account } = preview ?? {};
  const demoView = account?.demoView ?? "live";
  const fixture = !!preview;
  const { controller, state } = useWorkspaceV2();
  const selectedProject = controller?.projectById(selectedProjectId) ?? null;
  const composerRef = useRef<ComposerHandle>(null);

  const [draft, setDraft] = useState("");
  const [drafts, setDrafts] = useComposerDrafts();
  const [previewImageRequest, setPreviewImageRequest] = useState(false);
  const [draftProjectId, setDraftProjectId] = useState<ID | null>(null);
  const [previewScenario, setPreviewScenario] = useState<ScenarioId | null>(null);
  const [fixtureAnswer, setFixtureAnswer] = useState<SubmitScenario>("direct_result");
  const [projectNotice, setProjectNotice] = useState<string | null>(null);
  /**
   * The route (see `routeKey`) whose project context was last applied by a draft, a deep link or the default. The
   * Workspace page stays mounted across search-param-only navigation (links, Back/Forward), so the project is
   * re-decided whenever the route key changes — never only once per mount — while a manual pick within the same
   * route is kept.
   */
  const [decidedRouteKey, setDecidedRouteKey] = useState<string | null>(null);
  const [draftOrigin, setDraftOrigin] = useState<{ label: string; href: string } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [startNewOpen, setStartNewOpen] = useState(false);

  // Demo-state override from Settings («Демо-состояния») applies to the Workspace as before.
  const ready = state.status === "ready";
  const viewStatus: "loading" | "ready" | "error" =
    demoView === "loading" ? "loading" : demoView === "error" ? "error" : state.status === "error" ? "error" : ready ? "ready" : "loading";
  const threads = demoView === "empty" ? [] : state.threads;

  const requestedId = params.get("thread");
  const isNew = params.get("new") === "1" || (!fixture && ready && !requestedId && threads.length === 0);
  const urlProjectId = isNew ? params.get("project") : null;
  // Identity of the navigation context: a new conversation (with its explicit project, if any) or a thread link.
  const routeKey = isNew ? `new:${urlProjectId ?? ""}${documentEdit ? ":" + documentEdit.id : ""}` : `thread:${requestedId ?? ""}`;
  const threadId: string | null = isNew ? null : (requestedId ?? threads[0]?.id ?? null);
  const displayedThreadId = useRef(threadId);
  displayedThreadId.current = threadId;
  const summary = threadId ? (state.threads.find((t) => t.id === threadId) ?? null) : null;
  const detail: ThreadDetailView | null = threadId ? (state.details[threadId] ?? null) : null;
  const legacyThread = requestedId ? legacy?.threads.find((t) => t.id === requestedId) ?? null : null;

  // Lazy history: a thread's messages are read when it is opened.
  useEffect(() => {
    if (!controller || !ready) return;
    if (!threadId) return controller.closeThread();
    void controller.openThread(threadId);
    if (fixture) return;
    const refresh = () => {
      const current = controller.getSnapshot().details[threadId]?.request;
      if (!current || current.polling || current.phase === "checking" || current.phase === "submitting") return;
      void controller.openThread(threadId);
    };
    const visible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [controller, ready, threadId, fixture]);

  // Draft prepared by another screen (dashboard, documents, project page). Those screens use the legacy demo
  // dataset: a project id that the Web API v2 test data does not have is NOT mapped to another project.
  // Nothing here sends: the draft only fills the composer; the user confirms the request.
  useEffect(() => {
    if (!legacy?.pendingDraft || !ready || !controller) return;
    const { text, projectId, scenarioId, origin } = legacy.pendingDraft;
    setDraft(text);
    setPreviewScenario(scenarioId);
    setFixtureAnswer(defaultFixtureAnswer(scenarioId));
    setDraftOrigin(origin ?? null);
    // The draft outranks the route's own project for the route it arrived on.
    setDecidedRouteKey(routeKey);
    if (projectId && controller.projectById(projectId)) {
      setDraftProjectId(projectId);
      setProjectNotice(null);
      selectProject(projectId);
    } else {
      setDraftProjectId(null);
      setProjectNotice(projectId ? unresolvedProjectNotice(projectId, legacyProjects?.get(projectId)?.name ?? null, fixture) : null);
    }
    legacy.consumeDraft();
    requestAnimationFrame(() => composerRef.current?.focus());
  }, [legacy, legacyProjects, ready, controller, selectProject, routeKey, fixture]);

  // A thread route needs no project decision; leaving it means the next new-conversation route is decided afresh
  // (e.g. `?new=1&project=A` → thread → Back to `?new=1&project=A` applies A again).
  useEffect(() => {
    if (!isNew) setDecidedRouteKey(routeKey);
  }, [isNew, routeKey]);

  // Project of a new conversation, re-decided on every route change (also without a remount):
  // `?new=1&project=<id>` → exactly that project, or an EMPTY selector with a notice (never a fallback);
  // `?new=1` → the session's selected brand (a stale one only gets a notice), else the first active project.
  // A pending draft is applied first (effect above). Nothing here sends anything.
  useEffect(() => {
    if (!isNew || !ready || !controller || legacy?.pendingDraft || decidedRouteKey === routeKey) return;
    setDecidedRouteKey(routeKey);
    // A draft's origin belonged to the route it arrived on.
    setDraftOrigin(null);
    if (documentEdit && documentEdit.projectId === urlProjectId && controller.projectById(documentEdit.projectId)) {
      setDraftProjectId(documentEdit.projectId);
      setProjectNotice(null);
      selectProject(documentEdit.projectId);
      requestAnimationFrame(() => composerRef.current?.focus());
      return;
    }
    if (urlProjectId) {
      if (controller.projectById(urlProjectId)) {
        setDraftProjectId(urlProjectId);
        setProjectNotice(null);
        selectProject(urlProjectId);
      } else {
        setDraftProjectId(null);
        setProjectNotice(unresolvedProjectNotice(urlProjectId, legacyProjects?.get(urlProjectId)?.name ?? null, fixture));
      }
      return;
    }
    if (selectedProjectId) {
      if (selectedProject) {
        setDraftProjectId(selectedProject.project.id);
        setProjectNotice(null);
      } else {
        setDraftProjectId(null);
        setProjectNotice(unresolvedProjectNotice(selectedProjectId, legacyProjects?.get(selectedProjectId)?.name ?? null, fixture));
      }
      return;
    }
    const first = state.projects.find((p) => p.project.status === "active");
    setDraftProjectId(first?.project.id ?? null);
    setProjectNotice(null);
  }, [isNew, ready, controller, legacy?.pendingDraft, documentEdit, decidedRouteKey, routeKey, urlProjectId, selectedProjectId, selectedProject, legacyProjects, state.projects, selectProject, fixture]);

  const projectId = summary ? summary.projectId : draftProjectId;
  // A thread and a new conversation each retain their own unsent text and composer options.
  const scope = state.orgId && projectId ? state.orgId + ":" + projectId : null;
  const composerScope = !scope ? null : summary ? scope + ":thread:" + summary.id
    : isNew && decidedRouteKey === routeKey ? scope + (documentEdit ? ":document:" + documentEdit.id : ":new") : null;
  const activeComposerScope = useRef<string | null>(null);
  activeComposerScope.current = composerScope;
  const recovered = !fixture && summary ? controller?.rejectedDraft(summary.id) : undefined;
  const session = useContext(DraftSession);
  const allowed = useMemo(() => session && !fixture && ready ? allowedScopes(state) : undefined,
    [session, fixture, ready, state.orgId, state.projects, state.threads, state.details]);
  const version = composerScope && allowed?.get(composerScope);
  const draftReadOnly = !fixture && (!composerScope || state.creating || (!!session && !documentEdit && !version));
  const canRestore = isNew || (detail?.status === "ready" && threadId && controller?.canStartNormalRequest(threadId));
  const draftRevision = recovered?.draftRevision;
  const original = recovered?.text;
  const rejectedKey = recovered?.rejectedKey;
  useLayoutEffect(() => {
    if (!session || !allowed || !state.orgId) return;
    const org = state.orgId;
    const saved = reconcileTabDrafts(session, org, allowed,
      canRestore ? composerScope : null, draftRevision, original);
    setDrafts(previous => {
      const filtered = Object.entries(previous).filter(([key, draft]) =>
        !draft.version || !key.startsWith(org + ":") || (allowed.get(key) === draft.version &&
          !(canRestore && key === composerScope && draft.rejectedKey && draft.rejectedKey !== rejectedKey)));
      const next = filtered.length === Object.keys(previous).length ? previous : Object.fromEntries(filtered);
      return saved && composerScope && !next[composerScope] ? { ...next, [composerScope]: { ...saved, rejectedKey } } : next;
    });
  }, [session, allowed, state.orgId, composerScope, canRestore, original, draftRevision, rejectedKey, setDrafts]);
  const projectDraft = (composerScope && drafts[composerScope]) ||
    (recovered ? { ...recovered, scenario: null } : EMPTY_COMPOSER_DRAFT);
  const composerText = documentEdit ? (composerScope && drafts[composerScope] ? projectDraft.text : documentEdit.prompt)
    : fixture ? draft : projectDraft.text;
  const imageRequest = fixture ? previewImageRequest : !documentEdit && projectDraft.image;
  const draftScenario = fixture ? previewScenario : documentEdit ? null : projectDraft.scenario;

  function confirmReplacement() {
    return fixture || !composerText.trim() || window.confirm("Заменить набранный текст? Текущий черновик будет потерян.");
  }

  function updateScopedDraft(update: Partial<CabinetComposerDraft>) {
    if (!composerScope || draftReadOnly) return;
    const draft = { ...projectDraft, ...update };
    if (session && version) {
      draft.version = version;
      draft.saved = Date.now();
      // Store only a user's subsequent edit. The rejection and its retry key stay in the operation store.
      const revision = draft.rejectedKey && draft.rejectedKey === rejectedKey ? draftRevision : undefined;
      const text = draft.memoryOnly || (draft.rejectedKey && !revision) ? "" : revision && draft.text === original ? null : draft.text;
      saveTabDraft(session, { scope: composerScope, version }, text, draft.image, draft.saved, revision);
    }
    setDrafts(existing => ({ ...existing, [composerScope]: draft }));
  }

  function setComposerText(text: string) {
    if (fixture) setDraft(text);
    else updateScopedDraft({ text });
  }

  function setImageRequest(image: boolean) {
    if (fixture) setPreviewImageRequest(image);
    else if (!documentEdit) updateScopedDraft({ image });
  }

  // An open thread makes its project the session's brand (Dashboard and Projects then show the same one).
  const summaryProjectId = summary?.projectId ?? null;
  useEffect(() => {
    if (summaryProjectId) selectProject(summaryProjectId);
  }, [summaryProjectId, selectProject]);
  const projectView = controller?.projectById(projectId) ?? null;
  const project = projectView?.project ?? null;
  const notFound = viewStatus === "ready" && !isNew && !!threadId && detail?.status === "not_found";
  const listItems: ThreadListItem[] = useMemo(
    () =>
      threads.map((t) => ({
        id: t.id,
        title: t.title,
        projectId: t.projectId,
        updatedAt: t.updatedAt,
        requestState: threadAttention(t, state.details[t.id]),
      })),
    [threads, state.details],
  );
  const listProjects = useMemo(() => state.projects.map((p) => ({ id: p.project.id, name: p.project.name, color: p.project.color })), [state.projects]);

  function retry() {
    if (demoView !== "live") account?.setDemoView("live");
    else void controller?.reload();
  }

  function startNew() {
    setDraft("");
    setPreviewScenario(null);
    setProjectNotice(null);
    setDraftOrigin(null);
    if (summary) {
      // A new conversation from an open thread stays in that thread's project.
      setDraftProjectId(summary.projectId);
      setDecidedRouteKey("new:");
    } else {
      // Re-decide for the target route (also when it is the current one).
      setDecidedRouteKey(null);
    }
    setHistoryOpen(false);
    router.push("/workspace?new=1", { scroll: false });
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  function applyScenario(id: ScenarioId) {
    const scenario = scenarioById.get(id);
    if (!scenario || draftReadOnly || state.creating || !confirmReplacement()) return;
    const text = scenarioPrompt(scenario, project?.name);
    if (fixture) {
      setDraft(text);
      setPreviewImageRequest(false);
      if (!summary && !documentEdit) setPreviewScenario(id);
    } else {
      updateScopedDraft({ text, image: false, scenario: documentEdit ? null : id });
    }
    setFixtureAnswer(defaultFixtureAnswer(id));
    setContextOpen(false);
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  // API limits count Unicode code points in the trimmed message, including line breaks.
  const limit = documentEdit ? DOCUMENT_AI_PROMPT_LIMIT : imageRequest ? 4000 : 12000;
  const tooLong = [...composerText.trim()].length > limit;

  async function send() {
    const text = composerText.trim();
    if (!text || !controller || (!fixture && !composerScope) || tooLong) return;
    const image = !documentEdit && imagesEnabled && imageRequest ? { variants: 1 } : undefined;
    const competitorUrl = fixture || image ? undefined : competitorSource(draftScenario, text, project?.name);
    function handOff() {
      if (session && composerScope && projectDraft.saved !== undefined) {
        removeSubmittedDraft(session, composerScope, projectDraft.saved);
      }
    }
    if (summary) {
      handOff();
      if (fixture) setComposerText("");
      else if (composerScope) setDrafts((existing) => {
        const next = { ...existing };
        delete next[composerScope];
        return next;
      });
      await controller.submit(summary.id, composerText, fixture ? fixtureAnswer : undefined, image, projectDraft.rejectedKey,
        !!session && !projectDraft.memoryOnly && (!projectDraft.rejectedKey || !!draftRevision), competitorUrl);
      return;
    }
    if (!draftProjectId || (documentEdit && draftProjectId !== documentEdit.projectId)) return;
    const result = await controller.createThreadAndSubmit({ allowDraftEdit: !!session && !documentEdit, projectId: draftProjectId, text: composerText, scenario: fixture ? fixtureAnswer : undefined, image, competitorUrl });
    if ("threadId" in result) {
      handOff();
      if (documentEdit) documentEdit.onThreadCreated(result.threadId);
      if (!fixture && composerScope) setDrafts((existing) => {
        if (existing[composerScope] !== projectDraft) return existing;
        const next = { ...existing };
        delete next[composerScope];
        return next;
      });
      if (!fixture && activeComposerScope.current !== composerScope) return;
      if (fixture) {
        setDraft("");
        setPreviewScenario(null);
        setDraftOrigin(null);
      }
      const next = new URLSearchParams({ thread: result.threadId });
      if (documentEdit) next.set("documentEdit", documentEdit.id);
      router.replace("/workspace?" + next.toString(), { scroll: false });
    } else {
      notify({ tone: "info", title: "Запрос не отправлен", description: result.error.text });
    }
  }

  // Why the composer cannot send right now (null = it can).
  const missingBrand = !fixture && !!projectView?.canSubmit && !project?.description.trim();
  const disabledReason = !fixture && isNew && decidedRouteKey !== routeKey ? "Выбираем проект…"
    : missingBrand ? "Добавьте описание продукта в настройках бренда."
    : composerBlockReason({ controller, isNew: !summary, draftProjectId, projectCanSubmit: !!projectView?.canSubmit && project?.status !== "archived", threadId: summary?.id ?? null, detail, kind: summary?.kind ?? "copilot", creating: state.creating });
  const execution = detail?.request.execution ?? null;
  const latestNeedsInput = execution?.canAnswerClarification ? execution.requestKey : null;
  const title = summary ? summary.title : "Новый диалог";
  const selectableProjects = state.projects.filter((p) => p.project.status !== "archived" || p.project.id === projectId);

  const chatNotice = !fixture && !chatEnabled && !imageRequest && projectView?.canSubmit
    ? "Свободный диалог недоступен. Можно отправить задачу для Copilot, например запросить стратегию или расчёт."
    : null;
  const origin = documentEdit?.origin ?? draftOrigin;
  const threadList = (onNavigate?: () => void) => (
    <ThreadList threads={listItems} projects={listProjects} status={viewStatus} onRetry={retry} activeId={summary?.id ?? null} onNew={startNew} onNavigate={onNavigate} />
  );

  return (
    <div className={styles.workspace}>
      <aside className={styles.historyPane} aria-label="История диалогов">
        {threadList()}
      </aside>

      <section className={styles.chat} aria-label="Диалог с AI">
        <header className={styles.chatHeader}>
          <IconButton icon={History} label="История диалогов" className={styles.historyToggle} onClick={() => setHistoryOpen(true)} />
          <div className={styles.chatTitleBlock}>
            <h1 className={styles.chatTitle} title={title}>
              {title}
            </h1>
            <div className={styles.chatMeta}>
              <Select
                controlSize="sm"
                aria-label="Проект для запроса"
                value={projectId ?? ""}
                onChange={(e) => {
                  setDraftProjectId(e.target.value || null);
                  if (e.target.value) {
                    setProjectNotice(null);
                    selectProject(e.target.value);
                  }
                }}
                wrapperClassName={styles.brandSelect}
                disabled={viewStatus !== "ready" || !!summary || !!documentEdit}
                title={summary || documentEdit ? "Проект этого запроса не меняется" : undefined}
              >
                <option value="">Выберите проект</option>
                {selectableProjects.map((p) => (
                  <option key={p.project.id} value={p.project.id}>
                    {p.project.name}
                  </option>
                ))}
              </Select>
              {!summary && draftScenario && (
                <Badge tone="ai" className={styles.scenarioBadge}>
                  {scenarioById.get(draftScenario)?.title}
                </Badge>
              )}
              {fixture && <Badge tone="outline" size="sm" icon={FlaskConical} className={styles.scenarioBadge} title={FIXTURE_LABEL}>
                Тестовые данные
              </Badge>}
            </div>
          </div>
          <div className={styles.chatActions}>
            {!fixture && summary && renderThreadShare?.(summary)}
            {!fixture && controller && summary && (summary.canRename || summary.canRemove) && (
              <ThreadActions key={summary.id} thread={summary} controller={controller} onRemoved={() => {
                if (displayedThreadId.current === summary.id) {
                  router.replace(`/workspace?new=1&project=${summary.projectId}`, { scroll: false });
                }
              }} />
            )}
            <IconButton icon={PanelRight} label="Контекст бренда" className={styles.contextToggle} onClick={() => setContextOpen(true)} />
            <Button icon={MessageSquarePlus} size="sm" onClick={startNew} className={styles.newButton}>
              Новый диалог
            </Button>
          </div>
        </header>

        <div className={styles.chatBody}>
          {viewStatus === "loading" && <ChatSkeleton />}
          {viewStatus === "error" && (
            <ErrorState onRetry={retry} title="Не удалось открыть AI Workspace" description={fixture ? "Тестовые данные временно недоступны. Попробуйте ещё раз." : "Не удалось загрузить доступные проекты и диалоги. Попробуйте ещё раз."} />
          )}
          {notFound && (
            <EmptyState
              icon={SearchX}
              title={legacyThread ? "Этот диалог из старого демо-набора" : "Диалог не найден"}
              description={
                legacyThread
                  ? `«${legacyThread.title}» есть только в прежнем демо-наборе (старая ссылка). Обзор, Проекты и AI Workspace теперь работают с тестовыми данными Web API v2, где такого диалога нет.`
                  : fixture ? "В тестовых данных Web API v2 нет такого диалога или нет доступа к нему. Тестовые данные сбрасываются при перезагрузке страницы." : "Проверьте ссылку и доступ к проекту."
              }
              action={
                <Button variant="primary" onClick={startNew}>
                  Начать новый диалог
                </Button>
              }
            />
          )}
          {viewStatus === "ready" && !notFound && summary && detail && (
            <ThreadMessages
              threadId={summary.id}
              fixture={fixture}
              detail={detail}
              latestNeedsInputKey={latestNeedsInput}
              canAct={projectView?.canSubmit ?? false}
              controller={controller}
              onRephrase={() => {
                if (disabledReason) {
                  router.push(`/workspace?new=1&project=${summary.projectId}`, { scroll: false });
                  return;
                }
                if (!confirmReplacement()) return;
                setComposerText(lastUserText(detail));
                composerRef.current?.focus();
              }}
              renderMentor={renderMentor}
              renderDocument={projectView?.canEdit && project?.status !== "archived" && renderDocument
                ? (message) => renderDocument(summary.projectId, message) : undefined}
            />
          )}
          {viewStatus === "ready" && !notFound && threadId && !summary && detail?.status === "error" && (
            <ErrorState title="Диалог не загрузился" onRetry={() => void controller?.openThread(threadId)} />
          )}
          {viewStatus === "ready" && !notFound && threadId && !detail && <ChatSkeleton />}
          {viewStatus === "ready" && !notFound && !threadId && <NewThreadIntro brandName={project?.name} onPick={applyScenario} fixture={fixture} disabled={draftReadOnly} />}
        </div>

        {viewStatus === "ready" && !notFound && (
          <>
            {origin && !summary && (
              <p className={cx(stateStyles.notice, stateStyles.status)} role="status">
                <span className={stateStyles.statusText}>
                  <Info size={14} aria-hidden /> Черновик из раздела <Link href={origin.href}>«{origin.label}»</Link>. Ничего не
                  отправлено: проверьте проект и текст, затем нажмите «Отправить».
                </span>
              </p>
            )}
            {projectNotice && !summary && (
              <p className={cx(stateStyles.notice, stateStyles.status, stateStyles.statusWarning)} role="status">
                <span className={stateStyles.statusText}>
                  <Info size={14} aria-hidden /> {projectNotice}
                </span>
              </p>
            )}
            {summary && detail?.restartedFrom && (
              <p className={cx(stateStyles.notice, stateStyles.status)} role="note">
                <span className={stateStyles.statusText}>
                  <Info size={14} aria-hidden /> Новый запрос начат в отдельном диалоге. Прежний запрос в диалоге{" "}
                  <Link href={`/workspace?thread=${detail.restartedFrom.threadId}`}>«{detail.restartedFrom.title}»</Link> не отменён и не
                  заменён: он продолжает выполняться, и его статус проверяется там отдельно.
                </span>
              </p>
            )}
            {summary && detail && controller && (
              <div className={styles.composer}>
                <RequestStatus
                  request={detail.request}
                  fixture={fixture}
                  canAct={projectView?.canSubmit ?? false}
                  actions={{
                    onCheckStatus: () => void controller.checkStatus(summary.id),
                    onStopWaiting: () => controller.stopWaiting(summary.id),
                    onResumeWaiting: () => void controller.resumeWaiting(summary.id),
                    onCancelPending: () => void controller.cancelPending(summary.id),
                    onResubmitSameKey: () => void controller.resubmitSameKey(summary.id),
                    onStartNew: () => setStartNewOpen(true),
                  }}
                />
              </div>
            )}
            <Composer
              ref={composerRef}
              value={composerText}
              readOnly={draftReadOnly}
              showAttachmentPlaceholder={fixture}
              onChange={setComposerText}
              onSubmit={() => void send()}
              disabled={!!disabledReason || tooLong}
              disabledReason={disabledReason ?? (tooLong
                ? imageRequest ? "Описание изображения должно быть не длиннее 4 000 символов." : "Запрос должен быть не длиннее 12 000 символов."
                : undefined)}
              placeholder={imageRequest ? "Опишите изображение…" : "Опишите задачу для AI…"}
              note={fixture ? PREVIEW_NOTE : recovered && detail?.request.phase !== "refused" && composerText === recovered.text
                ? "Текст отклонённого запроса восстановлен. Проверьте его и нажмите «Отправить» для повтора." : chatNotice}
              toolbar={imagesEnabled && !documentEdit ? (
                <label className={stateStyles.simBar}>
                  <input type="checkbox" disabled={draftReadOnly} checked={imageRequest} onChange={(event) => setImageRequest(event.target.checked)} />
                  Создать изображение
                </label>
              ) : fixture &&
                <div className={stateStyles.simBar}>
                  <FlaskConical size={14} aria-hidden />
                  <label htmlFor="workspace-fixture-answer" className={stateStyles.simLabel}>Тестовый ответ сервера:</label>
                  <Select
                    id="workspace-fixture-answer"
                    controlSize="sm"
                    wrapperClassName={stateStyles.simSelect}
                    value={fixtureAnswer}
                    onChange={(e) => setFixtureAnswer(e.target.value as SubmitScenario)}
                  >
                    {FIXTURE_ANSWERS.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </Select>
                </div>
              }
            />
            {missingBrand && project && <p className={stateStyles.notice}><Link href={`/projects/${project.id}`}>Настроить бренд</Link></p>}
          </>
        )}
      </section>

      <aside className={styles.contextPane} aria-label="Контекст бренда">
        <ContextPanel project={project} scenariosDisabled={draftReadOnly} onUseScenario={applyScenario} emptyDescription="Выберите проект в шапке диалога." />
      </aside>

      <Dialog open={historyOpen} onClose={() => setHistoryOpen(false)} title="История диалогов" variant="sheet" side="left" size="sm">
        {threadList(() => setHistoryOpen(false))}
      </Dialog>
      <Dialog open={contextOpen} onClose={() => setContextOpen(false)} title="Контекст бренда" variant="sheet">
        <ContextPanel project={project} scenariosDisabled={draftReadOnly} onUseScenario={applyScenario} emptyDescription="Выберите проект в шапке диалога." />
      </Dialog>
      {summary && controller && (
        <StartNewRequestDialog
          open={startNewOpen}
          text={detail?.request.pendingMessage ?? lastUserText(detail)}
          warning={
            execution?.newRequestWarning ??
            "Прежняя генерация могла состояться, поэтому результат может быть создан повторно (и повторно учтён в лимитах)."
          }
          inNewThread={execution?.status === "running_overdue" || execution?.status === "running" || execution?.status === "queued" || execution?.status === "pending"}
          onCancel={() => setStartNewOpen(false)}
          onConfirm={async () => {
            setStartNewOpen(false);
            const result = await controller.startNewRequest(summary.id, {}, { acknowledgeMayRegenerate: true }, fixture ? fixtureAnswer : undefined);
            if (result && result.threadId !== summary.id) router.replace(`/workspace?thread=${result.threadId}`, { scroll: false });
          }}
        />
      )}
    </div>
  );
}

/** Why a handed-over project id is not used. The selector stays empty: no other project is chosen. */
function unresolvedProjectNotice(projectId: string, legacyName: string | null, fixture: boolean): string {
  if (!fixture) return "Проект из ссылки недоступен. Выберите проект для запроса.";
  const tail = "Выберите проект вручную — запрос не будет отправлен в другой проект автоматически.";
  if (legacyName) return `Проект ${quoted(legacyName)} из демо-набора документов не связан с проектами тестовых данных Web API v2. ${tail}`;
  return `Проект из ссылки или черновика не найден в тестовых данных Web API v2 или у вас нет к нему доступа. ${tail}`;
}

function lastUserText(detail: ThreadDetailView | null): string {
  const last = [...(detail?.messages ?? [])].reverse().find((m) => m.role === "user");
  return last?.role === "user" ? last.text : "";
}

function composerBlockReason(input: {
  controller: WorkspaceV2Controller | null;
  isNew: boolean;
  draftProjectId: string | null;
  projectCanSubmit: boolean;
  threadId: string | null;
  detail: ThreadDetailView | null;
  kind: string;
  creating: boolean;
}): string | null {
  if (!input.controller) return "Загружаем проекты и диалоги…";
  if (input.isNew) {
    if (!input.draftProjectId) return "Выберите проект, чтобы отправить запрос.";
    if (!input.projectCanSubmit) return SUBMISSION_UNAVAILABLE;
    if (input.creating) return "Создаём диалог…";
    return null;
  }
  if (input.detail?.status === "error") return "Не удалось загрузить диалог. Повторите загрузку истории.";
  if (!input.threadId || !input.detail || input.detail.status !== "ready") return "Загружаем диалог…";
  if (input.kind !== "copilot") return "Свободный веб-чат появится на следующих этапах. Сейчас доступны только Copilot-сценарии.";
  if (!input.projectCanSubmit) return SUBMISSION_UNAVAILABLE;
  const { phase, execution, refusal } = input.detail.request;
  if (phase === "checking") return "Проверяем статус…";
  if (phase === "submitting") return "Запрос отправляется…";
  if (refusal?.reason === "store_unavailable") return "Сохранённые запросы этого браузера не прочитаны. Нажмите «Проверить статус» выше.";
  const status = execution?.status;
  if (phase === "unknown" || status === "ambiguous") return "Исход запроса не подтверждён. Проверьте статус выше.";
  if (input.controller.canStartNormalRequest(input.threadId)) return null;
  if (status === "queued") return "Повторно отправлять запрос не нужно.";
  if (status === "pending") return "Запрос сохранён. Проверьте его статус перед новой отправкой.";
  if (status === "running" || status === "running_overdue") return "В этом диалоге выполняется запрос. Дождитесь результата.";
  if (status === "expired" && execution?.nextAction === "start_new_request") return "Чтобы продолжить, начните новый запрос выше.";
  if (status === "expired" && execution?.nextAction === "none") return "Повтор недоступен. Если нужен результат, обратитесь в поддержку.";
  if (phase === "settled" && status !== "expired") return SUBMISSION_UNAVAILABLE;
  return "Исход предыдущего запроса не подтверждён. Проверьте статус или явно начните новый запрос выше.";
}

function ThreadMessages({
  threadId,
  fixture,
  detail,
  latestNeedsInputKey,
  canAct,
  controller,
  onRephrase,
  renderMentor,
  renderDocument,
}: {
  threadId: string;
  fixture: boolean;
  detail: ThreadDetailView;
  latestNeedsInputKey: string | null;
  canAct: boolean;
  controller: WorkspaceV2Controller | null;
  onRephrase: () => void;
  renderMentor?: (messageId: string) => ReactNode;
  renderDocument?: (message: AssistantMessageView) => ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastRef = useRef<HTMLLIElement>(null);
  const prevThread = useRef<string | null>(null);
  const prevLastSeq = useRef(0);
  const count = detail.messages.length;
  const lastSeq = detail.messages.at(-1)?.seq ?? 0;

  useEffect(() => {
    const switched = prevThread.current !== threadId;
    const appended = lastSeq > prevLastSeq.current;
    prevThread.current = threadId;
    prevLastSeq.current = lastSeq;
    const container = scrollRef.current;
    const last = lastRef.current;
    if (switched && container && last) {
      // Scroll only the message list (scrollIntoView would also scroll the page).
      container.scrollTop += last.getBoundingClientRect().top - container.getBoundingClientRect().top - 16;
    } else if (appended && container) {
      container.scrollTo?.({ top: container.scrollHeight, behavior: "smooth" });
    }
  }, [threadId, lastSeq]);

  if (detail.status === "loading" && count === 0) return <ChatSkeleton />;
  if (detail.status === "error") {
    return <ErrorState onRetry={() => void controller?.openThread(threadId)} title="История диалога не загрузилась" description="Попробуйте открыть диалог ещё раз." />;
  }
  if (count === 0) {
    const pending = detail.request.phase !== "idle";
    return (
      <div className={styles.messages}>
        <EmptyState
          compact
          tone="ai"
          icon={Sparkles}
          title={pending ? "Сообщений пока нет" : "Диалог пуст"}
          description={
            pending
              ? "Сообщения появятся, когда сервер подтвердит запрос."
              : "Опишите задачу в поле ввода."
          }
        />
      </div>
    );
  }

  const lastAssistantId = [...detail.messages].reverse().find((m) => m.role === "assistant")?.id;
  const submitting = detail.request.phase === "submitting";

  return (
    <div className={styles.messages} ref={scrollRef}>
      {detail.previousBeforeSeq !== null && (
        <div className={styles.olderMessages}>
          <Button size="sm" disabled={detail.olderStatus === "loading"} onClick={() => void controller?.loadOlderMessages(threadId)}>
            {detail.olderStatus === "loading" ? "Загружаем историю…" : "Загрузить предыдущие сообщения"}
          </Button>
          {detail.olderStatus === "error" && <p role="alert">Предыдущие сообщения не загрузились. Попробуйте ещё раз.</p>}
        </div>
      )}
      <ol className={styles.messageList} role="log" aria-label="Сообщения">
        {detail.messages.map((m, i) => (
          <li key={m.id} ref={i === count - 1 ? lastRef : undefined} className={styles.messageItem}>
            <MessageView
              message={m}
              fixture={fixture}
              onReopen={m.role === "assistant" ? () => void controller?.openResult(threadId, m.id) : undefined}
              documentAction={m.role === "assistant" ? renderDocument?.(m) : null}
              mentor={m.role === "assistant" && m.result.status === "available" && m.result.mentorAvailable ? renderMentor?.(m.id) : null}
              clarification={
                m.role === "assistant" &&
                m.id === lastAssistantId &&
                latestNeedsInputKey &&
                canAct &&
                m.result.status === "available" &&
                m.result.clarification ? m.result.clarification.requiresRephrase ? (
                  <Button size="sm" onClick={onRephrase}>Исправить запрос</Button>
                ) : (
                  <ClarificationForm
                    clarification={m.result.clarification}
                    disabled={submitting}
                    onSubmit={(answer) => void controller?.answerClarification(threadId, answer)}
                  />
                ) : null
              }
            />
          </li>
        ))}
      </ol>
    </div>
  );
}

function MessageView({ message, fixture, onReopen, clarification, mentor, documentAction }: {
  message: ThreadMessageView; fixture: boolean; onReopen?: () => void; clarification: ReactNode; mentor?: ReactNode; documentAction?: ReactNode;
}) {
  const source = message.sourceChannel === "telegram" ? <span className={styles.messageSource}>Telegram</span> : null;
  if (message.role === "user") {
    return (
      <div className={styles.userMessage}>
        {message.revision > 1 && <span className={stateStyles.revisionNote}>Уточнение к запросу · версия {message.revision}</span>}
        <div className={styles.userBubble}>
          {message.text}
          {message.context.length > 0 && (
            <ul className={stateStyles.contextList}>
              {message.context.map((c) => (
                <li key={c.label}>
                  {c.label}: {c.value}
                </li>
              ))}
              {message.confirmedStatements > 0 && <li>Подтверждено утверждений с сайта: {message.confirmedStatements}</li>}
            </ul>
          )}
        </div>
        <div className={styles.messageMeta}>
          <span>{message.author.isSelf ? "Вы" : (message.author.displayName ?? "Участник")}</span>
          {source}
          <time dateTime={message.createdAt}>{formatTime(message.createdAt)}</time>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.aiMessage}>
      <div className={styles.aiHeader}>
        <LogoMark size={26} />
        <span className={styles.aiName}>Brenvio Copilot</span>
        {source}
        {fixture && <Badge tone="outline" size="sm" icon={FlaskConical} title={FIXTURE_LABEL}>
          Тестовые данные
        </Badge>}
        <time className={styles.aiTime} dateTime={message.createdAt}>
          {formatTime(message.createdAt)}
        </time>
      </div>
      <WorkspaceResultCard view={message.result} onReopen={onReopen} fixture={fixture}>
        {clarification}
        {mentor}
        {documentAction}
      </WorkspaceResultCard>
    </div>
  );
}

function NewThreadIntro({ brandName, onPick, fixture, disabled }: { brandName?: string; onPick: (id: ScenarioId) => void; fixture: boolean; disabled: boolean }) {
  return (
    <div className={styles.messages}>
      <div className={styles.intro}>
        <span className={styles.introMark} aria-hidden>
          <Sparkles size={22} />
        </span>
        <h2 className={styles.introTitle}>С чего начнём{brandName ? ` для ${quoted(brandName)}` : ""}?</h2>
        <p className={styles.introText}>
          {fixture
            ? "Выберите Copilot-сценарий — мы подставим формулировку запроса. Ответы в этой версии берутся из тестовых данных."
            : "Опишите задачу или выберите шаблон запроса. Его можно изменить перед отправкой. В зависимости от задачи вы получите ответ чата, результат модуля или уточняющий вопрос."}
        </p>
        <ul className={styles.introGrid}>
          {scenarios.map((s) => {
            const Icon = s.icon;
            return (
              <li key={s.id}>
                <button type="button" disabled={disabled} className={styles.introCard} onClick={() => onPick(s.id)}>
                  <span className={styles.scenarioIcon} aria-hidden>
                    <Icon size={17} />
                  </span>
                  <span className={styles.introCardTitle}>{s.title}</span>
                  <span className={styles.introCardText}>{s.description}</span>
                </button>
              </li>
            );
          })}
        </ul>
        {fixture && <p className={cx(styles.introText, styles.introFootnote)}>{FIXTURE_LABEL}</p>}
      </div>
    </div>
  );
}

function ChatSkeleton() {
  return (
    <LoadingRegion label="Загрузка диалога" className={styles.messages}>
      <div className={styles.messageList}>
        <div className={styles.userMessage}>
          <Skeleton width={320} height={56} radius={14} />
        </div>
        <div className={styles.aiMessage}>
          <Skeleton width={180} height={14} />
          <Skeleton height={14} style={{ marginTop: 14 }} />
          <Skeleton width="85%" height={14} style={{ marginTop: 8 }} />
          <Skeleton height={220} radius={12} style={{ marginTop: 18 }} />
        </div>
      </div>
    </LoadingRegion>
  );
}
