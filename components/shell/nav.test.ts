import { describe, expect, it } from "vitest";
import { cabinetNav, primaryNav } from "./nav";

describe("cabinet navigation", () => {
  it("shows Workspace only when enabled and keeps demo documents in the preview", () => {
    expect(cabinetNav(false).map(({ href }) => href)).toEqual(["/", "/projects"]);
    expect(cabinetNav(true).map(({ href }) => href)).toEqual(["/", "/workspace", "/projects"]);
    expect(cabinetNav(false, true).map(({ href }) => href)).toEqual(["/", "/projects", "/documents"]);
    expect(primaryNav.map(({ href }) => href)).toContain("/documents");
  });
});
