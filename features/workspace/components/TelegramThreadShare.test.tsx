// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebApiError } from "@/lib/api/v2/errors";
import { TelegramThreadShare } from "./TelegramThreadShare";

const state = (active: boolean) => ({ schema_version: "web_api.v2" as const, active });

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(cleanup);

describe("Telegram thread share", () => {
  it("only mutates after explicit confirmation and allows revocation", async () => {
    const api = {
      getTelegramShare: vi.fn().mockResolvedValue(state(false)),
      setTelegramShare: vi.fn().mockResolvedValue(state(true)),
      removeTelegramShare: vi.fn().mockResolvedValue(undefined),
    };
    render(<TelegramThreadShare api={api} threadId="thread" />);
    expect(api.getTelegramShare).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Доступ к диалогу в Telegram" }));
    const allow = await screen.findByRole("button", { name: "Открыть доступ" });
    expect(screen.getByText(/команду \/webresult/)).toBeTruthy();
    expect(api.setTelegramShare).not.toHaveBeenCalled();
    fireEvent.click(allow);
    expect(await screen.findByText("Доступ включён.")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Продолжение диалога в Telegram" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Отключить доступ" }));
    expect(await screen.findByText("Доступ выключен.")).toBeTruthy();
    expect(api.setTelegramShare).toHaveBeenCalledWith("thread");
    expect(api.removeTelegramShare).toHaveBeenCalledWith("thread");
  });

  it("offers account settings when Telegram still needs linking", async () => {
    const api = {
      getTelegramShare: vi.fn().mockResolvedValue(state(false)),
      setTelegramShare: vi.fn().mockRejectedValue(new WebApiError({
        kind: "http", operation: "setTelegramShare", status: 409, code: "telegram_identity_required",
      })),
      removeTelegramShare: vi.fn(),
    };
    render(<TelegramThreadShare api={api} threadId="thread" />);
    fireEvent.click(screen.getByRole("button", { name: "Доступ к диалогу в Telegram" }));
    fireEvent.click(await screen.findByRole("button", { name: "Открыть доступ" }));
    expect((await screen.findByRole("link", { name: "Перейти в настройки" })).getAttribute("href")).toBe("/settings");
    expect(api.removeTelegramShare).not.toHaveBeenCalled();
  });

  it("rechecks the authority after an uncertain change and never retries a write automatically", async () => {
    const api = {
      getTelegramShare: vi.fn().mockResolvedValueOnce(state(false)).mockResolvedValueOnce(state(true)),
      setTelegramShare: vi.fn().mockRejectedValue(new Error("network")),
      removeTelegramShare: vi.fn(),
    };
    render(<TelegramThreadShare api={api} threadId="thread" />);
    fireEvent.click(screen.getByRole("button", { name: "Доступ к диалогу в Telegram" }));
    fireEvent.click(await screen.findByRole("button", { name: "Открыть доступ" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Проверить доступ" }));
    expect(await screen.findByText("Доступ включён.")).toBeTruthy();
    expect(api.setTelegramShare).toHaveBeenCalledTimes(1);
  });
});

describe("separate Telegram continuation consent", () => {
  function APIs(reading = false) {
    return {
      sharing: {
        getTelegramShare: vi.fn().mockResolvedValue(state(reading)),
        setTelegramShare: vi.fn().mockResolvedValue(state(true)),
        removeTelegramShare: vi.fn().mockResolvedValue(undefined),
      },
      continuation: {
        getTelegramContinuation: vi.fn().mockResolvedValue(state(false)),
        setTelegramContinuation: vi.fn().mockResolvedValue(state(true)),
        removeTelegramContinuation: vi.fn().mockResolvedValue(undefined),
      },
    };
  }

  it("only reads continuation after sharing is on, and enabling it takes a separate explicit action", async () => {
    const { sharing, continuation } = APIs();
    render(<TelegramThreadShare api={sharing} continuation={continuation} threadId="thread" />);
    fireEvent.click(screen.getByRole("button", { name: "Доступ к диалогу в Telegram" }));
    const allow = await screen.findByRole("button", { name: "Открыть доступ" });
    expect(continuation.getTelegramContinuation).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Разрешить продолжение" })).toBeNull();
    fireEvent.click(allow);
    const section = await screen.findByRole("region", { name: "Продолжение диалога в Telegram" });
    await within(section).findByText("Продолжение выключено.");
    expect(continuation.getTelegramContinuation).toHaveBeenCalledWith("thread", expect.objectContaining({ signal: expect.anything() }));
    expect(continuation.setTelegramContinuation).not.toHaveBeenCalled();

    fireEvent.click(await within(section).findByRole("button", { name: "Разрешить продолжение" }));
    expect(await within(section).findByText("Продолжение разрешено.")).toBeTruthy();
    expect(within(section).getByText("/webreply")).toBeTruthy();
    expect(continuation.setTelegramContinuation).toHaveBeenCalledExactlyOnceWith("thread");

    fireEvent.click(within(section).getByRole("button", { name: "Запретить продолжение" }));
    expect(await within(section).findByText("Продолжение выключено.")).toBeTruthy();
    expect(continuation.removeTelegramContinuation).toHaveBeenCalledExactlyOnceWith("thread");
    expect(sharing.removeTelegramShare).not.toHaveBeenCalled();
    expect(screen.getByText("Доступ включён.")).toBeTruthy();
  });

  it("withholds write controls when read access is revoked and fetches fresh consent after it is restored", async () => {
    const { sharing, continuation } = APIs(true);
    continuation.getTelegramContinuation.mockResolvedValueOnce(state(true));
    render(<TelegramThreadShare api={sharing} continuation={continuation} threadId="thread" />);
    fireEvent.click(screen.getByRole("button", { name: "Доступ к диалогу в Telegram" }));
    expect(await screen.findByText("Продолжение разрешено.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Отключить доступ" }));
    expect(await screen.findByText("Доступ выключен.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Продолжение диалога в Telegram" })).toBeNull();
    expect(continuation.removeTelegramContinuation).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Открыть доступ" }));
    expect(await screen.findByText("Продолжение выключено.")).toBeTruthy();
    expect(continuation.getTelegramContinuation).toHaveBeenCalledTimes(2);
    expect(continuation.setTelegramContinuation).not.toHaveBeenCalled();
  });

  it("rereads an uncertain write without granting a second time", async () => {
    const { sharing, continuation } = APIs(true);
    continuation.getTelegramContinuation.mockResolvedValueOnce(state(false)).mockResolvedValueOnce(state(true));
    continuation.setTelegramContinuation.mockRejectedValueOnce(new Error("network"));
    render(<TelegramThreadShare api={sharing} continuation={continuation} threadId="thread" />);
    fireEvent.click(screen.getByRole("button", { name: "Доступ к диалогу в Telegram" }));
    fireEvent.click(await screen.findByRole("button", { name: "Разрешить продолжение" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Разрешить продолжение" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Проверить разрешение" }));
    expect(await screen.findByText("Продолжение разрешено.")).toBeTruthy();
    expect(continuation.setTelegramContinuation).toHaveBeenCalledTimes(1);
  });

  it("rereads the underlying read permission if the current account link changed", async () => {
    const { sharing, continuation } = APIs(true);
    sharing.getTelegramShare.mockResolvedValueOnce(state(true)).mockResolvedValueOnce(state(false));
    continuation.setTelegramContinuation.mockRejectedValueOnce(new WebApiError({
      kind: "http", operation: "setTelegramContinuation", status: 409, code: "telegram_identity_required",
    }));
    render(<TelegramThreadShare api={sharing} continuation={continuation} threadId="thread" />);
    fireEvent.click(screen.getByRole("button", { name: "Доступ к диалогу в Telegram" }));
    fireEvent.click(await screen.findByRole("button", { name: "Разрешить продолжение" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Доступ для просмотра изменился");
    fireEvent.click(screen.getByRole("button", { name: "Проверить разрешение" }));
    expect(await screen.findByText("Доступ выключен.")).toBeTruthy();
    expect(sharing.getTelegramShare).toHaveBeenCalledTimes(2);
    expect(continuation.setTelegramContinuation).toHaveBeenCalledTimes(1);
  });
});
