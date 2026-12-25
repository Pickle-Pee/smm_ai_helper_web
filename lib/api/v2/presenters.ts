/**
 * Mappers between Web API v2 DTOs and the frontend's UI models (`lib/types.ts`) / view models below.
 * This is the ONLY place where wire types meet UI types: components receive these view models, never DTOs.
 *
 * Rules (README §10–§11):
 * - user-visible result content comes from `presentation.payload` only;
 * - immutable `stored` / `provenance` metadata is carried separately and never merged into the content;
 * - the per-viewer `author` projection (`is_self`) is carried separately as well;
 * - execution state and next action are taken from the server verbatim, never re-derived (no `ambiguous` by time).
 */
import type { BrandColor, MaterialBlock, Project as UiProject, ResultBlock, ScenarioId, Thread as UiThread } from "@/lib/types";
import type { WebApiError } from "./errors";
import type {
  AssistantMessage,
  ErrorCode,
  ExecutionState,
  MessageResult,
  NextAction,
  Project,
  ProjectBrand,
  ResultKind,
  ResultSnapshot,
  Schemas,
  Thread,
} from "./types";

/* ---------------- projects & threads ---------------- */

const UI_COLORS: BrandColor[] = ["teal", "violet", "coral", "amber", "blue", "green"];

export function toUiProject(dto: Project): UiProject {
  const brand = dto.brand;
  const extra = brand.extra ?? {};
  return {
    id: dto.id,
    name: dto.name,
    industry: extra.industry ?? "",
    status: dto.status,
    color: dto.color && UI_COLORS.includes(dto.color) ? dto.color : "teal",
    description: brand.product_description ?? "",
    audience: brand.audience ?? "",
    usp: extra.usp ?? "",
    toneOfVoice: brand.tone ?? "",
    goals: brand.goals.join("; "),
    competitors: extra.competitors ?? [],
    channels: [...brand.channels],
    createdAt: dto.created_at,
    updatedAt: dto.updated_at,
  };
}

/** Thread metadata only; messages are loaded per thread (`listThreadMessages`) in F2. */
export function toUiThread(dto: Thread): UiThread {
  return {
    id: dto.id,
    title: dto.title,
    projectId: dto.project_id,
    scenarioId: null,
    createdAt: dto.created_at,
    updatedAt: dto.updated_at,
    messages: [],
  };
}

/** Project as the AI Workspace needs it: UI model plus server-computed permissions. */
export interface WorkspaceProjectView {
  project: UiProject;
  draftVersion?: string;
  /** From `Project.permissions.can_submit` (server-computed for the caller; a viewer cannot submit). */
  canSubmit: boolean;
  /** From `Project.permissions.can_edit`. Informational only: project/brand writes are not in `WebApiV2` yet. */
  canEdit: boolean;
  role: Project["role"];
}

export function presentWorkspaceProject(dto: Project): WorkspaceProjectView {
  return { project: toUiProject(dto), draftVersion: dto.version + ":" + dto.brand.version,
    canSubmit: dto.permissions.can_submit, canEdit: dto.permissions.can_edit, role: dto.role };
}

/** Readable role of the caller in a project (server-computed `Project.role`). */
export const PROJECT_ROLE_LABEL: Record<Project["role"], string> = {
  owner: "Владелец",
  editor: "Редактор",
  viewer: "Наблюдатель",
};

/**
 * Brand context of one project (`getProjectBrand`), read-only. Content fields only plus readable provenance
 * (who/when updated, whether it was copied from the Telegram bot). `version` is the optimistic-concurrency token
 * and is kept for diagnostics, never edited here: brand writes are not part of `WebApiV2` yet.
 */
export interface BrandContextView {
  projectId: string;
  version: number;
  brandName: string | null;
  description: string;
  audience: string;
  tone: string;
  goals: string[];
  channels: string[];
  industry: string;
  usp: string;
  competitors: string[];
  geography: string;
  importedFrom: { label: string; at: string; by: string | null } | null;
  updatedAt: string;
  updatedBy: string | null;
}

const IMPORT_SOURCE_LABEL: Record<string, string> = { telegram_brand_profile: "профиль бренда в Telegram-боте" };

export function presentProjectBrand(dto: ProjectBrand): BrandContextView {
  const extra = dto.extra ?? {};
  const who = (u: { display_name?: string | null; is_self: boolean } | null | undefined) => (u ? (u.is_self ? "Вы" : (u.display_name ?? "Участник")) : null);
  return {
    projectId: dto.project_id,
    version: dto.version,
    brandName: dto.brand_name,
    description: dto.product_description ?? "",
    audience: dto.audience ?? "",
    tone: dto.tone ?? "",
    goals: [...dto.goals],
    channels: [...dto.channels],
    industry: extra.industry ?? "",
    usp: extra.usp ?? "",
    competitors: [...(extra.competitors ?? [])],
    geography: extra.geography ?? "",
    importedFrom: dto.imported_from
      ? { label: IMPORT_SOURCE_LABEL[dto.imported_from.source] ?? dto.imported_from.source, at: dto.imported_from.imported_at, by: who(dto.imported_from.imported_by) }
      : null,
    updatedAt: dto.updated_at,
    updatedBy: who(dto.updated_by),
  };
}

/** Thread summary for the history list (no messages: history is loaded per thread when it is opened). */
export interface ThreadSummaryView {
  id: string;
  createdBySelf: boolean;
  title: string;
  projectId: string;
  originChannel: "web" | "telegram";
  /** Only `copilot` threads are usable in F2; web chat is a future stage. */
  kind: Thread["kind"];
  createdAt: string;
  updatedAt: string;
  canSubmit: boolean;
  inFlight: { state: "pending" | "queued" | "running"; messageId: string } | null;
  canRename: boolean;
  canRemove: boolean;
}

export function presentThreadSummary(dto: Thread): ThreadSummaryView {
  return {
    id: dto.id,
    createdBySelf: dto.created_by.is_self,
    title: dto.title,
    projectId: dto.project_id,
    originChannel: dto.origin_channel ?? "web",
    kind: dto.kind,
    createdAt: dto.created_at,
    updatedAt: dto.updated_at,
    canSubmit: dto.permissions.can_submit,
    inFlight: dto.in_flight ? { state: dto.in_flight.state, messageId: dto.in_flight.message_id } : null,
    canRename: dto.permissions.can_rename === true,
    canRemove: dto.permissions.can_remove,
  };
}

/** One history item. Content only; request keys are kept for diagnostics and never shown as content. */
export type ThreadMessageView =
  | {
      role: "user";
      id: string;
      seq: number;
      createdAt: string;
      sourceChannel: "web" | "telegram";
      text: string;
      revision: number;
      isLatestRevision: boolean;
      requestKey: string;
      state: ExecutionStatus;
      stateLabel: string;
      author: { displayName: string | null; isSelf: boolean };
      /** Business context added with this revision (clarification answers), as readable label/value pairs. */
      context: { label: string; value: string }[];
      confirmedStatements: number;
    }
  | {
      role: "assistant";
      id: string;
      seq: number;
      createdAt: string;
      sourceChannel: "web" | "telegram";
      replyTo: string;
      revision: number;
      result: ResultView;
    };

export function presentThreadMessage(message: Schemas["ThreadMessage"]): ThreadMessageView {
  if (message.role === "assistant") {
    return {
      role: "assistant",
      id: message.id,
      seq: message.seq,
      createdAt: message.created_at,
      sourceChannel: message.source_channel ?? "web",
      replyTo: message.reply_to,
      revision: message.revision,
      result: presentAssistantMessage(message),
    };
  }
  const context = Object.entries(message.input?.context ?? {})
    .filter(([, v]) => typeof v === "string" && v.trim())
    .map(([k, v]) => ({ label: inputLabel(k), value: v as string }));
  return {
    role: "user",
    id: message.id,
    seq: message.seq,
    createdAt: message.created_at,
    sourceChannel: message.source_channel ?? "web",
    text: message.text,
    revision: message.revision,
    isLatestRevision: message.is_latest_revision,
    requestKey: message.request_key,
    state: message.state,
    stateLabel: STATE_TEXT[message.state].label,
    author: { displayName: message.author.display_name ?? null, isSelf: message.author.is_self },
    context,
    confirmedStatements: message.input?.confirmation?.statement_ids.length ?? 0,
  };
}

/* ---------------- results ---------------- */

export interface ResultMeta {
  /** Immutable stored record metadata (INSERT-only row). */
  stored: { schemaVersion: string; payloadSha256: string; writerVersion: string };
  /** Immutable provenance. `authorUserId` is the stable id; no viewer-relative data here. */
  provenance: {
    sourceKind: Schemas["SnapshotProvenance"]["source_kind"];
    runId: string | null;
    requestKey: string;
    revision: number;
    authorUserId: number;
    sourceCompletedAt: string | null;
    materializedAt: string;
  };
  /** Computed presentation version (frozen decoder + upcasters). */
  presentation: { schemaVersion: string; decoder: string; upcasters: string[] };
  /** Per-viewer projection, computed for the current caller. */
  author: { displayName: string | null; isSelf: boolean };
}

export interface ClarificationView {
  code: string;
  requiresRephrase?: boolean;
  /** Groups of missing inputs (readable labels); satisfying any one group is enough. */
  alternatives: string[][];
  /** The same groups as `BusinessContext` field names (for the answer form). */
  alternativeKeys: string[][];
  /** Owned-site statements the author may confirm. */
  candidates: { statementId: string; statement: string; sourceUrl: string }[];
  snapshotId: string | null;
}

export type ResultView =
  | {
      status: "available";
      kind: ResultKind;
      scenarioId: ScenarioId | null;
      title: string;
      summary: string;
      blocks: ResultBlock[];
      clarification: ClarificationView | null;
      mentorAvailable?: boolean;
      failedRun?: boolean;
      meta: ResultMeta;
    }
  | {
      /** Intact data, no decoder for its stored schema version: a compatibility gap, NOT damage. */
      status: "format_unsupported";
      title: string;
      description: string;
    }
  | {
      /** Integrity check of the stored payload failed: real damage, never regenerated silently. */
      status: "corrupted";
      title: string;
      description: string;
    }
  | {
      /** Intact data, server decoder defect. */
      status: "unreadable";
      title: string;
      description: string;
    }
  | {
      /** `409 result_not_ready`: the request has not produced a snapshot yet. Read again later. */
      status: "not_ready";
      title: string;
      description: string;
    }
  | {
      /** `410 result_gone`: the result was removed (e.g. the thread was deleted). Nothing is regenerated. */
      status: "gone";
      title: string;
      description: string;
    }
  | {
      /** A result kind this UI version does not present (e.g. FUTURE web chat replies). */
      status: "not_presentable";
      title: string;
      description: string;
    };

const UNAVAILABLE_TEXT = {
  format_unsupported: {
    title: "Формат результата не поддерживается",
    description:
      "Результат сохранён и не повреждён, но записан в версии формата, которую эта версия сервиса пока не умеет показывать. Данные не изменялись.",
  },
  corrupted: {
    title: "Результат повреждён",
    description:
      "Проверка целостности сохранённого результата не прошла. Он не будет показан и не будет сгенерирован заново автоматически. Сообщите в поддержку.",
  },
  unreadable: {
    title: "Не удалось прочитать результат",
    description: "Сохранённые данные целы, но сервис не смог их показать. Попробуйте открыть позже — повторной генерации не будет.",
  },
  not_ready: {
    title: "Результат ещё не готов",
    description: "Запрос ещё выполняется или ждёт уточнения. Откройте результат после завершения.",
  },
  gone: {
    title: "Результат больше недоступен",
    description: "Сохранённый результат удалён. Новая генерация не запускается автоматически.",
  },
} as const;

export function presentAssistantMessage(message: AssistantMessage): ResultView {
  if (message.result_status !== "available" || !message.result) {
    const status = message.result_status === "available" ? "unreadable" : message.result_status;
    return { status, ...UNAVAILABLE_TEXT[status] };
  }
  return presentSnapshot(message.result);
}

/** Maps a `getMessageResult` failure to a result state. Returns `null` for errors that are not about the snapshot. */
export function presentResultError(error: WebApiError): ResultView | null {
  switch (error.code) {
    case "result_format_unsupported":
      return { status: "format_unsupported", ...UNAVAILABLE_TEXT.format_unsupported };
    case "result_corrupted":
      return { status: "corrupted", ...UNAVAILABLE_TEXT.corrupted };
    case "result_unreadable":
      return { status: "unreadable", ...UNAVAILABLE_TEXT.unreadable };
    case "result_not_ready":
      return { status: "not_ready", ...UNAVAILABLE_TEXT.not_ready };
    case "result_gone":
      return { status: "gone", ...UNAVAILABLE_TEXT.gone };
    default:
      return null;
  }
}

function metaOf(snapshot: ResultSnapshot): ResultMeta {
  return {
    stored: {
      schemaVersion: snapshot.stored.schema_version,
      payloadSha256: snapshot.stored.payload_sha256,
      writerVersion: snapshot.stored.writer_version,
    },
    provenance: {
      sourceKind: snapshot.provenance.source_kind,
      runId: snapshot.provenance.run_id ?? null,
      requestKey: snapshot.provenance.request_key,
      revision: snapshot.provenance.revision,
      authorUserId: snapshot.provenance.author_user_id,
      sourceCompletedAt: snapshot.provenance.source_completed_at ?? null,
      materializedAt: snapshot.provenance.materialized_at,
    },
    presentation: {
      schemaVersion: snapshot.presentation.schema_version,
      decoder: snapshot.presentation.decoder,
      upcasters: [...snapshot.presentation.upcasters],
    },
    author: { displayName: snapshot.author.display_name ?? null, isSelf: snapshot.author.is_self },
  };
}

export function presentSnapshot(snapshot: ResultSnapshot): ResultView {
  const meta = metaOf(snapshot);
  const base = { status: "available" as const, kind: snapshot.result_kind, meta, clarification: null };
  switch (snapshot.result_kind) {
    case "DIRECT_RESULT": {
      const content = presentCalculation(snapshot.presentation.payload.calculation);
      return content ? { ...base, ...content } : { status: "unreadable", ...UNAVAILABLE_TEXT.unreadable };
    }
    case "MODULE_RESULT":
      return { ...base, ...presentModule(snapshot.presentation.payload.result) };
    case "NEEDS_INPUT": {
      const payload = snapshot.presentation.payload;
      // Planning uses an internal alias for the public BusinessContext.target field.
      const keys = payload.alternatives.map(group => group.map(key =>
        key === "target_or_target_hypothesis" ? "target" : key));
      const showGuidance = payload.code === "strategy_resources_unclear" || payload.code === "output_shape_unclear";
      const requiresRephrase = showGuidance ||
        keys.some(group => group.some(key => !Object.hasOwn(CONTEXT_LABELS, key)));
      const clarification: ClarificationView = {
        code: payload.code,
        requiresRephrase,
        alternatives: keys.map(group => group.map(key =>
          Object.hasOwn(INPUT_LABELS, key) ? INPUT_LABELS[key] : "Уточните исходные данные в тексте запроса.")),
        alternativeKeys: keys,
        candidates: (payload.owned_site?.candidates ?? []).map((c) => ({ statementId: c.statement_id, statement: c.statement, sourceUrl: c.source_url })),
        snapshotId: payload.owned_site?.snapshot_id ?? null,
      };
      const blocks: ResultBlock[] = showGuidance && payload.actions?.length
        ? [{ type: "list", items: payload.actions ?? [] }]
        : clarification.alternatives.flatMap((group, i): ResultBlock[] =>
        clarification.alternatives.length > 1
          ? [{ type: "heading", text: `Вариант ${i + 1}` }, { type: "list", items: group }]
          : [{ type: "list", items: group }],
      );
      return {
        ...base,
        scenarioId: null,
        title: "Нужно уточнение",
        summary:
          payload.code === "quality_rejected" || payload.code === "quality_contract_rejected"
            ? "Результат не прошёл проверку. Уточните исходные данные перед новой отправкой."
          : requiresRephrase ? "Уточните данные и отправьте полный исправленный запрос."
          : clarification.alternatives.length > 1
            ? "Чтобы продолжить, заполните любую из групп данных ниже."
            : "Чтобы продолжить, добавьте данные ниже.",
        blocks: [
          ...blocks,
          ...(clarification.candidates.length
            ? [{ type: "list" as const, items: clarification.candidates.map((c) => `С сайта: ${c.statement}`) }]
            : []),
        ],
        clarification,
      };
    }
    case "RUN":
      return {
        ...base,
        ...presentRun(snapshot.presentation.payload),
        failedRun: snapshot.presentation.payload.status === "FAILED",
        mentorAvailable: snapshot.author.is_self && !!snapshot.presentation.payload.strategy &&
          ["COMPLETED", "COMPLETED_WITH_LIMITATIONS"].includes(snapshot.presentation.payload.status),
      };
    case "IMAGE":
      return {
        ...base,
        scenarioId: null,
        title: "Изображения",
        summary: "",
        blocks: [{ type: "image_artifacts", messageId: snapshot.message_id, artifactIds: snapshot.presentation.payload.artifact_ids }],
      };
    case "CHAT_REPLY": {
      const { reply, follow_up_question: followUp } = snapshot.presentation.payload;
      return {
        ...base,
        scenarioId: null,
        title: "Ответ чата",
        summary: "",
        blocks: [{ type: "markdown", text: reply }, ...(followUp ? [{ type: "paragraph" as const, text: followUp }] : [])],
      };
    }
    case "UNSUPPORTED":
      return {
        ...base,
        scenarioId: null,
        title: "Свободный диалог пока недоступен",
        summary: "Для этого запроса разговорный режим был недоступен.",
        blocks: [{ type: "callout", tone: "info", text: "Попробуйте сценарии: стратегия, анализ конкурентов, позиционирование или расчёт." }],
      };
    default:
      return {
        status: "not_presentable",
        title: "Этот тип результата пока не отображается",
        description: "Результат сохранён, но для его формата нет поддерживаемого представления.",
      };
  }
}

type Content = { scenarioId: ScenarioId | null; title: string; summary: string; blocks: ResultBlock[] };

const CALC_INPUT_LABELS: Record<string, string> = {
  budget: "Бюджет",
  cpc: "Цена клика (CPC)",
  cpl: "Цена лида (CPL)",
  traffic: "Трафик",
  conversion_rate_percent: "Конверсия, %",
  required_leads: "Нужно лидов",
};
const CALC_OUTPUT_LABELS: Record<string, string> = {
  clicks: "Клики",
  leads: "Лиды",
  required_traffic: "Нужный трафик",
  required_budget: "Нужный бюджет",
};

// Match the bot's bounded decimal display without passing the mantissa through Number.
function funnelValue(value: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?E([+-]\d{1,2})$/.exec(value);
  if (!match) return value;
  const [, sign, whole, fraction = "", exponent] = match;
  const digits = whole + fraction;
  const point = whole.length + Number(exponent);
  if (point <= 0) return sign + "0." + "0".repeat(-point) + digits;
  if (point >= digits.length) return sign + digits.padEnd(point, "0");
  return sign + digits.slice(0, point) + "." + digits.slice(point);
}

const formulas = new Map([
  ["budget/cpl", "бюджет / цена лида"],
  ["budget/cpc*rate", "бюджет / цена клика × (конверсия в процентах / 100)"],
  ["traffic*rate", "трафик × (конверсия в процентах / 100)"],
  ["required_leads/rate", "нужное число лидов / (конверсия в процентах / 100)"],
  ["required_leads*cpl", "нужное число лидов × цена лида"],
]);

function presentCalculation(calc: Schemas["DirectResponse"]["calculation"]): Content | null {
  const observed = calc.calculation_type === "observed_metrics";
  const formula = formulas.get(calc.formula) ?? (observed ? calc.formula : null);
  if (!formula) return null;
  if (observed) {
    const order = calc.row_order;
    if (!calc.outputs || typeof calc.outputs !== "object" || Array.isArray(calc.outputs) ||
      !Array.isArray(order) || !order.length || new Set(order).size !== order.length ||
      order.length !== Object.keys(calc.outputs).length ||
      order.some((key) => !Object.hasOwn(calc.outputs, key) || typeof calc.outputs[key] !== "string")) return null;
  }
  const outputs = observed
    ? calc.row_order.map((label) => ({ label, value: calc.outputs[label] }))
    : Object.entries(calc.outputs)
      .filter(([, v]) => v !== null && v !== undefined)
      .map(([k, v]) => ({ label: CALC_OUTPUT_LABELS[k] ?? k, value: funnelValue(String(v)) }));
  const inputs = Object.entries(calc.inputs)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `${CALC_INPUT_LABELS[k] ?? k}: ${funnelValue(String(v))}`);
  const blocks: ResultBlock[] = observed && calc.table
    ? [{ type: "table", caption: "Показатели", columns: ["Метрика", "Расчёт"], rows: outputs.map(({ label, value }) => [label, value]) }]
    : [{ type: "metrics", items: outputs }];
  if (inputs.length) blocks.push({ type: "heading", text: "Исходные данные" }, { type: "list", items: inputs });
  blocks.push({ type: "paragraph", text: `Формула: ${formula}` });
  if (calc.assumptions.length) blocks.push({ type: "callout", tone: "info", text: `Допущения: ${calc.assumptions.map(presentServiceNote).join(" ")}` });
  return { scenarioId: null, title: "Расчёт", summary: outputs.map((o) => `${o.label}: ${o.value}`).join(", "), blocks };
}

const FINDINGS_META: Record<Schemas["Findings"]["kind"], { title: string; scenarioId: ScenarioId | null }> = {
  competitor_analysis: { title: "Анализ конкурентов", scenarioId: "competitors" },
  market_analysis: { title: "Анализ рынка", scenarioId: null },
  positioning: { title: "Позиционирование", scenarioId: "positioning" },
};
const FINDING_KIND: Record<Schemas["Finding"]["kind"], string> = {
  OBSERVATION: "Наблюдение",
  INFERENCE: "Вывод",
  HYPOTHESIS: "Гипотеза",
  RECOMMENDATION: "Рекомендация",
};
const CONFIDENCE: Record<Schemas["Finding"]["confidence"], string> = {
  UNKNOWN: "не определена",
  LOW: "низкая",
  MEDIUM: "средняя",
  HIGH: "высокая",
};

// Match complete service messages only. Free-form model and customer text stays verbatim.
const serviceNotes = new Map([
  ["All monetary inputs use the same caller-selected currency; no currency conversion or fees.",
    "Все суммы указаны в одной валюте. Пересчёт валют и комиссии не учитываются."],
  ["Constant supplied unit costs and conversion rate; 34 significant decimal digits, fractional expected counts, no rounding to people.",
    "Удельные затраты и конверсия постоянны. Точность расчёта — 34 значащие цифры. Ожидаемое число людей не округляется."],
  ["Economics are unavailable; profitability and affordability remain unknown.",
    "Нет финансовых данных. Пока нельзя оценить рентабельность и достаточность бюджета."],
  ["Economics absent: profitability, budget affordability and unit economics are unknown; resource priorities are qualitative.",
    "Нет данных о рентабельности, достаточности бюджета и экономике одной продажи. Приоритеты распределения ресурсов основаны на качественной оценке."],
  ["Only one competitor was analyzed.", "Удалось изучить только одного конкурента."],
  ["The requested qualified lead definition is missing.", "Не указаны критерии квалификации заявки."],
  ["One or more roadmap weeks are missing the requested measurable checkpoint.",
    "В плане есть недели без измеримого контрольного показателя."],
  ["One competitor analysis is unavailable.", "Анализ одного из конкурентов недоступен."],
  ["Market research is unavailable.", "Исследование рынка недоступно."],
  ["Experiments are unavailable.", "План экспериментов недоступен."],
  ["An optional result is unavailable.", "Один из дополнительных результатов недоступен."],
  ["Evidence coverage is limited.", "Объём подтверждающих данных ограничен."],
  ["Business goal was not supplied; no business objective is inferred.", "Цель бизнеса не указана и не определялась по косвенным данным."],
  ["One public page only; no market-wide coverage, independent proof of commercial success or customer research.",
    "Изучена одна открытая страница. Обзора всего рынка, независимого подтверждения коммерческого успеха и исследования клиентов нет."],
  ["Source-backed analysis only; no autonomous search or market census. Unsupported market size, growth, share and behavior remain unknown.",
    "Анализ ограничен предоставленными источниками. Без дополнительных данных нельзя оценить размер, рост и долю рынка или поведение покупателей."],
  ["Experiment designs are hypotheses, not forecasts; missing baseline, population, economics and resource inputs prevent formal sizing or causal conclusions.",
    "Планы экспериментов основаны на гипотезах. Для расчёта выборки и проверки причинных связей нужны исходные показатели, данные об аудитории, экономике и ресурсах."],
  ["Market research was not supplied.", "Исследование рынка не предоставлено."],
  ["Competitor research was not supplied.", "Исследование конкурентов не предоставлено."],
  ["Experiments are temporarily disabled.", "План экспериментов временно недоступен."],
  ["customer_job_or_need was not supplied; customer job and demand context are hypotheses requiring validation.",
    "Задача клиента не указана. Предположения о потребности и условиях спроса требуют проверки."],
  ["relevant_alternative was not supplied; category, frame of reference and points of parity are hypotheses requiring validation.",
    "Альтернатива не указана. Категорию, основу сравнения и общие свойства предложений нужно проверить."],
  ["Positioning uses supplied product truth and optional predecessor claims; uniqueness and customer response require validation.",
    "Позиционирование основано на описании продукта и доступных выводах предыдущих этапов. Уникальность и реакцию клиентов нужно проверить."],
  ["Strategic synthesis of supplied context only; missing market or economics evidence cannot support factual market, profitability or affordability claims.",
    "Стратегия основана на предоставленных сведениях. Без данных о рынке и экономике нельзя подтвердить выводы о рынке, рентабельности и достаточности бюджета."],
  ["Text post and creative hypotheses only; no image/video generation, platform-current compliance or performance validation.",
    "Подготовлены только текст и идеи для оформления. Изображения и видео не создавались. Соответствие актуальным требованиям площадки и эффективность не проверялись."],
  ["Public page; published assertions are not independently verified",
    "Открытая страница. Опубликованные сведения не проверялись независимо."],
  ["Caller-supplied source excerpt; not independently verified",
    "Предоставленный отрывок из источника. Независимой проверки не было."],
  ["Источник: Caller-supplied source excerpt; not independently verified",
    "Источник — предоставленный отрывок. Независимой проверки не было."],
  ["Источник: Supplied business context; not independently verified",
    "Источник — сведения о бизнесе от пользователя. Независимой проверки не было."],
  ["Supplied business context; not independently verified",
    "Сведения о бизнесе от пользователя. Независимой проверки не было."],
]);

export function presentServiceNote(text: string): string {
  return serviceNotes.get(text) ?? text;
}

const mentorConfidence = /^(Сохранённое основание \()?((?:Утверждение источника|Наблюдение|Вывод|Гипотеза|Допущение|Прогноз|Рекомендация)); (уверенность )?(LOW|MEDIUM|HIGH|UNKNOWN)(\))?: /u;

export function presentMentorParagraph(section: string, text: string): string {
  if (section === "inputs") {
    const source = /^Источник: Public page; published assertions are not independently verified — (https?:\/\/\S+)$/u.exec(text);
    if (source) return "Источник — открытая страница. Сведения не проверялись независимо. " + source[1];
    return text.startsWith("Источник: ") ? presentServiceNote(text) : text;
  }
  if (section === "limitations") return presentServiceNote(text);
  if (section !== "rationale") return text;
  // Only the two generated prefixes contain a confidence enum. Keep the claim verbatim.
  return text.replace(mentorConfidence, (prefix, opening, kind, label, code: keyof typeof CONFIDENCE, closing) =>
    (!!opening === !!closing && !!opening !== !!label) ? prefix.replace(code, CONFIDENCE[code]) : prefix);
}

function limitationsBlock(limitations: string[] | undefined): ResultBlock[] {
  return limitations?.length ? [{ type: "callout", tone: "warning", text: `Ограничения: ${limitations.map(presentServiceNote).join(" ")}` }] : [];
}

const findingTopics = new Map([
  ["market_definition", "Границы рынка"],
  ["category_structure", "Структура категории"],
  ["market_size_if_supported", "Оценка размера рынка"],
  ["demand_drivers", "Факторы спроса"],
  ["demand_barriers", "Барьеры спроса"],
  ["segments", "Сегменты"],
  ["segment_attractiveness", "Привлекательность сегментов"],
  ["JTBD", "Задачи клиентов"],
  ["CEP", "Ситуации выбора"],
  ["alternatives", "Альтернативы"],
  ["audience_findings", "Выводы об аудитории"],
  ["market_opportunities", "Рыночные возможности"],
  ["white_spaces", "Свободные ниши"],
  ["research_gaps", "Пробелы в исследовании"],
  ["competitor_set", "Группа конкурентов"],
  ["direct_competitors", "Прямые конкуренты"],
  ["indirect_competitors", "Косвенные конкуренты"],
  ["substitutes", "Заменители"],
  ["observed_offer", "Предложение конкурента"],
  ["positioning_gap", "Пробел в позиционировании"],
  ["differentiation_hypothesis", "Гипотеза об отличии"],
  ["reason_to_believe", "Основание доверять"],
  ["observable_positioning", "Наблюдаемое позиционирование"],
  ["offers", "Предложения"],
  ["proof", "Подтверждения"],
  ["strengths", "Сильные стороны"],
  ["weaknesses", "Слабые стороны"],
  ["patterns", "Закономерности"],
  ["contradictions", "Противоречия"],
  ["market_gaps", "Пробелы на рынке"],
  ["differentiation_hypotheses", "Гипотезы об отличиях"],
  ["category", "Категория"],
  ["frame_of_reference", "Основа сравнения"],
  ["target", "Целевая аудитория"],
  ["demand_context", "Условия спроса"],
  ["JTBD_frame", "Задача клиента"],
  ["value_proposition", "Ценность предложения"],
  ["differentiation", "Отличия"],
  ["points_of_parity", "Общие черты"],
  ["points_of_difference", "Отличительные черты"],
  ["RTB", "Основания доверять"],
  ["positioning_statement", "Формулировка позиционирования"],
  ["USP_directions", "Варианты УТП"],
  ["offer", "Предложение"],
  ["message_hierarchy", "Приоритеты сообщений"],
  ["claim_risks", "Риски утверждений"],
  ["validation_plan", "План проверки"],
]);

function positioningVariants(finding: Schemas["Finding"]): MaterialBlock[] | undefined {
  if (finding.kind !== "HYPOTHESIS" || finding.topic !== "USP_directions") return;
  const variants = finding.text.split("\n\n");
  if (variants.length > 3) return;
  const blocks: MaterialBlock[] = [];
  for (const [index, variant] of variants.entries()) {
    const fields = /^Позиционирование: (.+)\nУТП: (.+)\nСегмент: (.+)\nПочему: (.+)$/u.exec(variant);
    if (!fields || fields.slice(1).some(value => !value.trim())) return;
    blocks.push({
      type: "material", title: "Гипотеза " + (index + 1),
      fields: [
        { label: "Позиционирование", value: fields[1] },
        { label: "УТП", value: fields[2] },
        { label: "Сегмент", value: fields[3] },
        { label: "Почему", value: fields[4] },
        { label: "Уверенность", value: CONFIDENCE[finding.confidence] },
      ],
    });
  }
  return blocks;
}

function presentFindings(findings: Schemas["Findings"]): Content {
  const meta = FINDINGS_META[findings.kind];
  const blocks: ResultBlock[] = [];
  const usp = findings.findings.filter(f => f.topic === "USP_directions");
  const variants = findings.kind === "positioning" && usp.length === 1 ? positioningVariants(usp[0]) : undefined;
  const rows = variants ? findings.findings.filter(f => f !== usp[0]) : findings.findings;
  if (variants) blocks.push({ type: "heading", text: "Варианты УТП" }, ...variants);
  if (rows.length) {
    blocks.push({
      type: "table",
      caption: meta.title,
      columns: ["Тема", "Содержание", "Тип", "Уверенность"],
      rows: rows.map((f) => [findingTopics.get(f.topic) ?? humanize(f.topic), f.text, FINDING_KIND[f.kind], CONFIDENCE[f.confidence]]),
    });
  }
  if (findings.sources?.length) {
    blocks.push({ type: "heading", text: "Источники" }, {
      type: "sources",
      items: findings.sources.map((s) => ({ label: s.url && s.label !== "Public page; published assertions are not independently verified" ? s.label : presentServiceNote(s.label), url: s.url ?? null })),
    });
  }
  blocks.push(...limitationsBlock(findings.limitations));
  return { scenarioId: meta.scenarioId, title: meta.title, summary: variants ? "" : findings.findings[0]?.text ?? "Выводов нет.", blocks };
}

// Only the server's complete, numbered Post envelope is structured.
// Never infer boundaries in a legacy body, even if some lines resemble headings.
function adVariants(body: string): MaterialBlock[] | undefined {
  const parts = body.split("\n\n");
  if (parts.length < 2) return;
  const blocks: MaterialBlock[] = [];
  for (const [index, part] of parts.entries()) {
    const match = /^Вариант (\d+)\nЗаголовок: (.+)\nТекст: ([\s\S]+?)(?:\nCTA: (.+))?$/u.exec(part);
    if (!match || match[1] !== String(index + 1) || !match[2].trim() || !match[3].trim() ||
        /\n\s*(?:Вариант\s+\d+|Заголовок:|Текст:|CTA:)/iu.test(match[3])) return;
    blocks.push({
      type: "material", title: "Вариант " + match[1], ad: true,
      fields: [
        { label: "Заголовок", value: match[2] },
        { label: "Текст", value: match[3] },
        ...(match[4] ? [{ label: "Призыв к действию", value: match[4] }] : []),
      ],
    });
  }
  return blocks;
}

function presentModule(result: Schemas["ModuleResponse"]["result"], nested = false): Content {
  if ("headline" in result) {
    if (result.headline === "Варианты объявлений" && result.cta === "") {
      const variants = adVariants(result.body);
      if (variants) return {
        scenarioId: "ad-copy", title: result.headline, summary: "",
        blocks: [
          ...(nested ? [{ type: "heading", text: result.headline } as const] : []),
          ...variants, ...limitationsBlock(result.limitations),
        ],
      };
    }
    const brief = result.headline === "Текстовый бриф" && !result.cta;
    return {
      scenarioId: "ad-copy",
      title: brief ? result.headline : "Публикация",
      summary: "",
      blocks: [
        ...(nested || !brief ? [{ type: "heading", text: result.headline } as const] : []),
        { type: "markdown", text: result.body },
        ...(result.cta.trim() ? [{ type: "callout", tone: "info", text: `Призыв к действию: ${result.cta}` } as const] : []),
        ...limitationsBlock(result.limitations),
      ],
    };
  }
  return presentFindings(result);
}

const STRATEGY_SECTIONS: [keyof Omit<Schemas["Strategy"], "limitations" | "funnel_report">, string][] = [
  ["strategic_diagnosis", "Диагноз"],
  ["main_growth_constraint", "Главное ограничение роста"],
  ["strategic_priorities", "Приоритеты"],
  ["trade_offs", "Компромиссы"],
  ["resource_priorities", "Ресурсы"],
  ["strategic_bets", "Ставки"],
  ["roadmap", "Дорожная карта"],
  ["risks", "Риски"],
  ["decision_triggers", "Когда пересматривать решения"],
];

const FAILURE_TEXT: Record<Schemas["PublicFailure"]["code"], string> = {
  context_required: "Не хватает контекста или доступного источника, чтобы завершить работу.",
  result_unavailable: "Результат получить не удалось.",
};

// Recognize only a complete publication schedule. Other saved roadmaps
// (including a calendar with just one malformed item) retain their original text.
function publicationPlan(items: string[]): MaterialBlock[] | undefined {
  if (!items.length) return;
  const blocks: MaterialBlock[] = [];
  for (const [week, item] of items.entries()) {
    const prefix = "Неделя " + (week + 1) + ". ";
    if (!item.startsWith(prefix)) return;
    for (const entry of item.slice(prefix.length).split(";")) {
      const fields = entry.split("/").map(value => value.trim());
      if (fields.length !== 5 || fields.some(value => !value.trim() || /[;\r\n]/.test(value))) return;
      if (!/^(понедельник|вторник|среда|четверг|пятница|суббота|воскресенье)$/iu.test(fields[0])) return;
      blocks.push({
        type: "material", title: "Публикация " + (blocks.length + 1),
        fields: [
          { label: "Когда", value: prefix + fields[0] },
          { label: "Площадка", value: fields[1] },
          { label: "Формат", value: fields[2] },
          { label: "Тема", value: fields[3] },
          { label: "Целевое действие", value: fields[4] },
        ],
      });
    }
  }
  return blocks;
}

function presentRun(run: Schemas["RunResponse"]): Content {
  const blocks: ResultBlock[] = [];
  if (run.failure) blocks.push({ type: "callout", tone: "warning", text: FAILURE_TEXT[run.failure.code] });
  const plan = run.strategy ? publicationPlan(run.strategy.roadmap.items) : undefined;
  if (run.strategy) {
    const sections = plan
      ? [...STRATEGY_SECTIONS.filter(([key]) => key === "roadmap"), ...STRATEGY_SECTIONS.filter(([key]) => key !== "roadmap")]
      : STRATEGY_SECTIONS;
    for (const [key, title] of sections) {
      const section = run.strategy[key];
      if (key === "roadmap" && plan) {
        blocks.push({ type: "heading", text: "Календарь публикаций" }, { type: "paragraph", text: section.text }, ...plan);
      } else {
        blocks.push({ type: "heading", text: title }, { type: "paragraph", text: section.text }, {
          type: "list", items: section.items, ...(key === "roadmap" && { roadmap: true }),
        });
      }
      if (section.numeric_context?.length) blocks.push({ type: "list", items: section.numeric_context });
    }
    if (run.strategy.funnel_report?.length) {
      blocks.push({ type: "heading", text: "Фактическая воронка" }, { type: "list", items: run.strategy.funnel_report });
    }
    blocks.push(...limitationsBlock(run.strategy.limitations));
  }
  if (run.experiments) {
    run.experiments.designs.forEach((design, index) => {
      blocks.push({
        type: "table",
        caption: `Эксперимент ${index + 1}`,
        columns: ["Условие", "Описание"],
        rows: [
          ["Гипотеза", design.hypothesis],
          ["Метрика", design.target_metric],
          ["Действие", design.intervention],
          ["Ожидаемый сигнал", design.expected_signal],
          ["Условие провала", design.failure_condition],
          ...design.minimum_required_inputs.map(input => ["Исходные данные", input]),
          ...design.time_resource_constraints.map(limit => ["Сроки и ресурсы", limit]),
        ],
      });
    });
    blocks.push(...limitationsBlock(run.experiments.limitations));
  }
  for (const detail of run.details ?? []) blocks.push(...presentModule(detail, true).blocks);
  const coverage = run.evidence_coverage;
  if (coverage && coverage.competitors_supplied > 0) {
    blocks.push({ type: "paragraph", text: `Материалы приняты по ${coverage.competitors_accepted} из ${coverage.competitors_supplied} указанных конкурентов.` });
  }
  // The run aggregates the same limitations already printed beside each deliverable.
  const shown = new Set([
    ...(run.strategy?.limitations ?? []),
    ...(run.experiments?.limitations ?? []),
    ...(run.details ?? []).flatMap(detail => detail.limitations ?? []),
  ]);
  const remaining = new Set([...(run.limitations ?? []), ...(coverage?.limitations ?? [])]);
  blocks.push(...limitationsBlock([...remaining].filter(note => !shown.has(note))));
  let title = "Стратегия не сформирована";
  if (run.status === "COMPLETED") title = plan ? "Контент-план" : "Стратегия продвижения";
  if (run.status === "COMPLETED_WITH_LIMITATIONS") title = plan ? "Контент-план с ограничениями" : "Стратегия с ограничениями";
  return {
    scenarioId: plan ? "content-plan" : "strategy",
    title,
    summary: run.strategy || run.failure ? "" : "Результат без стратегии.",
    blocks,
  };
}

// These inputs belong in a revised message, not in BusinessContext.
const REPHRASE_LABELS: Record<string, string> = {
  ...CALC_INPUT_LABELS,
  request_context: "Добавьте недостающие данные в текст запроса.",
  revised_context_or_supported_request: "Проверьте факты и уточните задачу.",
  supported_request: "Опишите задачу и ожидаемый результат.",
  external_research_source: "Добавьте доступный источник для исследования.",
  accessible_source_or_retry: "Проверьте доступность источника.",
  one_competitor_url: "Укажите ссылку на одного конкурента.",
  up_to_three_valid_competitor_urls: "Укажите до трёх действующих ссылок на сайты конкурентов.",
  valid_numeric_parameters: "Проверьте исходные числа и единицы измерения.",
  calendar_horizon_1_to_12_weeks: "Укажите срок от 1 до 12 недель.",
  cac_basis: "Укажите затраты на привлечение и число новых клиентов за тот же период.",
  roas_basis: "Укажите расходы на рекламу и выручку от неё в одной валюте.",
  romi_basis: "Укажите расходы на маркетинг и прирост валовой прибыли до этих расходов.",
  aov_basis: "Укажите выручку, валюту и число заказов за один период.",
  gross_basis: "Укажите выручку и себестоимость в одной валюте.",
  sales_basis: "Укажите число проданных единиц, цену и валюту.",
  cpa_basis: "Укажите расходы, валюту и число целевых действий за один период.",
  change_basis: "Укажите исходное и конечное значения в одинаковых единицах.",
  historical_funnel: "Уточните этапы воронки и период для одной группы. Для расчёта стоимости укажите расходы и валюту. Опишите каждую группу на отдельной строке и укажите, какие группы сравнить.",
  zero_stage: "При нуле на исходном этапе показатель не определён. Проверьте исходное количество.",
  roi_unsupported: "Автоматический расчёт ROI недоступен. Одной выручки недостаточно для оценки прибыли от инвестиций.",
  financial_scope: "Уточните объект, источник, период и валюту расчёта.",
  positive_denominator: "Укажите ненулевое исходное количество.",
  cohort_counts: "Для каждой группы укажите отдельные показатели за один период.",
  observed_spend: "Укажите фактические расходы и валюту.",
  observed_count: "Укажите фактическое количество действий.",
  conversion_base: "Уточните, от какого количества считать конверсию.",
  original_text: "Добавьте исходный текст для правки.",
  product_or_category: "Укажите продукт или категорию рынка.",
  market_research_source: "Для анализа рынка нет доступных данных. Укажите рабочую ссылку или добавьте выдержку с местом и периодом наблюдения в формате «Источник A: “текст наблюдения”».",
};

const CONTEXT_LABELS: Record<keyof Schemas["BusinessContext"], string> = {
  business_goal: "Бизнес-цель",
  product: "Продукт",
  target: "Целевая аудитория",
  customer_job_or_need: "Задача или потребность клиента",
  relevant_alternative: "С чем вас сравнивают клиенты",
  product_truth: "Подтверждённые факты о продукте",
  existing_proof: "Доказательства и кейсы",
  geography: "География",
  economics: "Экономика (чек, маржа, бюджет)",
  message: "Ключевое сообщение",
  tone: "Тон",
};

const INPUT_LABELS: Record<string, string> = { ...REPHRASE_LABELS, ...CONTEXT_LABELS };

export function inputLabel(key: string): string {
  return Object.hasOwn(INPUT_LABELS, key) ? INPUT_LABELS[key] : humanize(key);
}

function humanize(code: string): string {
  const text = code.replace(/[_.]+/g, " ").trim();
  return text ? text[0].toLocaleUpperCase("ru") + text.slice(1) : code;
}

/* ---------------- execution state ---------------- */

export type ExecutionStatus = ExecutionState | "running_overdue";

export interface ExecutionView {
  status: ExecutionStatus;
  label: string;
  description: string;
  tone: "neutral" | "info" | "success" | "warning" | "danger";
  requestKey: string;
  revision: number;
  /** Server-authoritative next action, verbatim. */
  nextAction: NextAction;
  pollAfterMs: number | null;
  canAnswerClarification: boolean;
  /** Only when the SERVER returned `resubmit_same_key`. */
  canResubmitSameKey: boolean;
  canCancelPending: boolean;
  /** Explicit, warned "start a new request" (new key) may be offered. */
  offersNewRequest: boolean;
  newRequestWarning: string | null;
  waitingForAuthor: boolean;
  result: ResultView | null;
}

const NEW_REQUEST_WARNING =
  "Прежняя генерация могла состояться, поэтому результат может быть создан повторно (и повторно учтён в лимитах).";

const STATE_TEXT: Record<ExecutionStatus, { label: string; description: string; tone: ExecutionView["tone"] }> = {
  queued: { label: "Запрос принят в очередь", description: "Выполнение начнётся автоматически. Можно закрыть вкладку и вернуться в этот диалог позже.", tone: "info" },
  pending: { label: "Сохранён, не отправлен", description: "Запрос сохранён, выполнение не начиналось.", tone: "neutral" },
  running: { label: "Выполняется", description: "Ожидаем результат. Статус обновляется автоматически.", tone: "info" },
  running_overdue: {
    label: "Выполняется дольше обычного",
    description: "Результат пока не определён. Ожидание продолжается; повторного запуска не будет без вашего решения.",
    tone: "warning",
  },
  needs_input: { label: "Нужно уточнение", description: "Ответьте на уточнение, чтобы продолжить этот запрос.", tone: "info" },
  completed: { label: "Готово", description: "Результат сохранён.", tone: "success" },
  completed_with_limitations: { label: "Готово с ограничениями", description: "Часть необязательных данных недоступна.", tone: "success" },
  blocked: { label: "Не хватает данных", description: "Для продолжения нужен контекст или доступный источник.", tone: "warning" },
  failed: { label: "Не удалось выполнить", description: "Работа завершилась ошибкой.", tone: "danger" },
  ambiguous: {
    label: "Исход неизвестен",
    description: "Сервис зафиксировал, что исход генерации неизвестен. Автоматического повтора нет.",
    tone: "warning",
  },
  expired: { label: "Результат недоступен", description: "Получить результат по этому запросу больше нельзя.", tone: "neutral" },
  unsupported: { label: "Не поддерживается", description: "Для этого запроса свободный диалог был недоступен.", tone: "neutral" },
};

const EXPIRED_REASON: Record<string, string> = {
  cancelled: "Запрос отменён до начала выполнения.",
  receipt_expired: "Результат не успел сохраниться до истечения срока хранения. Повторной генерации не будет.",
  recovery_window_elapsed:
    "Безопасное окно восстановления истекло. Это не доказывает, что запрос не выполнялся, поэтому повторной отправки не будет.",
  never_admitted: "Запрос не был принят в работу.",
};

export function presentExecution(result: MessageResult): ExecutionView {
  const status: ExecutionStatus = result.state === "running" && result.running_overdue ? "running_overdue" : result.state;
  const text = STATE_TEXT[status];
  const assistant = result.assistant_message ? presentAssistantMessage(result.assistant_message) : null;
  const reason = result.user_message.state_reason;
  let description = text.description;
  if (status === "needs_input" && result.next_action === "answer_clarification" &&
      assistant?.status === "available" && assistant.clarification?.requiresRephrase) {
    description = "Нажмите «Исправить запрос», внесите изменения и отправьте запрос заново.";
  }
  if (status === "expired" && reason) description = EXPIRED_REASON[reason] ?? description;
  const webAuthor =
    result.user_message.author.is_self && result.user_message.is_latest_revision &&
    result.user_message.input !== null && result.user_message.source_channel !== "telegram";
  const pendingAuthor = webAuthor && status === "pending" && result.next_action === "resubmit_same_key";
  const queuedAuthor = webAuthor && status === "queued" && result.next_action === "poll";
  let label = text.label;
  if (status === "expired" && reason === "cancelled") label = "Запрос отменён";
  if (status === "failed" && reason === "provider_budget_exhausted") label = "Достигнут лимит расходов";
  if (status === "failed" && reason === "provider_refused") label = "Запрос отклонён";
  const busy = status === "pending" && reason === "provider_busy";
  if (busy) {
    description = "Сервис занят. Запрос сохранён, но ещё не запущен. После освобождения места понадобится ваше подтверждение.";
  } else if (pendingAuthor) {
    description = "Сервер подтвердил, что выполнение не начиналось. Можно отправить тот же запрос повторно.";
  }
  if (status === "failed") {
    if (reason === "context_changed") description = "Контекст изменился. Проверьте проект и исходные данные.";
    if (reason === "provider_budget_exhausted") description = "Лимит исчерпан. Дальнейшее выполнение остановлено.";
    if (reason === "provider_busy") description = "Время ожидания свободного места истекло. Автоматического повтора не будет.";
    if (reason === "provider_paused") description = "Выполнение AI-запросов приостановлено.";
    if (reason === "provider_refused") description = "Сервис отклонил запрос. Автоматического повтора не будет.";
  }
  if (status === "ambiguous") {
    description = reason === "provider_journal_unavailable"
      ? "Сейчас нельзя проверить расход. Не отправляйте запрос повторно. Нужна сверка с поддержкой."
      : "Результат и расход не подтверждены. Проверьте статус или обратитесь в поддержку. Повторной отправки не будет.";
  }
  if (result.next_action === "wait_for_author") description = `${description} Продолжить запрос может только его автор.`;
  const offersNewRequest = result.next_action === "start_new_request" || status === "running_overdue";
  return {
    status,
    label: busy ? "Ожидает запуска" : status === "expired" && reason === "never_admitted" ? "Запрос не запущен" : label,
    description,
    tone: text.tone,
    requestKey: result.user_message.request_key,
    revision: result.user_message.revision,
    nextAction: result.next_action,
    pollAfterMs: result.poll_after_ms ?? null,
    canAnswerClarification: result.next_action === "answer_clarification",
    canResubmitSameKey: pendingAuthor && !busy,
    canCancelPending: (queuedAuthor || pendingAuthor) && !result.user_message.input?.image,
    offersNewRequest,
    newRequestWarning: offersNewRequest ? NEW_REQUEST_WARNING : null,
    waitingForAuthor: result.next_action === "wait_for_author",
    result: assistant,
  };
}

/* ---------------- errors ---------------- */

const ERROR_TEXT: Partial<Record<ErrorCode, string>> = {
  unauthenticated: "Сессия закончилась. Войдите снова.",
  login_token_invalid: "Ссылка для входа недействительна или уже использована. Запросите новую в боте.",
  csrf_failed: "Не удалось подтвердить запрос. Обновите страницу.",
  forbidden: "Недостаточно прав для этого действия.",
  feature_disabled: "Эта возможность пока выключена.",
  not_found: "Не найдено или нет доступа.",
  request_conflict: "Этот запрос уже отправлен в другом виде. Для новой задачи создайте новый запрос.",
  revision_conflict: "Уточнение не совпадает с текущим запросом. Обновите тред.",
  thread_busy: "В этом треде уже выполняется запрос. Дождитесь его завершения.",
  rate_limited: "Слишком много запросов. Подождите немного.",
  quota_exceeded: "Достигнут дневной лимит генераций.",
  temporarily_unavailable: "Статус временно недоступен. Автоматического повтора отправки не будет.",
  payload_too_large: "Запрос слишком большой.",
  invalid_request: "Запрос заполнен некорректно.",
  result_gone: "Результат по этому запросу недоступен.",
  result_corrupted: UNAVAILABLE_TEXT.corrupted.description,
  result_format_unsupported: UNAVAILABLE_TEXT.format_unsupported.description,
  result_unreadable: UNAVAILABLE_TEXT.unreadable.description,
  result_not_ready: UNAVAILABLE_TEXT.not_ready.description,
};

/** Localized text for an error, by `code` only (the API never sends free text). Includes the diagnostic id. */
export function presentError(error: WebApiError): { text: string; requestId: string | null; retryAfterSeconds: number | null; resetsAt: string | null } {
  const text =
    (error.code && ERROR_TEXT[error.code]) ||
    (error.kind === "network" || error.kind === "timeout" ? "Нет связи с сервисом. Проверим статус запроса, не отправляя его повторно." : "Что-то пошло не так.");
  return { text, requestId: error.requestId, retryAfterSeconds: error.retryAfterSeconds, resetsAt: error.quota?.resets_at ?? null };
}
