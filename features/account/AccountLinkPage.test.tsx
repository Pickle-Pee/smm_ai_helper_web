// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixtures } from "@/lib/api/v2/fixtures";
import { AccountLinkPage } from "./AccountLinkPage";

const token = "L".repeat(43);
const password = "test fixture password";
const schema = { schema_version: "web_api.v2" };
const initialPreview = {
  ...schema,
  telegram_display_name: "Telegram fixture",
  telegram_history: 3,
  telegram_history_has_more: false,
  telegram_brand: true,
  web_projects: 1,
  web_projects_has_more: false,
};

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function enterPassword() {
  fireEvent.change(screen.getByLabelText(/^Пароль/), { target: { value: password } });
}

describe("Account link", () => {
  const fetch = vi.fn();
  beforeEach(() => {
    fetch.mockReset();
    vi.stubGlobal("fetch", fetch);
    window.history.replaceState(null, "", "/link");
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("removes the invite from the address and preserves it in memory through inline login", async () => {
    window.history.replaceState(null, "", `/link#t=${token}`);
    fetch.mockImplementation(async (path: string) => {
      if (path.endsWith("/status")) {
        const signedIn = fetch.mock.calls.some(([requestPath]) => requestPath.endsWith("/login"));
        return signedIn ? json({ ...schema, linked: false }) : json({ ...schema, code: "unauthenticated" }, 401);
      }
      if (path.endsWith("/login")) return json(fixtures.responses.authExchange());
      if (path.endsWith("/prove-email")) return new Response(null, { status: 204 });
      throw new Error("Unexpected request");
    });
    render(<StrictMode><AccountLinkPage /></StrictMode>);
    expect(window.location.hash).toBe("");
    await screen.findByRole("button", { name: "Войти" });
    expect(screen.getByLabelText(/^Пароль/).closest("form")?.method).toBe("post");
    fireEvent.change(screen.getByRole("textbox", { name: "Email" }), { target: { value: "owner@example.test" } });
    enterPassword();
    click("Войти");
    await screen.findByRole("button", { name: "Подтвердить пароль" });
    enterPassword();
    click("Подтвердить пароль");
    await screen.findByRole("button", { name: "Проверить подключение" });
    const proof = fetch.mock.calls.find(([path]) => path === "/api/v2/account-links/prove-email");
    expect(JSON.parse(proof?.[1].body)).toEqual({ token, password });
    expect(proof?.[1].headers).toHaveProperty("X-CSRF-Token");
    expect(fetch.mock.calls.every(([path]) => !path.includes(token))).toBe(true);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("keeps confirmation unavailable before preview and requires an explicit confirmation button", async () => {
    fetch.mockResolvedValueOnce(json({ ...schema, linked: false }))
      .mockResolvedValueOnce(json(fixtures.responses.authCsrf()))
      .mockResolvedValueOnce(json({ ...schema, token, expires_at: "2026-11-30T13:55:00Z" }))
      .mockResolvedValueOnce(json({ ...schema, code: "forbidden" }, 403))
      .mockResolvedValueOnce(json(initialPreview))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    render(<AccountLinkPage />);
    await screen.findByRole("button", { name: "Получить команду" });
    enterPassword();
    click("Получить команду");
    expect(await screen.findByText(`/link ${token}`)).toBeTruthy();
    click("Проверить подключение");
    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "Подключить аккаунты" })).toBeNull();
    click("Проверить подключение");
    await screen.findByText("Аккаунт Telegram — Telegram fixture");
    expect(screen.queryByText(`/link ${token}`)).toBeNull();
    expect(fetch.mock.calls.some(([path]) => path.endsWith("/confirm"))).toBe(false);
    click("Подключить аккаунты");
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Аккаунты подключены."));
    expect(JSON.parse(fetch.mock.lastCall?.[1].body)).toEqual({ token, confirm: true });
  });

  it("discards an invalid fragment before sending requests", async () => {
    window.history.replaceState(null, "", "/link#t=invalid");
    render(<AccountLinkPage />);
    await screen.findByText(/Откройте новую ссылку/);
    expect(window.location.hash).toBe("");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses a fresh invitation opened in the same tab after an invalid one", async () => {
    window.history.replaceState(null, "", "/link#t=invalid");
    fetch.mockResolvedValueOnce(json({ ...schema, linked: false }))
      .mockResolvedValueOnce(json(fixtures.responses.authCsrf()))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    render(<StrictMode><AccountLinkPage /></StrictMode>);
    await screen.findByText(/Откройте новую ссылку/);
    window.history.replaceState(null, "", "/link#t=" + token);
    fireEvent(window, new Event("hashchange"));
    expect(window.location.hash).toBe("");
    await screen.findByRole("button", { name: "Подтвердить пароль" });
    enterPassword();
    click("Подтвердить пароль");
    await screen.findByRole("button", { name: "Проверить подключение" });
    expect(JSON.parse(fetch.mock.lastCall?.[1].body)).toEqual({ token, password });
  });
});
