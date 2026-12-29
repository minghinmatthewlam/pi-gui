import { createReadStream, promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";

export interface DayUsage {
  tokens: number;
  byModel: Record<string, number>;
  /** Cache-weighted tokens per model; absent in legacy saved data. */
  weightedByModel?: Record<string, number>;
  /** Cache-read tokens per model; absent in legacy saved data. */
  cacheReadByModel?: Record<string, number>;
}

/** One saved chat: its usage per local day, dated by the entries that spent it. */
export interface SessionUsage {
  readonly id: string;
  readonly days: Record<string, DayUsage>;
  /** First and last usage time in ms; both 0 for a chat that spent nothing. */
  readonly startAt: number;
  readonly endAt: number;
}

interface UsageCounts {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

interface SessionEntry {
  type?: string;
  id?: unknown;
  timestamp?: string;
  cwd?: unknown;
  usage?: UsageCounts;
  message?: { role?: string; timestamp?: number; model?: string; usage?: UsageCounts };
}

/** Automated checks run in the OS temp folder; a chat opened there is not the user's work. */
function inTempFolder(cwd: unknown): boolean {
  if (typeof cwd !== "string" || !cwd) return false;
  const fold = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
  const temp = fold(resolve(tmpdir()));
  const start = temp.endsWith(sep) ? temp : temp + sep;
  const folder = fold(resolve(cwd));
  return folder.startsWith(start);
}

/** Pi saves chats as `sessions/<folder>/<id>.jsonl`; a missing folder means no chats. */
export async function listSessionFiles(sessionsRoot: string): Promise<string[]> {
  let folders;
  try {
    folders = await fs.readdir(sessionsRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const folder of folders) {
    if (!folder.isDirectory()) continue;
    const dir = join(sessionsRoot, folder.name);
    try {
      for (const name of await fs.readdir(dir))
        if (name.endsWith(".jsonl")) files.push(join(dir, name));
    } catch {
      // A folder removed while listing contributes nothing.
    }
  }
  return files;
}

// Tool results and cards hold most of a session's bytes; only lines with usage are parsed.
const USAGE_LINE = /"usage"\s*:\s*\{/;

/**
 * Reads one session file and reduces it to usage per local day, the way
 * examples/desktop-extensions/usage does. Returns undefined when the file is not a session
 * or cannot be read whole right now, so the caller can try again later.
 */
export async function readSessionUsage(path: string): Promise<SessionUsage | undefined> {
  const usage = { id: "", days: {} as Record<string, DayUsage>, startAt: 0, endAt: 0 };
  let headerChecked = false;
  let model = "unknown";
  try {
    const lines = createInterface({
      input: createReadStream(path, { encoding: "utf8" }),
      crlfDelay: Infinity,
    });
    for await (const line of lines) {
      if (!line.trim()) continue;
      if (!headerChecked) {
        const header = parse(line);
        if (header?.type !== "session") return undefined;
        usage.id = typeof header.id === "string" ? header.id : basename(path, ".jsonl");
        if (inTempFolder(header.cwd)) return usage;
        headerChecked = true;
      }
      if (!USAGE_LINE.test(line)) continue;
      const entry = parse(line);
      // A line still being written does not parse; the next sync reads the file again.
      if (!entry) continue;
      const entryTime = Date.parse(entry.timestamp ?? "");
      if (entry.type === "message") {
        const message = entry.message;
        if (!message?.usage) continue;
        const time = typeof message.timestamp === "number" ? message.timestamp : entryTime;
        if (message.role === "assistant") {
          // Compaction and summary requests name no model; the chat's last one spent them.
          if (message.model) model = message.model;
          add(usage, time, message.usage, model);
        } else if (message.role === "toolResult") add(usage, time, message.usage, model);
      } else if (
        entry.type === "usage" ||
        entry.type === "compaction" ||
        entry.type === "branch_summary"
      ) {
        if (entry.usage) add(usage, entryTime, entry.usage, model);
      }
    }
  } catch {
    return undefined;
  }
  return headerChecked ? usage : undefined;
}

function parse(line: string): SessionEntry | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return value && typeof value === "object" ? (value as SessionEntry) : undefined;
  } catch {
    return undefined;
  }
}

const CACHE_READ_WEIGHT = 0.2;
const OUTPUT_WEIGHT = 4;

function add(
  usage: { days: Record<string, DayUsage>; startAt: number; endAt: number },
  time: number,
  counts: UsageCounts,
  model: string,
) {
  const input = counts.input ?? 0;
  const output = counts.output ?? 0;
  const cacheRead = counts.cacheRead ?? 0;
  const cacheWrite = counts.cacheWrite ?? 0;
  const tokens = input + output + cacheRead + cacheWrite;
  if (!Number.isFinite(time) || !Number.isFinite(tokens) || tokens <= 0) return;
  const weighted = input + cacheWrite + cacheRead * CACHE_READ_WEIGHT + output * OUTPUT_WEIGHT;
  const key = localDateKey(time);
  const day = (usage.days[key] ??= {
    tokens: 0,
    byModel: {},
    weightedByModel: {},
    cacheReadByModel: {},
  });
  day.tokens += tokens;
  day.byModel[model] = (day.byModel[model] ?? 0) + tokens;
  day.weightedByModel ??= {};
  day.weightedByModel[model] = (day.weightedByModel[model] ?? 0) + weighted;
  day.cacheReadByModel ??= {};
  day.cacheReadByModel[model] = (day.cacheReadByModel[model] ?? 0) + cacheRead;
  usage.startAt = usage.startAt ? Math.min(usage.startAt, time) : time;
  usage.endAt = Math.max(usage.endAt, time);
}

/** Local calendar day as `YYYY-MM-DD`; usage belongs to the day the user saw it happen. */
export function localDateKey(timestamp: number): string {
  const d = new Date(timestamp);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
