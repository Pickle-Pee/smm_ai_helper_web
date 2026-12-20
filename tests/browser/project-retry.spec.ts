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

for (const committed of [false, true]) {
  test("reload keeps the creation key after loss " + (committed ? "after" : "before") + " commit", async ({ page }) => {
    const writes: { key: string; body: string | null }[] = [];
    const created = new Set<string>();
    await page.route(/\/api\/v2\/orgs\/[^/]+\/projects(?:\?|$)/, route => {
      const req = route.request();
      if (req.method() !== "POST") return route.fallback();
      const key = req.headers()["idempotency-key"];
      writes.push({ key, body: req.postData() });
      const replay = created.has(key);
      if (committed || writes.length > 1) created.add(key);
      if (writes.length === 1) return route.abort();
      return route.fulfill({ json: project, status: replay ? 200 : 201 });
    });
    const create = page.getByRole("button", { name: "Новый проект", exact: true });
    const name = page.getByLabel(/^Название проекта/);
    await page.goto("/projects");
    await create.click();
    await name.fill("Студия");
    await page.getByLabel("Продукт").fill("Дизайн");
    await page.getByRole("button", { name: "Создать проект" }).dblclick();
    await expect(page.getByText(/Ответ потерян/)).toBeVisible();
    await page.reload();
    await create.click();
    await expect(name).toHaveValue("Студия");
    await expect(page.getByLabel("Продукт")).toHaveValue("Дизайн");
    expect(writes).toHaveLength(1);
    expect(writes[0].key).toBeTruthy();
    await page.getByRole("button", { name: "Повторить создание" }).click();
    await page.waitForURL("**/projects/" + project.id);
    expect(writes).toEqual([writes[0], writes[0]]);
    expect(created.size).toBe(1);

    await page.goto("/projects");
    await create.click();
    await name.fill("Студия");
    await page.getByRole("button", { name: "Создать проект" }).click();
    await page.waitForURL("**/projects/" + project.id);
    expect(created.size).toBe(2);
  });
}
