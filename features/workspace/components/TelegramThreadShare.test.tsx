// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
    expect(api.setTelegramShare).not.toHaveBeenCalled();
    fireEvent.click(allow);
    expect(await screen.findByText("Доступ включён.")).toBeTruthy();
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
