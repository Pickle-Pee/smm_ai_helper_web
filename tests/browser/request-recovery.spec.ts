import { expect, test } from "@playwright/test";
import me from "../../docs/api/fixtures/responses/me.200.json";
import orgs from "../../docs/api/fixtures/responses/orgs.200.json";

import project from "../../docs/api/fixtures/responses/project.200.json";

import thread from "../../docs/api/fixtures/responses/thread-created.201.json";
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
