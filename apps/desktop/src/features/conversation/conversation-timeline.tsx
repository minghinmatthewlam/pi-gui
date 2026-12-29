import { useTranslation } from "../../i18n";
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type {
  DisplayTimelineItem,
  TimelineTranscriptItem,
} from "../../../contracts/timeline-types";
import type { ExtensionToolLabels } from "../../../contracts/tool-labels";
import { ExtensionToolLabelsContext } from "../extensions/extension-tool-labels";
import type { TimelineViewport } from "./hooks/use-timeline-viewport";
import type { AnnotationMarker, OpenAnnotation } from "./annotations/annotation-markers";
import { useAnnotationSelection } from "./annotations/annotation-selection";
import type { TranscriptAnnotations } from "./annotations/use-transcript-annotations";
import { ThreadSearchBar, ThreadSearchHighlights } from "./thread-search";
import type { ThreadSearchMatch } from "./hooks/use-thread-search";
import type { RunExtensionAction } from "./extension-card";
import { TimelineItem, type ReplayMessage, type ReplayMessageAction } from "./timeline-item";
import { sameRowContent, type TimelineRow } from "./timeline-layout";
import { toolGroupExpansionId } from "./timeline-tool-groups";
import { completedResponseMessageIds } from "./timeline-turns";
import type { LoadTurnFileDiff, OpenTurnChange } from "./turn-changes-card";
import type { WorkspaceFileLine } from "./workspace-file-line";
import { PiLogoMark } from "../../ui/icons";
import { StatusPill } from "../../ui/status-pill";

interface ThreadSearchModel {
  readonly isOpen: boolean;
  readonly query: string;
  readonly matches: readonly ThreadSearchMatch[];
  readonly matchCount: number;
  readonly activeIndex: number;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly search: (query: string) => void;
  readonly goToMatch: (direction: 1 | -1) => void;
  readonly close: () => void;
}
interface ConversationTimelineProps {
  readonly transcript: readonly TimelineTranscriptItem[];
  /** A run with nothing in the transcript yet still shows its Working line, not the empty state. */
  readonly running: boolean;
  /** The run is paused on a confirm dialog; surfaced as a "Waiting for permission" banner. */
  readonly waitingForPermission?: boolean;
  readonly isTranscriptLoading: boolean;
  readonly transcriptFailed?: { readonly retrying: boolean } | null;
  readonly onRetryTranscript?: () => void;
  readonly viewport: TimelineViewport;
  readonly threadSearch: ThreadSearchModel;
  readonly onViewFileInDiff?: (path: string) => void;
  readonly onOpenTurnChange?: OpenTurnChange;
  readonly onLoadTurnFileDiff?: LoadTurnFileDiff;
  readonly onReplayMessage?: ReplayMessageAction;
  readonly onDeleteMessage?: (messageId: string) => Promise<void>;
  readonly onForkFromMessage?: (messageIndex: number, preview?: string) => void;
  readonly onOpenWorkspaceFileLine?: (target: WorkspaceFileLine) => void;
  readonly onExtensionAction?: RunExtensionAction;
  readonly extensionToolLabels: ExtensionToolLabels;
  readonly workspace?: { readonly id: string; readonly path: string };
  readonly annotations?: TranscriptAnnotations;
  readonly platform: NodeJS.Platform;
}
const NO_MARKERS: readonly AnnotationMarker[] = [];
export function ConversationTimeline({
  transcript,
  running,
  waitingForPermission = false,
  isTranscriptLoading,
  transcriptFailed = null,
  onRetryTranscript,
  viewport,
  threadSearch,
  onViewFileInDiff,
  onOpenTurnChange,
  onLoadTurnFileDiff,
  onReplayMessage,
  onDeleteMessage,
  onForkFromMessage,
  onOpenWorkspaceFileLine,
  onExtensionAction,
  extensionToolLabels,
  workspace,
  annotations,
  platform,
}: ConversationTimelineProps) {
  const { t } = useTranslation();
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const annotationSelection = useAnnotationSelection({
    paneRef: surfaceRef,
    annotations,
    platform,
  });
  const annotationList = annotations?.list;
  // Keyed by every id an annotation knows its message by: a row keeps its live id after it
  // is saved, and a reload shows it by its saved id.
  const markersByMessage = useMemo(() => {
    const markers = new Map<string, AnnotationMarker[]>();
    annotationList?.forEach(({ id, messageIds, start, end, anchorText }, index) => {
      const entry = { id, number: index + 1, start, end, anchorText };
      for (const messageId of messageIds) {
        markers.set(messageId, [...(markers.get(messageId) ?? []), entry]);
      }
    });
    return markers;
  }, [annotationList]);
  const [expandedToolCallIds, setExpandedToolCallIds] = useState<Set<string>>(() => new Set());
  const toggleToolCall = useCallback(
    (id: string) =>
      setExpandedToolCallIds((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    [],
  );
  useLayoutEffect(() => {
    const available = new Set(
      transcript
        .filter((item) => item.kind === "tool")
        .flatMap((item) => [item.callId, toolGroupExpansionId(item.callId)]),
    );
    setExpandedToolCallIds((current) => {
      if ([...current].every((id) => available.has(id))) return current;
      return new Set([...current].filter((id) => available.has(id)));
    });
  }, [transcript]);
  const renderedMessageIndexById = useMemo(() => {
    const indices = new Map<string, number>();
    let index = 0;
    for (const item of transcript) if (item.kind === "message") indices.set(item.id, index++);
    return indices;
  }, [transcript]);
  const responseMessageIds = useMemo(
    () => completedResponseMessageIds(transcript, running),
    [transcript, running],
  );
  const streamingMessageId = useMemo(() => {
    if (!running) return undefined;
    for (let index = transcript.length - 1; index >= 0; index -= 1) {
      const item = transcript[index];
      if (item?.kind === "message" && item.role === "assistant")
        return item.response?.stopReason ? undefined : item.id;
    }
    return undefined;
  }, [transcript, running]);
  const replayUsers = useMemo(() => {
    const users = new Map<string, ReplayMessage>();
    let user: ReplayMessage | undefined;
    for (const item of transcript) {
      if (item.kind !== "message") continue;
      const index = renderedMessageIndexById.get(item.id);
      if (item.role === "user" && index !== undefined) {
        user = { index, message: item };
      }
      if (user) users.set(item.id, user);
    }
    return users;
  }, [transcript, renderedMessageIndexById]);
  return (
    <ExtensionToolLabelsContext.Provider value={extensionToolLabels}>
      <div className="timeline-surface" ref={surfaceRef}>
        <div className="timeline-column">
          {waitingForPermission ? (
            <div
              className="timeline-status-banner"
              role="status"
              data-testid="timeline-permission-banner"
            >
              <StatusPill tone="warning" mark="permission" testId="permission-status-pill">
                {t("shell.waiting.for.permission")}
              </StatusPill>
            </div>
          ) : null}
          {threadSearch.isOpen ? (
            <ThreadSearchBar
              query={threadSearch.query}
              matchCount={threadSearch.matchCount}
              activeIndex={threadSearch.activeIndex}
              inputRef={threadSearch.inputRef}
              onSearch={threadSearch.search}
              onNext={() => threadSearch.goToMatch(1)}
              onPrev={() => threadSearch.goToMatch(-1)}
              onClose={threadSearch.close}
            />
          ) : null}
          <div
            className="timeline-pane timeline-pane--thread"
            data-testid="timeline-pane"
            ref={viewport.attachPane}
            tabIndex={0}
          >
            {transcriptFailed ? (
              <div className="timeline" data-testid="transcript">
                <TranscriptHydrateError
                  retrying={transcriptFailed.retrying}
                  onRetry={onRetryTranscript}
                />
              </div>
            ) : isTranscriptLoading ? (
              <div className="timeline" data-testid="transcript">
                <TranscriptSkeleton />
              </div>
            ) : transcript.length === 0 && !running ? (
              <div className="timeline timeline--empty" data-testid="transcript">
                <TranscriptEmptyState />
              </div>
            ) : (
              <div
                className="timeline timeline--virtualized"
                data-testid="transcript"
                style={{ height: viewport.totalHeight }}
              >
                <ThreadSearchHighlights
                  surfaceRef={surfaceRef}
                  query={threadSearch.query}
                  matches={threadSearch.matches}
                  activeIndex={threadSearch.activeIndex}
                  visibleSignature={viewport.visibleRows
                    .map((row) => `${row.item.id}:${row.top}:${row.height}`)
                    .join("|")}
                  layoutGeneration={viewport.layoutGeneration}
                />
                {viewport.visibleRows.map(({ item, top, height }, index, rows) => (
                  <MeasuredTimelineItem
                    key={item.id}
                    item={item}
                    offset={top - rowBottom(rows[index - 1])}
                    height={height}
                    className="timeline__virtual-row"
                    onHeightChange={viewport.measureRow}
                    generation={viewport.layoutGeneration}
                    expandedToolCallIds={expandedToolCallIds}
                    onToggleToolCall={toggleToolCall}
                    onViewFileInDiff={onViewFileInDiff}
                    onOpenTurnChange={onOpenTurnChange}
                    onLoadTurnFileDiff={onLoadTurnFileDiff}
                    sourceMessageIndex={renderedMessageIndexById.get(item.id)}
                    showResponseDetails={responseMessageIds.has(item.id)}
                    streaming={item.id === streamingMessageId}
                    onForkFromMessage={onForkFromMessage}
                    onReplayMessage={onReplayMessage}
                    onDeleteMessage={onDeleteMessage}
                    replayUser={replayUsers.get(item.id)}
                    onOpenWorkspaceFileLine={onOpenWorkspaceFileLine}
                    onExtensionAction={onExtensionAction}
                    workspaceId={workspace?.id}
                    workspacePath={workspace?.path}
                    annotationMarkers={
                      markersByMessage.get(item.id) ??
                      (item.kind === "message" && item.sourceMessageId
                        ? markersByMessage.get(item.sourceMessageId)
                        : undefined) ??
                      NO_MARKERS
                    }
                    onOpenAnnotation={annotationSelection.openAnnotation}
                  />
                ))}
              </div>
            )}
            {!transcriptFailed && viewport.showJumpToLatest ? (
              <button
                className="timeline-jump"
                data-testid="timeline-jump"
                type="button"
                onClick={viewport.jumpToLatest}
              >
                {t("shell.new.activity.below")}
              </button>
            ) : null}
          </div>
        </div>
        {annotationSelection.layer}
      </div>
    </ExtensionToolLabelsContext.Provider>
  );
}

function TranscriptSkeleton() {
  const { t } = useTranslation();
  return (
    <div className="transcript-skeleton" data-testid="transcript-skeleton" aria-hidden="true">
      <div className="transcript-skeleton__row transcript-skeleton__row--user">
        <span className="skeleton-line" style={{ width: "42%" }} />
      </div>
      <div className="transcript-skeleton__row">
        <span className="skeleton-line" style={{ width: "88%" }} />
        <span className="skeleton-line" style={{ width: "94%" }} />
        <span className="skeleton-line" style={{ width: "66%" }} />
      </div>
      <div className="transcript-skeleton__row transcript-skeleton__row--tool">
        <span className="skeleton-line skeleton-line--tool" style={{ width: "38%" }} />
      </div>
      <div className="transcript-skeleton__row">
        <span className="skeleton-line" style={{ width: "80%" }} />
        <span className="skeleton-line" style={{ width: "72%" }} />
      </div>
      <span className="sr-only">{t("shell.loading.transcript")}</span>
    </div>
  );
}

function TranscriptHydrateError({
  retrying,
  onRetry,
}: {
  readonly retrying: boolean;
  readonly onRetry?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="transcript-hydrate-error" data-testid="transcript-hydrate-error">
      <h2>{t("shell.couldn.t.load.this.thread")}</h2>
      <p>{t("shell.the.selected.conversation.couldn.t.be.restored.retry.to.try.again")}</p>
      <div className="transcript-hydrate-error__actions">
        <button
          className="button button--primary"
          data-testid="hydrate-retry"
          type="button"
          disabled={retrying || !onRetry}
          onClick={onRetry}
        >
          {retrying ? "Retrying…" : "Retry"}
        </button>
      </div>
    </div>
  );
}

function TranscriptEmptyState() {
  const { t } = useTranslation();
  return (
    <div className="transcript-empty" data-testid="transcript-empty">
      <span className="transcript-empty__glyph" aria-hidden="true">
        <PiLogoMark />
      </span>
      <p className="transcript-empty__title">{t("shell.start.the.conversation")}</p>
      <p className="transcript-empty__hint">
        {t("shell.send.a.prompt.below.to.begin.this.session")}
      </p>
    </div>
  );
}

interface MeasuredTimelineItemProps {
  readonly streaming: boolean;
  readonly showResponseDetails: boolean;
  readonly replayUser?: ReplayMessage;
  readonly item: DisplayTimelineItem;
  readonly className?: string;
  /** Space above the row: its layout top less the previous row's bottom. */
  readonly offset: number;
  readonly height: number;
  readonly onHeightChange: (id: string, height: number, generation: number) => void;
  readonly generation: number;
  readonly expandedToolCallIds: ReadonlySet<string>;
  readonly onToggleToolCall: (callId: string) => void;
  readonly onViewFileInDiff?: (path: string) => void;
  readonly onOpenTurnChange?: OpenTurnChange;
  readonly onLoadTurnFileDiff?: LoadTurnFileDiff;
  readonly sourceMessageIndex?: number;
  readonly onReplayMessage?: ReplayMessageAction;
  readonly onDeleteMessage?: (messageId: string) => Promise<void>;
  readonly onForkFromMessage?: (messageIndex: number, preview?: string) => void;
  readonly onOpenWorkspaceFileLine?: (target: WorkspaceFileLine) => void;
  readonly onExtensionAction?: RunExtensionAction;
  readonly workspaceId?: string;
  readonly workspacePath?: string;
  readonly annotationMarkers: readonly AnnotationMarker[];
  readonly onOpenAnnotation: OpenAnnotation;
}

function MeasuredTimelineItemBase({
  streaming,
  showResponseDetails,
  replayUser,
  item,
  className,
  offset,
  height,
  onHeightChange,
  generation,
  expandedToolCallIds,
  onToggleToolCall,
  onViewFileInDiff,
  onOpenTurnChange,
  onLoadTurnFileDiff,
  sourceMessageIndex,
  onReplayMessage,
  onDeleteMessage,
  onForkFromMessage,
  onOpenWorkspaceFileLine,
  onExtensionAction,
  workspaceId,
  workspacePath,
  annotationMarkers,
  onOpenAnnotation,
}: MeasuredTimelineItemProps) {
  const rowRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const element = rowRef.current;
    if (!element) {
      return undefined;
    }

    const measure = () => {
      onHeightChange(item.id, element.getBoundingClientRect().height, generation);
    };

    measure();
    const resizeObserver = new ResizeObserver(() => {
      measure();
    });
    resizeObserver.observe(element);

    return () => {
      resizeObserver.disconnect();
    };
  }, [item, onHeightChange, generation]);

  // The row keeps its laid-out height in normal flow (see timeline.css); the content inside
  // is what gets measured, and may outgrow the row until its new height is laid out.
  return (
    <div
      className={className}
      data-message-id={item.id}
      data-source-message-id={item.kind === "message" ? item.sourceMessageId : undefined}
      style={{ marginTop: offset, height }}
    >
      <div className="timeline__virtual-row-content" ref={rowRef}>
        <TimelineItem
          streaming={streaming}
          showResponseDetails={showResponseDetails}
          item={item}
          expandedToolCallIds={expandedToolCallIds}
          onToggleToolCall={onToggleToolCall}
          onViewFileInDiff={onViewFileInDiff}
          onOpenTurnChange={onOpenTurnChange}
          onLoadTurnFileDiff={onLoadTurnFileDiff}
          sourceMessageIndex={sourceMessageIndex}
          onForkFromMessage={onForkFromMessage}
          onReplayMessage={onReplayMessage}
          onDeleteMessage={onDeleteMessage}
          replayUser={replayUser}
          onOpenWorkspaceFileLine={onOpenWorkspaceFileLine}
          onExtensionAction={onExtensionAction}
          workspaceId={workspaceId}
          workspacePath={workspacePath}
          annotationMarkers={annotationMarkers}
          onOpenAnnotation={onOpenAnnotation}
        />
      </div>
    </div>
  );
}

// The transcript array is rebuilt with fresh item objects on every session
// update, so reference equality on `item` would re-render all rows each
// streaming tick — on long threads (virtualization off) that means re-running
// every row several times per second, which saturates the renderer. Compare
// items structurally by the fields that actually affect their rendering.
function isSameDisplayItem(a: DisplayTimelineItem, b: DisplayTimelineItem): boolean {
  if (a === b) {
    return true;
  }
  if (a.kind !== b.kind || a.id !== b.id) {
    return false;
  }
  if (a.kind === "tool-group" && b.kind === "tool-group") {
    return sameRowContent(a, b);
  }
  if (a.kind === "message" && b.kind === "message") {
    return (
      a.role === b.role &&
      a.createdAt === b.createdAt &&
      a.response === b.response &&
      a.text === b.text &&
      a.attachments === b.attachments &&
      a.sourceMessageId === b.sourceMessageId
    );
  }
  if (a.kind === "tool" && b.kind === "tool") {
    // input/output are rebuilt objects on every transcript update, so identity
    // comparison would re-render every tool row per streaming tick. All visible
    // transitions (result arrival, failure) flip status and/or the derived
    // label/detail/metadata strings, so compare those instead.
    return (
      a.status === b.status &&
      a.toolName === b.toolName &&
      a.label === b.label &&
      a.detail === b.detail &&
      a.metadata === b.metadata
    );
  }
  if (a.kind === "activity" && b.kind === "activity") {
    return (
      a.label === b.label && a.detail === b.detail && a.metadata === b.metadata && a.tone === b.tone
    );
  }
  if (a.kind === "summary" && b.kind === "summary") {
    return a.label === b.label && a.metadata === b.metadata && a.presentation === b.presentation;
  }
  if (a.kind === "turn-marker" && b.kind === "turn-marker") {
    return a.durationMs === b.durationMs;
  }
  if (a.kind === "working" && b.kind === "working") {
    // Elapsed time ticks locally; native phase changes must still redraw the label.
    return a.startedAt === b.startedAt && a.phase === b.phase;
  }
  if (a.kind === "turn-changes" && b.kind === "turn-changes") {
    // A card's id is its checkpoint, and a captured turn's files never change.
    return true;
  }
  if ((a.kind === "card" || a.kind === "custom") && a.kind === b.kind) {
    return sameRowContent(a, b);
  }
  return false;
}

function rowBottom(row: TimelineRow | undefined): number {
  return row ? row.top + row.height : 0;
}

function areMeasuredTimelineItemPropsEqual(
  prev: MeasuredTimelineItemProps,
  next: MeasuredTimelineItemProps,
): boolean {
  return (
    isSameDisplayItem(prev.item, next.item) &&
    prev.className === next.className &&
    prev.offset === next.offset &&
    prev.height === next.height &&
    prev.generation === next.generation &&
    prev.onHeightChange === next.onHeightChange &&
    prev.expandedToolCallIds === next.expandedToolCallIds &&
    prev.onToggleToolCall === next.onToggleToolCall &&
    prev.onViewFileInDiff === next.onViewFileInDiff &&
    prev.onOpenTurnChange === next.onOpenTurnChange &&
    prev.sourceMessageIndex === next.sourceMessageIndex &&
    prev.showResponseDetails === next.showResponseDetails &&
    prev.streaming === next.streaming &&
    prev.onReplayMessage === next.onReplayMessage &&
    prev.onDeleteMessage === next.onDeleteMessage &&
    prev.replayUser?.index === next.replayUser?.index &&
    prev.replayUser?.message.text === next.replayUser?.message.text &&
    prev.replayUser?.message.attachments === next.replayUser?.message.attachments &&
    prev.onForkFromMessage === next.onForkFromMessage &&
    prev.onOpenWorkspaceFileLine === next.onOpenWorkspaceFileLine &&
    prev.onExtensionAction === next.onExtensionAction &&
    prev.workspaceId === next.workspaceId &&
    prev.workspacePath === next.workspacePath &&
    prev.annotationMarkers === next.annotationMarkers &&
    prev.onOpenAnnotation === next.onOpenAnnotation
  );
}

const MeasuredTimelineItem = memo(MeasuredTimelineItemBase, areMeasuredTimelineItemPropsEqual);
