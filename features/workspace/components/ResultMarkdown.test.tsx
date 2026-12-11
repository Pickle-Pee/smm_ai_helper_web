// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { fixtures } from "@/lib/api/v2/fixtures";
import { presentAssistantMessage, presentSnapshot } from "@/lib/api/v2/presenters";
import { ResultBlockView } from "./ResultCard";

afterEach(cleanup);

describe("Workspace result content", () => {

  it.each(["current reply", "saved history"])("renders the accepted strategy deliverables in %s", (source) => {
    const message = fixtures.responses.messageStrategyCompleted().assistant_message;
    if (message?.result?.result_kind !== "RUN") throw new Error("Expected a run fixture");
    const snapshot = message.result;
    const payload = snapshot.presentation.payload;
    if (!payload.strategy) throw new Error("Expected a strategy");
    const weeks = Array.from({ length: 12 }, (_, i) => "Неделя " + (i + 1) + " — план работ");
    payload.strategy.roadmap.items = weeks;
    payload.strategy.funnel_report = ["Стоимость состоявшегося визита — 800 ₽."];
    payload.details = [
      {
        kind: "market_analysis",
        findings: [{ topic: "market", text: "Подтверждённое наблюдение", kind: "OBSERVATION", confidence: "HIGH" }],
      },
      {
        kind: "post",
        headline: "Запись открыта",
        body: '**Читайте условия.**\n\n<iframe src="https://example.test"></iframe>\n\n' +
          "![Обложка](https://example.test/cover) [Ссылка](http://example.test/)",
        cta: "Напишите нам.",
      },
    ];

    const view = source === "current reply" ? presentAssistantMessage(message) : presentSnapshot(snapshot);
    if (view.status !== "available") throw new Error("Expected an available result");
    const { container } = render(<>{view.blocks.map((block, index) => <ResultBlockView key={index} block={block} />)}</>);

    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(expect.arrayContaining(weeks));
    expect(screen.getByRole("heading", { name: "Фактическая воронка" })).toBeDefined();
    expect(screen.getByText("Стоимость состоявшегося визита — 800 ₽.")).toBeDefined();
    expect(screen.getByRole("cell", { name: "Подтверждённое наблюдение" })).toBeDefined();
    expect(screen.getByRole("heading", { name: "Запись открыта" })).toBeDefined();
    expect(screen.getByText("Читайте условия.").tagName).toBe("STRONG");
    expect(screen.getByText("Призыв к действию: Напишите нам.")).toBeDefined();
    expect(container.querySelector("iframe, img")).toBeNull();
    expect(screen.getByText("Ссылка").closest("a")).toBeNull();
  });
  it("renders plain text, headings, lists, and Markdown tables", () => {
    render(<ResultBlockView block={{ type: "markdown", text: [
      "# План", "", "Готово.", "", "1. Проверить данные", "2. Опубликовать", "",
      "| Метрика | Цель |", "| --- | --- |", "| Лиды | 12 |",
    ].join("\n") }} />);

    expect(screen.getByRole("heading", { name: "План" })).toBeDefined();
    expect(screen.getByText("Готово.")).toBeDefined();
    expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(2);
    expect(within(screen.getByRole("table")).getByRole("cell", { name: "12" })).toBeDefined();
  });

  it("drops raw HTML and inline images and only links to HTTPS URLs without credentials", () => {
    const { container } = render(<ResultBlockView block={{ type: "markdown", text: [
      '<iframe src="https://example.test"></iframe>', "",
      "![image](https://example.test/image)", "",
      "[Источник](https://example.test/research) [Небезопасный URL](javascript:void%280%29) " +
      "[Внутренний путь](/api/v2/messages/one/result) [URL с паролем](https://user:pass@example.test/)",
    ].join("\n") }} />);

    expect(container.querySelector("iframe, img")).toBeNull();
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Источник" }).getAttribute("rel")).toBe("noopener noreferrer");
    expect(container.textContent).toContain("Небезопасный URL");
    expect(container.textContent).toContain("Внутренний путь");
    expect(container.textContent).toContain("URL с паролем");
  });

  it("uses the same URL rules when rendering structured evidence sources", () => {
    render(<ResultBlockView block={{ type: "sources", items: [
      { label: "Обзор", url: "https://example.test/review" },
      { label: "Интервью", url: null },
      { label: "Файл", url: "data:text/html,test" },
    ] }} />);

    expect(screen.getByRole("link", { name: "Обзор" }).getAttribute("href")).toBe("https://example.test/review");
    expect(screen.getByText("Интервью").closest("a")).toBeNull();
    expect(screen.getByText("Файл").closest("a")).toBeNull();
  });

  it("uses the authenticated artifact path for image results", () => {
    const messageId = "55a62753-5145-5087-b4b9-a620d5442cd0";
    const artifactId = "a".repeat(32);
    render(<ResultBlockView block={{ type: "image_artifacts", messageId, artifactIds: [artifactId, "../other"] }} />);
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Открыть изображение 1" }).getAttribute("href"))
      .toBe(`/api/v2/messages/${messageId}/artifacts/${artifactId}`);
  });
});

it("shows large model outputs as bounded plain text", () => {
  const text = "[Источник](https://example.test/)\n" + "д".repeat(210_000);
  const { container } = render(<ResultBlockView block={{ type: "markdown", text }} />);
  expect(screen.getByText("Показано начало", { exact: false })).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
  expect(container.querySelector("pre")?.textContent?.length).toBe(200_000);
});
