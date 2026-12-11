// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectedAccounts } from "./ConnectedAccounts";

const session = vi.hoisted(() => ({
  me: { user: { id: 8 }, identities: [], features: { telegram_history: false } },
  api: { getAccountLinkStatus: vi.fn() },
}));
vi.mock("./CabinetSession", () => ({ useCabinetSession: () => session }));

beforeEach(() => {
  session.me.features.telegram_history = false;
  session.api.getAccountLinkStatus.mockReset();
});
afterEach(cleanup);

describe("Telegram archive navigation", () => {
  it("only offers archive navigation when the server session projects archive availability and the live link exists", async () => {
    session.api.getAccountLinkStatus.mockResolvedValue({ schema_version: "web_api.v2", linked: true, kind: "two_owners" });
    const { rerender } = render(<ConnectedAccounts />);
    expect(await screen.findByText("Telegram подключён.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Открыть архив Telegram" })).toBeNull();

    session.me.features.telegram_history = true;
    rerender(<ConnectedAccounts />);
    expect(screen.getByRole("link", { name: "Открыть архив Telegram" }).getAttribute("href")).toBe("/telegram-archive");
  });

  it("offers linking and withholds the archive when no Telegram link exists", async () => {
    session.me.features.telegram_history = true;
    session.api.getAccountLinkStatus.mockResolvedValue({ schema_version: "web_api.v2", linked: false });
    render(<ConnectedAccounts />);
    expect(await screen.findByRole("link", { name: "Подключить Telegram" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Открыть архив Telegram" })).toBeNull();
  });
});
