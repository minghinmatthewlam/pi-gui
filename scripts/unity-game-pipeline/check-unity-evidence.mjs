#!/usr/bin/env node
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveInsideProject } from "./asset-manifest.mjs";
import { collectStartupBundleSize, hashBuildDirectory } from "./game-browser-common.mjs";
import { validateRenderedPng } from "./check-ui-contract.mjs";

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function positiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function integerAtLeast(value, min) {
  return Number.isInteger(value) && value >= min;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) continue;
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) args[key.slice(2)] = true;
    else {
      args[key.slice(2)] = value;
      i += 1;
    }
  }
  return args;
}

/**
 * Validate Unity EditMode/PlayMode/build evidence and optionally project the
 * measured build metrics into GameDesign/perf-report.json for the shared gates.
 */
export function checkUnityEvidence(projectRoot, options = {}) {
  const root = resolve(projectRoot);
  const evidencePath = join(root, "GameDesign/unity-evidence.json");
  const errors = [];
  if (!existsSync(evidencePath)) {
    return {
      ok: false,
      errors: [
        "GameDesign/unity-evidence.json is required (record real EditMode/PlayMode/build results from unity-mcp)",
      ],
      stats: {},
    };
  }
  let evidence;
  try {
    evidence = JSON.parse(readFileSync(evidencePath, "utf8"));
  } catch (error) {
    return {
      ok: false,
      errors: [`GameDesign/unity-evidence.json is invalid JSON: ${error.message}`],
      stats: {},
    };
  }
  if (!evidence || typeof evidence !== "object" || evidence.version !== 1) {
    errors.push("GameDesign/unity-evidence.json must have version: 1");
  }
  for (const mode of ["editMode", "playMode"]) {
    const result = evidence?.[mode];
    if (!result || typeof result !== "object") {
      errors.push(`unity-evidence.${mode} is required`);
      continue;
    }
    if (!nonEmpty(result.command)) {
      errors.push(`unity-evidence.${mode}.command must record the unity-mcp test/build command`);
    }
    if (!integerAtLeast(result.passed, 1)) {
      errors.push(`unity-evidence.${mode}.passed must be >= 1`);
    }
    if (result.failed !== 0) {
      errors.push(`unity-evidence.${mode}.failed must be 0`);
    }
  }

  const build = evidence?.build;
  let buildDir = null;
  let buildHash = null;
  let startup = null;
  if (!build || typeof build !== "object") {
    errors.push("unity-evidence.build is required");
  } else {
    if (!nonEmpty(build.target)) errors.push("unity-evidence.build.target is required");
    if (!nonEmpty(build.stripping)) {
      errors.push("unity-evidence.build.stripping is required");
    } else if (
      /webgl/i.test(String(build.target ?? "")) &&
      !/high/i.test(String(build.stripping))
    ) {
      errors.push("unity-evidence.build.stripping must be High for a WebGL release build");
    }
    if (!nonEmpty(build.outputPath)) {
      errors.push("unity-evidence.build.outputPath is required");
    } else {
      try {
        buildDir = resolveInsideProject(root, build.outputPath);
        if (!statSync(buildDir).isDirectory()) {
          errors.push(`unity-evidence.build.outputPath is not a directory: ${build.outputPath}`);
          buildDir = null;
        }
      } catch (error) {
        errors.push(`unity-evidence.build.outputPath: ${error.message}`);
        buildDir = null;
      }
    }
  }

  const metrics = evidence?.metrics;
  if (!metrics || typeof metrics !== "object") {
    errors.push("unity-evidence.metrics is required");
  } else {
    for (const key of ["avgFrameMs", "drawCalls", "triangles", "heapMB"]) {
      if (!positiveNumber(metrics[key])) {
        errors.push(`unity-evidence.metrics.${key} must be > 0`);
      }
    }
  }

  if (buildDir) {
    startup = collectStartupBundleSize(buildDir);
    if (startup.count === 0 || startup.bytes === 0) {
      errors.push(`unity-evidence build output has no startup files: ${build.outputPath}`);
    } else {
      buildHash = hashBuildDirectory(buildDir);
    }
  }

  for (const preview of ["GameDesign/previews/ui-menu.png", "GameDesign/previews/ui-hud.png"]) {
    validateRenderedPng(join(root, preview), `${preview} UI preview screenshot`, errors);
  }

  if (errors.length === 0 && options.writePerfReport) {
    const contracts = existsSync(join(root, "GameDesign/contracts.json"))
      ? JSON.parse(readFileSync(join(root, "GameDesign/contracts.json"), "utf8"))
      : {};
    const reportRelative = nonEmpty(contracts?.perfQa?.perfReport)
      ? contracts.perfQa.perfReport
      : "GameDesign/perf-report.json";
    const reportPath = resolve(root, reportRelative);
    const reportRel = relative(root, reportPath);
    if (!reportRel || reportRel.startsWith("..") || isAbsolute(reportRel)) {
      errors.push("contracts.perfQa.perfReport must stay inside the project root");
    }
    const avgFrameMs = Number(metrics.avgFrameMs);
    const p95FrameMs = positiveNumber(metrics.p95FrameMs) ? Number(metrics.p95FrameMs) : avgFrameMs;
    const report = {
      measuredAt: new Date().toISOString(),
      environment: `Unity ${build.target} ${build.stripping} stripping build evidence`,
      phase: "playing",
      source: "unity-evidence",
      avgFrameMs: Number(avgFrameMs.toFixed(2)),
      p95FrameMs: Number(p95FrameMs.toFixed(2)),
      drawCalls: Number(metrics.drawCalls),
      triangles: Number(metrics.triangles),
      heapMB: Number(Number(metrics.heapMB).toFixed(2)),
      initialBundleBytes: startup.bytes,
      buildHash,
    };
    if (errors.length === 0)
      writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  return {
    ok: errors.length === 0,
    errors,
    stats: {
      editModePassed: evidence?.editMode?.passed ?? 0,
      playModePassed: evidence?.playMode?.passed ?? 0,
      buildHash,
      initialBundleBytes: startup?.bytes ?? 0,
    },
  };
}

export function runCheckUnityEvidence(argv) {
  const args = parseArgs(argv);
  if (!args.project) throw new Error("--project is required");
  const root = resolve(args.project);
  const result = checkUnityEvidence(root, {
    writePerfReport: Boolean(args["write-perf-report"]),
  });
  if (!result.ok) {
    for (const error of result.errors) console.error(`ERROR: ${error}`);
    return result;
  }
  console.log(
    `OK: Unity evidence verified (EditMode ${result.stats.editModePassed}, PlayMode ${result.stats.playModePassed}, startup ${result.stats.initialBundleBytes} bytes)`,
  );
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = runCheckUnityEvidence(process.argv.slice(2)).ok ? 0 : 1;
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
