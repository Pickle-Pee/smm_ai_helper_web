"use client";

import { DocumentAiActions } from "./DocumentAiActions";
import { applyDocumentAiCandidate, clearDocumentAiIntents, readDocumentAiIntent, type DocumentAiIntent } from "./documentAi";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bold, Download, Eye, Heading2, History, Italic, Link2, List, ListOrdered, Pencil, Save, Table2, Trash2 } from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button, IconButton } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { exceedsMarkdownBudget, MarkdownText } from "@/components/ui/MarkdownText";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input, Textarea } from "@/components/ui/Form";
import { ErrorState } from "@/components/ui/States";
import { useCabinetResource } from "@/features/projects/cabinet";
import { httpsSourceUrl } from "@/features/workspace/components/ResultMarkdown";
import type { DocumentApi } from "@/lib/api/v2/cabinet";
import type { QueryOf, Schemas } from "@/lib/api/v2/types";
import { validDocumentFields, type Document } from "./drafts";
import { documentError, useDocumentEditor } from "./useDocumentEditor";
import styles from "./CabinetDocuments.module.css";

type Format = NonNullable<QueryOf<"exportDocument">["format"]>;
const exportOptions = { markdown: ["Markdown", "md"], docx: ["DOCX", "docx"], pdf: ["PDF", "pdf"] } as const;

export function DocumentMarkdown({ markdown }: { markdown: string }) {
  if (!markdown.trim()) return <p className={styles.muted}>Документ пока пуст.</p>;
  if (exceedsMarkdownBudget(markdown)) return <MarkdownText text={markdown} />;
  return <div className={styles.markdown}>
    <Markdown skipHtml disallowedElements={["img"]} remarkPlugins={[remarkGfm]} urlTransform={httpsSourceUrl}
      components={{
        a: ({ href, children }) => href
          ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
          : <>{children}</>,
        table: ({ children }) => <div className={styles.table} tabIndex={0} role="region" aria-label="Таблица документа"><table>{children}</table></div>,
      }}>{markdown}</Markdown>
  </div>;
}

const tools = [
  { icon: Heading2, label: "Заголовок", format: (text: string) => "\n## " + (text || "Заголовок") + "\n" },
  { icon: Bold, label: "Полужирный", format: (text: string) => "**" + (text || "Текст") + "**" },
  { icon: Italic, label: "Курсив", format: (text: string) => "*" + (text || "Текст") + "*" },
  { icon: List, label: "Маркированный список", format: (text: string) => "\n" + (text || "Пункт").split("\n").map((line) => "- " + line).join("\n") + "\n" },
  { icon: ListOrdered, label: "Нумерованный список", format: (text: string) => "\n" + (text || "Пункт").split("\n").map((line, index) => String(index + 1) + ". " + line).join("\n") + "\n" },
  { icon: Link2, label: "Ссылка", format: (text: string) => "[" + (text || "Ссылка") + "](https://example.com)" },
  { icon: Table2, label: "Таблица", format: () => "\n\n| Колонка 1 | Колонка 2 |\n| --- | --- |\n| Значение | Значение |\n\n" },
];

export function DocumentEditor({ api, initial, userId, aiEnabled = false, suggestionId = null, onSaved, onRemove }: {
  api: DocumentApi; initial: Document; userId: number; aiEnabled?: boolean; suggestionId?: string | null;
  onSaved: (document: Document) => void; onRemove: () => void;
}) {
  const editor = useDocumentEditor(api, initial, userId, onSaved);
  const { document, fields, phase, dirty, storageFailed } = editor;
  const [preview, setPreview] = useState(!document.can_edit);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [format, setFormat] = useState<Format>("markdown");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const exportRequest = useRef<AbortController | null>(null);
  useEffect(() => () => exportRequest.current?.abort(), []);
  const mutating = phase === "checking" || phase === "restoring" || phase === "deleting";
  const actionsBlocked = dirty || phase === "saving" || mutating || phase === "conflict";
  const editing = document.can_edit && !mutating;
  const titleInvalid = !validDocumentFields({ title: fields.title, markdown: "" });
  const bodyInvalid = !validDocumentFields({ title: "Документ", markdown: fields.markdown });

  function applyFormat(formatSelection: (text: string) => string) {
    const textarea = input.current;
    if (!textarea) return;
    const { selectionStart, selectionEnd } = textarea;
    const inserted = formatSelection(fields.markdown.slice(selectionStart, selectionEnd));
    editor.update({ ...fields, markdown: fields.markdown.slice(0, selectionStart) + inserted + fields.markdown.slice(selectionEnd) });
    requestAnimationFrame(() => { textarea.focus(); textarea.setSelectionRange(selectionStart, selectionStart + inserted.length); });
  }

  async function download() {
    if (exportRequest.current || actionsBlocked) return;
    const controller = new AbortController();
    exportRequest.current = controller;
    setExporting(true);
    setExportError("");
    try {
      const file = await api.exportDocument(document.id, format, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(file);
      const anchor = window.document.createElement("a");
      anchor.href = url;
      anchor.download = "brenvio-document-" + document.id + "." + exportOptions[format][1];
      window.document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (failure) {
      if (!controller.signal.aborted) setExportError(documentError(failure, "Не удалось экспортировать документ."));
    } finally {
      if (!controller.signal.aborted) setExporting(false);
      exportRequest.current = null;
    }
  }

  return <Card padded className={styles.editor}>
    <header className={styles.editorHeader}>
      <div>
        <h2>{document.title}</h2>
        <p className={styles.muted} role="status">{phase === "saving" ? "Сохраняем изменения…"
          : phase === "checking" ? "Восстановление не подтверждено"
          : phase === "restoring" ? "Восстанавливаем версию…"
          : phase === "deleting" ? "Удаляем документ…"
          : phase === "conflict" ? "Обнаружена более новая версия"
          : dirty ? "Есть несохранённые изменения"
          : "Сохранённая версия " + document.version}</p>
        {document.source_result_id && <p className={styles.muted}>Создан из сохранённого ответа AI</p>}
        {!document.can_edit && <p className={styles.muted}>Доступ только для просмотра</p>}
      </div>
      <div className={styles.actions}>
        <Button size="sm" icon={History} disabled={mutating} onClick={() => setHistoryOpen(true)}>Версии</Button>
        {document.can_edit && <Button size="sm" variant="primary" icon={Save} disabled={!editor.canSave} onClick={() => void editor.save()}>Сохранить</Button>}
      </div>
    </header>
    {phase === "checking" && <div>
      <p role="alert">{editor.error ?? "Проверьте версию на сервере перед дальнейшими изменениями."}</p>
      <Button onClick={() => void editor.checkRestore()}>Проверить версию</Button>
    </div>}
    {editor.error && phase === "error" && <p role="alert" className={styles.error}>{editor.error}</p>}
    {storageFailed && <p role="alert" className={styles.error}>Браузер не смог сохранить резервный черновик. Сохраните изменения перед переходом.</p>}
    {phase === "conflict" && <div className={styles.conflict}>
      <p role="alert">Версия {document.version} уже сохранена на сервере. Сравните её с черновиком перед следующим сохранением.</p>
      <details>
        <summary>Открыть сохранённую версию</summary>
        <h3>{document.title}</h3>
        <DocumentMarkdown markdown={document.markdown} />
      </details>
      <div className={styles.actions}>
        <Button size="sm" onClick={() => editor.resolveConflict(false)}>Отменить правки и открыть версию {document.version}</Button>
        {document.can_edit && <Button size="sm" onClick={() => editor.resolveConflict(true)}>Продолжить со своим черновиком</Button>}
      </div>
    </div>}
    {(document.can_edit || dirty) && <Field label="Название документа"
      error={titleInvalid ? "Укажите название до 200 символов." : undefined}>
      {(control) => <Input {...control} value={fields.title} readOnly={!editing}
        onChange={(event) => editor.update({ ...fields, title: event.target.value })} />}
    </Field>}
    <div className={styles.body}>
      {(document.can_edit || dirty) && <div className={styles.toolbar}>
        <Button size="sm" icon={preview ? Pencil : Eye} aria-pressed={preview} onClick={() => setPreview(!preview)}>
          {preview ? "Текст Markdown" : "Предпросмотр"}
        </Button>
        {!preview && editing && <div className={styles.actions} role="group" aria-label="Форматирование">
          {tools.map(({ icon, label, format }) =>
            <IconButton key={label} size="sm" icon={icon} label={label} onClick={() => applyFormat(format)} />)}
        </div>}
      </div>}
      {preview ? <div className={styles.bodyPreview}><DocumentMarkdown markdown={fields.markdown} /></div>
        : <Field label="Содержимое Markdown" error={bodyInvalid ? "Сократите содержимое до 100 000 символов." : undefined}>
          {(control) => <Textarea {...control} ref={input} className={styles.textarea} rows={17}
            placeholder="Начните писать…" value={fields.markdown} readOnly={!editing}
            onChange={(event) => editor.update({ ...fields, markdown: event.target.value })} />}
        </Field>}
    </div>
    {suggestionId && <SuggestionReview key={suggestionId} id={suggestionId} userId={userId} document={document}
      blocked={actionsBlocked} onApply={editor.applySuggestion} />}
    {aiEnabled && document.can_edit && <DocumentAiActions document={document} userId={userId} disabled={actionsBlocked}
      selection={() => {
        const { selectionStart = 0, selectionEnd = 0 } = input.current ?? {};
        return selectionEnd > selectionStart ? [selectionStart, selectionEnd] : [0, document.markdown.length];
      }} />}
    <footer className={styles.editorFooter}>
      <div className={styles.actions}>
        <select className={styles.exportFormat} aria-label="Формат экспорта" value={format} disabled={exporting}
          onChange={(event) => setFormat(event.target.value as Format)}>
          {Object.entries(exportOptions).map(([key, [label]]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <Button size="sm" icon={Download} disabled={actionsBlocked || exporting} onClick={() => void download()}>
          {exporting ? "Готовим файл…" : "Скачать"}
        </Button>
      </div>
      {document.can_edit && <Button size="sm" variant="ghost" icon={Trash2} disabled={actionsBlocked} onClick={() => setDeleteOpen(true)}>Удалить</Button>}
    </footer>
    {exportError && <p role="alert" className={styles.error}>{exportError}</p>}
    {historyOpen && phase === "restoring" && <Dialog open title="История версий" onClose={() => setHistoryOpen(false)}>
      <p role="status">Восстанавливаем версию…</p>
    </Dialog>}
    {historyOpen && phase !== "restoring" && <DocumentHistory api={api} document={document} blocked={actionsBlocked} onClose={() => setHistoryOpen(false)}
      onRestore={async (version) => { await editor.restore(version); setHistoryOpen(false); }} />}
    <Dialog open={deleteOpen} onClose={() => setDeleteOpen(false)} title="Удалить документ?"
      description="Документ исчезнет из списка проекта."
      footer={<>
        <Button onClick={() => setDeleteOpen(false)}>Отмена</Button>
        <Button variant="danger" disabled={actionsBlocked} onClick={() => {
          setDeleteOpen(false);
          void editor.remove(onRemove);
        }}>Удалить документ</Button>
      </>} />
  </Card>;
}

function SuggestionReview({ id, userId, document, blocked, onApply }: {
  id: string; userId: number; document: Document; blocked: boolean;
  onApply: (intent: DocumentAiIntent) => Promise<boolean>;
}) {
  const [closed, setClosed] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState("");

  function close() {
    clearDocumentAiIntents(userId, id);
    setClosed(true);
  }

  if (closed) return null;
  const intent = readDocumentAiIntent(userId, document.org_id, id);
  if (!intent?.candidate || intent.documentId !== document.id || intent.projectId !== document.project_id) {
    return <p role="status" className={styles.muted}>Предложение уже рассмотрено или срок просмотра истёк.</p>;
  }
  const applicable = applyDocumentAiCandidate(document, intent) !== undefined;

  async function apply() {
    if (blocked || applying || !intent || !applicable) return;
    setApplying(true);
    setError("");
    try {
      if (await onApply(intent)) close();
      else setError("Документ изменился. Откройте актуальную версию и начните новый запрос.");
    } catch (failure) {
      setError(documentError(failure, "Не удалось сверить версию документа. Повторите попытку."));
    } finally {
      setApplying(false);
    }
  }

  return <section className={styles.suggestion} aria-label="Предложение AI">
    <h3>Предложение AI</h3>
    <div className={styles.comparison}>
      <section><h4>Исходный фрагмент</h4><DocumentMarkdown markdown={intent.source} /></section>
      <section><h4>Предложенный текст</h4><DocumentMarkdown markdown={intent.candidate} /></section>
    </div>
    {!applicable && <p className={styles.muted}>Версия документа изменилась или предложение превышает допустимый объём.</p>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    <div className={styles.actions}>
      <Button size="sm" onClick={close} disabled={applying}>Отклонить</Button>
      <Button size="sm" variant="primary" disabled={!applicable || blocked || applying} onClick={() => void apply()}>
        {applying ? "Проверяем версию…" : "Применить к документу"}
      </Button>
    </div>
  </section>;
}

function DocumentHistory({ api, document, blocked, onClose, onRestore }: {
  api: DocumentApi; document: Document; blocked: boolean; onClose: () => void;
  onRestore: (version: number) => Promise<void>;
}) {
  const load = useCallback((signal: AbortSignal) => api.listDocumentVersions(document.id, {}, { signal }), [api, document.id]);
  const { resource, reload } = useCabinetResource(load);
  const [version, setVersion] = useState<number>();
  const [more, setMore] = useState<Schemas["RevisionList"]>();
  const [error, setError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const cursor = more ? more.next_before : resource.status === "ready" ? resource.data.next_before : null;
  async function loadMore() {
    if (!cursor || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoadingMore(true);
    setError("");
    try {
      const page = await api.listDocumentVersions(document.id, { before: cursor }, { signal: controller.signal });
      if (!controller.signal.aborted) setMore({ ...page, items: [...(more?.items ?? []), ...page.items] });
    } catch (failure) {
      if (!controller.signal.aborted) setError(documentError(failure, "Не удалось загрузить предыдущие версии."));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setLoadingMore(false);
    }
  }

  return <Dialog open onClose={onClose} title="История версий" size="lg">
    {resource.status === "loading" && <p role="status">Загружаем историю…</p>}
    {resource.status === "error" && <ErrorState title="Не удалось загрузить версии" onRetry={reload} />}
    {resource.status === "ready" && <div className={styles.history}>
      <div>
        <ul className={styles.list}>
          {[...resource.data.items, ...(more?.items ?? [])].map((revision) => <li key={revision.version}>
            <button type="button" className={styles.listItem} aria-current={revision.version === version ? "true" : undefined}
              onClick={() => setVersion(revision.version)}>
              <span><strong>Версия {revision.version}</strong>
                <time dateTime={revision.created_at}>{new Date(revision.created_at).toLocaleString("ru-RU")}</time>
                {revision.restored_from !== null && <small>Из версии {revision.restored_from}</small>}</span>
            </button>
          </li>)}
        </ul>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        {cursor && <Button size="sm" disabled={loadingMore} onClick={() => void loadMore()}>Предыдущие версии</Button>}
      </div>
      {version ? <RevisionPreview key={version} api={api} document={document} version={version}
        blocked={blocked} onRestore={onRestore} /> : <p className={styles.muted}>Выберите версию для просмотра.</p>}
    </div>}
  </Dialog>;
}

function RevisionPreview({ api, document, version, blocked, onRestore }: {
  api: DocumentApi; document: Document; version: number; blocked: boolean;
  onRestore: (version: number) => Promise<void>;
}) {
  const load = useCallback((signal: AbortSignal) => api.getDocumentVersion(document.id, version, { signal }), [api, document.id, version]);
  const { resource, reload } = useCabinetResource(load);
  const [confirm, setConfirm] = useState(false);
  if (resource.status === "loading") return <p role="status">Загружаем версию…</p>;
  if (resource.status === "error" || resource.data.version !== version) return <ErrorState title="Не удалось открыть версию" onRetry={reload} />;
  return <div className={styles.revision}>
    <h3>{resource.data.title}</h3>
    <DocumentMarkdown markdown={resource.data.markdown} />
    {document.can_edit && version !== document.version && <>
      {confirm ? <div className={styles.confirm}>
        <p>Эта версия станет текущей. Остальные версии останутся в истории.</p>
        <div className={styles.actions}>
          <Button size="sm" onClick={() => setConfirm(false)}>Отмена</Button>
          <Button size="sm" variant="primary" disabled={blocked} onClick={() => { setConfirm(false); void onRestore(version); }}>
            Восстановить версию {version}
          </Button>
        </div>
      </div> : <Button size="sm" disabled={blocked} onClick={() => setConfirm(true)}>Восстановить…</Button>}
      {blocked && <p className={styles.muted}>Сохраните изменения перед восстановлением.</p>}
    </>}
  </div>;
}
