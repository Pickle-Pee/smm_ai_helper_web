import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

describe("production workflow", () => {
  const deploy = parse(readFileSync(resolve(".github/workflows/deploy.yml"), "utf8"));

  it("requires a manual dispatch from main and an enabled repository variable", () => {
    expect(Object.keys(deploy.on)).toEqual(["workflow_dispatch"]);
    expect(deploy.on.workflow_dispatch.inputs.action.options).toEqual(["deploy", "rollback", "status"]);
    expect(deploy.jobs.deploy.if).toBe("vars.DEPLOY_ENABLED == 'true' && github.ref == 'refs/heads/main'");
    expect(deploy.jobs.deploy.steps.find((step: { id?: string }) => step.id === "ship").if)
      .toBe("inputs.action == 'deploy'");
  });

  it("passes the same opt-in UI settings to the image and smoke tests", () => {
    const build = deploy.jobs.deploy.steps.find((step: { id?: string }) => step.id === "build").run;
    for (const flag of ["CABINET_ENABLED", "EMAIL_AUTH_UI_ENABLED", "ACCOUNT_LINK_UI_ENABLED", "EMAIL_ATTACHMENT_UI_ENABLED"]) {
      expect(deploy.env[flag]).toContain(`vars.${flag} == 'true' && 'true' || 'false'`);
      expect(build).toContain(`--build-arg ${flag}="$${flag}"`);
    }
  });
});
