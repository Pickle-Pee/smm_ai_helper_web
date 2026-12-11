// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebApiError } from "@/lib/api/v2/errors";
import { TelegramArchiveView } from "./TelegramArchiveView";

const session = vi.hoisted(() => ({
  me: { user: { id: 1 }, features: { telegram_origin_continuation: false } },
  api: { listTelegramHistory: vi.fn(), getTelegramArchiveConversation: vi.fn(),
    getTelegramArchiveBrand: vi.fn(), getTelegramHistoryItem: vi.fn(), getTelegramArchiveDiscussion: vi.fn() },
}));
vi.mock("./CabinetSession", () => ({ useCabinetSession: () => session }));
vi.mock("./TelegramOriginAttach", () => ({ TelegramOriginAttach: () => <button>Продолжить в AI Workspace…</button> }));
vi.mock("@/lib/cabinet-mode", () => ({ WORKSPACE_UI_ENABLED: true }));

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
    session.me.features.telegram_origin_continuation = false;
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

  it("keeps the legacy generic conversation read-only and shows attachment only for opened native conversations", async () => {
    session.me.features.telegram_origin_continuation = true;
    session.api.listTelegramHistory.mockResolvedValue({
      ...page,
      items: [item, { ...item, public_id: "c:10342", source_type: "conversation", title: "Нативный диалог" }],
    });
    session.api.getTelegramArchiveConversation.mockResolvedValue({ schema_version: "web_api.v2", older_messages_omitted: false, messages: [] });
    render(<TelegramArchiveView />);
    const [legacy, native] = await screen.findAllByRole("button", { name: "Открыть диалог" });
    fireEvent.click(legacy);
    expect(screen.queryByRole("button", { name: "Продолжить в AI Workspace…" })).toBeNull();
    fireEvent.click(native);
    expect(screen.getByRole("button", { name: "Продолжить в AI Workspace…" })).toBeTruthy();
    expect(session.api.getTelegramArchiveConversation).toHaveBeenLastCalledWith("c:10342", expect.anything());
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

  it("reopens a historical PNG with its own result and accepts only archive image IDs", async () => {
    const publicId = "w:" + "1".repeat(32);
    const imageId = "2".repeat(32);
    session.api.listTelegramHistory.mockResolvedValue({
      ...page, items: [{ ...item, source_type: "workflow", status: "completed", public_id: publicId }],
    });
    session.api.getTelegramHistoryItem.mockResolvedValue({
      schema_version: "web_api.v2",
      sections: [{ heading: "Сохранённый результат", text: "Исторический текст" }],
      image_ids: [imageId, imageId, "not-an-image-id"],
    });
    const first = render(<TelegramArchiveView />);
    await screen.findByRole("button", { name: "Открыть результат" });
    expect(screen.queryByRole("img")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Открыть результат" }));
    const image = await screen.findByRole("img", { name: "Изображение из результата 1" });
    expect(image.getAttribute("src")).toBe("/api/v2/me/telegram-history/" + encodeURIComponent(publicId) + "/images/" + imageId);
    expect(image.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(screen.getAllByRole("img")).toHaveLength(1);
    first.unmount();

    render(<TelegramArchiveView />);
    fireEvent.click(await screen.findByRole("button", { name: "Открыть результат" }));
    expect(await screen.findByRole("img")).toBeTruthy();
    expect(session.api.getTelegramHistoryItem).toHaveBeenLastCalledWith(publicId, expect.anything());
  });

  it("keeps the saved text if the PNG is missing and clears the result when access is revoked", async () => {
    const publicId = "w:" + "3".repeat(32);
    session.api.listTelegramHistory.mockResolvedValueOnce({
      ...page, items: [{ ...item, source_type: "workflow", status: "completed", public_id: publicId }],
    }).mockRejectedValueOnce(new WebApiError({
      kind: "http", status: 409, operation: "listTelegramHistory", code: "telegram_identity_required",
    }));
    session.api.getTelegramHistoryItem.mockResolvedValue({
      schema_version: "web_api.v2",
      sections: [{ heading: "Сохранённый результат", text: "Текст без файла" }],
      image_ids: ["4".repeat(32)],
    });
    render(<TelegramArchiveView />);
    fireEvent.click(await screen.findByRole("button", { name: "Открыть результат" }));
    fireEvent.error(await screen.findByRole("img"));
    expect(screen.getByText("Текст без файла")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Сохранённое изображение недоступно.");
    expect(screen.queryByRole("img")).toBeNull();

    fireEvent(window, new Event("focus"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Подключите Telegram/);
    expect(screen.queryByText("Текст без файла")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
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
