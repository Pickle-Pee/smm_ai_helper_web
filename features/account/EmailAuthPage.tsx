"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Logo } from "@/components/brand/Logo";
import { notifySessionChange } from "./sessionRefresh";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { PasswordInput } from "./PasswordInput";
import { Field, Input } from "@/components/ui/Form";
import { createCabinetApi } from "@/lib/api/v2/cabinet";
import { isWebApiError } from "@/lib/api/v2/errors";
import { observeAuthProofFragment } from "./authProofFragment";
import { NEW_PASSWORD_LENGTH_HINT, validPasswordLength, WEAK_PASSWORD_MESSAGE } from "./passwordPolicy";
import styles from "./TelegramLogin.module.css";

export type Mode = "login" | "register" | "forgot" | "verify" | "reset";
export const AUTH_TITLES: Record<Mode, string> = {
  login: "Вход в Brenvio",
  register: "Регистрация",
  forgot: "Восстановление доступа",
  verify: "Подтверждение почты",
  reset: "Новый пароль",
};

function errorMessage(error: unknown, mode: Mode) {
  if (isWebApiError(error)) {
    if (error.status === 429) return "Слишком много попыток. Подождите и попробуйте ещё раз.";
    if (error.code === "login_token_invalid") return mode === "verify"
      ? "Не удалось подтвердить почту по этой ссылке. Запросите новое письмо и откройте ссылку в этом же браузере."
      : "Ссылка истекла или уже использована. Запросите новую.";
    if (error.code === "unauthenticated" && mode === "login") return "Проверьте email и пароль. Вход доступен после подтверждения почты.";
    if (error.code === "weak_password") return WEAK_PASSWORD_MESSAGE;
    if (error.code === "invalid_request") return "Проверьте введённые данные.";
  }
  return "Не удалось выполнить запрос. Попробуйте ещё раз.";
}

export function EmailAuthPage({ mode, startWithResend = false, sessionEnded = false }: { mode: Mode; startWithResend?: boolean; sessionEnded?: boolean }) {
  const router = useRouter();
  const [api] = useState(() => createCabinetApi());
  const pending = useRef(false);
  const token = useRef<string | null>(null);
  const [proofAvailable, setProofAvailable] = useState(false);
  const [proofVersion, setProofVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [resend, setResend] = useState(startWithResend);
  const [error, setError] = useState("");
  const proof = mode === "verify" || mode === "reset";

  useEffect(() => {
    if (!proof) return;
    return observeAuthProofFragment((nextToken) => {
      if (pending.current) {
        setError("Дождитесь завершения запроса, затем снова откройте ссылку.");
        return;
      }
      token.current = nextToken;
      setProofAvailable(nextToken !== null);
      setProofVersion((version) => version + 1);
      setAccepted(false);
      setError("");
    });
  }, [proof]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const proofToken = token.current;
    if (pending.current || (proof && !proofToken)) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const email = String(fields.get("email") ?? "").trim();
    const password = String(fields.get("password") ?? "");
    const name = String(fields.get("name") ?? "").trim();
    if (mode !== "forgot" && !validPasswordLength(password, mode !== "login")) {
      setError(mode === "login" ? "Введите пароль длиной до 256 символов." : NEW_PASSWORD_LENGTH_HINT);
      return;
    }
    if (mode === "register" && !name) {
      setError("Введите имя.");
      return;
    }
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      if (mode === "register") {
        const body = { name, email, password };
        if (resend) await api.resendEmailVerification(body);
        else await api.registerEmail(body);
      }
      if (mode === "forgot") await api.requestEmailPasswordReset({ email });
      if (mode === "reset" && proofToken) {
        await api.resetEmailPassword({ token: proofToken, password });
        notifySessionChange();
      }
      if (mode === "login" || mode === "verify") {
        const session = mode === "login"
          ? await api.loginWithEmail({ email, password })
          : await api.verifyEmailRegistration({ token: proofToken ?? "", password });
        const me = await api.getMe();
        if (me.user.id !== session.me.user.id) throw new Error("Session did not match the authenticated account");
        if (mode === "login") router.replace("/");
      }
      form.reset();
      token.current = null;
      setAccepted(true);
    } catch (reason) {
      if (mode === "verify" && isWebApiError(reason) && reason.code === "login_token_invalid") {
        form.reset();
        token.current = null;
        setProofAvailable(false);
      }
      setError(errorMessage(reason, mode));
    } finally {
      const field = form.elements.namedItem("password");
      if (field instanceof HTMLInputElement) field.value = "";
      pending.current = false;
      setBusy(false);
    }
  }

  const action = {
    login: "Войти",
    register: resend ? "Запросить письмо ещё раз" : "Продолжить",
    forgot: "Запросить ссылку",
    verify: "Подтвердить почту",
    reset: "Сохранить пароль",
  }[mode];
  const notice = {
    login: "Вход выполнен.",
    register: "Если для этого адреса доступна регистрация, Brenvio отправит письмо. Откройте ссылку в этом браузере и снова введите пароль.",
    forgot: "Если для этого адреса доступно восстановление, Brenvio отправит ссылку для сброса пароля.",
    verify: "Почта подтверждена. Данные о бренде можно заполнить сейчас или позже.",
    reset: "Пароль изменён. Войдите с новым паролем.",
  }[mode];

  return (
    <main className={styles.page}>
      <Card padded className={styles.card} aria-labelledby="email-auth-title">
        <Logo />
        <h1 id="email-auth-title">{AUTH_TITLES[mode]}</h1>
        {sessionEnded && !accepted && <p role="status">Сессия завершилась. Войдите снова.</p>}
        {error && <p role="alert" className={styles.error}>{error}</p>}
        {accepted ? (
          <>
            <p role="status">{notice}</p>
            {mode === "register" && <Button onClick={() => { setResend(true); setAccepted(false); }}>Запросить письмо ещё раз</Button>}
            {mode === "verify" && <>
              <ButtonLink variant="primary" href="/projects?create=brand">Добавить бренд</ButtonLink>
              <ButtonLink href="/">Настроить позже</ButtonLink>
            </>}
          </>
        ) : proof && !proofAvailable ? (
          error ? null : <p>Откройте ссылку из последнего письма Brenvio.</p>
        ) : (
          <form key={proofVersion} method="post" className={styles.authForm} onSubmit={submit}>
            {mode === "register" && <Field label="Имя" required>{(props) => (
              <Input {...props} name="name" autoComplete="name" maxLength={120} required />
            )}</Field>}
            {!proof && <Field label="Email" required>{(props) => (
              <Input {...props} name="email" type="email" autoComplete={mode === "login" ? "username" : "email"} maxLength={254} required />
            )}</Field>}
            {mode !== "forgot" && <Field label={mode === "reset" ? "Новый пароль" : "Пароль"} required
              hint={mode !== "login" ? NEW_PASSWORD_LENGTH_HINT : undefined}>{(props) => (
              <PasswordInput {...props} name="password" autoComplete={mode === "login" || mode === "verify" ? "current-password" : "new-password"}
                required />
            )}</Field>}
            <Button type="submit" variant="primary" disabled={busy}>{busy ? "Подождите…" : action}</Button>
          </form>
        )}
        {mode === "login" ? (
          <>
            <Link href="/forgot-password">Забыли пароль?</Link>
            <Link href="/register">Зарегистрироваться</Link>
            <ButtonLink href="/auth/telegram">Продолжить через Telegram</ButtonLink>
          </>
        ) : (
          <>
            {mode === "reset" && !accepted && <Link href="/forgot-password">Запросить новую ссылку</Link>}
            {mode === "verify" && !accepted && (
              <Link href="/register?verification=retry">Запросить новое письмо в этом браузере</Link>
            )}
            {!(mode === "verify" && accepted) && <Link href="/login">Вход в Brenvio</Link>}
          </>
        )}
      </Card>
    </main>
  );
}
