"use client";

import { FolderSearch, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Field, Input, Select, Textarea } from "@/components/ui/Form";
import { Page, PageHeader } from "@/components/ui/PageHeader";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { useCabinetSession } from "@/features/account/CabinetSession";
import { isWebApiError } from "@/lib/api/v2/errors";
import { PROJECT_ROLE_LABEL, toUiProject } from "@/lib/api/v2/presenters";
import type { ProjectCreate } from "@/lib/api/v2/types";
import { useNow } from "@/lib/hooks";
import { cabinetWriteError, useCabinetProjects } from "./cabinet";
import { readProjectAttempt, storeProjectAttempt, type ProjectAttempt } from "./projectAttempt";
import { ProjectCard } from "./components/ProjectCard";
import styles from "./Projects.module.css";
import cabinetStyles from "./CabinetProjects.module.css";

export function OrganizationSelector() {
  const { memberships, organization, chooseOrganization, reloadOrganizations } = useCabinetProjects();
  if (memberships.status === "loading") return <p role="status">Загружаем организации…</p>;
  if (memberships.status === "error") return <ErrorState compact title="Организации недоступны" onRetry={reloadOrganizations} />;
  if (!organization) return <p>Нет доступных организаций.</p>;

  return (
    <div className={cabinetStyles.organization}>
      <Field label="Активная организация">
        {(control) => <Select {...control} value={organization.organization.id} onChange={(event) => chooseOrganization(event.target.value)}>
          {memberships.data.map(({ organization: org }) => <option key={org.id} value={org.id}>{org.name}</option>)}
        </Select>}
      </Field>
      <p>Роль в организации — {PROJECT_ROLE_LABEL[organization.role]}</p>
    </div>
  );
}

export function CabinetProjectList({ limit }: { limit?: number }) {
  const { memberships, projects, reloadProjects, organization } = useCabinetProjects();
  const now = useNow();
  if (memberships.status !== "ready" || !organization) return null;
  if (projects.status === "loading") return <p role="status">Загружаем проекты…</p>;
  if (projects.status === "error") return <ErrorState title="Не удалось загрузить проекты" onRetry={reloadProjects} />;
  if (!projects.data.length) return <EmptyState icon={FolderSearch} title="Проектов пока нет" />;

  return (
    <ul className={styles.grid}>
      {projects.data.slice(0, limit).map((project) => (
        <li key={project.id}>
          <ProjectCard project={toUiProject(project)} stats={{ roleLabel: PROJECT_ROLE_LABEL[project.role] }} now={now} />
        </li>
      ))}
    </ul>
  );
}

export function CabinetProjectsView({ initialBrandSetup = false }: { initialBrandSetup?: boolean }) {
  const { organization } = useCabinetProjects();
  const [creatingFor, setCreatingFor] = useState<string>();
  const [setupDismissed, setSetupDismissed] = useState(false);
  const orgId = organization?.organization.id;
  const canCreate = organization && organization.role !== "viewer";

  return (
    <Page>
      <PageHeader title="Проекты и бренды" actions={canCreate && <Button variant="primary" icon={Plus} onClick={() => setCreatingFor(orgId)}>Новый проект</Button>} />
      <OrganizationSelector />
      {canCreate && orgId && (creatingFor === orgId || (initialBrandSetup && !setupDismissed)) && (
        <CreateProject key={orgId} orgId={orgId} onClose={() => {
          setCreatingFor(undefined);
          setSetupDismissed(true);
        }} />
      )}
      <CabinetProjectList />
    </Page>
  );
}

function CreateProject({ orgId, onClose }: { orgId: string; onClose: () => void }) {
  const { api, me } = useCabinetSession();
  const userId = me.user.id;
  const [restored] = useState(() => readProjectAttempt(userId, orgId));
  const { reloadProjects } = useCabinetProjects();
  const router = useRouter();
  const [name, setName] = useState(restored?.body.name ?? "");
  const [status, setStatus] = useState<"active" | "draft">(restored?.body.status ?? "active");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(restored ? "Результат создания неизвестен. Повтор использует прежний ключ." : "");
  const [uncertain, setUncertain] = useState(!!restored);
  const pending = useRef(false);
  const requestController = useRef<AbortController | null>(null);
  const attempt = useRef<ProjectAttempt | null>(restored);
  useEffect(() => () => requestController.current?.abort(), []);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || !name.trim()) return;
    const fields = new FormData(event.currentTarget);
    const product = String(fields.get("product") ?? "").trim();
    const audience = String(fields.get("audience") ?? "").trim();
    const goal = String(fields.get("goal") ?? "").trim();
    const body: ProjectCreate = { name: name.trim(), status };
    if (product || audience || goal) {
      body.brand = {
        ...(product ? { product_description: product } : {}),
        ...(audience ? { audience } : {}),
        ...(goal ? { goals: [goal] } : {}),
      };
    }
    const request = attempt.current ?? { key: crypto.randomUUID(), body };
    attempt.current = request;
    const stored = storeProjectAttempt(userId, orgId, request);
    const controller = new AbortController();
    requestController.current = controller;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const project = await api.createProject(orgId, request.body, request.key, { signal: controller.signal });
      if (controller.signal.aborted) return;
      storeProjectAttempt(userId, orgId, null);
      reloadProjects();
      onClose();
      router.push(`/projects/${encodeURIComponent(project.id)}`);
    } catch (err) {
      if (controller.signal.aborted) return;
      const unknown = isWebApiError(err) && err.outcomeUnknown;
      if (!unknown) {
        attempt.current = null;
        storeProjectAttempt(userId, orgId, null);
      }
      setUncertain(unknown);
      setError(unknown ? "Ответ потерян. Повторить запрос можно с тем же ключом, чтобы не создать дубликат." +
        (stored ? "" : " Не закрывайте вкладку. Сохранить ключ в браузере не удалось.") : cabinetWriteError(err));
    } finally {
      pending.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <Card padded>
      <form method="post" className={cabinetStyles.form} onSubmit={create}>
        <h2>Новый проект</h2>
        <Field label="Название проекта" required>
          {(control) => <Input {...control} value={name} required maxLength={120} readOnly={busy || uncertain} onChange={(event) => setName(event.target.value)} />}
        </Field>
        <Field label="Статус">
          {(control) => <Select {...control} value={status} disabled={busy || uncertain} onChange={(event) => setStatus(event.target.value === "draft" ? "draft" : "active")}>
            <option value="active">Активный</option>
            <option value="draft">Черновик</option>
          </Select>}
        </Field>
        <fieldset className={cabinetStyles.brandSetup}>
          <legend>Контекст бренда <span>· необязательно</span></legend>
          <Field label="Продукт">{(control) => (
            <Textarea {...control} name="product" defaultValue={restored?.body.brand?.product_description ?? ""} rows={2} maxLength={4000} readOnly={busy || uncertain} />
          )}</Field>
          <Field label="Аудитория">{(control) => (
            <Textarea {...control} name="audience" defaultValue={restored?.body.brand?.audience ?? ""} rows={2} maxLength={4000} readOnly={busy || uncertain} />
          )}</Field>
          <Field label="Цель">{(control) => (
            <Input {...control} name="goal" defaultValue={restored?.body.brand?.goals?.[0] ?? ""} maxLength={300} readOnly={busy || uncertain} />
          )}</Field>
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <div className={cabinetStyles.actions}>
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>{uncertain ? "Повторить создание" : "Создать проект"}</Button>
          <Button disabled={busy} onClick={() => { if (uncertain) reloadProjects(); onClose(); }}>{uncertain ? "Проверить список" : "Отмена"}</Button>
          {uncertain && <Button disabled={busy} onClick={() => {
            storeProjectAttempt(userId, orgId, null);
            onClose();
          }}>Забыть попытку</Button>}
        </div>
      </form>
    </Card>
  );
}
