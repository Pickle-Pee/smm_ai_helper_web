"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { ArrowRight, Inbox } from "lucide-react";
import { ButtonLink } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Field, Select } from "@/components/ui/Form";
import { EmptyState, ErrorState } from "@/components/ui/States";
import type { Project } from "@/lib/api/v2/types";
import { useCabinetSession } from "@/features/account/CabinetSession";
import { useCabinetProjects, useCabinetResource } from "@/features/projects/cabinet";
import { ThreadKindIcon } from "@/features/workspace/components/ResultBadges";
import { formatRelative } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import styles from "./Dashboard.module.css";

export function CabinetRecentThreads() {
  const { organization, projects } = useCabinetProjects();
  if (!organization || projects.status !== "ready" || !projects.data.length) return null;

  return <ProjectThreads key={organization.organization.id} orgId={organization.organization.id} projects={projects.data} />;
}

function ProjectThreads({ orgId, projects }: { orgId: string; projects: Project[] }) {
  const { api } = useCabinetSession();
  const now = useNow();
  const [selectedId, select] = useState<string>();
  const project = projects.find(({ id }) => id === selectedId) ?? projects[0];
  const projectId = project.id;
  const canStart = project.status !== "archived" && project.permissions.can_submit;

  const load = useCallback(async (signal: AbortSignal) => {
    const { items } = await api.listThreads(projectId, { limit: 5 }, { signal });
    if (items.some((thread) => thread.project_id !== projectId || thread.org_id !== orgId)) {
      throw new Error("Thread scope mismatch");
    }
    return items;
  }, [api, orgId, projectId]);
  const { resource, reload } = useCabinetResource(load);

  return (
    <Card padded aria-labelledby="cabinet-recent-threads">
      <CardHeader plain id="cabinet-recent-threads" title="Недавние диалоги"
        action={canStart && <ButtonLink href={`/workspace?new=1&project=${encodeURIComponent(projectId)}`} variant="ghost" size="sm" iconRight={ArrowRight}>Новый диалог</ButtonLink>} />
      {projects.length > 1 && <Field label="Проект для истории диалогов">
        {(control) => <Select {...control} value={projectId} onChange={(event) => select(event.target.value)}>
          {projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </Select>}
      </Field>}
      {resource.status === "loading" && <p role="status">Загружаем диалоги…</p>}
      {resource.status === "error" && <ErrorState compact title="Не удалось загрузить диалоги" onRetry={reload} />}
      {resource.status === "ready" && (resource.data.length ? (
        <ul className={styles.resultList}>
          {resource.data.map((thread) => (
            <li key={thread.id} className={styles.resultRow}>
              <ThreadKindIcon />
              <div className={styles.resultText}>
                <Link href={`/workspace?thread=${encodeURIComponent(thread.id)}`} className={styles.resultTitle}>{thread.title}</Link>
                {now && <p className={styles.resultMeta}>{formatRelative(thread.updated_at, now)}</p>}
              </div>
            </li>
          ))}
        </ul>
      ) : <EmptyState compact icon={Inbox} title="В проекте пока нет диалогов" />)}
    </Card>
  );
}
