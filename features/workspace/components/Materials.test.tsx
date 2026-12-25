// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/ui/Toast";
import { fixtures } from "@/lib/api/v2/fixtures";
import { presentAssistantMessage, presentSnapshot } from "@/lib/api/v2/presenters";
import { documentFieldsFromResult } from "@/features/documents/resultMarkdown";
import { resultToPlainText } from "../model";
import { WorkspaceResultCard } from "./WorkspaceResultCard";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ads = Array.from({ length: 5 }, (_, i) => [
  "Кофе " + (i + 1), "Чашка **кофе** " + "я".repeat(115) + i, ...(i % 2 ? ["Зайдите " + i] : []),
]);
const body = ads.map(([title, text, cta], index) =>
  "Вариант " + (index + 1) + "\nЗаголовок: " + title + "\nТекст: " + text + (cta ? "\nCTA: " + cta : "")).join("\n\n");

function publication(changes: { body?: string; headline?: string; cta?: string } = {}) {
  const message = fixtures.responses.messageModule().assistant_message;
  if (message?.result?.result_kind !== "MODULE_RESULT") throw new Error();
  const post = message.result.presentation.payload.result;
  if (post.kind !== "post") throw new Error();
  Object.assign(post, { headline: "Варианты объявлений", body, cta: "" }, changes);
  const view = presentSnapshot(message.result);
  expect(view).toEqual(presentAssistantMessage(message));
  if (view.status !== "available") throw new Error();
  return view;
}

it("copies just the selected publication, including optional CTA, and keeps ordered fields in documents", () => {
  const view = publication();
  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  render(<ToastProvider><WorkspaceResultCard view={view} fixture={false} /></ToastProvider>);
  const regions = screen.getAllByRole("region");
  expect(regions).toHaveLength(5);
  const markdown = documentFieldsFromResult(view)!.markdown;
  const copy = resultToPlainText(view);
  for (const [i, values] of ads.entries()) {
    const title = "Вариант " + (i + 1);
    const card = within(regions[i]);
    expect(card.getByRole("heading").textContent).toBe(title);
    expect(card.getAllByRole("definition").map(node => node.textContent)).toEqual(values);
    fireEvent.click(card.getByRole("button", { name: "Копировать: " + title }));
    expect(writeText).toHaveBeenNthCalledWith(i + 1, values.join("\n"));
    expect(copy).toContain(title + "\n" + values.join("\n"));
    const section = markdown.split("### ")[i + 1];
    expect(section.startsWith(title)).toBe(true);
    for (const value of values) expect(section.replaceAll("\\", "")).toContain(value);
  }
  expect(markdown).toContain("\\*\\*кофе\\*\\*");
});

it.each([
  { headline: "Архивная публикация" }, { cta: "Общий призыв" }, { body: "Исторический пост" },
  { body: body.replace("Вариант 2", "Вариант 1") }, { body: body.replace("Текст:", "Строка:") },
  { body: body + "\nВариант 6\nЗаголовок: Лишний" }, { body: body + "\n\nКомментарий" }, { body: body.split("\n\n")[0] },
])("preserves the entire historical or unrecognized post %#", changes => {
  const view = publication(changes);
  expect(view.blocks).toContainEqual({ type: "markdown", text: changes.body ?? body });
  expect(view.blocks.some(b => b.type === "material")).toBe(false);
  expect(resultToPlainText(view)).toContain(changes.cta ?? changes.headline ?? changes.body);
});

it("navigates within the selected long RUN even if another one has identical section names", () => {
  const message = fixtures.responses.messageStrategyCompleted().assistant_message!;
  const view = presentAssistantMessage(message);
  const scrollIntoView = vi.fn();
  render(<ToastProvider>{[1, 2].map(key => <WorkspaceResultCard key={key} view={view} />)}</ToastProvider>);
  const second = within(screen.getAllByRole("article")[1]);
  const roadmap = second.getByRole("heading", { name: "Дорожная карта" });
  roadmap.scrollIntoView = scrollIntoView;
  const option = second.getByRole("option", { name: "Дорожная карта" }) as HTMLOptionElement;
  fireEvent.change(second.getByRole("combobox"), { target: { value: option.value } });
  expect(document.activeElement).toBe(roadmap);
  expect(scrollIntoView).toHaveBeenCalledOnce();
});

const hypotheses = ["студентов", "родителей", "коллег"].map(segment =>
  "Позиционирование: Кафе для " + segment + "\nУТП: Место встречи для " + segment +
  "\nСегмент: Группы " + segment + "\nПочему: Условия важны для " + segment);

function strategy(items: string[], text = hypotheses.join("\n\n")) {
  const snapshot = fixtures.responses.messageStrategyCompleted().assistant_message!.result;
  if (snapshot?.result_kind !== "RUN") throw new Error();
  const payload = snapshot.presentation.payload;
  payload.strategy!.roadmap.items = items;
  payload.details = [
    { kind: "positioning", findings: [
      { topic: "category", kind: "OBSERVATION", confidence: "HIGH", text: "Кофейня" },
      { topic: "USP_directions", kind: "HYPOTHESIS", confidence: "LOW", text },
    ] },
    { kind: "post", headline: "Варианты объявлений", body, cta: "" },
  ];
  const view = presentSnapshot(snapshot);
  if (view.status !== "available") throw new Error();
  return view;
}

const calendar = [
  "Неделя 1. Понедельник / ВКонтакте / Пост / Выбор зерна / Запросить меню; Среда / Telegram / Опрос / Вкусы / Проголосовать",
  "Неделя 2. Суббота / VK / Видео / Как нас найти / Построить маршрут",
];

it("keeps all publications, USP hypotheses, supporting observations and ad copy separate in a RUN", () => {
  const view = strategy(calendar);
  expect(view.scenarioId).toBe("content-plan");
  expect(view.title).toMatch(/^Контент-план/);
  expect(documentFieldsFromResult(view)?.title).toBe(view.title);
  expect(view.blocks[0]).toEqual({ type: "heading", text: "Календарь публикаций" });
  const materials = view.blocks.filter(b => b.type === "material");
  expect(materials.map(b => b.title)).toEqual([
    "Публикация 1", "Публикация 2", "Публикация 3", "Гипотеза 1", "Гипотеза 2", "Гипотеза 3",
    "Вариант 1", "Вариант 2", "Вариант 3", "Вариант 4", "Вариант 5",
  ]);
  const copy = resultToPlainText(view);
  const markdown = documentFieldsFromResult(view)!.markdown.replaceAll("\\", "");
  for (const value of ["Кофейня", "Неделя 1. Среда", "Проголосовать", "Неделя 2. Суббота", "Как нас найти",
    "Группы родителей", "Условия важны для коллег", "низкая", "Зайдите 3"]) {
    expect(copy).toContain(value);
    expect(markdown).toContain(value);
  }
  expect(copy.match(/Место встречи для студентов/g)).toHaveLength(1);
});

it("handles compact weekly separators and preserves line breaks within the current ad", () => {
  const view = strategy(calendar.map(row => row.replaceAll(" / ", "/").replaceAll("; ", ";")));
  expect(view.blocks.filter(b => b.type === "material" && b.title.startsWith("Публикация"))).toHaveLength(3);
  const wrapped = publication({ body: body.replace("Чашка", "Кофе у окна.\nЧашка") });
  const parts = wrapped.blocks.filter(b => b.type === "material");
  expect(parts).toHaveLength(5);
  expect(parts[0].fields[1].value).toBe("Кофе у окна.\n" + ads[0][1]);
  expect(parts[1].fields[1].value).toBe(ads[1][1]);
});

it("does not promote ordinary strategy rows or incomplete positioning into material cards", () => {
  const rows = [...calendar, "Неделя 3. Проверить результат"];
  const view = strategy(rows, hypotheses[0] + "\n\nСегмент: Гости");
  expect(view.scenarioId).toBe("strategy");
  expect(view.blocks).toContainEqual({ type: "list", items: rows, roadmap: true });
  expect(view.blocks.filter(b => b.type === "material")).toHaveLength(5);
  expect(resultToPlainText(view)).toContain("Сегмент: Гости");
});
