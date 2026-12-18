"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Logo } from "@/components/brand/Logo";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { PasswordInput } from "./PasswordInput";
import { Field, Input } from "@/components/ui/Form";
import { createCabinetApi } from "@/lib/api/v2/cabinet";
import { isWebApiError } from "@/lib/api/v2/errors";
import type { Schemas } from "@/lib/api/v2/types";
import { takeAuthProofFragment, watchAuthProofNavigation } from "./authProofFragment";
import styles from "./TelegramLogin.module.css";

type Preview = Schemas["AccountLinkPreview"];
type Step = "loading" | "login" | "start" | "prove" | "telegram" | "read" | "confirm" | "done" | "linked" | "invalid" | "unavailable";

export function accountLinkError(error: unknown, step?: Step) {
  if (isWebApiError(error)) {
    if (error.status === 429) return "Слишком много попыток. Подождите и попробуйте ещё раз.";
    if (error.code === "feature_disabled") return "Подключение Telegram сейчас недоступно.";
    if (error.status === 409) return "У одного из аккаунтов уже есть подключение. Проверьте настройки.";
    if (error.status === 401) return step === "login"
      ? "Проверьте email и пароль."
      : "Сессия завершена. Откройте новую ссылку или начните привязку в настройках.";
    if (error.status === 403) {
      if (step === "telegram") return "Проверьте, что бот принял команду. Если срок кода истёк, начните заново.";
      if (step === "start" || step === undefined) return "Проверьте пароль и повторите.";
      return "Не удалось подтвердить привязку. Проверьте пароль или запросите новую ссылку.";
    }
  }
  return "Не удалось выполнить запрос. Попробуйте ещё раз.";
}

export function AccountLinkPage() {
  const [api] = useState(() => createCabinetApi());
  const opened = useRef<{ token: string | null; invalid: boolean } | null>(null);
  const token = useRef<string | null>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<Step>("loading");
  const [error, setError] = useState("");
  const [issue, setIssue] = useState<Schemas["AccountLinkIssue"]>();
  const [preview, setPreview] = useState<Preview>();

  useEffect(() => {
    if (!opened.current) {
      const secret = takeAuthProofFragment(true);
      opened.current = { token: secret ?? null, invalid: secret === null };
      token.current = opened.current.token;
    }

    let activeRead: AbortController | undefined;
    function inspect(invite: NonNullable<typeof opened.current>) {
      activeRead?.abort();
      if (invite.invalid) {
        setStep("invalid");
        return;
      }
      setStep("loading");
      const abort = new AbortController();
      activeRead = abort;
      void api.getAccountLinkStatus({ signal: abort.signal }).then(
        (state) => {
          if (!abort.signal.aborted) setStep(state.linked ? "linked" : invite.token ? "prove" : "start");
        },
        (reason: unknown) => {
          if (abort.signal.aborted) return;
          if (isWebApiError(reason) && (reason.status === 401 || reason.code === "forbidden")) {
            setStep("login");
            return;
          }
          setError(accountLinkError(reason));
          setStep("unavailable");
        },
      );
    }

    function onNewLink() {
      const secret = takeAuthProofFragment(true);
      if (secret === undefined) return;
      if (pending.current) {
        setError("Дождитесь завершения запроса, затем снова откройте ссылку.");
        return;
      }
      const invite = { token: secret, invalid: secret === null };
      opened.current = invite;
      token.current = secret;
      setError("");
      setIssue(undefined);
      setPreview(undefined);
      inspect(invite);
    }

    inspect(opened.current);
    const stopWatching = watchAuthProofNavigation(onNewLink);
    return () => {
      stopWatching();
      activeRead?.abort();
    };
  }, [api]);

  function restart() {
    token.current = null;
    opened.current = null;
    setIssue(undefined);
    setPreview(undefined);
    setError("");
    setStep("start");
  }

  async function act(form?: HTMLFormElement) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    const fields = form && new FormData(form);
    const password = String(fields?.get("password") ?? "");
    const secret = token.current;
    try {
      if (step === "login") {
        await api.loginWithEmail({ email: String(fields?.get("email") ?? "").trim(), password });
        const state = await api.getAccountLinkStatus();
        setStep(state.linked ? "linked" : secret ? "prove" : "start");
      } else if (step === "start") {
        const started = await api.startAccountLink({ password });
        token.current = started.token;
        setIssue(started);
        setStep("telegram");
      } else if (step === "prove" && secret) {
        await api.proveAccountLinkEmail({ token: secret, password });
        setStep("read");
      } else if ((step === "telegram" || step === "read") && secret) {
        setPreview(await api.previewAccountLink({ token: secret }));
        setIssue(undefined);
        setStep("confirm");
      } else if (step === "confirm" && secret) {
        await api.confirmAccountLink({ token: secret, confirm: true });
        token.current = null;
        opened.current = null;
        setPreview(undefined);
        setStep("done");
      }
    } catch (reason) {
      setError(accountLinkError(reason, step));
    } finally {
      form?.reset();
      pending.current = false;
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void act(event.currentTarget);
  }

  return (
    <main className={styles.page}>
      <Card padded className={styles.card} aria-labelledby="account-link-title">
        <Logo />
        <h1 id="account-link-title">Подключение Telegram</h1>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        {step === "loading" && <p role="status">Проверяем сессию…</p>}
        {step === "invalid" && <p>Откройте новую ссылку из команды /link в личном чате с ботом.</p>}
        {step === "unavailable" && <Button onClick={() => window.location.reload()}>Повторить</Button>}
        {(step === "login" || step === "start" || step === "prove") && (
          <form method="post" className={styles.authForm} onSubmit={submit} key={step}>
            {step === "login" && <>
              <p>Войдите в существующий аккаунт Brenvio с подтверждённой почтой.</p>
              <Field label="Email" required>{(props) => (
                <Input {...props} name="email" type="email" autoComplete="username" maxLength={254} required />
              )}</Field>
            </>}
            {step === "start" && <p>Подтвердите пароль, чтобы получить команду для личного чата с ботом Brenvio.</p>}
            {step === "prove" && <p>Подтвердите пароль от этого аккаунта Brenvio, чтобы проверить приглашение из Telegram.</p>}
            <Field label="Пароль" required>{(props) => (
              <PasswordInput {...props} name="password" autoComplete="current-password" maxLength={256} required />
            )}</Field>
            <Button type="submit" variant="primary" disabled={busy}>
              {step === "login" ? "Войти" : step === "start" ? "Получить команду" : "Подтвердить пароль"}
            </Button>
          </form>
        )}
        {step === "telegram" && issue && <>
          <p>Отправьте эту команду в личном чате с ботом Brenvio. Код действителен 10 минут с момента выдачи.</p>
          <code className={styles.command}>/link {issue.token}</code>
        </>}
        {(step === "telegram" || step === "read") && (
          <Button variant="primary" disabled={busy} onClick={() => void act()}>Проверить подключение</Button>
        )}
        {step === "confirm" && preview && <>
          <p>{preview.telegram_display_name ? `Аккаунт Telegram — ${preview.telegram_display_name}` : "Аккаунт Telegram подтверждён."}</p>
          <ul>
            <li>Записи Telegram — {preview.telegram_history}{preview.telegram_history_has_more && "+"}</li>
            <li>Бренд Telegram — {preview.telegram_brand ? "найден" : "отсутствует"}</li>
            <li>Проекты Brenvio — {preview.web_projects}{preview.web_projects_has_more && "+"}</li>
          </ul>
          <p>Связь можно удалить в настройках. Данные сохранятся у своих владельцев.</p>
          <Button variant="primary" disabled={busy} onClick={() => void act()}>Подключить аккаунты</Button>
        </>}
        {(step === "telegram" || step === "read" || step === "confirm") && (
          <Button disabled={busy} onClick={restart}>Начать заново</Button>
        )}
        {step === "done" && <p role="status">Аккаунты подключены.</p>}
        {step === "linked" && <p>К этому аккаунту Brenvio уже подключён Telegram.</p>}
        <ButtonLink href="/settings">Вернуться в настройки</ButtonLink>
      </Card>
    </main>
  );
}
