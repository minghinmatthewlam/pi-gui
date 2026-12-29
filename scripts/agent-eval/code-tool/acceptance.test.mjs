import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..", "..");
const artifacts = join(repoRoot, ".artifacts", "agent-eval", "code-tool");
const provider = process.env.PI_PROVIDER?.trim() || "opencode1";
const modelId = process.env.PI_MODEL?.trim() || "deepseek-v4.1-flash";
const currentModel = `${provider}/${modelId}`;

function latestCloudSummary() {
  if (!existsSync(artifacts)) return null;
  const matches = readdirSync(artifacts)
    .filter((name) => name.startsWith("summary-") && name.endsWith(".json"))
    .map((name) => {
      const path = join(artifacts, name);
      try {
        return {
          path,
          mtimeMs: statSync(path).mtimeMs,
          data: JSON.parse(readFileSync(path, "utf8")),
        };
      } catch {
        return null;
      }
    })
    .filter((entry) => entry && entry.data?.config?.model === currentModel)
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  return matches[0]?.data ?? null;
}

test("Cloud model code-tool runner nav/related проходит 3/3 и токены related не выросли", (t) => {
  const data = latestCloudSummary();
  if (!data) {
    t.skip(
      `Run node scripts/agent-eval/code-tool/runner.mjs --model ${currentModel} --reps 3 --task all first.`,
    );
    return;
  }
  const { config, summary } = data;
  assert.equal(config.model, currentModel);
  const nav = summary.nav?.candidate;
  const related = summary.related?.candidate;
  const baselineRelated = summary.related?.baseline;
  assert.ok(nav && related, "summary must contain nav and related candidate arms");
  assert.equal(nav.passed, nav.runs);
  assert.ok(nav.runs >= 3, `nav runs ${nav.runs}`);
  assert.equal(related.passed, related.runs);
  assert.ok(related.runs >= 3, `related runs ${related.runs}`);
  if (baselineRelated?.runs) {
    assert.ok(
      related.medianTokens <= baselineRelated.medianTokens,
      `related tokens ${related.medianTokens} > baseline ${baselineRelated.medianTokens}`,
    );
    assert.ok(
      related.medianWallMs <= baselineRelated.medianWallMs,
      `related wall ${related.medianWallMs}ms > baseline ${baselineRelated.medianWallMs}ms`,
    );
  }
  console.log(
    JSON.stringify({
      cloudCode: {
        model: config.model,
        nav: { tokens: nav.medianTokens, wallMs: nav.medianWallMs, pass: nav.passed },
        related: {
          tokens: related.medianTokens,
          wallMs: related.medianWallMs,
          pass: related.passed,
          toolCalls: related.medianToolCalls,
        },
        baselineRelated: baselineRelated
          ? {
              tokens: baselineRelated.medianTokens,
              wallMs: baselineRelated.medianWallMs,
              toolCalls: baselineRelated.medianToolCalls,
            }
          : null,
      },
    }),
  );
});

test("code benchmark: related fast, Node fallback без ripgrep ≥30% быстрее, refs/def те же", () => {
  const output = execFileSync(process.execPath, ["scripts/agent-eval/code-tool/benchmark.mjs"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 120_000,
  });
  const report = JSON.parse(output);
  assert.ok(report.rows.related.coldMs <= 150, `related coldMs ${report.rows.related.coldMs}`);
  assert.ok(report.rows.related.bytes <= 900, `related bytes ${report.rows.related.bytes}`);
  assert.ok(
    report.rows.batch.sharedColdMs < report.rows.batch.separateColdMs,
    `shared ${report.rows.batch.sharedColdMs}ms vs separate ${report.rows.batch.separateColdMs}ms`,
  );
  assert.ok(
    report.rows.fallbackRefs.ms <= 360,
    `fallback refs ${report.rows.fallbackRefs.ms}ms > 360ms (baseline 520-630ms)`,
  );
  assert.equal(report.rows.fallbackRefs.total, report.rows.refs.total);
  console.log(
    JSON.stringify({
      codePerf: {
        relatedMs: report.rows.related.coldMs,
        mapMs: report.rows.map.coldMs,
        refsMs: report.rows.refs.coldMs,
        sharedBatchMs: report.rows.batch.sharedColdMs,
        separateBatchMs: report.rows.batch.separateColdMs,
        fallbackRefsMs: report.rows.fallbackRefs.ms,
        warm300AvgMs: report.warm300AvgMs,
      },
    }),
  );
});

test("acceptance self-contained and fast: benchmark внутри, lint вынесен", () => {
  const source = readFileSync(fileURLToPath(import.meta.url), "utf8");
  assert.ok(source.includes("scripts/agent-eval/code-tool/benchmark.mjs"));
  const lintTools = ["es" + "lint", "pret" + "tier"];
  for (const name of lintTools) assert.ok(!source.toLowerCase().includes(name));
});

test("task-readiness NON_MUTATING_NESTED_TOOLS: read-only codemode с code сохраняет verified evidence", async () => {
  const { updateTaskReadiness } =
    await import("../../../packages/pi-sdk-driver/dist/task-readiness.js");
  const request = {
    id: "risk-request",
    type: "message",
    message: { role: "user", content: "Run the tests" },
  };
  const checkCall = {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "check1", name: "bash", arguments: { command: "node --test" } },
      ],
    },
  };
  const checkResult = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      toolCallId: "check1",
      isError: false,
      content: [{ type: "text", text: "ok" }],
    },
  };
  const state = updateTaskReadiness([request, checkCall, checkResult], {
    criteria: [{ id: "tests", check: "Tests pass", status: "verified", evidence: "check1" }],
  });
  const saved = { type: "custom", customType: "pi-gui.readiness.v1", data: state };
  const readOnlyCode = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "codemode",
      toolCallId: "code2",
      isError: false,
      content: [{ type: "text", text: "Script completed" }],
      nestedCalls: {
        complete: true,
        calls: [{ id: "code2/1", name: "code", status: "ok", arguments: { action: "refs" } }],
      },
    },
  };
  const after = updateTaskReadiness([request, checkCall, checkResult, saved, readOnlyCode], {
    resume: true,
  });
  assert.equal(after.criteria[0]?.status, "verified");
});

test("code и browser descriptions сокращены, prompt-surface fixture обновлён и check проходит", async () => {
  const { renderPromptSurfaceJson } =
    await import("../../../packages/pi-sdk-driver/dist/prompt-surface.js");
  const fixturePath = join(repoRoot, "packages/pi-sdk-driver/test/fixtures/prompt-surface.json");
  const rendered = renderPromptSurfaceJson();
  assert.equal(readFileSync(fixturePath, "utf8"), rendered);
  const fixture = JSON.parse(rendered);
  const code = fixture.tools.find((tool) => tool.name === "code");
  assert.ok(code, "code tool missing from prompt surface");
  assert.equal(code.exposure, "deferred");
  assert.ok(code.description.length <= 282, `code description ${code.description.length}`);
  const browserSource = readFileSync(
    join(repoRoot, "apps/desktop/electron/browser/browser-tool.ts"),
    "utf8",
  );
  const match = /description:\s*\n\s*"([^"]+)"/.exec(browserSource);
  assert.ok(match, "browser description not found");
  assert.ok(match[1].length <= 200, `browser description ${match[1].length}`);
  const snippet = /promptSnippet:\s*"([^"]+)"/.exec(browserSource);
  assert.ok(snippet, "browser promptSnippet not found");
  assert.ok(snippet[1].length <= 50, `browser promptSnippet ${snippet[1].length}`);
  console.log(
    JSON.stringify({
      tokens: {
        codeDescriptionChars: code.description.length,
        browserDescriptionChars: match[1].length,
        promptSurfaceChars: rendered.length,
      },
    }),
  );
});
