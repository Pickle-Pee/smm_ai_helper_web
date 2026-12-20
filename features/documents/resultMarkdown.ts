import type { ResultView } from "@/lib/api/v2/presenters";
import type { ResultBlock } from "@/lib/types";
import { validDocumentFields, type DocumentFields } from "./drafts";

export type AvailableResult = Extract<ResultView, { status: "available" }>;

function literal(value: string) {
  return value.trim().replace(/\r?\n/g, " ").replace(/[\\`*_{}\[\]<>#+.!~|\-]/g, "\\$&");
}

function link(url: string | null, label: string) {
  if (url?.startsWith("https://")) {
    try {
      const parsed = new URL(url);
      if (!parsed.username && !parsed.password) return "[" + literal(label) + "](<" + parsed.href.replace(/>/g, "%3E") + ">)";
    } catch { /* Preserve the source label if the URL is invalid. */ }
  }
  return literal(label);
}

function table(columns: string[], rows: string[][]) {
  if (!columns.length) return "";
  const row = (cells: string[]) => "| " + columns.map((_, index) => literal(cells[index] ?? "")).join(" | ") + " |";
  return [
    row(columns), "| " + columns.map(() => "---").join(" | ") + " |",
    ...rows.map(row),
  ].join("\n");
}

function markdownForBlock(block: ResultBlock): string {
  switch (block.type) {
    case "markdown": return block.text;
    case "paragraph": return literal(block.text);
    case "heading": return "## " + literal(block.text);
    case "callout": return "> " + literal(block.text);
    case "list": return block.items.map((item, index) => (block.ordered ? (index + 1) + ". " : "- ") + literal(item)).join("\n");
    case "sources": return block.items.map(({ url, label }) => "- " + link(url, label)).join("\n");
    case "metrics": return table(["Показатель", "Значение", "Примечание"], block.items.map(({ label, value, hint }) => [label, value, hint ?? ""]));
    case "stages": return block.items.map(({ title, period, points }) =>
      "### " + literal([period, title].filter(Boolean).join(" · ")) + "\n\n" + points.map((point) => "- " + literal(point)).join("\n")).join("\n\n");
    case "table": return [block.caption ? "**" + literal(block.caption) + "**" : "", table(block.columns, block.rows)].filter(Boolean).join("\n\n");
    case "checklist": return [block.title ? "### " + literal(block.title) : "", block.items.map(({ done, text }) =>
      (done ? "- [x] " : "- [ ] ") + literal(text)).join("\n")].filter(Boolean).join("\n\n");
    case "image_artifacts": return "";
  }
}

export function documentFieldsFromResult(result: AvailableResult): DocumentFields | undefined {
  if (result.failedRun) return;
  if (!["CHAT_REPLY", "RUN", "DIRECT_RESULT", "MODULE_RESULT"].includes(result.kind)) return;
  const title = [...result.title.trim()].slice(0, 200).join("") || "Результат AI Workspace";
  const blocks = result.blocks.map(markdownForBlock).filter(Boolean);
  if (result.summary && !result.blocks.some((block) => (block.type === "markdown" || block.type === "paragraph") && block.text === result.summary)) {
    blocks.unshift(literal(result.summary));
  }
  const markdown = blocks.join("\n\n");
  if (markdown.trim() && validDocumentFields({ title, markdown })) return { title, markdown };
}
