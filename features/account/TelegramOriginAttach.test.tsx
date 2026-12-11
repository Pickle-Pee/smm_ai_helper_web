// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebApiError } from "@/lib/api/v2/errors";
import { TelegramOriginAttach } from "./TelegramOriginAttach";

const { api, chooseOrganization } = vi.hoisted(() => ({
  api: { listProjects: vi.fn(), getTelegramOriginEligibility: vi.fn(), attachTelegramOrigin: vi.fn() },
  chooseOrganization: vi.fn(),
}));
vi.mock("./CabinetSession", () => ({
  useCabinetSession: () => ({ api, me: { memberships: [{ role: "owner", organization: { id: "personal", kind: "personal" } }] } }),
}));
vi.mock("@/features/projects/cabinet", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/features/projects/cabinet")>(),
  useCabinetProjects: () => ({ chooseOrganization }),
}));

const state = (thread_id: string | null = null) => ({ schema_version: "web_api.v2", eligible: true, thread_id });
const eligibleProject = { id: "project", org_id: "personal", name: "Первый проект", role: "owner", status: "active" };

beforeEach(() => {
  vi.resetAllMocks();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  api.listProjects.mockResolvedValue({
    items: [
      eligibleProject,
      { ...eligibleProject, id: "archived", name: "В архиве", status: "archived" },
      { ...eligibleProject, id: "observer", name: "Для просмотра", role: "viewer" },
    ],
    next_cursor: null,
  });
});
afterEach(cleanup);

async function chooseProject() {
  render(<TelegramOriginAttach sourceId="c:10342" title="Тестовый диалог" />);
  expect(api.listProjects).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Продолжить в AI Workspace…" }));
  const select = await screen.findByRole("combobox", { name: "Проект для диалога" });
  expect(within(select).getAllByRole("option").map(({ textContent }) => textContent)).toEqual(["Выберите проект", "Первый проект"]);
  expect(api.getTelegramOriginEligibility).not.toHaveBeenCalled();
  expect(api.attachTelegramOrigin).not.toHaveBeenCalled();
  fireEvent.change(select, { target: { value: "project" } });
}

describe("Telegram native conversation attachment", () => {
  it("uses the current eligibility response before presenting a separate grant decision", async () => {
    let finish!: (value: ReturnType<typeof state>) => void;
    api.getTelegramOriginEligibility.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    api.attachTelegramOrigin.mockResolvedValue({ schema_version: "web_api.v2", id: "confirmed-thread", origin_channel: "telegram" });
    await chooseProject();
    expect(api.getTelegramOriginEligibility).toHaveBeenCalledWith("project", "c:10342", expect.objectContaining({ signal: expect.anything() }));
    expect(screen.queryByRole("button", { name: "Подключить и разрешить продолжение" })).toBeNull();
    await act(async () => finish(state()));
    const allow = await screen.findByRole("button", { name: "Подключить и разрешить продолжение" });
    expect(screen.getByText(/разрешит связанному аккаунту читать и продолжать/)).toBeTruthy();
    expect(api.attachTelegramOrigin).not.toHaveBeenCalled();

    fireEvent.click(allow);
    expect(api.attachTelegramOrigin).toHaveBeenCalledExactlyOnceWith("project", { source_public_id: "c:10342", confirm: true });
    const link = await screen.findByRole("link", { name: "Открыть диалог в AI Workspace" });
    expect(link.getAttribute("href")).toBe("/workspace?thread=confirmed-thread");
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
    expect(chooseOrganization).toHaveBeenCalledWith("personal");
  });

  it("does not issue a new grant for an already attached thread", async () => {
    api.getTelegramOriginEligibility.mockResolvedValue(state("canonical-thread"));
    await chooseProject();
    const link = await screen.findByRole("link", { name: "Открыть диалог в AI Workspace" });
    expect(link.getAttribute("href")).toBe("/workspace?thread=canonical-thread");
    expect(api.attachTelegramOrigin).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Подключить и разрешить продолжение" })).toBeNull();
  });

  it("reports an ineligible project without offering an attach mutation", async () => {
    api.getTelegramOriginEligibility.mockRejectedValue(new WebApiError({
      operation: "getTelegramOriginEligibility", kind: "http", status: 409, code: "stale_project",
    }));
    await chooseProject();
    expect((await screen.findByRole("alert")).textContent).toContain("Добавьте описание продукта");
    expect(screen.getByRole("link", { name: "Открыть проект" }).getAttribute("href")).toBe("/projects/project");
    expect(screen.queryByRole("button", { name: "Подключить и разрешить продолжение" })).toBeNull();
    expect(api.attachTelegramOrigin).not.toHaveBeenCalled();
  });

  it("reads the canonical attachment after a lost response and never retries a write automatically", async () => {
    api.getTelegramOriginEligibility.mockResolvedValueOnce(state()).mockResolvedValueOnce(state("found-thread"));
    api.attachTelegramOrigin.mockRejectedValue(new Error("network"));
    await chooseProject();
    fireEvent.click(await screen.findByRole("button", { name: "Подключить и разрешить продолжение" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Не удалось подтвердить подключение");
    expect(screen.queryByRole("link", { name: "Открыть диалог в AI Workspace" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Проверить подключение" }));
    const link = await screen.findByRole("link", { name: "Открыть диалог в AI Workspace" });
    expect(link.getAttribute("href")).toBe("/workspace?thread=found-thread");
    expect(api.attachTelegramOrigin).toHaveBeenCalledTimes(1);
  });
});
