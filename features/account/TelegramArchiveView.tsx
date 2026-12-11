"use client";

import { useEffect, useState } from "react";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Page, PageHeader } from "@/components/ui/PageHeader";
import { WORKSPACE_UI_ENABLED } from "@/lib/cabinet-mode";
import { isWebApiError } from "@/lib/api/v2/errors";
import type { Schemas } from "@/lib/api/v2/types";
import { TelegramOriginAttach } from "./TelegramOriginAttach";
import { useCabinetSession } from "./CabinetSession";
import styles from "./TelegramArchiveView.module.css";

const PAGE_SIZE = 10;
const DISCUSSION_SOURCES = new Set<Schemas["LegacySourceType"]>(["graph", "workflow", "task", "conversation"]);
const SAVED_STATES = new Set(["done", "completed", "completed_with_limitations", "awaiting_creative", "awaiting_mentor", "succeeded"]);
const typeLabels: Record<Schemas["LegacySourceType"], string> = {
  graph: "Стратегия",
  workflow: "Маркетинговый проект",
  task: "Задача",
  receipt: "Сохранённый запрос",
  legacy: "Общий диалог",
  conversation: "Диалог",
};
const dateFormat = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium" });
const WORKFLOW_ID = /^w:[0-9a-f]{32}$/;
const PNG_ID = /^[0-9a-f]{32}$/;

function archiveError(reason: unknown) {
  if (isWebApiError(reason)) {
    if (reason.code === "telegram_identity_required") return "Подключите Telegram в настройках, чтобы открыть личный архив.";
    if (reason.code === "feature_disabled") return "Архив Telegram сейчас недоступен.";
    if (reason.status === 404) return "Сохранённые данные недоступны.";
  }
  return "Не удалось загрузить архив. Попробуйте ещё раз.";
}

export function TelegramArchiveView() {
  const { api, me } = useCabinetSession();
  const [offset, setOffset] = useState(0);
  const [check, setCheck] = useState(0);
  const [page, setPage] = useState<Schemas["LegacyHistoryPage"]>();
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<{ id: string; type: "main" | "discussion" }>();

  function toggle(id: string, type: "main" | "discussion") {
    setSelected((current) => current?.id === id && current.type === type ? undefined : { id, type });
  }

  useEffect(() => {
    let controller: AbortController | undefined;
    function load() {
      controller?.abort();
      const current = new AbortController();
      controller = current;
      setSelected(undefined);
      setPage(undefined);
      setError("");
      void api.listTelegramHistory({ offset, limit: PAGE_SIZE }, { signal: current.signal }).then(
        (value) => { if (!current.signal.aborted) setPage(value); },
        (reason: unknown) => { if (!current.signal.aborted) setError(archiveError(reason)); },
      );
    }
    load();
    window.addEventListener("focus", load);
    window.addEventListener("pageshow", load);
    return () => {
      controller?.abort();
      window.removeEventListener("focus", load);
      window.removeEventListener("pageshow", load);
    };
  }, [api, check, me.user.id, offset]);

  return (
    <Page>
      <PageHeader title="Архив Telegram" actions={<ButtonLink href="/settings">Настройки подключения</ButtonLink>} />
      {error ? <>
        <p role="alert">{error}</p>
        <Button onClick={() => setCheck((value) => value + 1)}>Обновить архив</Button>
      </> : !page ? <p role="status">Загружаем архив…</p> : <>
        <TelegramBrand />
        {page.items.length === 0 && <p>Сохранённых записей на этой странице нет.</p>}
        <ul className={styles.items}>
          {page.items.map((item) => {
            const isConversation = item.source_type === "legacy" || item.source_type === "conversation";
            const isOpen = selected?.id === item.public_id && selected.type === "main";
            const discussionOpen = selected?.id === item.public_id && selected.type === "discussion";
            const canCheckOrigin = WORKSPACE_UI_ENABLED && me.features.telegram_origin_continuation &&
              item.source_type === "conversation" && /^c:[0-9]{1,19}$/.test(item.public_id);
            return (
              <li key={item.public_id}>
                <Card padded>
                  <h2>{item.title}</h2>
                  <p>{typeLabels[item.source_type]} · <time dateTime={item.last_activity_at}>{dateFormat.format(new Date(item.last_activity_at))}</time></p>
                  {item.short_description && <p>{item.short_description}</p>}
                  <div className={styles.pagination}>
                    {(isConversation || SAVED_STATES.has(item.status)) && (
                      <Button aria-expanded={isOpen} onClick={() => toggle(item.public_id, "main")}>
                        {isOpen ? "Закрыть" : "Открыть"} {isConversation ? "диалог" : "результат"}
                      </Button>
                    )}
                    {DISCUSSION_SOURCES.has(item.source_type) && (
                      <Button aria-expanded={discussionOpen} onClick={() => toggle(item.public_id, "discussion")}>
                        {discussionOpen ? "Закрыть" : "Открыть"} обсуждение
                      </Button>
                    )}
                  </div>
                  {isOpen && (isConversation ? <Conversation publicId={item.public_id} /> : <SavedResult publicId={item.public_id} />)}
                  {isOpen && canCheckOrigin && <TelegramOriginAttach sourceId={item.public_id} title={item.title} />}
                  {discussionOpen && <Discussion publicId={item.public_id} />}
                </Card>
              </li>
            );
          })}
        </ul>
        <div className={styles.pagination}>
          {offset > 0 && <Button onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Предыдущая страница</Button>}
          {page.next_offset !== null && <Button onClick={() => setOffset(page.next_offset ?? 0)}>Следующая страница</Button>}
        </div>
      </>}
    </Page>
  );
}

function TelegramBrand() {
  const { api } = useCabinetSession();
  const [brand, setBrand] = useState<Schemas["ArchiveTelegramBrand"]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    void api.getTelegramArchiveBrand({ signal: abort.signal }).then(
      (value) => { if (!abort.signal.aborted) setBrand(value); },
      (reason: unknown) => {
        if (!abort.signal.aborted && !(isWebApiError(reason) && reason.status === 404)) {
          setError("Не удалось загрузить профиль бренда Telegram.");
        }
      },
    );
    return () => abort.abort();
  }, [api]);

  if (error) return <p role="status">{error}</p>;
  if (!brand) return null;
  const fields = [
    ["Продукт", brand.product_description],
    ["Аудитория", brand.audience],
    ["Тон", brand.tone],
    ["Цели", brand.goals.join("\n")],
    ["Каналы", brand.channels.join("\n")],
  ];
  return (
    <Card padded>
      <h2>Бренд Telegram</h2>
      {brand.brand_name && <p>{brand.brand_name}</p>}
      <dl className={styles.brand}>
        {fields.map(([label, value]) => value && <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
    </Card>
  );
}

function SavedResult({ publicId }: { publicId: string }) {
  const { api } = useCabinetSession();
  const [result, setResult] = useState<Schemas["ArchiveSavedResult"]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    void api.getTelegramHistoryItem(publicId, { signal: abort.signal }).then(
      (value) => { if (!abort.signal.aborted) setResult(value); },
      (reason: unknown) => { if (!abort.signal.aborted) setError(archiveError(reason)); },
    );
    return () => abort.abort();
  }, [api, publicId]);
  if (error) return <p role="alert">{error}</p>;
  if (!result) return <p role="status">Загружаем результат…</p>;
  const imageIds = publicId.length === 34 && WORKFLOW_ID.test(publicId) && Array.isArray(result.image_ids)
    ? [...new Set(result.image_ids.filter((id) => typeof id === "string" && id.length === 32 && PNG_ID.test(id)))].slice(0, 3)
    : [];
  return (
    <div className={styles.messages}>
      {result.sections.map(({ heading, text }, index) => (
        <section key={index}>
          <h3>{heading}</h3>
          <p>{text}</p>
        </section>
      ))}
      {imageIds.length > 0 && (
        <ul className={styles.images} aria-label="Сохранённые изображения">
          {imageIds.map((id, index) => (
            <li key={id}><ArchiveImage publicId={publicId} imageId={id} index={index} /></li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ArchiveImage({ publicId, imageId, index }: { publicId: string; imageId: string; index: number }) {
  const [unavailable, setUnavailable] = useState(false);
  if (unavailable) return <p role="status">Сохранённое изображение недоступно.</p>;
  // The same-origin resource requires the caller's current session and must bypass image optimization.
  return <img
    className={styles.image}
    src={`/api/v2/me/telegram-history/${encodeURIComponent(publicId)}/images/${imageId}`}
    alt={`Изображение из результата ${index + 1}`}
    referrerPolicy="no-referrer"
    decoding="async"
    onError={() => setUnavailable(true)}
  />;
}

function Conversation({ publicId }: { publicId: string }) {
  const { api } = useCabinetSession();
  const [result, setResult] = useState<Schemas["TelegramArchiveConversation"]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    void api.getTelegramArchiveConversation(publicId, { signal: abort.signal }).then(
      (value) => { if (!abort.signal.aborted) setResult(value); },
      (reason: unknown) => { if (!abort.signal.aborted) setError(archiveError(reason)); },
    );
    return () => abort.abort();
  }, [api, publicId]);

  if (error) return <p role="alert">{error}</p>;
  if (!result) return <p role="status">Загружаем сообщения…</p>;
  return (
    <div className={styles.messages}>
      {result.older_messages_omitted && <p>Показаны последние сообщения.</p>}
      {result.messages.length === 0 ? <p>В диалоге нет сообщений.</p> : (
        <ol className={styles.items}>
          {result.messages.map((message, index) => (
            <li key={index}>
              <strong>{message.role === "user" ? "Вы" : "Brenvio"}</strong>
              <p>{message.text}</p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Discussion({ publicId }: { publicId: string }) {
  const { api } = useCabinetSession();
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<Schemas["ArchiveDiscussion"]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    setPage(undefined);
    setError("");
    void api.getTelegramArchiveDiscussion(publicId, { offset, limit: PAGE_SIZE }, { signal: abort.signal }).then(
      (value) => { if (!abort.signal.aborted) setPage(value); },
      (reason: unknown) => { if (!abort.signal.aborted) setError(archiveError(reason)); },
    );
    return () => abort.abort();
  }, [api, offset, publicId]);
  if (error) return <p role="alert">{error}</p>;
  if (!page) return <p role="status">Загружаем обсуждение…</p>;
  return (
    <div className={styles.messages}>
      {!page.turns.length && <p>В этом обсуждении нет сохранённых сообщений.</p>}
      <ol className={styles.items}>
        {page.turns.map(({ question, reply }, index) => (
          <li key={index}>
            {question && <><strong>Вы</strong><p>{question}</p></>}
            {reply && <><strong>Brenvio</strong><p>{reply}</p></>}
          </li>
        ))}
      </ol>
      <div className={styles.pagination}>
        {offset > 0 && <Button onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Более новые сообщения</Button>}
        {page.next_offset !== null && <Button onClick={() => setOffset(page.next_offset ?? 0)}>Более ранние сообщения</Button>}
      </div>
    </div>
  );
}
