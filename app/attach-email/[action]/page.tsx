import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EmailAttachmentPage } from "@/features/account/EmailAttachmentPage";
import { EMAIL_ATTACHMENT_UI_ENABLED } from "@/lib/cabinet-mode";

export const metadata: Metadata = { title: "Управление почтой", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  if (!EMAIL_ATTACHMENT_UI_ENABLED || (action !== "confirm" && action !== "unlink")) notFound();
  return <EmailAttachmentPage mode={action} />;
}
