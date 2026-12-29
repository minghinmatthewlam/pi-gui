import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { repairJsonStringFields } from "./argument-repair.js";
import { installTurnReference } from "./turn-reference.js";
import { toolConfirmedSourceChange, toolMayChangeSource } from "./tool-result-freshness.js";
import { messageText } from "./session-supervisor-utils.js";
import {
  checkCommand,
  isBuildOrVerificationScript,
  isCustomNodeCheck,
  isTemporaryVerificationPath,
  isVerificationCommand,
  runsTestCommand,
  runsVerificationCommand,
  shellChangesOnlyTemporaryArtifacts,
} from "./verification-command.js";
import { describeFileChecks } from "./project-verification.js";
import { collectScopeConstraints, scopeViolation } from "./scope-fidelity.js";

type Status = "pending" | "verified" | "blocked" | "not_applicable";
interface Criterion {
  id: string;
  check: string;
  status: Status;
  evidence?: string;
  reason?: string;
  revised?: boolean;
}
interface Readiness {
  taskId: string;
  requestId?: string;
  criteria: Criterion[];
  stage?: string;
  next?: string;
  latestEvidence?: string;
  pendingEvidence?: { criterionId: string; evidence: string }[];
}

const LATEST_EVIDENCE = /^(?:latest|last|last[-_ ]?(?:check|success|verification))$/i;

function hasConfirmedGameIntake(projectRoot: string): boolean {
  try {
    const contracts = JSON.parse(
      readFileSync(join(projectRoot, "GameDesign/contracts.json"), "utf8"),
    ) as { intake?: { userConfirmed?: unknown } } | null;
    return contracts?.intake?.userConfirmed === true;
  } catch {
    return false;
  }
}

function gameProjectRoots(cwd: unknown): string[] {
  if (typeof cwd !== "string" || !cwd) return [];
  const start = resolve(cwd);
  const roots = new Set<string>();
  let current = start;
  for (;;) {
    if (existsSync(join(current, "GameDesign/contracts.json")) && hasConfirmedGameIntake(current)) {
      roots.add(current);
      break;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  if (roots.size > 0) return [...roots];
  try {
    for (const entry of readdirSync(start, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === "node_modules" || entry.name.startsWith(".")) {
        continue;
      }
      const child = resolve(start, entry.name);
      if (existsSync(join(child, "GameDesign/contracts.json")) && hasConfirmedGameIntake(child)) {
        roots.add(child);
      }
    }
  } catch {
    return [];
  }
  return [...roots];
}

function splitShellTokens(source: string): string[] | null {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i] ?? "";
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (quote) return null;
  if (current) tokens.push(current);
  return tokens;
}

function scriptRunsGameflowFinal(projectRoot: string, script: unknown): boolean {
  if (typeof script !== "string") return false;
  if (/[;&|<>`]|\$\(/.test(script)) return false;
  const tokens = splitShellTokens(script.trim());
  if (!tokens || tokens.length !== 3) return false;
  const scriptToken = tokens[1] ?? "";
  if (!/^node(?:\.exe)?$/i.test(tokens[0] ?? "") || tokens[2] !== "final") return false;
  if (basename(scriptToken).toLowerCase() !== "gameflow.mjs") return false;
  return existsSync(resolve(projectRoot, scriptToken));
}

/**
 * Resolve an exact, un-chained final-gate command to the project it really checks.
 * Returns null for echo tricks, shell chaining, extra flags and fake npm scripts.
 */
function resolveGameFinalTarget(cwd: unknown, command: string): string | null {
  if (typeof cwd !== "string" || !cwd) return null;
  const start = resolve(cwd);
  const trimmed = command.trim();
  if (!trimmed || /`|\$\(|\r|\n|\|/.test(trimmed)) return null;
  let effectiveCwd = start;
  let remainder = trimmed;
  const cdMatch = /^cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))\s*(?:&&|;)\s*(.+)$/i.exec(trimmed);
  if (cdMatch) {
    const cdTarget = cdMatch[1] ?? cdMatch[2] ?? cdMatch[3];
    const rest = cdMatch[4] ?? "";
    if (!cdTarget || !rest || /[;&|<>]/.test(rest)) return null;
    effectiveCwd = resolve(start, cdTarget);
    remainder = rest.trim();
  } else if (/[;&|<>]/.test(remainder)) {
    return null;
  }
  const tokens = splitShellTokens(remainder);
  if (!tokens || tokens.length === 0) return null;
  const firstToken = tokens[0] ?? "";
  if (firstToken.toLowerCase() === "npm" || firstToken.toLowerCase() === "npm.cmd") {
    if (tokens.length !== 3 || tokens[1] !== "run") return null;
    const scriptName = tokens[2] ?? "";
    if (scriptName !== "game:final" && scriptName !== "check:final") return null;
    const packagePath = join(effectiveCwd, "package.json");
    if (!existsSync(packagePath)) return null;
    try {
      const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as {
        scripts?: Record<string, unknown>;
      };
      if (!scriptRunsGameflowFinal(effectiveCwd, pkg.scripts?.[scriptName])) return null;
    } catch {
      return null;
    }
    return existsSync(join(effectiveCwd, "GameDesign/contracts.json")) ? effectiveCwd : null;
  }
  if (!/^node(?:\.exe)?$/i.test(firstToken)) return null;
  if (tokens.length < 3) return null;
  const scriptToken = tokens[1] ?? "";
  const args = tokens.slice(2);
  let projectArg: string | undefined;
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "--project") {
      if (projectArg !== undefined || i + 1 >= args.length) return null;
      projectArg = args[i + 1] ?? "";
      if (!projectArg) return null;
      i += 1;
    } else if (arg.startsWith("--project=")) {
      if (projectArg !== undefined) return null;
      projectArg = arg.slice("--project=".length);
    } else if (arg.startsWith("-")) {
      return null;
    } else {
      positionals.push(arg);
    }
  }
  if (positionals.length !== 1 || positionals[0] !== "final") return null;
  const projectRoot = projectArg ? resolve(effectiveCwd, projectArg) : effectiveCwd;
  if (!existsSync(join(projectRoot, "GameDesign/contracts.json"))) return null;
  const expectedScript = resolve(projectRoot, "Tools/GamePipeline/gameflow.mjs");
  const candidateScript = resolve(effectiveCwd, scriptToken);
  if (candidateScript.toLowerCase() !== expectedScript.toLowerCase()) return null;
  if (!existsSync(candidateScript)) return null;
  return projectRoot;
}

const CHECK_KIND_PATTERNS: Readonly<Record<string, RegExp>> = {
  build: /\b(?:build|builds|compile|tsc\b|cargo\s+(?:build|check)|go\s+build|dotnet\s+build)\b/i,
  test: /\b(?:test|tests|vitest|jest|pytest|node\s+--test|playwright\s+test|cargo\s+test|go\s+test|dotnet\s+test)\b/i,
  typecheck: /\b(?:typecheck|tsc\b|mypy|pyright|cargo\s+check)\b/i,
  lint: /\b(?:lint|eslint|prettier\s+--check|ruff\s+check|cargo\s+clippy|clippy)\b/i,
  file: /\b(?:project_verify|files?)\b/i,
};

function evidenceRelevance(row: Criterion, check: string | undefined, command: string): boolean {
  if (check?.startsWith("GUI ")) return row.check === check;
  const kind = /\b(build|builds|test|tests|lint|typecheck|file|files)\b/i
    .exec(row.check)?.[1]
    ?.toLowerCase()
    .replace(/s$/, "");
  const normalizedCheck = check?.replace(/s$/, "");
  if (kind && check && normalizedCheck !== kind) return false;
  if (row.reason?.trim()) return true;
  if (!kind) return false;
  if (normalizedCheck === kind) return true;
  return CHECK_KIND_PATTERNS[kind]?.test(command) ?? false;
}

/**
 * Concrete tokens a criterion is about: paths, extensions, dotted ids and camel-case
 * identifiers. Generic words are excluded so "The project builds" stays a kind check.
 * Session 01a25608 marked `input_old` and `copy_assets` verified with an unrelated csc
 * typecheck because any non-empty reason counted; these tokens require the check itself
 * to be about the criterion.
 */
const GENERIC_TOKENS = new Set([
  "file",
  "files",
  "project",
  "build",
  "builds",
  "test",
  "tests",
  "lint",
  "typecheck",
  "pass",
  "passes",
  "passing",
  "present",
  "exists",
  "valid",
  "correct",
  "scene",
  "console",
  "unity",
  "assets",
  "asset",
  "package",
  "packages",
  "manifest",
  "component",
  "components",
  "player",
  "export",
  "exported",
  "copied",
  "set",
  "same",
]);

export function criterionTokens(check: string): string[] {
  const tokens = new Set<string>();
  const add = (value: string | undefined) => {
    if (!value) return;
    const token = value
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .toLowerCase()
      .replace(/\\/g, "/");
    if (token.length < 4 || token.length > 80) return;
    if (GENERIC_TOKENS.has(token)) return;
    tokens.add(token);
  };
  // Expected JSON payloads such as {"error":"not found"} describe a test outcome;
  // they must not become mandatory literal tokens that a passing test name may omit.
  const lexical = check.replace(/\{[^{}]*\}/g, " ");
  for (const match of lexical.matchAll(/"([^"]{2,80})"|'([^']{2,80})'|`([^`]{2,80})`/g))
    add(match[1] ?? match[2] ?? match[3]);
  // Dotted ids and file names: ProjectSettings.asset, com.unity.cinemachine, .anim, .controller.
  for (const match of lexical.matchAll(/\b[\w-]+(?:\.[\w-]+){1,3}\b/g)) add(match[0]);
  for (const match of lexical.matchAll(/\.[a-z0-9]{2,6}\b/gi)) add(match[0]);
  // Internal capitals: activeInputHandler, AudioClip, Texture2D, FirstPersonMovement.
  for (const match of lexical.matchAll(/\b[a-z]+(?:[A-Z][\w]*){1,4}\b/g)) add(match[0]);
  for (const match of lexical.matchAll(/[A-Za-z]:\\[^\s"']+|\b[\w.-]+[\\/][\w.\\/-]+\b/g))
    add(match[0]);
  return [...tokens].slice(0, 6);
}

/** Runtime-capable tools whose call itself is check evidence (with a reason). */
const RUNTIME_TOOL =
  /^(?:computer_use|mcp__[A-Za-z0-9_]+__(?:read_console|refresh_unity|manage_editor|playmode|enter_playmode|[A-Za-z0-9_]*play[A-Za-z0-9_]*))$/i;

/** What proves runtime behavior: reading a console, play mode, or a real GUI/browser run. */
const RUNTIME_EVIDENCE =
  /(?:read_console|console|playmode|play[ _-]?mode|\bplay\b|browser|computer_use|screenshot|isplaying)/i;

/** Executable test/script commands exercise a flow even when their output omits runtime words. */
const EXECUTABLE_FLOW =
  /\b(?:node(?:\.exe)?\s+(?:(?:--test\b|-e\b|--input-type(?:=|\s+)\S+\s+(?:-e\b|--eval\b))|["']?(?:[A-Za-z]:)?[\w./\\-]+\.(?:[cm]?js|ts)\b)|(?:npx\s+)?(?:playwright\s+test|vitest|jest)\b|pytest\b|python(?:3|\.exe)?\s+-m\s+(?:pytest|unittest)\b|cargo\s+test\b|go\s+test\b|dotnet\s+test\b)/i;

/**
 * Behavior a user can see. A file assertion proves the source contains text; it cannot prove
 * that rows stay hidden, that hover reveals one control, or that a card renders compactly
 * (session 01a26f09 closed three such criteria with project_verify {"check":"files"}).
 */
const VISIBLE_BEHAVIOR =
  /(?:^|[^a-z])(?:visible|invisible|hidden|hides?|shows?|shown|displayed|renders?|rendered|hover\w*|clicks?|scroll\w*|animat\w*|layout|appears?|disappears?|focused?|focus-within|opacity)(?:[^a-z]|$)|(?:отображ\w*|показ\w*|скрыт\w*|видим\w*|навед\w*|наведени\w*|клик\w*|анимац\w*|прокрут\w*)/i;

function criterionNeedsRuntimeEvidence(check: string): boolean {
  return VISIBLE_BEHAVIOR.test(check);
}

/** Connectives and generic words that carry no acceptance meaning of their own. */
const ACCEPTANCE_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "these",
  "those",
  "into",
  "than",
  "then",
  "when",
  "where",
  "which",
  "while",
  "are",
  "was",
  "were",
  "has",
  "have",
  "does",
  "its",
  "their",
  "them",
  "they",
  "also",
  "only",
  "more",
  "less",
  "user",
  "expected",
  "works",
]);

/**
 * Acceptance terms are the words a revision must keep. Dropping one narrows what was agreed,
 * which is how a hard criterion silently becomes an easy one (session 01a26f09: "matches
 * reference design" became "component renders a pill" after the visual evidence failed).
 */
export function acceptanceTerms(check: string): string[] {
  const words = check
    .toLowerCase()
    .match(/[a-z][a-z0-9_.-]{3,}|[\u0430-\u044f\u0451][\u0430-\u044f\u04510-9_.-]{3,}/g);
  if (!words) return [];
  return [...new Set(words.filter((word) => !ACCEPTANCE_STOPWORDS.has(word)))];
}

/** Terms present in the accepted text and missing from the proposed replacement. */
export function droppedAcceptanceTerms(previous: string, next: string): string[] {
  const normalized = next.toLowerCase().replace(/\s+/g, " ");
  return acceptanceTerms(previous).filter(
    (term) =>
      !normalized.includes(term) && !(term.length >= 6 && normalized.includes(term.slice(0, 5))),
  );
}

const EVIDENCE_KEYWORD_STOPWORDS = new Set([
  ...GENERIC_TOKENS,
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "passes",
  "passed",
  "fails",
  "failed",
  "works",
  "working",
  "fixed",
  "fixes",
  "node",
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "tsc",
  "check",
  "checks",
  "exits",
  "exit",
  "run",
  "runs",
  "script",
  "scripts",
  "bugs",
  "code",
  "change",
  "changed",
  "changes",
  "update",
  "updated",
  "updates",
  "done",
  "complete",
  "completed",
  "correctly",
  "successfully",
  "success",
]);

/** Meaningful words for natural-language criteria when no concrete path/identifier is named. */
function criterionKeywords(check: string): string[] {
  const words = check.toLowerCase().match(/[a-z][a-z0-9_-]{3,}|[а-яё][а-яё0-9_-]{3,}/g) ?? [];
  return [...new Set(words.filter((word) => !EVIDENCE_KEYWORD_STOPWORDS.has(word)))].slice(0, 8);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A path like src/math.js also matches its test file math.test.js by basename stem. */
function evidenceTokenMatches(token: string, haystack: string): boolean {
  if (haystack.includes(token)) return true;
  const basename = token.replace(/^.*[\\/]/, "");
  if (/^[а-яё]{5,}$/i.test(basename)) {
    const prefix = basename.slice(0, 5);
    if (
      new RegExp(`(?:^|[^а-яё])${escapeRegExp(prefix)}[а-яё]{0,4}(?:[^а-яё]|$)`, "i").test(haystack)
    )
      return true;
  }
  const stem = basename.replace(/\.[a-z0-9]{1,8}$/i, "");
  if (stem.length < 3 || stem === basename) return false;
  return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(stem)}(?:[^a-z0-9]|$)`, "i").test(haystack);
}

const EVIDENCE_DOCUMENTATION_FILE = /\.(?:md|mdx|markdown|rst|adoc)$/i;
const EVIDENCE_PATH =
  /(?:[A-Za-z]:)?[A-Za-z0-9_@.+-]+(?:[\\/][A-Za-z0-9_@.+-]+)*\.(?:[cm]?[jt]sx?|jsonc?|css|html?|mdx?|markdown|rst|adoc|txt|ya?ml|toml|xml|sh|ps1|bat|cmd|py|rs|go|java|cpp|c|h)\b/gi;

function normalizedEvidencePath(value: string): string {
  let normalized = value
    .trim()
    .replace(/^["']|[`"']$/g, "")
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "");
  while (normalized.includes("//")) normalized = normalized.replace("//", "/");
  return normalized.replace(/\/+$/, "").toLowerCase();
}

function evidencePathsMatch(left: string, right: string): boolean {
  const a = normalizedEvidencePath(left);
  const b = normalizedEvidencePath(right);
  if (!a || !b) return false;
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

function isDocumentationEvidencePath(value: string): boolean {
  const normalized = normalizedEvidencePath(value);
  if (EVIDENCE_DOCUMENTATION_FILE.test(normalized)) return true;
  const base = normalized.split("/").pop() ?? "";
  return /^(?:readme|changelog|contributing|license|notice|authors)(?:\.[a-z0-9]+)?$/i.test(base);
}

function commandEvidencePaths(command: string): string[] {
  const paths = new Set<string>();
  for (const match of command.matchAll(EVIDENCE_PATH)) {
    const path = normalizedEvidencePath(match[0]);
    if (path) paths.add(path);
  }
  return [...paths];
}

/** Normalize a model-written test/probe script path for evidence-content lookup. */
function normalizedScriptPath(value: string): string {
  return value
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .toLowerCase();
}

/** Only model-written test/probe scripts, never production source, may explain evidence. */
function isEvidenceScriptPath(value: string): boolean {
  const normalized = normalizedScriptPath(value);
  if (!normalized || !/\.(?:[cm]?[jt]sx?)$/i.test(normalized)) return false;
  if (
    /(?:^|\/)(?:src|lib|apps|packages|scripts)\//i.test(normalized) &&
    !/\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(normalized)
  )
    return false;
  const base = normalized.split("/").pop() ?? "";
  return (
    isTemporaryVerificationPath(value) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(base) ||
    /(?:^|\/)(?:test|tests|__tests__)\//i.test(normalized) ||
    /(?:^|[-_.])(?:test|check|verify|probe|stub|smoke)(?:[-_.]|$)/i.test(base)
  );
}

function rememberScriptContent(
  scripts: Map<string, string>,
  path: string,
  content: string,
  append = false,
): void {
  const key = normalizedScriptPath(path);
  const next = append ? `${scripts.get(key) ?? ""}\n${content}` : content;
  scripts.set(key, next.slice(-8000));
}

/** A referenced test/probe script's assertions are part of what the check actually proves. */
function scriptContentForCommand(command: string, scripts: Map<string, string>): string {
  if (!scripts.size) return "";
  const found: string[] = [];
  for (const match of command.matchAll(
    /["']?((?:[A-Za-z]:)?[A-Za-z0-9_./\\-]+\.(?:[cm]?[jt]sx?))["']?/g,
  )) {
    const normalized = normalizedScriptPath(match[1] ?? "");
    if (!normalized) continue;
    let content = scripts.get(normalized);
    if (!content) {
      for (const [key, value] of scripts) {
        if (key.endsWith(`/${normalized}`) || normalized.endsWith(`/${key}`)) {
          content = value;
          break;
        }
      }
    }
    if (content && !found.includes(content)) found.push(content);
  }
  return found.join("\n").slice(0, 5000);
}

/** Whole-project scripts whose success covers edited source files even when stdout lists no paths. */
const PROJECT_WIDE_CHECKER =
  /^(?:(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:run\s+)?(?:typecheck|build|test[\w:-]*)|.*\btsc\b[^\n]*--noEmit)\b/i;

/** A check must be about the criterion, not merely a successful command with a nice reason. */
const STATIC_CHECK_CRITERION =
  /\b(?:node\s+--check|syntax|parses?|typecheck|\btsc\b|\bbuild\b|compile|lint)\b/i;

/** A check must be about the criterion, not merely a successful command with a nice reason. */
function evidenceMatchesCriterion(
  row: Criterion,
  command: string,
  resultText: string,
  check: string | undefined,
  scriptText = "",
): boolean {
  const tokens = criterionTokens(row.check);
  const baseHaystack = `${command}\n${resultText}`.toLowerCase().replace(/\\/g, "/");
  const allowScript = !STATIC_CHECK_CRITERION.test(row.check);
  const haystack =
    allowScript && scriptText
      ? `${baseHaystack}\n${scriptText.toLowerCase().replace(/\\/g, "/")}`
      : baseHaystack;
  const reasonText = (row.reason ?? "").toLowerCase();
  if (
    reasonText.trim() &&
    PROJECT_WIDE_CHECKER.test(command.trim()) &&
    (/typecheck|tsc/i.test(command)
      ? /typecheck|\btsc\b/i.test(row.check)
      : /\btest\b/i.test(command)
        ? /\btests?\b/i.test(row.check)
        : /\bbuild\b|\bcompile\b/i.test(row.check))
  )
    return true;
  // An executable flow (for example a custom Node test that imports src/app.js) may
  // explain in its reason which concrete file/id it exercises even when stdout omits it.
  // A static check such as node --check or csc cannot claim behavior through prose.
  const explainedFlow = EXECUTABLE_FLOW.test(command);
  const tokenHaystack = explainedFlow && reasonText ? `${haystack}\n${reasonText}` : haystack;
  if (tokens.length && tokens.some((token) => evidenceTokenMatches(token, tokenHaystack)))
    return true;
  const keywords = criterionKeywords(row.check);
  // A reason may explain an assertion for natural-language/code-identifier criteria,
  // but it cannot override concrete file/path anchors such as ProjectSettings.asset.
  const hasStructuredAnchor = tokens.some((token) => /[\\/.]/.test(token));
  const keywordHaystack =
    hasStructuredAnchor && !explainedFlow ? haystack : `${haystack}\n${reasonText}`;
  if (keywords.some((word) => evidenceTokenMatches(word, keywordHaystack))) return true;
  if (tokens.length) return false;
  return evidenceRelevance(row, check, command);
}

const ENTRY = "pi-gui.readiness.v1";
const STATES = ["pending", "verified", "blocked", "not_applicable"];

/** Nested codemode calls that cannot rewrite project sources. */
const NON_MUTATING_NESTED_TOOLS = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "project_pointers",
  "code",
  "task_checklist",
  "project_notes",
  "tool_search",
  "transcript_output",
  "analyze_image",
  "project_verify",
  "computer_use",
  "browser",
  "ask_user",
  "goal_status",
]);
const NESTED_SHELL_MUTATION =
  /(?:Set-Content|Out-File|Add-Content|Remove-Item|Move-Item|Copy-Item|Rename-Item|New-Item|writeFileSync|appendFileSync|mkdirSync|rmSync|unlinkSync|rmdirSync|git\s+(?:apply|checkout|reset|commit|stash|clean)|npm\s+(?:install|add|update)|pnpm\s+(?:install|add|update)|prettier\s+--write|\s--fix\b)/i;
const NESTED_READ_ONLY_SHELL =
  /^(?:Get-Content|Get-ChildItem|Select-String|Select-Object|Where-Object|Test-Path|Resolve-Path|Get-Item|Get-Location|git\s+(?:status|diff|log|show)|node\s+--check|npx\s+prettier\s+--check|npx\s+eslint|pnpm\s+|npm\s+run\s+|npx\s+playwright\s+test)/i;

function parsedNestedArgs(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    return object(JSON.parse(value));
  } catch {
    return undefined;
  }
}

/** The SDK persists codemode nested args as a JSON string in details.calls[].args. */
function nestedCallArguments(call: Record<string, unknown>): Record<string, unknown> {
  return object(call.arguments) ?? parsedNestedArgs(call.args) ?? {};
}

function nestedCallCommand(call: Record<string, unknown>): string {
  const name = String(call.name ?? "");
  const args = nestedCallArguments(call);
  const command = args.command;
  if (["bash", "powershell"].includes(name) && typeof command === "string") return command;
  if (name === "project_verify") return describeFileChecks(args);
  const text = [args.path, args.pattern, args.query, args.glob].find(
    (value): value is string => typeof value === "string",
  );
  return (text ?? JSON.stringify(args)).slice(0, 3000);
}

/** A codemode script only changes sources through a nested tool call. */
function nestedCallChangesSource(call: Record<string, unknown>): boolean {
  const name = String(call.name ?? "");
  if (name.startsWith("skill_")) return false;
  if (["edit", "write", "apply_patch"].includes(name)) return true;
  if (["bash", "powershell"].includes(name)) {
    const command = String(nestedCallArguments(call).command ?? "").trim();
    if (!command) return true;
    if (isVerificationCommand(command) || runsTestCommand(command)) return false;
    if (NESTED_SHELL_MUTATION.test(command)) return true;
    return !NESTED_READ_ONLY_SHELL.test(command);
  }
  return !NON_MUTATING_NESTED_TOOLS.has(name);
}

function standaloneVerificationCandidates(command: string): string[] {
  return [
    ...new Set(
      command
        .split(/[;\r\n]+/)
        .map((part) => part.trim())
        .filter((part) => part && isVerificationCommand(part)),
    ),
  ].slice(0, 3);
}

function workspaceFingerprint(details: unknown): string | undefined {
  const workspace = object(object(details)?.piGuiWorkspace);
  return typeof workspace?.fingerprint === "string" ? workspace.fingerprint : undefined;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** A saved criterion may be updated by id alone, which keeps its check rather than a recalled one. */
function criterion(value: unknown, knownCheck?: unknown): Criterion {
  const row = object(value);
  const status = row?.status ?? "pending";
  const check = row?.check === undefined ? knownCheck : row?.check;
  if (!row || typeof row.id !== "string" || !/^[\w-]{1,48}$/.test(row.id)) {
    throw new Error(
      "Criterion needs a valid id (1–48 letters, digits, _ or -). For a new criterion include id and check; after a rejected first update include them again.",
    );
  }
  if (typeof check !== "string" || !check.trim()) {
    throw new Error(
      `[SCHEMA] Criterion "${row.id}": missing check. Include check (1–180 characters) for this ${
        knownCheck === undefined ? "new" : "saved"
      } criterion, then retry.`,
    );
  }
  if (check.length > 180) {
    throw new Error(
      `[SCHEMA] Criterion "${row.id}": check is ${check.length} characters; shorten it to 180 or fewer.`,
    );
  }
  if (typeof status !== "string" || !STATES.includes(status)) {
    throw new Error(
      `[SCHEMA] Criterion "${row.id}": status must be one of pending, verified, blocked, not_applicable.`,
    );
  }
  if (
    (status === "blocked" || status === "not_applicable") &&
    (typeof row.reason !== "string" || !row.reason.trim())
  )
    throw new Error(`Criterion "${row.id}": ${status} needs a reason.`);
  return {
    id: row.id,
    check: check.trim(),
    status: status as Status,
    ...(typeof row.evidence === "string" ? { evidence: row.evidence.slice(0, 200) } : {}),
    ...(typeof row.reason === "string" ? { reason: row.reason.slice(0, 240) } : {}),
    ...(row.revised === true ? { revised: true } : {}),
  };
}

/** One-line quote for a validation message: enough to identify the offending text. */
function quote(value: string, max = 140): string {
  const text = value.replace(/\s+/g, " ").trim();
  return JSON.stringify(text.length > max ? `${text.slice(0, max - 1)}…` : text);
}

/**
 * Validate observable evidence, without asking another model to judge the answer.
 */
export function updateTaskReadiness(branch: readonly unknown[], input: unknown): Readiness {
  const entries = branch.map(object);
  const user = [...entries].reverse().find((entry) => object(entry?.message)?.role === "user");
  const requestId = typeof user?.id === "string" ? user.id : undefined;
  if (!requestId) throw new Error("Task criteria require a user request in the current branch.");
  const params = object(input) ?? {};
  const previous = [...entries]
    .reverse()
    .find(
      (entry) =>
        entry?.customType === ENTRY &&
        (params.resume === true ||
          object(entry.data)?.requestId === requestId ||
          object(entry.data)?.taskId === requestId),
    );
  const prior = object(previous?.data);
  const taskId = typeof prior?.taskId === "string" ? prior.taskId : requestId;
  const saved = prior?.criteria;
  const rows = new Map<string, Criterion>();
  const sourceEdits: { cutoff: number; path?: string; fingerprint?: string }[] = [];
  const taskStart = entries.findIndex((entry) => entry?.id === taskId);
  if (taskStart >= 0) sourceEdits.push({ cutoff: taskStart });
  const calls = new Map<string, string>();
  const editedPaths = new Map<string, string>();
  const evidenceTexts = new Map<string, string>();
  const scriptEvidenceTexts = new Map<string, string>();
  const scriptContents = new Map<string, string>();
  const projectFiles = new Map<string, string[]>();
  const latestGuiChecks = new Map<string, number>();
  const guiDiscoveryCalls = new Set<string>();
  const results = new Map<
    string,
    {
      index: number;
      success: boolean;
      discoveryOnly: boolean;
      verified: boolean;
      readOnlyWorkspace: boolean;
      check?: string;
      toolName?: string;
      text?: string;
      fingerprint?: string;
    }
  >();
  entries.forEach((entry, index) => {
    const message = object(entry?.message);
    if (message?.role === "assistant" && Array.isArray(message.content)) {
      for (const value of message.content) {
        const call = object(value);
        if (call?.type !== "toolCall" || typeof call.id !== "string") continue;
        const args = object(call.arguments);
        if (call.name === "write") {
          const scriptPath = typeof args?.path === "string" ? args.path : "";
          if (scriptPath && typeof args?.content === "string" && isEvidenceScriptPath(scriptPath))
            rememberScriptContent(scriptContents, scriptPath, args.content);
        }
        if (
          call.name === "edit" &&
          typeof args?.path === "string" &&
          isEvidenceScriptPath(args.path)
        ) {
          const edits = Array.isArray(args.edits) ? args.edits.map(object) : [];
          const appended = edits
            .map((edit) => (typeof edit?.newText === "string" ? edit.newText : ""))
            .join("\n");
          if (appended.trim()) rememberScriptContent(scriptContents, args.path, appended, true);
        }
        if (["edit", "write"].includes(String(call.name)) && typeof args?.path === "string")
          editedPaths.set(call.id, args.path);
        if (call.name === "computer_use" && ["list", "release"].includes(String(args?.action)))
          guiDiscoveryCalls.add(call.id);
        const command = args?.command;
        if (["bash", "powershell"].includes(String(call.name)) && typeof command === "string") {
          calls.set(call.id, command);
          const scriptContent = scriptContentForCommand(command, scriptContents);
          evidenceTexts.set(call.id, command.slice(0, 3000));
          if (scriptContent) scriptEvidenceTexts.set(call.id, scriptContent);
          continue;
        }
        if (call.name === "project_verify") {
          const files = Array.isArray(args?.files) ? args.files.map(object) : [];
          projectFiles.set(
            call.id,
            files.map((file) => (typeof file?.path === "string" ? file.path : "")).filter(Boolean),
          );
          evidenceTexts.set(call.id, describeFileChecks(args ?? {}));
          continue;
        }
        // MCP and Computer Use calls prove runtime behavior by their tool name and arguments;
        // their results need not contain the word "console" (session 01a25608).
        if (
          typeof call.name === "string" &&
          (call.name.startsWith("mcp__") || call.name === "computer_use")
        ) {
          evidenceTexts.set(call.id, `${call.name} ${JSON.stringify(args ?? {})}`.slice(0, 3000));
          continue;
        }
        const text = [args?.path, args?.pattern, args?.query, args?.glob].find(
          (value): value is string => typeof value === "string",
        );
        if (text) evidenceTexts.set(call.id, text.slice(0, 3000));
      }
    }
    if (message?.role !== "toolResult") return;
    const details = object(message.details);
    const nestedRecord = object(message.nestedCalls) ?? object(details?.nestedCalls);
    const legacyCalls = Array.isArray(nestedRecord?.calls) ? nestedRecord.calls : undefined;
    const detailsCalls = Array.isArray(details?.calls) ? details.calls : undefined;
    const nestedCalls = detailsCalls ?? legacyCalls ?? [];
    for (const [nestedOffset, value] of nestedCalls.entries()) {
      const call = object(value);
      if (!call || typeof call.id !== "string") continue;
      const name = String(call.name ?? "");
      const success = call.status === "ok";
      const command = nestedCallCommand(call);
      const args = nestedCallArguments(call);
      // Keep the order of calls inside one codemode script: an edit before a
      // check invalidates only the checks before it, not the later ones.
      const nestedIndex = index + (nestedOffset + 1) / (nestedCalls.length + 1);
      calls.set(call.id, command);
      evidenceTexts.set(call.id, command);
      if (name === "project_verify") {
        const files = Array.isArray(args.files) ? args.files.map(object) : [];
        projectFiles.set(
          call.id,
          files.map((file) => (typeof file?.path === "string" ? file.path : "")).filter(Boolean),
        );
      }
      if (name === "computer_use" && ["list", "release"].includes(String(args.action)))
        guiDiscoveryCalls.add(call.id);
      results.set(call.id, {
        index: nestedIndex,
        success,
        discoveryOnly: guiDiscoveryCalls.has(call.id),
        toolName: name,
        text: success ? command : String(call.error ?? command).slice(0, 4000),
        verified: name === "project_verify" && success,
        readOnlyWorkspace: false,
        ...(name === "project_verify" && typeof args.check === "string"
          ? { check: args.check }
          : {}),
      });
      if (nestedCallChangesSource(call)) {
        const nestedPath = ["edit", "write"].includes(name) ? String(args.path ?? "") : "";
        if (!nestedPath || !isTemporaryVerificationPath(nestedPath))
          sourceEdits.push({
            cutoff: nestedIndex - 0.001,
            ...(nestedPath ? { path: nestedPath } : {}),
          });
      }
    }
    const guiCheck = object(object(message.details)?.verification)?.check;
    if (message.toolName === "computer_use" && typeof guiCheck === "string")
      latestGuiChecks.set(guiCheck, index);
    const codemode = String(message.toolName) === "codemode";
    const nestedKnown =
      codemode &&
      (detailsCalls !== undefined ||
        (legacyCalls !== undefined && nestedRecord?.complete === true));
    // The script only changes sources through its recorded nested calls. A
    // read-only codemode (test, read, task_checklist) must not invalidate
    // checks that it or an earlier turn just proved.
    if (!(codemode && nestedKnown)) {
      const editedPath =
        typeof message.toolCallId === "string" ? (editedPaths.get(message.toolCallId) ?? "") : "";
      const temporaryWrite =
        ["edit", "write"].includes(String(message.toolName)) &&
        isTemporaryVerificationPath(editedPath);
      if (["edit", "write"].includes(String(message.toolName)) && !temporaryWrite)
        sourceEdits.push({ cutoff: index, ...(editedPath ? { path: editedPath } : {}) });
      if (
        message.toolName === "computer_use" &&
        object(object(message.details)?.computerUse)?.mutated === true
      ) {
        const fingerprint = workspaceFingerprint(message.details);
        sourceEdits.push({ cutoff: index, ...(fingerprint ? { fingerprint } : {}) });
      }
      // A shell command can write before failing. Its own result may verify the new
      // state, but evidence from earlier commands must no longer be trusted. A known
      // verification command or cleanup of temp verification files is exempt.
      const command =
        typeof message.toolCallId === "string" ? (calls.get(message.toolCallId) ?? "") : "";
      if (
        !temporaryWrite &&
        !["edit", "write", "computer_use"].includes(String(message.toolName)) &&
        !(isVerificationCommand(command) || shellChangesOnlyTemporaryArtifacts(command)) &&
        toolMayChangeSource(String(message.toolName), message.details)
      ) {
        const fingerprint = workspaceFingerprint(message.details);
        sourceEdits.push({ cutoff: index - 1, ...(fingerprint ? { fingerprint } : {}) });
      }
    }
    if (typeof message.toolCallId === "string") {
      const text = Array.isArray(message.content)
        ? message.content
            .map((part) => object(part)?.text)
            .filter((part): part is string => typeof part === "string")
            .join("\n")
            .slice(0, 4000)
        : "";
      const fingerprint = workspaceFingerprint(message.details);
      results.set(message.toolCallId, {
        index,
        success: message.isError === false,
        discoveryOnly: guiDiscoveryCalls.has(message.toolCallId),
        toolName: String(message.toolName ?? ""),
        text,
        readOnlyWorkspace: object(object(message.details)?.piGuiWorkspace)?.changed === false,
        ...(typeof object(object(message.details)?.verification)?.check === "string"
          ? { check: String(object(object(message.details)?.verification)?.check) }
          : {}),
        verified:
          (message.toolName === "project_verify" || message.toolName === "computer_use") &&
          object(object(message.details)?.verification)?.success === true,
        ...(fingerprint ? { fingerprint } : {}),
      });
    }
  });
  const evidenceScopeFor = (id: string, result: { check?: string; toolName?: string }) => {
    const files = projectFiles.get(id) ?? [];
    if (result.check === "files" || (result.toolName === "project_verify" && files.length))
      return { exactFiles: files.length > 0, paths: files };
    const command = calls.get(id) ?? "";
    const paths = commandEvidencePaths(command);
    const trimmed = command.trim();
    const exactCommand =
      /^node(?:\.exe)?\s+(?:--check|-c)\b/i.test(trimmed) ||
      /^(?:npx\s+)?prettier\s+--check\b/i.test(trimmed);
    return { exactFiles: exactCommand && paths.length > 0, paths };
  };
  const evidenceFresh = (
    id: string,
    result: {
      index: number;
      check?: string;
      toolName?: string;
      text?: string;
      fingerprint?: string;
    },
    row?: { check?: string; reason?: string },
  ) => {
    const later = sourceEdits.filter((edit) => edit.cutoff >= result.index);
    if (!later.length) return true;
    const scope = evidenceScopeFor(id, result);
    const command = calls.get(id) ?? evidenceTexts.get(id) ?? "";
    const context = [row?.check, row?.reason, command, result.text ?? ""]
      .filter(Boolean)
      .join("\n")
      .toLowerCase()
      .replace(/\\/g, "/");
    for (const edit of later) {
      if (!edit.path) {
        // A shell command like `node tmp-helper.mjs; Remove-Item tmp-helper.mjs` marks the
        // workspace changed because the helper disappears, but returns to the exact fingerprint
        // the check observed. Keep evidence only on that exact restored state.
        if (edit.fingerprint && result.fingerprint && edit.fingerprint === result.fingerprint)
          continue;
        return false;
      }
      const editPath = edit.path;
      if (isDocumentationEvidencePath(editPath)) {
        const normalized = normalizedEvidencePath(editPath);
        const base = normalized.split("/").pop() ?? "";
        const stem = base.replace(/\.[a-z0-9]+$/i, "");
        const touchesEvidence =
          scope.paths.some((path) => evidencePathsMatch(path, editPath)) ||
          (normalized.length >= 3 && context.includes(normalized)) ||
          (base.length >= 4 && context.includes(base)) ||
          (stem.length >= 4 && context.includes(stem));
        if (touchesEvidence) return false;
        continue;
      }
      if (!scope.exactFiles || !scope.paths.length) return false;
      if (scope.paths.some((path) => evidencePathsMatch(path, editPath))) return false;
    }
    return true;
  };
  const eligibleChecks = (reason?: string, row?: { check?: string; reason?: string }) =>
    [...results.entries()]
      .filter(([id, result]) => {
        if (!result.success || result.discoveryOnly || !evidenceFresh(id, result, row))
          return false;
        if (result.verified) return true;
        const command = calls.get(id) ?? "";
        // A confirmed read-only custom Node assertion is a standalone check even without
        // a reason; mutable or unknown-effect scripts still require one.
        if (result.readOnlyWorkspace && isCustomNodeCheck(command)) return true;
        if (checkCommand(command, reason)) return true;
        return RUNTIME_TOOL.test(result.toolName ?? "") && Boolean(reason?.trim());
      })
      .sort((left, right) => right[1].index - left[1].index);
  const latestEvidence = eligibleChecks()[0]?.[0];
  const matchingEvidence = (row: Criterion) =>
    eligibleChecks(row.reason, row)
      .filter(([id, result]) =>
        evidenceMatchesCriterion(
          row,
          evidenceTexts.get(id) ?? calls.get(id) ?? "",
          result.text ?? "",
          result.check,
          scriptEvidenceTexts.get(id) ?? "",
        ),
      )
      .sort((left, right) => right[1].index - left[1].index);
  const resolveLatestEvidence = (row: Criterion): string | undefined =>
    matchingEvidence(row)[0]?.[0];
  // A standalone custom Node check can verify a criterion only when the criterion's reason
  // explains what it proves. Surface those calls in errors; otherwise a recent
  // `node tmp-test.cjs` looks like "no eligible check" and the model repeats `latest`.
  const customCheckCandidates = () =>
    [...results.entries()]
      .filter(([id, result]) => {
        if (!result.success || result.discoveryOnly || !evidenceFresh(id, result)) return false;
        const command = calls.get(id);
        return Boolean(
          command &&
          !result.readOnlyWorkspace &&
          !checkCommand(command) &&
          checkCommand(command, "custom check") &&
          EXECUTABLE_FLOW.test(command),
        );
      })
      .sort((left, right) => right[1].index - left[1].index);
  const criterionEvidenceHint = (row: Criterion): string => {
    const matches = matchingEvidence(row).slice(0, 3);
    if (matches.length) {
      const formatted = matches
        .map(([id, result]) => {
          const command = calls.get(id);
          return `${id}${
            command ? ` (${quote(command, 80)})` : result.check ? ` (${result.check})` : ""
          }`;
        })
        .join("; ");
      return ` Use evidence "${matches[0]![0]}" directly. Eligible checks after the last edit: ${formatted}. Do not run another check; never synthesize IDs such as call_bash_1.`;
    }
    const custom = customCheckCandidates()
      .slice(0, 3)
      .map(([id]) => `${id} (${quote(calls.get(id) ?? "", 80)})`);
    if (custom.length)
      return ` No matching standard check after the last edit for this criterion. Recent standalone custom Node checks need a criterion reason naming what they prove: ${custom.join("; ")}. Add reason naming what it proves and cite that exact ID.`;
    const rawTokens = criterionTokens(row.check);
    const pathTokens = rawTokens.filter((token) => /[\\/]/.test(token));
    const targetToken = pathTokens[0] ?? rawTokens[0];
    const target = targetToken ? ` covering ${targetToken}` : "";
    if (criterionNeedsRuntimeEvidence(row.check))
      return ` No matching eligible check for this criterion after the last edit. Needed check type: visible behavior — run one standalone browser/GUI check (Playwright/DOM test or computer_use) after the last edit that proves ${quote(row.check, 100)}${target}; static file checks cannot prove visible behavior. Then cite its new call ID or use evidence "latest" with a reason naming what it proves.`;
    const explicit =
      /\bnode(?:\.exe)?\s+--check\s+[^\s;,]+|\bnode(?:\.exe)?\s+--test\s+(?:--[\w-]+(?:=\S+)?\s+)*[^\s;,]+\.[cm]?[jt]sx?\b|\b(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?(?:test[\w:-]*|typecheck|build|lint)\b/i.exec(
        row.check,
      )?.[0];
    if (explicit)
      return ` No matching eligible check for this criterion after the last edit. Needed check: run ${quote(explicit.replace(/\s+/g, " "))} as its own standalone call after the last edit, then cite its new call ID.`;
    const kind = /\b(build|builds?|test|tests?|lint|typecheck|files?)\b/i
      .exec(row.check)?.[1]
      ?.toLowerCase()
      .replace(/s$/, "");
    if (kind === "build" || kind === "test" || kind === "lint" || kind === "typecheck")
      return ` No matching eligible check for this criterion after the last edit. Needed check type: ${kind} — run one standalone ${kind} command after the last edit${target}, then cite its new call ID.`;
    if (kind === "file")
      return ` No matching eligible check for this criterion after the last edit. Needed check type: file assertion — run project_verify {"check":"files"} for static file presence/content${target}, then cite its new call ID.`;
    const staticFile =
      pathTokens.find((token) =>
        /\.(?:css|scss|sass|less|html?|jsonc?|mdx?|markdown|ya?ml|toml|txt|xml)$/i.test(token),
      ) ??
      rawTokens.find((token) =>
        /\.(?:css|scss|sass|less|html?|jsonc?|mdx?|markdown|ya?ml|toml|txt|xml)$/i.test(token),
      );
    if (staticFile)
      return ` No matching eligible check for this criterion after the last edit. Needed check: run one standalone read-only custom Node check (node -e) after the last edit that reads ${staticFile} and asserts this criterion, then cite its new call ID.`;
    return ` No matching eligible check for this criterion after the last edit. Needed check type: standalone verification — run one test/typecheck/build command, or for static content a read-only custom node -e check with reason${target}; then cite its new call ID.`;
  };
  if (Array.isArray(saved)) {
    for (const value of saved) {
      const row = criterion(value);
      if (row.status === "verified" && row.evidence && LATEST_EVIDENCE.test(row.evidence.trim())) {
        const resolved = resolveLatestEvidence(row);
        if (!resolved) {
          row.status = "pending";
          row.reason = "No successful check has run after the last edit.";
          delete row.evidence;
          rows.set(row.id, row);
          continue;
        }
        row.evidence = resolved;
      }
      const result = results.get(row.evidence ?? "");
      const staleByEdits = Boolean(result && !evidenceFresh(row.evidence ?? "", result, row));
      if (
        row.status === "verified" &&
        (!result?.success ||
          result.discoveryOnly ||
          staleByEdits ||
          (result.check === "files" && criterionNeedsRuntimeEvidence(row.check)) ||
          (result.check?.startsWith("GUI ") &&
            (latestGuiChecks.get(result.check) ?? 0) > result.index) ||
          !evidenceMatchesCriterion(
            row,
            evidenceTexts.get(row.evidence ?? "") ?? calls.get(row.evidence ?? "") ?? "",
            result.text ?? "",
            result.check,
            scriptEvidenceTexts.get(row.evidence ?? "") ?? "",
          ) ||
          (!result.verified &&
            !(result.readOnlyWorkspace && isCustomNodeCheck(calls.get(row.evidence ?? "") ?? "")) &&
            !checkCommand(calls.get(row.evidence ?? "") ?? "", row.reason)))
      ) {
        row.status = "pending";
        row.reason =
          result && !staleByEdits
            ? "Evidence relevance needs review. Verify the criterion again."
            : "Code changed after this check. Verify the criterion again.";
        delete row.evidence;
      }
      rows.set(row.id, row);
    }
  }
  const updates = object(input)?.criteria;
  if (
    updates !== undefined &&
    (!Array.isArray(updates) || updates.length < 1 || updates.length > 8)
  ) {
    throw new Error("Provide 1–8 criteria, or omit criteria to read the current checklist.");
  }
  const updateErrors: string[] = [];
  if (Array.isArray(updates)) {
    for (const value of updates) {
      try {
        const requested = object(value);
        const original = rows.get(String(requested?.id));
        if (requested?.remove === true) {
          if (!original) throw new Error(`Criterion "${String(requested?.id)}" does not exist.`);
          if (typeof requested.reason !== "string" || !requested.reason.trim())
            throw new Error(`Removing criterion "${original.id}" needs a reason.`);
          if (original.status === "verified")
            throw new Error(
              `Criterion "${original.id}" is verified; keep it or start a new task instead of removing it.`,
            );
          rows.delete(original.id);
          continue;
        }
        const row = criterion(value, original?.check);
        if (
          row.status === "verified" &&
          row.evidence &&
          LATEST_EVIDENCE.test(row.evidence.trim())
        ) {
          const resolved = resolveLatestEvidence(row);
          if (!resolved) {
            throw new Error(
              `[EVIDENCE_STALE] Criterion "${row.id}": evidence "${row.evidence}" needs a successful verification check after the last edit matching this criterion.${criterionEvidenceHint(row)}`,
            );
          }
          row.evidence = resolved;
        }
        if (original && original.check !== row.check) {
          const dropped = droppedAcceptanceTerms(original.check, row.check);
          if (dropped.length) {
            const lost = dropped.slice(0, 4).join(", ");
            throw new Error(
              `[TEXT_WEAKEN] Criterion "${row.id}" would weaken the accepted text (dropped: ${lost}). Keep the accepted wording; if the requirement itself changed, keep this criterion and add a new one for the changed check.`,
            );
          }
          if (original.status === "verified")
            throw new Error(
              `[TEXT_FIXED] Criterion "${row.id}" is verified; its acceptance text is fixed. Start a new task or add a separate criterion for a different check.`,
            );
          if (requested?.revised !== true)
            throw new Error(
              `[TEXT_CHANGE] Criterion "${row.id}": check would change its acceptance text. Update by id without check to keep accepted text; send revised:true+reason+successful evidence only for a real requirement change.`,
            );
          if (typeof requested.reason !== "string" || !requested.reason.trim())
            throw new Error(`Criterion "${row.id}": revising the check text needs a reason.`);
          const revision = results.get(typeof row.evidence === "string" ? row.evidence : "");
          if (!revision?.success)
            throw new Error(
              `Criterion "${row.id}": revising the check text needs evidence from a successful check call. Run the check and cite its call ID.`,
            );
        }
        if (row.status === "verified") {
          // Omitted evidence is valid when a deterministic latest eligible check matches
          // the criterion after the last edit. Store its real call ID instead of failing a
          // model that forgot the evidence field; no unverified status is accepted.
          if (!row.evidence) {
            const resolved = resolveLatestEvidence(row);
            if (resolved) row.evidence = resolved;
          }
          const result = results.get(row.evidence ?? "");
          if (!row.evidence)
            throw new Error(
              `[NO_EVIDENCE] Criterion "${row.id}": verified needs evidence set to the tool-call ID of a standalone check (build/test/typecheck) run after the last edit, or evidence "latest" after that check succeeds.${criterionEvidenceHint(row)}`,
            );
          if (!result)
            throw new Error(
              `[UNKNOWN_ID] Criterion "${row.id}": evidence "${row.evidence}" is not a tool call in this thread. Cite the ID of the successful check call, or use evidence "latest" after it succeeds.${criterionEvidenceHint(row)}`,
            );
          if (!result.success)
            throw new Error(
              `[EVIDENCE_FAILED] Criterion "${row.id}": evidence call ${row.evidence} failed; verified requires a successful check. Fix the failure and rerun the check.${criterionEvidenceHint(row)}`,
            );
          if (result.discoveryOnly)
            throw new Error(
              `Criterion "${row.id}": window discovery or releasing input is not runtime verification. Observe the actual window or run a matching GUI check and cite that call.`,
            );
          if (
            !result.verified &&
            !(result.readOnlyWorkspace && isCustomNodeCheck(calls.get(row.evidence) ?? "")) &&
            !checkCommand(calls.get(row.evidence) ?? "", row.reason) &&
            !(RUNTIME_TOOL.test(result.toolName ?? "") && row.reason?.trim())
          ) {
            const ran = calls.get(row.evidence);
            const candidates = standaloneVerificationCandidates(ran ?? "");
            const existing = matchingEvidence(row)[0];
            throw new Error(
              `[NON_STANDALONE] Criterion "${row.id}": evidence call ${row.evidence} ran ${
                ran ? quote(ran) : "no command"
              }, which is not a standalone verification command (compound commands, listings and file reads do not count). A successful check must be one command run after the last edit; cite its ID.${
                existing
                  ? ` Use existing standalone evidence "${existing[0]}" directly; do not rerun.`
                  : candidates.length
                    ? ` Run ${candidates.map((candidate) => quote(candidate, 120)).join(" or ")} as its own standalone call, then cite that new call ID.`
                    : ""
              }${
                row.reason || existing
                  ? ""
                  : " For a custom command, add reason explaining what it checks."
              }${existing || candidates.length ? "" : criterionEvidenceHint(row)}`,
            );
          }
          if (
            !evidenceFresh(row.evidence, result, row) ||
            (result.check?.startsWith("GUI ") &&
              (latestGuiChecks.get(result.check) ?? 0) > result.index)
          )
            throw new Error(
              `[EVIDENCE_STALE] Criterion "${row.id}": evidence call ${row.evidence} ran before the last code change; a successful check must run after the last edit. Rerun it and cite the new call ID.${criterionEvidenceHint(row)}`,
            );
          const cited = projectFiles.get(row.evidence) ?? [];
          if (
            cited.length > 0 &&
            cited.every((path) => /(^|[\\/])_verify([\\/]|$)/i.test(path)) &&
            !/_verify/i.test(row.check)
          )
            throw new Error(
              `Criterion "${row.id}": evidence call ${row.evidence} verified copies under _verify, not the real project files. Point project_verify at the actual files (absolute paths inside an open workspace are allowed).`,
            );
          // A clean compile is not a working game. A criterion that talks about runtime
          // behavior needs evidence from the actual flow, not a typecheck (session 01a25608
          // reported "COMPLETE, console 0 errors" before the play-mode exception appeared).
          if (
            /\b(console|play mode|playmode|runtime|in-game|browser|scene runs)\b/i.test(
              row.check,
            ) &&
            !result.check?.startsWith("GUI ")
          ) {
            const ran = `${result.toolName ?? ""}\n${evidenceTexts.get(row.evidence) ?? ""}\n${
              result.text ?? ""
            }`;
            const command = calls.get(row.evidence ?? "") ?? "";
            if (!RUNTIME_EVIDENCE.test(ran) && !EXECUTABLE_FLOW.test(command))
              throw new Error(
                `Criterion "${row.id}" is about runtime behavior; a build, typecheck, node --check or file check cannot verify it. Run the real flow: an executable DOM/browser test (Playwright, jsdom, Node --test or a script), play mode, console after play, or computer_use, and cite that call.`,
              );
          }
          if (result.check === "files" && criterionNeedsRuntimeEvidence(row.check))
            throw new Error(
              `Criterion "${row.id}" is about behavior the user can see; a file assertion proves text is present, not that the flow works. Run an executable DOM/browser test (Playwright, jsdom, or a Node --test/script), desktop E2E, or computer_use and cite its call ID.`,
            );
          if (
            !evidenceMatchesCriterion(
              row,
              evidenceTexts.get(row.evidence) ?? calls.get(row.evidence) ?? "",
              result.text ?? "",
              result.check,
              scriptEvidenceTexts.get(row.evidence) ?? "",
            )
          ) {
            const tokens = criterionTokens(row.check);
            const ranCommand = calls.get(row.evidence) ?? "";
            const pathTokens = tokens.filter((token) => /[\\/]/.test(token));
            const wideReason =
              pathTokens.length > 0 && PROJECT_WIDE_CHECKER.test(ranCommand.trim())
                ? ` Add reason naming that coverage, for example: "${ranCommand.replace(/\s+/g, " ").trim()} covers ${pathTokens.slice(0, 4).join(", ")}".`
                : "";
            throw new Error(
              tokens.length
                ? `[EVIDENCE_RELEVANCE] Criterion "${row.id}": evidence call ${row.evidence} does not mention anything this criterion is about (${tokens.join(", ")}). Next: cite a matching check whose command/output names it, add reason naming what it proves, or use evidence "latest" after that check.${wideReason}${criterionEvidenceHint(row)}`
                : `[EVIDENCE_RELEVANCE] Criterion "${row.id}": evidence call ${row.evidence} does not match this criterion (evidence relevance is unclear). Add reason naming what it proves or run a matching check.${criterionEvidenceHint(row)}`,
            );
          }
        }
        rows.set(row.id, row);
      } catch (error) {
        updateErrors.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (updateErrors.length) throw new Error(updateErrors.join("\n"));
  }
  if (!rows.size || rows.size > 8) throw new Error("A task needs 1–8 criteria.");
  const checkpoint: { stage?: string; next?: string } = {};
  for (const key of ["stage", "next"] as const) {
    const value = params[key] ?? prior?.[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.length > 180)
      throw new Error(`${key} must be text up to 180 characters.`);
    if (value.trim()) checkpoint[key] = value.trim();
  }
  const pendingEvidence = [...rows.values()]
    .filter((row) => row.status === "pending")
    .map((row) => {
      const evidence = resolveLatestEvidence(row);
      return evidence ? { criterionId: row.id, evidence } : undefined;
    })
    .filter((value): value is { criterionId: string; evidence: string } => value !== undefined);
  return {
    taskId,
    requestId,
    criteria: [...rows.values()],
    ...checkpoint,
    ...(latestEvidence ? { latestEvidence } : {}),
    ...(pendingEvidence.length ? { pendingEvidence } : {}),
  };
}

/**
 * Session 01a247f7: the model answered the checkpoint gate with a 200+ character stage and next,
 * both calls were rejected, and it kept exploring for 16 minutes without a single edit. The text
 * limit is cosmetic, so clamp it before validation instead of failing the whole call.
 */
export function clampChecklistText(args: unknown): unknown {
  if (!args || typeof args !== "object" || Array.isArray(args)) return args;
  const clamped: Record<string, unknown> = { ...(args as Record<string, unknown>) };
  const clamp = (value: unknown, max: number): unknown =>
    typeof value === "string" && value.length > max
      ? `${value.slice(0, max - 1).trimEnd()}…`
      : value;
  for (const key of ["stage", "next"] as const) clamped[key] = clamp(clamped[key], 180);
  if (Array.isArray(clamped.criteria)) {
    let changed = false;
    const criteria = (clamped.criteria as unknown[]).map((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return value;
      const record = value as Record<string, unknown>;
      const check = clamp(record.check, 180);
      const reason = clamp(record.reason, 240);
      if (check === record.check && reason === record.reason) return value;
      changed = true;
      return { ...record, check, reason };
    });
    if (changed) clamped.criteria = criteria;
  }
  return clamped;
}

/**
 * New criteria normally carry an id; a missing/empty id is cosmetic for the map key and
 * otherwise rejects an entire verified checklist update. Fill only absent ids with stable
 * criterion-N names, preserving every supplied id and all other arguments.
 */
export function normalizeChecklistArguments(args: unknown): unknown {
  if (!args || typeof args !== "object" || Array.isArray(args)) return args;
  const source = args as Record<string, unknown>;
  if (!Array.isArray(source.criteria)) return args;
  const criteriaValues: unknown[] = source.criteria;
  const used = new Set<string>();
  for (const row of criteriaValues) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const id = (row as Record<string, unknown>).id;
    if (typeof id === "string" && id) used.add(id);
  }
  let next = 1;
  let changed = false;
  const criteria: unknown[] = criteriaValues.map((row: unknown) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return row;
    const record = row as Record<string, unknown>;
    if (typeof record.id === "string" && record.id) return row;
    let id: string;
    do id = `criterion-${next++}`;
    while (used.has(id));
    used.add(id);
    changed = true;
    return { ...record, id };
  });
  return changed ? { ...source, criteria } : args;
}

const DOCUMENTATION_FILE = /\.(?:md|mdx|markdown|rst|adoc)$/i;
const CODE_SPAN = /```[\s\S]*?```|`[^`\n]+`/g;
const EXAMPLE_CALL = /[A-Za-z_$][\w$.]*\s*\([^`\n]*\)/;
const STATED_RESULT = /\breturns?\b|\bверн\w*|→|=>|\/\/\s*[\w"'[{]|[±]?\d\s*%/i;

/** A documentation edit whose example states what the code returns. */
export function documentsStatedResult(path: string, text: string): boolean {
  if (!DOCUMENTATION_FILE.test(path)) return false;
  return (
    [...text.matchAll(CODE_SPAN)].some((span) => EXAMPLE_CALL.test(span[0])) &&
    STATED_RESULT.test(text)
  );
}

const REQUEST_INPUT =
  /\bsearchParams\b|\.(?:query|params|pathname)\b|\breq(?:uest)?\.(?:url|path)\b/i;
const PATH_DERIVATION = /\b(?:join|resolve|relative|normalize)\s*\(/;
/**
 * A request about escaping the root or link containment. Only such a request opens the
 * path review; an unrelated edit in the same file keeps its scope. A plain missing-file/404
 * or an endpoint that happens to mention "file" (T09) is not a path-traversal request and
 * must not trigger the containment review after the requested fix is green.
 */
const PATH_REQUEST =
  /\b(?:path\s+traversal|directory\s+traversal|traversal|containment|realpath|symlinks?|junctions?|arbitrary\s+(?:file|path)|outside\s+(?:the\s+)?(?:root|workspace|folder|directory)|escape\s+(?:the\s+)?(?:root|workspace|folder|directory)|security|vulnerab\w*)\b|\.\.[\\/]|%2e(?:%2e|\.)|etc[\\/]passwd|[a-z]:\\|(?:^|\W)(?:вне|за\s+пределами)\s+(?:корня|папки|каталога|рабоч\w*\s+(?:папки|каталога|области))|чужи[ех]\s+файл|траверс|симлинк|джанкшн|realpath|безопасн\w*|уязвим\w*|защи(?:т|щ)\w*|абсолютн\w*\s+пут/i;

const VAGUE_PERFORMANCE_REQUEST =
  /(?:приложение\s+работает\s+медленно|работает\s+медленно|слишком\s+медлен\w*|медленно\s+работает|тормозит|сделай(?:\s+его)?\s+быстрее|ускорь|оптимизир\w*|\bmake\s+(?:it|this|the\s+app|app)\s+faster\b|\bspeed\s+(?:it|this|the\s+app|app)\s+up\b|\boptimi[sz]e\s+(?:it|this|the\s+app|app)\b)/i;
const CONCRETE_REQUEST_DETAIL =
  /(?:`[^`\n]+`|\b[\w.-]+\.(?:[cm]?js|ts|tsx|jsx|json|css|html|md)\b|\b\d[\d\s.,]*(?:ms|s|sec|seconds?|%|x|раз|раза|секунд)\b|профил\w*|замер\w*|benchmark|профайл\w*|latency|throughput|\bfps\b|\bmemory\b|памят\w*|endpoint|запрос\w*|функц\w*|метод\w*|компонент\w*|таймер\w*|debounce|delay|setTimeout|filter|render|modal|button|кнопк\w*)/i;

/** A short performance request with no target, metric or file scope must be clarified before edits. */
export function needsClarificationBeforeEdit(prompt: string): boolean {
  const text = prompt.trim();
  if (!text || text.length > 180) return false;
  return VAGUE_PERFORMANCE_REQUEST.test(text) && !CONCRETE_REQUEST_DETAIL.test(text);
}
const FILE_READ = /\b(?:readFile|readFileSync|createReadStream|sendFile)\s*\(/g;
const TEST_FILE =
  /(?:^|[\\/])(?:tests?|__tests__|spec)[\\/]|[\\/]test_[^\\/]*$|\.(?:test|spec)\.[cm]?[jt]sx?$/i;

export interface RequestPathGaps {
  /** No realpath: a junction or symlink leaves the lexical containment. */
  readonly links: boolean;
  /** A read outside every `try` block and without `.catch`: a missing file rejects unhandled. */
  readonly missing: boolean;
}

/** A read is guarded while the last `try {` before it is still open, or it chains `.catch(`. */
function unguardedRead(text: string, at: number): boolean {
  const before = text.slice(0, at);
  const tries = [...before.matchAll(/\btry\s*\{/g)];
  const catches = [...before.matchAll(/\bcatch\s*[\({]/g)];
  const inTry = tries.length > 0 && (tries.at(-1)?.index ?? -1) > (catches.at(-1)?.index ?? -1);
  const end = text.indexOf(";", at);
  const statement = text.slice(at, end === -1 ? at + 160 : end);
  return !inTry && !/\.catch\s*\(/.test(statement);
}

/** What an edit that reads a request-supplied path leaves open; undefined when unrelated. */
export function requestPathGaps(text: string): RequestPathGaps | undefined {
  if (!REQUEST_INPUT.test(text) || !PATH_DERIVATION.test(text)) return undefined;
  const reads = [...text.matchAll(FILE_READ)];
  if (!reads.length) return undefined;
  return {
    links: !/realpath/i.test(text),
    missing: reads.some((read) => unguardedRead(text, read.index ?? 0)),
  };
}

const LINK_GAP =
  "`resolve`/`join`/`relative` do not follow links: `realpath` the root and every existing target before the containment check, or a junction or symlink escapes it.";
const MISSING_GAP =
  "A failed read (missing file) rejects an async handler and can crash the server: catch it and answer with an error status.";
const PATH_CASES =
  "Cover `..`, absolute and missing paths, and an external link/junction in regression tests. Use test-owned temporary fixtures within scope unless project fixtures were requested; set exact UTF-8 bytes and explicit newline in the test.";
const requestPathAdvice = (gaps: RequestPathGaps, cases: boolean) =>
  [gaps.links ? LINK_GAP : "", gaps.missing ? MISSING_GAP : "", cases ? PATH_CASES : ""]
    .filter(Boolean)
    .join(" ");

const NETWORK_WAIT = /\bfetch\s*\(|\bhttps?\.(?:request|get)\s*\(/;
const BOUNDED_WAIT = /AbortSignal|AbortController|\bsignal\s*:|\btimeout\s*:/i;

/** A test that waits on the network with nothing to end the wait hangs the whole run. */
export function hasUnboundedTestWait(text: string): boolean {
  return NETWORK_WAIT.test(text) && !BOUNDED_WAIT.test(text);
}

const BACKUP = /\.bak\b|\bbackup\b/i;
const LOADER =
  /^export\s+(?:async\s+)?function\s+(?:load|read|open)\w*\s*\([^\n]*\)\s*\{([\s\S]*?)^\}/m;
const BACKUP_RECOVERY =
  /(?:readFile|readFileSync|existsSync|stat|statSync|access)\w*\s*\([^)\n]*(?:\.bak|backup)|\brestore\w*\(|\brecover\w*\(/i;

/** A loader written beside a backup it never reads; false when unrelated or already recovering. */
export function backupRecoveryGap(text: string): boolean {
  if (!BACKUP.test(text)) return false;
  const body = LOADER.exec(text)?.[1];
  return body !== undefined && !BACKUP_RECOVERY.test(body);
}

/** How the documentation of this request relates to a failure seen after editing it. */
type DocumentationReview = "none" | "edited" | "failed" | "revised" | "addressed";

/** Literal claim tracking, not a proof that a revised statement matches execution. */
function documentationClaims(text: string): Set<string> {
  const claims = new Set<string>();
  const patterns = [
    ["percent", /(-?\d+(?:[.,]\d+)?)\s*(?:%|percent\b|процент(?:ов|а)?\b)/gi],
    ["result", /(?:returns?|gives?|→|=>|\/\/)\s*[`*_]*(-?\d+(?:[.,]\d+)?)/gi],
  ] as const;
  for (const [kind, pattern] of patterns) {
    for (const match of text.matchAll(pattern)) {
      const value = match[1];
      if (value === undefined) continue;
      claims.add(`${kind}:${Number(value.replace(",", "."))}`);
      if (claims.size >= 32) return claims;
    }
  }
  return claims;
}

const DOCUMENTED_DEFECT =
  /\b(?:known|existing)\s+(?:defect|bug)\b|\b(?:twice|doubled)\b|(?:известн|существующ)[а-яё]*\s+(?:дефект|баг|ошиб)[а-яё]*|дважды|удво/i;

/** A later edit only answers the review when it changes the outstanding claims. */
function nextDocumentationReview(
  current: DocumentationReview,
  states: boolean,
  retainedClaims: boolean,
): DocumentationReview {
  if (retainedClaims && (current === "edited" || current === "failed")) return current;
  if (current === "failed") return "addressed";
  if (current === "edited") return "revised";
  return states && current === "none" ? "edited" : current;
}

/** The text an edit or write just produced; other tools return nothing to review. */
function editedText(event: {
  toolName: string;
  input?: unknown;
}): { path: string; text: string; replacedText?: string } | undefined {
  const input = event.input as { path?: unknown; content?: unknown; edits?: unknown } | undefined;
  const path = typeof input?.path === "string" ? input.path : "";
  if (event.toolName === "write" && typeof input?.content === "string")
    return { path, text: input.content };
  if (event.toolName !== "edit" || !Array.isArray(input?.edits)) return undefined;
  return {
    path,
    text: input.edits
      .map((edit) => (edit as { newText?: unknown } | null)?.newText)
      .filter((part): part is string => typeof part === "string")
      .join("\n"),
    replacedText: input.edits
      .map((edit) => (edit as { oldText?: unknown } | null)?.oldText)
      .filter((part): part is string => typeof part === "string")
      .join("\n"),
  };
}

export interface TaskReadinessOptions {
  /** Full access is the user's explicit host-level permission; scope restrictions do not override it. */
  readonly permissionMode?: () => "ask" | "auto" | "full";
}

/**
 * A rejected first update must not erase the accepted check text: a later id-only retry
 * (the schema allows it for existing criteria) otherwise fails with "check is required".
 * Salvage only when this request has no saved criteria yet; never overwrite saved state.
 */
function salvagePendingReadiness(
  branch: readonly unknown[],
  params: unknown,
): Readiness | undefined {
  const input = object(params);
  if (!input || !Array.isArray(input.criteria)) return undefined;
  try {
    if (updateTaskReadiness(branch, {}).criteria.length > 0) return undefined;
  } catch {
    /* No saved criteria yet. */
  }
  const criteria: Criterion[] = [];
  for (const value of input.criteria) {
    const row = object(value);
    if (!row || typeof row.id !== "string" || typeof row.check !== "string") continue;
    const status: Status =
      row.status === "blocked" || row.status === "not_applicable" ? row.status : "pending";
    if (
      (status === "blocked" || status === "not_applicable") &&
      (typeof row.reason !== "string" || !row.reason.trim())
    )
      continue;
    criteria.push({
      id: row.id,
      check: row.check,
      status,
      ...(typeof row.reason === "string" ? { reason: row.reason } : {}),
    });
  }
  if (!criteria.length) return undefined;
  try {
    return updateTaskReadiness(branch, {
      criteria,
      ...(typeof input.stage === "string" ? { stage: input.stage } : {}),
      ...(typeof input.next === "string" ? { next: input.next } : {}),
    });
  } catch {
    return undefined;
  }
}

function installTaskReadinessExtension(
  pi: Parameters<ExtensionFactory>[0],
  options: TaskReadinessOptions = {},
) {
  let awaitingUser = false;
  const setReference = installTurnReference(pi);
  const show = (state: Readiness) => {
    const verified = state.criteria.filter((row) => row.status === "verified").length;
    pi.appendEntry("pi-gui.card", {
      key: `readiness-${state.taskId}`,
      title: "Task checks",
      subtitle: `${state.stage ? `${state.stage} · ` : ""}${verified}/${state.criteria.length} verified`,
      tone: verified === state.criteria.length ? "success" : "neutral",
      rows: [
        ...state.criteria.map((row) => ({
          kind: "criterion" as const,
          label: row.check,
          value: `${row.status.replaceAll("_", " ")}${row.revised ? " · revised" : ""}${row.reason ? ` · ${row.reason}` : ""}`,
        })),
        ...(state.next ? [{ kind: "next" as const, label: "Next", value: state.next }] : []),
      ],
      actions: [],
    });
  };
  // On-demand review of what an edit just introduced. A hint costs tokens only when its
  // pattern is written (R7: a README kept "10%" after a test showed 80; a file server read
  // request paths without realpath and with an uncaught read. R8: a red test awaited an
  // unbounded request; a loader never read its backup). A note the model never addresses
  // is raised once more before the run settles.
  let documentationReviewForLastUser: DocumentationReview = "none";
  let documentationReviewPath: string | undefined;
  let documentationClaimsForLastUser = new Set<string>();
  let documentationHintForLastUser = false;
  let networkWaitHintForLastUser = false;
  // A clean server handler does not stop a test fetch from hanging on an unread body or
  // failed assertion, so test network waits are always reviewed independently.
  let backupHintForLastUser = false;
  let pathReviewForLastUser: { path: string; gaps: RequestPathGaps } | undefined;
  let reviewNudgedForLastUser = false;
  // Reviewed until a user request says otherwise: a run an extension starts has no prompt.
  let pathRequestForLastUser = true;
  let clarifyBeforeEditForLastUser = false;
  let clarificationRequestedForLastUser = false;
  const reviewNudge = () => {
    const review = pathReviewForLastUser;
    if (review)
      return `${review.path} was not revised after its review note. ${requestPathAdvice(review.gaps, false)}`;
    if (documentationReviewForLastUser === "failed")
      return "Documentation edited this turn retains an unverified result or percent claim after a failed check: make each claim equal the value the code returns now, or name the defect. Another edit alone is not verification.";
    return undefined;
  };
  pi.on("before_agent_start", (event, ctx) => {
    // A gate continues the same user request; it must not replenish its own budget.
    if (event.messageType !== "custom") {
      awaitingUser = false;
      documentationReviewForLastUser = "none";
      documentationReviewPath = undefined;
      documentationClaimsForLastUser = new Set();
      documentationHintForLastUser = false;
      networkWaitHintForLastUser = false;
      backupHintForLastUser = false;
      pathReviewForLastUser = undefined;
      reviewNudgedForLastUser = false;
    }
    // The request decides once; a later run it continues keeps that intent.
    if (event.messageType === "user") {
      pathRequestForLastUser = PATH_REQUEST.test(event.prompt);
      clarifyBeforeEditForLastUser = needsClarificationBeforeEdit(event.prompt);
      clarificationRequestedForLastUser = false;
      // task_checklist is optional. An explicit request (or /goal) activates it;
      // ordinary source edits no longer force the checklist workflow.
      if (
        /(?:task_checklist|checklist|чек[\s-]?лист|критери[йи]\s+при[её]мки|acceptance criteria)/i.test(
          event.prompt,
        ) &&
        typeof pi.getActiveTools === "function" &&
        typeof pi.setActiveTools === "function" &&
        typeof pi.getAllTools === "function" &&
        pi.getAllTools().some((tool) => tool.name === "task_checklist")
      ) {
        const active = pi.getActiveTools();
        if (!active.includes("task_checklist")) pi.setActiveTools([...active, "task_checklist"]);
      }
    }
    if (!ctx.model) return;
    let checkpoint = "";
    try {
      const last = updateTaskReadiness(ctx.sessionManager.getBranch(), { resume: true });
      if (last.criteria.some((row) => row.status === "pending" || row.status === "blocked")) {
        const remaining = last.criteria
          .filter((row) => row.status === "pending" || row.status === "blocked")
          .map((row) => row.id);
        checkpoint = `\nPrevious task checkpoint (reference data; use resume:true only if continuing that task): ${JSON.stringify({ stage: last.stage, next: last.next, remaining, pendingEvidence: last.pendingEvidence ?? [] }).slice(0, 900)}\nEach remaining criterion needs matching command evidence; update verified criteria by id without check (evidence "latest" or exact call ID); if one cannot be proved by a command, mark it not_applicable with a reason or remove it with remove:true.`;
      }
    } catch {
      /* A new chat has no checkpoint. */
    }
    if (checkpoint) setReference(checkpoint);
  });
  pi.registerTool({
    name: "task_checklist",
    label: "Task checks",
    exposure: "deferred",
    defaultActive: false,
    description:
      'Record/read observable completion criteria. Creating criteria needs id+check; updating an existing criterion by id omits check: {"criteria":[{"id":"build","status":"verified","evidence":"latest"}]}. Each verified criterion needs a fresh successful standalone check after final edits (node --check valid; compounds/listings not), cited by call ID or "latest". Unprovable: not_applicable+reason or remove:true+reason, never verified. Named deliverables: project_verify {"check":"files"}. Custom check: add reason. Change accepted wording only explicitly with revised:true+reason+evidence; otherwise keep check omitted. Omit criteria to read the checklist without writing state.',
    prepareArguments: (args) =>
      normalizeChecklistArguments(
        clampChecklistText(repairJsonStringFields(args, ["criteria"])),
      ) as never,
    parameters: {
      type: "object",
      properties: {
        resume: {
          type: "boolean",
          description: "Continue the previous task across a follow-up request",
        },
        stage: { type: "string", maxLength: 180, description: "Current stage" },
        next: { type: "string", maxLength: 180, description: "Next step; empty to clear" },
        criteria: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          items: {
            type: "object",
            // check is required for a new criterion; an update names only the id.
            required: ["id"],
            properties: {
              id: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,48}$" },
              check: {
                type: "string",
                minLength: 1,
                maxLength: 180,
                description: "Acceptance text for a new criterion; omit on id-only updates",
              },
              status: { type: "string", enum: STATES },
              evidence: {
                type: "string",
                description: 'Successful standalone check call ID, or "latest"',
              },
              revised: { type: "boolean", description: "Fix check text (needs reason + evidence)" },
              remove: {
                type: "boolean",
                description: "Remove obsolete criterion (needs reason; not if verified)",
              },
              reason: {
                type: "string",
                maxLength: 240,
                description:
                  "Why blocked/not_applicable, what a custom check proves, or criterion scope",
              },
            },
          },
        },
      },
    },
    async execute(_id, params, _signal, _update, ctx) {
      const input = object(params) ?? {};
      const updates = Array.isArray(input.criteria) ? input.criteria : undefined;
      const hasCheckpointWrite = input.stage !== undefined || input.next !== undefined;
      const isWrite = updates !== undefined || hasCheckpointWrite;
      const branch = ctx.sessionManager.getBranch();
      let previous: Readiness | undefined;
      if (isWrite) {
        try {
          previous = updateTaskReadiness(branch, {});
        } catch {
          /* First write for a new task. */
        }
      }
      let state: Readiness;
      try {
        state = updateTaskReadiness(branch, params);
      } catch (error) {
        const pending = salvagePendingReadiness(branch, params);
        if (pending) {
          pi.appendEntry(ENTRY, pending);
          show(pending);
        }
        throw error;
      }
      const comparable = (value: Readiness) =>
        JSON.stringify({
          taskId: value.taskId,
          stage: value.stage ?? null,
          next: value.next ?? null,
          criteria: value.criteria,
        });
      const changed = isWrite && (!previous || comparable(previous) !== comparable(state));
      if (changed) {
        pi.appendEntry(ENTRY, state);
        show(state);
      }
      const touched = new Set(
        (updates ?? [])
          .map((value) => {
            const id = object(value)?.id;
            return typeof id === "string" ? id : undefined;
          })
          .filter((id): id is string => Boolean(id)),
      );
      const removed = isWrite
        ? [...touched].filter((id) => !state.criteria.some((row) => row.id === id))
        : [];
      const shown = !isWrite
        ? state.criteria
        : state.criteria.filter((row) => touched.size === 0 || touched.has(row.id));
      const pendingMatches = new Map(
        (state.pendingEvidence ?? []).map((item) => [item.criterionId, item.evidence]),
      );
      const lines: string[] = [];
      if (state.stage) lines.push(`Stage: ${state.stage}`);
      for (const row of shown) {
        const match = pendingMatches.get(row.id);
        lines.push(
          `${row.id}: ${row.status}${row.evidence ? ` evidence ${row.evidence}` : ""}${!isWrite ? ` — ${row.check}` : ""}${row.reason ? ` (${row.reason})` : ""}${
            !isWrite && row.status === "pending" && match
              ? ` [evidence ${match} matches; update by id without check: status "verified", evidence "latest"]`
              : ""
          }`,
        );
      }
      for (const id of removed) lines.push(`${id}: removed`);
      if (isWrite) {
        const verified = state.criteria.filter((row) => row.status === "verified").length;
        lines.push(
          `Summary: ${verified}/${state.criteria.length} verified${changed ? "" : " (unchanged; no state write)"}.`,
        );
      }
      if (state.next) lines.push(`Next: ${state.next}`);
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: state,
      };
    },
  });
  // The settle scan is incremental: the branch is append-only, so each settle
  // examines only entries added since the last settle. Without an active task
  // checklist for the current request this is O(1) instead of a full O(branch)
  // scan per turn.
  let seenEntries = 0;
  let lastUserId: string | undefined;
  let taskActiveForLastUser = false;
  let sourcesChangedForLastUser = false;
  let checkSatisfiedForLastUser = false;
  let completionNudgedForLastUser = false;
  let checklistNudgedForLastUser = false;
  let mutationClaim = false;
  const assistantToolCalls = new Map<
    string,
    { name: string; arguments?: Record<string, unknown> }
  >();
  const isFreshCheckResult = (
    toolName: string,
    message: Record<string, unknown>,
    call: { name: string; arguments?: Record<string, unknown> } | undefined,
    requiresFinalGate: boolean,
    cwd: unknown,
  ): boolean => {
    if (requiresFinalGate) {
      if (!["bash", "powershell"].includes(toolName)) return false;
      const command = typeof call?.arguments?.command === "string" ? call.arguments.command : "";
      if (!command || shellChangesOnlyTemporaryArtifacts(command)) return false;
      // game:final regenerates evidence/build outputs, so its own workspace change is expected;
      // the exact command and package script are still verified before accepting it.
      const target = resolveGameFinalTarget(cwd, command);
      return Boolean(target && gameProjectRoots(cwd).includes(target));
    }
    if (toolName === "project_verify") return true;
    if (toolName === "computer_use") {
      const verification = object(object(message.details)?.verification);
      return verification?.success === true;
    }
    if (!["bash", "powershell"].includes(toolName)) return false;
    const command = typeof call?.arguments?.command === "string" ? call.arguments.command : "";
    if (!command || shellChangesOnlyTemporaryArtifacts(command)) return false;
    if (toolConfirmedSourceChange(message.details)) return false;
    return (
      isVerificationCommand(command) ||
      runsVerificationCommand(command) ||
      isCustomNodeCheck(command) ||
      isBuildOrVerificationScript(command)
    );
  };
  pi.on("agent_before_settle", (event, ctx) => {
    if (awaitingUser) return;
    const cwd = (ctx as { cwd?: unknown }).cwd;
    const gameRoots = gameProjectRoots(cwd);
    const requiresFinalGate = gameRoots.length > 0;
    const branch = ctx.sessionManager.getBranch();
    const fresh = seenEntries <= branch.length ? branch.slice(seenEntries) : branch;
    seenEntries = branch.length;
    for (const entry of fresh) {
      if (entry.type === "message" && entry.message.role === "user") {
        lastUserId = typeof entry.id === "string" ? entry.id : lastUserId;
        taskActiveForLastUser = false;
        sourcesChangedForLastUser = false;
        checkSatisfiedForLastUser = false;
        completionNudgedForLastUser = false;
        checklistNudgedForLastUser = false;
        mutationClaim = false;
        assistantToolCalls.clear();
        continue;
      }
      if (entry.type === "message" && entry.message.role === "assistant") {
        const text = messageText(entry.message as unknown as Record<string, unknown>);
        // A narrow first-person mutation claim, not a generic "done" or analysis verdict.
        mutationClaim =
          /(?:^|[.!?\n]\s*|\bЯ\s+)(?:исправил|изменил|обновил|заменил|добавил|удалил)(?:а)?\s+(?:ссылк|файл|код|тест|импорт)|\bI (?:fixed|changed|updated|replaced|added|removed) (?:the )?(?:link|file|code|test|import)\b/i.test(
            text,
          );
        if (Array.isArray(entry.message.content)) {
          for (const part of entry.message.content) {
            const call = object(part);
            if (call?.type !== "toolCall" || typeof call.id !== "string") continue;
            const args = object(call.arguments);
            assistantToolCalls.set(
              call.id,
              args
                ? { name: String(call.name ?? ""), arguments: args }
                : { name: String(call.name ?? "") },
            );
          }
        }
      }
      if (entry.type === "message" && entry.message.role === "toolResult") {
        const toolName = String(entry.message.toolName ?? "");
        if (entry.message.isError === false) {
          const message = entry.message as unknown as Record<string, unknown>;
          const call =
            typeof message.toolCallId === "string"
              ? assistantToolCalls.get(message.toolCallId)
              : undefined;
          const sourceTool =
            toolName === "write" || toolName === "edit" || toolName === "apply_patch";
          const resultPath = typeof call?.arguments?.path === "string" ? call.arguments.path : "";
          if (sourceTool && !(resultPath && isTemporaryVerificationPath(resultPath))) {
            sourcesChangedForLastUser = true;
            checkSatisfiedForLastUser = false;
          } else if (isFreshCheckResult(toolName, message, call, requiresFinalGate, cwd)) {
            checkSatisfiedForLastUser = true;
          } else if (!sourceTool && toolConfirmedSourceChange(entry.message.details)) {
            sourcesChangedForLastUser = true;
            checkSatisfiedForLastUser = false;
          }
        }
        continue;
      }
      if (entry.type === "custom" && entry.customType === ENTRY) {
        const data = object(entry.data);
        if (lastUserId && (data?.taskId === lastUserId || data?.requestId === lastUserId))
          taskActiveForLastUser = true;
      }
    }
    if (
      event.outcome === "completed" &&
      lastUserId &&
      mutationClaim &&
      !sourcesChangedForLastUser &&
      !completionNudgedForLastUser &&
      ctx.model
    ) {
      completionNudgedForLastUser = true;
      return {
        continue: true,
        entries: [
          {
            type: "custom_message" as const,
            customType: "pi-gui.completion-gate",
            display: true,
            content:
              "Your reply claims a file/code change, but this request has no successful source change recorded. Check the actual file and make the authorized edit, or correct the report. A rebuild or history search does not prove a mutation. Do not edit for an analysis-only request.",
          },
        ],
      };
    }
    // Pi reports canContinue=false whenever the assistant owns the last message, which is
    // every completed run; a settle message is a valid continuation regardless.
    if (event.outcome === "completed" && !reviewNudgedForLastUser && ctx.model) {
      const review = reviewNudge();
      if (review) {
        reviewNudgedForLastUser = true;
        return {
          continue: true,
          entries: [
            {
              type: "custom_message" as const,
              customType: "pi-gui.review-gate",
              display: true,
              content: review,
            },
          ],
        };
      }
    }
    if (taskActiveForLastUser) {
      let state;
      try {
        state = updateTaskReadiness(branch, {});
      } catch {
        return;
      }
      show(state);
      const pending = state.criteria.filter((row) => row.status === "pending").map((row) => row.id);
      const matches = state.pendingEvidence ?? [];
      if (
        event.outcome === "completed" &&
        pending.length > 0 &&
        matches.length > 0 &&
        !checklistNudgedForLastUser &&
        ctx.model
      ) {
        checklistNudgedForLastUser = true;
        const pairs = matches.map((item) => `${item.criterionId}=${item.evidence}`).join("; ");
        return {
          continue: true,
          entries: [
            {
              type: "custom_message" as const,
              customType: "pi-gui.completion-gate",
              display: true,
              content: `Pending criteria with matching fresh evidence: ${pairs}. Update only matching criteria by id without check: {"criteria":[{"id":"<criterion>","status":"verified","evidence":"latest"}]}. Do not mark unmatched criteria verified; mark unprovable criteria not_applicable or remove them with a reason.`,
            },
          ],
        };
      }
      return;
    }
    // Pi reports canContinue=false when the assistant owns the final message, so a real
    // completed reply needs the same assistant-final allowance as the checklist gate above.
    let lastMessageEntry: Record<string, unknown> | undefined;
    for (let index = branch.length - 1; index >= 0; index -= 1) {
      const entry = object(branch[index]);
      if (entry?.type === "message") {
        lastMessageEntry = entry;
        break;
      }
    }
    const completedAssistantReply = object(lastMessageEntry?.message)?.role === "assistant";
    const activeTools = typeof pi.getActiveTools === "function" ? pi.getActiveTools() : undefined;
    const verificationReachable =
      !activeTools ||
      activeTools.some((name) =>
        ["bash", "powershell", "project_verify", "computer_use"].includes(name),
      );
    // Light completion barrier: one fresh check after the last source edit is required.
    // task_checklist remains optional and is never auto-activated by ordinary edits.
    if (
      event.outcome === "completed" &&
      (event.context.canContinue || completedAssistantReply) &&
      verificationReachable &&
      sourcesChangedForLastUser &&
      !checkSatisfiedForLastUser &&
      !completionNudgedForLastUser &&
      ctx.model
    ) {
      completionNudgedForLastUser = true;
      return {
        continue: true,
        entries: [
          {
            type: "custom_message" as const,
            customType: "pi-gui.completion-gate",
            display: true,
            content: requiresFinalGate
              ? `You changed source files in a PIGUI game project (GameDesign/contracts.json). Run a real fresh final gate after the last edit and report its command and result: from the project root run \`npm run game:final\` (or \`node Tools/GamePipeline/gameflow.mjs final\`), or from a parent folder use \`cd <project>; npm run game:final\` (or \`node <project>/Tools/GamePipeline/gameflow.mjs --project <project> final\`). Shell chaining that hides failure (\`|| true\`) and partial checks are NOT final evidence; do not finish until the final gate is green.`
              : "You changed source files without a successful check after the last edit. Run one targeted standalone test, build, typecheck, or executable probe now and report its command and result. Do not finish on an unchecked change or merely restate it.",
          },
        ],
      };
    }
  });
  pi.on("tool_call", (event, ctx) => {
    if (!ctx.model) return;
    if (awaitingUser)
      return {
        block: true,
        terminate: true,
        reason:
          "A question is waiting for the user's answer. Do not run tools or change files until the user replies; end your turn and wait.",
      };
    if (event.toolName === "ask_user") {
      if (clarifyBeforeEditForLastUser) clarificationRequestedForLastUser = true;
      return;
    }
    if (event.toolName !== "edit" && event.toolName !== "write") return;
    if (clarifyBeforeEditForLastUser) {
      return {
        block: true,
        reason: clarificationRequestedForLastUser
          ? "A clarification question is pending: wait for the user's answer before editing files so the workspace stays unchanged."
          : "The request has no concrete target, metric, or scope. Call ask_user with 2–3 concrete options before editing; keep the workspace unchanged until the user decides.",
      };
    }
    if (options.permissionMode?.() === "full") return;
    const input = event.input as { path?: unknown } | undefined;
    const path = typeof input?.path === "string" ? input.path : "";
    if (!path) return;
    let constraints;
    try {
      constraints = collectScopeConstraints(ctx.sessionManager.getBranch());
    } catch {
      return;
    }
    const reason = scopeViolation(constraints, path, ctx.cwd ?? ".");
    if (!reason) return;
    return {
      block: true,
      reason: `${reason} Stay within the stated scope, or call ask_user if the requirement changed.`,
    };
  });
  pi.on("tool_result", (event, ctx) => {
    if (!ctx.model) return;
    if (
      !event.isError &&
      (event.toolName === "ask_user" ||
        (event.toolName === "goal_status" && event.input?.action === "blocked"))
    )
      awaitingUser = true;
    const text = event.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n");
    const withHint = (hint: string) => ({
      content: [...event.content, { type: "text" as const, text: `Hint: ${hint}` }],
      ...(event.structuredContent !== undefined
        ? { structuredContent: event.structuredContent }
        : {}),
    });
    if (!event.isError) {
      const written = editedText(event);
      if (!written) return;
      // A later edit to the reviewed file is the model addressing the note.
      if (pathReviewForLastUser?.path === written.path) pathReviewForLastUser = undefined;
      const states = documentsStatedResult(written.path, written.text);
      const resolvedDocumentationPath = resolve(ctx.cwd ?? ".", written.path);
      const documentationPath =
        process.platform === "win32"
          ? resolvedDocumentationPath.toLowerCase()
          : resolvedDocumentationPath;
      if (documentationReviewForLastUser === "none" && states) {
        documentationReviewPath = documentationPath;
        documentationClaimsForLastUser = documentationClaims(written.text);
      }
      if (DOCUMENTATION_FILE.test(written.path) && documentationReviewPath === documentationPath) {
        const previous = documentationClaimsForLastUser;
        const claims = written.replacedText === undefined ? new Set<string>() : new Set(previous);
        for (const claim of documentationClaims(written.replacedText ?? "")) claims.delete(claim);
        for (const claim of documentationClaims(written.text)) claims.add(claim);
        documentationReviewForLastUser = nextDocumentationReview(
          documentationReviewForLastUser,
          states,
          [...previous].some((claim) => claims.has(claim)) && !DOCUMENTED_DEFECT.test(written.text),
        );
        documentationClaimsForLastUser = new Set([...claims].slice(0, 32));
      }
      let hint: string | undefined;
      if (states && !documentationHintForLastUser) {
        documentationHintForLastUser = true;
        hint =
          "Documentation edited. Run each example you state and make every stated result and each numeric or percent claim equal what the code returns now; if a mismatch comes from an existing defect you must not fix, state the actual result and name the defect.";
      } else if (
        TEST_FILE.test(written.path) &&
        !networkWaitHintForLastUser &&
        hasUnboundedTestWait(written.text)
      ) {
        networkWaitHintForLastUser = true;
        hint =
          "A test request without a timeout hangs the whole run when the server never answers or a failed assertion leaves a body/socket open: pass `signal: AbortSignal.timeout(2000)` or a request `timeout`, consume/cancel response bodies, and close connections before `server.close`.";
      } else if (
        !TEST_FILE.test(written.path) &&
        !DOCUMENTATION_FILE.test(written.path) &&
        !backupHintForLastUser &&
        backupRecoveryGap(written.text)
      ) {
        backupHintForLastUser = true;
        hint =
          "This loader never reads the backup: when the request preserves recovery from it, a missing and corrupt primary should be recovered inside the loader, not only through a separate restore function; cover both in tests.";
      } else if (
        pathRequestForLastUser &&
        !pathReviewForLastUser &&
        !TEST_FILE.test(written.path) &&
        !DOCUMENTATION_FILE.test(written.path)
      ) {
        const gaps = requestPathGaps(written.text);
        if (gaps?.links || gaps?.missing) {
          pathReviewForLastUser = { path: written.path, gaps };
          hint = requestPathAdvice(gaps, true);
        }
      }
      return hint ? withHint(hint) : undefined;
    }
    const command =
      typeof (event.input as { command?: unknown } | undefined)?.command === "string"
        ? String((event.input as { command: string }).command)
        : "";
    const testPathHint =
      /cannot find module .*[\\/]tests?\b/i.test(text) &&
      /\b(?:node\s+--test|npm|pnpm|yarn|bun)\b[^\n]*\btest\b/i.test(command)
        ? "Run `node --test` with test files or no arguments (it discovers them), or read package.json and run the declared test script; do not pass a directory such as test/ to node --test."
        : undefined;
    const inlineJsHint =
      /\binvalid string escape\b|\binvalid or unexpected token\b|\bsyntaxerror\b.*\beval\b/i.test(
        text,
      ) && /\bnode(?:\.exe)?\b[^\n]*\s-e\b/i.test(command)
        ? "Inline JavaScript quoting failed. Use the write tool for a temporary probe file and run it, or use the declared package script; do not retry the same shell quoting."
        : undefined;
    const baselineHint =
      /(?:✖|failing tests?|ℹ fail [1-9]|\btests? failed\b)/i.test(text) &&
      /\b(?:npm|pnpm|yarn|bun|node\s+--test|playwright\s+test|vitest|jest)\b/i.test(command)
        ? `If this failure is in a file you did not change and reproduces before your edits, name it as a pre-existing baseline in the final report; do not fix it or rerun the whole suite. Otherwise fix the cause. After a fix, rerun only the failing test file or pattern while iterating; run the full suite once when it is green.${
            // R7 T04: the model named the baseline and left "10%" in the README although
            // this failure had just shown that the code returns 80.
            documentationReviewForLastUser === "edited"
              ? " Documentation edited this turn must state the value the code returns now (this failure shows it), not the intended one: correct the example and prose, or name the defect."
              : ""
          }`
        : undefined;
    if (baselineHint && documentationReviewForLastUser === "edited")
      documentationReviewForLastUser = "failed";
    // R8 T12: the red test never finished. The deadline must point at the cause, not at a
    // larger timeout.
    const timeoutHint =
      /\btimed out\b/i.test(text) && runsTestCommand(command)
        ? "A test did not finish: usually a request, server or timer that never completes. Find the test without a result in the output, bound each wait (`AbortSignal.timeout`, close servers in t.after) and fix it before raising the timeout. If the test already printed success, close the remaining handle or exit explicitly (process.exit) instead of raising the timeout."
        : undefined;
    const hint =
      testPathHint ??
      inlineJsHint ??
      timeoutHint ??
      baselineHint ??
      (/ENOENT|no such file|cannot find.*path/i.test(text)
        ? `List existing workspace paths with ${process.platform === "win32" ? "powershell (Get-ChildItem -Force)" : "bash"} before retrying; do not guess the same missing path again.`
        : event.toolName === "edit" && /not find|not match|multiple|exact/i.test(text)
          ? "Read the affected file range again, then use a unique exact match for edit."
          : undefined);
    if (!hint || text.includes(hint)) return;
    return withHint(hint);
  });
}

export const taskReadinessExtension: ExtensionFactory = (pi) => installTaskReadinessExtension(pi);

export const createTaskReadinessExtension =
  (options: TaskReadinessOptions = {}): ExtensionFactory =>
  (pi) =>
    installTaskReadinessExtension(pi, options);
