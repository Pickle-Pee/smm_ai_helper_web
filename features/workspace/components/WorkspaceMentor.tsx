"use client";

import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Form";
import type { CabinetApi } from "@/lib/api/v2/cabinet";
import { isWebApiError } from "@/lib/api/v2/errors";
import { presentError, presentMentorParagraph } from "@/lib/api/v2/presenters";
import { createRequestKey } from "@/lib/api/v2/request-key";
import type { Schemas } from "@/lib/api/v2/types";
import { mentorReceipt, type MentorReceipt, type PendingStorePrincipal } from "@/lib/api/v2/pending-store-idb";
import { ResultMarkdown } from "./ResultMarkdown";
import styles from "./RequestState.module.css";

class ReceiptUnavailable extends Error {}

type MentorApi = Pick<CabinetApi, "getMentorExplanation" | "createMentorExplanation" | "listMentorQuestions" | "askMentorQuestion" | "getMentorQuestion">;

export function WorkspaceMentor({ api, messageId, principal }: {
  api: MentorApi; messageId: string; principal: PendingStorePrincipal;
}) {
  const scope = { ...principal, messageId };
  const fieldId = useId();
  const active = useRef(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [history, setHistory] = useState<Schemas["MentorHistoryResult"]>();
  const [explanation, setExplanation] = useState<Schemas["MentorExplanationResult"] | null>();
  const [question, setQuestion] = useState("");
  const [receipt, setReceipt] = useState<MentorReceipt | null>();
  const [rejectedDraft, setRejectedDraft] = useState("");
  const pending = receipt?.state === "pending";
  const rejected = receipt?.state === "rejected";
  const canSend = history?.can_ask && explanation?.can_ask && receipt !== undefined && !pending &&
    !!question.trim() && (!rejected || question.trim() !== rejectedDraft);

  async function store(change?: Parameters<typeof mentorReceipt>[1]) {
    try {
      const current = await mentorReceipt(scope, change);
      setReceipt(current);
      return current;
    } catch {
      setReceipt(undefined);
      throw new ReceiptUnavailable();
    }
  }

  async function run(action: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (failure) {
      // A denied read of the discussion invalidates both previously rendered resources.
      // Keep the durable question fence. A missing individual receipt is handled separately.
      if (isWebApiError(failure) && (failure.status === 401 || failure.status === 403 || failure.status === 404)) {
        setHistory(undefined);
        setExplanation(undefined);
        setReceipt(undefined);
        setQuestion("");
        setRejectedDraft("");
      }
      setError(failure instanceof ReceiptUnavailable
        ? "Не удалось подтвердить состояние вопроса в этом браузере. Проверьте историю перед отправкой."
        : isWebApiError(failure) ? presentError(failure).text : "Не удалось связаться с Mentor.");
    } finally {
      setBusy(false);
      active.current = false;
    }
  }

  async function read() {
    setReceipt(undefined);
    const saved = await api.getMentorExplanation(messageId).catch((failure) => {
      if (isWebApiError(failure) && failure.code === "mentor_explanation_missing") return null;
      throw failure;
    });
    const turns = await api.listMentorQuestions(messageId);
    if (turns.message_id !== messageId || (saved && saved.message_id !== messageId)) throw new Error();
    setExplanation(saved);
    setHistory(turns);

    const current = await store();
    if (current?.state === "pending") {
      await resolveQuestion(current, turns.history.run_id);
    } else if (current?.state === "rejected" && !rejected) {
      setRejectedDraft(question.trim());
    } else if (current?.state === "settled" && turns.history.turns.some(
      (turn) => turn.request_key === current.key && turn.question === question.trim())) {
      setQuestion("");
    }
  }

  async function resolveQuestion(current: MentorReceipt, runId: string, draft?: string) {
    // Only the explicit form submit supplies a draft. Recovery can never POST.
    let result: Schemas["MentorAnswerResult"];
    try {
      result = draft === undefined
        ? await api.getMentorQuestion(messageId, current.key)
        : await api.askMentorQuestion(messageId, { request_key: current.key, question: draft });
    } catch (failure) {
      if (!isWebApiError(failure)) return;
      // A missing receipt alone says nothing about access. Hide a denied
      // discussion immediately, without releasing the pending key.
      if (failure.status === 401 || (failure.status === 403 && failure.code === "forbidden") ||
          (draft !== undefined && failure.status === 404 && failure.code === "not_found")) throw failure;
      if (failure.kind === "http" && failure.code === "mentor_answer_rejected" &&
          failure.status === 500 && (failure.operation === "askMentorQuestion" || failure.operation === "getMentorQuestion")) {
        await store({ expected: current, next: { ...current, state: "rejected" } });
        setRejectedDraft(question.trim());
      } else if (draft !== undefined) {
        // Authorization and strategy availability can change after dispatch.
        // Only a failed preflight or a proven admission refusal releases this key.
        const preflight = failure.operation === "getCsrfToken" || failure.operation === "getMe";
        const refused = failure.operation === "askMentorQuestion" && failure.kind === "http" && failure.code &&
          ["csrf_failed", "feature_disabled", "invalid_request", "rate_limited", "quota_exceeded"].includes(failure.code);
        if (!preflight && !refused) return;
        await store({ expected: current, next: { ...current, state: "settled" } });
        setError(preflight ? "Не удалось подготовить отправку. Вопрос не отправлен."
          : "Вопрос не принят. " + presentError(failure).text);
      }
      return;
    }
    const { request_key, answer } = result;
    if (answer.run_id !== runId) return;
    await store({ expected: current, next: { ...current, state: "settled" } });
    setHistory((previous) => previous && {
      ...previous,
      history: { ...previous.history, turns: [
        ...previous.history.turns.filter((turn) => turn.request_key !== request_key),
        { request_key, question: answer.question, answer },
      ] },
    });
    if (answer.question === question.trim()) setQuestion("");
  }

  async function ask() {
    if (!canSend || !history || receipt === undefined) return;
    const next: MentorReceipt = { key: createRequestKey(), state: "pending" };
    await store({ expected: receipt, next });
    await resolveQuestion(next, history.history.run_id, question.trim());
  }

  if (!open) {
    return <Button size="sm" variant="ghost" onClick={() => { setOpen(true); void run(read); }}>Обсудить с Mentor</Button>;
  }

  return (
    <section className={styles.mentor} aria-label="Обсуждение с Mentor" aria-busy={busy}>
      <h4>Обсуждение с Mentor</h4>
      {busy && <p role="status">Загружаем данные Mentor…</p>}
      {error && <p role="alert">{error}</p>}
      {explanation?.explanation.sections.map((section) => (
        <div key={section.key}>
          <h5>{section.title}</h5>
          <ResultMarkdown text={section.paragraphs.map(text => presentMentorParagraph(section.key, text)).join("\n\n")} />
        </div>
      ))}
      {explanation === null && <p>Пояснение к стратегии пока не создано.</p>}
      {explanation === null && history?.can_ask && (
        <Button size="sm" disabled={busy} onClick={() => void run(async () => setExplanation(await api.createMentorExplanation(messageId)))}>
          Показать пояснение
        </Button>
      )}
      {history?.history.turns.map((turn) => (
        <div key={turn.request_key}>
          <strong>{turn.question}</strong>
          <ResultMarkdown text={turn.answer.paragraphs.join("\n\n")} />
        </div>
      ))}
      {history?.can_ask && explanation?.can_ask && (
        <form className={styles.mentorForm} onSubmit={(event) => { event.preventDefault(); if (canSend) void run(ask); }}>
          <label htmlFor={fieldId}>Вопрос о стратегии</label>
          <Textarea id={fieldId} value={question} onChange={(event) => setQuestion(event.target.value)}
            maxLength={2000} rows={2} autoComplete="off" readOnly={busy || pending} />
          <Button size="sm" type="submit" disabled={busy || !canSend}>Спросить Mentor</Button>
        </form>
      )}
      {!busy && pending && <p role="status">Ответ пока не подтверждён. Проверка статуса не отправляет вопрос повторно.</p>}
      {!busy && rejected && <p role="alert">Ответ Mentor получен, но не прошёл проверку. Повторной отправки не будет. Для нового вопроса измените текст.</p>}
      {(pending || error) && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(read)}>
        {pending ? "Проверить статус" : "Проверить историю"}
      </Button>}
    </section>
  );
}
