import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EmailAuthPage } from "@/features/account/EmailAuthPage";
import { EMAIL_AUTH_UI_ENABLED } from "@/lib/cabinet-mode";

export const metadata: Metadata = { title: "Подтверждение почты" };

export default function Page() {
  if (!EMAIL_AUTH_UI_ENABLED) notFound();
  return <EmailAuthPage mode="verify" />;
}
