"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Field, Input } from "@/components/ui/Form";
import { isWebApiError } from "@/lib/api/v2/errors";
import { accountLinkError } from "./AccountLinkPage";
import { useCabinetSession } from "./CabinetSession";
import styles from "./TelegramLogin.module.css";

export function ConnectedAccounts() {
  const { api, me } = useCabinetSession();
  const [linked, setLinked] = useState<boolean>();
  const [unavailable, setUnavailable] = useState(false);
  const [check, setCheck] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    void api.getAccountLinkStatus({ signal: abort.signal }).then(
      (state) => {
        if (!abort.signal.aborted) setLinked(state.linked);
      },
      (reason: unknown) => {
        if (abort.signal.aborted) return;
        if (isWebApiError(reason) && (reason.code === "feature_disabled" || reason.code === "forbidden")) {
          setUnavailable(true);
        } else {
          setError(accountLinkError(reason));
        }
      },
    );
    return () => abort.abort();
  }, [api, me.user.id, check]);

  async function unlink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const form = event.currentTarget;
    const password = String(new FormData(form).get("password") ?? "");
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await api.unlinkAccounts({ password });
      window.location.replace("/login");
    } catch (reason) {
      setError(accountLinkError(reason));
    } finally {
      form.reset();
      pending.current = false;
      setBusy(false);
    }
  }

  if (unavailable) return null;
  return (
    <Card padded>
      <CardHeader plain title="Подключённые аккаунты" description="Telegram" />
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {linked === undefined && (error
        ? <Button onClick={() => { setError(""); setCheck((value) => value + 1); }}>Повторить</Button>
        : <p role="status">Проверяем подключение…</p>)}
      {linked === false && <ButtonLink href="/link">Подключить Telegram</ButtonLink>}
      {linked && <>
        <p>Telegram подключён.</p>
        <ButtonLink href="/telegram-archive">Открыть архив Telegram</ButtonLink>
        {confirm ? (
          <form className={styles.authForm} onSubmit={unlink}>
            <p>Доступ через связь будет закрыт, а действующие веб-сессии завершатся.</p>
            <Field label="Пароль" required>{(props) => (
              <Input {...props} name="password" type="password" autoComplete="current-password" maxLength={256} required />
            )}</Field>
            <Button type="submit" variant="danger" disabled={busy}>Подтвердить отключение</Button>
            <Button disabled={busy} onClick={() => { setConfirm(false); setError(""); }}>Отмена</Button>
          </form>
        ) : <Button onClick={() => setConfirm(true)}>Отключить Telegram</Button>}
      </>}
    </Card>
  );
}
