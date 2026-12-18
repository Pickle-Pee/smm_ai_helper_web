import { expect, test } from "@playwright/test";
import me from "../../docs/api/fixtures/responses/me.200.json";
import orgs from "../../docs/api/fixtures/responses/orgs.200.json";

import project from "../../docs/api/fixtures/responses/project.200.json";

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

test("UAT-BUG-003 restore shows progress, replaces the editor and refreshes history once", async ({ page }) => {
  const id = "550e8400-e29b-41d4-a716-446655440000";
  const path = "**/api/v2/documents/" + id;
  let doc = { schema_version: "web_api.v2", id, project_id: project.id, org_id: project.org_id,
    title: "Текущий", markdown: "До", version: 3, can_edit: true, created_at: me.user.created_at,
    updated_at: me.user.created_at, created_by: 42, source_result_id: null, source_payload_sha256: null };
  const old = { ...doc, version: 2, restored_from: null, title: "Старый", markdown: "После" };
  let posts = 0;
  let finish!: () => void;
  const paused = new Promise<void>(resolve => { finish = resolve; });
  await page.route(/\/api\/v2\/projects\/[^/]+\/documents(?:\?|$)/, route =>
    route.fulfill({ json: { schema_version: doc.schema_version, items: [doc], next_before: null } }));
  await page.route(path, route => route.fulfill({ json: doc }));
  await page.route(path + "/versions", route => route.fulfill({ json: {
    schema_version: doc.schema_version, items: [{ ...doc, restored_from: doc.version === 4 ? 2 : null }, old], next_before: null } }));
  await page.route(path + "/versions/2", route => route.fulfill({ json: old }));
  await page.route(path + "/versions/2/restore", async route => {
    posts++;
    expect(route.request().postDataJSON()).toEqual({ expected_version: 3 });
    await paused;
    doc = { ...doc, version: 4, title: old.title, markdown: old.markdown };
    await route.fulfill({ json: doc });
  });
  await page.goto("/documents?project=" + project.id + "&doc=" + id);
  const versions = page.getByRole("button", { name: "Версии", exact: true });
  await versions.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /Версия 2/ }).click();
  await dialog.getByText("Восстановить…").click();
  await dialog.getByText("Восстановить версию 2").click();
  try {
    await expect(dialog.getByText("Восстанавливаем версию…")).toBeVisible();
    await expect(dialog.getByText(/Сохраните изменения/)).toHaveCount(0);
  } finally { finish(); }
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Сохранённая версия 4")).toBeVisible();
  await expect(page.getByLabel("Содержимое Markdown")).toHaveValue("После");
  await versions.click();
  await expect(dialog.getByText("Из версии 2")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.getByText("Сохранённая версия 4")).toBeVisible();
  expect(posts).toBe(1);
});
