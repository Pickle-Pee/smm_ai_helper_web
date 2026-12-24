"use client";

import { useCallback } from "react";
import { Card, CardHeader } from "@/components/ui/Card";
import { ErrorState } from "@/components/ui/States";
import { useCabinetProjects, useCabinetResource } from "@/features/projects/cabinet";
import type { Schemas } from "@/lib/api/v2/types";
import { useCabinetSession } from "./CabinetSession";

const subscriptionStates = {
  active: "Бета-подписка активна",
  paused: "Бета-подписка приостановлена",
  ended: "Бета-подписка завершена",
};

const numbers = new Intl.NumberFormat("ru-RU");

function quantity(value: number | null) {
  return value === null ? "Нет данных" : numbers.format(value);
}

export function CabinetUsage() {
  const { me } = useCabinetSession();
  const { organization } = useCabinetProjects();
  if (!me.features.usage || organization?.role !== "owner") return null;
  const orgId = organization.organization.id;
  return <OrganizationUsage key={orgId} orgId={orgId} />;
}

function OrganizationUsage({ orgId }: { orgId: string }) {
  const { api } = useCabinetSession();
  const load = useCallback(async (signal: AbortSignal) => {
    const usage = await api.getUsage(orgId, { signal });
    if (usage.org_id !== orgId) throw new Error("Usage organization mismatch");
    return usage;
  }, [api, orgId]);
  const { resource, reload } = useCabinetResource(load);

  return (
    <Card padded aria-labelledby="usage-title">
      <CardHeader plain id="usage-title" title="Использование Workspace" description="Последние 24 часа" />
      {resource.status === "loading" && <p role="status">Загружаем данные…</p>}
      {resource.status === "error" && <ErrorState compact title="Не удалось загрузить использование" onRetry={reload} />}
      {resource.status === "ready" && <UsageDetails usage={resource.data} />}
    </Card>
  );
}

function UsageDetails({ usage }: { usage: Schemas["Usage"] }) {
  const { allowance, totals, models } = usage;
  return <>
    {allowance.subscription_state && <p>{subscriptionStates[allowance.subscription_state]}</p>}
    <p>{allowance.access_enabled ? "Доступ к Workspace открыт" : "Доступ к Workspace приостановлен"}</p>
    {totals.unresolved_calls > 0 && <p>В общее число вызовов входят операции с неопределённым исходом. Счётчик не подтверждает списание.</p>}
    <dl>
      <dt>Запросы организации</dt>
      <dd>{quantity(totals.requests)}{allowance.organization_request_limit !== null && ` из ${quantity(allowance.organization_request_limit)}`}</dd>
      <dt>Запросы изображений</dt>
      <dd>{quantity(totals.image_requests)}{allowance.organization_image_limit !== null && ` из ${quantity(allowance.organization_image_limit)}`}</dd>
      <dt>Лимит запросов на участника</dt><dd>{quantity(allowance.member_request_limit)}</dd>
      <dt>Записи о вызовах провайдера</dt><dd>{quantity(totals.calls)}</dd>
      <dt>С неопределённым исходом</dt><dd>{quantity(totals.unresolved_calls)}</dd>
      <dt>Изображения в ответах провайдера</dt><dd>{quantity(totals.image_outputs)}</dd>
      <dt>Созданные проекты</dt><dd>{quantity(totals.projects_created)}</dd>
      <dt>Созданные документы</dt><dd>{quantity(totals.documents_created)}</dd>
      <dt>Сохранённые ответы</dt><dd>{quantity(totals.responses_saved)}</dd>
      <dt>Входные токены</dt><dd>{quantity(totals.input_tokens)}</dd>
      <dt>Кэшированные входные токены</dt><dd>{quantity(totals.cached_input_tokens)}</dd>
      <dt>Выходные токены</dt><dd>{quantity(totals.output_tokens)}</dd>
    </dl>
    {models.length > 0 && <ul aria-label="Использование по моделям">
      {models.map(({ model, calls }) => <li key={model ?? "_unknown"}>
        {model ?? "Провайдер не указал модель"} — {quantity(calls)}
      </li>)}
    </ul>}
  </>;
}
