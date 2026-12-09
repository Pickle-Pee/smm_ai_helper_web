// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebApiError } from "@/lib/api/v2/errors";
import { TelegramOriginHistory } from "./TelegramOriginHistory";

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(cleanup);

const base = {
  schema_version: "web_api.v2",
  thread_id: "thread",
  source_public_id: "c:10342",
  source_author: { id: 8, display_name: "Тестовый автор" },
};

describe("read-only native Telegram history", () => {
  it("reads only after opening and uses the server cursor for earlier messages", async () => {
    const getTelegramOriginHistory = vi.fn()
      .mockResolvedValueOnce({ ...base, previous_before_id: 8, items: [{ id: 8, role: "user", text: "Свежая запись" }] })
      .mockResolvedValueOnce({ ...base, previous_before_id: null, items: [{ id: 7, role: "assistant", text: "Ранний ответ" }] });
    render(<TelegramOriginHistory api={{ getTelegramOriginHistory }} threadId="thread" />);
    expect(getTelegramOriginHistory).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Исходная история Telegram" }));
    expect(await screen.findByText("Свежая запись")).toBeTruthy();
    expect(screen.getByText("Тестовый автор")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Более ранние сообщения" }));
    expect(await screen.findByText("Ранний ответ")).toBeTruthy();
    expect(getTelegramOriginHistory).toHaveBeenLastCalledWith("thread", { before_id: 8 }, expect.anything());
  });

  it("hides loaded source text when the server revokes access", async () => {
    const getTelegramOriginHistory = vi.fn()
      .mockResolvedValueOnce({ ...base, previous_before_id: null, items: [{ id: 8, role: "user", text: "Исходный фрагмент" }] })
      .mockRejectedValueOnce(new WebApiError({ operation: "getTelegramOriginHistory", kind: "http", status: 404, code: "not_found" }));
    render(<TelegramOriginHistory api={{ getTelegramOriginHistory }} threadId="thread" />);
    fireEvent.click(screen.getByRole("button", { name: "Исходная история Telegram" }));
    expect(await screen.findByText("Исходный фрагмент")).toBeTruthy();
    fireEvent.focus(window);
    expect((await screen.findByRole("alert")).textContent).toBe("Исходная история Telegram недоступна.");
    expect(screen.queryByText("Исходный фрагмент")).toBeNull();
  });
});
