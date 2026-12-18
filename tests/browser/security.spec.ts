import { expect, test } from "@playwright/test";
import invalidProof from "../../docs/api/fixtures/errors/login-token-invalid.401.json";
import me from "../../docs/api/fixtures/responses/me.200.json";
import orgs from "../../docs/api/fixtures/responses/orgs.200.json";

test("production renders a fresh script nonce and keeps static assets cacheable", async ({ page, request }) => {
  const policies = [];
  for (const path of ["/login", "/auth/telegram", "/register", "/forgot-password", "/verify-email", "/reset-password", "/link", "/attach-email/confirm"]) {
    const response = await request.get(path);
    expect(response.ok(), path).toBe(true);
    expect(response.headers()["referrer-policy"], path).toBe("no-referrer");
    expect(response.headers()["cache-control"], path).toContain("no-store");
    const policy = response.headers()["content-security-policy"];
    const script = policy.split(";").find((rule) => rule.trimStart().startsWith("script-src "));
    expect(script, path).toMatch(/'nonce-[A-Za-z0-9+/=]+'/);
    expect(script, path).not.toMatch(/unsafe-inline|unsafe-eval/);
    policies.push(policy);
  }
  expect(new Set(policies).size).toBe(policies.length);

  const response = await page.goto("/login");
  const nonce = (await response!.headerValue("content-security-policy"))!.match(/'nonce-([^']+)'/)![1];
  const scripts = await page.locator("script").evaluateAll((nodes) =>
    nodes.map((node) => ({ inline: !(node as HTMLScriptElement).src, nonce: (node as HTMLScriptElement).nonce })));
  const inlineScripts = scripts.filter((script) => script.inline);
  expect(inlineScripts.length).toBeGreaterThan(0);
  expect(inlineScripts.every((script) => script.nonce === nonce)).toBe(true);

  const src = await page.locator("script[src^='/_next/static/']").first().getAttribute("src");
  const asset = await request.get(src!);
  expect(asset.ok()).toBe(true);
  expect(asset.headers()["cache-control"]).toContain("immutable");
});

test("cabinet redirects before rendering and waits for a verified principal", async ({ baseURL, context, page, request }) => {
  const denied = await request.get("/documents", { maxRedirects: 0 });
  expect(denied.status()).toBe(307);
  expect(denied.headers().location).toBe("/login");
  expect(denied.headers()["cache-control"]).toContain("no-store");

  await context.addCookies([{ name: "__Host-brenvio_session", value: "test-session-marker", domain: new URL(baseURL!).hostname, path: "/", secure: true, httpOnly: true }]);
  await page.route("**/api/v2/me", (route) => route.fulfill({ json: { ...me, features: { ...me.features, documents: true } } }));
  await page.route("**/api/v2/orgs", (route) => route.fulfill({ json: orgs }));
  await page.route(/\/api\/v2\/orgs\/[^/]+\/projects(?:\?|$)/, (route) => route.fulfill({ json: { schema_version: "web_api.v2", items: [] } }));
  const response = await page.goto("/documents");
  expect(response?.status()).toBe(200);
  expect(await response?.headerValue("cache-control")).toContain("no-store");
  expect(await response?.text()).not.toContain(me.user.display_name);
  await expect(page.getByRole("heading", { name: "Документы", exact: true })).toBeVisible();
});

test("verification clears the fragment and offers explicit recovery after a rejected proof", async ({ page }) => {
  const violations: string[] = [];
  page.on("console", (event) => {
    if (event.type() === "error" && /content security policy/i.test(event.text())) violations.push(event.text());
  });
  let attempts = 0;
  let resends = 0;
  await page.route("**/api/v2/auth/email/verify", async (route) => {
    attempts++;
    expect(route.request().method()).toBe("POST");
    await route.fulfill({ status: 401, json: invalidProof });
  });
  await page.route("**/api/v2/auth/email/resend-verification", async (route) => {
    resends++;
    await route.fulfill({ status: 202, json: { schema_version: "web_api.v2", accepted: true } });
  });

  await page.goto("/verify-email#t=" + "a".repeat(43));
  await expect(page.getByLabel(/^Пароль/)).toBeVisible();
  await expect(page).toHaveURL(/\/verify-email$/);
  await page.getByLabel(/^Пароль/).fill("Synthetic browser password");
  await page.getByRole("button", { name: "Подтвердить почту" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Запросите новое письмо" })).toBeVisible();
  await expect(page.getByLabel(/^Пароль/)).toHaveCount(0);
  expect(attempts).toBe(1);
  expect(resends).toBe(0);
  await page.getByRole("link", { name: "Запросить новое письмо в этом браузере" }).click();
  await page.getByLabel("Имя").fill("Тест");
  await page.getByLabel("Email").fill("synthetic@example.test");
  await page.getByLabel(/^Пароль/).fill("Synthetic browser password");
  await page.getByRole("button", { name: "Запросить письмо ещё раз" }).click();
  await expect(page.getByRole("status")).toContainText("Если для этого адреса доступна регистрация");
  expect(resends).toBe(1);
  expect(violations).toEqual([]);
});

test("signing out clears private UI and tab-scoped drafts in both cabinet tabs", async ({ baseURL, context, page }) => {
  await context.addCookies([{
    name: "__Host-brenvio_session", value: "test-session-marker",
    domain: new URL(baseURL!).hostname, path: "/", secure: true, httpOnly: true,
  }]);
  await context.route("**/api/v2/me", (route) => route.fulfill({ json: me }));
  await context.route("**/api/v2/orgs", (route) => route.fulfill({ json: orgs }));
  await context.route(/\/api\/v2\/orgs\/[^/]+\/(?:projects|usage)(?:\?|$)/, (route) =>
    route.fulfill({ json: { schema_version: "web_api.v2", items: [] } }));
  await context.route("**/api/v2/auth/csrf", (route) =>
    route.fulfill({ json: { schema_version: "web_api.v2", csrf_token: "c".repeat(43) } }));
  await context.route("**/api/v2/auth/logout", (route) =>
    route.fulfill({ status: 204, headers: { "Set-Cookie": "__Host-brenvio_session=; Path=/; Max-Age=0; Secure; HttpOnly" } }));

  const second = await context.newPage();
  const draftKey = "brenvio:document-draft:" + me.user.id + ":org:project:document";
  for (const tab of [page, second]) {
    await tab.goto("/settings");
    await expect(tab.getByRole("button", { name: "Выйти из аккаунта" })).toBeVisible();
    await tab.evaluate((key) => sessionStorage.setItem(key, "Synthetic tab draft"), draftKey);
  }

  await page.getByRole("button", { name: "Выйти из аккаунта" }).click();
  for (const tab of [page, second]) {
    await expect(tab).toHaveURL(/\/login$/);
    expect(await tab.evaluate((key) => sessionStorage.getItem(key), draftKey)).toBeNull();
    await expect(tab.getByRole("button", { name: "Выйти из аккаунта" })).toHaveCount(0);
  }
});

test("auth password fields clear on a completed rejected submission and when the page is left", async ({ page }) => {
  await page.route("**/api/v2/auth/email/login", (route) =>
    route.fulfill({ status: 401, json: { ...invalidProof, code: "unauthenticated" } }));
  await page.goto("/login");
  const password = page.getByLabel(/^Пароль/);
  await expect(password).toHaveAttribute("autocomplete", "current-password");
  await page.getByLabel("Email").fill("synthetic@example.test");
  await password.fill("Synthetic browser password");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Проверьте email и пароль" })).toBeVisible();
  await expect(password).toHaveValue("");
  await password.fill("Synthetic retry password");
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
  await expect(password).toHaveValue("");
});

test("revoked cabinet session returns to sign-in with a safe notice", async ({ baseURL, context, page }) => {
  await context.addCookies([{
    name: "__Host-brenvio_session", value: "test-session-marker",
    domain: new URL(baseURL!).hostname, path: "/", secure: true, httpOnly: true,
  }]);
  let revoked = false;
  await context.route("**/api/v2/me", (route) => revoked
    ? route.fulfill({ status: 401, json: { ...invalidProof, code: "unauthenticated" } })
    : route.fulfill({ json: me }));
  await context.route("**/api/v2/orgs", (route) => route.fulfill({ json: orgs }));
  await context.route(/\/api\/v2\/orgs\/[^/]+\/(?:projects|usage)(?:\?|$)/, (route) =>
    route.fulfill({ json: { schema_version: "web_api.v2", items: [] } }));
  await page.goto("/settings");
  await expect(page.getByRole("button", { name: "Выйти из аккаунта" })).toBeVisible();

  revoked = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page).toHaveURL(/\/login\?session=ended$/);
  await expect(page.getByText("Сессия завершилась. Войдите снова.")).toBeVisible();
  await expect(page.getByText(me.user.display_name)).toHaveCount(0);
});

test("session settings paginate and revoke only after an explicit confirmation", async ({ baseURL, context, page }) => {
  await context.addCookies([{
    name: "__Host-brenvio_session", value: "test-session-marker",
    domain: new URL(baseURL!).hostname, path: "/", secure: true, httpOnly: true,
  }]);
  await context.route("**/api/v2/me", (route) => route.fulfill({ json: me }));
  await context.route("**/api/v2/orgs", (route) => route.fulfill({ json: orgs }));
  await context.route(/\/api\/v2\/orgs\/[^/]+\/(?:projects|usage)(?:\?|$)/, (route) =>
    route.fulfill({ json: { schema_version: "web_api.v2", items: [] } }));
  const token = "c".repeat(43);
  await context.route("**/api/v2/auth/csrf", (route) =>
    route.fulfill({ json: { schema_version: "web_api.v2", csrf_token: token } }));
  const active = { ...me.session, id: "9007199254740993", proof_method: "email", is_current: true };
  const other = { ...active, id: "9007199254740992", proof_method: "telegram", is_current: false };
  let revoked = false;
  await context.route(/\/api\/v2\/auth\/sessions(?:\?|$)/, (route) => {
    const next = new URL(route.request().url()).searchParams.get("before_id");
    return route.fulfill({ json: {
      schema_version: "web_api.v2",
      items: next === active.id ? [other] : [active],
      next_before_id: next || revoked ? null : active.id,
    } });
  });
  await context.route("**/api/v2/auth/sessions/" + other.id, async (route) => {
    expect(route.request().method()).toBe("DELETE");
    expect(route.request().headers()["x-csrf-token"]).toBe(token);
    revoked = true;
    await route.fulfill({ status: 204 });
  });
  await context.route("**/api/v2/auth/sessions/revoke-all", (route) =>
    route.fulfill({ status: 204, headers: { "Set-Cookie": "__Host-brenvio_session=; Path=/; Max-Age=0; Secure; HttpOnly" } }));

  await page.goto("/settings");
  const sessions = page.getByRole("region", { name: "Активные сессии" });
  await expect(sessions.getByText("Текущая сессия")).toBeVisible();
  await sessions.getByRole("button", { name: "Следующая страница" }).click();
  await expect(sessions.getByText("Вход через Telegram")).toBeVisible();
  await sessions.getByRole("button", { name: "Завершить", exact: true }).click();
  expect(revoked).toBe(false);
  await page.getByRole("dialog").getByRole("button", { name: "Подтвердить" }).click();
  await expect(sessions.getByText("Сессия завершена.")).toBeVisible();
  await expect(sessions.getByText("Текущая сессия")).toBeVisible();

  await sessions.getByRole("button", { name: "Завершить все сессии" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Подтвердить" }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test("privacy export pages download using the server cursor and deletion requires confirmation", async ({ baseURL, context, page }) => {
  await context.addCookies([{
    name: "__Host-brenvio_session", value: "test-session-marker",
    domain: new URL(baseURL!).hostname, path: "/", secure: true, httpOnly: true,
  }]);
  await context.route("**/api/v2/me", (route) => route.fulfill({ json: me }));
  await context.route("**/api/v2/orgs", (route) => route.fulfill({ json: orgs }));
  await context.route(/\/api\/v2\/orgs\/[^/]+\/(?:projects|usage)(?:\?|$)/, (route) =>
    route.fulfill({ json: { schema_version: "web_api.v2", items: [] } }));
  const token = "c".repeat(43);
  await context.route("**/api/v2/auth/csrf", (route) =>
    route.fulfill({ json: { schema_version: "web_api.v2", csrf_token: token } }));

  const cursor = "54095720-a87b-47b6-a354-64d355ee35ae";
  const cursors: Array<string | null> = [];
  let fresh = false;
  await context.route(/\/api\/v2\/me\/privacy\/export(?:\?|$)/, async (route) => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get("section")).toBe("projects");
    if (!fresh) {
      await route.fulfill({ status: 403, json: { ...invalidProof, code: "fresh_auth_required" } });
      return;
    }
    const after = url.searchParams.get("after");
    cursors.push(after);
    await route.fulfill({
      headers: { "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="brenvio-projects.json"' },
      json: { schema_version: "web_api.v2", section: "projects", items: [{ title: "Synthetic record" }], next_after: after ? null : cursor },
    });
  });
  let erasures = 0;
  await context.route("**/api/v2/me/privacy/erase", async (route) => {
    erasures++;
    expect(route.request().method()).toBe("POST");
    expect(route.request().headers()["x-csrf-token"]).toBe(token);
    expect(route.request().postDataJSON()).toEqual({ confirm: true });
    if (erasures === 1) {
      await route.fulfill({ status: 409, json: { ...invalidProof, code: "privacy_scope_requires_review" } });
      return;
    }
    await route.fulfill({ status: 204, headers: { "Set-Cookie": "__Host-brenvio_session=; Path=/; Max-Age=0; Secure; HttpOnly" } });
  });

  await page.goto("/settings");
  const privacy = page.getByRole("region", { name: "Персональные данные" });
  await privacy.getByLabel("Раздел экспорта").selectOption("projects");
  await privacy.getByRole("button", { name: "Скачать данные" }).click();
  await expect(privacy.getByRole("alert")).toContainText("нужен недавний вход");
  fresh = true;
  const first = page.waitForEvent("download");
  await privacy.getByRole("button", { name: "Скачать данные" }).click();
  expect((await first).suggestedFilename()).toBe("brenvio-projects.json");
  const next = page.waitForEvent("download");
  await privacy.getByRole("button", { name: "Скачать следующую часть" }).click();
  expect((await next).suggestedFilename()).toBe("brenvio-projects.json");
  expect(cursors).toEqual([null, cursor]);
  await expect(privacy.getByRole("status")).toContainText("Экспорт раздела завершён");

  const draftKey = "brenvio:document-draft:" + me.user.id + ":org:project:document";
  await page.evaluate((key) => sessionStorage.setItem(key, "Synthetic pending draft"), draftKey);
  await privacy.getByRole("button", { name: "Удалить аккаунт", exact: true }).click();
  expect(erasures).toBe(0);
  await page.getByRole("dialog").getByRole("button", { name: "Подтвердить удаление" }).click();
  await expect(privacy.getByRole("alert")).toContainText("требует отдельной проверки");
  expect(await page.evaluate((key) => sessionStorage.getItem(key), draftKey)).toBe("Synthetic pending draft");
  await privacy.getByRole("button", { name: "Удалить аккаунт", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Подтвердить удаление" }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), draftKey)).toBeNull();
});
