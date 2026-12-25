"use client";

import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { FolderOpen, MessagesSquare } from "lucide-react";
import { ButtonLink } from "@/components/ui/Button";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { ToastProvider } from "@/components/ui/Toast";
import { useCabinetSession } from "@/features/account/CabinetSession";
import { useCabinetProjects } from "@/features/projects/cabinet";
import { selectPendingRequestStore, webLocksThreadLock } from "@/lib/api/v2/pending-store";
import { scopeOf } from "@/lib/api/v2/pending-store-idb";
import { DOCUMENTS_UI_ENABLED, WORKSPACE_IMAGES_UI_ENABLED } from "@/lib/cabinet-mode";
import { documentAiPrompt, readDocumentAiIntent, saveDocumentAiIntent } from "@/features/documents/documentAi";
import { documentHref } from "@/features/documents/routes";
import { OfferDocumentSuggestion } from "@/features/documents/OfferDocumentSuggestion";
import { SaveResultDocument } from "@/features/documents/SaveResultDocument";
import { WorkspaceScreen } from "./WorkspaceView";
import { TelegramOriginHistory } from "./components/TelegramOriginHistory";
import { TelegramThreadShare } from "./components/TelegramThreadShare";
import { WorkspaceMentor } from "./components/WorkspaceMentor";
import { WorkspaceV2Controller } from "./v2/controller";
import { CabinetWorkspaceControllerProvider } from "./v2/provider";
import styles from "./Workspace.module.css";

export function CabinetWorkspace() {
  const { me } = useCabinetSession();
  const { memberships, organization, reloadOrganizations } = useCabinetProjects();
  if (!me.features.copilot_requests) return (
    <EmptyState icon={MessagesSquare} title="AI Workspace недоступен"
      description="AI-запросы пока не включены для этой сессии."
      action={<ButtonLink href="/projects">К проектам</ButtonLink>} />
  );
  if (memberships.status === "loading") return <p role="status">Загружаем рабочее пространство…</p>;
  if (memberships.status === "error") return <ErrorState title="Не удалось загрузить рабочее пространство" onRetry={reloadOrganizations} />;
  const orgId = organization?.organization.id;
  if (!orgId) return <EmptyState icon={FolderOpen} title="Нет доступных рабочих пространств" />;
  const userId = String(me.user.id);
  return <OrganizationWorkspace key={`${userId}:${orgId}:${me.session.issued_at}`} userId={userId} orgId={orgId} />;
}

function OrganizationWorkspace({ userId, orgId }: { userId: string; orgId: string }) {
  const { api, me } = useCabinetSession();
  const { organization } = useCabinetProjects();
  const [controller, setController] = useState<WorkspaceV2Controller>();
  const [selectedProjectId, selectProject] = useState<string | null>(null);
  const params = useSearchParams();
  const intentId = params.get("documentEdit");
  const threadId = params.get("thread");
  const initialProjectId = params.get("new") === "1" ? params.get("project") : null;
  const canEditWithAi = DOCUMENTS_UI_ENABLED && me.features.documents && me.features.web_chat;
  const intent = useMemo(() => canEditWithAi ? readDocumentAiIntent(me.user.id, orgId, intentId) : undefined,
    [canEditWithAi, me.user.id, orgId, intentId, threadId]);
  const draft = useMemo(() => intent && !intent.threadId && !threadId && initialProjectId === intent.projectId ? {
    id: intent.id,
    projectId: intent.projectId,
    prompt: documentAiPrompt(intent),
    origin: { label: "К документу", href: documentHref(intent.projectId, intent.documentId) },
    onThreadCreated: (createdThread: string) => { saveDocumentAiIntent(me.user.id, { ...intent, threadId: createdThread }); },
  } : undefined, [intent, initialProjectId, me.user.id, threadId]);

  useEffect(() => {
    let active = true;
    let dispose: (() => void) | undefined;
    const principal = { userId, orgId, sessionIssuedAt: Date.parse(me.session.issued_at) };
    void selectPendingRequestStore({ principal }).then((pendingStore) => {
      if (!active) {
        if (pendingStore.kind === "durable") pendingStore.store.close();
        return;
      }
      const workspace = new WorkspaceV2Controller({ api, threadManagement: api, organizationId: orgId, pendingStore,
        threadLock: webLocksThreadLock(scopeOf(principal)) });
      if (pendingStore.kind === "durable") pendingStore.store.onPeerChange = workspace.onPeerChange;
      dispose = () => {
        workspace.dispose();
        if (pendingStore.kind === "durable") pendingStore.store.close();
      };
      setController(workspace);
    });
    return () => { active = false; dispose?.(); };
  }, [api, orgId, userId, me.session.issued_at]);

  if (!controller) return <p role="status">Загружаем диалоги…</p>;
  return (
    <CabinetWorkspaceControllerProvider controller={controller}>
      <ToastProvider>
        <WorkspaceScreen
          selectedProjectId={selectedProjectId}
          selectProject={selectProject}
          chatEnabled={me.features.web_chat}
          imagesEnabled={WORKSPACE_IMAGES_UI_ENABLED}
          renderThreadShare={me.features.telegram_thread_sharing && organization?.organization.kind === "personal"
            ? (thread) => thread.createdBySelf && thread.canRename && controller.projectById(thread.projectId)?.project.status === "active"
              ? <div key={thread.id} className={styles.telegramActions}>
                {thread.originChannel === "telegram" && me.features.telegram_origin_continuation &&
                  <TelegramOriginHistory api={api} threadId={thread.id} />}
                <TelegramThreadShare api={api} threadId={thread.id}
                  continuation={me.features.telegram_thread_continuation ? api : undefined} />
              </div> : null
            : undefined}
          documentEdit={draft}
          renderDocument={DOCUMENTS_UI_ENABLED && me.features.documents ? (projectId, message) => {
            if (message.result.status !== "available") return null;
            const canOfferEdit = intent?.threadId === threadId && intent?.projectId === projectId && message.result.meta.author.isSelf;
            if (canOfferEdit && message.result.kind === "CHAT_REPLY") {
              const reply = message.result.blocks.find((block) => block.type === "markdown")?.text;
              if (reply?.trim() && intent) return <OfferDocumentSuggestion intent={intent} userId={me.user.id} reply={reply} />;
            }
            return <SaveResultDocument projectId={projectId} orgId={orgId} messageId={message.id} result={message.result} />;
          } : undefined}
          renderMentor={me.features.mentor ? (messageId) => <WorkspaceMentor key={messageId} api={api} messageId={messageId} principal={{ userId, orgId }} /> : undefined}
        />
      </ToastProvider>
    </CabinetWorkspaceControllerProvider>
  );
}
