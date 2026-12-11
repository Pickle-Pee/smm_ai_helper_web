"use client";

import { useCallback, useRef, useState } from "react";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Select } from "@/components/ui/Form";
import { listCabinetProjects, useCabinetProjects, useCabinetResource } from "@/features/projects/cabinet";
import type { CabinetApi } from "@/lib/api/v2/cabinet";
import { isWebApiError } from "@/lib/api/v2/errors";
import type { Project } from "@/lib/api/v2/types";
import { useCabinetSession } from "./CabinetSession";
import styles from "./TelegramArchiveView.module.css";

export function TelegramOriginAttach({ sourceId, title }: { sourceId: string; title: string }) {
  const { api, me } = useCabinetSession();
  const { chooseOrganization } = useCabinetProjects();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const personal = me.memberships.find(({ organization, role }) => organization.kind === "personal" && role === "owner");
  if (!personal) return null;
  const orgId = personal.organization.id;

  return <>
    <Button size="sm" onClick={() => setOpen(true)} disabled={busy}>Продолжить в AI Workspace…</Button>
    <Dialog open={open} onClose={() => setOpen(false)} title="Продолжение диалога в AI Workspace"
      description={"Исходный диалог останется в Telegram. Выберите проект Brenvio для диалога «" + title + "»."}
      footer={<Button onClick={() => setOpen(false)}>Закрыть</Button>}>
      <OriginProjects api={api} orgId={orgId} sourceId={sourceId} busy={busy} onBusyChange={setBusy}
        onOpenThread={() => chooseOrganization(orgId)} />
    </Dialog>
  </>;
}

function OriginProjects({ api, orgId, sourceId, busy, onBusyChange, onOpenThread }: {
  api: CabinetApi; orgId: string; sourceId: string; busy: boolean;
  onBusyChange: (busy: boolean) => void; onOpenThread: () => void;
}) {
  const load = useCallback((signal: AbortSignal) => listCabinetProjects(api, orgId, signal), [api, orgId]);
  const { resource, reload } = useCabinetResource(load);
  const [selectedId, setSelectedId] = useState("");

  if (resource.status === "loading") return <p role="status">Загружаем проекты…</p>;
  if (resource.status === "error") return <div className={styles.originOptions}>
    <p role="alert">Не удалось загрузить доступные проекты.</p>
    <Button size="sm" onClick={reload}>Повторить</Button>
  </div>;
  const projects = resource.data.filter(({ role, status }) => role === "owner" && status === "active");
  if (!projects.length) return <p>Для продолжения нужен активный проект в личной организации.</p>;
  const selected = projects.find(({ id }) => id === selectedId);
  return <div className={styles.originOptions}>
    <Field label="Проект для диалога">
      {(control) => <Select {...control} value={selectedId} disabled={busy} onChange={(event) => setSelectedId(event.target.value)}>
        <option value="">Выберите проект</option>
        {projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </Select>}
    </Field>
    {selected && <OriginConsent key={selected.id} api={api} sourceId={sourceId} project={selected}
      onBusyChange={onBusyChange} onOpenThread={onOpenThread} />}
  </div>;
}

function eligibilityError(failure: unknown) {
  if (isWebApiError(failure)) {
    if (failure.code === "stale_project") return "Добавьте описание продукта в бренд выбранного проекта.";
    if (failure.code === "telegram_identity_required") return "Подключите Telegram в настройках аккаунта.";
    if (failure.code === "not_found") return "Этот диалог нельзя подключить к выбранному проекту.";
    if (failure.code === "forbidden" || failure.code === "feature_disabled") return "Продолжение диалога сейчас недоступно.";
  }
  return "Не удалось проверить возможность подключения.";
}

function OriginConsent({ api, sourceId, project, onBusyChange, onOpenThread }: {
  api: CabinetApi; sourceId: string; project: Project; onBusyChange: (busy: boolean) => void; onOpenThread: () => void;
}) {
  const load = useCallback((signal: AbortSignal) => api.getTelegramOriginEligibility(project.id, sourceId, { signal }), [api, project.id, sourceId]);
  const { resource, reload } = useCabinetResource(load);
  const [attachedId, setAttachedId] = useState<string>();
  const [writeError, setWriteError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  const eligible = resource.status === "ready" && resource.data.eligible === true;
  const threadId = attachedId ?? (eligible ? resource.data.thread_id : undefined);

  async function attach() {
    if (pending.current || !eligible || threadId || writeError) return;
    pending.current = true;
    setBusy(true);
    onBusyChange(true);
    try {
      const current = await api.attachTelegramOrigin(project.id, { source_public_id: sourceId, confirm: true });
      if (current.origin_channel !== "telegram" || !current.id) throw new Error("Unconfirmed thread attachment");
      setAttachedId(current.id);
    } catch (failure) {
      setWriteError(isWebApiError(failure) && failure.status && failure.status < 500 && !failure.outcomeUnknown
        ? eligibilityError(failure) : "Не удалось подтвердить подключение. Проверьте текущее состояние.");
    } finally {
      pending.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  if (threadId) return <ButtonLink size="sm" href={"/workspace?thread=" + encodeURIComponent(threadId)}
    onClick={onOpenThread}>Открыть диалог в AI Workspace</ButtonLink>;
  if (resource.status === "loading") return <p role="status">Проверяем доступ к диалогу…</p>;
  if (resource.status === "error" || writeError || !eligible) {
    const failure = resource.status === "error" ? resource.error : undefined;
    const projectNeedsBrand = isWebApiError(failure) && failure.code === "stale_project";
    const needsLink = isWebApiError(failure) && failure.code === "telegram_identity_required";
    return <div className={styles.originOptions}>
      <p role="alert">{writeError || eligibilityError(failure)}</p>
      {projectNeedsBrand && <ButtonLink size="sm" href={"/projects/" + encodeURIComponent(project.id)}>Открыть проект</ButtonLink>}
      {needsLink && <ButtonLink size="sm" href="/settings">Перейти в настройки</ButtonLink>}
      <Button size="sm" onClick={() => { setWriteError(""); reload(); }}>Проверить подключение</Button>
    </div>;
  }
  return <div className={styles.originOptions}>
    <p>Подтверждение создаст диалог в выбранном проекте и разрешит связанному аккаунту читать и продолжать его из Telegram.</p>
    <Button size="sm" variant="primary" disabled={busy} onClick={() => void attach()}>
      {busy ? "Подключаем…" : "Подключить и разрешить продолжение"}
    </Button>
  </div>;
}
