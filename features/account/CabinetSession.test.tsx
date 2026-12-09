// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fixtures } from "@/lib/api/v2/fixtures";
import type { Me } from "@/lib/api/v2/types";
import { CabinetSession } from "./CabinetSession";

const api = vi.hoisted(() => ({ getMe: vi.fn() }));
const navigation = vi.hoisted(() => ({ revoke: () => {} }));
vi.mock("@/lib/api/v2/cabinet", () => ({
  createCabinetApi(onUnauthenticated: () => void) {
    navigation.revoke = onUnauthenticated;
    return api;
  },
}));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
beforeEach(() => api.getMe.mockReset());
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("cabinet session revalidation", () => {
  it("keeps a form mounted through a transient focus failure while the cabinet is inaccessible", async () => {
    const me = fixtures.responses.me();
    api.getMe.mockResolvedValueOnce(me).mockRejectedValueOnce(new Error("network unavailable")).mockResolvedValueOnce(me);
    render(<CabinetSession><input aria-label="Контекст бренда" /></CabinetSession>);
    const input = (await screen.findByRole("textbox", { name: "Контекст бренда" })) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Несохранённое описание" } });

    fireEvent.focus(window);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Проверка сессии" }).hasAttribute("open")).toBe(true);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(input.closest("[hidden]")).not.toBeNull();
    expect(input.closest("[inert]")).not.toBeNull();
    expect(input.isConnected).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    expect(await screen.findByRole("textbox")).toBe(input);
    expect(input.value).toBe("Несохранённое описание");
  });

  it("blocks bfcache content until revalidated and ignores late revalidation after the session is revoked", async () => {
    const me = fixtures.responses.me();
    let finish!: (value: Me) => void;
    api.getMe.mockResolvedValueOnce(me).mockImplementationOnce(() => new Promise<Me>((resolve) => { finish = resolve; }));
    render(<CabinetSession><input aria-label="Приватный черновик" /></CabinetSession>);
    const input = await screen.findByRole("textbox");
    const restore = new Event("pageshow");
    Object.defineProperty(restore, "persisted", { value: true });
    fireEvent(window, restore);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(input.isConnected).toBe(true);

    // jsdom reports real navigation as unimplemented. Verify that private contents are gone before it completes.
    vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => navigation.revoke());
    expect(input.isConnected).toBe(false);
    await act(async () => finish(me));
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.focus(window);
    await waitFor(() => expect(api.getMe).toHaveBeenCalledTimes(2));
  });
});
