import { expect, test } from "@playwright/test";
import me from "../../docs/api/fixtures/responses/me.200.json";
import orgs from "../../docs/api/fixtures/responses/orgs.200.json";

test.beforeEach(async ({ baseURL, context }) => {
  await context.addCookies([{ name: "__Host-brenvio_session", value: "test-session-marker",
    domain: new URL(baseURL!).hostname, path: "/", secure: true, httpOnly: true }]);
  await context.route("**/api/v2/me", route => route.fulfill({ json: {
    ...me, identities: [{ provider: "email", linked_at: me.user.created_at }],
    features: { ...me.features, documents: true, web_chat: true, email_login: true },
  } }));
  await context.route("**/api/v2/orgs", route => route.fulfill({ json: orgs }));
  await context.route(/\/api\/v2\/orgs\/[^/]+\/(?:projects|usage)(?:\?|$)/, route =>
    route.fulfill({ json: { schema_version: "web_api.v2", items: [] } }));
  await context.route("**/api/v2/auth/csrf", route =>
    route.fulfill({ json: { schema_version: "web_api.v2", csrf_token: "c".repeat(43) } }));
});

test("UAT-BUG-010 change of password refreshes both tabs from the first page", async ({ context, page }) => {
  const active = { ...me.session, id: "100", proof_method: "email", is_current: true };
  const old = { ...active, id: "99", proof_method: "telegram", is_current: false };
  let changed = false;
  await context.route(/\/api\/v2\/auth\/sessions(?:\?|$)/, route => {
    const next = new URL(route.request().url()).searchParams.has("before_id");
    return route.fulfill({ json: { schema_version: "web_api.v2",
      items: next ? [old] : [active], next_before_id: next || changed ? null : active.id } });
  });
  await context.route("**/api/v2/auth/email/change-password", route => {
    expect(route.request().headers()["x-csrf-token"]).toBe("c".repeat(43));
    changed = true;
    return route.fulfill({ json: { schema_version: "web_api.v2", me, csrf_token: "r".repeat(43) } });
  });
  const second = await context.newPage();
  for (const tab of [second, page]) {
    await tab.goto("/settings");
    await tab.getByRole("button", { name: "Следующая страница" }).click();
    await expect(tab.getByText("Вход через Telegram", { exact: true })).toBeVisible();
  }
  await page.getByLabel(/^Текущий пароль/).first().fill("previous password for tests");
  await page.getByLabel(/^Новый пароль/).fill("replacement password for tests");
  await page.getByRole("button", { name: "Показать текущий пароль" }).first().click();
  await expect(page.locator("input[name=current_password]")).toHaveAttribute("type", "text");
  await expect(page.locator("input[name=new_password]")).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Показать новый пароль" }).click();
  await expect(page.locator("input[name=current_password]")).toHaveAttribute("type", "password");
  await expect(page.locator("input[name=new_password]")).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Изменить пароль" }).click();
  await expect(page.getByText(/Пароль изменён/)).toBeVisible();
  for (const tab of [page, second]) {
    await expect(tab.getByText("Текущая сессия")).toBeVisible();
    await expect(tab.getByText("Вход через Telegram", { exact: true })).toHaveCount(0);
    await expect(tab.getByText("Следующая страница")).toHaveCount(0);
  }
});
