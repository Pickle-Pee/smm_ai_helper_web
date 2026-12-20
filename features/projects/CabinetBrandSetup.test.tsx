// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixtures } from "@/lib/api/v2/fixtures";
import { CabinetProjectsView } from "./CabinetProjectsView";

const { createProject, push, reloadProjects } = vi.hoisted(() => ({
  createProject: vi.fn(), push: vi.fn(), reloadProjects: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/features/account/CabinetSession", () => ({
  useCabinetSession: () => ({ api: { createProject }, me: fixtures.responses.me() }),
}));
vi.mock("./cabinet", async (load) => {
  const actual = await load<typeof import("./cabinet")>();
  return {
    ...actual,
    useCabinetProjects: () => {
      const items = fixtures.responses.orgs().items;
      return {
        organization: items[0], memberships: { status: "ready", data: items },
        projects: { status: "ready", data: [] }, reloadProjects,
      };
    },
  };
});

describe("optional B4 brand setup", () => {
  beforeEach(() => {
    createProject.mockReset().mockResolvedValue(fixtures.responses.project());
    push.mockReset();
  });
  afterEach(cleanup);

  it("keeps optional business context out of the URL on native form submission", () => {
    render(<CabinetProjectsView initialBrandSetup />);
    expect(screen.getByLabelText("Продукт").closest("form")?.method).toBe("post");
  });

  it("creates the project and its initial brand with a single idempotent request", async () => {
    const orgId = fixtures.responses.orgs().items[0].organization.id;
    render(<CabinetProjectsView initialBrandSetup />);
    fireEvent.change(screen.getByLabelText(/^Название проекта/), { target: { value: "Студия" } });
    fireEvent.change(screen.getByLabelText("Продукт"), { target: { value: "Дизайн" } });
    fireEvent.change(screen.getByLabelText("Аудитория"), { target: { value: "Малый бизнес" } });
    fireEvent.change(screen.getByLabelText("Цель"), { target: { value: "Больше заявок" } });
    fireEvent.click(screen.getByRole("button", { name: "Создать проект" }));
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(createProject).toHaveBeenCalledOnce();
    expect(createProject.mock.calls[0].slice(0, 3)).toEqual([
      orgId,
      { name: "Студия", status: "active", brand: { product_description: "Дизайн", audience: "Малый бизнес", goals: ["Больше заявок"] } },
      expect.any(String),
    ]);
  });

  it("allows cancelling onboarding or creating a project with no brand context", async () => {
    render(<CabinetProjectsView initialBrandSetup />);
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(createProject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Новый проект" }));
    fireEvent.change(screen.getByLabelText(/^Название проекта/), { target: { value: "Без анкеты" } });
    fireEvent.click(screen.getByRole("button", { name: "Создать проект" }));
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(createProject.mock.calls[0][1]).toEqual({ name: "Без анкеты", status: "active" });
  });
});
