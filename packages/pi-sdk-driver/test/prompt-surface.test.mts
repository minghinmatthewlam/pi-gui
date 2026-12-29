import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { renderPromptSurfaceJson } from "../dist/prompt-surface.js";

const fixturePath = join(
  dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "prompt-surface.json",
);

function firstDifference(actual: string, expected: string): string {
  const actualLines = actual.split("\n");
  const expectedLines = expected.split("\n");
  const limit = Math.max(actualLines.length, expectedLines.length);
  for (let index = 0; index < limit; index += 1) {
    const left = actualLines[index] ?? "";
    const right = expectedLines[index] ?? "";
    if (left !== right) {
      return [
        `first difference at line ${index + 1}:`,
        `  committed: ${JSON.stringify(right.slice(0, 200))}`,
        `  rendered:  ${JSON.stringify(left.slice(0, 200))}`,
      ].join("\n");
    }
  }
  return "files differ only in trailing content";
}

await test("the committed prompt surface matches what the driver renders", () => {
  const rendered = renderPromptSurfaceJson();
  const committed = readFileSync(fixturePath, "utf8");

  assert.equal(
    rendered,
    committed,
    [
      "The prompt surface or a registered tool declaration changed.",
      "Review the diff, then regenerate deliberately:",
      "  node scripts/agent-eval/prompt-surface.mjs --write",
      firstDifference(rendered, committed),
    ].join("\n"),
  );
});

await test("the prompt surface render is deterministic and machine-independent", () => {
  const first = renderPromptSurfaceJson();
  const second = renderPromptSurfaceJson();
  assert.equal(first, second, "two renders in one process must be byte-identical");

  for (const machinePath of [
    process.cwd(),
    process.env.USERPROFILE ?? "",
    process.env.HOME ?? "",
  ]) {
    if (!machinePath) continue;
    assert.equal(
      first.includes(machinePath.replaceAll("\\", "/")),
      false,
      `the fixture must not embed the machine path ${machinePath}`,
    );
  }
  assert.equal(/\b20\d{2}-\d{2}-\d{2}T\d{2}:/.test(first), false, "no timestamps in the surface");
});

await test("every registered tool has a description and a JSON schema", () => {
  const surface = JSON.parse(renderPromptSurfaceJson()) as {
    guidance: { full: string; compact: string };
    tools: Array<{
      name: string;
      description: string;
      parameters: unknown;
      exposure: string;
      defaultActive: boolean;
    }>;
  };
  assert.ok(surface.tools.length >= 8, "the surface should include the working set");
  for (const tool of surface.tools) {
    assert.ok(tool.name.length > 0);
    assert.ok(tool.description.length > 0, `${tool.name} needs a description`);
    assert.equal(typeof tool.parameters, "object", `${tool.name} needs parameters`);
  }
  const checklist = surface.tools.find((tool) => tool.name === "task_checklist");
  assert.equal(checklist?.exposure, "deferred");
  assert.equal(checklist?.defaultActive, false);
  assert.doesNotMatch(surface.guidance.full, /task_checklist/);
  assert.doesNotMatch(surface.guidance.compact, /task_checklist/);
  assert.ok(
    surface.guidance.full.length - surface.guidance.compact.length >= 1500,
    "bounded-window guidance stays materially smaller than the full profile",
  );
  assert.ok(surface.guidance.full.length <= 13_000);
  assert.ok(surface.guidance.compact.length <= 10_000);
});
