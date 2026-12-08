import { describe, expect, it } from "vitest";
import { cabinetNav, primaryNav } from "./nav";

describe("cabinet navigation", () => {
  it("shows Workspace only when enabled and keeps demo documents in the preview", () => {
    expect(cabinetNav(false).map(({ href }) => href)).toEqual(["/", "/projects"]);
    expect(cabinetNav(true).map(({ href }) => href)).toEqual(["/", "/workspace", "/projects"]);
    expect(primaryNav.map(({ href }) => href)).toContain("/documents");
  });
});
