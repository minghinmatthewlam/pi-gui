import type { AgentSession, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type {
  SessionPlanLimit,
  SessionPlanLimits,
  SessionPromptCache,
  SessionTokenCounts,
  SessionUsageSnapshot,
} from "@pi-gui/session-driver";

/**
 * Reads context, cache and usage from pi at a turn boundary. pi owns every
 * number here; this only reshapes it for the desktop contract.
 */
export function readSessionUsage(
  session: AgentSession,
  planLimits: SessionPlanLimits | undefined,
): SessionUsageSnapshot | undefined {
  const model = session.model;
  if (!model) return undefined;

  const stats = session.getSessionStats();
  const contextUsage = stats.contextUsage;
  const compaction = session.settingsManager.getCompactionSettings(model);
  const branch = session.sessionManager.getBranch();

  return {
    ...(contextUsage
      ? {
          context: {
            tokens: contextUsage.tokens,
            contextWindow: contextUsage.contextWindow,
            ...(compaction.enabled && contextUsage.contextWindow > compaction.reserveTokens
              ? { compactAtTokens: contextUsage.contextWindow - compaction.reserveTokens }
              : {}),
          },
        }
      : {}),
    ...withLastTurn(latestAssistantUsage(branch)),
    ...withLastTurnCost(latestAssistantUsage(branch)),
    cache: promptCache(session, model, branch),
    totals: {
      input: stats.tokens.input,
      output: stats.tokens.output,
      cacheRead: stats.tokens.cacheRead,
      cacheWrite: stats.tokens.cacheWrite,
      cost: stats.cost,
    },
    // Kimi Coding is subscription-backed despite API-key auth; pi's footer special-cases it too.
    subscription:
      model.provider === "kimi-coding" || session.modelRuntime.isUsingSubscription(model.provider),
    ...(planLimits && planLimits.provider === model.provider ? { planLimits } : {}),
  };
}

type BranchEntry = ReturnType<AgentSession["sessionManager"]["getBranch"]>[number];
type SessionModel = NonNullable<AgentSession["model"]>;

interface AssistantUsage {
  readonly counts: SessionTokenCounts;
  readonly cost: number;
  readonly provider: string;
  readonly model: string;
  /** When the request started, which is when the provider last touched its cache entry. */
  readonly requestedAtMs: number;
}

function withLastTurn(usage: AssistantUsage | undefined): { lastTurn?: SessionTokenCounts } {
  return usage ? { lastTurn: usage.counts } : {};
}

/** The price of one reply, so a run's cost is visible per call and not only as a session total. */
function withLastTurnCost(usage: AssistantUsage | undefined): { lastTurnCost?: number } {
  return usage && usage.cost > 0 ? { lastTurnCost: usage.cost } : {};
}

function latestAssistantUsage(branch: readonly BranchEntry[]): AssistantUsage | undefined {
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index];
    if (entry?.type !== "message" || entry.message.role !== "assistant") continue;
    const message = entry.message;
    if (message.stopReason === "aborted" || message.stopReason === "error") continue;
    const { input, output, cacheRead, cacheWrite } = message.usage;
    if (input + output + cacheRead + cacheWrite === 0) continue;
    return {
      counts: { input, output, cacheRead, cacheWrite },
      cost: message.usage.cost?.total ?? 0,
      provider: message.provider,
      model: message.model,
      requestedAtMs: message.timestamp,
    };
  }
  return undefined;
}

function promptCache(
  session: AgentSession,
  model: SessionModel,
  branch: readonly BranchEntry[],
): SessionPromptCache {
  const warming = session.cacheWarmingStatus;
  const nextRefreshAt =
    warming?.state === "scheduled" && warming.nextWarmAt !== undefined
      ? new Date(warming.nextWarmAt).toISOString()
      : undefined;
  const ttlMs = promptCacheTtlMs(model);
  const touchedAtMs = latestCacheTouchMs(model, branch);
  // A fresh session says only "waiting for first request"; that carries no decision, so keep
  // the snapshot empty until warming is scheduled, running, or stopped for a real reason.
  const warmingState = describeWarming(warming);
  return {
    ...(ttlMs !== undefined ? { lifetimeSeconds: ttlMs / 1000 } : {}),
    ...(ttlMs !== undefined && touchedAtMs !== undefined
      ? { expiresAt: new Date(touchedAtMs + ttlMs).toISOString() }
      : {}),
    ...(nextRefreshAt ? { nextRefreshAt } : {}),
    ...(warmingState ? { warming: warmingState } : {}),
  };
}

/**
 * Mirrors pi's `getPromptCacheTtlMs`, which pi does not export. AgentSession
 * never sets `cacheRetention`, so the tier comes from `PI_CACHE_RETENTION`.
 */
function describeWarming(
  warming: AgentSession["cacheWarmingStatus"],
): SessionUsageSnapshot["cache"]["warming"] {
  if (!warming) return undefined;
  const reason = warming.reason;
  if (
    warming.state === "inactive" &&
    (reason === undefined || reason === WAITING_FOR_FIRST_REQUEST)
  )
    return undefined;
  return { state: warming.state, ...(reason ? { reason } : {}) };
}

const WAITING_FOR_FIRST_REQUEST = "waiting for first request";

function promptCacheTtlMs(model: SessionModel): number | undefined {
  const retention = process.env.PI_CACHE_RETENTION === "long" ? "long" : "short";
  const seconds = model.promptCache?.[retention];
  return seconds === undefined ? undefined : seconds * 1000;
}

/**
 * Latest request that touched the current model's cache entry: its last reply,
 * or a cache-warming refresh after it. Another model's requests do not count.
 */
function latestCacheTouchMs(
  model: SessionModel,
  branch: readonly BranchEntry[],
): number | undefined {
  const reply = latestAssistantUsage(branch);
  if (!reply || reply.provider !== model.provider || reply.model !== model.id) return undefined;
  let latest = reply.requestedAtMs;
  for (const entry of branch) {
    if (entry.type !== "usage" || entry.kind !== "cache_warm") continue;
    if (entry.provider !== model.provider) continue;
    const at = Date.parse(entry.timestamp);
    if (Number.isFinite(at) && at > latest) latest = at;
  }
  return latest;
}

/**
 * Captures plan-limit headers from provider responses. pi fires
 * `after_provider_response` only on HTTP transports; Codex over WebSocket
 * (pi's default) never reports them.
 */
export function createPlanLimitsExtension(options: {
  readonly onPlanLimits: (limits: SessionPlanLimits) => void;
}): ExtensionFactory {
  return (pi) => {
    pi.on("after_provider_response", (event, context) => {
      const provider = context.model?.provider;
      if (!provider || event.status < 200 || event.status >= 300) return;
      const limits = parsePlanLimitHeaders(event.headers);
      if (limits.length === 0) return;
      options.onPlanLimits({ provider, limits, reportedAt: new Date().toISOString() });
    });
  };
}

export function parsePlanLimitHeaders(
  rawHeaders: Readonly<Record<string, string>>,
  nowMs = Date.now(),
): SessionPlanLimit[] {
  const headers = new Map(
    Object.entries(rawHeaders).map(([name, value]) => [name.toLowerCase(), value]),
  );
  const number = (name: string): number | undefined => {
    const raw = headers.get(name);
    if (raw === undefined || raw.trim() === "") return undefined;
    const value = Number(raw);
    return Number.isFinite(value) ? value : undefined;
  };
  const epochSeconds = (name: string): string | undefined => {
    const value = number(name);
    return value !== undefined && value > 0 ? new Date(value * 1000).toISOString() : undefined;
  };

  const limits: SessionPlanLimit[] = [];

  // ChatGPT subscription (Codex): verified against a live response on 2026-09-24.
  for (const slot of ["primary", "secondary"] as const) {
    const windowMinutes = number(`x-codex-${slot}-window-minutes`);
    const usedPercent = number(`x-codex-${slot}-used-percent`);
    if (!windowMinutes || usedPercent === undefined) continue;
    const resetAfter = number(`x-codex-${slot}-reset-after-seconds`);
    const resetsAt =
      epochSeconds(`x-codex-${slot}-reset-at`) ??
      (resetAfter ? new Date(nowMs + resetAfter * 1000).toISOString() : undefined);
    limits.push({ windowMinutes, usedPercent, ...(resetsAt ? { resetsAt } : {}) });
  }

  // Claude subscription unified limits: utilization is a 0-1 fraction.
  // Not yet checked against a live response.
  for (const [slot, windowMinutes] of [
    ["5h", 5 * 60],
    ["7d", 7 * 24 * 60],
  ] as const) {
    const utilization = number(`anthropic-ratelimit-unified-${slot}-utilization`);
    if (utilization === undefined) continue;
    const resetsAt = epochSeconds(`anthropic-ratelimit-unified-${slot}-reset`);
    limits.push({
      windowMinutes,
      usedPercent: utilization * 100,
      ...(resetsAt ? { resetsAt } : {}),
    });
  }

  return limits;
}
