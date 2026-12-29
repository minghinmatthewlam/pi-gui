/**
 * Detect a loop that the failure guards miss: the model searches for the same unique
 * literal again and again with different commands, never resolving it. Each lookup
 * "succeeds" (exit 0, "not found"), so a result-based streak resets every time and the
 * run can circle the same dead end for a long time (session 01a25608: one Unity GUID
 * searched through packages for ~30 minutes). Counting distinct variants of the same
 * search catches that shape without judging whether the model's premise is right.
 */

/** GUIDS and long hashes are unique enough to identify a search; short words are not. */
const LITERAL =
  /\b(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})\b/gi;

/** Only search-like shell commands count, so git history reads or builds stay unaffected. */
const SEARCH_COMMAND =
  /\b(?:Select-String|Get-ChildItem|Get-Content|Test-Path|Invoke-WebRequest|Invoke-RestMethod|grep|rg|findstr)\b/i;

const SEARCH_TOOLS = new Set(["grep", "find", "bash", "powershell"]);

/** A blocked repeat: the same literal or source already tried several different ways. */
export interface DeadEndHit {
  readonly literal: string;
  readonly attempts: number;
  readonly kind: "literal" | "intent";
}

/** Distinct commands containing the same literal before another variant is blocked. */
export const DEAD_END_LIMIT = 5;

/** Distinct variants of one URL source before another probe is blocked. */
const INTENT_LIMIT = 4;

/** Re-initializing a hand-written MCP bridge this many times is a loop, not setup. */
const BRIDGE_LIMIT = 6;

/** Literals with at least this many distinct attempts are reported as a dead end. */
export const DEAD_END_NOTICE_AT = 3;

const MAX_LITERALS = 128;

/**
 * Literals a call is searching for. `read`/`ls` are excluded on purpose: a hash in a path
 * is an address, not a search. Shell calls count only when they run a search command.
 */
export function searchLiterals(
  toolName: string,
  input: Record<string, unknown> | undefined,
): string[] {
  if (!SEARCH_TOOLS.has(toolName) || !input) return [];
  let text: string;
  if (toolName === "bash" || toolName === "powershell") {
    const command = input.command;
    if (typeof command !== "string" || !SEARCH_COMMAND.test(command)) return [];
    text = command;
  } else {
    const pattern = input.pattern ?? input.query;
    if (typeof pattern !== "string") return [];
    text = pattern;
  }
  const found = text.match(LITERAL) ?? [];
  return [...new Set(found.map((literal) => literal.toLowerCase()))].slice(0, 4);
}

const URL_PATTERN = /https?:\/\/[^\s"'`<>)]+/gi;

/**
 * Intent families that loop without repeating one literal: probing the same package or doc
 * source through many URL variants, and re-initializing a hand-written MCP bridge on every
 * call. Session 01a25608 spent minutes on both.
 */
export function searchIntents(
  toolName: string,
  input: Record<string, unknown> | undefined,
): string[] {
  if (!["bash", "powershell"].includes(toolName) || !input) return [];
  const command = input.command;
  if (typeof command !== "string") return [];
  const intents = new Set<string>();
  for (const url of command.match(URL_PATTERN) ?? []) {
    try {
      const parsed = new URL(url);
      const segments = parsed.pathname.split("/").filter(Boolean).slice(0, 2);
      intents.add(`url:${parsed.origin}/${segments.join("/")}`);
    } catch {
      // A malformed URL is not a durable family.
    }
  }
  if (
    /mcp_(?:call|flow)\.ps1/i.test(command) &&
    /-(?:Method|ToolName)\s+["']?initialize/i.test(command)
  )
    intents.add("bridge:initialize");
  const probe = listingProbeTarget(command);
  if (probe) intents.add(`probe:${probe}`);
  return [...intents].slice(0, 4);
}

/**
 * A directory listing under many flag/path spellings returns the same empty or small tree;
 * every variant "succeeds", so result-based guards never see a loop. Session 01a2a792 listed
 * an empty `art` directory ten times in fifteen minutes before the user aborted it.
 */
function listingProbeTarget(command: string): string | undefined {
  if (/\b(?:Select-String|findstr)\b/i.test(command)) return undefined;
  const listing = /\b(?:Get-ChildItem|gci)\b([^;|\r\n]*)/i.exec(command);
  if (!listing) return undefined;
  const args = listing[1] ?? "";
  if (/\s-(?:Recurse|Filter|Include)\b/i.test(args)) return undefined;
  const quoted = /["']([^"']+)["']/.exec(args);
  let target = quoted?.[1] ?? undefined;
  if (!target) {
    target = args
      .split(/\s+/)
      .map((token) => token.replace(/^["']|["']$/g, ""))
      .find((token) => /^(?:[A-Za-z]:)?[.\\/]/.test(token) && !token.startsWith("-"));
  }
  if (!target) return undefined;
  const segments = target
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment && segment !== "." && segment !== ".." && !/[*?]/.test(segment));
  const last = segments.at(-1)?.toLowerCase();
  return last ? last.slice(0, 60) : undefined;
}

export class DeadEndTracker {
  private readonly attempts = new Map<string, Set<string>>();
  private readonly intents = new Map<string, Set<string>>();

  /**
   * Records one call. A hit means this call repeats a search or source already tried
   * several different ways; it is blocked and not counted again, so repeated variants
   * stay blocked instead of inflating the count.
   */
  observe(
    signature: string,
    literals: readonly string[],
    intents: readonly string[] = [],
  ): DeadEndHit | undefined {
    for (const literal of literals) {
      const seen = this.attempts.get(literal);
      if (seen && seen.size >= DEAD_END_LIMIT)
        return { literal, attempts: seen.size, kind: "literal" };
    }
    for (const intent of intents) {
      const seen = this.intents.get(intent);
      const limit = intent.startsWith("bridge:") ? BRIDGE_LIMIT : INTENT_LIMIT;
      if (seen && seen.size >= limit)
        return { literal: intent, attempts: seen.size, kind: "intent" };
    }
    for (const literal of literals) {
      const seen = this.attempts.get(literal) ?? new Set<string>();
      if (seen.has(signature)) continue;
      seen.add(signature);
      this.attempts.set(literal, seen);
      if (this.attempts.size > MAX_LITERALS)
        this.attempts.delete(this.attempts.keys().next().value!);
    }
    for (const intent of intents) {
      const seen = this.intents.get(intent) ?? new Set<string>();
      if (seen.has(signature)) continue;
      seen.add(signature);
      this.intents.set(intent, seen);
      if (this.intents.size > MAX_LITERALS) this.intents.delete(this.intents.keys().next().value!);
    }
    return undefined;
  }

  /** Literals and sources worth reporting to the model after compaction. */
  snapshot(): DeadEndHit[] {
    return [
      ...[...this.attempts]
        .filter(([, seen]) => seen.size >= DEAD_END_NOTICE_AT)
        .map(([literal, seen]) => ({ literal, attempts: seen.size, kind: "literal" as const })),
      ...[...this.intents]
        .filter(([, seen]) => seen.size >= DEAD_END_NOTICE_AT)
        .map(([literal, seen]) => ({ literal, attempts: seen.size, kind: "intent" as const })),
    ];
  }

  reset(): void {
    this.attempts.clear();
    this.intents.clear();
  }
}

/** One short instruction: a negative result is a conclusion, not a reason to rephrase. */
export function deadEndReason(hit: DeadEndHit): string {
  if (hit.kind === "intent" && hit.literal.startsWith("probe:")) {
    const target = hit.literal.slice("probe:".length);
    return `The directory ${target} has been listed ${hit.attempts} different ways with the same tree; another listing is blocked. State what the listing already establishes (for example that it is empty), then act on that conclusion or ask_user. Do not relist it under another spelling.`;
  }
  if (hit.kind === "intent")
    return hit.literal === "bridge:initialize"
      ? `The MCP bridge was re-initialized ${hit.attempts} times in this run; another initialization is blocked. Use the configured MCP tools (mcp__<server>__<tool>) or ask_user to enable the server in Settings; do not keep rebuilding an HTTP/JSON-RPC bridge.`
      : `The same source ${hit.literal} has been probed ${hit.attempts} different ways with no new result; another probe is blocked. Stop varying URLs for this source: state what is already established, change to a different source, or call ask_user.`;
  return `Search for ${hit.literal} already ran ${hit.attempts} different ways with no new result; this variant is blocked. A negative result is a conclusion: state what it rules out, then switch to a different evidence source or method, or call ask_user. Do not rephrase this search.`;
}
