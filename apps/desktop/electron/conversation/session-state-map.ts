import { randomUUID } from "node:crypto";
import type {
  ExtensionFlagValues,
  SessionConfig,
  SessionRetryStatus,
  SessionRunOutcome,
  SessionSnapshot,
  SessionUsageSnapshot,
} from "@pi-gui/session-driver";
import {
  createEmptyExtensionUiState as createBaseExtensionUiState,
  type ExtensionUiState,
} from "@pi-gui/pi-sdk-driver";
import type { RuntimeCommandRecord } from "@pi-gui/session-driver/runtime-types";
import type {
  ComposerAttachment,
  QueuedComposerMessage,
  SessionExtensionDialogRecord,
  SessionExtensionNoticeRecord,
  SessionExtensionUiStateRecord,
  TranscriptMessage,
} from "../../contracts/desktop-state";
import type { RunMetrics } from "./app-store-timeline";

export interface MutableSessionExtensionUiState extends ExtensionUiState {
  readonly instanceId: string;
  pendingDialogs: SessionExtensionDialogRecord[];
  notices: SessionExtensionNoticeRecord[];
}

export interface PendingAutoTitle {
  readonly requestToken: string;
  readonly cancel: () => void;
}

export interface PendingComposerSuggestion {
  readonly requestToken: string;
  readonly cancel: () => void;
}

/**
 * Consolidates all per-session Maps (and one Set) that DesktopAppStore
 * maintains for runtime session state.  Having them in a single class
 * makes pruning and deletion consistent — every map is cleaned in one
 * place instead of manually repeating the list across call sites.
 */
export class SessionStateMap {
  readonly transcriptCache = new Map<string, readonly TranscriptMessage[]>();
  readonly transcriptAccessAtBySession = new Map<string, number>();
  readonly composerDraftsBySession = new Map<string, string>();
  readonly composerAttachmentsBySession = new Map<string, ComposerAttachment[]>();
  readonly queuedComposerMessagesBySession = new Map<string, QueuedComposerMessage[]>();
  /** Steer messages shown optimistically before pi confirms their start (or Stop drops them). */
  readonly optimisticQueuedComposerMessagesBySession = new Map<string, QueuedComposerMessage[]>();
  readonly sessionConfigBySession = new Map<string, SessionConfig>();
  readonly lastViewedAtBySession = new Map<string, string>();
  readonly lastInteractedAtBySession = new Map<string, string>();
  readonly pinnedAtBySession = new Map<string, string>();
  /** Flag values each thread's pi session started with; re-applied when it reopens. */
  readonly extensionFlagsBySession = new Map<string, ExtensionFlagValues>();
  pinnedSessionOrder: string[] = [];
  readonly sessionErrorsBySession = new Map<string, string>();
  readonly sessionSubscriptions = new Map<string, () => void>();
  readonly activeAssistantMessageBySession = new Map<string, string>();
  readonly pendingAssistantMessageBySession = new Map<string, string>();
  readonly runningSinceBySession = new Map<string, string>();
  readonly runMetricsBySession = new Map<string, RunMetrics>();
  readonly sessionCommandsBySession = new Map<string, RuntimeCommandRecord[]>();
  readonly sessionUsageBySession = new Map<string, SessionUsageSnapshot>();
  /** One contextual next-step ghost hint per session; ephemeral, never persisted. */
  readonly composerSuggestionBySession = new Map<string, string>();
  readonly pendingComposerSuggestionBySession = new Map<string, PendingComposerSuggestion>();
  /** The driver's lastRunOutcome from the newest snapshot seen for each session. */
  readonly lastRunOutcomeBySession = new Map<string, SessionRunOutcome>();
  readonly activityPhaseBySession = new Map<
    string,
    NonNullable<SessionSnapshot["activityPhase"]>
  >();
  readonly retryBySession = new Map<string, SessionRetryStatus>();
  readonly extensionUiBySession = new Map<string, MutableSessionExtensionUiState>();
  readonly pendingAutoTitleBySession = new Map<string, PendingAutoTitle>();
  readonly loadedTranscriptKeys = new Set<string>();

  /**
   * Remove all per-session state for keys that are no longer active. Pruning is
   * authoritative against `activeKeys`: it sweeps every map/set, not just the
   * ones with a live subscription. A session closed before its workspace is
   * removed drops its subscription first, so keying off subscriptions alone
   * leaked its transcript cache (and other caches) forever.
   * Calls the unsubscribe callback for any stale subscription before deleting it.
   */
  prune(activeKeys: Set<string>): boolean {
    const persistedUiChanged = this.prunePersistedUiState(activeKeys);
    for (const key of this.allSessionKeys()) {
      if (!activeKeys.has(key)) {
        this.sessionSubscriptions.get(key)?.();
        this.deleteSession(key);
      }
    }
    return persistedUiChanged;
  }

  /** Union of keys across every per-session map and set. */
  private allSessionKeys(): Set<string> {
    const keys = new Set<string>();
    const maps: ReadonlyArray<ReadonlyMap<string, unknown>> = [
      this.transcriptCache,
      this.composerDraftsBySession,
      this.composerAttachmentsBySession,
      this.queuedComposerMessagesBySession,
      this.optimisticQueuedComposerMessagesBySession,
      this.sessionConfigBySession,
      this.lastViewedAtBySession,
      this.lastInteractedAtBySession,
      this.pinnedAtBySession,
      this.extensionFlagsBySession,
      this.sessionErrorsBySession,
      this.sessionSubscriptions,
      this.activeAssistantMessageBySession,
      this.pendingAssistantMessageBySession,
      this.runningSinceBySession,
      this.runMetricsBySession,
      this.sessionCommandsBySession,
      this.sessionUsageBySession,
      this.composerSuggestionBySession,
      this.pendingComposerSuggestionBySession,
      this.lastRunOutcomeBySession,
      this.activityPhaseBySession,
      this.retryBySession,
      this.extensionUiBySession,
      this.pendingAutoTitleBySession,
    ];
    for (const map of maps) {
      for (const key of map.keys()) {
        keys.add(key);
      }
    }
    for (const key of this.loadedTranscriptKeys) {
      keys.add(key);
    }
    for (const key of this.pinnedSessionOrder) {
      keys.add(key);
    }
    return keys;
  }

  /** Remove persisted UI entries for sessions that are no longer in the catalog. */
  prunePersistedUiState(activeKeys: Set<string>): boolean {
    let changed = false;
    for (const map of [
      this.composerDraftsBySession,
      this.lastViewedAtBySession,
      this.lastInteractedAtBySession,
      this.pinnedAtBySession,
      this.extensionFlagsBySession,
    ]) {
      for (const key of map.keys()) {
        if (!activeKeys.has(key)) {
          map.delete(key);
          changed = true;
        }
      }
    }
    const nextPinnedOrder = this.pinnedSessionOrder.filter((key) => activeKeys.has(key));
    if (nextPinnedOrder.length !== this.pinnedSessionOrder.length) {
      this.pinnedSessionOrder = nextPinnedOrder;
      changed = true;
    }
    return changed;
  }

  /** Remove all state for a single session key. */
  deleteSession(key: string): void {
    const pendingAutoTitle = this.pendingAutoTitleBySession.get(key);
    this.sessionSubscriptions.delete(key);
    this.activeAssistantMessageBySession.delete(key);
    this.pendingAssistantMessageBySession.delete(key);
    this.runningSinceBySession.delete(key);
    this.runMetricsBySession.delete(key);
    this.composerDraftsBySession.delete(key);
    this.composerAttachmentsBySession.delete(key);
    this.queuedComposerMessagesBySession.delete(key);
    this.optimisticQueuedComposerMessagesBySession.delete(key);
    this.sessionConfigBySession.delete(key);
    this.lastViewedAtBySession.delete(key);
    this.lastInteractedAtBySession.delete(key);
    this.pinnedAtBySession.delete(key);
    this.extensionFlagsBySession.delete(key);
    this.pinnedSessionOrder = this.pinnedSessionOrder.filter((entry) => entry !== key);
    this.sessionErrorsBySession.delete(key);
    this.sessionCommandsBySession.delete(key);
    this.sessionUsageBySession.delete(key);
    const pendingComposerSuggestion = this.pendingComposerSuggestionBySession.get(key);
    this.pendingComposerSuggestionBySession.delete(key);
    pendingComposerSuggestion?.cancel();
    this.composerSuggestionBySession.delete(key);
    this.lastRunOutcomeBySession.delete(key);
    this.activityPhaseBySession.delete(key);
    this.retryBySession.delete(key);
    this.extensionUiBySession.delete(key);
    this.pendingAutoTitleBySession.delete(key);
    pendingAutoTitle?.cancel();
    this.transcriptAccessAtBySession.delete(key);
    this.loadedTranscriptKeys.delete(key);
    this.transcriptCache.delete(key);
  }

  /** Touch the resident-transcript clock used by evictIdleTranscripts. */
  touchTranscript(key: string): void {
    this.transcriptAccessAtBySession.set(key, Date.now());
  }

  /** Drop the heavy transcript payload only; light per-session state stays. */
  evictTranscript(key: string): void {
    this.transcriptAccessAtBySession.delete(key);
    this.loadedTranscriptKeys.delete(key);
    this.transcriptCache.delete(key);
  }

  /**
   * Resident-memory guard: transcripts for sessions that were not viewed or run
   * recently are dropped; they reload from the driver on next view. `keep` holds
   * keys that must stay resident (selected session, running sessions).
   */
  evictIdleTranscripts(activeKeys: Set<string>, keep: Set<string>, maxIdleMs: number): string[] {
    const evicted: string[] = [];
    const now = Date.now();
    for (const key of this.loadedTranscriptKeys) {
      if (keep.has(key) || !activeKeys.has(key)) continue;
      const at = this.transcriptAccessAtBySession.get(key) ?? 0;
      if (now - at >= maxIdleMs) {
        this.evictTranscript(key);
        evicted.push(key);
      }
    }
    return evicted;
  }
}

export function createEmptyExtensionUiState(): MutableSessionExtensionUiState {
  return {
    ...createBaseExtensionUiState(),
    instanceId: randomUUID(),
    pendingDialogs: [],
    notices: [],
  };
}

export function serializeExtensionUiState(
  state: MutableSessionExtensionUiState,
): SessionExtensionUiStateRecord {
  return {
    instanceId: state.instanceId,
    statuses: [...state.statuses.entries()].map(([key, text]) => ({ key, text })),
    widgets: [...state.widgets.values()],
    pendingDialogs: [...state.pendingDialogs],
    notices: [...state.notices],
    ...(state.title ? { title: state.title } : {}),
    ...(state.editorText ? { editorText: state.editorText } : {}),
  };
}
