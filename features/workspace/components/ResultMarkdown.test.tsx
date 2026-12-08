// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ResultBlockView } from "./ResultCard";

afterEach(cleanup);

describe("Workspace result content", () => {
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
