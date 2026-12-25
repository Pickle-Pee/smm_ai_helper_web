import { expect, test, type BrowserContext } from "@playwright/test";
import me from "../../docs/api/fixtures/responses/me.200.json";
import orgs from "../../docs/api/fixtures/responses/orgs.200.json";

import project from "../../docs/api/fixtures/responses/project.200.json";

import thread from "../../docs/api/fixtures/responses/thread-created.201.json";
import messages from "../../docs/api/fixtures/responses/thread-messages-reopen.200.json";
import completed from "../../docs/api/fixtures/responses/message-strategy-completed.200.json";
import explanation from "../../docs/api/fixtures/responses/mentor-explanation.200.json";
import history from "../../docs/api/fixtures/responses/mentor-history.200.json";
import rejected from "../../docs/api/fixtures/errors/mentor-answer-rejected.500.json";
import forbidden from "../../docs/api/fixtures/errors/forbidden.403.json";
import answer from "../../docs/api/fixtures/responses/mentor-answer.200.json";
import started from "../../docs/api/fixtures/responses/message-workflow-started.202.json";
import ambiguous from "../../docs/api/fixtures/responses/message-ambiguous.200.json";
import expiredSession from "../../docs/api/fixtures/errors/unauthenticated.401.json";
import conflict from "../../docs/api/fixtures/errors/request-conflict.409.json";
import disabled from "../../docs/api/fixtures/errors/feature-disabled.403.json";

test.beforeEach(async ({ baseURL, context }) => {
  await context.addCookies([{ name: "__Host-brenvio_session", value: "test-session-marker",
    domain: new URL(baseURL!).hostname, path: "/", secure: true, httpOnly: true }]);
  await context.route("**/api/v2/me", route => route.fulfill({ json: {
    ...me, identities: [{ provider: "email", linked_at: me.user.created_at }],
    features: { ...me.features, documents: true, web_chat: true, email_login: true },
  } }));
  await context.route("**/api/v2/orgs", route => route.fulfill({ json: orgs }));
  await context.route(/\/api\/v2\/orgs\/[^/]+\/(?:projects|usage)(?:\?|$)/, route =>
    route.fulfill({ json: { schema_version: "web_api.v2", items: [project], next_cursor: null } }));
  await context.route("**/api/v2/auth/csrf", route =>
    route.fulfill({ json: { schema_version: "web_api.v2", csrf_token: "c".repeat(43) } }));
});

for (const [role, label] of [["owner", "Владелец"], ["editor", "Редактор"], ["viewer", "Наблюдатель"]] as const) {
  test(`project role ${role} stays visible before, during and after recovery`, async ({ page }) => {
    let canSubmit = false;
    const writes: string[] = [];
    page.on("request", request => {
      if (request.url().includes("/api/v2/") && request.method() !== "GET") writes.push(request.method());
    });
    await page.route(/\/api\/v2\/orgs\/[^/]+\/projects(?:\?|$)/, route => route.fulfill({ json: {
      schema_version: me.schema_version, next_cursor: null,
      items: [{ ...project, role, permissions: { ...project.permissions, can_submit: canSubmit, can_edit: canSubmit } }],
    } }));
    await page.route("**/api/v2/projects/" + project.id + "/brand", route => route.fulfill({ json: project.brand }));
    await page.route("**/api/v2/projects/" + project.id + "/threads", route =>
      route.fulfill({ json: { schema_version: me.schema_version, items: [], next_cursor: null } }));
    for (const recovery of [false, true, false]) {
      canSubmit = !recovery && role !== "viewer";
      await page.goto("/projects");
      await expect(page.getByRole("listitem").filter({ hasText: project.name }).getByText(label, { exact: true })).toBeVisible();
      await page.goto("/workspace?new=1&project=" + project.id);
      const send = page.getByRole("button", { name: "Отправить", exact: true });
      if (canSubmit) {
        await page.getByLabel("Сообщение для AI").fill("Проверка доступности");
        await expect(send).toBeEnabled();
      } else {
        await expect(page.locator("#workspace-composer-reason")).toHaveText("Отправка запросов сейчас недоступна.");
        await expect(send).toBeDisabled();
      }
    }
    expect(writes).toEqual([]);
  });
}

test("UAT-BUG-008 recover the rejected draft, then fence a lost outcome even after reload", async ({ page }) => {
  let created = false;
  const keys: string[] = [];
  let reads = 0;
  const schema_version = thread.schema_version;
  await page.route("**/api/v2/projects/" + project.id + "/brand", route => route.fulfill({ json: project.brand }));
  await page.route("**/api/v2/projects/" + project.id + "/threads", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { schema_version, items: created ? [thread] : [], next_cursor: null } });
    expect(created).toBe(false);
    created = true;
    return route.fulfill({ status: 201, json: thread });
  });
  const path = "**/api/v2/threads/" + thread.id;
  await page.route(path, route => route.fulfill({ json: thread }));
  await page.route(path + "/requests/*", route => {
    reads++;
    expect(route.request().method()).toBe("GET");
    expect(route.request().url()).toContain(keys[1]);
    return route.fulfill({ status: 403, json: disabled });
  });
  await page.route(path + "/messages", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { schema_version, thread, items: [], prev_before_seq: null } });
    keys.push(route.request().postDataJSON().request_key);
    return keys.length === 1 ? route.fulfill({ status: 403, json: disabled }) : route.fulfill({ status: 500, body: "unavailable" });
  });
  await page.goto("/workspace?new=1&project=" + project.id);
  const input = page.getByLabel("Сообщение для AI");
  const send = page.getByRole("button", { name: "Отправить", exact: true });
  const text = "  Вопрос о спросе\nна выставке  ";
  await expect(input).toBeEditable();
  await input.fill(text);
  await send.click();
  await expect(page.getByText("Запрос не принят", { exact: true })).toBeVisible();
  await expect(input).toHaveValue(text);
  await page.reload();
  await expect(input).toHaveValue(text);
  expect(keys).toHaveLength(1);
  await send.click();
  await expect(page.getByText("Исход не подтверждён", { exact: true }).first()).toBeVisible();
  await expect(send).toBeDisabled();
  await page.reload();
  await expect(page.getByText("Исход не подтверждён", { exact: true }).first()).toBeVisible();
  await expect(send).toBeDisabled();
  await page.getByRole("button", { name: "Проверить статус" }).click();
  await expect.poll(() => reads).toBeGreaterThanOrEqual(3);
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(2);
});

async function savedMentor(context: BrowserContext) {
  const { id } = messages.thread;
  const partial = (value: unknown) => JSON.parse(JSON.stringify(value, (_, v) =>
    v === "completed" ? "completed_with_limitations" : v === "COMPLETED" ? "COMPLETED_WITH_LIMITATIONS" : v));
  await context.route("**/api/v2/projects/" + project.id + "/threads", route =>
    route.fulfill({ json: { schema_version: me.schema_version, items: [messages.thread], next_cursor: null } }));
  await context.route("**/api/v2/threads/" + id, route => route.fulfill({ json: messages.thread }));
  await context.route("**/api/v2/threads/" + id + "/messages", route => route.fulfill({ json: partial(messages) }));
  await context.route("**/api/v2/messages/" + completed.user_message.id, route => route.fulfill({ json: partial(completed) }));
  const base = "**/api/v2/messages/" + history.message_id + "/mentor";
  return { base, id };
}

test("preserves the separate time line in a saved roadmap item", async ({ context, page }) => {
  const { id } = await savedMentor(context);
  const item = "Неделя 1. Подготовить публикацию.\nПредлагаемое время · до 2 часов.";
  const saved = JSON.parse(JSON.stringify(messages, (_, value) =>
    value === "Месяц 1: удержание" ? item : value));
  await context.route("**/api/v2/threads/" + id + "/messages", route => route.fulfill({ json: saved }));
  await page.goto("/workspace?thread=" + id);
  const line = page.getByRole("listitem").filter({ hasText: "Предлагаемое время" });
  expect(await line.innerText()).toBe(item);
  await page.reload();
  expect(await line.innerText()).toBe(item);
});

test("limited strategy and Mentor history survive reload, two tabs reconcile one question via GET only", async ({ context, page }) => {
  const { base, id } = await savedMentor(context);
  const posts: string[] = [];
  const reads: string[] = [];
  await context.route(base, route => {
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: explanation });
  });
  await context.route(base + "/questions", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: history });
    posts.push(route.request().postDataJSON().request_key);
    return route.fulfill({ status: 503, body: "unknown" });
  });
  await context.route(base + "/questions/*", route => {
    expect(route.request().method()).toBe("GET");
    reads.push(route.request().url().split("/").pop()!);
    return reads.length === 1 ? route.fulfill({ status: 404 }) : route.fulfill({ status: 500, json: rejected });
  });
  const second = await context.newPage();
  const url = "/workspace?thread=" + id;
  const draft = "Что проверить на следующей неделе?";
  for (const tab of [page, second]) {
    await tab.goto(url);
    await expect(tab.getByRole("article", { name: "Стратегия с ограничениями" })).toBeVisible();
    await tab.getByRole("button", { name: "Обсудить с Mentor" }).click();
    await expect(tab.getByText(history.history.turns[0].question)).toBeVisible();
    await tab.getByLabel("Вопрос о стратегии").fill(draft);
    await expect(tab.getByRole("button", { name: "Спросить Mentor" })).toBeEnabled();
  }
  expect(posts).toHaveLength(0);
  await page.getByRole("button", { name: "Спросить Mentor" }).click();
  await expect(page.getByText(/пока не подтверждён/)).toBeVisible();
  await second.getByRole("button", { name: "Спросить Mentor" }).click();
  await expect(second.getByText(/Не удалось подтвердить состояние/)).toBeVisible();
  await second.reload();
  await second.getByRole("button", { name: "Обсудить с Mentor" }).click();
  await expect(second.getByText(/пока не подтверждён/)).toBeVisible();
  await expect(second.getByLabel("Вопрос о стратегии")).toHaveValue("");
  await expect(second.getByRole("button", { name: "Спросить Mentor" })).toBeDisabled();
  await page.getByRole("button", { name: "Проверить статус" }).click();
  await expect(page.getByText(/не прошёл проверку/)).toBeVisible();
  await expect(page.getByLabel("Вопрос о стратегии")).toHaveValue(draft);
  await expect(page.getByRole("button", { name: "Спросить Mentor" })).toBeDisabled();
  expect(posts).toHaveLength(1);
  expect(reads).toEqual([posts[0], posts[0]]);
});

test("an authorization change after Mentor dispatch never permits a new POST", async ({ context, page }) => {
  const { base, id } = await savedMentor(context);
  const draft = "С чего начать проверку?";
  const posts: string[] = [];
  const reads: string[] = [];
  let visible = true;
  await context.route(base, route => {
    expect(route.request().method()).toBe("GET");
    return visible ? route.fulfill({ json: explanation }) : route.fulfill({ status: 403, json: forbidden });
  });
  await context.route(base + "/questions", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: history });
    posts.push(route.request().postDataJSON().request_key);
    // The result may already exist when the authorization check for disclosure fails.
    visible = false;
    return route.fulfill({ status: 403, json: forbidden });
  });
  await context.route(base + "/questions/*", route => {
    expect(route.request().method()).toBe("GET");
    reads.push(route.request().url().split("/").pop()!);
    return route.fulfill({ json: { ...answer, request_key: posts[0], answer: { ...answer.answer, question: draft } } });
  });

  await page.goto("/workspace?thread=" + id);
  const open = page.getByRole("button", { name: "Обсудить с Mentor" });
  const send = page.getByRole("button", { name: "Спросить Mentor" });
  const input = page.getByLabel("Вопрос о стратегии");
  await open.click();
  await input.fill(draft);
  await send.click();
  await expect(page.getByText("Недостаточно прав для этого действия.")).toBeVisible();
  await expect(page.getByText(/Вопрос не принят/)).toHaveCount(0);
  await expect(send).toHaveCount(0);
  await expect(input).toHaveCount(0);
  await expect(page.getByText(history.history.turns[0].question, { exact: true })).toHaveCount(0);
  await page.reload();
  await open.click();
  await expect(page.getByRole("button", { name: "Проверить историю" })).toBeVisible();
  await expect(input).toHaveCount(0);
  expect(reads).toEqual([]);
  visible = true;
  await page.getByRole("button", { name: "Проверить историю" }).click();
  await expect(page.getByText(draft, { exact: true })).toBeVisible();
  await expect(input).toHaveValue("");
  expect(posts).toHaveLength(1);
  expect(reads).toEqual([posts[0]]);
});

test("disabled dialogue and an ambiguous receipt keep the cabinet read-only for that request", async ({ page }) => {
  const saved = { ...thread, id: ambiguous.thread_id, title: ambiguous.user_message.text };
  const writes: string[] = [];
  page.on("request", request => {
    if (request.url().includes("/api/v2/") && request.method() !== "GET") writes.push(request.method());
  });
  await page.route("**/api/v2/me", route => route.fulfill({ json: {
    ...me, features: { ...me.features, mentor: false, web_chat: false },
  } }));
  await page.route("**/api/v2/projects/" + project.id + "/threads", route =>
    route.fulfill({ json: { schema_version: me.schema_version, items: [saved], next_cursor: null } }));
  await page.route("**/api/v2/threads/" + saved.id, route => route.fulfill({ json: saved }));
  await page.route("**/api/v2/threads/" + saved.id + "/messages", route =>
    route.fulfill({ json: { schema_version: me.schema_version, thread: saved, items: [ambiguous.user_message], prev_before_seq: null } }));
  let reads = 0;
  await page.route("**/api/v2/messages/" + ambiguous.user_message.id, route => {
    reads++;
    return route.fulfill({ json: ambiguous });
  });
  await page.goto("/workspace?thread=" + saved.id);
  await expect(page.getByText(/Свободный диалог недоступен/)).toBeVisible();
  await expect(page.getByText("Исход неизвестен", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Начать новый запрос/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Проверить статус" }).click();
  await expect.poll(() => reads).toBe(2);
  await expect(page.getByRole("button", { name: "Отправить", exact: true })).toBeDisabled();
  expect(writes).toEqual([]);
});

test("busy request, lost cancellation and repeated status failures stay read-only", async ({ page }) => {
  const path = "**/api/v2/threads/" + thread.id;
  const writes: string[] = [];
  let reads = 0;
  let key = "";
  const result = (state: "pending" | "expired") => ({
    ...started, state, poll_after_ms: null,
    next_action: state === "pending" ? "resubmit_same_key" : "start_new_request",
    user_message: { ...started.user_message, request_key: key, state,
      state_reason: state === "pending" ? "provider_busy" : "never_admitted" },
  });
  await page.route("**/api/v2/projects/" + project.id + "/threads", route =>
    route.fulfill({ json: { schema_version: me.schema_version, items: [thread], next_cursor: null } }));
  await page.route(path, route => route.fulfill({ json: thread }));
  await page.route(path + "/messages", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: {
      schema_version: me.schema_version, thread, items: [], prev_before_seq: null,
    } });
    writes.push("message");
    key = route.request().postDataJSON().request_key;
    return route.fulfill({ status: 202, headers: { "Retry-After": "2" }, json: result("pending") });
  });
  const receipt = "**/api/v2/messages/" + started.user_message.id;
  await page.route(receipt + "/cancel", route => {
    writes.push("cancel");
    return route.abort();
  });
  await page.route(receipt, route => {
    expect(route.request().method()).toBe("GET");
    if (!writes.includes("cancel")) return route.fulfill({ json: result("pending") });
    reads++;
    return route.abort();
  });
  await page.route(path + "/requests/*", route => {
    expect(route.request().method()).toBe("GET");
    expect(route.request().url()).toContain(key);
    return ++reads < 3 ? route.abort() : route.fulfill({ json: result("expired") });
  });
  await page.goto("/workspace?thread=" + thread.id);
  await page.getByLabel("Сообщение для AI").fill(started.user_message.text);
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.getByText("Ожидает запуска", { exact: true })).toBeVisible();
  await expect(page.getByText("Отправить тот же запрос")).toHaveCount(0);
  page.once("dialog", dialog => dialog.accept());
  await page.getByText("Отменить запрос", { exact: true }).click();
  for (let i = 0; i < 2; i++) {
    await expect(page.locator('[data-phase="unknown"]')).toBeVisible();
    await expect(page.getByText("Отменить запрос")).toHaveCount(0);
    await page.getByLabel("Сообщение для AI").fill("Сохранить до сверки");
    await expect(page.getByRole("button", { name: "Отправить", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Проверить статус", exact: true }).click();
  }
  await expect(page.locator('[data-state="expired"]')).toBeVisible();
  await expect(page.locator("#workspace-composer-reason")).toHaveText("Чтобы продолжить, начните новый запрос выше.");
  await expect(page.getByLabel("Сообщение для AI")).toHaveValue("Сохранить до сверки");
  expect(writes).toEqual(["message", "cancel"]);
  expect(reads).toBe(3);
});

for (const outcome of ["lost cancel", "claim race", "sign in again", "access revoked"] as const) {
  test("accepted queue uses reads only after " + outcome, async ({ page, context }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    const path = "**/api/v2/threads/" + thread.id;
    const receipt = "**/api/v2/messages/" + started.user_message.id;
    const writes: string[] = [];
    let key = "";
    let denied = false;
    let state: "queued" | "running" | "expired" = "queued";
    const status = () => ({
      ...started, state, next_action: state === "expired" ? "start_new_request" : "poll",
      poll_after_ms: state === "expired" ? null : 2000,
      user_message: { ...started.user_message, request_key: key, state, state_reason: state === "expired" ? "cancelled" : null },
    });
    const active = () => !key || state === "expired" ? thread : {
      ...thread, permissions: { ...thread.permissions, can_submit: false },
      in_flight: { message_id: started.user_message.id, request_key: key, revision: 1, state, started_at: started.user_message.created_at },
    };
    context.on("request", r => {
      if (r.method() === "POST" && r.url().includes("/api/v2/")) writes.push(new URL(r.url()).pathname.split("/").pop()!);
    });
    await context.route("**/api/v2/projects/" + project.id + "/threads", r =>
      r.fulfill({ json: { schema_version: me.schema_version, items: [active()], next_cursor: null } }));
    await context.route(path, r => r.fulfill({ json: active() }));
    await context.route(path + "/messages", r => {
      if (r.request().method() === "GET") return r.fulfill({ json: {
        schema_version: me.schema_version, thread: active(), items: key ? [status().user_message] : [], prev_before_seq: null,
      } });
      key = r.request().postDataJSON().request_key;
      return r.fulfill({ status: 202, headers: { "Retry-After": "2" }, json: status() });
    });
    await context.route(receipt, r => denied
      ? r.fulfill({ status: 403, json: forbidden }) : r.fulfill({ json: status() }));
    await context.route(receipt + "/cancel", r => {
      if (outcome === "lost cancel") {
        state = "expired";
        return r.abort();
      }
      state = "running";
      return r.fulfill({ status: 409, json: conflict });
    });
    const url = "/workspace?thread=" + thread.id;
    const cancel = page.getByRole("button", { name: "Отменить запрос" });
    const send = page.getByRole("button", { name: "Отправить", exact: true });
    await page.goto(url);
    await page.getByLabel("Сообщение для AI").fill(started.user_message.text);
    await send.dblclick();
    await expect(cancel).toBeVisible();
    await expect(send).toBeDisabled();
    await expect(page.getByText("Отправить тот же запрос")).toHaveCount(0);
    if (outcome === "sign in again") {
      await page.route("**/api/v2/me", r => r.fulfill({ status: 401, json: expiredSession }));
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(page).toHaveURL(/login\?session=ended/);
      await page.unroute("**/api/v2/me");
      await page.goto(url);
      await expect(cancel).toBeVisible();
      await expect(send).toBeDisabled();
    } else if (outcome === "access revoked") {
      denied = true;
      await expect(page.getByText("Диалог не найден")).toBeVisible({ timeout: 8000 });
      await expect(page.getByText(started.user_message.text)).toHaveCount(0);
      await expect(send).toHaveCount(0);
    } else {
      page.once("dialog", dialog => dialog.accept());
      await cancel.click();
      await expect(page.locator(outcome === "lost cancel" ? '[data-state="expired"]' : '[data-state="running"]')).toBeVisible();
      await expect(cancel).toHaveCount(0);
      await expect(send).toBeDisabled();
    }
    expect(writes).toEqual(outcome === "lost cancel" || outcome === "claim race" ? ["messages", "cancel"] : ["messages"]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test("a peer already composing cannot regenerate after an unknown provider outcome", async ({ context, page }) => {
  const saved = { ...thread, id: ambiguous.thread_id };
  const path = "**/api/v2/threads/" + saved.id;
  const peer = await context.newPage();
  let posts = 0;
  let key = "";
  const result = () => ({
    ...ambiguous, next_action: "none",
    user_message: { ...ambiguous.user_message, request_key: key, state_reason: "provider_spend_unknown" },
  });
  await context.route("**/api/v2/projects/" + project.id + "/threads", route =>
    route.fulfill({ json: { schema_version: me.schema_version, items: [saved], next_cursor: null } }));
  await context.route(path, route => route.fulfill({ json: saved }));
  await context.route(path + "/requests/*", route => route.fulfill({ json: result() }));
  await context.route(path + "/messages", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: {
      schema_version: me.schema_version, thread: saved, items: [], prev_before_seq: null,
    } });
    posts++;
    key = route.request().postDataJSON().request_key;
    return route.fulfill({ json: result() });
  });
  for (const tab of [page, peer]) {
    await tab.goto("/workspace?thread=" + saved.id);
    await tab.getByLabel("Сообщение для AI").fill(ambiguous.user_message.text);
    await expect(tab.getByRole("button", { name: "Отправить", exact: true })).toBeEnabled();
  }
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.getByText("Исход неизвестен", { exact: true })).toBeVisible();
  await expect(peer.getByRole("button", { name: "Отправить", exact: true })).toBeDisabled();
  await peer.getByRole("button", { name: "Проверить статус" }).click();
  await expect(peer.getByText("Исход неизвестен", { exact: true })).toBeVisible();
  await expect(peer.getByRole("button", { name: /Начать новый запрос/ })).toHaveCount(0);
  await expect(peer.locator("body")).not.toContainText(key);
  await expect(peer.locator("body")).not.toContainText("provider_spend_unknown");
  expect(posts).toBe(1);
});
