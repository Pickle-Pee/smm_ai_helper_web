// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import csrf from "@/docs/api/fixtures/responses/auth-csrf.200.json";
import explanation from "@/docs/api/fixtures/responses/mentor-explanation.200.json";
import history from "@/docs/api/fixtures/responses/mentor-history.200.json";
import answer from "@/docs/api/fixtures/responses/mentor-answer.200.json";
import { WebApiV2Client } from "@/lib/api/v2/http-client";
import type { Schemas } from "@/lib/api/v2/types";
import { WorkspaceMentor } from "./WorkspaceMentor";

afterEach(cleanup);

function openMentor(canAsk: boolean) {
  const submitted: Schemas["MentorQuestion"][] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    const base = `/api/v2/messages/${history.message_id}/mentor`;
    if (url === "/api/v2/auth/csrf") return json(csrf);
    if (url === base) return json({ ...explanation, can_ask: canAsk });
    expect(url).toBe(base + "/questions");
    if (init.method === "GET") return json({ ...history, can_ask: canAsk });
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("X-CSRF-Token")).toBe(csrf.csrf_token);
    const body = JSON.parse(String(init.body)) as Schemas["MentorQuestion"];
    submitted.push(body);
    if (submitted.length === 1) throw new TypeError("Connection closed");
    return json({ ...answer, request_key: body.request_key, answer: { ...answer.answer, question: body.question } });
  });
  render(<WorkspaceMentor api={new WebApiV2Client({ fetch })} messageId={history.message_id} />);
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Обсудить с Mentor" }));
  return { fetch, submitted };
}

describe("Workspace Mentor", () => {
  it("uses the same key and question after an uncertain HTTP outcome", async () => {
    const { submitted } = openMentor(true);
    const question = await screen.findByRole("textbox", { name: "Вопрос о стратегии" });
    fireEvent.change(question, { target: { value: "Какие метрики проверить?" } });
    fireEvent.click(screen.getByRole("button", { name: "Спросить Mentor" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Повторить отправку с тем же ключом" }));
    await screen.findByText("Какие метрики проверить?");
    expect(submitted).toHaveLength(2);
    expect(submitted[0]).toEqual(submitted[1]);
  });

  it("shows saved history without writes for a read-only viewer", async () => {
    const { fetch } = openMentor(false);
    await screen.findByText(history.history.turns[0].question);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(fetch.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
  });
});
