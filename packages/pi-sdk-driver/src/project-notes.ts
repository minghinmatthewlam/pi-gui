import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import {
  workspacePathsFingerprint,
  workspaceSourceFingerprint,
} from "./workspace-source-fingerprint.js";
import { assertWorkspacePath } from "./local-operation-safety.js";
import { writeJsonFileAtomic } from "@pi-gui/catalogs/node/atomic-write";
import {
  acquireLeaseFile,
  currentLeaseIdentity,
  defaultIsPidAlive,
  releaseLeaseFile,
} from "./session-lease.js";
import { messageText } from "./session-supervisor-utils.js";

export interface ProjectNote {
  readonly id: string;
  readonly text: string;
  readonly tags: readonly string[];
  readonly checkedAt: string;
  readonly source: {
    readonly kind: "user" | "tool";
    readonly id: string;
    readonly toolName?: string;
    readonly excerpt: string;
    /** What the fingerprint covers: the whole project, listed files, or nothing. */
    readonly fingerprintKind?: "workspace" | "paths" | "none";
    /** Workspace-relative files this note depends on (for fingerprintKind "paths"). */
    readonly paths?: readonly string[];
    readonly workspaceFingerprint?: string;
    /** For lessons: the command that worked, so a run can be checked for reuse. */
    readonly workingCommand?: string;
    /** For recipes and multi-command lessons: every verification that closed the task. */
    readonly workingCommands?: readonly string[];
    /** Stable identity of the lesson/recipe intent; a newer fact replaces the old one. */
    readonly intentKey?: string;
  };
  /** How often the note was injected and matched a command in the run. */
  readonly usage?: {
    readonly applied: number;
    readonly helped: number;
    readonly lastAppliedAt?: string;
  };
}

function validateNote(value: unknown): ProjectNote {
  if (!value || typeof value !== "object") throw new Error("Invalid project notes record.");
  const note = value as Partial<ProjectNote>;
  if (
    typeof note.id !== "string" ||
    !/^[a-zA-Z0-9_-]{1,40}$/.test(note.id) ||
    typeof note.text !== "string" ||
    !note.text.trim() ||
    note.text.length > 600 ||
    !Array.isArray(note.tags) ||
    note.tags.length > 6 ||
    !note.tags.every((tag) => typeof tag === "string" && tag.length > 0 && tag.length <= 40) ||
    typeof note.checkedAt !== "string" ||
    !Number.isFinite(Date.parse(note.checkedAt)) ||
    !note.source ||
    !["user", "tool"].includes(note.source.kind) ||
    typeof note.source.id !== "string" ||
    typeof note.source.excerpt !== "string" ||
    note.source.excerpt.length > 300 ||
    (note.source.workspaceFingerprint !== undefined &&
      !/^[a-f0-9]{64}$/.test(note.source.workspaceFingerprint)) ||
    (note.source.fingerprintKind !== undefined &&
      !["workspace", "paths", "none"].includes(note.source.fingerprintKind)) ||
    (note.source.paths !== undefined &&
      (!Array.isArray(note.source.paths) ||
        note.source.paths.length > 8 ||
        !note.source.paths.every(
          (path) =>
            typeof path === "string" &&
            path.length > 0 &&
            path.length <= 200 &&
            !path.startsWith("/") &&
            !path.split(/[\\/]/).includes(".."),
        ))) ||
    (note.source.toolName !== undefined && typeof note.source.toolName !== "string") ||
    (note.source.workingCommand !== undefined &&
      (typeof note.source.workingCommand !== "string" ||
        note.source.workingCommand.length > 300)) ||
    (note.source.workingCommands !== undefined &&
      (!Array.isArray(note.source.workingCommands) ||
        note.source.workingCommands.length > 4 ||
        !note.source.workingCommands.every(
          (command) =>
            typeof command === "string" && command.trim().length > 0 && command.length <= 300,
        ))) ||
    (note.source.intentKey !== undefined &&
      (typeof note.source.intentKey !== "string" ||
        !/^[a-z0-9:_+,-]{1,120}$/.test(note.source.intentKey))) ||
    (note.usage !== undefined &&
      (!Number.isSafeInteger(note.usage.applied) ||
        note.usage.applied < 0 ||
        !Number.isSafeInteger(note.usage.helped) ||
        note.usage.helped < 0 ||
        note.usage.helped > note.usage.applied ||
        (note.usage.lastAppliedAt !== undefined &&
          !Number.isFinite(Date.parse(note.usage.lastAppliedAt)))))
  )
    throw new Error("Invalid project notes record.");
  return note as ProjectNote;
}

/** Atomic writes plus the existing cross-process lease prevent lost concurrent updates. */
export class ProjectNoteStore {
  private readonly directory: string;
  private readonly path: string;
  constructor(private readonly root: string) {
    this.directory = join(root, ".pi");
    this.path = join(this.directory, "project-notes.json");
  }
  async fingerprint(): Promise<string | undefined> {
    return workspaceSourceFingerprint(this.root);
  }
  async readCurrent(): Promise<ProjectNote[]> {
    const notes = await this.read();
    if (!notes.some((note) => note.source.kind === "tool")) return notes;
    const workspaceFingerprint = notes.some(
      (note) =>
        note.source.kind === "tool" && (note.source.fingerprintKind ?? "workspace") === "workspace",
    )
      ? await this.fingerprint()
      : undefined;
    const current: ProjectNote[] = [];
    for (const note of notes) {
      if (note.source.kind === "user") {
        current.push(note);
        continue;
      }
      // Legacy recipes predate intent keys and manifest fingerprints: there is no way to
      // tell whether their commands still apply, so they stay in history but stop auto-loading.
      if (
        note.tags.includes("recipe") &&
        note.source.intentKey === undefined &&
        note.source.workingCommands === undefined
      )
        continue;
      const kind = note.source.fingerprintKind ?? "workspace";
      if (kind === "none") {
        current.push(note);
        continue;
      }
      if (kind === "paths") {
        if (note.source.workspaceFingerprint === undefined) continue;
        const fingerprint = await workspacePathsFingerprint(this.root, note.source.paths ?? []);
        if (fingerprint === note.source.workspaceFingerprint) current.push(note);
        continue;
      }
      if (
        workspaceFingerprint !== undefined &&
        note.source.workspaceFingerprint === workspaceFingerprint
      )
        current.push(note);
    }
    return current;
  }
  async read(): Promise<ProjectNote[]> {
    await assertWorkspacePath(this.root, this.path);
    let text: string;
    try {
      if ((await stat(this.path)).size > 512 * 1024)
        throw new Error("Invalid project notes: file exceeds 512 KiB.");
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("Invalid project notes JSON; repair the file before saving notes.");
    }
    const record = parsed as { version?: unknown; notes?: unknown } | null;
    if (
      !record ||
      record.version !== 1 ||
      !Array.isArray(record.notes) ||
      record.notes.length > 64 ||
      Object.keys(record).some((key) => !["version", "notes"].includes(key))
    )
      throw new Error("Invalid project notes schema; the file was left intact.");
    const notes = record.notes.map(validateNote);
    if (new Set(notes.map((note) => note.id)).size !== notes.length)
      throw new Error("Invalid project notes: duplicate IDs.");
    return notes;
  }
  async put(value: ProjectNote, signal?: AbortSignal): Promise<void> {
    await assertWorkspacePath(this.root, this.path);
    let note = validateNote(value);
    if (note.source.kind === "tool") {
      const kind = note.source.fingerprintKind ?? "workspace";
      const fingerprint =
        kind === "none"
          ? undefined
          : kind === "paths"
            ? await workspacePathsFingerprint(this.root, note.source.paths ?? [])
            : await this.fingerprint();
      note = {
        ...note,
        source: {
          ...note.source,
          fingerprintKind: kind,
          ...(fingerprint ? { workspaceFingerprint: fingerprint } : {}),
        },
      };
    }
    await this.mutate(signal, (notes) => {
      const index = notes.findIndex((item) => item.id === note.id);
      if (index >= 0) notes[index] = note;
      else {
        if (notes.length >= 64)
          throw new Error("Project notes limit is 64. Update an existing note by ID.");
        notes.push(note);
      }
    });
  }

  /** Counts an actual injection and, later, a run that used the note's command. */
  async recordUsage(
    appliedIds: readonly string[],
    helpedIds: readonly string[],
    at: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const applied = new Set(appliedIds);
    const helped = new Set(helpedIds);
    if (applied.size === 0 && helped.size === 0) return;
    await this.mutate(signal, (notes) => {
      for (let index = 0; index < notes.length; index += 1) {
        const note = notes[index]!;
        const isApplied = applied.has(note.id);
        const isHelped = helped.has(note.id);
        if (!isApplied && !isHelped) continue;
        const usage = note.usage ?? { applied: 0, helped: 0 };
        notes[index] = {
          ...note,
          usage: {
            applied: usage.applied + (isApplied || isHelped ? 1 : 0),
            helped: usage.helped + (isHelped ? 1 : 0),
            ...(isApplied
              ? { lastAppliedAt: at }
              : usage.lastAppliedAt
                ? { lastAppliedAt: usage.lastAppliedAt }
                : {}),
          },
        };
      }
    });
  }

  /** Removes one note. An unknown id is a no-op so a repeated click stays harmless. */
  async remove(id: string, signal?: AbortSignal): Promise<void> {
    await this.mutate(signal, (notes) => {
      const index = notes.findIndex((item) => item.id === id);
      if (index >= 0) notes.splice(index, 1);
    });
  }

  /** Read-modify-write under the cross-process lease shared with concurrent sessions. */
  private async mutate(
    signal: AbortSignal | undefined,
    change: (notes: ProjectNote[]) => void,
  ): Promise<void> {
    await assertWorkspacePath(this.root, this.path);
    await mkdir(this.directory, { recursive: true });
    const lease = `${this.path}.lock`;
    await assertWorkspacePath(this.root, lease);
    const self = { ...currentLeaseIdentity(), token: randomUUID() };
    const deadline = Date.now() + 5000;
    for (;;) {
      signal?.throwIfAborted();
      const result = await acquireLeaseFile(lease, {
        self,
        now: Date.now(),
        ttlMs: 30_000,
        isPidAlive: defaultIsPidAlive,
      });
      if (result.status === "acquired") break;
      if (Date.now() >= deadline)
        throw new Error("Project notes are busy in another session. Retry the save shortly.");
      await pause(25, undefined, { signal });
    }
    try {
      const notes = await this.read();
      change(notes);
      signal?.throwIfAborted();
      if (Buffer.byteLength(JSON.stringify({ version: 1, notes }, null, 2), "utf8") > 512 * 1024)
        throw new Error("Project notes exceed 512 KiB; update a shorter existing note.");
      await writeJsonFileAtomic(this.path, { version: 1, notes });
    } finally {
      await releaseLeaseFile(lease, self);
    }
  }
}

export function renderProjectNote(note: ProjectNote): string {
  return `${note.id} [recorded ${note.checkedAt.slice(0, 10)}, ${note.source.toolName ?? "user decision"}; reference, recheck before use]: ${note.text}`;
}

/** Shell/verify commands are compared after collapsing whitespace only. */
export function normalizedCommand(command: string): string {
  return command.replace(/\s+/g, " ").trim();
}

/** Shell tools may report a non-zero exit code with isError=false; both mean failure. */
export function toolResultFailed(message: Record<string, unknown>): boolean {
  if (message.isError === true) return true;
  const details =
    message.details && typeof message.details === "object"
      ? (message.details as Record<string, unknown>)
      : undefined;
  const shell =
    details?.piGuiShell && typeof details.piGuiShell === "object"
      ? (details.piGuiShell as Record<string, unknown>)
      : undefined;
  const exitCode =
    typeof shell?.exitCode === "number"
      ? shell.exitCode
      : typeof details?.exitCode === "number"
        ? details.exitCode
        : undefined;
  return exitCode !== undefined && exitCode !== 0;
}

/** Every command a note proved, including legacy single-command lessons. */
export function noteWorkingCommands(note: ProjectNote): string[] {
  const commands = [
    ...(note.source.workingCommands ?? []),
    ...(note.source.workingCommand ? [note.source.workingCommand] : []),
  ];
  return [...new Set(commands.map(normalizedCommand).filter(Boolean))];
}

/**
 * Identity of a fact's intent, so newer facts replace older conflicting ones and two versions
 * are never injected into the same turn. Legacy lessons derive the key from their excerpt.
 */
export function conflictKeyOf(note: ProjectNote): string | undefined {
  if (note.source.intentKey) return note.source.intentKey;
  if (note.tags.includes("lesson")) {
    const failed = /^Failed:\s*(.*?)\s*→/.exec(note.source.excerpt)?.[1];
    if (!failed) return undefined;
    const tool = note.source.toolName ?? "";
    const digest = createHash("sha256")
      .update(`${tool}\n${normalizedCommand(failed)}`)
      .digest("hex");
    // Matches lessonIntentKey in lesson-facts.ts so a new fix replaces a legacy lesson too.
    return `lesson:${tool}:${digest.slice(0, 12)}`;
  }
  if (note.tags.includes("recipe")) {
    // Derive the same verification profile as recipeIntentKey for recipes written before
    // intentKey existed, so a new recipe replaces the stale legacy one.
    const kinds = new Set<string>();
    for (const raw of note.source.excerpt.split(";")) {
      const command = raw.trim();
      if (!command) continue;
      const verify = /^project_verify\s+(.+)$/i.exec(command);
      if (verify) {
        const check = verify[1]!
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, "-");
        kinds.add(`pv:${check.slice(0, 48)}`);
        continue;
      }
      const matched = ["typecheck", "lint", "build", "test", "e2e", "check", "files"].filter(
        (kind) => new RegExp(`\\b${kind}\\b`, "i").test(command),
      );
      if (matched.length > 0) kinds.add(`sh:${matched.sort().join("+")}`);
    }
    if (kinds.size === 0) return undefined;
    return `recipe:${[...kinds].sort().join(",")}`.slice(0, 120);
  }
  return undefined;
}

/** Verification commands a finished run actually executed (shell commands and project_verify). */
export function executedVerifications(branch: readonly unknown[]): Set<string> {
  const executed = new Set<string>();
  for (const raw of branch) {
    const entry = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : undefined;
    if (entry?.type !== "message") continue;
    const message =
      entry.message && typeof entry.message === "object"
        ? (entry.message as Record<string, unknown>)
        : undefined;
    if (message?.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (!part || typeof part !== "object") continue;
      const call = part as { type?: unknown; name?: unknown; arguments?: unknown };
      if (call.type !== "toolCall") continue;
      const args =
        call.arguments && typeof call.arguments === "object"
          ? (call.arguments as Record<string, unknown>)
          : undefined;
      if ((call.name === "bash" || call.name === "powershell") && typeof args?.command === "string")
        executed.add(normalizedCommand(args.command));
      if (call.name === "project_verify" && typeof args?.check === "string")
        executed.add(normalizedCommand(`project_verify ${args.check}`));
    }
  }
  return executed;
}

/**
 * Counts usage.helped when a run that matched a note actually executed one of its working
 * commands. Scoped by tag so lesson and recipe extensions never double-count the same note.
 */
export async function recordHelpedUsage(
  store: ProjectNoteStore,
  branch: readonly unknown[],
  tag: string,
  excludeIds: readonly string[] = [],
  at = new Date().toISOString(),
): Promise<ProjectNote[]> {
  const prompt = [...branch]
    .reverse()
    .find(
      (raw) =>
        (raw as { type?: unknown })?.type === "message" &&
        (raw as { message?: { role?: unknown } })?.message?.role === "user",
    ) as { message: Record<string, unknown> } | undefined;
  const promptText = prompt ? messageText(prompt.message) : "";
  if (!promptText) return [];
  const executed = executedVerifications(branch);
  if (executed.size === 0) return [];
  const current = await store.readCurrent();
  const selected = selectProjectNotes(current, promptText, 512);
  const excluded = new Set(excludeIds);
  const helped = selected.filter(
    (note) =>
      !excluded.has(note.id) &&
      note.tags.includes(tag) &&
      noteWorkingCommands(note).some((command) => executed.has(command)),
  );
  if (helped.length === 0) return [];
  await store.recordUsage(
    [],
    helped.map((note) => note.id),
    at,
  );
  return helped;
}

/**
 * Bilingual development-term clusters. Russian prompts rarely repeat the English command name
 * ("проверка" vs "verify"), so each query term is expanded to its cluster before matching.
 * Bounded and deterministic: 20 clusters, no model calls, no per-project state.
 */
const SYNONYM_CLUSTERS: readonly (readonly string[])[] = [
  [
    "verify",
    "check",
    "test",
    "ci",
    "lint",
    "проверк",
    "проверь",
    "провер",
    "чек",
    "тест",
    "тестир",
    "линт",
    "интеграц",
    "пайплайн",
  ],
  ["build", "сборк", "собер", "билд"],
  ["run", "запуск", "запуст", "прогон", "выполн"],
  ["error", "ошибк", "падает", "сбой", "провал", "failed", "fail"],
  ["guard", "гейт", "защит", "гард", "allow", "разреш", "аллоу"],
  ["cache", "кэш", "кеш"],
  ["prompt", "промпт"],
  ["token", "токен"],
  ["context", "контекст"],
  ["session", "сесси", "сеанс"],
  ["memory", "памят"],
  ["notes", "заметк"],
  ["skill", "навык", "скилл"],
  ["install", "установ", "инсталл"],
  ["config", "конфиг", "настройк"],
  ["search", "поиск", "искать"],
  ["file", "файл"],
  ["path", "путь"],
  ["update", "обновл", "апдейт"],
  ["delete", "удал"],
];

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "this",
  "with",
  "please",
  "that",
  "from",
  "into",
  "это",
  "для",
  "как",
  "нужно",
  "надо",
  "мне",
  "про",
  "или",
  "при",
  "под",
  "над",
  "все",
  "всё",
  "ещё",
  "уже",
  "что",
  "чтобы",
  "если",
  "так",
]);

function sharedPrefix(left: string, right: string): number {
  let length = 0;
  while (length < left.length && length < right.length && left[length] === right[length])
    length += 1;
  return length;
}

/** Words plus the parts of dotted/underscored identifiers (verify.mjs -> verify, mjs). */
function tokenize(text: string): string[] {
  const tokens: string[] = [];
  for (const raw of text.toLowerCase().match(/[\p{L}\p{N}_][\p{L}\p{N}_.-]*/gu) ?? []) {
    const token = raw.replace(/^[._-]+|[._-]+$/g, "");
    if (token.length < 2) continue;
    tokens.push(token);
    if (/[._-]/.test(token))
      for (const part of token.split(/[._-]+/)) if (part.length >= 2) tokens.push(part);
  }
  return tokens;
}

function termAliases(term: string): readonly string[] {
  const aliases = new Set<string>([term]);
  for (const cluster of SYNONYM_CLUSTERS) {
    const related = cluster.some(
      (member) =>
        member === term ||
        (term.length >= 4 && member.length >= 4 && sharedPrefix(term, member) >= 4),
    );
    if (related) for (const member of cluster) aliases.add(member);
  }
  return [...aliases];
}

/**
 * The budget uses UTF-8 / 3 as an estimate; actual tokenization depends on the model. Matching
 * is token-based (not raw substring) so short words inside unrelated identifiers do not pull
 * notes in. Empty/noise queries select nothing instead of dumping every note.
 */
export function selectProjectNotes(
  notes: readonly ProjectNote[],
  query: string,
  budgetTokens = 512,
  detailed = false,
): ProjectNote[] {
  if (!Number.isSafeInteger(budgetTokens) || budgetTokens < 64 || budgetTokens > 2048)
    throw new Error("budget_tokens must be an integer from 64 to 2048.");
  const terms = [...new Set(tokenize(query))].filter(
    (term) => term.length >= 2 && !STOP_WORDS.has(term),
  );
  if (terms.length === 0) return [];
  const ranked = notes
    .map((note) => {
      const tokens = new Set(tokenize(`${note.id} ${note.tags.join(" ")} ${note.text}`));
      const score = terms.reduce((sum, term) => {
        let best = 0;
        for (const token of tokens) {
          if (token === term) best = Math.max(best, 3);
          // Russian inflections: "сайдбар" vs "сайдбаре" share the first five characters.
          else if (term.length >= 5 && token.length >= 5 && sharedPrefix(term, token) >= 5)
            best = Math.max(best, 2);
        }
        if (best > 0) return sum + best;
        for (const alias of termAliases(term)) {
          if (alias === term || alias.length < 3) continue;
          for (const token of tokens) {
            if (token === alias) best = Math.max(best, 1);
            else if (alias.length >= 5 && token.length >= 5 && sharedPrefix(alias, token) >= 5)
              best = Math.max(best, 1);
          }
        }
        return sum + best;
      }, 0);
      return { note, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || b.note.checkedAt.localeCompare(a.note.checkedAt));
  const selected: ProjectNote[] = [];
  const seenConflicts = new Set<string>();
  let bytes = 0;
  for (const { note } of ranked) {
    const conflictKey = conflictKeyOf(note);
    if (conflictKey !== undefined && seenConflicts.has(conflictKey)) continue;
    const size =
      Buffer.byteLength(detailed ? JSON.stringify(note) : renderProjectNote(note), "utf8") + 1;
    if (bytes + size > budgetTokens * 3) continue;
    selected.push(note);
    if (conflictKey !== undefined) seenConflicts.add(conflictKey);
    bytes += size;
    if (selected.length === 4) break;
  }
  return selected;
}

/**
 * Workspace-relative files a command mentions and that actually exist. Used to scope a
 * lesson's freshness to the script it talks about instead of the whole project.
 */
export async function referencedProjectPaths(
  root: string,
  commands: readonly string[],
): Promise<string[]> {
  const found: string[] = [];
  for (const command of commands) {
    for (const raw of command.match(/[^\s"'`]+/g) ?? []) {
      const token = raw.replace(/^["'`]|["'`]$/g, "");
      if (token.startsWith("-") || token.includes("://")) continue;
      if (!/[\\/]/.test(token) && !/\.[A-Za-z0-9]{1,8}$/.test(token)) continue;
      const resolved = resolve(root, token);
      const relativePath = relative(root, resolved);
      if (relativePath.startsWith("..") || isAbsolute(relativePath)) continue;
      try {
        const info = await stat(resolved);
        if (!info.isFile()) continue;
        const normalized = relativePath.replaceAll("\\", "/");
        if (!found.includes(normalized)) found.push(normalized);
        if (found.length >= 5) return found;
      } catch {
        // A path that does not exist cannot go stale; ignore it.
      }
    }
  }
  return found;
}
