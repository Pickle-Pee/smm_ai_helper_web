"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { PasswordInput } from "./PasswordInput";
import { Field } from "@/components/ui/Form";
import { isWebApiError } from "@/lib/api/v2/errors";
import type { Schemas } from "@/lib/api/v2/types";
import { EMAIL_ATTACHMENT_UI_ENABLED } from "@/lib/cabinet-mode";
import { accountLinkError } from "./AccountLinkPage";
import { useCabinetSession } from "./CabinetSession";
import styles from "./TelegramLogin.module.css";

export function ConnectedAccounts() {
  const { api, me } = useCabinetSession();
  const [status, setStatus] = useState<Schemas["AccountLinkState"]>();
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
        if (!abort.signal.aborted) setStatus(state);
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
  const attachedEmail = status?.kind === "email_attachment"
    || (status?.kind === undefined && me.identities.some(({ provider }) => provider === "telegram"));
  return (
    <Card padded>
      <CardHeader plain title="Подключённые аккаунты" description="Telegram" />
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {status === undefined && (error
        ? <Button onClick={() => { setError(""); setCheck((value) => value + 1); }}>Повторить</Button>
        : <p role="status">Проверяем подключение…</p>)}
      {status?.linked === false && <ButtonLink href="/link">Подключить Telegram</ButtonLink>}
      {status?.linked && <>
        <p>Telegram подключён.</p>
        {me.features.telegram_history && <ButtonLink href="/telegram-archive">Открыть архив Telegram</ButtonLink>}
        {attachedEmail ? (EMAIL_ATTACHMENT_UI_ENABLED && <ButtonLink href="/attach-email/unlink">Отключить email</ButtonLink>) : confirm ? (
          <form method="post" className={styles.authForm} onSubmit={unlink}>
            <p>Доступ через связь будет закрыт, а действующие веб-сессии завершатся.</p>
            <Field label="Пароль" required>{(props) => (
              <PasswordInput {...props} name="password" autoComplete="current-password" maxLength={256} required />
            )}</Field>
            <Button type="submit" variant="danger" disabled={busy}>Подтвердить отключение</Button>
            <Button disabled={busy} onClick={() => { setConfirm(false); setError(""); }}>Отмена</Button>
          </form>
        ) : <Button onClick={() => setConfirm(true)}>Отключить Telegram</Button>}
      </>}
    </Card>
  );
}
