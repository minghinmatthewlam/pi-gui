import assert from "node:assert/strict";
import { mkdir, writeFile, appendFile, readFile, rename, unlink, readdir } from "node:fs/promises";
import { join, resolve, relative, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { freemem, uptime } from "node:os";
import { createHash } from "node:crypto";
import { installOperationMeasurements, measureOperations } from "./measure-operations.mjs";

installOperationMeasurements();
const { execFile } = await import("node:child_process");
const { promisify } = await import("node:util");
const exec = promisify(execFile);
const {
  createGrepToolDefinition,
  createFindToolDefinition,
  createLocalPowerShellOperations,
  SessionManager,
} = await import("@earendil-works/pi-coding-agent");
const arg = (name, fallback) =>
  process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const sizes = arg("sizes", "100,4000").split(",").map(Number);
const selectedGroups = arg("groups", "PS-02,PS-05,GR-01,FS-01").split(",");
assert.ok(selectedGroups.every((id) => ["PS-02", "PS-05", "GR-01", "FS-01"].includes(id)));
const samples = Number(arg("samples", "30"));
const warmups = Number(arg("warmups", "5"));
assert.ok(sizes.every((size) => Number.isSafeInteger(size) && size > 1 && size <= 20000));
assert.ok(Number.isSafeInteger(samples) && samples > 0 && samples <= 100);
assert.ok(Number.isSafeInteger(warmups) && warmups >= 0 && warmups <= 10);
const artifactBase = resolve(".artifacts/tool-performance-2026-12-12");
const output = resolve(arg("out", join(artifactBase, `pilot-${Date.now()}`)));
const rel = relative(artifactBase, output);
assert.ok(
  rel && !isAbsolute(rel) && !rel.startsWith(".."),
  "Output must be a new child of this run's artifact directory",
);
await mkdir(output, { recursive: true });
await writeFile(join(output, "harness-source.mjs"), await readFile(new URL(import.meta.url)));
await writeFile(
  join(output, "probes-source.mjs"),
  await readFile(new URL("./measure-operations.mjs", import.meta.url)),
);
const raw = join(output, "samples.jsonl");
await writeFile(raw, "", { flag: "wx" });
const helper = resolve(arg("helper", "apps/desktop/build/native/pi-sandbox-windows.exe"));
const ps = join(
  process.env.SystemRoot ?? "C:/Windows",
  "System32/WindowsPowerShell/v1.0/powershell.exe",
);
const variantPaths = process.argv.some((value) => value.startsWith("--baseline-dir="))
  ? [
      ["baseline", resolve(arg("baseline-dir"))],
      ["candidate", resolve("packages/pi-sdk-driver/dist")],
    ]
  : [[arg("label", "baseline"), resolve("packages/pi-sdk-driver/dist")]];
const load = (directory, file) => import(pathToFileURL(join(directory, `${file}.js`)).href);
const variants = await Promise.all(
  variantPaths.map(async ([name, directory]) => ({
    name,
    directory,
    ...(await load(directory, "agent-permissions")),
    ...(await load(directory, "project-pointers")),
  })),
);
const fingerprints = await Promise.all(
  variants.map(async (variant) => {
    const hash = createHash("sha256");
    for (const name of (await readdir(variant.directory))
      .filter((name) => name.endsWith(".js"))
      .sort()) {
      hash.update(name).update(await readFile(join(variant.directory, name)));
    }
    return { variant: variant.name, driverSha256: hash.digest("hex") };
  }),
);
const harnessSha256 = createHash("sha256")
  .update(await readFile(new URL(import.meta.url)))
  .digest("hex");
const lockSha256 = createHash("sha256")
  .update(await readFile("pnpm-lock.yaml"))
  .digest("hex");
const text = (result) =>
  result.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
const shellText = (result) =>
  text(result)
    .replace(
      /^Pi sandbox warning: workspace integrity label not applied \(Win32 5\); relying on AppContainer grants\.\r?\n/gm,
      "",
    )
    .trim();
const rows = [];
let sequence = 0;
let activeCallId;
const percentile = (values, fraction) =>
  [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * fraction) - 1)];
const resourceCheck = () => {
  assert.ok(
    freemem() >= 8 * 1024 ** 3,
    "Stop benchmark: less than 8 GiB free RAM; primary model remains untouched",
  );
  assert.ok(
    process.memoryUsage().rss < 2 * 1024 ** 3,
    "Stop benchmark: own process exceeds 2 GiB RSS",
  );
};
async function sample(id, variant, size, state, operation, oracle) {
  resourceCheck();
  const callId = `perf-${++sequence}`;
  activeCallId = callId;
  const started = performance.now();
  const bootMs = uptime() * 1000;
  const cpu = process.cpuUsage();
  let firstOutputMs;
  let measured;
  let firstAnyOutputMs;
  const update = (partial) => {
    const output =
      partial?.content
        ?.filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("") ?? "";
    if (!output.trim()) return;
    firstAnyOutputMs ??= performance.now() - started;
    if (!id.startsWith("SH-01") || output.includes("probe"))
      firstOutputMs ??= performance.now() - started;
  };
  try {
    measured = await measureOperations(() => operation(update));
    if (Object.hasOwn(measured, "error")) throw measured.error;
    const { value, ms, operations } = measured;
    oracle(value);
    const row = {
      id,
      callId,
      bootMs,
      variant,
      size,
      state,
      ms,
      firstOutputMs,
      firstAnyOutputMs,
      operations,
      rssBytes: process.memoryUsage().rss,
      parentCpuMicroseconds: process.cpuUsage(cpu),
      ok: true,
      search: value?.details?.projectSearch,
    };
    rows.push(row);
    await appendFile(raw, JSON.stringify(row) + "\n");
    return value;
  } catch (error) {
    const row = {
      id,
      callId,
      variant,
      size,
      state,
      ms: performance.now() - started,
      ok: false,
      operations: measured?.operations,
      search: measured?.value?.details?.projectSearch,
      error: String(error),
    };
    rows.push(row);
    await appendFile(raw, JSON.stringify(row) + "\n");
    throw error;
  }
}
function register(install) {
  const tools = new Map();
  install({
    on() {},
    registerTool(tool) {
      tools.set(tool.name, tool);
    },
  });
  return tools;
}
const managers = new Map();
const ctx = (root) => ({
  cwd: root,
  sessionManager: managers.get(root) ?? managers.set(root, SessionManager.inMemory(root)).get(root),
  hasUI: false,
  ui: {
    confirm() {
      throw new Error("This pilot never auto-approves ask/host_access");
    },
  },
});
const execute = (tool, root, params, update, signal) =>
  tool.execute(activeCallId, params, signal, update, ctx(root));

try {
  for (const size of arg("search", "1") === "0" ? [] : sizes) {
    const roots = new Map();
    for (const variant of arg("reverse-cold", "0") === "1" ? [...variants].reverse() : variants) {
      const root = join(output, `${variant.name}-${size}`);
      await mkdir(join(root, "src"), { recursive: true });
      // Real nested repository boundary prevents this checkout's ignored .artifacts
      // ancestor from silently hiding fixtures from Pi's git-aware fd backend.
      await exec("git", ["init", "--quiet", root], { windowsHide: true });
      for (let i = 0; i < size; i++) {
        const path = i === size - 1 ? "цель.ts" : `file-${String(i).padStart(5, "0")}.ts`;
        await writeFile(
          join(root, "src", path),
          i === size - 1
            ? "export const performanceNeedle4821 = 'PERF_NEEDLE_4821';\n"
            : `export const item${i} = ${i};\n`,
        );
      }
      const pointers = register((pi) => variant.projectPointersExtension(root)(pi)).get(
        "project_pointers",
      );
      roots.set(variant.name, {
        root,
        pointers,
        grep: createGrepToolDefinition(root),
        find: createFindToolDefinition(root),
      });
      await sample(
        "PS-01",
        variant.name,
        size,
        "cold-index-os-cache-uncontrolled",
        (update) => execute(pointers, root, { query: "performanceNeedle4821" }, update),
        (result) => {
          assert.match(text(result), /src\/цель\.ts:1/);
          assert.equal(result.details.projectSearch.files, Math.min(size, 4000));
        },
      );
    }
    if (arg("cold-only", "0") === "1") continue;
    for (let iteration = -warmups; iteration < samples; iteration++) {
      const ordered = iteration % 2 ? [...variants].reverse() : variants;
      for (const variant of ordered) {
        const { root, pointers, grep, find } = roots.get(variant.name);
        for (const [id, tool, params, oracle] of [
          [
            "PS-02",
            pointers,
            { query: "performanceNeedle4821" },
            (result) => {
              assert.match(text(result), /src\/цель\.ts:1/);
              assert.equal(result.details.projectSearch.updatedFiles, 0);
              assert.equal(result.details.projectSearch.bytesRead, 0);
            },
          ],
          [
            "PS-05",
            pointers,
            { query: "ABSENT_MARKER_9470" },
            (result) => {
              assert.match(text(result), /No indexed matches/);
              assert.equal(result.details.projectSearch.matches, 0);
            },
          ],
          [
            "GR-01",
            grep,
            { pattern: "PERF_NEEDLE_4821", literal: true },
            (result) => {
              assert.match(text(result).replaceAll("\\", "/"), /src\/цель\.ts:1/);
            },
          ],
          [
            "FS-01",
            find,
            { pattern: "**/цель.ts" },
            (result) => {
              assert.equal(text(result).trim().replaceAll("\\", "/"), "src/цель.ts");
            },
          ],
        ].filter(([id]) => selectedGroups.includes(id)))
          await sample(
            id,
            variant.name,
            size,
            iteration < 0 ? "warmup" : "warm",
            (update) => execute(tool, root, params, update),
            oracle,
          );
      }
    }
    for (const variant of variants) {
      const { root, pointers } = roots.get(variant.name);
      await writeFile(join(root, "src/цель.ts"), "export const updatedNeedle5932 = true;\n");
      await sample(
        "PS-03-edit",
        variant.name,
        size,
        "changed",
        (update) => execute(pointers, root, { query: "updatedNeedle5932" }, update),
        (result) => assert.match(text(result), /src\/цель\.ts:1/),
      );
      await rename(join(root, "src/цель.ts"), join(root, "src/renamed.ts"));
      await sample(
        "PS-03-rename",
        variant.name,
        size,
        "changed",
        (update) => execute(pointers, root, { query: "updatedNeedle5932" }, update),
        (result) => {
          assert.match(text(result), /src\/renamed\.ts:1/);
          assert.doesNotMatch(text(result), /цель\.ts/);
        },
      );
      const removed = resolve(root, "src/renamed.ts");
      assert.ok(relative(root, removed).startsWith("src"));
      await unlink(removed); // Explicit fixture deletion scenario; evidence outside the fixture is retained.
      await sample(
        "PS-03-remove",
        variant.name,
        size,
        "changed",
        (update) => execute(pointers, root, { query: "updatedNeedle5932" }, update),
        (result) => assert.equal(result.details.projectSearch.matches, 0),
      );
    }
    console.log(JSON.stringify({ checkpoint: "search-complete", size, rows: rows.length, output }));
  }
  if (process.platform === "win32" && arg("shell", "1") !== "0") {
    for (const variant of variants) {
      const root = join(output, `${variant.name}-shell`);
      await mkdir(root, { recursive: true });
      for (const mode of ["auto", "full"]) {
        const policy = variant.createAgentPermissionPolicy(root, {
          getMode: () => mode,
          helperPath: helper,
        });
        const tools = register((pi) => variant.installPermissionShellTools(pi, policy));
        for (let i = -warmups; i < samples; i++)
          for (const name of ["bash", "powershell"])
            await sample(
              `SH-01-${mode}-${name}`,
              variant.name,
              0,
              i < 0 ? "warmup" : "warm",
              (update) =>
                execute(
                  tools.get(name),
                  root,
                  { command: "Write-Output 'probe'", timeout: 10 },
                  update,
                ),
              (result) => assert.equal(shellText(result), "probe"),
            );
        // The sandbox keeps one shell per policy; release it so the run can exit.
        policy.dispose();
      }
      const local = createLocalPowerShellOperations();
      for (let i = -warmups; i < samples; i++) {
        let outputText = "";
        await sample(
          "SH-02-sdk-operations",
          variant.name,
          0,
          i < 0 ? "warmup" : "warm",
          (update) =>
            local.exec("Write-Output 'probe'", root, {
              timeout: 10,
              onData(data) {
                outputText += data.toString();
                update({ content: [{ type: "text", text: outputText }] });
              },
            }),
          (result) => {
            assert.equal(result.exitCode, 0);
            assert.equal(outputText.trim(), "probe");
          },
        );
      }
      for (let i = -warmups; i < samples; i++)
        await sample(
          "SH-02-direct",
          variant.name,
          0,
          i < 0 ? "warmup" : "warm",
          () =>
            exec(ps, ["-NoProfile", "-NonInteractive", "-Command", "Write-Output 'probe'"], {
              windowsHide: true,
            }),
          (result) => assert.equal(result.stdout.trim(), "probe"),
        );
    }
  }
} finally {
  const groups = new Map();
  for (const row of rows.filter((row) => row.ok && row.state === "warm")) {
    const key = `${row.id}/${row.variant}/${row.size}`;
    const values = groups.get(key) ?? [];
    values.push(row);
    groups.set(key, values);
  }
  const summaries = [...groups].map(([key, values]) => ({
    key,
    n: values.length,
    p50Ms: percentile(
      values.map((v) => v.ms),
      0.5,
    ),
    p95Ms:
      values.length >= 20
        ? percentile(
            values.map((v) => v.ms),
            0.95,
          )
        : null,
    minMs: Math.min(...values.map((v) => v.ms)),
    maxMs: Math.max(...values.map((v) => v.ms)),
    sumMs: values.reduce((sum, v) => sum + v.ms, 0),
  }));
  const sdk = JSON.parse(
    await readFile("node_modules/@earendil-works/pi-coding-agent/package.json", "utf8"),
  );
  await writeFile(
    join(output, "summary.json"),
    JSON.stringify(
      {
        node: process.version,
        platform: process.platform,
        sdk: sdk.version,
        fingerprints,
        harnessSha256,
        lockSha256,
        sizes,
        samples,
        warmups,
        selectedGroups,
        helperSha256: createHash("sha256")
          .update(await readFile(helper))
          .digest("hex"),
        errors: rows.filter((r) => !r.ok),
        summaries,
        measurement:
          "Monotonic wall time; async FS/process aggregate probes may overlap; cold OS cache not controlled; no model calls",
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      output,
      rows: rows.length,
      errors: rows.filter((row) => !row.ok).length,
      summaries,
    }),
  );
}
