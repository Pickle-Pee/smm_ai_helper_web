"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { FileText, Files, FolderOpen, Plus, Search } from "lucide-react";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input, Select } from "@/components/ui/Form";
import { Page, PageHeader } from "@/components/ui/PageHeader";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { useCabinetSession } from "@/features/account/CabinetSession";
import { useCabinetProjects, useCabinetResource } from "@/features/projects/cabinet";
import type { DocumentApi } from "@/lib/api/v2/cabinet";
import { WORKSPACE_UI_ENABLED } from "@/lib/cabinet-mode";
import { isWebApiError } from "@/lib/api/v2/errors";
import type { Project, Schemas } from "@/lib/api/v2/types";
import { documentHref } from "./routes";
import { DocumentEditor } from "./DocumentEditor";
import { validDocumentFields, type Document } from "./drafts";
import { assertDocumentScope, documentError } from "./useDocumentEditor";
import styles from "./CabinetDocuments.module.css";

function validIdentifier(value: string) {
  return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
}

export function CabinetDocuments() {
  const { me } = useCabinetSession();
  const { memberships, organization, chooseOrganization, projects, reloadOrganizations, reloadProjects } = useCabinetProjects();
  const router = useRouter();
  const params = useSearchParams();
  if (!me.features.documents) return <Page><EmptyState icon={Files} title="Документы недоступны" description="Хранилище документов пока не включено для этой сессии." /></Page>;
  if (memberships.status === "loading" || projects.status === "loading") return <Page><p role="status">Загружаем проекты…</p></Page>;
  if (memberships.status === "error") return <Page><ErrorState title="Не удалось загрузить рабочие пространства" onRetry={reloadOrganizations} /></Page>;
  if (projects.status === "error") return <Page><ErrorState title="Не удалось загрузить проекты" onRetry={reloadProjects} /></Page>;

  const selectedProjectId = params.get("project");
  const documentId = params.get("doc")?.toLowerCase();
  const suggestionId = params.get("suggestion");
  const project = selectedProjectId ? projects.data.find((item) => item.id === selectedProjectId.toLowerCase()) : projects.data[0];
  return (
    <Page wide>
      <PageHeader title="Документы" />
      {memberships.data.length > 1 && <div className={styles.filters}>
        <Field label="Рабочее пространство">
          {(control) => <Select {...control} value={organization?.organization.id ?? ""} onChange={(event) => {
            chooseOrganization(event.target.value);
            // Preserve a deep link while switching organizations to find its project.
          }}>
            {memberships.data.map(({ organization }) => <option key={organization.id} value={organization.id}>{organization.name}</option>)}
          </Select>}
        </Field>
      </div>}
      {projects.data.length > 0 && <div className={styles.filters}>
        <Field label="Проект">
          {(control) => <Select {...control} value={project?.id ?? ""} onChange={(event) => router.replace(documentHref(event.target.value), { scroll: false })}>
            {!project && <option value="" disabled>Выберите проект</option>}
            {projects.data.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>}
        </Field>
      </div>}
      {project
        ? <ProjectDocuments key={project.id} project={project} documentId={documentId} suggestionId={suggestionId}
          onSelect={(id) => router.replace(documentHref(project.id, id), { scroll: false })} />
        : <EmptyState icon={FolderOpen}
          title={selectedProjectId ? "Проект из ссылки недоступен" : "Нет доступных проектов"}
          action={selectedProjectId ? <ButtonLink href="/documents">К документам</ButtonLink> : <ButtonLink href="/projects">К проектам</ButtonLink>} />}
    </Page>
  );
}

function ProjectDocuments({ project, documentId, suggestionId, onSelect }: {
  project: Project; documentId?: string; suggestionId: string | null; onSelect: (id?: string) => void;
}) {
  const { api, me } = useCabinetSession();
  const [query, setQuery] = useState("");
  const [title, setTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [listVersion, setListVersion] = useState(0);
  const refreshList = useCallback(() => setListVersion((value) => value + 1), []);
  const canCreate = project.status !== "archived" && (project.role === "owner" || project.role === "editor");

  function search(event: FormEvent) {
    event.preventDefault();
    setTitle(query.trim());
  }

  return (
    <div className={styles.workspace}>
      <Card padded className={styles.library}>
        <div className={styles.libraryTitle}>
          <h2>Файлы проекта</h2>
          {canCreate && <Button icon={Plus} size="sm" onClick={() => setCreating(true)}>Создать</Button>}
        </div>
        <form className={styles.search} onSubmit={search}>
          <Input aria-label="Поиск по названию" placeholder="Поиск по названию" type="search" maxLength={200}
            value={query} onChange={(event) => { setQuery(event.target.value); if (!event.target.value) setTitle(""); }} />
          <Button size="sm" type="submit" icon={Search}>Найти</Button>
        </form>
        <DocumentList key={title + ":" + listVersion} api={api} project={project} title={title} selected={documentId} onSelect={onSelect} />
      </Card>
      {documentId && validIdentifier(documentId)
        ? <LoadedDocument key={documentId} api={api} project={project} id={documentId} userId={me.user.id}
          aiEnabled={WORKSPACE_UI_ENABLED && me.features.copilot_requests && me.features.web_chat && project.permissions.can_submit}
          suggestionId={suggestionId}
          onSaved={refreshList} onRemove={() => { refreshList(); onSelect(); }} />
        : <Card padded><EmptyState icon={FileText}
          title={documentId ? "Некорректная ссылка на документ" : "Откройте документ"}
          description={canCreate && !documentId ? "Выберите файл проекта или создайте новый документ." : undefined} /></Card>}
      {creating && <CreateDocument api={api} project={project} onClose={() => setCreating(false)} onCreated={(created) => {
        setCreating(false);
        setQuery("");
        setTitle("");
        refreshList();
        onSelect(created.id);
      }} />}
    </div>
  );
}

function DocumentList({ api, project, title, selected, onSelect }: {
  api: DocumentApi; project: Project; title: string; selected?: string; onSelect: (id: string) => void;
}) {
  const load = useCallback((signal: AbortSignal) => api.listDocuments(project.id, { title: title || undefined }, { signal }),
    [api, project.id, title]);
  const { resource, reload } = useCabinetResource(load);
  const [more, setMore] = useState<Schemas["DocumentList"]>();
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  useEffect(() => () => request.current?.abort(), []);

  if (resource.status === "loading") return <p role="status">Загружаем документы…</p>;
  if (resource.status === "error") return <ErrorState compact title="Не удалось загрузить документы"
    description={documentError(resource.error, "Проверьте соединение и повторите попытку.")} onRetry={reload} />;
  const items = [...new Map([...resource.data.items, ...(more?.items ?? [])]
    .filter((item) => item.org_id === project.org_id && item.project_id === project.id)
    .map((item) => [item.id, item])).values()];
  const cursor = more ? more.next_cursor : resource.data.next_cursor;
  async function loadMore() {
    if (!cursor || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoadingMore(true);
    setError("");
    try {
      const page = await api.listDocuments(project.id, { cursor, title: title || undefined }, { signal: controller.signal });
      if (!controller.signal.aborted) setMore({ ...page, items: [...(more?.items ?? []), ...page.items] });
    } catch (failure) {
      if (!controller.signal.aborted) setError(documentError(failure, "Не удалось загрузить следующие документы."));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setLoadingMore(false);
    }
  }

  return <>
    {items.length > 0 ? <ul className={styles.list}>
      {items.map((item) => <li key={item.id}>
        <button type="button" className={styles.listItem} aria-current={item.id === selected ? "true" : undefined} onClick={() => onSelect(item.id)}>
          <FileText size={18} aria-hidden />
          <span><strong>{item.title}</strong><time dateTime={item.updated_at}>{new Date(item.updated_at).toLocaleDateString("ru-RU")}</time></span>
        </button>
      </li>)}
    </ul> : <p className={styles.muted}>{title ? "По этому названию ничего не найдено." : "В проекте пока нет документов."}</p>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {cursor && <Button size="sm" onClick={() => void loadMore()} disabled={loadingMore}>
      {loadingMore ? "Загрузка…" : "Ещё документы"}
    </Button>}
  </>;
}

function LoadedDocument({ api, project, id, userId, aiEnabled, suggestionId, onSaved, onRemove }: {
  api: DocumentApi; project: Project; id: string; userId: number; aiEnabled: boolean; suggestionId: string | null;
  onSaved: () => void; onRemove: () => void;
}) {
  const load = useCallback(async (signal: AbortSignal) =>
    assertDocumentScope(await api.getDocument(id, { signal }), id, project.id, project.org_id), [api, id, project.id, project.org_id]);
  const { resource, reload } = useCabinetResource(load);
  if (resource.status === "loading") return <Card padded><p role="status">Загружаем документ…</p></Card>;
  if (resource.status === "error") return <Card padded><ErrorState title="Не удалось открыть документ"
    description={documentError(resource.error, "Проверьте ссылку и доступ к проекту.")} onRetry={reload} /></Card>;
  return <DocumentEditor api={api} initial={resource.data} userId={userId} aiEnabled={aiEnabled} suggestionId={suggestionId} onSaved={onSaved} onRemove={onRemove} />;
}

function CreateDocument({ api, project, onClose, onCreated }: {
  api: DocumentApi; project: Project; onClose: () => void; onCreated: (document: Document) => void;
}) {
  const [title, setTitle] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const attempt = useRef<{ title: string; key: string } | undefined>(undefined);
  const busy = useRef(false);
  const request = useRef<AbortController>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function create(event: FormEvent) {
    event.preventDefault();
    const fields = { title: title.trim(), markdown: "" };
    if (busy.current || !validDocumentFields(fields)) return;
    if (attempt.current?.title !== fields.title) attempt.current = { title: fields.title, key: crypto.randomUUID() };
    busy.current = true;
    setLoading(true);
    setError("");
    const controller = new AbortController();
    request.current = controller;
    try {
      const created = await api.createDocument(project.id, fields, attempt.current.key, { signal: controller.signal });
      if (!controller.signal.aborted) onCreated(assertDocumentScope(created, created.id, project.id, project.org_id));
    } catch (failure) {
      if (!controller.signal.aborted) setError(isWebApiError(failure) && failure.outcomeUnknown
        ? "Ответ не получен. Повторите создание с тем же названием, чтобы проверить результат."
        : documentError(failure, "Не удалось создать документ."));
    } finally {
      if (!controller.signal.aborted) { busy.current = false; setLoading(false); }
    }
  }

  return <Dialog open onClose={() => { if (!busy.current) onClose(); }} title="Новый документ">
    <form className={styles.create} onSubmit={(event) => void create(event)}>
      <Field label="Название">
        {(control) => <Input {...control} autoFocus required value={title} disabled={loading} onChange={(event) => setTitle(event.target.value)} />}
      </Field>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <Button variant="primary" type="submit" disabled={loading || !validDocumentFields({ title, markdown: "" })}>
        {loading ? "Создаём…" : "Создать документ"}
      </Button>
    </form>
  </Dialog>;
}
