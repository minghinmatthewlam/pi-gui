import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkWorkspaceTypechecks } from "./check-workspace-typechecks.mjs";

test("validates typecheck commands for workspaces returned by pnpm discovery", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "pi-gui-workspaces-"));
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "fixture", private: true }),
  );
  writeFileSync(path.join(root, "pnpm-workspace.yaml"), "packages:\n  - modules/*\n");
  const workspace = path.join(root, "modules/new-workspace");
  mkdirSync(workspace, { recursive: true });
  const manifest = path.join(workspace, "package.json");
  // The guard requires a pnpm executable. A Node stub provides the workspace
  // list so this unit test also works when run directly with `node --test`.
  const pnpmStub = path.join(root, "pnpm-stub.mjs");
  writeFileSync(
    pnpmStub,
    [
      'import assert from "node:assert/strict";',
      'assert.deepEqual(process.argv.slice(2), ["-r", "list", "--depth", "-1", "--json"]);',
      `console.log(${JSON.stringify(JSON.stringify([{ path: root }, { path: workspace }]))});`,
    ].join("\n"),
  );
  for (const scripts of [{}, { typecheck: " " }]) {
    writeFileSync(manifest, JSON.stringify({ name: "new-workspace", scripts }));
    const result = checkWorkspaceTypechecks(root, pnpmStub);
    assert.equal(result.count, 1);
    assert.match(
      result.failures.join("\n"),
      /modules[\\/]new-workspace[\\/]package\.json: missing scripts\.typecheck/,
    );
  }
  writeFileSync(
    manifest,
    JSON.stringify({ name: "new-workspace", scripts: { typecheck: "tsc --noEmit" } }),
  );
  assert.deepEqual(checkWorkspaceTypechecks(root, pnpmStub).failures, []);
});
