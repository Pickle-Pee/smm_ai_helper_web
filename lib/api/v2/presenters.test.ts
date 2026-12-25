import { describe, expect, it } from "vitest";
import { WebApiError } from "./errors";
import { fixtures } from "./fixtures";
import { presentAssistantMessage, presentError, presentExecution, presentResultError, presentSnapshot, toUiProject, toUiThread } from "./presenters";
import { createRequestKey, isRequestKey } from "./request-key";
import type { AssistantMessage, ResultSnapshot } from "./types";

function assistantOf(name: keyof typeof fixtures.responses): AssistantMessage {
  const r = (fixtures.responses[name] as () => { assistant_message: AssistantMessage | null })();
  if (!r.assistant_message) throw new Error(`${name} has no assistant message`);
  return r.assistant_message;
}

describe("Workspace capacity and provider outcomes", () => {
  it.each([
    ["failed", "provider_budget_exhausted", /Лимит исчерпан/],
    ["failed", "provider_busy", /ожидания/],
    ["failed", "provider_paused", /приостановлено/],
    ["failed", "provider_refused", /отклонил/],
    ["ambiguous", "provider_spend_unknown", /расход не подтверждены/],
    ["ambiguous", "provider_journal_unavailable", /проверить расход/],
  ] as const)("explains %s/%s without offering a retry", (state, state_reason, description) => {
    const receipt = fixtures.responses.messagePendingResubmit();
    const view = presentExecution({ ...receipt, state, next_action: "none", user_message: { ...receipt.user_message, state, state_reason } });
    expect(view.description).toMatch(description);
    expect(view).toMatchObject({ canCancelPending: false, canResubmitSameKey: false, offersNewRequest: false });
  });

  it("distinguishes an accepted queue, cancellation and a spending limit", () => {
    const job = fixtures.responses.messageWorkflowStarted();
    job.state = job.user_message.state = "queued";
    expect(presentExecution(job)).toMatchObject({
      label: "Запрос принят в очередь", canCancelPending: true, canResubmitSameKey: false, offersNewRequest: false,
    });
    job.user_message.author.is_self = false;
    expect(presentExecution(job).canCancelPending).toBe(false);
    job.state = job.user_message.state = "expired";
    job.user_message.state_reason = "cancelled";
    expect(presentExecution(job).label).toBe("Запрос отменён");
    job.state = job.user_message.state = "failed";
    job.user_message.state_reason = "provider_budget_exhausted";
    expect(presentExecution(job).label).toBe("Достигнут лимит расходов");
    job.user_message.state_reason = "context_changed";
    expect(presentExecution(job).description).toMatch(/Контекст изменился/);
  });

  it("only offers pre-claim cancellation for an author's Web text input", () => {
    const receipt = fixtures.responses.messagePendingResubmit();
    receipt.user_message.state_reason = "provider_busy";
    expect(presentExecution(receipt)).toMatchObject({ canCancelPending: true, canResubmitSameKey: false });
    receipt.user_message.source_channel = "telegram";
    expect(presentExecution(receipt).canCancelPending).toBe(false);
    receipt.user_message.source_channel = "web";
    receipt.next_action = "wait_for_author";
    expect(presentExecution(receipt).canCancelPending).toBe(false);
  });
});

describe("DTO → existing UI models", () => {
  it("maps a project and its brand to lib/types Project", () => {
    const dto = fixtures.responses.project();
    const ui = toUiProject(dto);
    expect(ui).toMatchObject({ id: dto.id, name: dto.name, status: dto.status, createdAt: dto.created_at, updatedAt: dto.updated_at });
    expect(ui.description).toBe(dto.brand.product_description ?? "");
    expect(ui.toneOfVoice).toBe(dto.brand.tone ?? "");
    expect(ui.channels).toEqual(dto.brand.channels);
    expect(ui.goals).toBe(dto.brand.goals.join("; "));
    expect(ui.industry).toBe(dto.brand.extra.industry ?? "");
  });

  it("handles nullable brand fields and a null color", () => {
    const dto = fixtures.responses.projectsList().items[1];
    const ui = toUiProject({ ...dto, color: null });
    expect(ui).toMatchObject({ color: "teal", description: "", audience: "", usp: "", toneOfVoice: "", goals: "", competitors: [] });
  });

  it("maps thread metadata without inventing messages or scenarios", () => {
    const ui = toUiThread(fixtures.responses.threadCreated());
    expect(ui).toMatchObject({ projectId: fixtures.responses.threadCreated().project_id, scenarioId: null, messages: [] });
  });
});

describe("result presentation: stored vs presentation vs viewer", () => {
  it("renders content only from presentation.payload and keeps immutable metadata apart", () => {
    const snapshot = fixtures.responses.resultSnapshotRun();
    const view = presentSnapshot(snapshot);
    if (view.status !== "available") throw new Error();
    const content = JSON.stringify([view.title, view.summary, view.blocks]);
    expect(content).toContain(snapshot.result_kind === "RUN" ? snapshot.presentation.payload.strategy!.strategic_diagnosis.text : "");
    expect(content).not.toContain(snapshot.stored.payload_sha256);
    expect(content).not.toContain(snapshot.provenance.request_key);
    expect(view.meta.stored).toEqual({
      schemaVersion: snapshot.stored.schema_version,
      payloadSha256: snapshot.stored.payload_sha256,
      writerVersion: snapshot.stored.writer_version,
    });
    expect(view.meta.provenance.authorUserId).toBe(42);
    expect(view.meta.author).toEqual({ displayName: "Мария", isSelf: true });
    expect(presentSnapshot(fixtures.responses.resultSnapshotRunOtherMember())).toMatchObject({ meta: { author: { isSelf: false } } });
  });

  it("an upcast presentation is shown as available and its version is reported, never as corrupted", () => {
    const snapshot = fixtures.responses.resultSnapshotRun() as ResultSnapshot & { result_kind: "RUN" };
    const upcast = { ...snapshot, presentation: { ...snapshot.presentation, upcasters: ["copilot_api.v0->copilot_api.v1/RUN"] } };
    const view = presentSnapshot(upcast);
    expect(view.status).toBe("available");
    if (view.status === "available") expect(view.meta.presentation.upcasters).toEqual(["copilot_api.v0->copilot_api.v1/RUN"]);
  });

  it("shows Mentor on a saved strategy only to its author", () => {
    const snapshot = fixtures.responses.resultSnapshotRun();
    expect(presentSnapshot({ ...snapshot, author: { ...snapshot.author, is_self: true } }))
      .toMatchObject({ status: "available", mentorAvailable: true });
    expect(presentSnapshot({ ...snapshot, author: { ...snapshot.author, is_self: false } }))
      .toMatchObject({ status: "available", mentorAvailable: false });
  });

  it("presents a saved Workspace chat reply with its follow-up question", () => {
    const snapshot = fixtures.responses.resultSnapshotRun();
    expect(presentSnapshot({
      ...snapshot,
      result_kind: "CHAT_REPLY",
      presentation: {
        schema_version: "web_chat.v1", decoder: "web_chat.v1/CHAT_REPLY", upcasters: [],
        payload: { schema_version: "web_chat.v1", kind: "CHAT_REPLY", reply: "**Ответ**", follow_up_question: "Есть уточнения?" },
      },
    })).toMatchObject({
      status: "available", kind: "CHAT_REPLY", title: "Ответ чата", scenarioId: null,
      blocks: [{ type: "markdown", text: "**Ответ**" }, { type: "paragraph", text: "Есть уточнения?" }],
    });
  });

  it("includes accepted run findings, structured sources and evidence limitations in the result", () => {
    const snapshot = fixtures.responses.resultSnapshotRun();
    if (snapshot.result_kind !== "RUN") throw new Error("Expected a run fixture");
    snapshot.presentation.payload.details = [{
      kind: "competitor_analysis",
      findings: [{ topic: "brand", text: "Подтверждённое наблюдение", kind: "OBSERVATION", confidence: "HIGH" }],
      sources: [
        { label: "Public page; published assertions are not independently verified", url: "https://example.test/page" },
        { label: "Обзор", url: "https://example.test/review" },
        { label: "Supplied business context; not independently verified" },
      ],
    }];
    snapshot.presentation.payload.evidence_coverage = {
      competitors_supplied: 2, competitors_accepted: 1, limitations: ["Второй источник недоступен."],
    };

    expect(presentSnapshot(snapshot)).toMatchObject({ blocks: expect.arrayContaining([
      expect.objectContaining({ type: "table", rows: [["Brand", "Подтверждённое наблюдение", "Наблюдение", "высокая"]] }),
      { type: "sources", items: [
        { label: "Открытая страница. Опубликованные сведения не проверялись независимо.", url: "https://example.test/page" },
        { label: "Обзор", url: "https://example.test/review" },
        { label: "Сведения о бизнесе от пользователя. Независимой проверки не было.", url: null },
      ] },
      { type: "paragraph", text: "Материалы приняты по 1 из 2 указанных конкурентов." },
      { type: "callout", tone: "warning", text: expect.stringContaining("Второй источник недоступен.") },
    ]) });
  });

  it("translates exact service limitations for display and preserves the stored run", () => {
    const snapshot = fixtures.responses.resultSnapshotRun();
    if (snapshot.result_kind !== "RUN") throw new Error("Expected a run fixture");
    const run = snapshot.presentation.payload;
    run.limitations = [
      "Market research was not supplied.",
      "Experiments are temporarily disabled.",
      "Economics are unavailable; profitability and affordability remain unknown.",
      "Economics absent: profitability, budget affordability and unit economics are unknown; resource priorities are qualitative.",
      "customer_job_or_need was not supplied; customer job and demand context are hypotheses requiring validation.",
      "Market research was not supplied. Custom note.",
      "Текст автора.",
    ];
    const original = structuredClone(snapshot);
    expect(presentSnapshot(snapshot)).toMatchObject({ blocks: expect.arrayContaining([
      expect.objectContaining({ type: "callout", text: expect.stringContaining(
        "Исследование рынка не предоставлено. План экспериментов временно недоступен. " +
        "Нет финансовых данных. Пока нельзя оценить рентабельность и достаточность бюджета. " +
        "Нет данных о рентабельности, достаточности бюджета и экономике одной продажи. Приоритеты распределения ресурсов основаны на качественной оценке. " +
        "Задача клиента не указана. Предположения о потребности и условиях спроса требуют проверки. " +
        "Market research was not supplied. Custom note. Текст автора.",
      ) }),
    ]) });
    expect(snapshot).toEqual(original);
  });

  it("presents a visual brief without an empty CTA and keeps the author's text", () => {
    const snapshot = fixtures.responses.resultSnapshotRun();
    if (snapshot.result_kind !== "RUN") throw new Error("Expected a run fixture");
    snapshot.presentation.payload.details = [
      { headline: "Текстовый бриф", body: "Market research is unavailable.", cta: "" },
      { kind: "positioning", findings: [{ topic: "value_proposition", text: "HIGH", kind: "HYPOTHESIS", confidence: "LOW" }] },
    ];
    snapshot.presentation.payload.limitations = ["Only one competitor was analyzed."];
    const raw = structuredClone(snapshot);
    const result = JSON.stringify(presentSnapshot(snapshot));
    expect(result).not.toContain("Призыв к действию:");
    expect(result).toContain("Market research is unavailable.");
    expect(result).toContain("Ценность предложения");
    expect(result).toContain("Удалось изучить только одного конкурента.");
    expect(snapshot).toEqual(raw);
  });

  it("shows a standalone headline once and keeps nested headings and limitation text", () => {
    const post = assistantOf("messageModule");
    const view = presentAssistantMessage(post);
    if (view.status !== "available") throw new Error();
    expect(view.summary).toBe("");
    expect(view.blocks.filter(block => block.type === "heading")).toHaveLength(1);
    const snapshot = fixtures.responses.resultSnapshotRun();
    if (snapshot.result_kind !== "RUN") throw new Error();
    const run = snapshot.presentation.payload;
    run.details = [{ kind: "post", headline: "Заголовок", body: "Текст", cta: "Действие", limitations: ["Общее условие"] }];
    run.limitations = ["Общее условие", "Дополнение"];
    const original = structuredClone(snapshot);
    const text = JSON.stringify(presentSnapshot(snapshot));
    expect(text.match(/Общее условие/g)).toHaveLength(1);
    expect(text).toContain("Заголовок");
    expect(text).toContain("Дополнение");
    expect(snapshot).toEqual(original);
  });

  it("labels a saved partial strategy even when the limitation details are unavailable", () => {
    const snapshot = fixtures.responses.resultSnapshotRun();
    if (snapshot.result_kind !== "RUN") throw new Error("Expected a run fixture");
    snapshot.presentation.payload.status = "COMPLETED_WITH_LIMITATIONS";
    delete snapshot.presentation.payload.limitations;
    delete snapshot.presentation.payload.evidence_coverage;
    delete snapshot.presentation.payload.strategy?.limitations;

    expect(presentSnapshot(snapshot)).toMatchObject({
      status: "available",
      title: "Стратегия с ограничениями",
      mentorAvailable: true,
    });
  });

  it.each([
    ["messageDirect", "DIRECT_RESULT", "Расчёт"],
    ["messageModule", "MODULE_RESULT", "Публикация"],
    ["messageClarificationCompleted", "MODULE_RESULT", "Позиционирование"],
    ["messageNeedsInput", "NEEDS_INPUT", "Нужно уточнение"],
    ["messageStrategyCompleted", "RUN", "Стратегия продвижения"],
    ["messageRunFailed", "RUN", "Стратегия не сформирована"],
    ["messageUnsupported", "UNSUPPORTED", "Свободный диалог пока недоступен"],
  ] as const)("%s → %s view", (name, kind, title) => {
    const view = presentAssistantMessage(assistantOf(name));
    expect(view).toMatchObject({ status: "available", kind, title });
    if (view.status === "available") expect(view.blocks.length).toBeGreaterThan(0);
  });

  it("NEEDS_INPUT exposes the clarification groups with readable labels and site candidates", () => {
    const view = presentAssistantMessage(assistantOf("messageNeedsInput"));
    if (view.status !== "available" || !view.clarification) throw new Error();
    expect(view.clarification.code).toBe("POSITIONING_CONTEXT_MISSING");
    expect(view.clarification.alternatives[0]).toContain("Задача или потребность клиента");
    expect(view.clarification.candidates).toHaveLength(2);
  });

  it("uses the observation order and keeps equations and currencies intact even for non-table results", () => {
    const message = assistantOf("messageDirect");
    if (message.result?.result_kind !== "DIRECT_RESULT") throw new Error();
    const calculation = {
      calculation_type: "observed_metrics" as const, table: false, assumptions: [], inputs: {},
      formula: "расходы / число действий",
      outputs: { "Декабрь": "1500000/3000 = 500 USD", "Ноябрь": "1200,5/10 = 120,05 RUB" },
      row_order: ["Ноябрь", "Декабрь"],
    };
    message.result.presentation.payload.calculation = calculation;
    const view = presentAssistantMessage(message);
    if (view.status !== "available") throw new Error();
    expect(view.blocks[0]).toEqual({ type: "metrics", items: [
      { label: "Ноябрь", value: "1200,5/10 = 120,05 RUB" },
      { label: "Декабрь", value: "1500000/3000 = 500 USD" },
    ] });
    for (const order of [["Ноябрь"], ["Ноябрь", "Ноябрь"], ["Ноябрь", "Март"]]) {
      calculation.row_order = order;
      expect(presentAssistantMessage(message).status).toBe("unreadable");
    }
    Object.assign(calculation, { outputs: null, row_order: ["Ноябрь", "Декабрь"] });
    expect(presentAssistantMessage(message).status).toBe("unreadable");
  });

  it.each([
    ["revised_context_or_supported_request", "Проверьте факты и уточните задачу."],
    ["one_competitor_url", "Укажите ссылку на одного конкурента."],
    ["request_context", "Добавьте недостающие данные в текст запроса."],
    ["calendar_horizon_1_to_12_weeks", "Укажите срок от 1 до 12 недель."],
    ["future_code", "Уточните исходные данные в тексте запроса."],
    ["conversion_rate_percent", "Конверсия, %"],
  ])("keeps %s out of the business context form", (key, label) => {
    const message = assistantOf("messageNeedsInput");
    if (message.result?.result_kind !== "NEEDS_INPUT") throw new Error();
    Object.assign(message.result.presentation.payload, {
      code: "quality_rejected", alternatives: [[key]], owned_site: null,
    });
    const receipt = { ...fixtures.responses.messageNeedsInput(), assistant_message: message };
    expect(presentExecution(receipt).description).toContain("Исправить запрос");
    expect(presentExecution({ ...receipt, next_action: "wait_for_author" }).description).not.toContain("Исправить запрос");
    expect(presentAssistantMessage(message)).toMatchObject({
      summary: expect.stringContaining("не прошёл проверку"),
      clarification: { requiresRephrase: true }, blocks: [{ type: "list", items: [label] }],
    });
  });

  it("explains an empty or unavailable market source and keeps the original response intact", () => {
    const message = assistantOf("messageNeedsInput");
    if (message.result?.result_kind !== "NEEDS_INPUT") throw new Error();
    Object.assign(message.result.presentation.payload, {
      code: "module_blocked", alternatives: [["market_research_source"]], owned_site: null,
    });
    const saved = structuredClone(message);
    const view = presentAssistantMessage(message);
    expect(view).toMatchObject({
      clarification: { requiresRephrase: true },
      blocks: [{ type: "list", items: [expect.stringMatching(/нет доступных данных.*рабочую ссылку.*выдержку.*Источник A/u)] }],
    });
    expect(message).toEqual(saved);
  });

  it("maps the planning audience key to the documented form field without changing the snapshot", () => {
    const message = assistantOf("messageNeedsInput");
    if (message.result?.result_kind !== "NEEDS_INPUT") throw new Error();
    message.result.presentation.payload.alternatives = [["target_or_target_hypothesis"]];
    const original = structuredClone(message);
    expect(presentAssistantMessage(message)).toMatchObject({
      clarification: { requiresRephrase: false, alternatives: [["Целевая аудитория"]], alternativeKeys: [["target"]] },
    });
    expect(message).toEqual(original);
  });

  it("localizes the funnel formula and service assumptions only in the view", () => {
    const message = assistantOf("messageDirect");
    if (message.result?.result_kind !== "DIRECT_RESULT") throw new Error();
    message.result.presentation.payload.calculation.assumptions = [
      "All monetary inputs use the same caller-selected currency; no currency conversion or fees.", "Author note",
    ];
    const original = structuredClone(message);
    const text = JSON.stringify(presentAssistantMessage(message));
    expect(text).toContain("бюджет / цена лида");
    expect(text).toContain("Все суммы указаны в одной валюте.");
    expect(text).toContain("не учитываются. Author note");
    expect(message).toEqual(original);
  });

  it.each([
    ["budget/cpl", "1E-7", "0.0000001", "цена лида"],
    ["budget/cpc*rate", "4.00", "4.00", "(конверсия в процентах / 100)"],
    ["traffic*rate", "0.00", "0.00", "(конверсия в процентах / 100)"],
    ["required_leads/rate", "1.2E+2", "120", "/ (конверсия в процентах / 100)"],
    ["required_leads*cpl", "1.234567890123456789E+5", "123456.7890123456789", "цена лида"],
  ])("explains %s without rounding the stored decimal", (formula, value, shown, explanation) => {
    const message = assistantOf("messageDirect");
    if (message.result?.result_kind !== "DIRECT_RESULT") throw new Error();
    const target = formula === "required_leads/rate" ? "required_traffic"
      : formula === "required_leads*cpl" ? "required_budget" : "leads";
    Object.assign(message.result.presentation.payload.calculation, {
      formula, calculation_type: target, outputs: { [target]: value },
      assumptions: ["Авторский пример 1E-7"],
    });
    const original = structuredClone(message);
    for (const result of [presentAssistantMessage(message), presentSnapshot(message.result)]) {
      expect(result).toMatchObject({
        status: "available", summary: expect.stringContaining(shown),
        blocks: expect.arrayContaining([
          { type: "metrics", items: [expect.objectContaining({ value: shown })] },
          { type: "paragraph", text: expect.stringContaining(explanation) },
        ]),
      });
      expect(JSON.stringify(result)).not.toContain(formula);
      expect(JSON.stringify(result)).toContain("Авторский пример 1E-7");
    }
    expect(message).toEqual(original);
  });

  it("does not print an unknown funnel formula from a future snapshot", () => {
    const message = assistantOf("messageDirect");
    if (message.result?.result_kind !== "DIRECT_RESULT") throw new Error();
    Object.assign(message.result.presentation.payload.calculation, { formula: "future/internal_key" });
    expect(presentSnapshot(message.result)).toMatchObject({ status: "unreadable" });
  });

  it.each([
    ["historical_funnel", /этапы.*период.*расход.*валют.*отдельной строк/],
    ["zero_stage", /нул.*исходном этапе.*не определён/],
    ["roi_unsupported", /ROI.*недоступен.*прибыл/],
  ] as const)("explains %s without exposing a service field or asking for brand data", (key, explanation) => {
    const message = assistantOf("messageNeedsInput");
    if (message.result?.result_kind !== "NEEDS_INPUT") throw new Error();
    Object.assign(message.result.presentation.payload, {
      code: "observed_metrics_incomplete", alternatives: [[key]], owned_site: null,
    });
    for (const result of [presentAssistantMessage(message), presentSnapshot(message.result)]) {
      expect(result).toMatchObject({
        clarification: { requiresRephrase: true },
        blocks: [{ type: "list", items: [expect.stringMatching(explanation)] }],
      });
    }
  });

  it("asks for missing observations in the message without inventing fields in BusinessContext", () => {
    const message = assistantOf("messageNeedsInput");
    if (message.result?.result_kind !== "NEEDS_INPUT") throw new Error();
    Object.assign(message.result.presentation.payload, {
      code: "observed_metrics_incomplete", alternatives: [["observed_spend"]], owned_site: null,
      actions: ["Supply the missing business context or review the source observations."],
    });
    expect(presentAssistantMessage(message)).toMatchObject({
      status: "available", clarification: { requiresRephrase: true },
      blocks: [{ type: "list", items: ["Укажите фактические расходы и валюту."] }],
    });
  });

  it("shows budgeting guidance and requests a rephrase for conflicting plan resources", () => {
    const message = assistantOf("messageNeedsInput");
    const snapshot = message.result;
    if (snapshot?.result_kind !== "NEEDS_INPUT") throw new Error();
    snapshot.presentation.payload.code = "strategy_resources_unclear";
    snapshot.presentation.payload.alternatives = [["strategy_budget"]];
    snapshot.presentation.payload.actions = ["Укажите один текущий бюджет и его валюту."];
    snapshot.presentation.payload.owned_site = null;
    expect(presentAssistantMessage(message)).toMatchObject({
      status: "available",
      summary: "Уточните данные и отправьте полный исправленный запрос.",
      clarification: { requiresRephrase: true },
      blocks: [{ type: "list", items: ["Укажите один текущий бюджет и его валюту."] }],
    });
  });

  it("shows the requested output clarification instead of an internal field name", () => {
    const message = assistantOf("messageNeedsInput");
    const snapshot = message.result;
    if (snapshot?.result_kind !== "NEEDS_INPUT") throw new Error();
    const actions = ["Уточните количество объявлений."];
    Object.assign(snapshot.presentation.payload, {
      code: "output_shape_unclear", alternatives: [["requested_output"]], actions, owned_site: null,
    });
    expect(presentAssistantMessage(message)).toMatchObject({
      clarification: { requiresRephrase: true }, blocks: [{ type: "list", items: actions }],
    });
  });

  it("format_unsupported, corrupted and unreadable are separate non-content states", () => {
    const page = fixtures.responses.threadMessagesFormatUnsupported();
    const am = page.items.find((m): m is AssistantMessage => m.role === "assistant")!;
    expect(presentAssistantMessage(am)).toMatchObject({ status: "format_unsupported" });
    expect(presentAssistantMessage({ ...am, result_status: "corrupted" })).toMatchObject({ status: "corrupted" });
    expect(presentAssistantMessage({ ...am, result_status: "unreadable" })).toMatchObject({ status: "unreadable" });
    const err = (code: "result_corrupted" | "result_unreadable" | "result_format_unsupported" | "not_found") =>
      new WebApiError({ kind: "http", operation: "getMessageResult", status: 503, code });
    expect(presentResultError(err("result_corrupted"))?.status).toBe("corrupted");
    expect(presentResultError(err("result_unreadable"))?.status).toBe("unreadable");
    expect(presentResultError(err("result_format_unsupported"))?.status).toBe("format_unsupported");
    expect(presentResultError(err("not_found"))).toBeNull();
  });
});

describe("execution state presentation (server-authoritative)", () => {
  it.each([
    ["messageWorkflowStarted", "running", "poll", false],
    ["messageRunningOverdue", "running_overdue", "poll", true],
    ["messageNeedsInput", "needs_input", "answer_clarification", false],
    ["messageAmbiguous", "ambiguous", "start_new_request", true],
    ["messageExpired", "expired", "start_new_request", true],
    ["messagePendingResubmit", "pending", "resubmit_same_key", false],
    ["messageDirect", "completed", "none", false],
  ] as const)("%s → %s", (name, status, nextAction, offersNewRequest) => {
    const view = presentExecution((fixtures.responses[name] as () => Parameters<typeof presentExecution>[0])());
    expect(view).toMatchObject({ status, nextAction, offersNewRequest });
    expect(view.canResubmitSameKey).toBe(nextAction === "resubmit_same_key");
    expect(view.newRequestWarning !== null).toBe(offersNewRequest);
  });

  it("never derives ambiguous from time: an overdue running request stays running_overdue", () => {
    const r = fixtures.responses.messageRunningOverdue();
    r.user_message.created_at = "2000-01-01T00:00:00Z";
    expect(presentExecution(r).status).toBe("running_overdue");
  });

  it("explains that an expired window does not prove the model did not run", () => {
    const r = fixtures.responses.messagePendingResubmit();
    r.state = "expired";
    r.next_action = "start_new_request";
    r.user_message.state = "expired";
    r.user_message.state_reason = "recovery_window_elapsed";
    expect(presentExecution(r).description).toMatch(/не доказывает/);
  });
});

describe("errors and keys", () => {
  it("localizes by code and keeps request_id, Retry-After and resets_at", () => {
    const body = fixtures.errors.quotaExceeded();
    const err = new WebApiError({ kind: "http", operation: "submitMessage", status: 429, code: "quota_exceeded", requestId: body.request_id, retryAfterSeconds: 41400, quota: body.quota });
    expect(presentError(err)).toEqual({ text: "Достигнут дневной лимит генераций.", requestId: body.request_id, retryAfterSeconds: 41400, resetsAt: body.quota!.resets_at });
    expect(presentError(new WebApiError({ kind: "network", operation: "getMe", status: null, code: null })).text).toMatch(/не отправляя/);
  });

  it("mints UUIDv7 request keys that match the contract pattern", () => {
    const key = createRequestKey({ now: () => Date.parse("2026-11-20T10:00:00Z"), randomBytes: (b) => b.fill(0xab) });
    expect(isRequestKey(key)).toBe(true);
    expect(key).toBe("w-0193a0e2-8e00-7bab-abab-abababababab".replace("0193a0e2-8e00", key.slice(2, 15)));
    expect(key.slice(2, 15)).toBe(Date.parse("2026-11-20T10:00:00Z").toString(16).padStart(12, "0").replace(/^(.{8})/, "$1-"));
    expect(new Set(Array.from({ length: 50 }, () => createRequestKey())).size).toBe(50);
    expect(isRequestKey("tg:1:2:3")).toBe(false);
  });
});
