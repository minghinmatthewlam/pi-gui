#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkGameContracts, REQUIRED_INTAKE_TOPICS } from "./check-game-contracts.mjs";
import { checkUiContract, UI_PREVIEW_FILES } from "./check-ui-contract.mjs";
import { detectProjectPlatform } from "./game-platform.mjs";
import {
  currentBuildHash,
  validateCapturesSidecar,
  validateVerifyReport,
} from "./game-browser-common.mjs";
import { checkUnityEvidence } from "./check-unity-evidence.mjs";

export const PHASES = ["intake", "style", "assets", "gameplay", "evidence", "final"];
const REQUIRED_ANSWER_KEYS = [
  "genre",
  "theme",
  "mood",
  "gameplay",
  "screenFlow",
  "ui",
  "audio",
  "scope",
  "summary",
];
const GENERATED_EVIDENCE_PATHS = [
  "GameDesign/previews/",
  "GameDesign/perf-report.json",
  "GameDesign/captures.json",
  "GameDesign/verify-report.json",
  "GameDesign/qa-evidence.md",
  "GameDesign/license-report.md",
  "ATTRIBUTION.md",
];
const LOCAL_METADATA_PATHS = [".pi/"];
const CHECKPOINT_EXCLUDES = [...GENERATED_EVIDENCE_PATHS, ...LOCAL_METADATA_PATHS].map((entry) =>
  entry.replace(/\/$/, ""),
);
const SECRET_PATTERNS = [
  { name: "private key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "AWS access key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "GitHub token", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: "sk token", pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: "Slack token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "Bearer token", pattern: /\bBearer\s+[A-Za-z0-9._-]{20,}/i },
  {
    name: "API secret assignment",
    pattern:
      /\b(?:SKETCHFAB_API_TOKEN|FREESOUND_[A-Z0-9_]*KEY|API[_-]?KEY|SECRET[_-]?KEY)\b\s*[:=]\s*["'](?![<${\s])[^"']{12,}["']/i,
  },
];
const REQUIRED_PIPELINE_TOOLS = {
  unity: [
    "check-assets.mjs",
    "check-production-assets.mjs",
    "check-ui-contract.mjs",
    "check-ui-coherence.mjs",
    "check-audio-contract.mjs",
    "check-game-contracts.mjs",
    "license-report.mjs",
    "check-unity-evidence.mjs",
  ],
  web: [
    "check-assets.mjs",
    "check-production-assets.mjs",
    "check-ui-contract.mjs",
    "check-ui-coherence.mjs",
    "check-audio-contract.mjs",
    "check-game-contracts.mjs",
    "license-report.mjs",
    "game-capture.mjs",
    "game-verify.mjs",
  ],
};

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) {
      args.positionals = args.positionals ?? [];
      args.positionals.push(key);
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      args[key.slice(2)] = true;
    } else {
      args[key.slice(2)] = next;
      i += 1;
    }
  }
  return args;
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function writeText(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value, "utf8");
}

export function projectPaths(projectRoot) {
  return {
    root: resolve(projectRoot),
    contracts: join(resolve(projectRoot), "GameDesign/contracts.json"),
    style: join(resolve(projectRoot), "GameDesign/style-bible.json"),
    manifest: join(resolve(projectRoot), "GameDesign/asset-manifest.json"),
    decisions: join(resolve(projectRoot), "GameDesign/decisions.md"),
    intake: join(resolve(projectRoot), "GameDesign/intake.md"),
    intakeAnswers: join(resolve(projectRoot), "GameDesign/intake-answers.json"),
    qaEvidence: join(resolve(projectRoot), "GameDesign/qa-evidence.md"),
    packageJson: join(resolve(projectRoot), "package.json"),
  };
}

function deepMerge(target, patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return target;
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      target[key] = deepMerge(
        target[key] && typeof target[key] === "object" && !Array.isArray(target[key])
          ? target[key]
          : {},
        value,
      );
    } else {
      target[key] = value;
    }
  }
  return target;
}

function hasRecordedIntakeApproval(text) {
  return (
    text.trim().length > 0 &&
    /(intake|userConfirmed|user confirmed|входн|пользовател)/i.test(text) &&
    /(confirm|approv|подтвержд|соглас)/i.test(text)
  );
}

export function validateIntakeGate(projectRoot) {
  const paths = projectPaths(projectRoot);
  const errors = [];
  if (!existsSync(paths.contracts)) return ["GameDesign/contracts.json is missing"];
  if (!existsSync(paths.style)) return ["GameDesign/style-bible.json is missing"];
  const contracts = readJson(paths.contracts);
  const style = readJson(paths.style);
  const decisions = existsSync(paths.decisions) ? readFileSync(paths.decisions, "utf8") : "";
  const intake = contracts.intake ?? {};
  const asked = Array.isArray(intake.askedTopics) ? intake.askedTopics : [];
  for (const topic of REQUIRED_INTAKE_TOPICS) {
    if (!asked.includes(topic)) errors.push(`intake.askedTopics is missing "${topic}"`);
  }
  if (intake.userConfirmed !== true) errors.push("intake.userConfirmed must be true");
  if (!nonEmpty(intake.summary)) errors.push("intake.summary is required");
  if (!hasRecordedIntakeApproval(decisions)) {
    errors.push("decisions.md must record user intake approval (run game:apply-intake)");
  }
  for (const key of ["theme", "genre", "mood"]) {
    if (!nonEmpty(style[key])) errors.push(`style.${key} is required`);
  }
  if (!style.motifs || !Array.isArray(style.motifs.allowed) || style.motifs.allowed.length === 0) {
    errors.push("style.motifs.allowed must list at least one motif");
  }
  if (!existsSync(paths.intake) || !nonEmpty(readFileSync(paths.intake, "utf8"))) {
    errors.push("GameDesign/intake.md is required");
  }
  const all = checkGameContracts({ projectRoot: paths.root });
  for (const error of all.errors) {
    if (
      /^contracts\.intake\.|decisions\.md must record the user's intake approval|GameDesign\/decisions\.md must include the user's intake confirmation quote/.test(
        error,
      )
    ) {
      errors.push(error);
    }
  }
  return [...new Set(errors)];
}

export function validateStyleGate(projectRoot) {
  const paths = projectPaths(projectRoot);
  if (!existsSync(paths.style)) return ["GameDesign/style-bible.json is missing"];
  const style = readJson(paths.style);
  const errors = [];
  for (const key of ["theme", "genre", "mood"]) {
    if (!nonEmpty(style[key])) errors.push(`style.${key} is required`);
  }
  if (!style.motifs || !Array.isArray(style.motifs.allowed) || !style.motifs.allowed.length) {
    errors.push("style.motifs.allowed must list at least one motif");
  }
  const contract = style.uiContract;
  if (!contract || typeof contract !== "object") {
    errors.push("style.uiContract is required");
    return errors;
  }
  if (!Array.isArray(contract.references) || contract.references.length < 2) {
    errors.push("style.uiContract.references needs at least 2 structured references");
  } else {
    for (const [index, ref] of contract.references.entries()) {
      const ok =
        ref &&
        typeof ref === "object" &&
        !Array.isArray(ref) &&
        ["source", "title", "takeaway"].every((key) => nonEmpty(ref[key]));
      if (!ok) {
        errors.push(
          `style.uiContract.references[${index}] must be { source, title, takeaway } (reference-only, not an anchor)`,
        );
      }
    }
  }
  const roles = contract.paletteRoles ?? {};
  const palette = new Set((style.palette ?? []).map((c) => String(c).toLowerCase()));
  for (const role of ["background", "surface", "text", "primary", "accent", "danger"]) {
    if (typeof roles[role] !== "string" || !/^#[0-9a-f]{6}$/i.test(roles[role])) {
      errors.push(`style.uiContract.paletteRoles.${role} must be #RRGGBB`);
    } else if (!palette.has(roles[role].toLowerCase())) {
      errors.push(`style.uiContract.paletteRoles.${role} must use style.palette`);
    }
  }
  for (const key of ["menu", "hud", "cards"]) {
    if (!nonEmpty(contract.layout?.[key]))
      errors.push(`style.uiContract.layout.${key} is required`);
  }
  if (!Array.isArray(contract.forbidden) || !contract.forbidden.length) {
    errors.push("style.uiContract.forbidden must list anti-slop rules");
  }
  return errors;
}

function run(command, args, cwd, options = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    timeout: options.timeout ?? 120_000,
    shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(command),
  });
  return {
    label: options.label ?? `${command} ${args.join(" ")}`,
    status: result.status ?? 1,
    ok: result.status === 0,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    output: `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim(),
  };
}

function nodeTool(projectRoot, file, args, label) {
  return run(
    process.execPath,
    [join(projectRoot, "Tools/GamePipeline", file), ...args],
    projectRoot,
    {
      label: label ?? `node Tools/GamePipeline/${file}`,
    },
  );
}

function npmRun(projectRoot, script) {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  return run(npm, ["run", script], projectRoot, { label: `npm run ${script}` });
}

function hasNpmScript(projectRoot, script) {
  const paths = projectPaths(projectRoot);
  if (!existsSync(paths.packageJson)) return false;
  const pkg = readJson(paths.packageJson);
  return Boolean(pkg.scripts?.[script]);
}

export function applyIntake(projectRoot, answersInput) {
  const root = resolve(projectRoot);
  const paths = projectPaths(root);
  let answers = answersInput;
  if (typeof answersInput === "string") {
    const answersPath = resolve(root, answersInput);
    if (!existsSync(answersPath))
      return { ok: false, errors: [`answers file not found: ${answersInput}`] };
    answers = readJson(answersPath);
  }
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
    return { ok: false, errors: ["intake answers must be a JSON object"] };
  }
  const errors = [];
  for (const key of REQUIRED_ANSWER_KEYS) {
    if (!nonEmpty(answers[key])) errors.push(`answers.${key} is required`);
  }
  const confirmation = answers.confirmation;
  if (!confirmation || confirmation.confirmedByUser !== true) {
    errors.push(
      "answers.confirmation.confirmedByUser must be true; ask the user and wait for their confirmation before apply-intake",
    );
  }
  if (!nonEmpty(confirmation?.userQuote)) {
    errors.push("answers.confirmation.userQuote must quote the user's actual confirmation");
  }
  if (
    !nonEmpty(confirmation?.confirmedAt) ||
    Number.isNaN(Date.parse(String(confirmation?.confirmedAt)))
  ) {
    errors.push("answers.confirmation.confirmedAt must be an ISO timestamp");
  }
  if (errors.length) return { ok: false, errors };
  if (!existsSync(paths.contracts))
    errors.push("GameDesign/contracts.json is missing (run bootstrap)");
  if (!existsSync(paths.style)) errors.push("GameDesign/style-bible.json is missing");
  if (errors.length) return { ok: false, errors };

  const contracts = readJson(paths.contracts);
  const style = readJson(paths.style);
  if (answers.contracts && typeof answers.contracts === "object") {
    deepMerge(contracts, answers.contracts);
  }
  contracts.intake = {
    askedTopics: [...REQUIRED_INTAKE_TOPICS],
    userConfirmed: true,
    summary: answers.summary.trim(),
    confirmation: {
      confirmedByUser: true,
      userQuote: confirmation.userQuote.trim(),
      confirmedAt: String(confirmation.confirmedAt).trim(),
    },
  };
  if (nonEmpty(answers.title)) {
    style.title = answers.title.trim();
    if (!nonEmpty(contracts.copy?.title))
      contracts.copy = { ...contracts.copy, title: style.title };
    if (!nonEmpty(contracts.gameplay?.title)) {
      contracts.gameplay = { ...contracts.gameplay, title: style.title };
    }
  }
  style.theme = answers.theme.trim();
  style.genre = answers.genre.trim();
  style.mood = answers.mood.trim();
  if (answers.motifs && typeof answers.motifs === "object") {
    style.motifs = {
      allowed: Array.isArray(answers.motifs.allowed) ? answers.motifs.allowed : [],
      forbidden: Array.isArray(answers.motifs.forbidden) ? answers.motifs.forbidden : [],
    };
  }
  writeJson(paths.contracts, contracts);
  writeJson(paths.style, style);

  const sections = [
    ["genre", "Genre"],
    ["theme", "Theme / setting"],
    ["mood", "Mood / tone"],
    ["gameplay", "Gameplay"],
    ["screenFlow", "Screen-flow"],
    ["ui", "UI"],
    ["audio", "Audio"],
    ["scope", "Scope / platform"],
  ];
  const intakeMd = [
    `# Intake Answers — ${style.title ?? "Game"}`,
    "",
    "Confirmed by the user before TZ/code. Source of truth for `GameDesign/contracts.json -> intake`.",
    "",
    "| Topic | Answer |",
    "| --- | --- |",
    ...sections.map(
      ([key, label]) =>
        `| ${label} | ${String(answers[key]).replaceAll("|", "\\|").replace(/\r?\n/g, " ")} |`,
    ),
    "",
    `Summary: ${answers.summary.trim()}`,
    "",
  ].join("\n");
  writeText(paths.intake, intakeMd);

  const decisions = existsSync(paths.decisions) ? readFileSync(paths.decisions, "utf8") : "";
  const approvalMarker = "## Intake approval";
  const quote = confirmation.userQuote.trim();
  let nextDecisions = decisions;
  if (!nextDecisions.includes(approvalMarker)) {
    nextDecisions = `${nextDecisions.trimEnd()}\n\n${approvalMarker}\n\n- User confirmed intake (${String(confirmation.confirmedAt).trim()}): "${quote}"\n- Summary: ${answers.summary.trim()}\n- Topics: ${REQUIRED_INTAKE_TOPICS.join(", ")}\n`;
  } else if (!nextDecisions.includes(quote)) {
    nextDecisions = `${nextDecisions.trimEnd()}\n- User confirmed intake update (${String(confirmation.confirmedAt).trim()}): "${quote}"\n`;
  }
  if (nextDecisions !== decisions) writeText(paths.decisions, nextDecisions);
  const gate = validateIntakeGate(root);
  return {
    ok: gate.length === 0,
    errors: gate,
    message: gate.length === 0 ? "intake recorded; gate passed" : "intake recorded; gate failed",
  };
}

function writeQaEvidence(projectRoot, stepResults, extra = {}) {
  const allOk = stepResults.length > 0 && stepResults.every((step) => step.ok);
  const lines = [
    "# QA Evidence",
    "",
    `Generated by \`gameflow final\` at ${new Date().toISOString()}.`,
    "",
    `Final gate status: ${allOk ? "PASS" : "FAIL"}`,
    "",
    "| Step | Result |",
    "| --- | --- |",
    ...stepResults.map(
      (step) =>
        `| ${step.label.replaceAll("|", "\\|")} | ${step.ok ? "PASS" : `FAIL (exit ${step.status})`} |`,
    ),
    "",
    extra.perfReport
      ? `Perf report: \`GameDesign/perf-report.json\` (avgFrameMs ${extra.perfReport.avgFrameMs}, drawCalls ${extra.perfReport.drawCalls}, triangles ${extra.perfReport.triangles}, heapMB ${extra.perfReport.heapMB}).`
      : "Perf report: not generated (non-web project or capture unavailable).",
    "",
    "Unverified limitations must be added here or in `GameDesign/decisions.md` before release.",
    "",
  ];
  writeText(projectPaths(projectRoot).qaEvidence, lines.join("\n"));
}

function isLocalMetadataPath(path) {
  return LOCAL_METADATA_PATHS.some(
    (prefix) => path === prefix.replace(/\/$/, "") || path.startsWith(prefix),
  );
}

function gitStatus(projectRoot) {
  if (!existsSync(join(projectRoot, ".git"))) return { ok: false, error: "no git repository" };
  const head = run("git", ["rev-parse", "--verify", "HEAD"], projectRoot, { label: "git HEAD" });
  if (!head.ok)
    return { ok: false, error: 'no commits yet — run npm run game:checkpoint -- "message"' };
  const status = run("git", ["status", "--porcelain"], projectRoot, { label: "git status" });
  if (!status.ok) return { ok: false, error: status.output };
  const dirty = String(status.stdout ?? "")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.slice(3).trim().replace(/^"|"$/g, "").replaceAll("\\", "/"))
    .filter(
      (path) =>
        !isLocalMetadataPath(path) &&
        !GENERATED_EVIDENCE_PATHS.some((prefix) => path === prefix || path.startsWith(prefix)),
    );
  if (dirty.length) {
    return {
      ok: false,
      error: `uncommitted source files: ${dirty.join(", ")} — run npm run game:checkpoint -- "message"`,
    };
  }
  return { ok: true };
}

function runUnityEvidence(projectRoot, writePerfReport) {
  const root = resolve(projectRoot);
  const tool = join(root, "Tools/GamePipeline/check-unity-evidence.mjs");
  if (!existsSync(tool)) {
    return {
      ok: false,
      steps: [
        {
          label: "unity-evidence",
          ok: false,
          status: 1,
          output: "check-unity-evidence.mjs is missing",
        },
      ],
    };
  }
  const args = ["--project", ".", ...(writePerfReport ? ["--write-perf-report"] : [])];
  const step = nodeTool(root, "check-unity-evidence.mjs", args, "unity-evidence");
  return { ok: step.ok, steps: [step] };
}

function failStep(label, messages) {
  return { label, ok: false, status: 1, output: messages.join("\n") };
}

export function runCaptureAndVerify(projectRoot) {
  const root = resolve(projectRoot);
  if (detectProjectPlatform(root) === "unity") {
    return runUnityEvidence(root, true);
  }
  const steps = [];
  const scriptErrors = [];
  if (!existsSync(pathsPackage(root))) {
    scriptErrors.push("package.json is required for a web game project");
  } else {
    for (const script of ["game:capture", "game:verify"]) {
      if (!hasNpmScript(root, script)) {
        scriptErrors.push(`package.json scripts.${script} is required`);
      }
    }
  }
  const captureFile = join(root, "Tools/GamePipeline/game-capture.mjs");
  const verifyFile = join(root, "Tools/GamePipeline/game-verify.mjs");
  if (!existsSync(captureFile)) scriptErrors.push("Tools/GamePipeline/game-capture.mjs is missing");
  if (!existsSync(verifyFile)) scriptErrors.push("Tools/GamePipeline/game-verify.mjs is missing");
  if (scriptErrors.length > 0) {
    return { ok: false, steps: [failStep("game:capture/verify requirements", scriptErrors)] };
  }
  steps.push(nodeTool(root, "game-capture.mjs", ["--project", "."], "game:capture"));
  if (!steps.at(-1).ok) return { ok: false, steps };
  steps.push(nodeTool(root, "game-verify.mjs", ["--project", "."], "game:verify"));
  if (!steps.at(-1).ok) return { ok: false, steps };
  const hash = currentBuildHash(root);
  const sidecarErrors = validateCapturesSidecar(root, UI_PREVIEW_FILES, {
    expectedBuildHash: hash,
  });
  if (sidecarErrors.length > 0) {
    steps.push(failStep("captures sidecar freshness", sidecarErrors));
  }
  const verifyErrors = validateVerifyReport(root, hash);
  if (verifyErrors.length > 0) {
    steps.push(failStep("verify report freshness", verifyErrors));
  }
  return { ok: steps.every((step) => step.ok), steps };
}

function pathsPackage(root) {
  return join(root, "package.json");
}

function perfReportFreshnessErrors(projectRoot) {
  const reportPath = join(projectRoot, "GameDesign/perf-report.json");
  if (!existsSync(reportPath)) {
    return ["GameDesign/perf-report.json is missing; run game capture/Unity evidence"];
  }
  try {
    const report = readJson(reportPath);
    const expected = currentBuildHash(projectRoot);
    if (!expected) return ["current build output is missing for perf-report buildHash check"];
    if (typeof report.buildHash !== "string" || !/^[0-9a-f]{64}$/.test(report.buildHash)) {
      return ["GameDesign/perf-report.json must contain the 64-char buildHash"];
    }
    if (report.buildHash !== expected) {
      return [
        "GameDesign/perf-report.json is stale: buildHash does not match the current build output",
      ];
    }
    return [];
  } catch (error) {
    return [`GameDesign/perf-report.json is invalid: ${error.message}`];
  }
}

function runLicenseReportStep(root) {
  return nodeTool(
    root,
    "license-report.mjs",
    [
      "--manifest",
      "GameDesign/asset-manifest.json",
      "--out",
      "GameDesign/license-report.md",
      "--attribution",
      "ATTRIBUTION.md",
    ],
    "license-report + ATTRIBUTION.md",
  );
}

export function runFinal(projectRoot, options = {}) {
  const root = resolve(projectRoot);
  const platform = detectProjectPlatform(root);
  const steps = [];
  const requiredTools = REQUIRED_PIPELINE_TOOLS[platform] ?? REQUIRED_PIPELINE_TOOLS.web;
  for (const requiredTool of requiredTools) {
    if (!existsSync(join(root, "Tools/GamePipeline", requiredTool))) {
      steps.push({
        label: requiredTool,
        ok: false,
        status: 1,
        output: `required pipeline tool is missing: Tools/GamePipeline/${requiredTool}`,
      });
    }
  }
  if (steps.some((step) => !step.ok)) return finishFinal(root, steps, options);

  const manifestExists = existsSync(join(root, "GameDesign/asset-manifest.json"));
  if (platform === "unity") {
    if (manifestExists) steps.push(runLicenseReportStep(root));
    if (!steps.at(-1)?.ok && manifestExists) return finishFinal(root, steps, options);
    const evidence = runUnityEvidence(root, true);
    steps.push(...evidence.steps);
    if (!evidence.ok) return finishFinal(root, steps, options);
  } else {
    const scriptErrors = [];
    if (!existsSync(join(root, "package.json"))) {
      scriptErrors.push("package.json is required for a web game project");
    } else {
      for (const script of ["check", "game:capture", "game:verify"]) {
        if (!hasNpmScript(root, script)) {
          scriptErrors.push(`package.json scripts.${script} is required for game:final`);
        }
      }
    }
    if (scriptErrors.length > 0) {
      steps.push(failStep("web project scripts", scriptErrors));
      return finishFinal(root, steps, options);
    }
    steps.push(npmRun(root, "check"));
    if (!steps.at(-1).ok) return finishFinal(root, steps, options);
    if (manifestExists) steps.push(runLicenseReportStep(root));
    if (!steps.at(-1)?.ok && manifestExists) return finishFinal(root, steps, options);
    const capture = runCaptureAndVerify(root);
    steps.push(...capture.steps);
    if (!capture.ok) return finishFinal(root, steps, options);
  }

  const checks = [
    [
      "check-assets.mjs",
      [
        "--project",
        ".",
        "--manifest",
        "GameDesign/asset-manifest.json",
        "--style",
        "GameDesign/style-bible.json",
      ],
      "check-assets",
    ],
    ["check-production-assets.mjs", ["--project", "."], "check-production-assets"],
    ["check-audio-contract.mjs", ["--project", "."], "check-audio-contract"],
    ["check-ui-contract.mjs", ["--project", "."], "check-ui-contract"],
    ["check-ui-coherence.mjs", ["--project", "."], "check-ui-coherence"],
  ];
  for (const [file, args, label] of checks) {
    steps.push(nodeTool(root, file, args, label));
  }
  let perfReport = null;
  if (existsSync(join(root, "GameDesign/perf-report.json"))) {
    try {
      perfReport = readJson(join(root, "GameDesign/perf-report.json"));
    } catch {
      perfReport = null;
    }
  }
  writeQaEvidence(root, steps, { perfReport });
  steps.push(
    nodeTool(root, "check-game-contracts.mjs", ["--project", "."], "check-game-contracts"),
  );
  const git = gitStatus(root);
  steps.push({
    label: "git final state",
    ok: git.ok,
    status: git.ok ? 0 : 1,
    output: git.ok ? "committed source; only generated evidence may be modified" : git.error,
  });
  return finishFinal(root, steps, options);
}

function finishFinal(projectRoot, steps, options = {}) {
  const ok = steps.length > 0 && steps.every((step) => step.ok);
  let perfReport = null;
  if (existsSync(join(projectRoot, "GameDesign/perf-report.json"))) {
    try {
      perfReport = readJson(join(projectRoot, "GameDesign/perf-report.json"));
    } catch {
      perfReport = null;
    }
  }
  try {
    writeQaEvidence(projectRoot, steps, { perfReport });
  } catch {
    // project may be missing GameDesign; preserve the returned failure details
  }
  return { ok, steps };
}

export function runGate(projectRoot, phase) {
  const root = resolve(projectRoot);
  if (phase === "intake") {
    const errors = validateIntakeGate(root);
    return { ok: errors.length === 0, errors, steps: [] };
  }
  if (phase === "style") {
    const errors = validateStyleGate(root);
    return { ok: errors.length === 0, errors, steps: [] };
  }
  if (phase === "assets") {
    const steps = [];
    if (existsSync(join(root, "Tools/GamePipeline/license-report.mjs"))) {
      steps.push(
        nodeTool(
          root,
          "license-report.mjs",
          [
            "--manifest",
            "GameDesign/asset-manifest.json",
            "--out",
            "GameDesign/license-report.md",
            "--attribution",
            "ATTRIBUTION.md",
          ],
          "license-report + ATTRIBUTION.md",
        ),
      );
    }
    steps.push(
      nodeTool(
        root,
        "check-assets.mjs",
        [
          "--project",
          ".",
          "--manifest",
          "GameDesign/asset-manifest.json",
          "--style",
          "GameDesign/style-bible.json",
        ],
        "check-assets",
      ),
      nodeTool(root, "check-production-assets.mjs", ["--project", "."], "check-production-assets"),
      nodeTool(root, "check-audio-contract.mjs", ["--project", "."], "check-audio-contract"),
    );
    return { ok: steps.every((s) => s.ok), errors: [], steps };
  }
  if (phase === "ui") {
    const result = checkUiContract({ projectRoot: root });
    const coherence = nodeTool(
      root,
      "check-ui-coherence.mjs",
      ["--project", "."],
      "check-ui-coherence",
    );
    const errors = [...result.errors];
    if (!coherence.ok) errors.push(coherence.output.slice(-1200));
    return { ok: result.ok && coherence.ok, errors, steps: [coherence] };
  }
  if (phase === "gameplay") {
    if (detectProjectPlatform(root) === "unity") {
      const evidence = runUnityEvidence(root, false);
      return {
        ok: evidence.ok,
        errors: evidence.ok
          ? []
          : evidence.steps.filter((step) => !step.ok).map((step) => step.output.slice(-1200)),
        steps: evidence.steps,
      };
    }
    if (hasNpmScript(root, "check")) {
      const step = npmRun(root, "check");
      return { ok: step.ok, errors: step.ok ? [] : [step.output.slice(-1200)], steps: [step] };
    }
    return {
      ok: false,
      errors: [
        "No npm project check found. Add package.json scripts.check (or use the Unity unity-evidence.json flow).",
      ],
      steps: [],
    };
  }
  if (phase === "evidence") {
    const capture = runCaptureAndVerify(root);
    const errors = capture.ok
      ? []
      : capture.steps
          .filter((step) => !step.ok)
          .map((step) => `${step.label}: ${step.output.slice(-600)}`);
    return { ok: capture.ok, errors, steps: capture.steps };
  }
  if (phase === "final") {
    const result = validateFinalReadOnly(root);
    return {
      ok: result.ok,
      errors: result.ok
        ? []
        : result.steps.filter((s) => !s.ok).map((s) => `${s.label}: ${s.output.slice(-600)}`),
      steps: result.steps,
    };
  }
  return { ok: false, errors: [`unknown phase: ${phase}; use ${PHASES.join("|")}`], steps: [] };
}

export function validateFinalReadOnly(projectRoot) {
  const root = resolve(projectRoot);
  const platform = detectProjectPlatform(root);
  const steps = [];
  const requiredTools = REQUIRED_PIPELINE_TOOLS[platform] ?? REQUIRED_PIPELINE_TOOLS.web;
  for (const requiredTool of requiredTools) {
    if (!existsSync(join(root, "Tools/GamePipeline", requiredTool))) {
      steps.push(
        failStep("required pipeline tools", [
          `required pipeline tool is missing: Tools/GamePipeline/${requiredTool}`,
        ]),
      );
    }
  }
  if (steps.length > 0) return { ok: false, steps };

  if (platform === "web") {
    const scriptErrors = [];
    if (!existsSync(pathsPackage(root))) {
      scriptErrors.push("package.json is required for a web game project");
    } else {
      for (const script of ["check", "game:capture", "game:verify"]) {
        if (!hasNpmScript(root, script)) {
          scriptErrors.push(`package.json scripts.${script} is required for game:final`);
        }
      }
    }
    steps.push({
      label: "web project scripts",
      ok: scriptErrors.length === 0,
      status: scriptErrors.length === 0 ? 0 : 1,
      output: scriptErrors.join("\n"),
    });
  }

  const checks = [
    [
      "check-assets.mjs",
      [
        "--project",
        ".",
        "--manifest",
        "GameDesign/asset-manifest.json",
        "--style",
        "GameDesign/style-bible.json",
      ],
      "check-assets",
    ],
    ["check-production-assets.mjs", ["--project", "."], "check-production-assets"],
    ["check-audio-contract.mjs", ["--project", "."], "check-audio-contract"],
    ["check-ui-contract.mjs", ["--project", "."], "check-ui-contract"],
    ["check-ui-coherence.mjs", ["--project", "."], "check-ui-coherence"],
    ["check-game-contracts.mjs", ["--project", "."], "check-game-contracts"],
  ];
  for (const [file, args, label] of checks) {
    steps.push(nodeTool(root, file, args, label));
  }

  if (platform === "unity") {
    const evidence = checkUnityEvidence(root, { writePerfReport: false });
    steps.push({
      label: "unity-evidence",
      ok: evidence.ok,
      status: evidence.ok ? 0 : 1,
      output: evidence.errors.join("\n"),
    });
    const perfErrors = perfReportFreshnessErrors(root);
    steps.push({
      label: "perf report freshness",
      ok: perfErrors.length === 0,
      status: perfErrors.length === 0 ? 0 : 1,
      output: perfErrors.join("\n"),
    });
  } else {
    const hash = currentBuildHash(root);
    const sidecarErrors = validateCapturesSidecar(root, UI_PREVIEW_FILES, {
      expectedBuildHash: hash,
    });
    steps.push({
      label: "captures sidecar freshness",
      ok: sidecarErrors.length === 0,
      status: sidecarErrors.length === 0 ? 0 : 1,
      output: sidecarErrors.join("\n"),
    });
    const verifyErrors = validateVerifyReport(root, hash);
    steps.push({
      label: "verify report freshness",
      ok: verifyErrors.length === 0,
      status: verifyErrors.length === 0 ? 0 : 1,
      output: verifyErrors.join("\n"),
    });
    const perfErrors = perfReportFreshnessErrors(root);
    steps.push({
      label: "perf report freshness",
      ok: perfErrors.length === 0,
      status: perfErrors.length === 0 ? 0 : 1,
      output: perfErrors.join("\n"),
    });
  }

  const qaPath = join(root, "GameDesign/qa-evidence.md");
  const qaText = existsSync(qaPath) ? readFileSync(qaPath, "utf8") : "";
  const qaOk =
    qaText.includes("Final gate status: PASS") && !qaText.includes("Final gate status: FAIL");
  steps.push({
    label: "qa-evidence final status",
    ok: qaOk,
    status: qaOk ? 0 : 1,
    output: qaOk
      ? "qa-evidence.md records a green final gate"
      : "qa-evidence.md has no green Final gate status: PASS",
  });
  const attributionOk = existsSync(join(root, "ATTRIBUTION.md"));
  steps.push({
    label: "ATTRIBUTION.md",
    ok: attributionOk,
    status: attributionOk ? 0 : 1,
    output: attributionOk ? "present" : "ATTRIBUTION.md is missing (run game:gate assets)",
  });
  const git = gitStatus(root);
  steps.push({
    label: "git final state",
    ok: git.ok,
    status: git.ok ? 0 : 1,
    output: git.ok ? "committed source; only generated evidence may be modified" : git.error,
  });
  return { ok: steps.every((step) => step.ok), steps };
}

export function getGameflowStatus(projectRoot) {
  const root = resolve(projectRoot);
  const platform = detectProjectPlatform(root);
  const phases = [];
  let firstFail = null;
  for (const phase of ["intake", "style", "assets", "gameplay", "evidence"]) {
    let result;
    if (phase === "gameplay") {
      if (platform === "unity") {
        const evidence = checkUnityEvidence(root, { writePerfReport: false });
        result = { ok: evidence.ok, errors: evidence.errors };
      } else {
        const errors = [];
        if (!hasNpmScript(root, "check")) errors.push("package.json scripts.check is missing");
        if (!existsSync(join(root, "src")) && !existsSync(join(root, "index.html"))) {
          errors.push("no game source yet");
        }
        result = { ok: errors.length === 0, errors };
      }
    } else if (phase === "evidence") {
      if (platform === "unity") {
        const evidence = checkUnityEvidence(root, { writePerfReport: false });
        const errors = [...evidence.errors, ...perfReportFreshnessErrors(root)];
        result = { ok: errors.length === 0, errors };
      } else {
        const hash = currentBuildHash(root);
        const errors = [
          ...validateCapturesSidecar(root, UI_PREVIEW_FILES, { expectedBuildHash: hash }),
          ...validateVerifyReport(root, hash),
          ...perfReportFreshnessErrors(root),
        ];
        result = { ok: errors.length === 0, errors };
      }
    } else {
      result = runGate(root, phase);
    }
    phases.push({ phase, ok: result.ok, errors: result.errors ?? [] });
    if (!firstFail && !result.ok) firstFail = phase;
  }

  const finalErrors = [];
  if (phases.some((phase) => !phase.ok)) {
    finalErrors.push("earlier phases are not green");
  }
  const qaPath = join(root, "GameDesign/qa-evidence.md");
  const qaText = existsSync(qaPath) ? readFileSync(qaPath, "utf8") : "";
  if (!qaText.includes("Final gate status: PASS")) {
    finalErrors.push("qa-evidence.md has no green `gameflow final` run (Final gate status: PASS)");
  }
  if (qaText.includes("Final gate status: FAIL")) {
    finalErrors.push("qa-evidence.md records a failed final gate");
  }
  if (!existsSync(join(root, "ATTRIBUTION.md"))) {
    finalErrors.push("ATTRIBUTION.md missing (run game:gate assets)");
  }
  const git = gitStatus(root);
  if (!git.ok) finalErrors.push(git.error);
  const finalResult = { ok: finalErrors.length === 0, errors: finalErrors };
  phases.push({ phase: "final", ok: finalResult.ok, errors: finalResult.errors });
  if (!firstFail && !finalResult.ok) firstFail = "final";
  const currentPhase = firstFail ?? "final";
  return { ok: !firstFail, platform, phases, currentPhase };
}

export function gameNext(projectRoot) {
  const status = getGameflowStatus(projectRoot);
  const phase = status.currentPhase;
  const guides = {
    intake: [
      "Phase: intake",
      "Action: ask the user the mandatory intake questions in GameDesign/intake.md (genre/theme/mood, gameplay/screen-flow, UI references+tone, audio cues/style, scope).",
      "Then: fill GameDesign/intake-answers.json and run `npm run game:apply-intake` (or node Tools/GamePipeline/gameflow.mjs apply-intake).",
      "Load before UI/audio work: game-ui-ux, audio-design, game-visuals, create-game-assets (Catalog or direct SKILL.md read).",
      "Gate: npm run game:gate intake",
    ],
    style: [
      "Phase: style",
      "Action: fill style-bible.json theme/genre/mood/motifs, uiContract structured references {source,title,takeaway}, paletteRoles from style.palette, layout.menu/hud/cards, forbidden; put reference-only files in GameDesign/references/ (not style-anchors).",
      "Gate: npm run game:gate style",
    ],
    assets: [
      "Phase: assets",
      "Action: search and download real CC0/OFL/MIT/CC-BY resources (npm run asset:search / asset:fetch), register used font/icon/audio/visual assets with fit metadata, set uiContract.fontAsset/iconPack, add 4+ real style anchors (not references).",
      "Gate: npm run game:gate assets",
    ],
    gameplay: [
      "Phase: gameplay",
      "Action: implement the vertical slice and tests; expose body[data-phase] and window.__gameDiagnostics.snapshot() with phase/drawCalls/triangles/heapMB, fill gameplay.verifyFlows for every state/win/lose/credits and Unity unity-evidence.json for Unity.",
      "Gate: npm run game:gate gameplay",
    ],
    evidence: [
      "Phase: evidence",
      "Action: run npm run game:capture && npm run game:verify to produce real UI screenshots, captures.json, perf-report.json; review them with the user.",
      "Gate: npm run game:gate evidence",
    ],
    final: [
      "Phase: final",
      'Action: run `npm run game:final`, fix failures, commit source with `npm run game:checkpoint -- "message"`, then rerun `npm run game:final`.',
      "`npm run game:final` is the canonical completion run and writes evidence; `npm run game:gate final` is read-only validation of the existing evidence (safe for a final standalone check after game:final).",
      "Do NOT claim done without a fresh green `npm run game:final` (exit 0).",
    ],
  };
  const lines = guides[phase];
  return {
    phase,
    status,
    text: lines.join("\n"),
  };
}

function scanStagedSecrets(root) {
  const diff = run("git", ["diff", "--cached", "--unified=0", "--no-color"], root, {
    label: "git diff --cached",
  });
  if (!diff.ok) return [];
  const hits = new Set();
  let currentFile = "staged file";
  for (const line of String(diff.stdout ?? "").split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6);
      continue;
    }
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    const added = line.slice(1);
    for (const { name, pattern } of SECRET_PATTERNS) {
      if (pattern.test(added)) hits.add(`${currentFile}: ${name}`);
    }
  }
  return [...hits];
}

export function runCheckpoint(projectRoot, message = "chore: checkpoint") {
  const root = resolve(projectRoot);
  if (!existsSync(join(root, ".git"))) return { ok: false, errors: ["not a git repository"] };
  const addArgs = [
    "add",
    "-A",
    "--",
    ".",
    ...CHECKPOINT_EXCLUDES.map((entry) => `:(exclude)${entry}`),
  ];
  const add = run("git", addArgs, root, { label: "git add source files" });
  if (!add.ok) return { ok: false, errors: [add.output] };
  const diff = run("git", ["diff", "--cached", "--quiet"], root, { label: "git diff --cached" });
  if (diff.ok) return { ok: true, message: "nothing to commit" };
  const secretHits = scanStagedSecrets(root);
  if (secretHits.length > 0) {
    run("git", ["reset", "-q"], root, { label: "git reset staged secrets" });
    return {
      ok: false,
      errors: [
        `staged changes contain possible secrets; refusing to commit: ${secretHits.join(", ")}`,
      ],
    };
  }
  const name = run("git", ["config", "user.name"], root, { label: "git config user.name" });
  const email = run("git", ["config", "user.email"], root, { label: "git config user.email" });
  const commitArgs = [
    ...(name.ok && name.output ? [] : ["-c", "user.name=PIGUI Game Pipeline"]),
    ...(email.ok && email.output ? [] : ["-c", "user.email=pipeline@localhost"]),
    "commit",
    "-m",
    message,
  ];
  const commit = run("git", commitArgs, root, { label: "git commit" });
  if (!commit.ok) return { ok: false, errors: [commit.output] };
  return { ok: true, message: commit.output };
}

export function runGameflow(argv) {
  const args = parseArgs(argv);
  const command = args.positionals?.[0] ?? "status";
  const projectRoot = resolve(args.project ?? ".");
  if (command === "apply-intake") {
    const answersPath = args.answers ?? "GameDesign/intake-answers.json";
    const result = applyIntake(projectRoot, answersPath);
    if (!result.ok) {
      for (const error of result.errors) console.error(`ERROR: ${error}`);
      return result;
    }
    console.log(`OK: ${result.message}`);
    return result;
  }
  if (command === "status") {
    const status = getGameflowStatus(projectRoot);
    console.log(JSON.stringify(status, null, 2));
    return { ok: true, status };
  }
  if (command === "next") {
    const next = gameNext(projectRoot);
    console.log(next.text);
    return { ok: true, ...next };
  }
  if (command === "gate") {
    const phase = args.positionals?.[1];
    if (!phase)
      throw new Error("usage: gameflow gate <intake|style|assets|gameplay|ui|evidence|final>");
    const result = runGate(projectRoot, phase);
    for (const step of result.steps) {
      console.log(
        `${step.ok ? "OK" : "FAIL"} ${step.label}${step.ok ? "" : `\n${step.output.slice(-1200)}`}`,
      );
    }
    for (const error of result.errors ?? []) console.error(`ERROR: ${error}`);
    return result;
  }
  if (command === "final") {
    const result = runFinal(projectRoot);
    for (const step of result.steps) {
      console.log(
        `${step.ok ? "OK" : "FAIL"} ${step.label}${step.ok ? "" : `\n${step.output.slice(-1500)}`}`,
      );
    }
    if (!result.ok) console.error("ERROR: game final gate failed");
    return result;
  }
  if (command === "checkpoint") {
    const positionalMessage = args.positionals?.slice(1).join(" ").trim();
    const message = args.message ?? (positionalMessage || "chore: checkpoint after game gate");
    const result = runCheckpoint(projectRoot, message);
    if (!result.ok) {
      for (const error of result.errors ?? []) console.error(`ERROR: ${error}`);
      return result;
    }
    console.log(`OK: ${result.message.split("\n")[0]}`);
    return result;
  }
  throw new Error(`unknown gameflow command: ${command}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = runGameflow(process.argv.slice(2));
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
