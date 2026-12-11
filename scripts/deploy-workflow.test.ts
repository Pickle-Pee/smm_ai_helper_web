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
    for (const flag of [
      "CABINET_ENABLED",
      "EMAIL_AUTH_UI_ENABLED",
      "ACCOUNT_LINK_UI_ENABLED",
      "EMAIL_ATTACHMENT_UI_ENABLED",
      "PRIVACY_UI_ENABLED",
      "WORKSPACE_UI_ENABLED",
      "WORKSPACE_IMAGES_UI_ENABLED",
    ]) {
      expect(deploy.env[flag]).toContain(`vars.${flag} == 'true' && 'true' || 'false'`);
      expect(build).toContain(`--build-arg ${flag}="$${flag}"`);
    }
  });

  it("requires successful CI on the accepted main commit and checks that revision at release time", () => {
    const steps = deploy.jobs.deploy.steps;
    const gate = steps.find((step: { name?: string }) => step.name === "Verify the accepted revision and its CI");
    expect(gate.if).toBe("inputs.action == 'deploy'");
    expect(gate.run).toContain('"$CABINET_ENABLED" != true');
    expect(gate.env.RELEASE_SHA).toBe("${{ inputs.release_sha }}");
    expect(gate.run).toContain('"$RELEASE_SHA" != "$GITHUB_SHA"');
    expect(gate.run).toContain('--branch main --event push --commit "$RELEASE_SHA"');
    expect(gate.run).toContain('.conclusion == "success"');
    expect(gate.run).toContain('"$result" != "$RELEASE_SHA"');
    expect(steps.find((step: { id?: string }) => step.id === "ship").run)
      .toContain('"$current_main" != "$GITHUB_SHA"');
    expect(steps.find((step: { id?: string }) => step.id === "build").run)
      .toContain('--build-arg APP_VERSION="$GITHUB_SHA"');
    for (const name of ["Pre-deploy smoke test (local container)", "Public smoke test"]) {
      expect(steps.find((step: { name?: string }) => step.name === name).run).toContain('"$GITHUB_SHA"');
    }
  });

  it("passes manual rollback input through an environment variable and guards automatic rollback", () => {
    const steps = deploy.jobs.deploy.steps;
    const manual = steps.find((step: { name?: string }) => step.name === "Status / rollback");
    expect(manual.env.ROLLBACK_TAG).toBe("${{ inputs.rollback_tag }}");
    expect(manual.run).not.toContain("${{");
    expect(manual.run).toContain('ssh target "rollback $ROLLBACK_TAG"');
    const automatic = steps.find((step: { name?: string }) => step.name === "Roll back on failed public smoke test");
    expect(automatic.run).toBe('ssh target "rollback-current ${{ steps.build.outputs.tag }}"');
  });
});
