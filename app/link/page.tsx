import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccountLinkPage } from "@/features/account/AccountLinkPage";
import { ACCOUNT_LINK_UI_ENABLED } from "@/lib/cabinet-mode";

export const metadata: Metadata = {
  title: "Подключение Telegram",
  robots: { index: false, follow: false },
};
export const dynamic = "force-dynamic";

export default function Page() {
  if (!ACCOUNT_LINK_UI_ENABLED) notFound();
  return <AccountLinkPage />;
}
