import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface SkillUsageRecord {
  count: number;
  lastUsedAt: string;
}

export interface SkillUsageFile {
  version: 1;
  skills: Record<string, SkillUsageRecord>;
}

export interface SkillUsageTracker {
  recordUse(skill: string): void;
  snapshot(): SkillUsageFile;
}

/**
 * Sidecar counters for skill slash-command usage (future-ideas #11). Deliberately
 * minimal — per-skill invocation count and recency in one JSON file; usefulness
 * signals need a user-facing feedback path and stay out until one exists. A
 * corrupt sidecar resets instead of failing sends.
 */
export function createSkillUsageTracker(filePath: string): SkillUsageTracker {
  let cache: SkillUsageFile | undefined;
  const load = (): SkillUsageFile => {
    if (cache) return cache;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(filePath, "utf8"));
    } catch {
      cache = { version: 1, skills: {} };
      return cache;
    }
    const skills: Record<string, SkillUsageRecord> = {};
    const raw =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as { skills?: unknown }).skills
        : undefined;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
        if (
          value &&
          typeof value === "object" &&
          typeof (value as SkillUsageRecord).count === "number" &&
          typeof (value as SkillUsageRecord).lastUsedAt === "string"
        ) {
          skills[name] = {
            count: (value as SkillUsageRecord).count,
            lastUsedAt: (value as SkillUsageRecord).lastUsedAt,
          };
        }
      }
    }
    cache = { version: 1, skills };
    return cache;
  };
  const persist = (file: SkillUsageFile) => {
    try {
      mkdirSync(dirname(filePath), { recursive: true });
      const tmp = `${filePath}.tmp`;
      writeFileSync(tmp, JSON.stringify(file, null, 2), "utf8");
      renameSync(tmp, filePath);
    } catch (error) {
      console.warn("[pi-sdk-driver] could not persist skill usage:", error);
    }
  };
  return {
    recordUse(skill: string) {
      const name = skill.trim();
      if (!name) return;
      const file = load();
      const previous = file.skills[name];
      file.skills[name] = {
        count: (previous?.count ?? 0) + 1,
        lastUsedAt: new Date().toISOString(),
      };
      cache = file;
      persist(file);
    },
    snapshot() {
      return load();
    },
  };
}
