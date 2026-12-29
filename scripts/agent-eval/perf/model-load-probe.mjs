import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve, relative, isAbsolute } from "node:path";
import { freemem } from "node:os";
import { projectPointersExtension } from "../../../packages/pi-sdk-driver/dist/project-pointers.js";
const artifactRoot = resolve(".artifacts/tool-performance-2026-12-12");
const base = resolve(
  process.argv.find((arg) => arg.startsWith("--out="))?.slice(6) ??
    join(artifactRoot, "model-load"),
);
const rel = relative(artifactRoot, base);
assert.ok(rel && !isAbsolute(rel) && !rel.startsWith(".."));
const tokenLimit = Number(process.argv.find((arg) => arg.startsWith("--tokens="))?.slice(9) ?? 128);
assert.ok(Number.isSafeInteger(tokenLimit) && tokenLimit > 0 && tokenLimit <= 512);
await mkdir(base);
await writeFile(
  join(base, "run-start.json"),
  JSON.stringify({ tokenLimit, started: new Date().toISOString() }),
  { flag: "wx" },
);
const root = await mkdtemp(join(base, "workspace-"));
await mkdir(join(root, ".git"));
for (let i = 0; i < 4000; i++)
  await writeFile(
    join(root, `file-${String(i).padStart(4, "0")}.ts`),
    i === 3999 ? "export const loadProbeNeedle = true;\n" : `export const item${i} = 1;\n`,
  );
const models = await (
  await fetch("http://127.0.0.1:47831/v1/models", { signal: AbortSignal.timeout(3000) })
).json();
const model = models.data?.find((m) => m.id === "qwen4-35b-a3b-ud-q6_k_xl")?.id;
assert.ok(model, "User model must already be loaded; this script never loads models");
let tool;
await projectPointersExtension(root)({
  registerTool(value) {
    tool = value;
  },
});
const stop = new AbortController();
const check = () => {
  if (freemem() < 8 * 1024 ** 3 || process.memoryUsage().rss >= 2 * 1024 ** 3) {
    stop.abort();
    throw new Error("Resource budget exceeded; own HTTP request cancelled");
  }
};
const samples = [],
  requests = [];
async function sample(state) {
  check();
  const start = performance.now();
  const result = await tool.execute(
    "load-probe",
    { query: "loadProbeNeedle" },
    undefined,
    undefined,
    {},
  );
  assert.match(JSON.stringify(result.content), /file-3999\.ts:1:/);
  samples.push({
    state,
    start,
    end: performance.now(),
    ms: performance.now() - start,
    rss: process.memoryUsage().rss,
    freeBytes: freemem(),
  });
}
for (let i = 0; i < 5; i++) await sample("warmup");
for (let i = 0; i < 30; i++) await sample("idle-model");
let done = false,
  started;
const requestStarted = new Promise((r) => {
  started = r;
});
const load = (async () => {
  try {
    for (let i = 0; i < 4 && !done; i++) {
      check();
      const row = { start: performance.now(), tokensLimit: tokenLimit };
      requests.push(row);
      const response = await fetch("http://127.0.0.1:47831/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: "user",
              content: "Write consecutive integers from 1 to 500, separated by spaces.",
            },
          ],
          max_tokens: tokenLimit,
          temperature: 0,
          stream: true,
        }),
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(60000)]),
      });
      assert.ok(response.ok, `Model HTTP ${response.status}`);
      const reader = response.body.getReader(),
        decoder = new TextDecoder();
      let pending = "";
      let bytes = 0;
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        bytes += next.value.length;
        pending += decoder.decode(next.value, { stream: true });
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data: ") || line.includes("[DONE]")) continue;
          const data = JSON.parse(line.slice(6));
          if (data.usage) row.usage = data.usage;
          const delta = data.choices?.[0]?.delta;
          if (delta?.content || delta?.reasoning_content) {
            row.firstToken ??= performance.now();
            started();
          }
        }
        check();
      }
      row.end = performance.now();
      row.responseBytes = bytes;
    }
  } finally {
    started();
  }
})();
let error;
try {
  await Promise.race([requestStarted, load]);
  await sample("load-warmup");
  for (let i = 0; i < 30; i++) await sample("model-requests-active");
} catch (e) {
  error = String(e);
} finally {
  done = true;
  await load.catch((e) => {
    error = String(e);
  });
}
for (const sample of samples)
  sample.overlappedModelRequest = requests.some(
    (r) =>
      r.firstToken !== undefined &&
      r.end !== undefined &&
      sample.start < r.end &&
      sample.end > r.firstToken,
  );
await writeFile(
  join(base, "result.json"),
  JSON.stringify(
    {
      model,
      root,
      requests,
      samples,
      error,
      modelManagementCalls: 0,
      primaryServerUnchanged: true,
      limits: `At most four requests of ${tokenLimit} output tokens; no new model process; 8 GiB free RAM guard`,
      interpretation:
        "Own pending generation requests, not measured GPU utilization. Record actual overlap; do not treat idle tail as loaded.",
    },
    null,
    2,
  ),
);
if (error) throw new Error(error);
console.log(
  JSON.stringify({
    output: join(base, "result.json"),
    requests: requests.length,
    loadedSamples: samples.filter(
      (s) => s.state === "model-requests-active" && s.overlappedModelRequest,
    ).length,
  }),
);
