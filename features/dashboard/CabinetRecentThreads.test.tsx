// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CabinetRecentThreads } from "./CabinetRecentThreads";

const { listThreads, context } = vi.hoisted(() => ({
  listThreads: vi.fn(),
  context: {
    organization: { organization: { id: "org" } },
    projects: { status: "ready", data: [{ id: "one", name: "Первый", status: "active", permissions: { can_submit: true } },
      { id: "two", name: "Второй", status: "active", permissions: { can_submit: false } },
      { id: "archived", name: "В архиве", status: "archived", permissions: { can_submit: true } }] },
  },
}));

vi.mock("@/features/account/CabinetSession", () => {
  const session = { api: { listThreads } };
  return { useCabinetSession: () => session };
});
vi.mock("@/features/projects/cabinet", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/features/projects/cabinet")>(),
  useCabinetProjects: () => context,
}));

function page(project: string, title: string, org = "org") {
  return { items: [{ id: project + "-thread", org_id: org, project_id: project, title, updated_at: "2026-12-09T00:00:00Z" }] };
}

beforeEach(() => listThreads.mockReset());
afterEach(cleanup);

describe("cabinet recent threads", () => {
  it("uses only the selected project's first page and opens the stored thread", async () => {
    listThreads.mockResolvedValueOnce(page("one", "Первый результат")).mockResolvedValueOnce(page("two", "Второй результат"));
    render(<CabinetRecentThreads />);
    expect((await screen.findByRole("link", { name: "Первый результат" })).getAttribute("href")).toBe("/workspace?thread=one-thread");
    expect(listThreads.mock.calls.map(([id, query]) => [id, query])).toEqual([["one", { limit: 5 }]]);
    expect(screen.getByRole("link", { name: "Новый диалог" }).getAttribute("href")).toBe("/workspace?new=1&project=one");

    fireEvent.change(screen.getByLabelText("Проект для истории диалогов"), { target: { value: "two" } });
    expect(screen.queryByText("Первый результат")).toBeNull();
    expect((await screen.findByRole("link", { name: "Второй результат" })).getAttribute("href")).toBe("/workspace?thread=two-thread");
    expect(screen.queryByRole("link", { name: "Новый диалог" })).toBeNull();

    listThreads.mockResolvedValueOnce(page("archived", "Архивный результат"));
    fireEvent.change(screen.getByLabelText("Проект для истории диалогов"), { target: { value: "archived" } });
    expect(await screen.findByRole("link", { name: "Архивный результат" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Новый диалог" })).toBeNull();
  });

  it("ignores an earlier response when the user switches projects", async () => {
    let finish!: (value: ReturnType<typeof page>) => void;
    listThreads.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce({ items: [] });
    render(<CabinetRecentThreads />);
    await waitFor(() => expect(listThreads).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText("Проект для истории диалогов"), { target: { value: "two" } });
    expect(await screen.findByText("В проекте пока нет диалогов")).toBeTruthy();
    await act(async () => finish(page("one", "Устаревший результат")));
    expect(screen.queryByText("Устаревший результат")).toBeNull();
  });

  it("withholds entries outside the requested organization or project and offers a retry", async () => {
    listThreads.mockResolvedValueOnce(page("one", "Чужой результат", "other"))
      .mockResolvedValueOnce(page("two", "Результат из другого проекта"))
      .mockResolvedValueOnce(page("one", "Доступный результат"));
    render(<CabinetRecentThreads />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Чужой результат")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Результат из другого проекта")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    expect(await screen.findByRole("link", { name: "Доступный результат" })).toBeTruthy();
  });
});
