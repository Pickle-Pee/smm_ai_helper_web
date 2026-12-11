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

  it("explains a blocked password and keeps the browser-bound proof for a new choice", async () => {
    const token = "A".repeat(43);
    window.history.replaceState(null, "", "/verify-email#t=" + token);
    fetch.mockResolvedValueOnce(json(422, {
      schema_version: "web_api.v2",
      kind: "ERROR",
      code: "weak_password",
      request_id: "fixture-password-policy",
    })).mockResolvedValueOnce(json(200, fixtures.responses.authExchange()))
      .mockResolvedValueOnce(json(200, fixtures.responses.me()));
    render(<EmailAuthPage mode="verify" />);
    const submit = screen.getByRole("button", { name: "Подтвердить почту" });
    const input = screen.getByLabelText(/^Пароль/);
    fireEvent.change(input, { target: { value: "🧭".repeat(14) } });
    fireEvent.click(submit);
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: password } });
    fireEvent.click(submit);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("встречался в утечках"));
    const replacement = "🧭".repeat(200);
    fireEvent.change(input, { target: { value: replacement } });
    fireEvent.click(submit);
    expect(await screen.findByRole("link", { name: "Настроить позже" })).toBeTruthy();
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ token, password: replacement });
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

  it("discards a rejected verification proof and offers a fresh attempt in this browser", async () => {
    window.history.replaceState(null, "", "/verify-email#t=" + "A".repeat(43));
    fetch.mockResolvedValueOnce(json(401, {
      schema_version: "web_api.v2",
      kind: "ERROR",
      code: "login_token_invalid",
      request_id: "verification-rejected",
    }));
    render(<EmailAuthPage mode="verify" />);

    fireEvent.change(screen.getByLabelText(/^Пароль/), { target: { value: password } });
    fireEvent.click(screen.getByRole("button", { name: "Подтвердить почту" }));

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Подтвердить почту" })).toBeNull();
    expect(screen.getByRole("link", { name: "Запросить новое письмо в этом браузере" }).getAttribute("href"))
      .toBe("/register?verification=retry");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("requests a new browser-bound verification when registration starts from recovery", async () => {
    fetch.mockResolvedValueOnce(json(202, { schema_version: "web_api.v2" }));
    render(<EmailAuthPage mode="register" startWithResend />);

    fireEvent.change(screen.getByRole("textbox", { name: /^Имя/ }), { target: { value: "QA Owner" } });
    fireEvent.change(screen.getByRole("textbox", { name: /^Email/ }), { target: { value: "owner@example.test" } });
    fireEvent.change(screen.getByLabelText(/^Пароль/), { target: { value: password } });
    fireEvent.click(screen.getByRole("button", { name: "Запросить письмо ещё раз" }));

    expect(await screen.findByRole("status")).toBeTruthy();
    expect(fetch.mock.calls.map(([path]) => path)).toEqual(["/api/v2/auth/email/resend-verification"]);
    expect(fetch.mock.calls[0][1].credentials).toBe("same-origin");
  });

  it("shows a neutral recovery status and never promises delivery", async () => {
    fetch.mockResolvedValueOnce(json(202, { schema_version: "web_api.v2" }));
    render(<EmailAuthPage mode="forgot" />);
    fireEvent.change(screen.getByRole("textbox", { name: "Email" }), { target: { value: "unknown@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Запросить ссылку" }));
    expect((await screen.findByRole("status")).textContent).toMatch(/^Если для этого адреса доступно/);
    expect(fetch.mock.calls[0][0]).toBe("/api/v2/auth/email/forgot-password");
  });

  it.each([
    ["verify", "/verify-email", "Подтвердить почту", "/api/v2/auth/email/verify"],
    ["reset", "/reset-password", "Сохранить пароль", "/api/v2/auth/email/reset-password"],
  ] as const)("uses a replacement %s link opened in the same tab", async (mode, path, action, endpoint) => {
    const old = "A".repeat(43);
    const token = "B".repeat(43);
    window.history.replaceState(null, "", path + "#t=" + old);
    fetch.mockResolvedValueOnce(json(401, {
      schema_version: "web_api.v2",
      kind: "ERROR",
      code: "login_token_invalid",
      request_id: "verification-rejected",
    }));
    if (mode === "verify") {
      fetch.mockResolvedValueOnce(json(200, fixtures.responses.authExchange()))
        .mockResolvedValueOnce(json(200, fixtures.responses.me()));
    } else {
      fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    }
    render(<StrictMode><EmailAuthPage mode={mode} /></StrictMode>);
    const passwordInput = () => screen.getByLabelText<HTMLInputElement>(/пароль/i, { selector: "input" });
    const enter = () => fireEvent.change(passwordInput(), { target: { value: password } });
    const submit = () => fireEvent.click(screen.getByRole("button", { name: action }));
    enter();
    submit();
    await screen.findByRole("alert");
    window.history.replaceState(null, "", path + "#t=" + token);
    fireEvent(window, new PopStateEvent("popstate"));
    expect(window.location.hash).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(passwordInput().value).toBe("");
    expect(fetch).toHaveBeenCalledTimes(1);
    enter();
    submit();
    await screen.findByRole("status");
    expect(fetch.mock.calls[1][0]).toBe(endpoint);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ token, password });
  });
});
