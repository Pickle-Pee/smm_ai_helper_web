import { expect, test } from "@playwright/test";
import me from "../../docs/api/fixtures/responses/me.200.json";
import orgs from "../../docs/api/fixtures/responses/orgs.200.json";
import project from "../../docs/api/fixtures/responses/project.200.json";
import saved from "../../docs/api/fixtures/responses/thread-messages-reopen.200.json";
import direct from "../../docs/api/fixtures/responses/message-direct-result.200.json";
import moduleResult from "../../docs/api/fixtures/responses/message-clarification-completed.200.json";

for (const kind of ["observed_metrics", "market_analysis", "post"]) {
  test("BF-03 reopen " + kind + " with ordered rows and evidence", async ({ baseURL, context, page }) => {
    const id = saved.thread.id;
    const thread = { ...saved.thread, title: "Сводка" };
    const result = kind === "observed_metrics" ? direct.assistant_message.result : moduleResult.assistant_message.result;
    const body = "Вариант 1\nДля детей 3–5 лет.\n\nВариант 2\nВстреча в 19:00, формат 4:5.";
    const payload = kind === "post" ? {
      result: { kind, headline: "Объявления", body, cta: "Напишите нам." },
    } : kind === "observed_metrics" ? {
      calculation: {
        calculation_type: kind, inputs: {}, assumptions: [], table: true,
        outputs: { "Стоимость записи": "24000/40 = 600 ₽", "Конверсия": "3/10 × 100 = 30%" },
        row_order: ["Конверсия", "Стоимость записи"], formula: "целевые действия / исходное число × 100%, расходы / число действий",
      },
    } : {
      result: {
        kind, findings: [{ topic: "sample", text: "В выборке доля 30%", kind: "OBSERVATION", confidence: "LOW" }],
        sources: [{ label: "Предоставленный отрывок", url: null }], limitations: ["Только в пределах выборки."],
      },
    };
    const snapshot = {
      ...result, message_id: saved.items[1].id, request_key: saved.items[0].request_key,
      presentation: { ...result.presentation, payload: { ...result.presentation.payload, ...payload, owned_site: null } },
    };
    const items = [saved.items[0], { ...saved.items[1], result: snapshot }];
    await context.addCookies([{ name: "__Host-brenvio_session", value: "test-session-marker",
      domain: new URL(baseURL!).hostname, path: "/", secure: true, httpOnly: true }]);
    await page.route("**/api/v2/me", r => r.fulfill({ json: me }));
    await page.route("**/api/v2/orgs", r => r.fulfill({ json: orgs }));
    const list = (items: unknown[]) => ({ schema_version: me.schema_version, items, next_cursor: null });
    await page.route("**/api/v2/orgs/*/projects", r => r.fulfill({ json: list([project]) }));
    await page.route("**/api/v2/projects/*/threads", r => r.fulfill({ json: list([thread]) }));
    await page.route("**/api/v2/threads/" + id, r => r.fulfill({ json: thread }));
    await page.route("**/api/v2/threads/" + id + "/messages", r => r.fulfill({ json: { ...saved, thread, items } }));
    await page.goto("/workspace?thread=" + id);
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const card = page.getByRole("article", { name: kind === "observed_metrics" ? "Расчёт" : kind === "post" ? "Публикация" : "Анализ рынка" });
      await expect(card).toBeVisible();
      if (kind === "observed_metrics") {
        await expect(card.getByRole("rowheader")).toHaveText(["Конверсия", "Стоимость записи"]);
        await expect(card.getByRole("cell")).toHaveText(["3/10 × 100 = 30%", "24000/40 = 600 ₽"]);
      } else if (kind === "post") {
        for (const variant of body.split("\n\n")) {
          const paragraph = card.locator("p").filter({ hasText: variant.split("\n")[0] });
          expect(await paragraph.innerText()).toBe(variant);
        }
      } else {
        await expect(card.getByRole("cell", { name: "В выборке доля 30%" })).toBeVisible();
        await expect(card.getByText("Предоставленный отрывок")).toBeVisible();
        await expect(card.getByText(/Только в пределах выборки/)).toBeVisible();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (width === 320) await page.reload();
    }
  });
}
