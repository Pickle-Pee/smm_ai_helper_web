import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { EmailAuthPage } from "@/features/account/EmailAuthPage";
import { EMAIL_AUTH_UI_ENABLED } from "@/lib/cabinet-mode";

export const metadata: Metadata = { title: "Вход в Brenvio" };

export default async function Page({ searchParams }: { searchParams: Promise<{ session?: string }> }) {
  if (!EMAIL_AUTH_UI_ENABLED) redirect("/auth/telegram");
  return <EmailAuthPage mode="login" sessionEnded={(await searchParams).session === "ended"} />;
}
