import type { Metadata } from "next";
import { Suspense } from "react";
import { WorkspaceView } from "@/features/workspace/WorkspaceView";
import { CabinetWorkspace } from "@/features/workspace/CabinetWorkspace";
import { ComingSoon } from "@/components/ui/ComingSoon";
import { CABINET_ENABLED, WORKSPACE_UI_ENABLED } from "@/lib/cabinet-mode";

export const metadata: Metadata = { title: "AI Workspace" };

export default function WorkspacePage() {
  if (CABINET_ENABLED && !WORKSPACE_UI_ENABLED) return <ComingSoon title="AI Workspace" description="AI-запросы и история диалогов недоступны в этой версии кабинета." />;
  return (
    <Suspense>
      {CABINET_ENABLED ? <CabinetWorkspace /> : <WorkspaceView />}
    </Suspense>
  );
}
