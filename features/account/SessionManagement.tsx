"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { notifySessionChange } from "./sessionRefresh";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Dialog } from "@/components/ui/Dialog";
import { useCabinetResource } from "@/features/projects/cabinet";
import { isWebApiError } from "@/lib/api/v2/errors";
import type { Schemas } from "@/lib/api/v2/types";
import { formatDate, formatTime } from "@/lib/format";
import { useCabinetSession } from "./CabinetSession";
import styles from "./Settings.module.css";

type Revoke = { kind: "single"; session: Schemas["ActiveSession"] } | { kind: "others" } | { kind: "all" };

export function SessionManagement() {
  const { api, me, completeLogout } = useCabinetSession();
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const load = useCallback((signal: AbortSignal) => api.listSessions({ before_id: cursor }, { signal }), [api, cursor]);
  const { resource, reload } = useCabinetResource(load);
  const [action, setAction] = useState<Revoke>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pending = useRef(false);

  // A new verified /me may represent a rotated session or a remote revocation.
  const verified = useRef(me);
  useEffect(() => {
    if (verified.current === me) return;
    verified.current = me;
    setCursors([]);
    if (!pending.current) setAction(undefined);
    reload();
  }, [me, reload]);

  async function revoke() {
    if (!action || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (action.kind === "all") await api.revokeAllSessions();
      if (action.kind === "others") await api.revokeOtherSessions();
      if (action.kind === "single") await api.revokeSession(action.session.id);
      if (action.kind === "all" || (action.kind === "single" && action.session.is_current)) {
        completeLogout();
        return;
      }
      setCursors([]);
      notifySessionChange();
      setNotice(action.kind === "others" ? "Другие сессии завершены." : "Сессия завершена.");
      reload();
    } catch (reason) {
      if (isWebApiError(reason) && reason.status === 404) {
        setError("Эта сессия больше недоступна.");
        setCursors([]);
        reload();
      } else {
        setError("Не удалось завершить сессию. Обновите список перед повтором.");
      }
    } finally {
      setAction(undefined);
      setBusy(false);
      pending.current = false;
    }
  }

  if (resource.status === "error" && isWebApiError(resource.error) && resource.error.status === 404) return null;
  const title = action?.kind === "all" ? "Завершить все сессии"
    : action?.kind === "others" ? "Завершить другие сессии" : "Завершить сессию";
  const description = action?.kind === "all" || (action?.kind === "single" && action.session.is_current)
    ? "Чтобы снова открыть кабинет в этом браузере, потребуется вход."
    : "В этой вкладке вы останетесь в текущей сессии.";

  return (
    <Card padded aria-labelledby="active-sessions">
      <CardHeader plain id="active-sessions" title="Активные сессии" />
      {resource.status === "loading" && <p role="status">Загружаем сессии…</p>}
      {resource.status === "error" && <>
        <p role="alert">Не удалось загрузить список сессий.</p>
        <Button onClick={reload}>Обновить список</Button>
      </>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {resource.status === "ready" && <>
        {resource.data.items.length === 0 && <p>На этой странице нет активных сессий.</p>}
        <ul className={styles.sessions}>
          {resource.data.items.map((session) => (
            <li key={session.id}>
              <div>
                <strong>{session.is_current ? "Текущая сессия" : session.proof_method === "telegram" ? "Вход через Telegram" : "Вход по почте"}</strong>
                <p>Вход <time dateTime={session.issued_at}>{formatDate(session.issued_at)}, {formatTime(session.issued_at)}</time></p>
              </div>
              <Button size="sm" disabled={busy} onClick={() => setAction({ kind: "single", session })}>Завершить</Button>
            </li>
          ))}
        </ul>
        <div className={styles.sessionActions}>
          {cursors.length > 0 && <Button disabled={busy} onClick={() => setCursors((pages) => pages.slice(0, -1))}>Предыдущая страница</Button>}
          {resource.data.next_before_id && <Button disabled={busy} onClick={() => {
            const next = resource.data.next_before_id;
            if (next && !cursors.includes(next)) setCursors((pages) => [...pages, next]);
          }}>Следующая страница</Button>}
          <Button disabled={busy} onClick={() => setAction({ kind: "others" })}>Завершить другие сессии</Button>
          <Button disabled={busy} onClick={() => setAction({ kind: "all" })}>Завершить все сессии</Button>
        </div>
      </>}
      <Dialog open={Boolean(action)} onClose={() => { if (!pending.current) setAction(undefined); }}
        title={title} description={description}
        footer={<>
          <Button disabled={busy} onClick={() => setAction(undefined)}>Отмена</Button>
          <Button disabled={busy} variant="danger" onClick={() => void revoke()}>Подтвердить</Button>
        </>} />
    </Card>
  );
}
