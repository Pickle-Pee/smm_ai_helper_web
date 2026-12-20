// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { clearProjectAttempts, readProjectAttempt, storeProjectAttempt, type ProjectAttempt } from "./projectAttempt";

const attempt: ProjectAttempt = {
  key: "550e8400-e29b-41d4-a716-446655440000",
  body: { name: "Студия", status: "draft", brand: { goals: ["Записи"], audience: "Местные жители" } },
};

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it("isolates pending project creation by owner and organization and supports explicit dismissal", () => {
  expect(storeProjectAttempt(1, "org", attempt)).toBe(true);
  expect(readProjectAttempt(2, "org")).toBeNull();
  expect(readProjectAttempt(1, "other")).toBeNull();
  storeProjectAttempt(2, "org", attempt);
  clearProjectAttempts(1);
  expect(readProjectAttempt(1, "org")).toBeNull();
  expect(readProjectAttempt(2, "org")).toEqual(attempt);
  storeProjectAttempt(2, "org", null);
  expect(readProjectAttempt(2, "org")).toBeNull();
});

it("does not restore malformed attempts and reports unavailable storage", () => {
  sessionStorage.setItem("brenvio:create-project:1:org", JSON.stringify({ ...attempt, body: { name: 7 } }));
  expect(readProjectAttempt(1, "org")).toBeNull();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  expect(storeProjectAttempt(1, "org", attempt)).toBe(false);
});
