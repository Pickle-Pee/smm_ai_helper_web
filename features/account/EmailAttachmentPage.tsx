"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Logo } from "@/components/brand/Logo";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { PasswordInput } from "./PasswordInput";
import { Field, Input } from "@/components/ui/Form";
import { createCabinetApi } from "@/lib/api/v2/cabinet";
import { isWebApiError } from "@/lib/api/v2/errors";
import { observeAuthProofFragment } from "./authProofFragment";
import { NEW_PASSWORD_LENGTH_HINT, validPasswordLength, WEAK_PASSWORD_MESSAGE } from "./passwordPolicy";
import styles from "./TelegramLogin.module.css";

const actions = {
  start: { title: "Добавление почты", button: "Запросить письмо" },
  confirm: { title: "Подтверждение почты", button: "Подключить email" },
  unlink: { title: "Отключение входа по email", button: "Отключить email" },
};

export function EmailAttachmentPage({ mode }: { mode: keyof typeof actions }) {
  const [api] = useState(() => createCabinetApi());
  const pending = useRef(false);
  const token = useRef<string | null>(null);
  const [proofAvailable, setProofAvailable] = useState(false);
  const [proofVersion, setProofVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (mode !== "confirm") return;
    return observeAuthProofFragment((nextToken) => {
      if (pending.current) {
        setError("Дождитесь завершения запроса, затем снова откройте ссылку.");
        return;
      }
      token.current = nextToken;
      setProofAvailable(nextToken !== null);
      setProofVersion((version) => version + 1);
      setDone(false);
      setError("");
    }, true);
  }, [mode]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const secret = token.current;
    if (pending.current || (mode === "confirm" && !secret)) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const password = String(data.get("password") ?? "");
    if (mode !== "start" && !validPasswordLength(password, mode === "confirm")) {
      setError(mode === "confirm" ? NEW_PASSWORD_LENGTH_HINT : "Введите пароль длиной до 256 символов.");
      return;
    }
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      if (mode === "start") await api.startEmailAttachment({ email: String(data.get("email")).trim() });
      if (mode === "confirm" && secret) await api.confirmEmailAttachment({ token: secret, password, confirm: true });
      if (mode === "unlink") await api.unlinkEmailAttachment({ password });
      token.current = null;
      setDone(true);
    } catch (reason) {
      if (isWebApiError(reason) && reason.code === "feature_disabled") {
        setError("Управление почтой сейчас недоступно.");
      } else if (isWebApiError(reason) && (reason.status === 401 || reason.status === 403)) {
        setError(mode === "confirm"
          ? "Проверьте, что ссылка открыта в том же браузере и Telegram-сессия ещё действует."
          : "Войдите заново через Telegram. Для отключения также проверьте пароль.");
      } else if (isWebApiError(reason) && reason.status === 429) {
        setError("Слишком много попыток. Подождите и попробуйте ещё раз.");
      } else if (isWebApiError(reason) && reason.code === "weak_password") {
        setError(WEAK_PASSWORD_MESSAGE);
      } else {
        setError("Не удалось выполнить запрос. Попробуйте ещё раз.");
      }
    } finally {
      form.reset();
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <main className={styles.page}>
      <Card padded className={styles.card} aria-labelledby="attachment-title">
        <Logo />
        <h1 id="attachment-title">{actions[mode].title}</h1>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        {done ? (
          <p role="status">{{
            start: "Если адрес можно подключить, Brenvio отправит письмо. Откройте ссылку в этом браузере.",
            confirm: "Почта подключена. Теперь можно входить с email и паролем.",
            unlink: "Вход по email отключён. Вход через Telegram доступен.",
          }[mode]}</p>
        ) : mode === "confirm" && !proofAvailable ? (
          <p>Откройте ссылку из последнего письма Brenvio.</p>
        ) : (
          <form key={proofVersion} method="post" className={styles.authForm} onSubmit={submit}>
            {mode === "start" ? (
              <Field label="Email" required>{(props) => (
                <Input {...props} name="email" type="email" autoComplete="email" maxLength={254} required />
              )}</Field>
            ) : (
              <Field label={mode === "confirm" ? "Новый пароль" : "Текущий пароль"} required
                hint={mode === "confirm" ? NEW_PASSWORD_LENGTH_HINT : undefined}>{(props) => (
                <PasswordInput {...props} name="password" autoComplete={mode === "confirm" ? "new-password" : "current-password"}
                  required />
              )}</Field>
            )}
            {mode === "unlink" && <p>Сессии, открытые через email, завершатся.</p>}
            <Button type="submit" disabled={busy} variant={mode === "unlink" ? "danger" : "primary"}>{actions[mode].button}</Button>
          </form>
        )}
        {!done && mode !== "confirm" && <ButtonLink href="/auth/telegram">Войти через Telegram</ButtonLink>}
        {!done && mode === "confirm" && <ButtonLink href="/attach-email">Запросить новое письмо</ButtonLink>}
        <ButtonLink href="/settings">Вернуться в настройки</ButtonLink>
      </Card>
    </main>
  );
}
