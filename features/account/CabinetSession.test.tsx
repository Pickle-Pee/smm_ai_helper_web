// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { fixtures } from "@/lib/api/v2/fixtures";
import { openPendingDb } from "@/lib/api/v2/pending-store-idb";
import type { Me } from "@/lib/api/v2/types";
import { REFRESH_SESSIONS } from "./sessionRefresh";
import { CabinetSession, useCabinetSession } from "./CabinetSession";

const api = vi.hoisted(() => ({ getMe: vi.fn(), close: vi.fn(), getCsrfToken: vi.fn(), logout: vi.fn() }));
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
afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("cabinet session revalidation", () => {
  it("rechecks the cookie after a password change even without a cross-tab channel", async () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    api.getMe.mockResolvedValue(fixtures.responses.me());
    render(<CabinetSession><p>Кабинет</p></CabinetSession>);
    await screen.findByText("Кабинет");
    const { notifySessionChange } = await import("./sessionRefresh");
    act(() => notifySessionChange());
    await waitFor(() => expect(api.getMe).toHaveBeenCalledTimes(2));
    await screen.findByText("Кабинет");
  });

  it("rechecks a peer expiry signal without signing out an already renewed cookie or echoing it", async () => {
    const post = vi.fn();
    let receive!: (event: { data: string }) => void;
    vi.stubGlobal("BroadcastChannel", class {
      postMessage = post;
      set onmessage(handler: typeof receive) { receive = handler; }
      close() {}
    });
    const me = fixtures.responses.me();
    const renewedAt = new Date(Date.parse(me.session.issued_at) + 60_000).toISOString();
    api.getMe.mockResolvedValueOnce(me).mockResolvedValueOnce({ ...me, session: { ...me.session, issued_at: renewedAt } });
    function Current() { return <p>{useCabinetSession().me.session.issued_at}</p>; }
    render(<CabinetSession><Current /></CabinetSession>);
    await screen.findByText(me.session.issued_at);
    act(() => receive({ data: REFRESH_SESSIONS }));
    await screen.findByText(renewedAt);
    expect(api.getMe).toHaveBeenCalledTimes(2);
    expect(post).not.toHaveBeenCalled();
  });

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
    const postMessage = vi.fn();
    vi.stubGlobal("BroadcastChannel", class {
      postMessage = postMessage;
      close() {}
    });
    let finish!: (value: Me) => void;
    api.getMe.mockResolvedValueOnce(me).mockImplementationOnce(() => new Promise<Me>((resolve) => { finish = resolve; }));
    render(<CabinetSession><input aria-label="Приватный черновик" /></CabinetSession>);
    const input = await screen.findByRole("textbox");
    const projectAttempt = "brenvio:create-project:" + me.user.id + ":org";
    sessionStorage.setItem(projectAttempt, "pending");
    const draft = "brenvio:document-draft:" + me.user.id + ":org:project:document";
    const intent = "brenvio:document-ai:" + me.user.id + ":suggestion";
    const otherDraft = "brenvio:document-draft:" + (me.user.id + 1) + ":org:project:document";
    sessionStorage.setItem(draft, "temporary local draft");
    sessionStorage.setItem(intent, "temporary local selection");
    sessionStorage.setItem(otherDraft, "other account draft");

    fireEvent(window, new Event("pagehide"));
    expect(screen.queryByRole("textbox")).toBeNull();
    const restore = new Event("pageshow");
    Object.defineProperty(restore, "persisted", { value: true });
    fireEvent(window, restore);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(input.isConnected).toBe(true);

    // jsdom reports real navigation as unimplemented. Verify that private contents are gone before it completes.
    vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => navigation.revoke());
    expect(input.isConnected).toBe(false);
    expect(api.close).toHaveBeenCalledOnce();
    navigation.revoke();
    expect(postMessage.mock.calls).toEqual([[REFRESH_SESSIONS]]);
    expect(sessionStorage.getItem(projectAttempt)).toBeNull();
    expect(sessionStorage.getItem(draft)).toBeNull();
    expect(sessionStorage.getItem(intent)).toBeNull();
    expect(sessionStorage.getItem(otherDraft)).toBe("other account draft");
    await act(async () => finish(me));
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.focus(window);
    await waitFor(() => expect(api.getMe).toHaveBeenCalledTimes(2));
  });
});

it("clears the signed-out principal's queued data across organizations after a server-confirmed sign-out", async () => {
  const factory = new IDBFactory();
  vi.stubGlobal("indexedDB", factory);
  const me = fixtures.responses.me();
  const userId = String(me.user.id);
  const otherId = String(me.user.id + 1);
  const db = await openPendingDb(factory);
  try {
    const seed = db.transaction("records", "readwrite");
    const complete = new Promise<void>((resolve, reject) => {
      seed.oncomplete = () => resolve();
      seed.onabort = () => reject(seed.error);
    });
    for (const [ownerId, org] of [[userId, "first"], [userId, "second"], [otherId, "first"]]) {
      seed.objectStore("records").put({
        scope: `u:${ownerId}|o:${org}`,
        userId: ownerId,
        requestKey: "synthetic-pending-record",
      });
    }
    await complete;

    api.getMe.mockResolvedValueOnce(me);
    function ConfirmedSignOut() {
      const session = useCabinetSession();
      return <button onClick={session.completeLogout}>Подтвердить выход</button>;
    }
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<CabinetSession><ConfirmedSignOut /></CabinetSession>);
    fireEvent.click(await screen.findByRole("button", { name: "Подтвердить выход" }));

    expect(screen.queryByRole("button", { name: "Подтвердить выход" })).toBeNull();
    await waitFor(async () => {
      const request = db.transaction("records").objectStore("records").getAll();
      const rows = await new Promise<Array<{ userId: string }>>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      expect(rows.map((row) => row.userId)).toEqual([otherId]);
    });
  } finally {
    db.close();
  }
});
