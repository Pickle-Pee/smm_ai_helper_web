import type { Metadata } from "next";
import { TelegramLogin } from "@/features/account/TelegramLogin";

export const metadata: Metadata = { title: "Вход через Telegram" };

export default async function TelegramLoginPage({ searchParams }: { searchParams: Promise<{ session?: string }> }) {
  return <TelegramLogin sessionEnded={(await searchParams).session === "ended"} />;
}
