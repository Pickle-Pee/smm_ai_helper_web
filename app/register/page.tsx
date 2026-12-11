import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EmailAuthPage } from "@/features/account/EmailAuthPage";
import { EMAIL_AUTH_UI_ENABLED } from "@/lib/cabinet-mode";

export const metadata: Metadata = { title: "Регистрация" };

export default async function Page({ searchParams }: {
  searchParams: Promise<{ verification?: string | string[] }>;
}) {
  if (!EMAIL_AUTH_UI_ENABLED) notFound();
  const { verification } = await searchParams;
  return <EmailAuthPage mode="register" startWithResend={verification === "retry"} />;
}
