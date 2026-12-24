"use client";

import type { ReactNode } from "react";
import { CabinetSession, useCabinetSession } from "@/features/account/CabinetSession";
import { CabinetProjectsProvider, useCabinetProjects } from "@/features/projects/cabinet";
import { toUiProject } from "@/lib/api/v2/presenters";
import { DOCUMENTS_UI_ENABLED, WORKSPACE_UI_ENABLED } from "@/lib/cabinet-mode";
import { cabinetNav } from "./nav";
import { ComposerDrafts } from "@/features/workspace/ComposerDrafts";
import { AppShell } from "./AppShell";

export function CabinetShell({ children }: { children: ReactNode }) {
  return (
    <CabinetSession>
      <CabinetProjectsProvider>
        <ComposerDrafts><CabinetChrome>{children}</CabinetChrome></ComposerDrafts>
      </CabinetProjectsProvider>
    </CabinetSession>
  );
}

function CabinetChrome({ children }: { children: ReactNode }) {
  const { me } = useCabinetSession();
  const { memberships, organization, projects } = useCabinetProjects();
  return (
    <AppShell cabinet={{
      name: me.user.display_name ?? "Пользователь Brenvio",
      workspaceName: organization?.organization.name,
      navItems: cabinetNav(WORKSPACE_UI_ENABLED && me.features.copilot_requests, DOCUMENTS_UI_ENABLED && me.features.documents),
      status: memberships.status === "ready" ? projects.status : memberships.status,
      projects: projects.status === "ready" ? projects.data.map(toUiProject) : [],
    }}>
      {children}
    </AppShell>
  );
}
