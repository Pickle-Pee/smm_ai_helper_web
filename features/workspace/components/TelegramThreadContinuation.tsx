"use client";

import { useCallback, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { useCabinetResource } from "@/features/projects/cabinet";
import type { CabinetApi } from "@/lib/api/v2/cabinet";
import { isWebApiError } from "@/lib/api/v2/errors";
import styles from "./TelegramThreadShare.module.css";

export type ContinuationApi = Pick<CabinetApi, "getTelegramContinuation" | "setTelegramContinuation" | "removeTelegramContinuation">;

export function TelegramThreadContinuation({ api, threadId, shareBusy, onBusyChange, onShareRecheck }: {
  api: ContinuationApi; threadId: string; shareBusy: boolean;
  onBusyChange: (busy: boolean) => void; onShareRecheck: () => void;
}) {
  const titleId = useId();
  const load = useCallback((signal: AbortSignal) => api.getTelegramContinuation(threadId, { signal }), [api, threadId]);
  const { resource, reload } = useCabinetResource(load);
  const [written, setWritten] = useState<boolean>();
  const [error, setError] = useState<"share_changed" | "uncertain">();
  const [busy, setBusy] = useState(false);
  const pendingWrite = useRef(false);

  const active = !error && resource.status === "ready" ? written ?? resource.data.active : undefined;

  async function toggleContinuation() {
    if (pendingWrite.current || shareBusy || active === undefined) return;
    pendingWrite.current = true;
    onBusyChange(true);
    setBusy(true);
    try {
      if (active) {
        await api.removeTelegramContinuation(threadId);
        setWritten(false);
      } else {
        const updated = await api.setTelegramContinuation(threadId);
        setWritten(updated.active);
      }
    } catch (failure) {
      setError(isWebApiError(failure) && failure.code === "telegram_identity_required" ? "share_changed" : "uncertain");
    } finally {
      pendingWrite.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  function recheck() {
    if (error === "share_changed") {
      onShareRecheck();
      return;
    }
    setError(undefined);
    setWritten(undefined);
    reload();
  }

  return <section className={styles.continuation} aria-labelledby={titleId} aria-busy={busy || resource.status === "loading"}>
    <h3 id={titleId}>Продолжение диалога в Telegram</h3>
    <p>Разрешите связанному аккаунту отправлять новые сообщения в этот диалог из Telegram. Сообщения появятся и в Brenvio.</p>
    {resource.status === "loading" && <p role="status">Проверяем разрешение…</p>}
    {active !== undefined && <p role="status">{active ? "Продолжение разрешено." : "Продолжение выключено."}</p>}
    {active && <p>В личном чате с ботом откройте <code>/webthreads</code>, затем отправьте <code>/webreply</code> с идентификатором диалога и текстом сообщения.</p>}
    {error === "share_changed" && <p role="alert">Доступ для просмотра изменился. Проверьте его перед включением продолжения.</p>}
    {error === "uncertain" && <p role="alert">Не удалось подтвердить изменение. Проверьте текущее разрешение.</p>}
    {resource.status === "error" && !error && <p role="alert">Не удалось проверить разрешение на продолжение.</p>}
    {(error || resource.status === "error") &&
      <Button size="sm" disabled={shareBusy} onClick={recheck}>Проверить разрешение</Button>}
    {active !== undefined && <Button size="sm" variant={active ? "danger" : "primary"} disabled={busy || shareBusy}
      onClick={() => void toggleContinuation()}>
      {active ? "Запретить продолжение" : "Разрешить продолжение"}
    </Button>}
  </section>;
}
