"use client";

import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Form";
import type { CabinetApi } from "@/lib/api/v2/cabinet";
import { isWebApiError } from "@/lib/api/v2/errors";
import { presentError } from "@/lib/api/v2/presenters";
import { createRequestKey } from "@/lib/api/v2/request-key";
import type { Schemas } from "@/lib/api/v2/types";
import { ResultMarkdown } from "./ResultMarkdown";
import styles from "./RequestState.module.css";

type MentorApi = Pick<CabinetApi, "getMentorExplanation" | "createMentorExplanation" | "listMentorQuestions" | "askMentorQuestion">;

export function WorkspaceMentor({ api, messageId }: { api: MentorApi; messageId: string }) {
  const fieldId = useId();
  const active = useRef(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [history, setHistory] = useState<Schemas["MentorHistoryResult"]>();
  const [explanation, setExplanation] = useState<Schemas["MentorExplanationResult"] | null>();
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState<Schemas["MentorQuestion"]>();

  async function run(action: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (failure) {
      setError(isWebApiError(failure) ? presentError(failure).text : "Не удалось связаться с Mentor.");
    } finally {
      setBusy(false);
      active.current = false;
    }
  }

  async function read() {
    const saved = await api.getMentorExplanation(messageId).catch((failure) => {
      if (isWebApiError(failure) && failure.code === "mentor_explanation_missing") return null;
      throw failure;
    });
    const turns = await api.listMentorQuestions(messageId);
    setExplanation(saved);
    setHistory(turns);
    if (pending && turns.history.turns.some((turn) => turn.request_key === pending.request_key)) {
      setPending(undefined);
      setQuestion("");
    }
  }

  async function ask() {
    const body = pending ?? { request_key: createRequestKey(), question: question.trim() };
    if (!body.question) return;
    setPending(body);
    try {
      const { request_key, answer } = await api.askMentorQuestion(messageId, body);
      setHistory((previous) => previous && {
        ...previous,
        history: { ...previous.history, turns: [
          ...previous.history.turns.filter((turn) => turn.request_key !== request_key),
          { request_key, question: body.question, answer },
        ] },
      });
      setQuestion("");
      setPending(undefined);
    } catch (failure) {
      if (isWebApiError(failure) && failure.status && failure.status < 500) setPending(undefined);
      throw failure;
    }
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
          <ResultMarkdown text={section.paragraphs.join("\n\n")} />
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
      {history?.can_ask && explanation && (
        <form className={styles.mentorForm} onSubmit={(event) => { event.preventDefault(); void run(ask); }}>
          <label htmlFor={fieldId}>Вопрос о стратегии</label>
          <Textarea id={fieldId} value={question} onChange={(event) => setQuestion(event.target.value)}
            maxLength={2000} rows={2} readOnly={busy || !!pending} />
          <Button size="sm" type="submit" disabled={busy || !question.trim()}>
            {pending ? "Повторить отправку с тем же ключом" : "Спросить Mentor"}
          </Button>
          {pending && !busy && <>
            <p>Ответ пока не подтверждён. Можно проверить историю или перейти к другому вопросу.</p>
            <Button size="sm" variant="ghost" onClick={() => { setPending(undefined); setQuestion(""); }}>Другой вопрос</Button>
          </>}
        </form>
      )}
      {(pending || error) && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(read)}>Проверить историю</Button>}
    </section>
  );
}
