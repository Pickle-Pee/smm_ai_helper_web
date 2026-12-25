// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fixtures } from "@/lib/api/v2/fixtures";
import { presentAssistantMessage } from "@/lib/api/v2/presenters";
import { DocumentMarkdown } from "./DocumentEditor";
import { documentFieldsFromResult, type AvailableResult } from "./resultMarkdown";

describe("document Markdown", () => {
  it("shows a failed strategy warning once and never imports the warning as a document", () => {
    const message = fixtures.responses.messageRunFailed().assistant_message;
    if (!message) throw new Error("Missing failed run");
    const result = presentAssistantMessage(message);
    if (result.status !== "available") throw new Error("Expected the saved failure");
    expect(documentFieldsFromResult(result)).toBeUndefined();
    expect(result.summary).toBe("");
    expect(result.blocks).toContainEqual({ type: "callout", tone: "warning", text: "Результат получить не удалось." });
  });

  it("renders Cyrillic, headings, links, lists and tables without executable HTML or image fetches", () => {
    const markdown = [
      "## Маркетинг", "", "1. План", "", "| Шаг | Итог |", "| --- | --- |", "| Один | Готов |", "",
      "[Допустимо](https://example.test/) [Опасно](javascript:alert%281%29) [Чужой URL](/api/v2/me)",
      "", "![Пиксель](https://example.test/pixel.png)", "",
      "<script>alert(1)</script><img src=\"/secret\" onerror=\"alert(1)\">",
    ].join("\n");
    const { container } = render(<DocumentMarkdown markdown={markdown} />);
    expect(screen.getByRole("heading", { name: "Маркетинг" })).toBeTruthy();
    expect(screen.getByRole("listitem").textContent).toBe("План");
    expect(screen.getByRole("table").textContent).toContain("Готов");
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["https://example.test/"]);
    expect(container.querySelector("script, img, iframe, [onerror]")).toBeNull();
  });

  it("preserves formatting in structured result conversions and only imports persisted text kinds", () => {
    const result = {
      kind: "RUN", title: "Стратегия", summary: "Привлечение клиентов",
      blocks: [
        { type: "heading", text: "Действия" },
        { type: "list", items: ["Опрос", "Тест"], ordered: true },
        { type: "table", columns: ["Канал", "Расход"], rows: [["A | B", "10 ₽"]] },
      ],
    } as AvailableResult;
    const fields = documentFieldsFromResult(result);
    expect(fields?.title).toBe("Стратегия");
    expect(fields?.markdown).toContain("## Действия\n\n1. Опрос\n2. Тест");
    expect(fields?.markdown).toContain("| A \\| B | 10 ₽ |");
    expect(documentFieldsFromResult({ ...result, kind: "IMAGE" })).toBeUndefined();
    expect(documentFieldsFromResult({ ...result, kind: "CHAT_REPLY", summary: "", blocks: [{ type: "markdown", text: "**Ответ**" }] }))
      .toEqual({ title: "Стратегия", markdown: "**Ответ**" });
  });
});

it("shows documents with many lines without asking the Markdown parser to build a large tree", () => {
  const markdown = "## Этап\n\n".repeat(400);
  const { container } = render(<DocumentMarkdown markdown={markdown} />);
  expect(screen.getByText("Текст показан без форматирования из-за объёма.")).toBeTruthy();
  expect(container.querySelector("pre")?.textContent).toBe(markdown);
});

it("keeps literal calendar lines inside their original step when creating a document", () => {
  const item = "Неделя 1\n===\nДень 5\n1) бюджет &copy;\n2) https://coffee.test/?id=123";
  const result = {
    kind: "RUN", title: "Стратегия", summary: "",
    blocks: [{ type: "list", items: [item], roadmap: true }],
  } as AvailableResult;
  const { container } = render(<DocumentMarkdown markdown={documentFieldsFromResult(result)!.markdown} />);
  expect(container.querySelector("h1, ol")).toBeNull();
  expect(container.querySelectorAll("li")).toHaveLength(1);
  expect(container.querySelectorAll("br")).toHaveLength(4);
  expect(container.textContent?.replace(/\n/g, "")).toBe(item.replace(/\n/g, ""));
  expect(container.querySelector("a")?.getAttribute("href")).toBe("https://coffee.test/?id=123");
});
