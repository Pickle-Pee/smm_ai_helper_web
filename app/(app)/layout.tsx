import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AppProviders } from "@/components/AppProviders";
import { AppShell } from "@/components/shell/AppShell";
import { CabinetShell } from "@/components/shell/CabinetShell";
import { CABINET_ENABLED, LOGIN_PATH } from "@/lib/cabinet-mode";

export default async function AppLayout({ children }: { children: ReactNode }) {
  if (CABINET_ENABLED) {
    // The cookie is only a navigation hint. The cabinet waits for the backend before mounting private views.
    if (!(await cookies()).get("__Host-brenvio_session")?.value) redirect(LOGIN_PATH);
    return <CabinetShell>{children}</CabinetShell>;
  }
  return (
    <AppProviders>
      <AppShell>{children}</AppShell>
    </AppProviders>
  );
}
