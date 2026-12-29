#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadManifest, resolveInsideProject, validateManifest } from "./asset-manifest.mjs";
import { collectUiSourceText, validateRenderedPng } from "./check-ui-contract.mjs";
import { hashBuildDirectory, sha256File } from "./game-browser-common.mjs";
import { detectProjectPlatform } from "./game-platform.mjs";

export const REQUIRED_INTAKE_TOPICS = [
  "genre",
  "theme",
  "mood",
  "gameplay",
  "screen-flow",
  "ui",
  "audio",
  "scope",
];
export const REQUIRED_COPY_SCREENS = ["menu", "win", "lose", "controls", "credits"];
export const REQUIRED_VOLUME_BUSES = ["master", "music", "sfx"];

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) continue;
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`missing value for ${key}`);
    args[key.slice(2)] = value;
    i += 1;
  }
  return args;
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function nonEmptyStringArray(value, min = 1) {
  return Array.isArray(value) && value.length >= min && value.every((item) => nonEmptyString(item));
}

function isPositiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function projectFile(projectRoot, relativePath) {
  if (!nonEmptyString(relativePath)) return null;
  try {
    return resolveInsideProject(projectRoot, relativePath);
  } catch {
    return null;
  }
}

function checkFile(projectRoot, relativePath, label, errors) {
  const absolute = projectFile(projectRoot, relativePath);
  if (!absolute) {
    errors.push(`${label} is missing: ${relativePath}`);
    return null;
  }
  const content = readFileSync(absolute);
  if (content.length === 0) {
    errors.push(`${label} is empty: ${relativePath}`);
    return null;
  }
  return absolute;
}

const STARTUP_BUNDLE_EXTENSIONS = new Set([".html", ".js", ".mjs", ".css", ".wasm", ".data"]);

function collectBuildFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...collectBuildFiles(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

function measureStartupBundle(buildDir) {
  let bytes = 0;
  let count = 0;
  for (const file of collectBuildFiles(buildDir)) {
    if (!STARTUP_BUNDLE_EXTENSIONS.has(extname(file).toLowerCase())) continue;
    bytes += statSync(file).size;
    count += 1;
  }
  return { bytes, count };
}

function resolveBuildDir(projectRoot, perfQa, options) {
  if (nonEmptyString(options.buildDir)) {
    try {
      return resolveInsideProject(projectRoot, options.buildDir);
    } catch {
      return null;
    }
  }
  if (nonEmptyString(perfQa?.buildDir)) {
    try {
      return resolveInsideProject(projectRoot, perfQa.buildDir);
    } catch {
      return null;
    }
  }
  for (const candidate of ["dist", "Builds/WebGL", "Build/WebGL", "build", "Build"]) {
    const absolute = join(projectRoot, candidate);
    if (existsSync(absolute) && statSync(absolute).isDirectory()) return absolute;
  }
  return undefined;
}

function decisionsTextFor(projectRoot, contracts) {
  const relative = nonEmptyString(contracts?.decisionsFile)
    ? contracts.decisionsFile
    : "GameDesign/decisions.md";
  try {
    const absolute = resolveInsideProject(projectRoot, relative);
    return existsSync(absolute) ? readFileSync(absolute, "utf8") : "";
  } catch {
    return "";
  }
}

function hasRecordedIntakeApproval(decisionsText) {
  return (
    decisionsText.trim().length > 0 &&
    /(intake|userConfirmed|user confirmed|входн|пользовател)/i.test(decisionsText) &&
    /(confirm|approv|подтвержд|соглас)/i.test(decisionsText)
  );
}

function hasRecordedDeviation(decisionsText, reason) {
  if (!decisionsText.trim().length) return false;
  if (decisionsText.includes(reason.trim())) return true;
  return (
    /(deviation|отклонен|исключен)/i.test(decisionsText) &&
    /(approv|confirm|подтвержд|соглас)/i.test(decisionsText)
  );
}

export function checkGameContracts(options = {}) {
  const projectRoot = resolve(options.projectRoot ?? ".");
  const manifestPath = resolve(
    options.manifestPath ?? join(projectRoot, "GameDesign/asset-manifest.json"),
  );
  const stylePath = resolve(options.stylePath ?? join(projectRoot, "GameDesign/style-bible.json"));
  const contractsPath = resolve(
    options.contractsPath ?? join(projectRoot, "GameDesign/contracts.json"),
  );
  const errors = [];
  if (!existsSync(contractsPath)) {
    return {
      ok: false,
      errors: ["GameDesign/contracts.json is required (all game contracts + intake answers)"],
      stats: {},
    };
  }
  const contracts = JSON.parse(readFileSync(contractsPath, "utf8"));
  const manifest = loadManifest(manifestPath);
  const style = JSON.parse(readFileSync(stylePath, "utf8"));
  const platform = detectProjectPlatform(projectRoot);
  const isWeb = platform !== "unity";
  errors.push(...validateManifest(manifest, { projectRoot, style }));
  const sourceText = collectUiSourceText(projectRoot);
  const decisionsText = decisionsTextFor(projectRoot, contracts);
  const readmePath = join(projectRoot, "README.md");
  const readmeText = existsSync(readmePath) ? readFileSync(readmePath, "utf8") : "";
  const searchableText = `${sourceText}\n${readmeText}`;
  const assets = Array.isArray(manifest.assets) ? manifest.assets : [];

  if (!contracts || typeof contracts !== "object" || contracts.version !== 1) {
    errors.push("contracts.version must be 1");
  }

  // Intake: agent must ask the user before TZ/implementation.
  const intake = contracts.intake;
  if (!intake || typeof intake !== "object") {
    errors.push(
      "contracts.intake is required (user answers for genre/theme/mood/gameplay/screen-flow/ui/audio/scope)",
    );
  } else {
    const asked = Array.isArray(intake.askedTopics) ? intake.askedTopics : [];
    for (const topic of REQUIRED_INTAKE_TOPICS) {
      if (!asked.includes(topic)) {
        errors.push(`contracts.intake.askedTopics is missing required topic "${topic}"`);
      }
    }
    if (intake.userConfirmed !== true) {
      errors.push(
        "contracts.intake.userConfirmed must be true after the user confirms the TZ answers",
      );
    }
    if (!nonEmptyString(intake.summary)) {
      errors.push("contracts.intake.summary must record the user's confirmed answers");
    }
    const confirmation = intake.confirmation;
    if (!confirmation || confirmation.confirmedByUser !== true) {
      errors.push(
        "contracts.intake.confirmation.confirmedByUser must be true after the user confirms the intake answers",
      );
    }
    if (!nonEmptyString(confirmation?.userQuote)) {
      errors.push(
        "contracts.intake.confirmation.userQuote must quote the user's actual intake confirmation",
      );
    }
    if (
      !nonEmptyString(confirmation?.confirmedAt) ||
      Number.isNaN(Date.parse(String(confirmation?.confirmedAt)))
    ) {
      errors.push("contracts.intake.confirmation.confirmedAt must be an ISO timestamp");
    }
    if (!hasRecordedIntakeApproval(decisionsText)) {
      errors.push(
        "GameDesign/decisions.md must record the user's intake approval (a boolean or summary in contracts.json alone is not enough)",
      );
    }
    if (
      nonEmptyString(confirmation?.userQuote) &&
      !decisionsText.includes(confirmation.userQuote.trim())
    ) {
      errors.push(
        "GameDesign/decisions.md must include the user's intake confirmation quote (confirmation.userQuote)",
      );
    }
  }

  // Gameplay / screen-flow.
  const gameplay = contracts.gameplay;
  const states = [];
  if (!gameplay || typeof gameplay !== "object") {
    errors.push("contracts.gameplay is required");
  } else {
    if (!nonEmptyStringArray(gameplay.coreVerbs, 2)) {
      errors.push("contracts.gameplay.coreVerbs must list at least 2 player verbs");
    }
    if (!nonEmptyStringArray(gameplay.states, 3)) {
      errors.push("contracts.gameplay.states must list at least 3 screen/state names");
    } else {
      states.push(...gameplay.states.map((s) => s.trim()));
      for (const state of ["menu", "playing", "gameover"]) {
        if (!states.includes(state)) {
          errors.push(`contracts.gameplay.states must include "${state}"`);
        }
      }
    }
    for (const key of ["winCondition", "loseCondition", "restart"]) {
      if (!nonEmptyString(gameplay[key])) {
        errors.push(`contracts.gameplay.${key} is required`);
      }
    }
    if (!isPositiveNumber(gameplay.targetSessionSeconds)) {
      errors.push("contracts.gameplay.targetSessionSeconds must be > 0");
    }
    if (!Array.isArray(gameplay.transitions) || gameplay.transitions.length === 0) {
      errors.push("contracts.gameplay.transitions must list reachable state transitions");
    } else {
      for (const [index, transition] of gameplay.transitions.entries()) {
        const label = `contracts.gameplay.transitions[${index}]`;
        if (!transition || typeof transition !== "object") {
          errors.push(`${label} must be an object`);
          continue;
        }
        if (!nonEmptyString(transition.from) || !nonEmptyString(transition.to)) {
          errors.push(`${label} requires from/to state names`);
          continue;
        }
        if (
          states.length > 0 &&
          (!states.includes(transition.from) || !states.includes(transition.to))
        ) {
          errors.push(`${label} references unknown state ${transition.from} -> ${transition.to}`);
        }
        if (!nonEmptyString(transition.trigger)) {
          errors.push(`${label}.trigger is required`);
        }
      }
      if (states.length > 0) {
        const adjacency = new Map(states.map((state) => [state, []]));
        for (const transition of gameplay.transitions) {
          if (
            !transition ||
            typeof transition !== "object" ||
            !nonEmptyString(transition.from) ||
            !nonEmptyString(transition.to)
          ) {
            continue;
          }
          const from = transition.from.trim();
          const to = transition.to.trim();
          if (!adjacency.has(from) || !adjacency.has(to)) continue;
          adjacency.get(from).push(to);
        }
        const reachable = new Set(["menu"]);
        const queue = ["menu"];
        while (queue.length > 0) {
          const current = queue.shift();
          for (const next of adjacency.get(current) ?? []) {
            if (!reachable.has(next)) {
              reachable.add(next);
              queue.push(next);
            }
          }
        }
        const unreachable = states.filter((state) => !reachable.has(state));
        if (unreachable.length > 0) {
          errors.push(
            `contracts.gameplay.states has unreachable state(s) from "menu": ${unreachable.join(", ")}`,
          );
        }
      }
    }
    if (isWeb) {
      const flows = Array.isArray(gameplay.verifyFlows) ? gameplay.verifyFlows : [];
      if (flows.length === 0) {
        errors.push(
          "contracts.gameplay.verifyFlows must define real browser flows for every declared state",
        );
      } else {
        const flowIds = new Set();
        const coveredPhases = new Set();
        let hasRestart = false;
        for (const [index, flow] of flows.entries()) {
          const label = `contracts.gameplay.verifyFlows[${index}]`;
          if (!flow || typeof flow !== "object" || Array.isArray(flow)) {
            errors.push(`${label} must be an object`);
            continue;
          }
          if (!nonEmptyString(flow.id)) errors.push(`${label}.id is required`);
          else if (flowIds.has(flow.id)) errors.push(`${label}.id duplicates ${flow.id}`);
          else flowIds.add(flow.id);
          if (!nonEmptyString(flow.expectPhase)) {
            errors.push(`${label}.expectPhase is required`);
          } else {
            coveredPhases.add(flow.expectPhase);
          }
          if (flow.restart === true || /restart/i.test(String(flow.id ?? ""))) {
            hasRestart = true;
          }
          if (!Array.isArray(flow.actions)) {
            errors.push(`${label}.actions must be an array`);
          } else {
            for (const [actionIndex, action] of flow.actions.entries()) {
              const actionLabel = `${label}.actions[${actionIndex}]`;
              if (!action || typeof action !== "object" || !nonEmptyString(action.type)) {
                errors.push(`${actionLabel}.type is required`);
                continue;
              }
              if (["click", "waitFor"].includes(action.type) && !nonEmptyString(action.selector)) {
                errors.push(`${actionLabel}.selector is required for ${action.type}`);
              }
              if (
                ["key", "keyDown", "keyUp", "hold"].includes(action.type) &&
                !nonEmptyString(action.key)
              ) {
                errors.push(`${actionLabel}.key is required for ${action.type} action`);
              }
              if (
                action.type === "hold" &&
                !(Number(action.ms) > 0 && Number(action.ms) <= 120000)
              ) {
                errors.push(`${actionLabel}.ms must be within (0, 120000] for hold action`);
              }
              if (action.type === "wait" && !(Number(action.ms) >= 0)) {
                errors.push(`${actionLabel}.ms must be a non-negative number for wait action`);
              }
              if (
                !["click", "key", "keyDown", "keyUp", "hold", "waitFor", "wait"].includes(
                  action.type,
                )
              ) {
                errors.push(
                  `${actionLabel}.type must be click, key, keyDown, keyUp, hold, waitFor or wait (got ${String(action.type)})`,
                );
              }
            }
          }
          if (flow.expectText !== undefined) {
            if (!nonEmptyStringArray(flow.expectText, 0)) {
              errors.push(`${label}.expectText must be an array of non-empty strings`);
            }
          }
        }
        for (const state of states) {
          if (state === "menu") continue;
          if (!coveredPhases.has(state)) {
            errors.push(
              `contracts.gameplay.verifyFlows must include a runtime flow with expectPhase "${state}"`,
            );
          }
        }
        if (!hasRestart) {
          errors.push(
            'contracts.gameplay.verifyFlows must include a restart flow (restart: true or id containing "restart")',
          );
        }
      }
    }
  }

  // Audio contract.
  const audio = contracts.audio;
  const cueIds = new Set();
  if (!audio || typeof audio !== "object") {
    errors.push("contracts.audio is required");
  } else {
    if (audio.autoplayUnlock !== true) {
      errors.push("contracts.audio.autoplayUnlock must be true (unlock after first gesture)");
    }
    const buses = Array.isArray(audio.volumeControls) ? audio.volumeControls : [];
    for (const bus of REQUIRED_VOLUME_BUSES) {
      if (!buses.includes(bus)) {
        errors.push(`contracts.audio.volumeControls must include "${bus}"`);
      }
    }
    if (!Array.isArray(audio.cues) || audio.cues.length === 0) {
      errors.push("contracts.audio.cues must list required game audio cues");
    } else {
      for (const [index, cue] of audio.cues.entries()) {
        const label = `contracts.audio.cues[${index}]`;
        if (!cue || typeof cue !== "object") {
          errors.push(`${label} must be an object`);
          continue;
        }
        if (!nonEmptyString(cue.id)) {
          errors.push(`${label}.id is required`);
          continue;
        }
        if (cueIds.has(cue.id)) errors.push(`${label}.id duplicates ${cue.id}`);
        cueIds.add(cue.id);
        if (!nonEmptyString(cue.intent)) errors.push(`${label}.intent is required`);
        if (!["music", "sfx", "ui", "ambient"].includes(cue.bus)) {
          errors.push(`${label}.bus must be music, sfx, ui or ambient`);
        }
        const asset = assets.find((item) => item?.id === cue.assetId);
        if (!asset || asset.kind !== "audio") {
          errors.push(`${label}.assetId must reference an audio asset in asset-manifest.json`);
        } else if (
          asset.source?.placeholder === true ||
          asset.source?.provider === "procedural-sfx" ||
          asset.generator?.tool === "procedural-sfx"
        ) {
          errors.push(
            `${label} uses a placeholder audio asset; replace it with a real/restyled sound`,
          );
        }
        if (!sourceText.includes(cue.id)) {
          errors.push(`${label} (${cue.id}) is not referenced by AudioService/source code`);
        }
      }
    }
  }

  // Copy / content contract.
  const copy = contracts.copy;
  if (!copy || typeof copy !== "object") {
    errors.push("contracts.copy is required");
  } else {
    for (const key of ["language", "title", "tone"]) {
      if (!nonEmptyString(copy[key])) errors.push(`contracts.copy.${key} is required`);
    }
    if (nonEmptyString(copy.title) && nonEmptyString(style.title)) {
      if (copy.title.trim().toLowerCase() !== style.title.trim().toLowerCase()) {
        errors.push("contracts.copy.title must match style-bible.title");
      }
    }
    if (
      !sourceText.toLowerCase().includes(
        String(copy.title ?? "")
          .trim()
          .toLowerCase(),
      )
    ) {
      errors.push("contracts.copy.title is not rendered in src/ or index.html");
    }
    const requiredStrings = copy.requiredStrings;
    if (!requiredStrings || typeof requiredStrings !== "object") {
      errors.push("contracts.copy.requiredStrings is required");
    } else {
      for (const screen of REQUIRED_COPY_SCREENS) {
        if (!nonEmptyStringArray(requiredStrings[screen], 1)) {
          errors.push(`contracts.copy.requiredStrings.${screen} must list at least one UI string`);
          continue;
        }
        for (const text of requiredStrings[screen]) {
          if (!sourceText.includes(text)) {
            errors.push(`copy string for ${screen} is not rendered in src/index.html: "${text}"`);
          }
        }
      }
      if (isWeb) {
        const flowTexts = Array.isArray(contracts.gameplay?.verifyFlows)
          ? contracts.gameplay.verifyFlows.flatMap((flow) =>
              Array.isArray(flow?.expectText) ? flow.expectText : [],
            )
          : [];
        for (const screen of ["win", "lose", "credits"]) {
          for (const text of Array.isArray(requiredStrings[screen])
            ? requiredStrings[screen]
            : []) {
            if (
              nonEmptyString(text) &&
              !flowTexts.some((entry) => nonEmptyString(entry) && String(entry).includes(text))
            ) {
              errors.push(
                `copy.requiredStrings.${screen} string "${text}" must be asserted in a gameplay.verifyFlows expectText so runtime verify proves it is rendered`,
              );
            }
          }
        }
      }
    }
    const forbidden = [
      "{{TITLE}}",
      ...(Array.isArray(copy.forbidden) ? copy.forbidden : []),
    ].filter(nonEmptyString);
    for (const banned of forbidden) {
      if (searchableText.toLowerCase().includes(banned.toLowerCase())) {
        errors.push(`contracts.copy.forbidden string is still present in UI/README: "${banned}"`);
      }
    }
  }

  // Feedback / game-feel contract.
  const feel = contracts.feel;
  if (!feel || typeof feel !== "object") {
    errors.push("contracts.feel is required");
  } else if (!Array.isArray(feel.events) || feel.events.length === 0) {
    errors.push("contracts.feel.events must map key gameplay events to feedback");
  } else {
    const eventIds = new Set();
    for (const [index, event] of feel.events.entries()) {
      const label = `contracts.feel.events[${index}]`;
      if (!event || typeof event !== "object" || !nonEmptyString(event.id)) {
        errors.push(`${label}.id is required`);
        continue;
      }
      if (eventIds.has(event.id)) errors.push(`${label}.id duplicates ${event.id}`);
      eventIds.add(event.id);
      if (!sourceText.includes(event.id)) {
        errors.push(`${label} (${event.id}) is not referenced in gameplay/source code`);
      }
      if (!nonEmptyString(event.reducedMotion)) {
        errors.push(`${label}.reducedMotion is required`);
      }
      const feedback = Array.isArray(event.feedback) ? event.feedback : [];
      if (feedback.length < 2 || !feedback.every(nonEmptyString)) {
        errors.push(`${label}.feedback must list at least 2 feedback channels (sfx + visual/UI)`);
      }
      const sfxItems = feedback.filter((item) => String(item).startsWith("sfx:"));
      if (sfxItems.length === 0) {
        errors.push(`${label}.feedback must include an sfx:<cueId> channel`);
      }
      for (const item of sfxItems) {
        const cue = String(item).slice(4).trim();
        if (!cueIds.has(cue)) errors.push(`${label} references unknown audio cue "${cue}"`);
      }
    }
  }

  // Save / progression contract.
  const save = contracts.save;
  if (!save || typeof save !== "object") {
    errors.push("contracts.save is required");
  } else {
    if (!Number.isInteger(save.version) || save.version < 1) {
      errors.push("contracts.save.version must be a positive integer");
    }
    for (const key of ["storage", "key", "migration", "corruptionFallback"]) {
      if (!nonEmptyString(save[key])) errors.push(`contracts.save.${key} is required`);
    }
    if (!save.fields || typeof save.fields !== "object" || Object.keys(save.fields).length === 0) {
      errors.push("contracts.save.fields must describe at least one persisted field");
    }
    if (save.reset !== true)
      errors.push("contracts.save.reset must be true (explicit reset supported)");
    if (nonEmptyString(save.key) && !sourceText.includes(save.key)) {
      errors.push("contracts.save.key is not referenced by SaveStore/source code");
    }
  }

  // Controls / accessibility / responsive contract.
  const controls = contracts.controls;
  if (!controls || typeof controls !== "object") {
    errors.push("contracts.controls is required");
  } else {
    if (!nonEmptyStringArray(controls.devices, 1)) {
      errors.push("contracts.controls.devices must list supported input devices");
    }
    if (!Array.isArray(controls.inputMap) || controls.inputMap.length === 0) {
      errors.push("contracts.controls.inputMap must map actions to keys/pointer");
    } else {
      for (const [index, binding] of controls.inputMap.entries()) {
        const label = `contracts.controls.inputMap[${index}]`;
        if (!binding || typeof binding !== "object" || !nonEmptyString(binding.action)) {
          errors.push(`${label}.action is required`);
          continue;
        }
        const keys = Array.isArray(binding.keys) ? binding.keys : [binding.keys];
        if (!nonEmptyStringArray(keys, 1)) errors.push(`${label}.keys must not be empty`);
      }
    }
    if (!nonEmptyString(controls.focusManagement)) {
      errors.push("contracts.controls.focusManagement is required");
    }
    if (!isPositiveNumber(controls.touchTargetPx) || controls.touchTargetPx < 44) {
      errors.push("contracts.controls.touchTargetPx must be >= 44");
    }
    if (!Array.isArray(controls.viewports) || controls.viewports.length < 2) {
      errors.push("contracts.controls.viewports must list at least desktop and mobile test sizes");
    } else {
      for (const [index, viewport] of controls.viewports.entries()) {
        if (
          !viewport ||
          !Number.isInteger(viewport.width) ||
          !Number.isInteger(viewport.height) ||
          viewport.width < 1 ||
          viewport.height < 1
        ) {
          errors.push(
            `contracts.controls.viewports[${index}] requires positive integer width/height`,
          );
        }
      }
    }
    if (controls.reducedMotion !== true) {
      errors.push("contracts.controls.reducedMotion must be true");
    }
  }

  // Performance / QA evidence contract.
  const perfQa = contracts.perfQa;
  if (!perfQa || typeof perfQa !== "object") {
    errors.push("contracts.perfQa is required");
  } else {
    if (!nonEmptyString(perfQa.browser)) errors.push("contracts.perfQa.browser is required");
    const metrics = perfQa.metrics;
    if (!metrics || typeof metrics !== "object") {
      errors.push("contracts.perfQa.metrics is required");
    } else {
      for (const key of ["frameMs", "heapMB", "drawCalls", "triangles", "initialBundleBytes"]) {
        if (!isPositiveNumber(metrics[key])) {
          errors.push(`contracts.perfQa.metrics.${key} must be > 0`);
        }
      }
    }
    const screenshots = Array.isArray(perfQa.screenshots) ? perfQa.screenshots : [];
    if (screenshots.length < 2) {
      errors.push(
        "contracts.perfQa.screenshots must list at least 2 UI/gameplay evidence screenshots",
      );
    }
    for (const screenshot of screenshots) {
      if (!nonEmptyString(screenshot)) {
        errors.push("contracts.perfQa.screenshots entries must be non-empty paths");
        continue;
      }
      const rel = screenshot.startsWith("GameDesign/")
        ? screenshot
        : `GameDesign/previews/${screenshot}`;
      const absolute = projectFile(projectRoot, rel);
      if (!absolute) {
        errors.push(`perfQa screenshot is missing: ${rel}`);
      } else {
        validateRenderedPng(absolute, `perfQa screenshot ${rel}`, errors);
      }
    }
    const buildDir = resolveBuildDir(projectRoot, perfQa, options);
    let measuredStartupBytes;
    let measuredBuildHash;
    if (buildDir === null) {
      errors.push("contracts.perfQa.buildDir must stay inside the project root");
    } else if (!buildDir) {
      errors.push(
        "perfQa build output is missing; ship dist/ or Builds/WebGL/ (or set contracts.perfQa.buildDir) and measure its actual startup bundle",
      );
    } else {
      const startup = measureStartupBundle(buildDir);
      measuredStartupBytes = startup.bytes;
      if (startup.count === 0 || startup.bytes === 0) {
        errors.push(
          `perfQa build output ${buildDir} has no non-empty startup bundle files (index.html/js/css/wasm/data)`,
        );
      }
      if (startup.count > 0 && startup.bytes > 0) {
        measuredBuildHash = hashBuildDirectory(buildDir);
      }
      if (
        isPositiveNumber(metrics?.initialBundleBytes) &&
        startup.bytes > metrics.initialBundleBytes
      ) {
        errors.push(
          `actual startup bundle ${startup.bytes} bytes exceeds contract perfQa.metrics.initialBundleBytes ${metrics.initialBundleBytes}`,
        );
      }
    }
    if (!nonEmptyString(perfQa.perfReport)) {
      errors.push("contracts.perfQa.perfReport path is required");
    } else {
      const reportFile = checkFile(projectRoot, perfQa.perfReport, "perf report", errors);
      if (reportFile) {
        try {
          const report = JSON.parse(readFileSync(reportFile, "utf8"));
          if (typeof report.buildHash !== "string" || !/^[0-9a-f]{64}$/.test(report.buildHash)) {
            errors.push("perf report must contain the 64-char buildHash of the measured build");
          } else if (measuredBuildHash && report.buildHash !== measuredBuildHash) {
            errors.push(
              "perf report is stale: buildHash does not match the current build output; rebuild and rerun capture/Unity evidence",
            );
          }
          if (report.initialBundleBytes !== undefined) {
            if (!isPositiveNumber(report.initialBundleBytes)) {
              errors.push("perf report initialBundleBytes must be > 0");
            } else {
              if (
                isPositiveNumber(metrics?.initialBundleBytes) &&
                report.initialBundleBytes > metrics.initialBundleBytes
              ) {
                errors.push(
                  `perf report initialBundleBytes ${report.initialBundleBytes} exceeds contract ${metrics.initialBundleBytes}`,
                );
              }
              if (
                measuredStartupBytes !== undefined &&
                Math.abs(report.initialBundleBytes - measuredStartupBytes) >
                  Math.max(1024, measuredStartupBytes * 0.05)
              ) {
                errors.push(
                  `perf report initialBundleBytes ${report.initialBundleBytes} does not match actual build size ${measuredStartupBytes}`,
                );
              }
            }
          }
          for (const key of ["avgFrameMs", "drawCalls", "triangles", "heapMB"]) {
            if (!isPositiveNumber(report[key])) {
              errors.push(`perf report missing numeric ${key}`);
            }
          }
          if (isPositiveNumber(report.drawCalls) && isPositiveNumber(metrics?.drawCalls)) {
            if (report.drawCalls > metrics.drawCalls) {
              errors.push(
                `perf report drawCalls ${report.drawCalls} exceeds contract ${metrics.drawCalls}`,
              );
            }
          }
          if (isPositiveNumber(report.triangles) && isPositiveNumber(metrics?.triangles)) {
            if (report.triangles > metrics.triangles) {
              errors.push(
                `perf report triangles ${report.triangles} exceeds contract ${metrics.triangles}`,
              );
            }
          }
          if (isPositiveNumber(report.heapMB) && isPositiveNumber(metrics?.heapMB)) {
            if (report.heapMB > metrics.heapMB) {
              errors.push(`perf report heapMB ${report.heapMB} exceeds contract ${metrics.heapMB}`);
            }
          }
          if (isPositiveNumber(report.avgFrameMs) && isPositiveNumber(metrics?.frameMs)) {
            if (report.avgFrameMs > metrics.frameMs && !nonEmptyString(report.deviationReason)) {
              errors.push(
                `perf report avgFrameMs ${report.avgFrameMs} exceeds contract ${metrics.frameMs} without deviationReason`,
              );
            } else if (
              report.avgFrameMs > metrics.frameMs &&
              !hasRecordedDeviation(decisionsText, report.deviationReason)
            ) {
              errors.push(
                "perf report frame budget deviation must be recorded and approved in GameDesign/decisions.md",
              );
            }
          }
        } catch (error) {
          errors.push(`perf report is not valid JSON: ${error.message}`);
        }
      }
    }
    if (isWeb) {
      if (!nonEmptyString(perfQa.verifyReport)) {
        errors.push("contracts.perfQa.verifyReport path is required for web projects");
      } else {
        const verifyFile = checkFile(projectRoot, perfQa.verifyReport, "verify report", errors);
        if (verifyFile) {
          try {
            const verify = JSON.parse(readFileSync(verifyFile, "utf8"));
            if (verify.ok !== true) {
              errors.push("verify report is not green (ok must be true)");
            }
            if (Array.isArray(verify.failures) && verify.failures.length > 0) {
              errors.push(
                `verify report records failures: ${verify.failures.slice(0, 4).join(" | ")}`,
              );
            }
            if (typeof verify.buildHash !== "string" || !/^[0-9a-f]{64}$/.test(verify.buildHash)) {
              errors.push("verify report must contain the 64-char buildHash");
            } else if (measuredBuildHash && verify.buildHash !== measuredBuildHash) {
              errors.push(
                "verify report is stale: buildHash does not match the current build output; rerun npm run game:verify",
              );
            }
            const flowScreenshots = Array.isArray(verify.screenshots) ? verify.screenshots : [];
            const expectedFlowPhases = [
              ...new Set(
                (Array.isArray(gameplay?.verifyFlows) ? gameplay.verifyFlows : [])
                  .map((flow) => (nonEmptyString(flow?.expectPhase) ? flow.expectPhase.trim() : ""))
                  .filter((phase) => phase && phase !== "menu"),
              ),
            ];
            for (const phase of expectedFlowPhases) {
              const shot = flowScreenshots.find(
                (entry) =>
                  entry &&
                  typeof entry === "object" &&
                  entry.phase === phase &&
                  nonEmptyString(entry.file),
              );
              if (!shot) {
                errors.push(
                  `verify report must include a real flow screenshot for phase "${phase}" (run npm run game:verify)`,
                );
                continue;
              }
              const rel = String(shot.file).replaceAll("\\", "/");
              const absolute = projectFile(projectRoot, rel);
              if (!absolute) {
                errors.push(`verify flow screenshot is missing: ${rel}`);
                continue;
              }
              validateRenderedPng(absolute, `verify flow screenshot ${rel}`, errors);
              if (!nonEmptyString(shot.sha256) || !/^[0-9a-f]{64}$/.test(shot.sha256)) {
                errors.push(`verify flow screenshot ${rel} must include the 64-char sha256`);
              } else {
                try {
                  if (sha256File(absolute) !== shot.sha256) {
                    errors.push(`verify flow screenshot ${rel} sha256 mismatch with verify report`);
                  }
                } catch (error) {
                  errors.push(`verify flow screenshot ${rel} is unreadable: ${error.message}`);
                }
              }
            }
          } catch (error) {
            errors.push(`verify report is not valid JSON: ${error.message}`);
          }
        }
      }
    }
    if (!nonEmptyString(perfQa.evidence)) {
      errors.push("contracts.perfQa.evidence path is required");
    } else {
      checkFile(projectRoot, perfQa.evidence, "QA evidence", errors);
    }
  }

  // Attribution / credits contract.
  const attribution = contracts.attribution;
  if (!attribution || typeof attribution !== "object") {
    errors.push("contracts.attribution is required");
  } else {
    if (!nonEmptyString(attribution.file)) {
      errors.push("contracts.attribution.file is required");
    } else {
      const attributionFile = checkFile(projectRoot, attribution.file, "attribution file", errors);
      if (attributionFile) {
        const attributionText = readFileSync(attributionFile, "utf8");
        for (const asset of assets) {
          const spdx = asset?.license?.spdx;
          if (!spdx || spdx === "CC0-1.0" || spdx === "Project-Internal") continue;
          const requiredAttribution = asset?.license?.attribution;
          if (!nonEmptyString(requiredAttribution)) {
            errors.push(`asset ${asset.id}: non-CC0 license requires license.attribution`);
          } else if (!attributionText.includes(requiredAttribution)) {
            errors.push(
              `attribution file ${attribution.file} is missing required attribution for ${asset.id}`,
            );
          }
        }
      }
    }
    if (attribution.includeInCredits !== true) {
      errors.push("contracts.attribution.includeInCredits must be true");
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    stats: {
      intakeTopics: Array.isArray(contracts.intake?.askedTopics)
        ? contracts.intake.askedTopics.length
        : 0,
      audioCues: cueIds.size,
      feelEvents: Array.isArray(contracts.feel?.events) ? contracts.feel.events.length : 0,
      screenshots: Array.isArray(contracts.perfQa?.screenshots)
        ? contracts.perfQa.screenshots.length
        : 0,
    },
  };
}

export function runCheckGameContracts(argv) {
  const args = parseArgs(argv);
  if (!args.project) throw new Error("--project is required");
  const result = checkGameContracts({
    projectRoot: resolve(args.project),
    manifestPath: args.manifest ? resolve(args.manifest) : undefined,
    stylePath: args.style ? resolve(args.style) : undefined,
    contractsPath: args.contracts ? resolve(args.contracts) : undefined,
    buildDir: args.build ? resolve(args.build) : undefined,
  });
  if (!result.ok) {
    for (const error of result.errors) console.error(`ERROR: ${error}`);
    return result;
  }
  console.log(
    `OK: game contracts verified (${result.stats.intakeTopics} intake topics, ${result.stats.audioCues} cues, ${result.stats.feelEvents} feel events, ${result.stats.screenshots} screenshots)`,
  );
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = runCheckGameContracts(process.argv.slice(2)).ok ? 0 : 1;
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
