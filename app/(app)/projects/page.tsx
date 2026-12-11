import type { Metadata } from "next";
import { Suspense } from "react";
import { ProjectsView } from "@/features/projects/ProjectsView";
import { CabinetProjectsView } from "@/features/projects/CabinetProjectsView";
import { CABINET_ENABLED } from "@/lib/cabinet-mode";

export const metadata: Metadata = { title: "Проекты" };

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<{ create?: string | string[] }> }) {
  if (CABINET_ENABLED) return <CabinetProjectsView initialBrandSetup={(await searchParams).create === "brand"} />;
  return (
    <Suspense>
      <ProjectsView />
    </Suspense>
  );
}
