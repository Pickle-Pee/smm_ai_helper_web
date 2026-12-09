"use client";

import { useEffect, useState } from "react";
import { FolderOpen, MessagesSquare } from "lucide-react";
import { ButtonLink } from "@/components/ui/Button";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { ToastProvider } from "@/components/ui/Toast";
import { useCabinetSession } from "@/features/account/CabinetSession";
import { useCabinetProjects } from "@/features/projects/cabinet";
import { selectPendingRequestStore, webLocksThreadLock } from "@/lib/api/v2/pending-store";
import { scopeOf } from "@/lib/api/v2/pending-store-idb";
import { WORKSPACE_IMAGES_UI_ENABLED } from "@/lib/cabinet-mode";
import { WorkspaceScreen } from "./WorkspaceView";
import { TelegramThreadShare } from "./components/TelegramThreadShare";
import { WorkspaceMentor } from "./components/WorkspaceMentor";
import { WorkspaceV2Controller } from "./v2/controller";
import { CabinetWorkspaceControllerProvider } from "./v2/provider";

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
  return <OrganizationWorkspace key={`${userId}:${orgId}`} userId={userId} orgId={orgId} />;
}

function OrganizationWorkspace({ userId, orgId }: { userId: string; orgId: string }) {
  const { api, me } = useCabinetSession();
  const { organization } = useCabinetProjects();
  const [controller, setController] = useState<WorkspaceV2Controller>();
  const [selectedProjectId, selectProject] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let dispose: (() => void) | undefined;
    const principal = { userId, orgId };
    void selectPendingRequestStore({ principal }).then((pendingStore) => {
      if (!active) {
        if (pendingStore.kind === "durable") pendingStore.store.close();
        return;
      }
      const workspace = new WorkspaceV2Controller({ api, threadManagement: api, organizationId: orgId, pendingStore,
        threadLock: webLocksThreadLock(scopeOf(principal)) });
      dispose = () => {
        workspace.dispose();
        if (pendingStore.kind === "durable") pendingStore.store.close();
      };
      setController(workspace);
    });
    return () => { active = false; dispose?.(); };
  }, [api, orgId, userId]);

  if (!controller) return <p role="status">Загружаем диалоги…</p>;
  return (
    <CabinetWorkspaceControllerProvider controller={controller}>
      <ToastProvider>
        <WorkspaceScreen
          selectedProjectId={selectedProjectId}
          selectProject={selectProject}
          imagesEnabled={WORKSPACE_IMAGES_UI_ENABLED}
          renderThreadShare={me.features.telegram_thread_sharing && organization?.organization.kind === "personal"
            ? (thread) => thread.createdBySelf && thread.canRename && controller.projectById(thread.projectId)?.project.status === "active"
              ? <TelegramThreadShare key={thread.id} api={api} threadId={thread.id} /> : null
            : undefined}
          renderMentor={me.features.mentor ? (messageId) => <WorkspaceMentor api={api} messageId={messageId} /> : undefined}
        />
      </ToastProvider>
    </CabinetWorkspaceControllerProvider>
  );
}
