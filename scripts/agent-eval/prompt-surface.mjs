#!/usr/bin/env node
/**
 * Render or check the prompt surface pi-gui owns (guidance text + tool declarations).
 *
 *   node scripts/agent-eval/prompt-surface.mjs --write   # regenerate the committed fixture
 *   node scripts/agent-eval/prompt-surface.mjs --check   # compare, exit 1 on drift
 *
 * This is the same render the driver test uses; the script exists so the fixture can be
 * regenerated after a deliberate wording or tool change without editing JSON by hand.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderPromptSurfaceJson } from "../../packages/pi-sdk-driver/dist/prompt-surface.js";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const fixture = join(
  repoRoot,
  "packages",
  "pi-sdk-driver",
  "test",
  "fixtures",
  "prompt-surface.json",
);
const mode = process.argv[2] ?? "--check";

const rendered = renderPromptSurfaceJson();

if (mode === "--write") {
  writeFileSync(fixture, rendered);
  console.log(`wrote ${fixture} (${rendered.length} chars)`);
  process.exit(0);
}

const committed = readFileSync(fixture, "utf8");
if (rendered === committed) {
  console.log(`prompt surface is current (${rendered.length} chars)`);
  process.exit(0);
}

const renderedLines = rendered.split("\n");
const committedLines = committed.split("\n");
const line = renderedLines.findIndex((value, index) => value !== committedLines[index]);
console.error(`prompt surface drifted at line ${line + 1}:`);
console.error(`  committed: ${JSON.stringify((committedLines[line] ?? "").slice(0, 200))}`);
console.error(`  rendered:  ${JSON.stringify((renderedLines[line] ?? "").slice(0, 200))}`);
console.error(
  "Review the change, then regenerate: node scripts/agent-eval/prompt-surface.mjs --write",
);
process.exit(1);
