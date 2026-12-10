"use client";

import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Field, Input } from "@/components/ui/Form";
import { isWebApiError } from "@/lib/api/v2/errors";
import { useCabinetSession } from "./CabinetSession";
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
    pending.current = true;
    setBusy(true);
    setError("");
    setSuccess(false);
    try {
      await api.changeEmailPassword({
        current_password: String(fields.get("current_password") ?? ""),
        new_password: String(fields.get("new_password") ?? ""),
      });
      setSuccess(true);
    } catch (reason) {
      setError(isWebApiError(reason) && reason.code === "forbidden"
        ? "Проверьте текущий пароль."
        : "Не удалось изменить пароль. Попробуйте ещё раз.");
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
            <Input {...props} name="current_password" type="password" autoComplete="current-password" maxLength={256} required />
          )}</Field>
          <Field label="Новый пароль" hint="От 12 до 256 символов" required>{(props) => (
            <Input {...props} name="new_password" type="password" autoComplete="new-password" minLength={12} maxLength={256} required />
          )}</Field>
          <div><Button type="submit" disabled={busy}>Изменить пароль</Button></div>
          {error && <p role="alert" className={styles.error}>{error}</p>}
          {success && <p role="status">Пароль изменён. Другие веб-сессии завершены.</p>}
        </form>
      )}
    </Card>
  );
}
