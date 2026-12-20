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

for (const width of [360, 768, 1440]) {
  test(`Tab and Shift+Tab reveal the document title and editor at ${width}px`, async ({ page }) => {
    const id = "550e8400-e29b-41d4-a716-446655440000";
    const doc = { schema_version: "web_api.v2", id, project_id: project.id, org_id: project.org_id,
      title: "QA W9 B · временный план", markdown: "До", version: 2, can_edit: true, created_at: me.user.created_at,
      updated_at: me.user.created_at, created_by: 42, source_result_id: null, source_payload_sha256: null };
    await page.route(/\/api\/v2\/projects\/[^/]+\/documents(?:\?|$)/, route =>
      route.fulfill({ json: { schema_version: doc.schema_version, items: [doc, ...[1, 2, 3].map(n => ({ ...doc, id: id.slice(0, -1) + n, title: "Документ " + n }))], next_before: null } }));
    await page.route("**/api/v2/documents/" + id, route => route.fulfill({ json: doc }));
    await page.setViewportSize({ width, height: 820 });
    await page.goto("/documents?project=" + project.id + "&doc=" + id);
    const title = page.getByLabel("Название документа");
    await expect(title).toHaveValue(doc.title);
    await page.locator('a[href="#main"]').first().focus();
    for (let i = 0; i < 40 && !await title.evaluate(el => el === document.activeElement); i++) {
      await page.keyboard.press("Tab");
    }
    for (const direction of ["forward", "back"]) {
      if (direction === "back") {
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
      }
      await expect(title).toBeFocused();
      await expect.poll(() => title.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return el.matches(":focus-visible") && [rect.top + 3, rect.bottom - 3].every(y =>
          el.contains(document.elementFromPoint(rect.x + rect.width / 2, y)));
      })).toBe(true);
    }
    const editor = page.getByLabel("Содержимое Markdown");
    for (let i = 0; i < 20 && !await editor.evaluate(el => el === document.activeElement); i++) {
      await page.keyboard.press("Tab");
    }
    await expect(editor).toBeFocused();
    await expect.poll(() => editor.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.bottom - 5));
    })).toBe(true);
  });
}
