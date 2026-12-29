import { useTranslation } from "../../i18n";
import {
  type ClipboardEvent,
  type Dispatch,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import type { ExtensionFlagValues, SessionUsageSnapshot } from "@pi-gui/session-driver";
import type { RuntimeSnapshot } from "@pi-gui/session-driver/runtime-types";
import type {
  AgentPermissionMode,
  ComposerAttachment,
  ComposerImageAttachment,
  SessionExtensionNoticeRecord,
  SessionRecord,
} from "../../../contracts/desktop-state";
import type { MentionOption } from "./hooks/use-mention-menu";
import { ArrowUpIcon, PlusIcon, StopSquareIcon } from "../../ui/icons";
import { StatusMark } from "../../ui/status-mark";
import type {
  ComposerSlashCommand,
  ComposerSlashCommandSection,
  ComposerSlashOption,
  ComposerSlashOptionEmptyState,
} from "./composer-commands";
import { modelIsLocal } from "./composer-commands";
import { ComposerSurface } from "./composer-surface";
import { composerPlaceholderKey } from "./composer-suggestion";
import { AnnotationChip } from "./annotations/annotation-chip";
import type { TranscriptAnnotations } from "./annotations/use-transcript-annotations";
import { ModelOnboardingNoticeBanner } from "../settings/model-onboarding-notice";
import type {
  ModelOnboardingState,
  ModelOnboardingSettingsSection,
} from "../settings/model-onboarding";
import { ContextMeter } from "./context-meter";
import { ModelSelector } from "./model-selector";
import { UsageLimits } from "./usage-limits";
import { ExtensionNotices } from "../extensions/extension-notices";
import { ExtensionFlagsBadge } from "../threads/extension-flags-selector";
import type { ExtensionDockModel } from "../extensions/extension-session-ui";
import type { PiDesktopApi } from "../../../contracts/ipc";
import type { TranscriptMessage } from "../../../contracts/timeline-types";
import { TaskDiagnostics } from "./task-diagnostics";
import { GoalProgressBar } from "./goal-progress-bar";
import type { GoalMenuAction, GoalProgress } from "./goal-progress";

interface ComposerPanelProps {
  readonly permissionControl?: ReactNode;
  readonly permissionMode?: AgentPermissionMode;
  readonly sandboxAvailable?: boolean;
  /** Dev-only strip (PI_GUI_DEV_DIAGNOSTICS=1); absent in the user's UI. */
  readonly diagnostics?: {
    readonly api: PiDesktopApi;
    readonly transcript: readonly TranscriptMessage[];
  };
  readonly preparingTaskDraft?: boolean;
  readonly selectedSession: SessionRecord;
  /** Contextual next-step hint generated after the last completed turn. */
  readonly nextStepSuggestion?: string;
  readonly lastError?: string;
  readonly runtime?: RuntimeSnapshot;
  readonly usage?: SessionUsageSnapshot;
  /** Flag values this thread's pi session started with. */
  readonly extensionFlags?: ExtensionFlagValues;
  readonly activeSlashCommand?: ComposerSlashCommand;
  readonly activeSlashCommandMeta?: string;
  readonly appliedSlashCommand?: ComposerSlashCommand;
  readonly composerDraft: string;
  readonly setComposerDraft: Dispatch<SetStateAction<string>>;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
  readonly attachments: readonly ComposerAttachment[];
  readonly provider: string | undefined;
  readonly modelId: string | undefined;
  readonly thinkingLevel: string | undefined;
  readonly slashSections: readonly ComposerSlashCommandSection[];
  readonly slashOptions: readonly ComposerSlashOption[];
  readonly selectedSlashCommand?: ComposerSlashCommand;
  readonly selectedSlashOption?: ComposerSlashOption;
  readonly showSlashMenu: boolean;
  readonly showSlashOptionMenu: boolean;
  readonly slashOptionEmptyState?: ComposerSlashOptionEmptyState;
  readonly onClearSlashCommand: () => void;
  readonly onComposerKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly onComposerPaste: (event: ClipboardEvent<HTMLDivElement>) => void;
  readonly onComposerDrop: (event: DragEvent<HTMLDivElement>) => void;
  readonly onPickAttachments: () => void;
  readonly onRemoveAttachment: (attachmentId: string) => void;
  readonly onCropAttachment?: (attachmentId: string, attachment: ComposerImageAttachment) => void;
  readonly onAnnotateAttachment?: (
    attachmentId: string,
    attachment: ComposerImageAttachment,
    summary: string,
  ) => void;
  readonly onSelectSlashCommand: (command: ComposerSlashCommand) => void;
  readonly onSelectSlashOption: (option: ComposerSlashOption) => void;
  readonly onSetModel: (provider: string, modelId: string) => void;
  readonly onSetThinking: (level: string) => void;
  readonly modelOnboarding: ModelOnboardingState;
  readonly onOpenModelSettings: (section: ModelOnboardingSettingsSection) => void;
  readonly onSubmit: () => void;
  readonly onStop: () => void;
  readonly showMentionMenu: boolean;
  readonly mentionOptions: readonly MentionOption[];
  readonly selectedMentionIndex: number;
  readonly onSelectMention: (option: MentionOption) => void;
  readonly onEnableMentionExtension: (
    option: Extract<MentionOption, { kind: "extension" }>,
  ) => void;
  readonly pinnedCards?: ReactNode;
  readonly extensionDock?: ExtensionDockModel;
  readonly extensionDockExpanded: boolean;
  readonly onToggleExtensionDock: () => void;
  readonly onDismissExtensionDock: () => void;
  readonly extensionNotices?: readonly SessionExtensionNoticeRecord[];
  readonly annotations: TranscriptAnnotations;
  /** Goal progress for the current session, shown as chips above the composer. */
  readonly goalProgress?: GoalProgress;
  readonly onRunGoalAction?: (action: GoalMenuAction) => void;
}

export function ComposerPanel({
  permissionControl,
  permissionMode,
  sandboxAvailable,
  diagnostics,
  preparingTaskDraft = false,
  selectedSession,
  nextStepSuggestion,
  lastError,
  runtime,
  usage,
  extensionFlags,
  activeSlashCommand,
  activeSlashCommandMeta,
  appliedSlashCommand,
  composerDraft,
  setComposerDraft,
  composerRef,
  attachments,
  provider,
  modelId,
  thinkingLevel,
  slashSections,
  slashOptions,
  selectedSlashCommand,
  selectedSlashOption,
  showSlashMenu,
  showSlashOptionMenu,
  slashOptionEmptyState,
  onClearSlashCommand,
  onComposerKeyDown,
  onComposerPaste,
  onComposerDrop,
  onPickAttachments,
  onRemoveAttachment,
  onCropAttachment,
  onAnnotateAttachment,
  onSelectSlashCommand,
  onSelectSlashOption,
  onSetModel,
  onSetThinking,
  modelOnboarding,
  onOpenModelSettings,
  onSubmit,
  onStop,
  showMentionMenu,
  mentionOptions,
  selectedMentionIndex,
  onSelectMention,
  onEnableMentionExtension,
  pinnedCards,
  extensionDock,
  extensionDockExpanded,
  onToggleExtensionDock,
  onDismissExtensionDock,
  extensionNotices,
  annotations,
  goalProgress,
  onRunGoalAction,
}: ComposerPanelProps) {
  const { t } = useTranslation();
  const hasComposerInput =
    composerDraft.trim().length > 0 || attachments.length > 0 || annotations.list.length > 0;
  const primaryActionIsStop = selectedSession.status === "running" && !hasComposerInput;
  const selectedModelLocal = modelIsLocal(runtime, provider, modelId);
  const suggestionContext = {
    status: selectedSession.status,
    lastRunOutcome: selectedSession.lastRunOutcome,
    activityPhase: selectedSession.activityPhase,
    retry: selectedSession.retry,
    nextStepSuggestion,
  } as const;
  const permissionWarning =
    permissionMode !== undefined && permissionMode !== "full" && sandboxAvailable === false
      ? {
          key: "no-sandbox",
          label: t("permissions.warning.noSandboxShort"),
          detail: t("permissions.warning.noSandbox"),
        }
      : null;

  return (
    <footer className="composer" aria-busy={preparingTaskDraft}>
      <div className="conversation conversation--composer" inert={preparingTaskDraft}>
        {diagnostics ? (
          <TaskDiagnostics
            transcript={diagnostics.transcript}
            api={diagnostics.api}
            sessionId={selectedSession.id}
            title={selectedSession.title}
            usage={usage}
          />
        ) : null}
        <ExtensionNotices notices={extensionNotices} />
        <ComposerSurface
          lastError={lastError}
          activeSlashCommand={activeSlashCommand}
          activeSlashCommandMeta={activeSlashCommandMeta}
          appliedSlashCommand={appliedSlashCommand}
          topNotice={
            <ModelOnboardingNoticeBanner
              notice={modelOnboarding.notice}
              onOpenSettings={onOpenModelSettings}
            />
          }
          composerDraft={composerDraft}
          setComposerDraft={setComposerDraft}
          composerRef={composerRef}
          attachments={attachments}
          slashSections={slashSections}
          slashOptions={slashOptions}
          selectedSlashCommand={selectedSlashCommand}
          selectedSlashOption={selectedSlashOption}
          showSlashMenu={showSlashMenu}
          showSlashOptionMenu={showSlashOptionMenu}
          slashOptionEmptyState={slashOptionEmptyState}
          onClearSlashCommand={onClearSlashCommand}
          onComposerKeyDown={onComposerKeyDown}
          onComposerPaste={onComposerPaste}
          onComposerDrop={onComposerDrop}
          onRemoveAttachment={onRemoveAttachment}
          onCropAttachment={onCropAttachment}
          onAnnotateAttachment={onAnnotateAttachment}
          onSelectSlashCommand={onSelectSlashCommand}
          onSelectSlashOption={onSelectSlashOption}
          showMentionMenu={showMentionMenu}
          mentionOptions={mentionOptions}
          selectedMentionIndex={selectedMentionIndex}
          onSelectMention={onSelectMention}
          onEnableMentionExtension={onEnableMentionExtension}
          textareaLabel={t("shell.composer")}
          textareaTestId="composer"
          textareaPlaceholder={t(composerPlaceholderKey(suggestionContext))}
          suggestionContext={suggestionContext}
          pinnedCards={pinnedCards}
          extensionDock={extensionDock}
          extensionDockExpanded={extensionDockExpanded}
          onToggleExtensionDock={onToggleExtensionDock}
          onDismissExtensionDock={onDismissExtensionDock}
          annotationChip={
            <AnnotationChip annotations={annotations.list} onRemove={annotations.remove} />
          }
          footer={
            <div className="composer__footer">
              <div className="composer__footer-row">
                <div className="composer__toolbar-start">
                  <button
                    aria-label={t("shell.attach.files")}
                    className="icon-button composer__attach"
                    type="button"
                    onClick={onPickAttachments}
                  >
                    <PlusIcon />
                  </button>
                  {permissionControl}
                  {permissionWarning ? (
                    <span
                      className={`composer__permission-warning composer__permission-warning--${permissionWarning.key}`}
                      data-testid="composer-permission-warning"
                      role="status"
                      title={permissionWarning.detail}
                    >
                      <StatusMark kind="warning" />
                      <span>{permissionWarning.label}</span>
                    </span>
                  ) : null}
                  <ExtensionFlagsBadge values={extensionFlags} />
                </div>
                {goalProgress ? (
                  <GoalProgressBar progress={goalProgress} onRunGoalAction={onRunGoalAction} />
                ) : null}
                <div className="composer__toolbar-end">
                  <ContextMeter usage={usage} local={selectedModelLocal} />
                  <UsageLimits usage={usage} local={selectedModelLocal} />
                  <ModelSelector
                    runtime={runtime}
                    provider={provider}
                    modelId={modelId}
                    thinkingLevel={thinkingLevel}
                    combineModelAndEffort
                    disabled={selectedSession.status === "running"}
                    unselectedModelLabel={modelOnboarding.unselectedModelLabel}
                    emptyModelTitle={modelOnboarding.emptyModelTitle}
                    onSetModel={onSetModel}
                    onSetThinking={onSetThinking}
                  />
                  <div className="composer__actions">
                    <button
                      aria-label={t(primaryActionIsStop ? "shell.stop.run" : "shell.send.message")}
                      className="button button--primary button--cta-icon"
                      data-testid="send"
                      data-action={primaryActionIsStop ? "stop" : "send"}
                      type="button"
                      disabled={
                        !primaryActionIsStop &&
                        (!hasComposerInput || modelOnboarding.requiresModelSelection)
                      }
                      onClick={onSubmit}
                    >
                      {primaryActionIsStop ? <StopSquareIcon /> : <ArrowUpIcon />}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          }
        />
      </div>
      {preparingTaskDraft ? (
        <div className="composer__footer-row">
          <p className="composer__hint" role="status" data-testid="composer-prepare-task-status">
            {t("shell.preparing.task.your.current.draft.is.saved.before.opening.it")}
          </p>
          {selectedSession.status === "running" ? (
            <button
              aria-label={t("shell.stop.run")}
              className="button button--primary button--cta-icon button--cta-stop"
              data-testid="stop-while-preparing-task"
              onClick={onStop}
              type="button"
            >
              <StopSquareIcon />
            </button>
          ) : null}
        </div>
      ) : null}
    </footer>
  );
}
