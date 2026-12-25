// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { allowedScopes, clearTabDrafts, DRAFT_TTL, reconcileTabDrafts, removeSubmittedDraft,
  saveTabDraft, sweepTabDrafts, TAB_DRAFTS_ENABLED } from "./tabDrafts";
import { fixtures } from "@/lib/api/v2/fixtures";
import { presentWorkspaceProject } from "@/lib/api/v2/presenters";
import type { WorkspaceV2State } from "./v2/controller";

const target = { scope: "org:p:new", version: "2:3" };
const allowed = new Map([[target.scope, target.version]]);
const get = (session = "s") => reconcileTabDrafts(session, "org", allowed, target.scope);
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it("is disabled in the cabinet by default", () => expect(TAB_DRAFTS_ENABLED).toBe(false));

it("expires at 24 hours without renewing on read, rejects clock rollback", () => {
  vi.useFakeTimers();
  const now = Date.now();
  saveTabDraft("s", target, "А", true);
  vi.setSystemTime(now + DRAFT_TTL - 1);
  expect(get()?.image).toBe(true);
  expect(sweepTabDrafts("s")).toBe(1);
  vi.setSystemTime(now + DRAFT_TTL);
  expect(get()).toBeUndefined();
  saveTabDraft("s", target, "Б", false);
  vi.setSystemTime(now);
  expect(get()).toBeUndefined();
});

it("partitions organizations, invalidates a changed version and ignores a stale completion", () => {
  saveTabDraft("s", target, "Вопрос", false, Date.now() - 10);
  const old = get()!;
  saveTabDraft("s", target, "Правка", false);
  removeSubmittedDraft("s", target.scope, old.saved);
  expect(reconcileTabDrafts("s", "org2", new Map(), target.scope)).toBeUndefined();
  expect(get()?.text).toBe("Правка");
  reconcileTabDrafts("s", "org", new Map([[target.scope, "2:4"]]), target.scope);
  expect(get()).toBeUndefined();
  expect(sessionStorage.length).toBe(0);
});

it("discards copies after a grant is withdrawn and excludes operation and document scopes", () => {
  const project = presentWorkspaceProject(fixtures.responses.projectsList().items[0]);
  const state = { status: "ready", orgId: "org", projects: [project], threads: [], details: {} } as unknown as WorkspaceV2State;
  const scopes = allowedScopes(state);
  expect([...scopes.keys()]).toEqual(["org:" + project.project.id + ":new"]);
  project.canSubmit = false;
  expect(allowedScopes(state).size).toBe(0);
  saveTabDraft("s", target, "Текст", false);
  reconcileTabDrafts("s", "org", allowedScopes(state), null);
  expect(get()).toBeUndefined();
});

it("bounds the cache and clears only this namespace on logout", () => {
  for (let i = 0; i < 10; i++) saveTabDraft("s", { ...target, scope: "org:p:thread:" + i }, "Текст", false);
  expect(JSON.parse(sessionStorage.getItem(sessionStorage.key(0)!)!).rows).toHaveLength(8);
  sessionStorage.setItem("other", "ok");
  clearTabDrafts();
  expect(sessionStorage.length).toBe(1);
  expect(sessionStorage.getItem("other")).toBe("ok");
});

it("fails closed on malformed data, quota, oversized text and common pasted credentials", () => {
  for (const text of ["", "т".repeat(24001), "password=example", "proof: example", "API_KEY=example",
    "https://example.test/verify#abc", "Bearer demo"]) {
    saveTabDraft("s", target, text, false);
    expect(sessionStorage.length).toBe(0);
  }
  saveTabDraft("s", target, "Старый", false);
  sessionStorage.setItem(sessionStorage.key(0)!, "{");
  expect(get()).toBeUndefined();
  saveTabDraft("s", target, "Старый", false);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  saveTabDraft("s", target, "Новый", false);
  expect(get()).toBeUndefined();
});

it.each(["navigate", "back_forward", "prerender", "reload", undefined])(
  "only accepts a previous document on reload (%s)", async type => {
    vi.resetModules();
    const drafts = await import("./tabDrafts");
    saveTabDraft("s", target, "Исходный ввод", false);
    vi.stubGlobal("performance", { getEntriesByType: () => type ? [{ type }] : [] });
    try {
      drafts.prepareTabDrafts();
      expect(get()?.text).toBe(type === "reload" ? "Исходный ввод" : undefined);
      drafts.saveTabDraft("s", target, "Новый ввод", false);
      drafts.prepareTabDrafts();
      expect(get()?.text).toBe("Новый ввод");
    } finally { vi.unstubAllGlobals(); }
  },
);

it("does not read inherited drafts if clearing storage fails", async () => {
  vi.resetModules();
  const drafts = await import("./tabDrafts");
  saveTabDraft("s", target, "Старый ввод", false);
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("denied"); });
  drafts.prepareTabDrafts();
  expect(drafts.reconcileTabDrafts("s", "org", allowed, target.scope)).toBeUndefined();
});
