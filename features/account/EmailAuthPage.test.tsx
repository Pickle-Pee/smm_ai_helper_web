// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixtures } from "@/lib/api/v2/fixtures";
import { EmailAuthPage } from "./EmailAuthPage";

const { router, replace } = vi.hoisted(() => {
  const replace = vi.fn();
  return { router: { replace }, replace };
});
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const password = "test fixture long password";

function json(status: number, value: unknown) {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}

describe("email auth forms", () => {
  const fetch = vi.fn();
  beforeEach(() => {
    fetch.mockReset();
    replace.mockReset();
    vi.stubGlobal("fetch", fetch);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("uses POST for native registration submission before hydration", () => {
    render(<EmailAuthPage mode="register" />);
    expect(screen.getByLabelText(/^Пароль/).closest("form")?.method).toBe("post");
  });

  it("signs in with email, validates the session cookie and keeps Telegram as an alternative", async () => {
    fetch.mockResolvedValueOnce(json(200, fixtures.responses.authExchange())).mockResolvedValueOnce(json(200, fixtures.responses.me()));
    render(<EmailAuthPage mode="login" />);
    expect(screen.getByRole("link", { name: "Продолжить через Telegram" }).getAttribute("href")).toBe("/auth/telegram");
    fireEvent.change(screen.getByRole("textbox", { name: "Email" }), { target: { value: "owner@example.test" } });
    fireEvent.change(screen.getByLabelText(/^Пароль/), { target: { value: password } });
    fireEvent.click(screen.getByRole("button", { name: "Войти" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(fetch.mock.calls.map(([path]) => path)).toEqual(["/api/v2/auth/email/login", "/api/v2/me"]);
    expect(fetch.mock.calls[0][1].credentials).toBe("same-origin");
    expect(fetch.mock.calls[0][1].headers).not.toHaveProperty("X-CSRF-Token");
  });

  it("scrubs a one-time proof before submission and allows skipping brand setup after verification", async () => {
    const token = "A".repeat(43);
    window.history.replaceState(null, "", `/verify-email#t=${token}`);
    fetch.mockResolvedValueOnce(json(200, fixtures.responses.authExchange())).mockResolvedValueOnce(json(200, fixtures.responses.me()));
    render(<StrictMode><EmailAuthPage mode="verify" /></StrictMode>);
    expect(window.location.hash).toBe("");
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/^Пароль/), { target: { value: password } });
    fireEvent.click(screen.getByRole("button", { name: "Подтвердить почту" }));
    expect((await screen.findByRole("link", { name: "Настроить позже" })).getAttribute("href")).toBe("/");
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ token, password });
    expect(fetch.mock.calls[0][0]).toBe("/api/v2/auth/email/verify");
  });

  it("shows a neutral recovery status and never promises delivery", async () => {
    fetch.mockResolvedValueOnce(json(202, { schema_version: "web_api.v2" }));
    render(<EmailAuthPage mode="forgot" />);
    fireEvent.change(screen.getByRole("textbox", { name: "Email" }), { target: { value: "unknown@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Запросить ссылку" }));
    expect((await screen.findByRole("status")).textContent).toMatch(/^Если для этого адреса доступно/);
    expect(fetch.mock.calls[0][0]).toBe("/api/v2/auth/email/forgot-password");
  });
});
