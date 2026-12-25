// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import csrf from "@/docs/api/fixtures/responses/auth-csrf.200.json";
import explanation from "@/docs/api/fixtures/responses/mentor-explanation.200.json";
import history from "@/docs/api/fixtures/responses/mentor-history.200.json";
import answer from "@/docs/api/fixtures/responses/mentor-answer.200.json";
import rejected from "@/docs/api/fixtures/errors/mentor-answer-rejected.500.json";
import disabled from "@/docs/api/fixtures/errors/feature-disabled.403.json";
import quota from "@/docs/api/fixtures/errors/quota-exceeded.429.json";
import unknown from "@/docs/api/fixtures/errors/temporarily-unavailable.503.json";
import { WebApiV2Client } from "@/lib/api/v2/http-client";
import { createRequestKey } from "@/lib/api/v2/request-key";
import type { Schemas } from "@/lib/api/v2/types";
import { WorkspaceMentor } from "./WorkspaceMentor";
import { mentorReceipt } from "@/lib/api/v2/pending-store-idb";

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("indexedDB", new IDBFactory());
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const principal = { userId: "42", orgId: "a" };
const messageId = history.message_id;
const draft = "  Какие метрики проверить?  ";
const send = () => screen.getByRole("button", { name: "Спросить Mentor" }) as HTMLButtonElement;
const check = () => screen.getByRole("button", { name: "Проверить статус" });
const json = (body: unknown, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", ...headers },
});
type Question = Schemas["MentorQuestion"];
const success = (q: Question) => json({ ...answer, request_key: q.request_key, answer: { ...answer.answer, question: q.question } });

function setup(post: (q: Question) => Response, get = success, canAsk = true, saved = explanation) {
  const submitted: Question[] = [];
  const reads: string[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const base = `/api/v2/messages/${messageId}/mentor`;
    if (url === "/api/v2/auth/csrf") return json(csrf);
    if (url === base) return json({ ...saved, can_ask: canAsk });
    if (init.method === "GET") {
      if (url === base + "/questions") return json({ ...history, can_ask: canAsk });
      reads.push(url);
      return get(submitted[0]);
    }
    const body = JSON.parse(String(init.body)) as Question;
    submitted.push(body);
    return post(body);
  });
  const api = new WebApiV2Client({ fetch });
  const open = () => {
    render(<WorkspaceMentor api={api} messageId={messageId} principal={principal} />);
    fireEvent.click(screen.getByRole("button", { name: "Обсудить с Mentor" }));
  };
  open();
  return { fetch, submitted, reads, open };
}

async function submit() {
  const input = await screen.findByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: draft } });
  await waitFor(() => expect(send().disabled).toBe(false));
  fireEvent.click(send());
  return input;
}

describe("Workspace Mentor", () => {
  it("localizes saved service notes without rewriting authored paragraphs", async () => {
    const saved = structuredClone(explanation);
    const source = "Источник: Supplied business context; not independently verified";
    saved.explanation.sections[0].paragraphs = ["Market research was not supplied."];
    saved.explanation.sections[1].paragraphs = [source, "Комментарий: " + source];
    saved.explanation.sections[3].paragraphs = ["Гипотеза; уверенность MEDIUM: HIGH",
      "Сохранённое основание (Вывод; LOW): MEDIUM"];
    setup(success, success, true, saved);
    expect(await screen.findByText("Источник — сведения о бизнесе от пользователя. Независимой проверки не было.")).toBeTruthy();
    expect(screen.getByText("Market research was not supplied.")).toBeTruthy();
    expect(screen.getByText("Гипотеза; уверенность средняя: HIGH")).toBeTruthy();
    expect(screen.getByText("Сохранённое основание (Вывод; низкая): MEDIUM")).toBeTruthy();
    expect(screen.getByText("Комментарий: " + source)).toBeTruthy();
  });

  it("keeps a rejected draft in memory and requires a changed question and fresh key", async () => {
    const { submitted, fetch } = setup(vi.fn(success).mockImplementationOnce(() => json(rejected, 500)));
    const input = await submit();
    await screen.findByText(/не прошёл проверку/);
    expect(input.value).toBe(draft);
    expect(input.readOnly).toBe(false);
    expect(send().disabled).toBe(true);
    fireEvent.submit(input.form!);
    expect(submitted).toHaveLength(1);
    fireEvent.change(input, { target: { value: "Другой вопрос" } });
    fireEvent.click(send());
    await screen.findByText("Другой вопрос", { selector: "strong" });
    expect(submitted).toHaveLength(2);
    expect(submitted[0].request_key).not.toBe(submitted[1].request_key);
    expect(new Headers(fetch.mock.calls.find(([, init]) => init.method === "POST")![1].headers).get("X-CSRF-Token")).toBe(csrf.csrf_token);
  });

  it.each([[quota, 429], [disabled, 403]] as const)("keeps pre-admission denial editable ($code)", async (body, status) => {
    const { submitted } = setup(() => json(body, status));
    const input = await submit();
    await screen.findByText(/Вопрос не принят/);
    expect(input.value).toBe(draft);
    expect(send().disabled).toBe(false);
    expect(submitted).toHaveLength(1);
  });

  it.each([
    ["network", () => { throw new TypeError(); }],
    ["503", () => json(unknown, 503)],
    ["strategy no longer accessible", () => json({ ...rejected, code: "mentor_not_applicable" }, 409)],
    ["conflict", () => json({ ...rejected, code: "request_conflict" }, 409)],
    ["foreign 4xx", () => new Response("denied", { status: 403 })],
    ["proxy", () => new Response("unknown", { status: 500 })],
    ["wrong status", () => json(rejected, 503)],
    ["extra field", () => json({ ...rejected, retryable: false }, 500)],
    ["wrong id", () => json({ ...rejected, request_id: "bad" }, 500)],
    ["retry header", () => json(rejected, 500, { "Retry-After": "1" })],
    ["wrong key", () => json(answer)],
  ] as const)("fences %s through remount and reads only by key until proven rejection", async (_, failure) => {
    const get = vi.fn(() => json(rejected, 500))
      .mockImplementationOnce(() => json({ ...rejected, code: "not_found" }, 404))
      .mockImplementationOnce(() => json(unknown, 503));
    const { submitted, reads, open } = setup(failure, get);
    const input = await submit();
    await screen.findByText(/пока не подтверждён/);
    expect(input.readOnly).toBe(true);
    fireEvent.submit(input.form!);
    cleanup();
    open();
    await screen.findByText(/пока не подтверждён/);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
    fireEvent.click(check());
    await screen.findByText(/пока не подтверждён/);
    fireEvent.click(check());
    await screen.findByText(/не прошёл проверку/);
    expect(submitted).toHaveLength(1);
    expect(reads).toEqual(Array(3).fill(`/api/v2/messages/${messageId}/mentor/questions/${submitted[0].request_key}`));
  });

  it.each(["post", "get", "missing strategy"])("hides private discussion after access loss on %s and keeps the claim", async (step) => {
    const denied = () => step === "missing strategy" ? json({ ...rejected, code: "not_found" }, 404)
      : json({ ...rejected, code: "forbidden" }, 403);
    const { submitted } = setup(step === "get" ? () => json(unknown, 503) : denied, denied);
    await submit();
    if (step === "get") {
      await screen.findByText(/пока не подтверждён/);
      fireEvent.click(check());
    }
    await screen.findByRole("alert");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(history.history.turns[0].question)).toBeNull();
    expect(screen.queryByText(explanation.explanation.sections[0].title)).toBeNull();
    expect(await mentorReceipt({ ...principal, messageId })).toMatchObject({ state: "pending" });
    expect(submitted).toHaveLength(1);
  });

  it("does not mistake a denied GET for a pre-admission denial", async () => {
    const { submitted } = setup(() => json(unknown, 503), () => json(disabled, 403));
    const input = await submit();
    await screen.findByText(/пока не подтверждён/);
    fireEvent.click(check());
    await screen.findByText(/пока не подтверждён/);
    expect(input.readOnly).toBe(true);
    expect(send().disabled).toBe(true);
    expect(submitted).toHaveLength(1);
  });

  it("recovers a matching durable answer using one GET without resubmitting", async () => {
    const { submitted, reads } = setup(() => json(unknown, 503));
    const input = await submit();
    await screen.findByText(/пока не подтверждён/);
    fireEvent.click(check());
    await screen.findByText(draft.trim(), { selector: "strong" });
    expect(input.value).toBe("");
    expect(submitted).toHaveLength(1);
    expect(reads).toHaveLength(1);
  });

  it("allows only one concurrent claim and refuses stale writes across tabs", async () => {
    const scope = { ...principal, messageId };
    const claim = () => mentorReceipt(scope, { expected: null, next: { key: createRequestKey(), state: "pending" } });
    const claims = await Promise.allSettled([claim(), claim()]);
    expect(claims.filter((c) => c.status === "fulfilled")).toHaveLength(1);
    const current = (await mentorReceipt(scope))!;
    await mentorReceipt(scope, { expected: current, next: { ...current, state: "settled" } });
    await expect(claim()).rejects.toThrow();
    expect(await mentorReceipt({ ...scope, orgId: "other" })).toBeNull();
    expect(await mentorReceipt({ ...scope, userId: "other" })).toBeNull();
    expect(await mentorReceipt({ ...scope, messageId: "other" })).toBeNull();
  });

  it("keeps reads available when local storage is unavailable", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const { submitted } = setup(success);
    await screen.findByText(/Не удалось подтвердить состояние/);
    expect(send().disabled).toBe(true);
    expect(submitted).toHaveLength(0);
  });

  it("shows saved history without writes for a read-only viewer", async () => {
    const { fetch } = setup(success, success, false);
    await screen.findByText(history.history.turns[0].question);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(fetch.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
  });
});

it.each([[403, false], [404, false], [403, true], [404, true]] as const)(
  "drops previously rendered Mentor data on denial (%i, list %s), preserving the fence", async (status, list) => {
  const { fetch, submitted } = setup(() => json(unknown, 503));
  await submit();
  await screen.findByText(/пока не подтверждён/);
  const old = history.history.turns[0].question;
  expect(screen.getByText(old)).toBeTruthy();
  if (list) fetch.mockResolvedValueOnce(json(explanation));
  fetch.mockResolvedValueOnce(json({ ...rejected, code: status === 403 ? "forbidden" : "not_found" }, status));
  fireEvent.click(check());
  await screen.findByRole("alert");
  expect(screen.queryByText(old)).toBeNull();
  expect(screen.queryByText(explanation.explanation.sections[0].title)).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect((await mentorReceipt({ ...principal, messageId }))?.state).toBe("pending");
  fireEvent.click(screen.getByRole("button", { name: "Проверить историю" }));
  await screen.findByText(draft.trim(), { selector: "strong" });
  expect(submitted).toHaveLength(1);
});

it("keeps the previous discussion on transient network failure and checks again without a new POST", async () => {
  const { fetch, submitted } = setup(() => json(unknown, 503));
  await submit();
  await screen.findByText(/пока не подтверждён/);
  fetch.mockResolvedValueOnce(json(unknown, 503));
  fireEvent.click(check());
  await screen.findByRole("alert");
  expect(screen.getByText(history.history.turns[0].question)).toBeTruthy();
  expect(send().disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Проверить историю" }));
  await screen.findByText(draft.trim(), { selector: "strong" });
  expect(submitted).toHaveLength(1);
});

it("reads the last paragraph of a long explanation locally without sending another question", async () => {
  const saved = structuredClone(explanation);
  saved.explanation.sections[0].paragraphs = [...Array(51).fill("а".repeat(3990)), "Последнее ограничение"];
  const { fetch, submitted } = setup(success, success, true, saved);
  const next = await screen.findByRole("button", { name: "Показать продолжение" });
  const calls = fetch.mock.calls.length;
  fireEvent.click(next);
  expect(screen.getByText(/Последнее ограничение/).tagName).toBe("PRE");
  expect(fetch.mock.calls.length).toBe(calls);
  expect(submitted).toHaveLength(0);
});
