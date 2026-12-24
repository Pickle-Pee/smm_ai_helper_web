// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CabinetUsage } from "./CabinetUsage";

const { api, capability, context } = vi.hoisted(() => ({
  api: { getUsage: vi.fn() },
  capability: { usage: true },
  context: { organization: { organization: { id: "org" }, role: "owner" } },
}));

vi.mock("./CabinetSession", () => ({ useCabinetSession: () => ({ api, me: { features: capability } }) }));
vi.mock("@/features/projects/cabinet", async (original) => ({
  ...await original<typeof import("@/features/projects/cabinet")>(),
  useCabinetProjects: () => context,
}));

beforeEach(() => {
  capability.usage = true;
  context.organization.role = "owner";
  api.getUsage.mockReset();
});
afterEach(cleanup);

describe("owner's Workspace usage", () => {
  it("reads actual scope and preserves unknown counters", async () => {
    api.getUsage.mockResolvedValue({
      org_id: "org",
      allowance: { access_enabled: true, subscription_state: "active", member_request_limit: 50, organization_request_limit: 10, organization_image_limit: null },
      totals: { requests: 3, image_requests: 1, calls: 5, unresolved_calls: 1, input_tokens: 123, cached_input_tokens: null, output_tokens: 10,
                image_outputs: 1, projects_created: 2, documents_created: 1, responses_saved: 3 },
      models: [{ model: "actual-model", calls: 5 }],
    });
    render(<CabinetUsage />);
    expect(await screen.findByText("actual-model — 5")).toBeTruthy();
    expect(screen.getByText("3 из 10")).toBeTruthy();
    expect(screen.getByText(/Счётчик не подтверждает списание/)).toBeTruthy();
    expect(screen.getByText("Нет данных")).toBeTruthy();
    expect(api.getUsage).toHaveBeenCalledWith("org", expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it("does not fetch when the feature or owner's role is missing", () => {
    context.organization.role = "editor";
    const view = render(<CabinetUsage />);
    expect(api.getUsage).not.toHaveBeenCalled();
    context.organization.role = "owner";
    capability.usage = false;
    view.rerender(<CabinetUsage />);
    expect(api.getUsage).not.toHaveBeenCalled();
  });

  it("does not render a response for another organization", async () => {
    api.getUsage.mockResolvedValue({ org_id: "foreign" });
    render(<CabinetUsage />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Доступ к Workspace открыт")).toBeNull();
  });
});
