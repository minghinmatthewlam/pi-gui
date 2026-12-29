/**
 * Direct (model-free) benchmark of the generic `code` tool: cold/warm latency, scan-cache
 * reuse, response size and RSS on a synthetic large repository (or --repo <path>).
 *
 *   node scripts/agent-eval/code-tool/benchmark.mjs
 *   node scripts/agent-eval/code-tool/benchmark.mjs --repo .
 */
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  runCodeTool,
  clearCodeCaches,
  codeCacheStats,
} from "../../../packages/pi-sdk-driver/dist/project-code.js";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..", "..");
const arg = (name, fallback) =>
  process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const outDir = resolve(repoRoot, ".artifacts", "agent-eval", "code-tool");
mkdirSync(outDir, { recursive: true });

function buildSyntheticRepo(root, directories = 40, perDirectory = 20) {
  mkdirSync(root, { recursive: true });
  for (let dir = 0; dir < directories; dir += 1) {
    const directory = join(root, `src/module${String(dir).padStart(2, "0")}`);
    mkdirSync(directory, { recursive: true });
    for (let file = 0; file < perDirectory; file += 1) {
      const index = dir * perDirectory + file;
      const body = [
        `import { computeShared } from "../shared/math";`,
        ``,
        `export interface Item${index} {`,
        `  readonly id: string;`,
        `  readonly value: number;`,
        `}`,
        ``,
        `export class Service${index} {`,
        `  async handle${index}(item: Item${index}): Promise<number> {`,
        `    const scaled = computeShared(item.value);`,
        `    return scaled + ${file};`,
        `  }`,
        `}`,
        ``,
        `export function helper${index}(value: number): number {`,
        `  const delta${index} = value * 2;`,
        `  return computeShared(delta${index});`,
        `}`,
        ...Array.from(
          { length: 20 },
          (_, line) => `const padding_${index}_${line} = "row-${index}-${line}-${"x".repeat(24)}";`,
        ),
      ].join("\n");
      writeFileSync(
        join(directory, `file${String(file).padStart(2, "0")}.ts`),
        `${body}\n`,
        "utf8",
      );
    }
  }
  mkdirSync(join(root, "src/shared"), { recursive: true });
  writeFileSync(
    join(root, "src/shared/math.ts"),
    `export function computeShared(value: number): number {\n  return value * 2 + 1;\n}\n`,
    "utf8",
  );
  const noiseDir = join(root, "node_modules/noise");
  mkdirSync(noiseDir, { recursive: true });
  writeFileSync(
    join(noiseDir, "index.js"),
    "export function computeShared() { return 0; }\n",
    "utf8",
  );
  writeFileSync(join(root, ".env"), "SECRET=computeShared\n", "utf8");
}

const rss = () => Math.round(process.memoryUsage().rss / 1024 / 1024);
const time = async (fn) => {
  const started = performance.now();
  const value = await fn();
  return { value, ms: Math.round((performance.now() - started) * 10) / 10 };
};

const repoArg = arg("repo", "");
let root = repoArg
  ? resolve(repoRoot, repoArg)
  : join(tmpdir(), "pi-gui-code-bench", `repo-${Date.now()}`);
let synthetic = false;
if (!repoArg) {
  buildSyntheticRepo(root);
  synthetic = true;
}
const symbol = synthetic ? "helper77" : "projectPointersExtension";
const file = synthetic
  ? "src/module03/file17.ts"
  : "packages/pi-sdk-driver/src/project-pointers.ts";

const rssStart = rss();
const rows = {};

clearCodeCaches();
const mapCold = await time(() => runCodeTool(root, { action: "map", budget_tokens: 512 }));
const mapWarm = await time(() => runCodeTool(root, { action: "map", budget_tokens: 512 }));
rows.map = {
  coldMs: mapCold.ms,
  warmMs: mapWarm.ms,
  bytes: JSON.stringify(mapCold.value).length,
  shownFiles: mapCold.value.shownFiles,
  totalFiles: mapCold.value.totalFiles,
  truncated: mapCold.value.truncated ?? false,
};

clearCodeCaches();
const refsCold = await time(() => runCodeTool(root, { action: "refs", symbol }));
const refsWarm = await time(() => runCodeTool(root, { action: "refs", symbol }));
rows.refs = {
  coldMs: refsCold.ms,
  warmMs: refsWarm.ms,
  bytes: JSON.stringify(refsCold.value).length,
  files: refsCold.value.filesTotal,
  total: refsCold.value.total,
};

// Cold separate def + refs (two scans) versus one batched run sharing the scan cache.
clearCodeCaches();
const separate = await time(async () => {
  const def = await runCodeTool(root, { action: "def", symbol });
  clearCodeCaches();
  const refs = await runCodeTool(root, { action: "refs", symbol });
  return { def, refs };
});
clearCodeCaches();
const batched = await time(() =>
  runCodeTool(root, {
    action: "run",
    steps: [
      { action: "def", symbol },
      { action: "refs", symbol },
    ],
  }),
);
const scanStats = codeCacheStats();
rows.batch = {
  separateColdMs: Math.round(separate.ms * 10) / 10,
  sharedColdMs: batched.ms,
  scanHits: scanStats.scanHits,
  scanMisses: scanStats.scanMisses,
  scanBytes: scanStats.scanBytes,
  bytes: JSON.stringify(batched.value).length,
};

clearCodeCaches();
const relatedCold = await time(() => runCodeTool(root, { action: "related", path: file }));
rows.related = {
  coldMs: relatedCold.ms,
  bytes: JSON.stringify(relatedCold.value).length,
  related: relatedCold.value.total,
};

clearCodeCaches();
const outlineCold = await time(() => runCodeTool(root, { action: "outline", path: file }));
rows.outline = {
  coldMs: outlineCold.ms,
  bytes: JSON.stringify(outlineCold.value).length,
  symbols: outlineCold.value.count,
};

// Fallback (no ripgrep) versus ripgrep for the same reference query.
clearCodeCaches();
const fallback = await time(() =>
  runCodeTool(root, { action: "refs", symbol }, { forceFallback: true, timeoutMs: 4000 }),
);
rows.fallbackRefs = {
  ms: fallback.ms,
  total: fallback.value.total,
  truncated: fallback.value.truncated ?? fallback.value.partial ?? false,
};

// Warm throughput and memory plateau over 300 queries.
clearCodeCaches();
const warmStart = performance.now();
for (let index = 0; index < 300; index += 1) await runCodeTool(root, { action: "refs", symbol });
const warmAvgMs = Math.round(((performance.now() - warmStart) / 300) * 100) / 100;
const rssAfter = rss();
const stats = codeCacheStats();

const report = {
  mode: synthetic ? "synthetic" : "repo",
  root: synthetic ? "<temp>" : ".",
  rssStartMB: rssStart,
  rssAfterMB: rssAfter,
  warm300AvgMs: warmAvgMs,
  cache: stats,
  rows,
};
const fileOut = join(outDir, `benchmark-${report.mode}-${Date.now()}.json`);
writeFileSync(fileOut, JSON.stringify(report, null, 2), "utf8");
console.log(JSON.stringify({ ...report, report: relative(repoRoot, fileOut) }, null, 2));
if (synthetic) rmSync(root, { recursive: true, force: true });
