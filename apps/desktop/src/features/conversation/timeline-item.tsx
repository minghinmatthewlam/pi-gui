import { useEffect, useMemo, useRef, useState } from "react";
import type {
  SessionRetryStatus,
  SessionTranscriptCustomMessage,
  SessionTranscriptMessage,
} from "@pi-gui/session-driver";
import type {
  DisplayTimelineItem,
  TimelineActivity,
  TimelineToolCall,
  TimelineSummary,
  TimelineTurnMarker,
  TimelineWorkingIndicator,
  TimelineRunStatus,
  TimelineToolGroup,
} from "../../../contracts/timeline-types";
import { StatusPill, StatusText } from "../../ui/status-pill";
import { microSkillLabelKey } from "./micro-skill-status";
import { parseCrossProjectMessage } from "../../../contracts/thread-message";
import { extensionToolRowLabel, toolUsageLabel } from "../../../contracts/tool-labels";
import { useExtensionToolLabel } from "../extensions/extension-tool-labels";
import { readRangeLabel, toolFilePath } from "./tool-file-path";
import { CompactErrorCard } from "./compact-error-card";
import { responseDetails } from "./response-details";
import { toolFailure, toolNoMatches } from "./tool-error";
import { toolGroupCounts, toolGroupExpansionId } from "./timeline-tool-groups";
import { useTranslation, type Translate } from "../../i18n";
import { useRunningLabel } from "./hooks/use-running-label";
import {
  AnnotationMarkers,
  type AnnotationMarker,
  type OpenAnnotation,
} from "./annotations/annotation-markers";
import { parseAnnotatedPrompt } from "./annotations/annotation-prompt";
import { SentAnnotations } from "./annotations/sent-annotations";
import { ExtensionCardItem, type RunExtensionAction } from "./extension-card";
import { ImageAttachmentThumb } from "./image-attachment-thumb";
import { extractMessageReferences } from "./markdown-references";
import { MessageMarkdown } from "./message-markdown";
import { MessageDataTables } from "./workspace-data-table";
import { AnimatedDisclosure } from "../../ui/animated-disclosure";
import { useCopyFeedback } from "../../ui/use-copy-feedback";
import { stringifyToolValue, toolOutputImages } from "./tool-output-images";
import { TurnChangesCard, type LoadTurnFileDiff, type OpenTurnChange } from "./turn-changes-card";
import type { WorkspaceFileLine } from "./workspace-file-line";
import { InlineDiff, extractDiffFromOutput, summarizeDiff } from "../../ui/diff-inline";
import {
  ChevronRightIcon,
  CopyIcon,
  CheckIcon,
  DiffIcon,
  FileIcon,
  ForkIcon,
  PencilIcon,
  RefreshIcon,
  SkillIcon,
  SparkIcon,
  TargetIcon,
  TerminalIcon,
  TrashIcon,
} from "../../ui/icons";
import { extensionToLanguage } from "../../ui/syntax-highlight";

export interface ReplayMessage {
  readonly index: number;
  readonly message: SessionTranscriptMessage;
}

export type ReplayMessageAction = (user: ReplayMessage, regenerate: boolean) => Promise<void>;

export function TimelineItem({
  streaming = false,
  showResponseDetails = false,
  item,
  expandedToolCallIds,
  onToggleToolCall,
  onViewFileInDiff,
  sourceMessageIndex,
  onForkFromMessage,
  onReplayMessage,
  onDeleteMessage,
  replayUser,
  onOpenTurnChange,
  onLoadTurnFileDiff,
  workspaceId,
  workspacePath,
  onOpenWorkspaceFileLine,
  onExtensionAction,
  annotationMarkers,
  onOpenAnnotation,
}: {
  readonly item: DisplayTimelineItem;
  readonly streaming?: boolean;
  readonly showResponseDetails?: boolean;
  readonly expandedToolCallIds?: ReadonlySet<string>;
  readonly onToggleToolCall?: (callId: string) => void;
  readonly onViewFileInDiff?: (path: string) => void;
  readonly sourceMessageIndex?: number;
  readonly onReplayMessage?: ReplayMessageAction;
  readonly onDeleteMessage?: (messageId: string) => Promise<void>;
  readonly replayUser?: ReplayMessage;
  readonly onForkFromMessage?: (messageIndex: number, preview?: string) => void;
  readonly onOpenTurnChange?: OpenTurnChange;
  readonly onLoadTurnFileDiff?: LoadTurnFileDiff;
  readonly workspaceId?: string;
  readonly workspacePath?: string;
  readonly onOpenWorkspaceFileLine?: (target: WorkspaceFileLine) => void;
  readonly onExtensionAction?: RunExtensionAction;
  readonly annotationMarkers?: readonly AnnotationMarker[];
  readonly onOpenAnnotation?: OpenAnnotation;
}) {
  switch (item.kind) {
    case "turn-marker":
      return <TimelineTurnMarkerItem item={item} />;
    case "working":
      return <TimelineWorkingItem item={item} />;
    case "run-status":
      return <TimelineRunStatusItem item={item} />;
    case "turn-changes":
      return (
        <TurnChangesCard
          turn={item.turn}
          onOpen={onOpenTurnChange}
          loadFileDiff={onLoadTurnFileDiff}
        />
      );
    case "message":
      return (
        <TimelineMessage
          streaming={streaming}
          showResponseDetails={showResponseDetails}
          item={item}
          sourceMessageIndex={sourceMessageIndex}
          onForkFromMessage={onForkFromMessage}
          onReplayMessage={onReplayMessage}
          onDeleteMessage={onDeleteMessage}
          replayUser={replayUser}
          onOpenWorkspaceFileLine={onOpenWorkspaceFileLine}
          workspaceId={workspaceId}
          workspacePath={workspacePath}
          annotationMarkers={annotationMarkers}
          onOpenAnnotation={onOpenAnnotation}
        />
      );
    case "activity":
      return <TimelineActivityItem item={item} />;
    case "tool":
      return (
        <TimelineToolCallItem
          item={item}
          expanded={expandedToolCallIds?.has(item.callId) ?? false}
          onToggle={onToggleToolCall}
          onViewFileInDiff={onViewFileInDiff}
        />
      );
    case "tool-group":
      return (
        <TimelineToolGroupItem
          item={item}
          expandedToolCallIds={expandedToolCallIds}
          onToggle={onToggleToolCall}
          onViewFileInDiff={onViewFileInDiff}
        />
      );
    case "summary":
      return <TimelineSummaryItem item={item} />;
    case "custom":
      return <TimelineCustomMessage item={item} />;
    case "card":
      if (item.card.selected) return <TimelineQuestionAnswer answer={item.card.selected} />;
      return (
        <ExtensionCardItem
          card={item.card}
          createdAt={item.createdAt}
          onAction={onExtensionAction}
        />
      );
    default:
      return unhandledTimelineItem(item);
  }
}

function TimelineQuestionAnswer({ answer }: { readonly answer: string }) {
  const { t } = useTranslation();
  return (
    <div className="timeline-question-answer" data-testid="question-answer">
      {t("question.selected", { answer })}
    </div>
  );
}

function unhandledTimelineItem(item: never): null {
  console.warn("[timeline] unhandled item kind", item);
  return null;
}

const GOAL_CONTINUATION_CUSTOM_TYPE = "pi-gui.goal-continuation";
const GOAL_TIME_UP_CUSTOM_TYPE = "pi-gui.goal-time-up";

/** An extension message, drawn like terminal pi: its customType labels the markdown. */
function TimelineCustomMessage({ item }: { readonly item: SessionTranscriptCustomMessage }) {
  const { t } = useTranslation();
  if (
    item.customType === GOAL_CONTINUATION_CUSTOM_TYPE ||
    item.customType === GOAL_TIME_UP_CUSTOM_TYPE
  ) {
    const timeUp = item.customType === GOAL_TIME_UP_CUSTOM_TYPE;
    return (
      <article
        className={`timeline-item timeline-item--custom ${timeUp ? "timeline-item--goal-time-up" : "timeline-item--goal-continuation"}`}
        data-custom-type={item.customType}
        data-testid="timeline-custom-message"
        title={item.customType}
      >
        <div className="timeline-item__goal-continuation-head">
          <span className="timeline-item__goal-continuation-chip">
            <TargetIcon />
            <span>{t(timeUp ? "goal.timeUp.label" : "goal.continuation.label")}</span>
          </span>
          <span className="timeline-item__goal-continuation-summary">
            {t(timeUp ? "goal.timeUp.summary" : "goal.continuation.summary")}
          </span>
        </div>
        <details className="timeline-item__goal-continuation-details">
          <summary>
            <span className="timeline-item__goal-continuation-summary-closed">
              {t("goal.continuation.showDetails")}
            </span>
            <span className="timeline-item__goal-continuation-summary-open">
              {t("goal.continuation.hideDetails")}
            </span>
          </summary>
          <div className="timeline-item__goal-continuation-body">
            <MessageMarkdown text={item.text} />
          </div>
        </details>
      </article>
    );
  }
  return (
    <article className="timeline-item timeline-item--custom" data-testid="timeline-custom-message">
      <div className="timeline-item__custom-type">{item.customType}</div>
      <MessageMarkdown text={item.text} />
    </article>
  );
}

function TimelineMessage({
  streaming,
  showResponseDetails,
  item,
  sourceMessageIndex,
  onForkFromMessage,
  onReplayMessage,
  onDeleteMessage,
  replayUser,
  workspaceId,
  workspacePath,
  onOpenWorkspaceFileLine,
  annotationMarkers,
  onOpenAnnotation,
}: {
  readonly item: SessionTranscriptMessage;
  readonly streaming: boolean;
  readonly showResponseDetails: boolean;
  readonly sourceMessageIndex?: number;
  readonly onReplayMessage?: ReplayMessageAction;
  readonly onDeleteMessage?: (messageId: string) => Promise<void>;
  readonly replayUser?: ReplayMessage;
  readonly onForkFromMessage?: (messageIndex: number, preview?: string) => void;
  readonly workspaceId?: string;
  readonly workspacePath?: string;
  readonly onOpenWorkspaceFileLine?: (target: WorkspaceFileLine) => void;
  readonly annotationMarkers?: readonly AnnotationMarker[];
  readonly onOpenAnnotation?: OpenAnnotation;
}) {
  const { t, locale } = useTranslation();
  const articleRef = useRef<HTMLElement | null>(null);
  // Only CSV/TSV/JSON mentions can produce table cards; skip full extraction on every streaming token.
  const references = useMemo(() => {
    if (item.role !== "assistant" || !/\.(?:csv|tsv|json)\b/i.test(item.text)) return [];
    return extractMessageReferences(item.text, workspacePath ?? null);
  }, [item.role, item.text, workspacePath]);
  const crossProject = useMemo(
    () => (item.role === "user" ? parseCrossProjectMessage(item.text) : null),
    [item.role, item.text],
  );
  const annotated = useMemo(
    () => (item.role === "user" ? parseAnnotatedPrompt(item.text) : null),
    [item.role, item.text],
  );
  const markers =
    annotationMarkers?.length && onOpenAnnotation ? (
      <AnnotationMarkers
        articleRef={articleRef}
        markers={annotationMarkers}
        messageId={item.id}
        onOpen={onOpenAnnotation}
      />
    ) : null;

  if (item.role === "user") {
    const body = annotated ? annotated.body : (crossProject?.body ?? item.text);
    return (
      <article className="timeline-item timeline-item--user" ref={articleRef}>
        <div className="timeline-item__user-stack">
          {crossProject ? (
            <div className="timeline-item__project-origin" data-testid="message-project-origin">
              {t("shell.from.project")} {crossProject.project}
            </div>
          ) : null}
          <div className="timeline-item__bubble">
            {item.attachments?.length ? (
              <div className="timeline-item__attachments">
                {item.attachments.map((attachment, index) =>
                  attachment.kind === "image" ? (
                    <ImageAttachmentThumb
                      className="timeline-item__attachment timeline-item__attachment--image"
                      key={`${item.id}:${index}`}
                      name={attachment.name ?? `Attachment ${index + 1}`}
                      src={`data:${attachment.mimeType};base64,${attachment.data}`}
                    />
                  ) : (
                    <div
                      className="timeline-item__attachment timeline-item__attachment--file"
                      key={`${item.id}:${index}`}
                      title={attachment.fsPath}
                    >
                      <span className="timeline-item__attachment-icon" aria-hidden="true">
                        <FileIcon />
                      </span>
                      <span className="timeline-item__attachment-name">{attachment.name}</span>
                    </div>
                  ),
                )}
              </div>
            ) : null}
            {annotated ? <SentAnnotations annotations={annotated.annotations} /> : null}
            {annotated && !body.trim() ? null : (
              <MessageMarkdown
                annotationRoot
                text={body}
                workspaceId={workspaceId}
                workspacePath={workspacePath}
              />
            )}
          </div>
          <MessageActions
            item={item}
            text={body}
            replayUser={replayUser}
            onReplayMessage={onReplayMessage}
            onDeleteMessage={onDeleteMessage}
          />
        </div>
        {markers}
      </article>
    );
  }

  if (item.role === "branchSummary" || item.role === "compactionSummary") {
    return (
      <article className="timeline-item timeline-item--summary-card">
        <div className="timeline-item__summary-eyebrow">
          {item.role === "branchSummary" ? (
            t("shell.branch.summary")
          ) : (
            <StatusPill tone="neutral" testId="compaction-status-pill" mark="compaction">
              {t("timeline.status.compacted")}
            </StatusPill>
          )}
        </div>
        {item.compaction && (
          <div className="timeline-item__compaction-stats">
            <span>
              {item.compaction.tokensBefore.toLocaleString(locale)} {t("shell.tokens.before")}
            </span>
            <span>
              ~{item.compaction.summaryTokens.toLocaleString(locale)} {t("shell.in.summary")}
            </span>
          </div>
        )}
        {item.role === "compactionSummary" ? (
          <details className="timeline-item__compaction-details">
            <summary>{t("shell.view.summary")}</summary>
            <MessageMarkdown text={item.text} />
          </details>
        ) : (
          <MessageMarkdown text={item.text} />
        )}
        {item.role === "compactionSummary" && (
          <p className="timeline-item__compaction-note">
            {t(
              "shell.recent.messages.are.retained.separately.full.tool.outputs.remain.in.the.saved.thread",
            )}
          </p>
        )}
      </article>
    );
  }

  // The row stays while a run streams (Fork is disabled then), so the transcript never
  // shifts by the row's height when a run starts or ends.
  if (item.response?.stopReason === "error") {
    return (
      <article className="timeline-item timeline-item--assistant">
        <CompactErrorCard
          message={item.text}
          className="timeline-error-card timeline-assistant-error-card"
          testId="assistant-error-card"
        />
      </article>
    );
  }

  const forkable = sourceMessageIndex !== undefined;
  return (
    <article className="timeline-item timeline-item--assistant" ref={articleRef}>
      <MessageMarkdown
        streaming={streaming}
        annotationRoot
        onOpenWorkspaceFileLine={onOpenWorkspaceFileLine}
        text={item.text}
        workspaceId={workspaceId}
        workspacePath={workspacePath}
      />
      <MessageDataTables
        onOpenWorkspaceFileLine={onOpenWorkspaceFileLine}
        references={references}
        workspaceId={workspaceId}
      />
      <div className="timeline-item__response-footer">
        <MessageActions
          showResponseDetails={showResponseDetails}
          item={item}
          text={item.text}
          replayUser={replayUser}
          onReplayMessage={onReplayMessage}
          onDeleteMessage={onDeleteMessage}
        />
        {forkable ? (
          <div className="timeline-item__actions">
            <button
              type="button"
              className="timeline-item__action"
              title={
                onForkFromMessage
                  ? t("shell.fork.conversation.from.this.point")
                  : t("shell.fork.when.idle")
              }
              aria-label={t("shell.fork.conversation.from.this.point")}
              data-testid="fork-from-message"
              disabled={!onForkFromMessage}
              onClick={() => onForkFromMessage?.(sourceMessageIndex, item.text)}
            >
              <ForkIcon />
              <span className="timeline-item__action-label">{t("shell.fork")}</span>
            </button>
          </div>
        ) : null}
      </div>
      {markers}
    </article>
  );
}

function MessageActions({
  showResponseDetails = false,
  item,
  text,
  replayUser,
  onReplayMessage,
  onDeleteMessage,
}: {
  item: SessionTranscriptMessage;
  showResponseDetails?: boolean;
  text: string;
  replayUser?: ReplayMessage;
  onReplayMessage?: ReplayMessageAction;
  onDeleteMessage?: (messageId: string) => Promise<void>;
}) {
  const { t, locale } = useTranslation();
  const [notice, setNotice] = useState("");
  const messageCopy = useCopyFeedback();
  const [pending, setPending] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const assistant = item.role === "assistant";
  const time = new Date(item.createdAt);
  const response = showResponseDetails ? item.response : undefined;
  const action = t(assistant ? "shell.regenerate" : "shell.edit.message");
  const details = responseDetails(response);

  return (
    <div className="timeline-message-actions">
      {item.sourceMessageId && (
        <>
          <button
            type="button"
            className="timeline-item__action timeline-message-actions__hover"
            aria-label={t(confirmDelete ? "shell.confirm.delete" : "shell.delete.message")}
            title={t(
              "shell.remove.this.message.and.its.following.response.from.this.branch.saved.history.and.files.ar",
            )}
            disabled={!onDeleteMessage || pending}
            onClick={() => {
              if (!confirmDelete) {
                setConfirmDelete(true);
                return;
              }
              if (!onDeleteMessage || !item.sourceMessageId) return;
              setPending(true);
              setNotice("");
              void onDeleteMessage(item.sourceMessageId)
                .catch((error: unknown) =>
                  setNotice(error instanceof Error ? error.message : String(error)),
                )
                .finally(() => {
                  setPending(false);
                  setConfirmDelete(false);
                });
            }}
          >
            {confirmDelete ? t("shell.confirm.delete") : <TrashIcon />}
          </button>
          {confirmDelete && (
            <button
              type="button"
              className="timeline-item__action"
              onClick={() => setConfirmDelete(false)}
            >
              {t("settings.common.cancel")}
            </button>
          )}
        </>
      )}
      {text && (
        <button
          type="button"
          className="timeline-item__action timeline-message-actions__hover"
          title={t("shell.copy.message")}
          aria-label={t("shell.copy.message")}
          data-copy-state={messageCopy.state}
          onClick={() => {
            void messageCopy.copy(text);
          }}
        >
          {messageCopy.state === "copied" ? <CheckIcon /> : <CopyIcon />}
        </button>
      )}
      {replayUser &&
        (!assistant ||
          replayUser.message.text.trim() ||
          replayUser.message.attachments?.length) && (
          <button
            type="button"
            className="timeline-item__action timeline-message-actions__hover"
            title={action}
            aria-label={action}
            disabled={!onReplayMessage || pending}
            onClick={() => {
              if (!onReplayMessage) return;
              setPending(true);
              setNotice("");
              void onReplayMessage(replayUser, assistant)
                .catch((error: unknown) =>
                  setNotice(error instanceof Error ? error.message : String(error)),
                )
                .finally(() => setPending(false));
            }}
          >
            {assistant ? <RefreshIcon /> : <PencilIcon />}
          </button>
        )}
      {Number.isFinite(time.getTime()) && (
        <time dateTime={time.toISOString()} title={time.toLocaleString(locale)}>
          {time.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}
        </time>
      )}
      {response ? (
        <span
          className="timeline-message-details timeline-message-actions__hover"
          data-testid="response-metadata"
          title={
            details
              ? `${details} — tok/s is the average over the whole work time, including tools.`
              : undefined
          }
        >
          {details}
        </span>
      ) : null}
      {notice && <span role="status">{notice}</span>}
      {messageCopy.notice && <span role="status">{messageCopy.notice}</span>}
    </div>
  );
}

function TimelineActivityItem({ item }: { readonly item: TimelineActivity }) {
  const { t } = useTranslation();
  if (item.tone === "error")
    return (
      <CompactErrorCard
        message={item.label}
        className="timeline-activity--error timeline-error-card"
        testId="timeline-error-card"
      />
    );
  if (item.id === "assistant-thinking")
    return (
      <div className="timeline-working" role="status" data-testid="assistant-thinking">
        <StatusPill tone="running" mark="working" testId="timeline-working-pill">
          <StatusText text={t("timeline.status.thinking")} />
        </StatusPill>
      </div>
    );
  return (
    <div
      className={`timeline-activity timeline-activity--${item.tone ?? "neutral"}`}
      role={item.id === "assistant-thinking" ? "status" : undefined}
      data-testid={
        item.id === "assistant-thinking"
          ? "assistant-thinking"
          : item.id.startsWith("tool-edits:")
            ? "turn-tool-edits"
            : undefined
      }
    >
      <span className="timeline-activity__label">{item.label}</span>
      {item.detail ? <span className="timeline-activity__detail">{item.detail}</span> : null}
      {item.metadata ? <span className="timeline-activity__meta">{item.metadata}</span> : null}
    </div>
  );
}

function TimelineToolGroupItem({
  item,
  expandedToolCallIds,
  onToggle,
  onViewFileInDiff,
}: {
  readonly item: TimelineToolGroup;
  readonly expandedToolCallIds?: ReadonlySet<string>;
  readonly onToggle?: (callId: string) => void;
  readonly onViewFileInDiff?: (path: string) => void;
}) {
  const { t } = useTranslation();
  const first = item.calls[0];
  if (!first) return null;
  const expansionId = toolGroupExpansionId(first.callId);
  const expanded = expandedToolCallIds?.has(expansionId) ?? false;
  const counts = toolGroupCounts(item.calls);
  const parts = [
    counts.reads && t("timeline.tools.read", { count: counts.reads }),
    counts.commands && t("timeline.tools.commands", { count: counts.commands }),
    counts.explored && t("timeline.tools.explored", { count: counts.explored }),
    counts.changed && t("timeline.tools.changed", { count: counts.changed }),
    counts.other && t("timeline.tools.other", { count: counts.other }),
  ].filter((part): part is string => Boolean(part));
  const summary = parts.join(" · ");
  const labels = summary ? [`${summary.charAt(0).toUpperCase()}${summary.slice(1)}`] : [];
  return (
    <section className="timeline-tool-group" data-testid="timeline-tool-group">
      <button
        className="timeline-tool-group__header"
        type="button"
        aria-expanded={expanded}
        onClick={() => onToggle?.(expansionId)}
      >
        <span className="timeline-tool__glyph" aria-hidden="true">
          {counts.commands ? (
            <TerminalIcon />
          ) : counts.reads || counts.explored ? (
            <FileIcon />
          ) : counts.changed ? (
            <DiffIcon />
          ) : (
            <SparkIcon />
          )}
        </span>
        <span className="timeline-tool-group__label">{labels.join(", ")}</span>
        <span
          className={`timeline-tool__chevron ${expanded ? "timeline-tool__chevron--expanded" : ""}`}
          aria-hidden="true"
        >
          <ChevronRightIcon />
        </span>
      </button>
      {expanded ? (
        <div className="timeline-tool-group__calls">
          {item.calls.map((call) => (
            <TimelineToolCallItem
              key={call.callId}
              item={call}
              expanded={expandedToolCallIds?.has(call.callId) ?? false}
              onToggle={onToggle}
              onViewFileInDiff={onViewFileInDiff}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function TimelineToolCallItem({
  item,
  expanded,
  onToggle,
  onViewFileInDiff,
}: {
  readonly item: TimelineToolCall;
  readonly expanded: boolean;
  readonly onToggle?: (callId: string) => void;
  readonly onViewFileInDiff?: (path: string) => void;
}) {
  const { t } = useTranslation();
  const hasContent = item.input !== undefined || item.output !== undefined;
  // An extension's tool shows the label it registered instead of a guess from its name.
  const extensionLabel = useExtensionToolLabel(item.toolName);
  const usage = toolUsageLabel(item.toolName, item.input);
  const writeTool = isWriteTool(item.toolName);
  const diffText = writeTool ? extractDiffFromOutput(item.output) : undefined;
  const diffStats = useMemo(() => (diffText ? summarizeDiff(diffText) : undefined), [diffText]);
  const compactLabel =
    extensionLabel === undefined
      ? buildCompactLabel(item, t)
      : extensionToolRowLabel(extensionLabel, item.input);
  const filePath = writeTool ? toolFilePath(item.input) || undefined : undefined;
  const diffLanguage = diffText && filePath ? extensionToLanguage(filePath) : undefined;
  const failure = item.status === "error" ? toolFailure(item) : undefined;
  const noMatchOutcome =
    failure?.kind === "no-matches" || (item.status === "success" && toolNoMatches(item));
  const noMatchesLabel = t("shell.noMatches");
  const displayLabel = noMatchOutcome ? noMatchesLabel : (failure?.title ?? compactLabel);
  const rowClass = failure?.kind === "no-matches" ? "neutral" : item.status;
  const images = toolOutputImages(item.output);

  const toolCopy = useCopyFeedback();
  const copyNotice = toolCopy.notice;
  // Long output previews in place; the full text expands on demand (design.md #16).
  const [outputExpanded, setOutputExpanded] = useState(false);
  const handleCopy = () => {
    const text =
      diffText ?? humanToolOutput(item.output) ?? formatToolContent(item.input, item.output);
    void toolCopy.copy(text);
  };

  if (failure && failure.kind !== "no-matches") {
    return (
      <CompactErrorCard
        message={failure.title}
        title={`${failure.title} · ${item.toolName}`}
        className="timeline-tool--error timeline-error-card"
        testId="tool-error-card"
      />
    );
  }

  return (
    <article className={`timeline-tool timeline-tool--${rowClass}`}>
      <div className="timeline-tool__header-row">
        <span className="timeline-tool__glyph" aria-hidden="true">
          {usage ? (
            usage.kind === "skill" ? (
              <SkillIcon />
            ) : (
              <SparkIcon />
            )
          ) : extensionLabel === undefined || diffText ? (
            toolGlyph(item.toolName)
          ) : (
            <SparkIcon />
          )}
        </span>
        <button
          className="timeline-tool__header"
          type="button"
          aria-expanded={expanded}
          disabled={!hasContent}
          onClick={() => onToggle?.(item.callId)}
        >
          {hasContent ? (
            <span
              className={`timeline-tool__chevron ${expanded ? "timeline-tool__chevron--expanded" : ""}`}
            >
              <ChevronRightIcon />
            </span>
          ) : null}
          <span className="timeline-tool__label" title={filePath}>
            {displayLabel}
          </span>
          {diffStats?.lines && (
            <span className="timeline-tool__diff-stats" data-testid="tool-changed-lines">
              {diffStats.lines}
            </span>
          )}
          {diffStats ? (
            <span className="timeline-tool__diff-stats">
              <span className="timeline-tool__stat-add">+{diffStats.added}</span>{" "}
              <span className="timeline-tool__stat-del">-{diffStats.removed}</span>
            </span>
          ) : null}
          <span className="timeline-tool__meta-inline">
            <StatusPill
              tone={
                noMatchOutcome
                  ? "neutral"
                  : item.status === "success"
                    ? "success"
                    : item.status === "error"
                      ? "error"
                      : "running"
              }
              mark={
                noMatchOutcome
                  ? undefined
                  : item.status === "success"
                    ? "success"
                    : item.status === "error"
                      ? "error"
                      : "running"
              }
              testId="tool-status-pill"
            >
              {noMatchOutcome
                ? noMatchesLabel
                : t(
                    item.status === "running"
                      ? "shell.running"
                      : item.status === "success"
                        ? "shell.done"
                        : "shell.failed",
                  )}
            </StatusPill>
            <span className="timeline-tool__tool-name">{item.toolName}</span>
            {item.durationMs !== undefined && (
              <span data-testid="tool-duration">
                {" "}
                · {(item.durationMs / 1000).toFixed(1)} {t("shell.s")}
              </span>
            )}
          </span>
        </button>
        {filePath && onViewFileInDiff ? (
          <button
            aria-label={`View ${filePath} in changes`}
            className="icon-button timeline-tool__view-in-diff"
            data-testid="timeline-tool-view-in-diff"
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onViewFileInDiff(filePath);
            }}
          >
            <DiffIcon />
          </button>
        ) : null}
      </div>
      {failure ? (
        <div className="timeline-tool__failure" data-testid="tool-failure">
          <p className="timeline-tool__failure-reason">{failure.summary}</p>
          <code className="timeline-tool__failure-context" title={item.label}>
            {item.label}
          </code>
        </div>
      ) : null}
      {images.length > 0 ? (
        // Shown while collapsed too: an image a tool made is a result in itself.
        <div className="timeline-tool__images" data-testid="timeline-tool-images">
          {images.map((image, index) => (
            <ImageAttachmentThumb
              className="timeline-tool__image"
              key={`${item.callId}:${index}`}
              name={`${item.toolName} image ${index + 1}`}
              src={image.src}
            />
          ))}
        </div>
      ) : null}
      <AnimatedDisclosure open={Boolean(expanded && hasContent)}>
        {() => (
          <div className="timeline-tool__body">
            {diffText ? (
              <>
                <div className="timeline-tool__diff-header">
                  <span className="timeline-tool__diff-filename">
                    {toolFilePath(item.input)}
                    {diffStats ? (
                      <span className="timeline-tool__diff-stats">
                        {" "}
                        <span className="timeline-tool__stat-add">+{diffStats.added}</span>{" "}
                        <span className="timeline-tool__stat-del">-{diffStats.removed}</span>
                      </span>
                    ) : null}
                  </span>
                  <button
                    className="icon-button timeline-tool__copy"
                    type="button"
                    onClick={handleCopy}
                    aria-label={t("shell.copy")}
                    data-copy-state={toolCopy.state}
                  >
                    {toolCopy.state === "copied" ? <CheckIcon /> : <CopyIcon />}
                  </button>
                  {copyNotice ? (
                    <span className="timeline-tool__copy-notice" role="status">
                      {copyNotice}
                    </span>
                  ) : null}
                </div>
                <InlineDiff diff={diffText} language={diffLanguage} />
              </>
            ) : (
              <>
                <div className="timeline-tool__body-actions">
                  <button
                    className="icon-button timeline-tool__copy"
                    type="button"
                    onClick={handleCopy}
                    aria-label={t("shell.copy")}
                    data-copy-state={toolCopy.state}
                  >
                    {toolCopy.state === "copied" ? <CheckIcon /> : <CopyIcon />}
                  </button>
                  {copyNotice ? (
                    <span className="timeline-tool__copy-notice" role="status">
                      {copyNotice}
                    </span>
                  ) : null}
                </div>
                {(() => {
                  const human = humanToolOutput(item.output);
                  const inputText =
                    item.input === undefined
                      ? undefined
                      : typeof item.input === "string"
                        ? item.input
                        : stringifyToolValue(item.input);
                  if (human === undefined && item.output === undefined) {
                    return inputText !== undefined ? (
                      <pre className="timeline-tool__pre">{inputText}</pre>
                    ) : null;
                  }
                  const capped = human !== undefined && human.length > TOOL_OUTPUT_PREVIEW_CHARS;
                  const shown =
                    human === undefined
                      ? undefined
                      : outputExpanded || !capped
                        ? human
                        : `${human.slice(0, TOOL_OUTPUT_PREVIEW_CHARS)}\n…[output truncated — expand for the rest]`;
                  return (
                    <>
                      {shown !== undefined ? (
                        <pre
                          className={`timeline-tool__pre${outputExpanded && capped ? " timeline-tool__pre--expanded" : ""}`}
                          data-testid="timeline-tool-output"
                        >
                          {shown}
                        </pre>
                      ) : null}
                      {inputText !== undefined ? (
                        <div className="timeline-tool__input">
                          <span className="timeline-tool__input-label">{t("shell.input")}</span>
                          <code>{inputText}</code>
                        </div>
                      ) : null}
                      {human !== undefined && capped ? (
                        <button
                          className="timeline-tool__expand"
                          type="button"
                          onClick={() => setOutputExpanded((current) => !current)}
                        >
                          {t(outputExpanded ? "shell.output.hide" : "shell.output.show")}
                        </button>
                      ) : null}
                      {item.output !== undefined && typeof item.output === "object" ? (
                        <details className="timeline-tool__details">
                          <summary>{t("shell.technical.details")}</summary>
                          <pre className="timeline-tool__pre">
                            {formatToolContent(item.input, item.output)}
                          </pre>
                        </details>
                      ) : null}
                    </>
                  );
                })()}
              </>
            )}
          </div>
        )}
      </AnimatedDisclosure>
    </article>
  );
}

function isWriteTool(toolName: string): boolean {
  return /write|edit|patch|apply/i.test(toolName);
}

function toolGlyph(toolName: string) {
  if (isWriteTool(toolName)) {
    return <DiffIcon />;
  }
  if (/bash|shell|exec|terminal|command|run/i.test(toolName)) {
    return <TerminalIcon />;
  }
  if (/read|view|cat|open|file|glob|grep|search|ls/i.test(toolName)) {
    return <FileIcon />;
  }
  return <SparkIcon />;
}

function buildCompactLabel(item: TimelineToolCall, t: Translate): string {
  if (item.toolName === "read") {
    const range = readRangeLabel(item.input);
    if (range) return `${item.label} · ${range}`;
  }
  if (isWriteTool(item.toolName)) {
    const filename = toolFilePath(item.input);
    if (filename) {
      const action = t(
        item.status === "running"
          ? "shell.editing"
          : item.status === "error"
            ? "shell.edit.failed"
            : "shell.edited",
      );
      return `${action} ${shortenPath(filename)}`;
    }
  }
  return item.label;
}

function shortenPath(filePath: string): string {
  // Show last 2-3 path segments for readability
  const parts = filePath.split("/");
  if (parts.length <= 3) {
    return filePath;
  }
  return parts.slice(-3).join("/");
}

/** Cap for the in-place output preview; the rest expands on demand. */
const TOOL_OUTPUT_PREVIEW_CHARS = 2000;

/**
 * Human-readable result text (design.md #1): the text parts of a tool result,
 * not the service JSON around them. Returns undefined when the result has no
 * recognizable text shape, so the caller can fall back to the raw details.
 */
function humanToolOutput(output: unknown): string | undefined {
  if (typeof output === "string") return output;
  if (output && typeof output === "object") {
    const content = (output as { content?: unknown }).content;
    if (Array.isArray(content)) {
      const text = content
        .map((part) =>
          part && typeof part === "object" && (part as { type?: unknown }).type === "text"
            ? String((part as { text?: unknown }).text ?? "")
            : "",
        )
        .filter(Boolean)
        .join("\n");
      if (text) return text;
    }
  }
  return undefined;
}

function formatToolContent(input: unknown, output: unknown): string {
  const parts: string[] = [];
  if (input !== undefined) {
    parts.push(typeof input === "string" ? input : stringifyToolValue(input));
  }
  if (output !== undefined) {
    parts.push(typeof output === "string" ? output : stringifyToolValue(output));
  }
  return parts.join("\n\n");
}

function TimelineTurnMarkerItem({ item }: { readonly item: TimelineTurnMarker }) {
  const { t } = useTranslation();
  return (
    <div className="timeline-turn-marker" data-testid="timeline-turn-marker">
      <span className="timeline-turn-marker__label">
        {t("shell.worked.for.duration", { duration: formatWorkedDuration(item.durationMs) })}
      </span>
    </div>
  );
}

function retryRemainingSeconds(retry: SessionRetryStatus): number | undefined {
  const scheduled = Date.parse(retry.scheduledAt);
  if (Number.isNaN(scheduled)) return undefined;
  return Math.max(0, Math.ceil((scheduled + retry.delayMs - Date.now()) / 1000));
}

function useRetryCountdown(retry: SessionRetryStatus | undefined): number | undefined {
  const scheduledAt = retry?.scheduledAt;
  const delayMs = retry?.delayMs;
  const [seconds, setSeconds] = useState(() => (retry ? retryRemainingSeconds(retry) : undefined));
  useEffect(() => {
    if (scheduledAt === undefined || delayMs === undefined) {
      setSeconds(undefined);
      return;
    }
    const scheduled = Date.parse(scheduledAt);
    const update = () => {
      setSeconds(
        Number.isNaN(scheduled)
          ? undefined
          : Math.max(0, Math.ceil((scheduled + delayMs - Date.now()) / 1000)),
      );
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [scheduledAt, delayMs]);
  return seconds;
}

function retryReasonKey(reason: SessionRetryStatus["reason"]) {
  switch (reason) {
    case "network":
      return "timeline.retry.reason.network" as const;
    case "timeout":
      return "timeline.retry.reason.timeout" as const;
    case "rate_limit":
      return "timeline.retry.reason.rate_limit" as const;
    case "overloaded":
      return "timeline.retry.reason.overloaded" as const;
    case "server":
      return "timeline.retry.reason.server" as const;
    case "stream":
      return "timeline.retry.reason.stream" as const;
    case "provider":
      return "timeline.retry.reason.provider" as const;
    default:
      return "timeline.retry.reason.unknown" as const;
  }
}

function TimelineWorkingItem({ item }: { readonly item: TimelineWorkingIndicator }) {
  const { t } = useTranslation();
  const elapsed = useRunningLabel(item.startedAt);
  const retry = item.phase === "retrying" ? item.retry : undefined;
  const retrySeconds = useRetryCountdown(retry);
  const microSkill =
    item.microSkill && item.phase !== "compacting" && item.phase !== "retrying"
      ? item.microSkill
      : undefined;
  const phaseLabel = microSkill
    ? t(microSkillLabelKey(microSkill.phase))
    : retry
      ? t("timeline.status.reconnecting", {
          attempt: retry.attempt,
          maxAttempts: retry.maxAttempts,
        })
      : t(
          item.phase === "thinking"
            ? "timeline.status.thinking"
            : item.phase === "responding"
              ? "timeline.status.responding"
              : item.phase === "compacting"
                ? "timeline.status.compacting"
                : item.phase === "retrying"
                  ? "timeline.status.retrying"
                  : item.phase === "tool"
                    ? "timeline.status.tool"
                    : item.phase === "waiting"
                      ? "timeline.status.waiting"
                      : "timeline.status.working",
        );
  const retryDetail = retry
    ? `${t(retryReasonKey(retry.reason))} · ${
        retrySeconds !== undefined && retrySeconds > 0
          ? t("timeline.retry.countdown", { seconds: retrySeconds })
          : t("timeline.retry.connecting")
      }`
    : undefined;
  return (
    <div
      className={`timeline-working${microSkill ? " timeline-working--micro-skill" : ""}`}
      data-testid="timeline-working"
      data-phase={item.phase}
      data-micro-skill-phase={microSkill?.phase}
      data-retry-attempt={retry?.attempt}
      data-retry-max={retry?.maxAttempts}
      role="status"
    >
      <StatusPill
        tone="running"
        mark={item.phase === "compacting" ? "compaction" : "working"}
        testId="timeline-working-pill"
      >
        <StatusText text={phaseLabel} />
      </StatusPill>
      {retryDetail ? (
        <span className="timeline-working__detail" data-testid="timeline-working-detail">
          {retryDetail}
        </span>
      ) : null}
      {elapsed ? <span className="timeline-working__elapsed">{elapsed}</span> : null}
    </div>
  );
}

function TimelineRunStatusItem({ item }: { readonly item: TimelineRunStatus }) {
  const { t } = useTranslation();
  const label =
    item.label === "Interrupted — stopped by user"
      ? t("shell.interrupted.stopped.by.user")
      : item.label === "Last run failed"
        ? t("shell.last.run.failed")
        : item.label === "Last run did not finish"
          ? t("shell.last.run.did.not.finish")
          : item.label;
  return (
    <div className="timeline-run-status" data-testid="timeline-run-status" role="status">
      <StatusPill
        tone={item.tone}
        mark={item.tone === "warning" ? "warning" : "error"}
        testId="run-status-pill"
      >
        {label}
      </StatusPill>
    </div>
  );
}

function formatWorkedDuration(durationMs: number): string {
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

function TimelineSummaryItem({ item }: { readonly item: TimelineSummary }) {
  if (item.presentation === "divider") {
    return (
      <div className="timeline-summary">
        <span>{item.label}</span>
        {item.metadata ? <span className="timeline-summary__meta">{item.metadata}</span> : null}
      </div>
    );
  }

  return (
    <div className="timeline-activity timeline-activity--summary">
      <span className="timeline-activity__label">{item.label}</span>
      {item.metadata ? <span className="timeline-activity__meta">{item.metadata}</span> : null}
    </div>
  );
}
