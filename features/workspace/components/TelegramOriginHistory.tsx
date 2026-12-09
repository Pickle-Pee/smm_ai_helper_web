"use client";

import { useCallback, useEffect, useState } from "react";
import { History } from "lucide-react";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { useCabinetResource } from "@/features/projects/cabinet";
import type { CabinetApi } from "@/lib/api/v2/cabinet";
import { isWebApiError } from "@/lib/api/v2/errors";
import styles from "./TelegramThreadShare.module.css";

type HistoryApi = Pick<CabinetApi, "getTelegramOriginHistory">;

export function TelegramOriginHistory({ api, threadId }: { api: HistoryApi; threadId: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <IconButton icon={History} label="Исходная история Telegram" onClick={() => setOpen(true)} />
    <Dialog open={open} onClose={() => setOpen(false)} title="Исходная история Telegram"
      description="Сохранённые сообщения исходного диалога доступны для просмотра."
      footer={<Button onClick={() => setOpen(false)}>Закрыть</Button>}>
      <OriginHistoryPage api={api} threadId={threadId} />
    </Dialog>
  </>;
}

function OriginHistoryPage({ api, threadId }: { api: HistoryApi; threadId: string }) {
  const [before, setBefore] = useState<number>();
  const load = useCallback(async (signal: AbortSignal) => {
    const page = await api.getTelegramOriginHistory(threadId, { before_id: before }, { signal });
    if (page.thread_id !== threadId) throw new Error("Telegram source history scope mismatch");
    return page;
  }, [api, before, threadId]);
  const { resource, reload } = useCabinetResource(load);

  useEffect(() => {
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [reload]);

  if (resource.status === "loading") return <p role="status">Загружаем исходную историю…</p>;
  if (resource.status === "error") {
    const unavailable = isWebApiError(resource.error) && [403, 404].includes(resource.error.status ?? 0);
    return <>
      <p role="alert">{unavailable ? "Исходная история Telegram недоступна." : "Не удалось загрузить исходную историю."}</p>
      {!unavailable && <Button size="sm" onClick={reload}>Повторить</Button>}
    </>;
  }
  const { items, source_author: author, previous_before_id: previous } = resource.data;
  return <>
    {!items.length && <p>На этой странице нет сообщений.</p>}
    <ol className={styles.sourceMessages}>
      {items.map(({ id, role, text }) => <li key={id}>
        <strong>{role === "user" ? author.display_name ?? "Пользователь Telegram" : "Brenvio"}</strong>
        <p>{text}</p>
      </li>)}
    </ol>
    <div className={styles.sourcePagination}>
      {previous !== null && <Button size="sm" onClick={() => setBefore(previous)}>Более ранние сообщения</Button>}
      {before !== undefined && <Button size="sm" onClick={() => setBefore(undefined)}>К последним сообщениям</Button>}
    </div>
  </>;
}
