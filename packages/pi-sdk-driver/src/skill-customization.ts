import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { writeJsonFileAtomic } from "@pi-gui/catalogs/node/atomic-write";
import type {
  RuntimeSkillExposure,
  RuntimeSkillSetRecord,
} from "@pi-gui/session-driver/runtime-types";

export const GENERAL_SKILL_SET_ID = "general";
export const GENERAL_SKILL_SET_NAME = "General";
export const DEFAULT_SKILL_SET_MODE: RuntimeSkillExposure = "catalog";

export interface SkillAssignment {
  readonly set?: string;
  readonly exposure?: RuntimeSkillExposure;
}

interface StoredSkillSet {
  readonly id: string;
  readonly name: string;
  readonly mode: RuntimeSkillExposure;
  readonly builtin?: boolean;
}

interface SkillCustomizationFile {
  readonly version: 1;
  readonly sets: readonly StoredSkillSet[];
  readonly assignments: Readonly<Record<string, SkillAssignment>>;
}

export interface EffectiveSkillExposure {
  readonly exposure: RuntimeSkillExposure;
  readonly exposureOverride?: RuntimeSkillExposure;
  readonly setId: string;
  readonly setMode: RuntimeSkillExposure;
  readonly set: RuntimeSkillSetRecord;
}

const MAX_SET_NAME_LENGTH = 64;

export function isSkillExposure(value: unknown): value is RuntimeSkillExposure {
  return value === "catalog" || value === "deferred" || value === "off";
}

/** Stable key for the user's per-skill choices across path separator/case differences. */
export function normalizeSkillKey(filePath: string): string {
  const absolute = resolve(filePath).replace(/\\/g, "/");
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

/**
 * Approximate system-prompt cost of one skill block in `<available_skills>`.
 * The same format is built by pi's formatSkillsForPrompt; 4 chars/token is the
 * deliberate conservative average used across the driver's UI estimates.
 */
export function estimateCatalogTokens(skill: {
  readonly name: string;
  readonly description: string;
  readonly filePath: string;
}): number {
  const escaped = (value: string) =>
    value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  const chars =
    97 +
    escaped(skill.name).length +
    escaped(skill.description).length +
    escaped(skill.filePath).length;
  return Math.max(1, Math.ceil(chars / 4));
}

function emptyFile(): SkillCustomizationFile {
  return {
    version: 1,
    sets: [
      {
        id: GENERAL_SKILL_SET_ID,
        name: GENERAL_SKILL_SET_NAME,
        mode: DEFAULT_SKILL_SET_MODE,
        builtin: true,
      },
    ],
    assignments: {},
  };
}

function normalizeSetName(name: string): string {
  const trimmed = String(name ?? "").trim();
  if (!trimmed) throw new Error("Skill set name is required.");
  if (trimmed.length > MAX_SET_NAME_LENGTH) {
    throw new Error(`Skill set name must be at most ${MAX_SET_NAME_LENGTH} characters.`);
  }
  if (/[\u0000-\u001f]/.test(trimmed)) {
    throw new Error("Skill set name contains invalid characters.");
  }
  return trimmed;
}

function sanitizeFile(raw: unknown): SkillCustomizationFile {
  const fallback = emptyFile();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
  const record = raw as { sets?: unknown; assignments?: unknown };
  const sets: StoredSkillSet[] = [];
  let generalMode: RuntimeSkillExposure = DEFAULT_SKILL_SET_MODE;
  const seenIds = new Set<string>();
  const seenNames = new Set<string>([GENERAL_SKILL_SET_NAME.toLowerCase()]);
  if (Array.isArray(record.sets)) {
    for (const entry of record.sets) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const rawSet = entry as { id?: unknown; name?: unknown; mode?: unknown; builtin?: unknown };
      const id = typeof rawSet.id === "string" ? rawSet.id.trim() : "";
      if (id === GENERAL_SKILL_SET_ID) {
        if (isSkillExposure(rawSet.mode)) generalMode = rawSet.mode;
        continue;
      }
      if (!id || seenIds.has(id)) continue;
      if (!isSkillExposure(rawSet.mode)) continue;
      let name: string;
      try {
        name = normalizeSetName(typeof rawSet.name === "string" ? rawSet.name : "");
      } catch {
        continue;
      }
      if (seenNames.has(name.toLowerCase())) continue;
      seenNames.add(name.toLowerCase());
      seenIds.add(id);
      sets.push({ id, name, mode: rawSet.mode });
    }
  }
  const validIds = new Set([GENERAL_SKILL_SET_ID, ...sets.map((set) => set.id)]);
  const assignments: Record<string, SkillAssignment> = {};
  if (
    record.assignments &&
    typeof record.assignments === "object" &&
    !Array.isArray(record.assignments)
  ) {
    for (const [key, value] of Object.entries(record.assignments as Record<string, unknown>)) {
      if (!key.trim() || !value || typeof value !== "object" || Array.isArray(value)) continue;
      const rawAssignment = value as { set?: unknown; exposure?: unknown };
      const setId =
        typeof rawAssignment.set === "string" && validIds.has(rawAssignment.set)
          ? rawAssignment.set
          : undefined;
      const exposure = isSkillExposure(rawAssignment.exposure) ? rawAssignment.exposure : undefined;
      if (!setId && !exposure) continue;
      assignments[key] = {
        ...(setId && setId !== GENERAL_SKILL_SET_ID ? { set: setId } : {}),
        ...(exposure ? { exposure } : {}),
      };
    }
  }
  return {
    version: 1,
    sets: [
      {
        id: GENERAL_SKILL_SET_ID,
        name: GENERAL_SKILL_SET_NAME,
        mode: generalMode,
        builtin: true,
      },
      ...sets,
    ],
    assignments,
  };
}

/**
 * Persistent per-skill model exposure and user-defined skill sets. One store is shared by
 * the runtime snapshot and every session in this process, so a toggle reaches the next
 * model request without a restart. Reads are synchronous for session setup; writes are
 * atomic and serialized through the returned promise.
 */
export class SkillCustomizationStore {
  private readonly filePath: string | undefined;
  private data: SkillCustomizationFile;
  private pendingWrite: Promise<void> = Promise.resolve();

  constructor(filePath?: string) {
    this.filePath = filePath ? resolve(filePath) : undefined;
    this.data = this.readSync();
  }

  private readSync(): SkillCustomizationFile {
    if (!this.filePath) return emptyFile();
    try {
      return sanitizeFile(JSON.parse(readFileSync(this.filePath, "utf8")));
    } catch {
      return emptyFile();
    }
  }

  snapshot(): {
    readonly sets: readonly RuntimeSkillSetRecord[];
    readonly assignments: Readonly<Record<string, SkillAssignment>>;
  } {
    return {
      sets: this.data.sets.map((set) => ({ ...set })),
      assignments: Object.fromEntries(
        Object.entries(this.data.assignments).map(([key, value]) => [key, { ...value }]),
      ),
    };
  }

  sets(): readonly RuntimeSkillSetRecord[] {
    return this.data.sets.map((set) => ({ ...set }));
  }

  private setById(setId: string): StoredSkillSet | undefined {
    return this.data.sets.find((set) => set.id === setId);
  }

  effectiveExposure(filePath: string, disableModelInvocation = false): EffectiveSkillExposure {
    const assignment = this.data.assignments[normalizeSkillKey(filePath)];
    const setId =
      assignment?.set && this.setById(assignment.set) ? assignment.set : GENERAL_SKILL_SET_ID;
    const set = this.setById(setId) ?? this.data.sets[0]!;
    const setMode = set.mode;
    const exposure = assignment?.exposure ?? (disableModelInvocation ? "off" : setMode);
    return {
      exposure,
      ...(assignment?.exposure ? { exposureOverride: assignment.exposure } : {}),
      setId,
      setMode,
      set: {
        id: set.id,
        name: set.name,
        mode: set.mode,
        ...(set.builtin ? { builtin: true } : {}),
      },
    };
  }

  /**
   * Runs one read-modify-write against the latest in-memory state, serialized with all other
   * mutations. A change that returns undefined is a no-op; a thrown error leaves state untouched.
   */
  private async mutate(
    change: (current: SkillCustomizationFile) => SkillCustomizationFile | undefined,
  ): Promise<void> {
    const run = this.pendingWrite
      .catch(() => undefined)
      .then(async () => {
        const next = change(this.data);
        if (!next) return;
        if (this.filePath) {
          await writeJsonFileAtomic(this.filePath, {
            version: next.version,
            sets: next.sets,
            assignments: next.assignments,
          });
        }
        this.data = next;
      });
    this.pendingWrite = run;
    await run;
  }

  async setExposure(filePath: string, exposure: RuntimeSkillExposure | null): Promise<void> {
    if (exposure !== null && !isSkillExposure(exposure)) {
      throw new Error(`Invalid skill exposure: ${String(exposure)}`);
    }
    const key = normalizeSkillKey(filePath);
    await this.mutate((currentState) => {
      const current = currentState.assignments[key];
      const nextAssignment: SkillAssignment = {
        ...(current?.set && current.set !== GENERAL_SKILL_SET_ID ? { set: current.set } : {}),
        ...(exposure ? { exposure } : {}),
      };
      if (
        (current?.set ?? undefined) === nextAssignment.set &&
        (current?.exposure ?? undefined) === nextAssignment.exposure
      ) {
        return undefined;
      }
      const assignments = { ...currentState.assignments };
      if (nextAssignment.set || nextAssignment.exposure) assignments[key] = nextAssignment;
      else delete assignments[key];
      return { ...currentState, assignments };
    });
  }

  async setMembership(filePath: string, setId: string): Promise<void> {
    const key = normalizeSkillKey(filePath);
    await this.mutate((currentState) => {
      if (!currentState.sets.some((set) => set.id === setId)) {
        throw new Error(`Unknown skill set: ${setId}`);
      }
      const current = currentState.assignments[key];
      const nextAssignment: SkillAssignment = {
        ...(setId !== GENERAL_SKILL_SET_ID ? { set: setId } : {}),
        ...(current?.exposure ? { exposure: current.exposure } : {}),
      };
      if ((current?.set ?? GENERAL_SKILL_SET_ID) === setId) return undefined;
      const assignments = { ...currentState.assignments };
      if (nextAssignment.set || nextAssignment.exposure) assignments[key] = nextAssignment;
      else delete assignments[key];
      return { ...currentState, assignments };
    });
  }

  async createSet(name: string, mode: RuntimeSkillExposure): Promise<string> {
    if (!isSkillExposure(mode)) throw new Error(`Invalid skill set mode: ${String(mode)}`);
    const normalized = normalizeSetName(name);
    const id = randomUUID();
    await this.mutate((currentState) => {
      if (currentState.sets.some((set) => set.name.toLowerCase() === normalized.toLowerCase())) {
        throw new Error(`A skill set named "${normalized}" already exists.`);
      }
      return {
        ...currentState,
        sets: [...currentState.sets, { id, name: normalized, mode }],
      };
    });
    return id;
  }

  async updateSet(
    setId: string,
    patch: { readonly name?: string; readonly mode?: RuntimeSkillExposure },
  ): Promise<void> {
    await this.mutate((currentState) => {
      const set = currentState.sets.find((candidate) => candidate.id === setId);
      if (!set) throw new Error(`Unknown skill set: ${setId}`);
      let name = set.name;
      if (patch.name !== undefined) {
        if (set.builtin) throw new Error("The general skill set cannot be renamed.");
        name = normalizeSetName(patch.name);
        if (
          currentState.sets.some(
            (candidate) =>
              candidate.id !== setId && candidate.name.toLowerCase() === name.toLowerCase(),
          )
        ) {
          throw new Error(`A skill set named "${name}" already exists.`);
        }
      }
      let mode = set.mode;
      if (patch.mode !== undefined) {
        if (!isSkillExposure(patch.mode)) {
          throw new Error(`Invalid skill set mode: ${String(patch.mode)}`);
        }
        mode = patch.mode;
      }
      if (name === set.name && mode === set.mode) return undefined;
      return {
        ...currentState,
        sets: currentState.sets.map((candidate) =>
          candidate.id === setId ? { ...candidate, name, mode } : candidate,
        ),
      };
    });
  }

  async deleteSet(setId: string): Promise<void> {
    await this.mutate((currentState) => {
      const set = currentState.sets.find((candidate) => candidate.id === setId);
      if (!set) throw new Error(`Unknown skill set: ${setId}`);
      if (set.builtin) throw new Error("The general skill set cannot be deleted.");
      const assignments: Record<string, SkillAssignment> = {};
      for (const [key, assignment] of Object.entries(currentState.assignments)) {
        const next: SkillAssignment = {
          ...(assignment.set === setId ? {} : assignment.set ? { set: assignment.set } : {}),
          ...(assignment.exposure ? { exposure: assignment.exposure } : {}),
        };
        if (next.set || next.exposure) assignments[key] = next;
      }
      return {
        ...currentState,
        sets: currentState.sets.filter((candidate) => candidate.id !== setId),
        assignments,
      };
    });
  }
}
