"use client";

import { useEffect, useRef, useState } from "react";
import { Send } from "lucide-react";
import { Button, ButtonLink, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import type { CabinetApi } from "@/lib/api/v2/cabinet";
import { isWebApiError } from "@/lib/api/v2/errors";
import { TelegramThreadContinuation, type ContinuationApi } from "./TelegramThreadContinuation";

type ShareApi = Pick<CabinetApi, "getTelegramShare" | "setTelegramShare" | "removeTelegramShare">;

export function TelegramThreadShare({ api, threadId, continuation }: {
  api: ShareApi; threadId: string; continuation?: ContinuationApi;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<boolean>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [requiresLink, setRequiresLink] = useState(false);
  const [readCount, setReadCount] = useState(0);
  const pendingWrite = useRef(false);
  const pendingContinuation = useRef(false);
  const [continuationBusy, setContinuationBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void api.getTelegramShare(threadId, { signal: controller.signal }).then(
      (state) => {
        if (controller.signal.aborted) return;
        setActive(state.active);
        setLoading(false);
      },
      () => {
        if (controller.signal.aborted) return;
        setActive(undefined);
        setError("Не удалось проверить доступ к диалогу.");
        setLoading(false);
      },
    );
    return () => controller.abort();
  }, [api, open, readCount, threadId]);

  function show() {
    if (pendingWrite.current || pendingContinuation.current) return;
    recheck();
    setOpen(true);
  }

  function recheck() {
    setActive(undefined);
    setRequiresLink(false);
    setError("");
    setLoading(true);
    setReadCount((count) => count + 1);
  }

  async function toggleShare() {
    if (pendingWrite.current || pendingContinuation.current || active === undefined || loading) return;
    pendingWrite.current = true;
    setBusy(true);
    setError("");
    setRequiresLink(false);
    try {
      if (active) {
        await api.removeTelegramShare(threadId);
        setActive(false);
      } else {
        const updated = await api.setTelegramShare(threadId);
        setActive(updated.active);
      }
    } catch (failure) {
      if (isWebApiError(failure) && failure.code === "telegram_identity_required") {
        setError("Сначала подключите Telegram в настройках аккаунта.");
        setRequiresLink(true);
      } else {
        setActive(undefined);
        setError("Не удалось подтвердить изменение доступа. Проверьте текущий статус.");
      }
    } finally {
      pendingWrite.current = false;
      setBusy(false);
    }
  }

  function dismiss() {
    setOpen(false);
  }

  function updateContinuationBusy(value: boolean) {
    pendingContinuation.current = value;
    setContinuationBusy(value);
  }

  return <>
    <IconButton icon={Send} label="Доступ к диалогу в Telegram" onClick={show} disabled={busy || continuationBusy} />
    <Dialog open={open} onClose={dismiss} size="sm" title="Доступ к диалогу в Telegram"
      description="Доступ на просмотр позволяет связанному Telegram-аккаунту открыть сохранённый диалог командой /webthreads. Для полного результата используйте команду /webresult из сообщения с превью."
      footer={<>
        <Button onClick={dismiss}>Закрыть</Button>
        {requiresLink && <ButtonLink href="/settings">Перейти в настройки</ButtonLink>}
        {!requiresLink && !loading && (active === undefined
          ? <Button disabled={!error} onClick={recheck}>Проверить доступ</Button>
          : <Button variant={active ? "danger" : "primary"} onClick={() => void toggleShare()} disabled={busy || continuationBusy}>
            {active ? "Отключить доступ" : "Открыть доступ"}
          </Button>)}
      </>}>
      {loading && <p role="status">Проверяем доступ…</p>}
      {!loading && !error && active !== undefined && <p role="status">{active ? "Доступ включён." : "Доступ выключен."}</p>}
      {error && <p role="alert">{error}</p>}
      {open && active === true && !loading && continuation && <TelegramThreadContinuation api={continuation} threadId={threadId}
        shareBusy={busy} onBusyChange={updateContinuationBusy} onShareRecheck={recheck} />}
    </Dialog>
  </>;
}
