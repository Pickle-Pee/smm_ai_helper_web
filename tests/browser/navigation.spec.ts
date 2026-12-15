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

test("UAT-BUG-017 cabinet links retain their names and keyboard order at every breakpoint", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("button", { name: "Изменить пароль" })).toBeVisible();
  for (const width of [768, 820, 960, 1023, 1024, 1280, 1920, 320, 375, 390, 767]) {
    await page.setViewportSize({ width, height: 800 });
    const mobile = width < 768;
    const menu = mobile ? page.getByRole("navigation", { name: "Разделы" }) : page.getByRole("complementary", { name: "Основная навигация" });
    const paths = ["/", "/workspace", "/projects", "/documents", "/settings"];
    const names = mobile ? ["Обзор", "AI", "Проекты", "Файлы", "Настройки"]
      : ["Обзор", "AI Workspace", "Проекты", "Документы", "Настройки"];
    for (const [i, name] of names.entries()) {
      const link = menu.locator('a[href="' + paths[i] + '"]').last();
      await expect(link, String(width)).toHaveAccessibleName(name);
      if (!i) await link.focus();
      else await page.keyboard.press("Tab");
      await expect(link).toBeFocused();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth), String(width)).toBeLessThanOrEqual(width);
  }
});
