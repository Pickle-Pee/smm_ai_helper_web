// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebApiError } from "@/lib/api/v2/errors";
import { TelegramArchiveView } from "./TelegramArchiveView";

const session = vi.hoisted(() => ({
  me: { user: { id: 1 } },
  api: { listTelegramHistory: vi.fn(), getTelegramArchiveConversation: vi.fn(),
    getTelegramArchiveBrand: vi.fn(), getTelegramHistoryItem: vi.fn(), getTelegramArchiveDiscussion: vi.fn() },
}));
vi.mock("./CabinetSession", () => ({ useCabinetSession: () => session }));

const item = {
  public_id: "l:chat",
  source_type: "legacy",
  title: "Общий диалог (архив)",
  short_description: null,
  status: "saved",
  created_at: "2026-11-29T10:00:00Z",
  last_activity_at: "2026-11-29T10:10:00Z",
};
const page = { schema_version: "web_api.v2", next_offset: null, items: [item] };

describe("Telegram archive", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    session.api.getTelegramArchiveBrand.mockRejectedValue(new WebApiError({
      kind: "http", status: 404, operation: "getTelegramArchiveBrand", code: "not_found",
    }));
  });
  afterEach(cleanup);

  it("reads a conversation only after opening it and clears it if access is revoked", async () => {
    session.api.listTelegramHistory.mockResolvedValueOnce(page).mockRejectedValueOnce(new WebApiError({
      kind: "http", status: 409, operation: "listTelegramHistory", code: "telegram_identity_required",
    }));
    session.api.getTelegramArchiveConversation.mockResolvedValueOnce({
      schema_version: "web_api.v2", older_messages_omitted: true,
      messages: [{ role: "user", text: "Сохранённое сообщение" }],
    });
    render(<TelegramArchiveView />);
    const open = await screen.findByRole("button", { name: "Открыть диалог" });
    expect(session.api.getTelegramArchiveConversation).not.toHaveBeenCalled();
    fireEvent.click(open);
    expect(await screen.findByText("Сохранённое сообщение")).toBeTruthy();
    expect(session.api.getTelegramArchiveConversation).toHaveBeenCalledWith("l:chat", expect.anything());
    fireEvent(window, new Event("focus"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Подключите Telegram/);
    expect(screen.queryByText("Сохранённое сообщение")).toBeNull();
  });

  it("uses the server-provided next offset", async () => {
    session.api.listTelegramHistory.mockResolvedValueOnce({ ...page, next_offset: 10 }).mockResolvedValueOnce({ ...page, items: [] });
    render(<TelegramArchiveView />);
    fireEvent.click(await screen.findByRole("button", { name: "Следующая страница" }));
    await waitFor(() => expect(session.api.listTelegramHistory).toHaveBeenCalledWith({ limit: 10, offset: 10 }, expect.anything()));
    expect(await screen.findByText(/Сохранённых записей/)).toBeTruthy();
  });

  it("opens only the requested result and presents the read-only Telegram brand", async () => {
    session.api.listTelegramHistory.mockResolvedValue({
      ...page, items: [{ ...item, source_type: "task", status: "done", public_id: "t:123", title: "Задача" }],
    });
    session.api.getTelegramArchiveBrand.mockResolvedValue({
      schema_version: "web_api.v2", brand_name: "Бренд из Telegram", goals: ["Запуск"], channels: [],
    });
    session.api.getTelegramHistoryItem.mockResolvedValue({
      schema_version: "web_api.v2", sections: [{ heading: "Результат задачи", text: "Сохранённый текст" }],
    });
    render(<TelegramArchiveView />);
    expect(await screen.findByText("Бренд из Telegram")).toBeTruthy();
    expect(session.api.getTelegramHistoryItem).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Открыть результат" }));
    expect(await screen.findByText("Сохранённый текст")).toBeTruthy();
    expect(session.api.getTelegramHistoryItem).toHaveBeenCalledWith("t:123", expect.anything());
  });

  it("reads project discussion on demand without requesting a generation result", async () => {
    session.api.listTelegramHistory.mockResolvedValue({
      ...page, items: [{ ...item, source_type: "task", status: "done", public_id: "t:123" }],
    });
    session.api.getTelegramArchiveDiscussion.mockResolvedValue({
      schema_version: "web_api.v2", next_offset: null,
      turns: [{ question: "Исходный вопрос", reply: "Сохранённый ответ" }],
    });
    render(<TelegramArchiveView />);
    fireEvent.click(await screen.findByRole("button", { name: "Открыть обсуждение" }));
    expect(await screen.findByText("Сохранённый ответ")).toBeTruthy();
    expect(session.api.getTelegramArchiveDiscussion).toHaveBeenCalledWith("t:123", { offset: 0, limit: 10 }, expect.anything());
    expect(session.api.getTelegramHistoryItem).not.toHaveBeenCalled();
  });
});
