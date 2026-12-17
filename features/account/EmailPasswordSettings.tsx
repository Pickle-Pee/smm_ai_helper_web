"use client";

import { useRef, useState, type FormEvent } from "react";
import { notifySessionChange } from "./sessionRefresh";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { PasswordInput } from "./PasswordInput";
import { Field } from "@/components/ui/Form";
import { isWebApiError } from "@/lib/api/v2/errors";
import { useCabinetSession } from "./CabinetSession";
import { NEW_PASSWORD_LENGTH_HINT, validPasswordLength, WEAK_PASSWORD_MESSAGE } from "./passwordPolicy";
import styles from "./TelegramLogin.module.css";

export function EmailPasswordSettings() {
  const { api, me } = useCabinetSession();
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const currentPassword = String(fields.get("current_password") ?? "");
    const newPassword = String(fields.get("new_password") ?? "");
    setSuccess(false);
    if (!validPasswordLength(currentPassword, false) || !validPasswordLength(newPassword, true)) {
      setError("Введите текущий пароль и новый пароль длиной от 15 до 256 символов.");
      return;
    }
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await api.changeEmailPassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      notifySessionChange();
      setSuccess(true);
    } catch (reason) {
      if (isWebApiError(reason) && reason.code === "forbidden") {
        setError("Проверьте текущий пароль.");
      } else if (isWebApiError(reason) && reason.code === "weak_password") {
        setError(WEAK_PASSWORD_MESSAGE);
      } else {
        setError("Не удалось изменить пароль. Попробуйте ещё раз.");
      }
    } finally {
      form.reset();
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <Card padded id="security">
      <CardHeader plain title="Безопасность" />
      <p>Способы входа: {me.identities.map(({ provider }) => (
        { email: "Email и пароль", telegram: "Telegram", oidc: "Внешний аккаунт" }[provider]
      )).join(", ") || "—"}</p>
      {me.identities.some(({ provider }) => provider === "email") && (
        <form method="post" className={styles.authForm} onSubmit={submit}>
          <Field label="Текущий пароль" required>{(props) => (
            <PasswordInput {...props} name="current_password" autoComplete="current-password" required />
          )}</Field>
          <Field label="Новый пароль" hint={NEW_PASSWORD_LENGTH_HINT} required>{(props) => (
            <PasswordInput {...props} name="new_password" autoComplete="new-password" required />
          )}</Field>
          <div><Button type="submit" disabled={busy}>Изменить пароль</Button></div>
          {error && <p role="alert" className={styles.error}>{error}</p>}
          {success && <p role="status">Пароль изменён. Другие веб-сессии завершены.</p>}
        </form>
      )}
    </Card>
  );
}
