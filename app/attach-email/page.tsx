import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EmailAttachmentPage } from "@/features/account/EmailAttachmentPage";
import { EMAIL_ATTACHMENT_UI_ENABLED } from "@/lib/cabinet-mode";

export const metadata: Metadata = { title: "Добавление почты", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default function Page() {
  if (!EMAIL_ATTACHMENT_UI_ENABLED) notFound();
  return <EmailAttachmentPage mode="start" />;
}
