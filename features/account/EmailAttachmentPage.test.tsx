// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixtures } from "@/lib/api/v2/fixtures";
import { EmailAttachmentPage } from "./EmailAttachmentPage";

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}

describe("Email attachment", () => {
  const fetch = vi.fn();
  beforeEach(() => {
    fetch.mockReset();
    vi.stubGlobal("fetch", fetch);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("requests the mailbox proof through CSRF-protected attachment rather than signup", async () => {
    fetch.mockResolvedValueOnce(json(fixtures.responses.authCsrf()))
      .mockResolvedValueOnce(json({ schema_version: "web_api.v2" }, 202));
    render(<EmailAttachmentPage mode="start" />);
    fireEvent.change(screen.getByRole("textbox", { name: "Email" }), { target: { value: "owner@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Запросить письмо" }));
    expect((await screen.findByRole("status")).textContent).toMatch(/^Если адрес/);
    expect(fetch.mock.lastCall?.[0]).toBe("/api/v2/auth/email/attachment/start");
    expect(fetch.mock.lastCall?.[1].headers).toHaveProperty("X-CSRF-Token");
  });

  it("scrubs and retains the proof in memory until explicit password submission", async () => {
    const token = "E".repeat(43);
    const password = "test attachment password";
    window.history.replaceState(null, "", `/attach-email/confirm#t=${token}`);
    fetch.mockResolvedValueOnce(json(fixtures.responses.authCsrf()))
      .mockResolvedValueOnce(json(fixtures.responses.authExchange()));
    render(<StrictMode><EmailAttachmentPage mode="confirm" /></StrictMode>);
    expect(window.location.hash).toBe("");
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/^Новый пароль/).closest("form")?.method).toBe("post");
    fireEvent.change(screen.getByLabelText(/^Новый пароль/), { target: { value: password } });
    fireEvent.click(screen.getByRole("button", { name: "Подключить email" }));
    expect((await screen.findByRole("status")).textContent).toMatch(/Почта подключена/);
    expect(fetch.mock.lastCall?.[0]).toBe("/api/v2/auth/email/attachment/confirm");
    expect(JSON.parse(fetch.mock.lastCall?.[1].body)).toEqual({ token, password, confirm: true });
  });

  it("uses a replacement attachment link in the same tab", async () => {
    const token = "B".repeat(43);
    const password = "test attachment password";
    window.history.replaceState(null, "", "/attach-email/confirm#t=" + "A".repeat(43));
    fetch.mockResolvedValueOnce(json(fixtures.responses.authCsrf()))
      .mockResolvedValueOnce(json(fixtures.responses.authExchange()));
    render(<StrictMode><EmailAttachmentPage mode="confirm" /></StrictMode>);
    window.history.replaceState(null, "", "/attach-email/confirm#t=" + token);
    fireEvent(window, new Event("hashchange"));
    expect(window.location.hash).toBe("");
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/^Новый пароль/), { target: { value: password } });
    fireEvent.click(screen.getByRole("button", { name: "Подключить email" }));
    await screen.findByRole("status");
    expect(JSON.parse(fetch.mock.lastCall?.[1].body)).toEqual({ token, password, confirm: true });
  });
});
