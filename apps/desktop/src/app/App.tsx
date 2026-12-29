import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RuntimeSnapshot } from "@pi-gui/session-driver/runtime-types";
import {
  getSelectedSession,
  getSelectedWorkspace,
  type AppView,
} from "../../contracts/desktop-state";
import { updateSnapshot, useDesktopAppState } from "./desktop-app-state";
import { DesktopStartupSurface, toStartupSurfaceState } from "./desktop-recovery";
import { AgentTestView } from "../features/agent-test/agent-test-view";
import { showActionFeedback } from "../ui/action-feedback";
import { useTranslation } from "../i18n";
import { buildFileWorkbenchContexts } from "./file-workbench-contexts";
import { canTogglePrimarySidebar } from "./app-shell-utils";
import { useDesktopCommands } from "./use-desktop-commands";
import { useTimelineViewport } from "../features/conversation/hooks/use-timeline-viewport";
import { buildDisplayTimelineItems } from "../features/conversation/timeline-turns";
import { useGoalProps } from "../features/conversation/goal-progress";
import { useTurnChanges } from "../features/conversation/hooks/use-turn-changes";
import { restoreTopmostDialogFocus } from "../ui/dialog-focus";
import { ComposerPanel } from "../features/conversation/composer-panel";
import { useAgentPermissionControl } from "../features/conversation/agent-permission-selector";
import type { DiffPanelFileRequest } from "../features/workbench/diff-panel-types";
import { useWorkbench } from "../features/workbench/use-workbench";
import {
  ExtensionViewPanel,
  type ExtensionViewTheme,
} from "../features/extensions/extension-view-panel";
import { useExtensionViews } from "../features/extensions/use-extension-views";
import { useExtensionCardActions } from "../features/extensions/use-extension-card-actions";
import { useExtensionHostActions } from "../features/extensions/use-extension-host-actions";
import { useExtensionToolLabels } from "../features/extensions/extension-tool-labels";
import { useSidePanelTabHintsVisible } from "../features/workbench/side-panel-tab-hints";
import { Workbench } from "../features/workbench/workbench";
import { renderSessionWorkbenchTools } from "./session-workbench-tools";
import { useWorkbenchWidth } from "../features/workbench/use-workbench-width";
import type { WorkspaceFileLine } from "../features/conversation/workspace-file-line";
import { buildModelOptions } from "../features/conversation/composer-commands";
import { CommandPaletteSurface } from "../features/command-palette/command-palette-surface";
import { deriveModelOnboardingState } from "../features/settings/model-onboarding";
import type { SettingsSection } from "../features/settings/settings-view";
import { SecondarySurfaces } from "./secondary-surfaces";
import { NewThreadView } from "../features/threads/new-thread-view";
import { WorkspaceWelcome } from "../features/threads/workspace-welcome";
import {
  buildThreadSidebarModel,
  sessionThreadKey,
  type ThreadListEntry,
} from "../features/threads/thread-groups";
import { Sidebar } from "../features/threads/sidebar";
import { createProjectNavigation, reportProjectNavigationError } from "./project-navigation";
import { createSecondaryNavigation } from "./secondary-navigation";
import { CreateProjectModal } from "../features/projects/create-project-modal";
import { ThreadSwitcher } from "../features/threads/thread-switcher";
import {
  loadThreadSwitcherOrder,
  orderThreadSwitcherEntries,
  saveThreadSwitcherOrder,
  touchThreadSwitcherOrder,
} from "../features/threads/thread-switcher-order";
import { useThreadSwitcher } from "../features/threads/hooks/use-thread-switcher";
import { SidebarToggleButton } from "../features/threads/sidebar-toggle-button";
import { AppUpdateButton } from "../features/update/app-update-button";
import { useAppUpdate } from "../features/update/use-app-update";
import { Topbar } from "./topbar";
import { usePanePresence } from "../ui/use-pane-presence";
import { ConversationTimeline } from "../features/conversation/conversation-timeline";
import { useSlashMenu } from "../features/conversation/hooks/use-slash-menu";
import { useMentionMenu } from "../features/conversation/hooks/use-mention-menu";
import { useThreadSearch } from "../features/conversation/hooks/use-thread-search";
import { useWorkspaceMenu } from "../features/threads/hooks/use-workspace-menu";
import { useThreadActions } from "../features/threads/hooks/use-thread-actions";
import { DeleteChatDialog } from "../features/threads/delete-chat-dialog";
import { useNewThreadController } from "../features/threads/hooks/use-new-thread-controller";
import {
  buildExtensionDockModel,
  ExtensionDialog,
  hasExtensionDockContent,
  useDismissibleExtensionDock,
} from "../features/extensions/extension-session-ui";
import { PinnedCards, usePinnedCards } from "../features/extensions/pinned-cards";
import { TreeModal } from "../features/conversation/tree-modal";
import { ForkModal } from "../features/conversation/fork-modal";
import { getEffectiveModelRuntime } from "../features/settings/model-settings";
import { getActiveTheme, useActiveTheme } from "../ui/active-theme";
import { useAppearanceEffects } from "./use-appearance-effects";
import { deriveWorkspaceContext } from "./workspace-context";
import { useTreeForkModals } from "../features/conversation/hooks/use-tree-fork-modals";
import { useComposerDraftSync } from "../features/conversation/hooks/use-composer-draft-sync";
import { useSessionComposer } from "../features/conversation/hooks/use-session-composer";
import { useTranscriptAnnotations } from "../features/conversation/annotations/use-transcript-annotations";
import { SidebarDrawerBackdrop, useNarrowSidebarDrawer } from "../features/threads/sidebar-drawer";
export default function App() {
  const desktop = useDesktopAppState();
  const workbenchWidth = useWorkbenchWidth();
  const snapshot = desktop.snapshot;
  const setSnapshot = desktop.setSnapshot;
  const selectedTranscript = desktop.selectedTranscript;
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("general");
  const [settingsWorkspaceId, setSettingsWorkspaceId] = useState("");
  const [skillsWorkspaceId, setSkillsWorkspaceId] = useState("");
  const [extensionsWorkspaceId, setExtensionsWorkspaceId] = useState("");
  // Unknown until main answers; until then the theme from the last launch stays.
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark" | null>(null);
  const [dockExpandedBySession, setDockExpandedBySession] = useState<Record<string, string>>({});
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const timelinePaneRef = useRef<HTMLDivElement | null>(null);
  const [dismissedSchemaSkewSessionKeys, setDismissedSchemaSkewSessionKeys] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [diffFileRequest, setDiffFileRequest] = useState<{
    readonly sessionKey: string;
    readonly request: DiffPanelFileRequest;
  } | null>(null);
  const api = window.piApp;
  const appUpdate = useAppUpdate(api);
  const { t } = useTranslation();
  const [agentTestOpen, setAgentTestOpen] = useState(false);
  const permissionControl = useAgentPermissionControl(api, snapshot, setSnapshot);
  useEffect(() => {
    const piApi = window.piApp;
    if (!piApi) return;
    void piApi
      .getResolvedTheme()
      .then((theme) => {
        setResolvedTheme(theme);
      })
      .catch((error: unknown) => {
        console.error("[renderer] getResolvedTheme failed", error);
        // Keep the variant painted at startup so preset changes still apply.
        setResolvedTheme((current) => current ?? getActiveTheme().variant);
      });
    const unsub = piApi.onThemeChanged((theme) => {
      setResolvedTheme(theme);
    });
    return unsub;
  }, []);
  useAppearanceEffects(snapshot, resolvedTheme);
  const activeTheme = useActiveTheme();
  const extensionViewTheme = useMemo<ExtensionViewTheme>(
    () => ({
      mode: activeTheme.variant,
      background: activeTheme.tokens["--main"] ?? "",
      foreground: activeTheme.tokens["--text"] ?? "",
      accent: activeTheme.tokens["--accent"] ?? "",
    }),
    [activeTheme],
  );
  const {
    activeWorktrees,
    linkedWorktreeByWorkspaceId,
    rootWorkspace,
    rootWorkspaceOptions,
    selectedWorkspace,
    visibleWorkspaces,
  } = useMemo(() => deriveWorkspaceContext(snapshot), [snapshot]);
  const selectedSession = snapshot
    ? (getSelectedSession(snapshot) ?? selectedWorkspace?.sessions[0])
    : undefined;
  const selectedRuntime = selectedWorkspace
    ? snapshot?.runtimeByWorkspace[selectedWorkspace.id]
    : undefined;
  const extensionToolLabels = useExtensionToolLabels(selectedRuntime);
  const selectedModelRuntime = snapshot
    ? getEffectiveModelRuntime(snapshot, selectedWorkspace)
    : undefined;
  const selectedWorktree = selectedWorkspace
    ? linkedWorktreeByWorkspaceId.get(selectedWorkspace.id)
    : undefined;
  const selectedModelOptions = buildModelOptions(selectedModelRuntime);
  const selectedDefaultEnabled = selectedModelOptions.some(
    (m) =>
      m.providerId === selectedModelRuntime?.settings.defaultProvider &&
      m.modelId === selectedModelRuntime?.settings.defaultModelId,
  );
  const resolvedSessionProvider =
    selectedSession?.config?.provider ??
    (selectedDefaultEnabled ? selectedModelRuntime?.settings.defaultProvider : undefined);
  const resolvedSessionModelId =
    selectedSession?.config?.modelId ??
    (selectedDefaultEnabled ? selectedModelRuntime?.settings.defaultModelId : undefined);
  const resolvedSessionThinkingLevel =
    selectedSession?.config?.thinkingLevel ?? selectedModelRuntime?.settings.defaultThinkingLevel;
  const selectedSessionModelOnboarding = deriveModelOnboardingState(selectedModelRuntime, {
    provider: resolvedSessionProvider,
    modelId: resolvedSessionModelId,
  });
  const selectedSessionKey =
    selectedWorkspace && selectedSession ? `${selectedWorkspace.id}:${selectedSession.id}` : "";
  const workbenchTarget = useMemo(
    () =>
      selectedWorkspace && selectedSession
        ? { workspaceId: selectedWorkspace.id, sessionId: selectedSession.id }
        : null,
    [selectedWorkspace?.id, selectedSession?.id],
  );
  const {
    composerDraft,
    setComposerDraft,
    composerDraftRef,
    flushComposerDraft,
    flushComposerDraftAsync,
  } = useComposerDraftSync({ api, snapshot, selectedSession: workbenchTarget });
  const extensionViews = useExtensionViews({ api, target: workbenchTarget });
  const workbench = useWorkbench({ api, target: workbenchTarget });
  // Tracked while the panel is closed too, so a chord that opens it shows the hints.
  const sidePanelTabHintsVisible = useSidePanelTabHintsVisible(api?.platform ?? "linux");
  const workbenchTargetRef = useRef(workbenchTarget);
  workbenchTargetRef.current = workbenchTarget;
  const extensionHostActions = useExtensionHostActions({
    api,
    target: workbenchTarget,
    workbench,
    flushComposerDraftAsync,
  });
  const activeTool = workbench.activeTool;
  const activeExtensionView =
    activeTool?.kind === "extension"
      ? extensionViews.views.find(
          (view) => view.extensionId === activeTool.extensionId && view.id === activeTool.viewId,
        )
      : undefined;
  const workbenchRef = useRef(workbench);
  workbenchRef.current = workbench;
  const selectedToolId =
    workbench.view.selection.kind === "tool" ? workbench.view.selection.toolId : null;
  const sidePanelAvailable = snapshot?.activeView === "threads" && Boolean(workbenchTarget);
  const sidePanelVisible = sidePanelAvailable && workbench.view.visibility === "visible";
  const sidePanelPresent = usePanePresence(sidePanelVisible);
  const sidebarPresent = usePanePresence(Boolean(snapshot && !snapshot.sidebarCollapsed));
  const selectedTranscriptForSession =
    selectedTranscript &&
    selectedWorkspace &&
    selectedSession &&
    selectedTranscript.workspaceId === selectedWorkspace.id &&
    selectedTranscript.sessionId === selectedSession.id
      ? selectedTranscript
      : null;
  const activeTranscript = selectedTranscriptForSession?.transcript ?? [];
  const pins = usePinnedCards(selectedSessionKey, activeTranscript);
  const transcriptHydration = desktop.view.kind === "ready" ? desktop.view.transcript : undefined;
  const transcriptFailed = transcriptHydration?.kind === "failed" ? transcriptHydration : null;
  const isTranscriptLoading =
    Boolean(selectedSession) && !selectedTranscriptForSession && !transcriptFailed;
  const selectedSessionRunning = selectedSession?.status === "running";
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [expandedHistoryState, setExpandedHistoryState] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const { openProjectChat, openCreatedProject } = useMemo(
    () => createProjectNavigation(api),
    [api],
  );
  const turnChanges = useTurnChanges({
    api,
    target: workbenchTarget,
    running: selectedSessionRunning,
    workbench,
  });
  const timelineRows = useMemo(
    () =>
      buildDisplayTimelineItems(pins.timeline, {
        lastTurnRunning: selectedSessionRunning,
        activityPhase: selectedSession?.activityPhase,
        retry: selectedSession?.retry,
        microSkill: selectedSession?.microSkill,
        runningSince: selectedSessionRunning ? selectedSession?.runningSince : undefined,
        lastRunOutcome: selectedSessionRunning ? undefined : selectedSession?.lastRunOutcome,
        turnChanges: turnChanges.turns,
      }),
    [
      pins.timeline,
      selectedSessionRunning,
      selectedSession?.activityPhase,
      selectedSession?.retry,
      selectedSession?.microSkill,
      selectedSession?.runningSince,
      selectedSession?.lastRunOutcome,
      turnChanges.turns,
    ],
  );
  const viewport = useTimelineViewport({
    sessionKey: selectedSessionKey,
    rows: timelineRows,
    active: snapshot?.activeView === "threads" && Boolean(selectedSession),
    transcriptReady: !isTranscriptLoading && !transcriptFailed,
    paneRef: timelinePaneRef,
  });
  const threadSearch = useThreadSearch({
    sessionKey: selectedSessionKey,
    rows: timelineRows,
    navigateToRow: viewport.navigateToRow,
  });
  const showSchemaSkewNotice =
    selectedTranscriptForSession?.schemaInfo?.writtenByNewerRuntime === true &&
    Boolean(selectedSessionKey) &&
    !dismissedSchemaSkewSessionKeys.has(selectedSessionKey);
  const selectedSessionCommands = selectedSession
    ? (snapshot?.sessionCommandsBySession[selectedSessionKey] ?? [])
    : [];
  const selectedExtensionUi = selectedSession
    ? snapshot?.sessionExtensionUiBySession[selectedSessionKey]
    : undefined;
  const selectedWorkspaceCommandCompatibility = selectedWorkspace
    ? (snapshot?.extensionCommandCompatibilityByWorkspace[selectedWorkspace.id] ?? [])
    : [];
  const fileWorkbenchContexts = useMemo(
    () =>
      buildFileWorkbenchContexts({
        workspaces: snapshot?.workspaces ?? [],
        selectedWorkspace,
        selectedSessionTitle: selectedExtensionUi?.title || selectedSession?.title,
        rootWorkspace,
        activeWorktrees,
      }),
    [
      activeWorktrees,
      rootWorkspace,
      selectedExtensionUi?.title,
      selectedSession?.title,
      selectedWorkspace,
      snapshot?.workspaces,
    ],
  );
  const selectedExtensionDock = useMemo(
    () => buildExtensionDockModel(selectedExtensionUi),
    [selectedExtensionUi],
  );
  const shownExtensionDock = useDismissibleExtensionDock(
    selectedSessionKey,
    selectedExtensionUi,
    selectedExtensionDock,
  );
  const displayedSessionTitle = selectedExtensionUi?.title ?? selectedSession?.title ?? "";
  const activeExtensionDialog = selectedExtensionUi?.pendingDialogs[0];
  const selectedExtensionUiInstance =
    snapshot?.sessionExtensionUiBySession[selectedSessionKey]?.instanceId;
  const isSelectedExtensionDockExpanded =
    selectedExtensionUiInstance !== undefined &&
    dockExpandedBySession[selectedSessionKey] === selectedExtensionUiInstance;
  const threadSidebarModel = useMemo(
    () => (snapshot ? buildThreadSidebarModel(snapshot) : undefined),
    [snapshot],
  );
  const threadSidebarModelRef = useRef(threadSidebarModel);
  threadSidebarModelRef.current = threadSidebarModel;
  const threadOnScreenKey = snapshot?.activeView === "threads" ? selectedSessionKey : "";
  const threadOnScreenKeyRef = useRef(threadOnScreenKey);
  threadOnScreenKeyRef.current = threadOnScreenKey;
  const selectThreadRef = useRef<(target: { workspaceId: string; sessionId: string }) => void>(
    () => {},
  );
  useEffect(() => {
    // Opening a thread is use; sending always happens in the thread on screen.
    if (!threadOnScreenKey) return;
    saveThreadSwitcherOrder(touchThreadSwitcherOrder(loadThreadSwitcherOrder(), threadOnScreenKey));
  }, [threadOnScreenKey]);
  const threadSwitcher = useThreadSwitcher({
    readSource: () => {
      const currentKey = threadOnScreenKeyRef.current;
      const stored = loadThreadSwitcherOrder();
      // Another window may have used a thread since this one did.
      const order = currentKey ? touchThreadSwitcherOrder(stored, currentKey) : stored;
      const recencyOrder = threadSidebarModelRef.current?.recencyOrder ?? [];
      const entries = orderThreadSwitcherEntries(recencyOrder, order);
      const first = entries[0];
      return {
        entries,
        firstIsCurrent: first !== undefined && sessionThreadKey(first) === currentKey,
      };
    },
    onSelect: (entry) =>
      selectThreadRef.current({ workspaceId: entry.workspaceId, sessionId: entry.session.id }),
  });
  const threadShortcutOrderRef = useRef<readonly ThreadListEntry[] | null>(null);
  const focusComposer = () => {
    window.requestAnimationFrame(() => {
      if (restoreTopmostDialogFocus()) {
        return;
      }
      composerRef.current?.focus();
    });
  };
  const handleViewFileInDiff = useCallback((path: string) => {
    const workspace = selectedWorkspaceRef.current;
    if (!workspace) return;
    const current = workbenchRef.current;
    current.setChanges({
      workspaceId: workspace.id,
      selectedPath: path,
      scope: { kind: "uncommitted" },
    });
    current.openTool({ kind: "changes" });
    setDiffFileRequest({
      sessionKey: selectedSessionKeyRef.current,
      request: { workspaceId: workspace.id, path, nonce: Date.now() },
    });
  }, []);
  const selectedSessionKeyRef = useRef(selectedSessionKey);
  selectedSessionKeyRef.current = selectedSessionKey;
  const selectedWorkspaceRef = useRef(selectedWorkspace);
  selectedWorkspaceRef.current = selectedWorkspace;
  // Snapshot ticks replace selectedWorkspace. A new callback identity reparses every
  // visible assistant message and drops stick-to-bottom while a reply is streaming.
  const handleOpenWorkspaceFileLine = useCallback(
    (target: WorkspaceFileLine) => {
      const workspace = selectedWorkspaceRef.current;
      if (!api || !workspace) {
        return;
      }
      void workbenchRef.current
        .openFile({
          workspaceId: workspace.id,
          path: target.path,
          line: target.line,
          endLine: target.endLine,
        })
        .catch(() => {
          showActionFeedback(
            t("files.openFailed", { path: target.path, project: workspace.name }),
            "error",
          );
        });
    },
    [api, t],
  );
  const runExtensionCardAction = useExtensionCardActions({
    api,
    target: workbenchTarget,
    openWorkspaceFileLine: handleOpenWorkspaceFileLine,
    composerDraftRef,
    setComposerDraft,
    focusComposer,
    onMessageSent: viewport.jumpToLatest,
  });
  const goalComposerProps = useGoalProps(pins.timeline, turnChanges, runExtensionCardAction);
  const dismissSchemaSkewNotice = useCallback((sessionKey: string) => {
    setDismissedSchemaSkewSessionKeys((current) => {
      if (current.has(sessionKey)) {
        return current;
      }
      const next = new Set(current);
      next.add(sessionKey);
      return next;
    });
  }, []);

  const { openSettings, openSkills, openExtensions } = createSecondaryNavigation({
    enabled: Boolean(api),
    workspaces: rootWorkspaceOptions,
    settings: { id: settingsWorkspaceId, setId: setSettingsWorkspaceId },
    skills: { id: skillsWorkspaceId, setId: setSkillsWorkspaceId },
    extensions: { id: extensionsWorkspaceId, setId: setExtensionsWorkspaceId },
    setSection: setSettingsSection,
    openView: (view) => setActiveView(view),
  });

  const {
    treeModalState,
    forkModalState,
    closeTreeModal,
    openTreeModal,
    navigateTreeSelection,
    closeForkModal,
    openForkModal,
    handleForkSubmit,
    replayMessage,
    deleteMessage,
    canUseWorktree,
  } = useTreeForkModals({
    api,
    snapshot,
    setSnapshot,
    selectedWorkspace,
    selectedSession,
    selectedSessionKey,
    rootWorkspace,
    activeView: snapshot?.activeView,
    composerDraft,
    flushComposerDraft,
    setComposerDraft,
    focusComposer,
  });

  const slashMenu = useSlashMenu({
    composerDraft,
    setComposerDraft,
    selectedRuntime,
    selectedModelRuntime,
    sessionCommands: selectedSessionCommands,
    commandCompatibility: selectedWorkspaceCommandCompatibility,
    selectedSessionKey,
    selectedSession,
    selectedWorkspace,
    isRunning: selectedSession?.status === "running",
    api,
    setSnapshot,
    focusComposer,
    openSettings,
    updateSnapshot,
    allowTreeCommand: true,
    onRunTreeCommand: openTreeModal,
    onOpenReview: () => workbench.openTool({ kind: "changes" }),
  });

  const enableSelectedMentionExtension = useCallback(
    (filePath: string) => {
      if (!api || !selectedWorkspace) {
        return Promise.resolve();
      }
      return updateSnapshot(setSnapshot, () =>
        api.setExtensionEnabled(selectedWorkspace.id, filePath, true),
      ).then(() => undefined);
    },
    [api, selectedWorkspace],
  );

  const mentionMenu = useMentionMenu({
    composerDraft,
    setComposerDraft,
    composerRef,
    workspaceId: selectedWorkspace?.id,
    runtime: selectedRuntime,
    api,
    onEnableExtension: enableSelectedMentionExtension,
  });

  const wsMenu = useWorkspaceMenu({
    api,
    setSnapshot,
    updateSnapshot,
  });
  const threadMenu = useThreadActions({
    api,
    setSnapshot,
    updateSnapshot,
    sidebarCollapsed: snapshot?.sidebarCollapsed ?? false,
    flushComposerDraft,
  });

  const newThread = useNewThreadController({
    api,
    snapshot,
    setSnapshot,
    rootWorkspace,
    rootWorkspaceOptions,
    visibleWorkspaces,
    selectedWorkspace,
    openSettings,
    flushComposerDraft,
  });

  const transcriptAnnotations = useTranscriptAnnotations(selectedSessionKey);
  const {
    composerAttachments,
    submitComposerDraft,
    stopCurrentRun,
    handlePickAttachments,
    handleRemoveAttachment,
    handleCropAttachment,
    handleAnnotateAttachment,
    handleComposerPaste,
    handleComposerDrop,
    handlePastedClipboardImage,
    handleComposerKeyDown,
  } = useSessionComposer({
    api,
    snapshot,
    setSnapshot,
    selectedSession,
    composerDraft,
    setComposerDraft,
    composerDraftRef,
    composerRef,
    requiresModelSelection: selectedSessionModelOnboarding.requiresModelSelection,
    openTreeModal,
    handleMentionKeyDown: mentionMenu.handleMentionKeyDown,
    handleSlashKeyDown: slashMenu.handleSlashKeyDown,
    newThreadComposerRef: newThread.composerRef,
    appendNewThreadAttachment: newThread.appendAttachment,
    onNewThreadComposerError: newThread.setComposerError,
    annotations: transcriptAnnotations,
    onSubmitted: viewport.jumpToLatest,
  });

  useEffect(() => {
    const sessionExtensionUiBySession = snapshot?.sessionExtensionUiBySession;
    if (!sessionExtensionUiBySession) {
      setDockExpandedBySession((current) => (Object.keys(current).length > 0 ? {} : current));
      return;
    }

    setDockExpandedBySession((current) => {
      let next: Record<string, string> | undefined;
      for (const [sessionKey, instanceId] of Object.entries(current)) {
        if (
          sessionExtensionUiBySession[sessionKey]?.instanceId === instanceId &&
          hasExtensionDockContent(sessionExtensionUiBySession[sessionKey])
        ) {
          continue;
        }
        if (!next) {
          next = { ...current };
        }
        delete next[sessionKey];
      }
      return next ?? current;
    });
  }, [snapshot?.sessionExtensionUiBySession]);

  useEffect(() => {
    if (rootWorkspaceOptions.length === 0) {
      setSettingsWorkspaceId("");
      setSkillsWorkspaceId("");
      setExtensionsWorkspaceId("");
      return;
    }
    setSettingsWorkspaceId((current) =>
      rootWorkspaceOptions.some((workspace) => workspace.id === current)
        ? current
        : current || rootWorkspaceOptions[0]?.id || "",
    );
    setSkillsWorkspaceId((current) =>
      rootWorkspaceOptions.some((workspace) => workspace.id === current)
        ? current
        : current || rootWorkspaceOptions[0]?.id || "",
    );
    setExtensionsWorkspaceId((current) =>
      rootWorkspaceOptions.some((workspace) => workspace.id === current)
        ? current
        : current || rootWorkspaceOptions[0]?.id || "",
    );
  }, [rootWorkspaceOptions]);

  const primarySidebarToggleVisible = canTogglePrimarySidebar(snapshot?.activeView);

  const setActiveView = (view: AppView) => {
    if (!api) return;
    void updateSnapshot(setSnapshot, () => api.setActiveView(view)).catch((error: unknown) => {
      console.error("[renderer] setActiveView failed", error);
    });
  };

  const selectedThreadTarget =
    snapshot?.activeView === "threads" && selectedWorkspace && selectedSession
      ? { workspaceId: selectedWorkspace.id, sessionId: selectedSession.id }
      : undefined;
  const selectedThreadActions =
    selectedThreadTarget && selectedSession
      ? threadMenu.actionsFor({
          workspaceId: selectedThreadTarget.workspaceId,
          session: selectedSession,
        })
      : undefined;
  const selectedRootWorkspaceId = selectedWorkspace?.rootWorkspaceId ?? selectedWorkspace?.id;
  const commands = useDesktopCommands({
    api,
    snapshot,
    setSnapshot,
    hasWorkspace: rootWorkspaceOptions.length > 0,
    selectedRootWorkspaceId,
    selectedThread: selectedThreadActions
      ? { actions: selectedThreadActions, canSwitchModel: selectedModelOptions.length > 0 }
      : undefined,
    threadSidebarModel,
    threadShortcutOrderRef,
    selectThread: (target) => selectThreadRef.current(target),
    threadSearch,
    workbench,
    sidePanelAvailable,
    sidePanelVisible,
    selectedToolId,
    extensionViews: extensionViews.views,
    openNewThread: newThread.openSurface,
    openSettings,
    openSkills,
    openExtensions,
    setActiveView,
  });
  const sidebarDrawer = useNarrowSidebarDrawer(
    primarySidebarToggleVisible && snapshot?.sidebarCollapsed === false,
    commands.collapsePrimarySidebar,
    `${snapshot?.activeView}:${selectedSessionKey}`,
  );

  // The listeners read the latest handlers through refs: newThread changes on every
  // composer keystroke, and resubscribing per keystroke drops events in the gap.
  const newThreadRef = useRef(newThread);
  newThreadRef.current = newThread;
  const handlePastedClipboardImageRef = useRef(handlePastedClipboardImage);
  handlePastedClipboardImageRef.current = handlePastedClipboardImage;
  useEffect(() => {
    const removeWorkspacePickedListener = window.piApp?.onWorkspacePicked?.((workspaceId) => {
      newThreadRef.current.setPendingWorkspaceId(workspaceId);
      newThreadRef.current.resetSurface();
    });
    const removeClipboardImageListener = window.piApp?.onClipboardImagePasted?.((image) =>
      handlePastedClipboardImageRef.current(image),
    );
    return () => {
      removeWorkspacePickedListener?.();
      removeClipboardImageListener?.();
    };
  }, []);

  useEffect(() => {
    // The composer is keyed by session: focus only after its new node commits.
    // An IPC completion can precede that commit and focus the outgoing node.
    if (snapshot?.activeView !== "threads" || !selectedSessionKey) return;
    if (!restoreTopmostDialogFocus()) composerRef.current?.focus();
  }, [selectedSessionKey, snapshot?.activeView]);

  if (!api || desktop.view.kind !== "ready" || !snapshot) {
    return (
      <DesktopStartupSurface
        state={toStartupSurfaceState(desktop.view)}
        onRetry={desktop.retry}
        onRelaunch={desktop.canRelaunch ? desktop.relaunch : undefined}
      />
    );
  }

  const secondarySurfaceView =
    snapshot.activeView === "settings" ||
    snapshot.activeView === "skills" ||
    snapshot.activeView === "extensions"
      ? snapshot.activeView
      : null;
  const filesWorkspace = snapshot.workspaces.find(
    (workspace) => workspace.id === workbench.view.files.workspaceId,
  );
  const filesWorktree = filesWorkspace
    ? linkedWorktreeByWorkspaceId.get(filesWorkspace.id)
    : undefined;
  const mainClassName = [
    "main",
    sidePanelPresent ? "main--with-side-panel" : "",
    snapshot.startupDiagnostics.length > 0 ? "main--with-startup-diagnostics" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const handleSetSessionModel = (provider: string, modelId: string) => {
    if (!selectedWorkspace || !selectedSession) {
      return;
    }
    void updateSnapshot(setSnapshot, () =>
      api.setSessionModel(selectedWorkspace.id, selectedSession.id, provider, modelId),
    ).catch((error: unknown) => {
      console.error("[renderer] updateSnapshot failed", error);
    });
  };

  const handleSetSessionThinking = (level: string) => {
    if (!selectedWorkspace || !selectedSession) {
      return;
    }
    void updateSnapshot(setSnapshot, () =>
      api.setSessionThinkingLevel(
        selectedWorkspace.id,
        selectedSession.id,
        level as NonNullable<RuntimeSnapshot["settings"]["defaultThinkingLevel"]>,
      ),
    ).catch((error: unknown) => {
      console.error("[renderer] updateSnapshot failed", error);
    });
  };

  const handleTrySkill = (command: string) => {
    void updateSnapshot(setSnapshot, () => api.setActiveView("threads")).catch((error: unknown) => {
      console.error("[renderer] setActiveView failed", error);
    });
    slashMenu.fillComposerFromSlash(command);
  };

  const handleSelectSession = (target: { workspaceId: string; sessionId: string }) => {
    // Flush any debounced draft write before the active session changes, otherwise the pending
    // write for the current session is lost (and would land on the wrong session if deferred).
    viewport.savePosition();
    if (target.workspaceId === selectedWorkspace?.id && target.sessionId === selectedSession?.id)
      focusComposer();
    const select = async () => {
      if (selectedWorkspace && selectedSession)
        await flushComposerDraftAsync({
          workspaceId: selectedWorkspace.id,
          sessionId: selectedSession.id,
        });
      await updateSnapshot(setSnapshot, () => api.selectSession(target));
    };
    void select().catch((error: unknown) => {
      console.error("[renderer] selectSession failed", error);
    });
  };
  selectThreadRef.current = handleSelectSession;

  const handleRespondToExtensionDialog = (
    response:
      | { readonly requestId: string; readonly value: string }
      | { readonly requestId: string; readonly confirmed: boolean }
      | { readonly requestId: string; readonly cancelled: true },
  ) => {
    if (!selectedWorkspace || !selectedSession) {
      return;
    }

    void updateSnapshot(setSnapshot, () =>
      api.respondToHostUiRequest(selectedWorkspace.id, selectedSession.id, response),
    )
      .then(() => {
        focusComposer();
      })
      .catch((error: unknown) => {
        console.error("[renderer] updateSnapshot failed", error);
      });
  };

  const handleToggleExtensionDock = () => {
    if (!selectedExtensionDock || !selectedExtensionUiInstance) {
      return;
    }

    setDockExpandedBySession((current) => {
      const next = { ...current };
      if (current[selectedSessionKey] === selectedExtensionUiInstance)
        delete next[selectedSessionKey];
      else next[selectedSessionKey] = selectedExtensionUiInstance;
      return next;
    });
  };

  const commandPalette =
    commands.paletteMode && threadSidebarModel ? (
      <CommandPaletteSurface
        key={commands.paletteMode}
        api={api}
        mode={commands.paletteMode}
        onModeChange={commands.setPaletteMode}
        onClose={() => commands.setPaletteMode(null)}
        threads={threadSidebarModel.recencyOrder}
        workspaces={threadSidebarModel.folders}
        currentThread={selectedThreadTarget}
        actions={commands.paletteActions}
        fileScope={
          selectedThreadTarget && selectedWorkspace
            ? {
                workspaceId: selectedWorkspace.id,
                label: selectedWorktree?.name ?? selectedWorkspace.name,
                openTabs:
                  workbench.view.files.workspaceId === selectedWorkspace.id
                    ? workbench.view.files.tabs.tabs
                    : [],
              }
            : undefined
        }
        modelScope={
          selectedThreadTarget
            ? {
                options: selectedModelOptions,
                currentProvider: resolvedSessionProvider,
                currentModelId: resolvedSessionModelId,
              }
            : undefined
        }
        onOpenThread={handleSelectSession}
        onOpenWorkspace={wsMenu.selectWorkspace}
        onOpenFile={(path) => {
          if (!selectedWorkspace) return;
          void workbench
            .openFile({ workspaceId: selectedWorkspace.id, path })
            .catch((error: unknown) => {
              console.error("[renderer] open file from palette failed", error);
            });
        }}
        onSelectModel={handleSetSessionModel}
      />
    ) : null;

  if (agentTestOpen) {
    return (
      <AgentTestView
        api={api}
        modelName={selectedSession && resolvedSessionModelId ? resolvedSessionModelId : undefined}
        onBack={() => setAgentTestOpen(false)}
      />
    );
  }

  if (secondarySurfaceView) {
    return (
      <>
        <SecondarySurfaces
          api={api}
          snapshot={snapshot}
          setSnapshot={setSnapshot}
          activeView={secondarySurfaceView}
          rootWorkspaceOptions={rootWorkspaceOptions}
          settingsSection={settingsSection}
          onSelectSettingsSection={setSettingsSection}
          settingsWorkspaceId={settingsWorkspaceId}
          onSelectSettingsWorkspace={setSettingsWorkspaceId}
          skillsWorkspaceId={skillsWorkspaceId}
          onSelectSkillsWorkspace={setSkillsWorkspaceId}
          extensionsWorkspaceId={extensionsWorkspaceId}
          onSelectExtensionsWorkspace={setExtensionsWorkspaceId}
          onBack={() => setActiveView("threads")}
          onSelectView={setActiveView}
          onTrySkill={handleTrySkill}
          onOpenAgentTest={() => setAgentTestOpen(true)}
        />
        {commandPalette}
      </>
    );
  }

  const shellClassName = `shell${snapshot.sidebarCollapsed ? " shell--sidebar-collapsed" : ""}`;
  const runningChats = snapshot.workspaces.reduce(
    (count, workspace) =>
      count +
      workspace.sessions.reduce((sum, session) => sum + (session.status === "running" ? 1 : 0), 0),
    0,
  );

  return (
    <div className={shellClassName} data-platform={api?.platform}>
      {primarySidebarToggleVisible ? (
        <SidebarToggleButton
          collapsed={snapshot.sidebarCollapsed}
          onToggle={commands.togglePrimarySidebar}
          ref={sidebarDrawer.toggleRef}
        />
      ) : null}
      {primarySidebarToggleVisible ? (
        <AppUpdateButton
          runningChats={runningChats}
          state={appUpdate.state}
          onDownload={appUpdate.download}
          onInstall={appUpdate.install}
        />
      ) : null}
      {sidebarPresent ? (
        <Sidebar
          closing={snapshot.sidebarCollapsed}
          activeView={snapshot.activeView}
          selectedWorkspace={selectedWorkspace}
          selectedSession={selectedSession}
          visibleWorkspaces={visibleWorkspaces}
          threadSidebarModel={threadSidebarModel ?? buildThreadSidebarModel(snapshot)}
          threadShortcutOrderRef={threadShortcutOrderRef}
          threadGrouping={snapshot.threadGrouping}
          expandedHistoryProp={expandedHistoryState}
          setExpandedHistoryProp={setExpandedHistoryState}
          onNewProject={() => setProjectModalOpen(true)}
          onNewProjectChat={(project) => {
            openProjectChat(project).catch(reportProjectNavigationError);
          }}
          collapsedWorkspaceIds={snapshot.collapsedWorkspaceIds}
          linkedWorktreeByWorkspaceId={linkedWorktreeByWorkspaceId}
          wsMenu={wsMenu}
          threadMenu={threadMenu}
          api={api}
          setSnapshot={setSnapshot}
          updateSnapshot={updateSnapshot}
          onNewThread={sidebarDrawer.thenDismiss((workspaceId?: string) =>
            newThread.openSurface(
              workspaceId ?? selectedWorkspace?.rootWorkspaceId ?? selectedWorkspace?.id,
            ),
          )}
          onSetActiveView={setActiveView}
          onOpenSettings={openSettings}
          onArchiveSession={threadMenu.archive}
          onSelectSession={sidebarDrawer.thenDismiss(handleSelectSession)}
          onSetSessionPinned={threadMenu.setPinned}
          onUnarchiveSession={threadMenu.restore}
        />
      ) : null}

      <main className={mainClassName} style={workbenchWidth.style}>
        <Topbar
          activeView={snapshot.activeView}
          rootWorkspace={
            snapshot.activeView === "new-thread"
              ? (newThread.workspace ?? rootWorkspace)
              : rootWorkspace
          }
          selectedWorkspace={selectedWorkspace}
          selectedWorktree={selectedWorktree}
          api={api}
          panelAvailable={sidePanelAvailable}
          panelVisible={sidePanelVisible}
          onTogglePanel={commands.toggleSidePanel}
          sessionTitle={
            snapshot.activeView === "threads" && selectedSession ? displayedSessionTitle : undefined
          }
        />

        {snapshot.startupDiagnostics.length > 0 ? (
          <div className="startup-diagnostics" role="status" data-testid="startup-diagnostics">
            <strong>{t("shell.some.saved.workspaces.could.not.be.refreshed")}</strong>
            <span>
              {snapshot.startupDiagnostics
                .map((diagnostic) => {
                  const workspaceName = diagnostic.workspacePath
                    ?.split(/[\\/]/)
                    .filter(Boolean)
                    .at(-1);
                  return workspaceName ? `${workspaceName} is unavailable.` : diagnostic.message;
                })
                .join(" ")}
            </span>
          </div>
        ) : null}

        <>
          {snapshot.activeView === "new-thread" ? (
            rootWorkspaceOptions.length > 0 ? (
              <NewThreadView
                permissionControl={permissionControl(newThread.workspace?.path ?? "", true)}
                workspaces={rootWorkspaceOptions}
                selectedWorkspaceId={newThread.rootWorkspaceId || rootWorkspaceOptions[0]?.id || ""}
                runtime={newThread.runtime}
                environment={newThread.environment}
                prompt={newThread.prompt}
                attachments={newThread.attachments}
                lastError={newThread.composerError}
                provider={newThread.resolvedProvider}
                modelId={newThread.resolvedModelId}
                thinkingLevel={newThread.resolvedThinkingLevel}
                modelOnboarding={newThread.modelOnboarding}
                composerRef={newThread.composerRef}
                activeSlashCommand={newThread.slashMenu.activeSlashFlow?.command}
                activeSlashCommandMeta={newThread.slashMenu.activeSlashFlow?.command?.description}
                slashSections={newThread.slashMenu.slashSections}
                slashOptions={newThread.slashMenu.slashOptions}
                selectedSlashCommand={
                  newThread.slashMenu.activeSlashOptionCommand ??
                  newThread.slashMenu.selectedSlashCommand
                }
                selectedSlashOption={newThread.slashMenu.selectedSlashOption}
                showSlashMenu={newThread.slashMenu.showSlashMenu}
                showSlashOptionMenu={newThread.slashMenu.showSlashOptionMenu}
                slashOptionEmptyState={newThread.slashMenu.slashOptionEmptyState}
                showMentionMenu={newThread.mentionMenu.showMentionMenu}
                mentionOptions={newThread.mentionMenu.mentionOptions}
                selectedMentionIndex={newThread.mentionMenu.selectedIndex}
                onChangePrompt={newThread.setPrompt}
                onSelectEnvironment={newThread.setEnvironment}
                onSelectWorkspace={newThread.selectWorkspace}
                onSetModel={(provider, modelId) => {
                  newThread.setProvider(provider);
                  newThread.setModelId(modelId);
                }}
                onSetThinking={newThread.setThinkingLevel}
                extensionFlags={newThread.extensionFlags}
                onSetExtensionFlag={newThread.setExtensionFlag}
                onOpenModelSettings={(section) => openSettings(newThread.workspace?.id, section)}
                onComposerKeyDown={newThread.handleComposerKeyDown}
                onComposerPaste={newThread.handleComposerPaste}
                onComposerDrop={newThread.handleComposerDrop}
                onClearSlashCommand={newThread.slashMenu.resetSlashUi}
                onSelectSlashCommand={(command) => {
                  newThread.slashMenu.applySlashCommandSelection(command, "click");
                }}
                onSelectSlashOption={newThread.slashMenu.applySlashOptionSelection}
                onSelectMention={newThread.mentionMenu.insertMention}
                onEnableMentionExtension={newThread.mentionMenu.enableMentionExtension}
                onAddAttachments={newThread.addAttachments}
                onRemoveAttachment={newThread.removeAttachment}
                onCropAttachment={(attachmentId, attachment) => {
                  newThread.appendAttachment(attachment);
                  newThread.removeAttachment(attachmentId);
                }}
                onAnnotateAttachment={(attachmentId, attachment, summary) => {
                  newThread.appendAttachment(attachment);
                  newThread.removeAttachment(attachmentId);
                  newThread.setPrompt((current) =>
                    current.trim() ? `${current.trimEnd()}\n\n${summary}` : summary,
                  );
                }}
                onSubmit={newThread.startThread}
              />
            ) : (
              <section className="canvas canvas--empty">
                <div className="empty-panel">
                  <div className="session-header__eyebrow">{t("settings.workspace.label")}</div>
                  <h1>{t("shell.open.a.folder.to.start")}</h1>
                  <p>{t("shell.add.a.project.folder.before.creating.a.new.thread")}</p>
                </div>
              </section>
            )
          ) : selectedWorkspace && selectedSession ? (
            <>
              <section className="canvas canvas--thread">
                <div className="conversation conversation--thread">
                  {showSchemaSkewNotice ? (
                    <div
                      className="schema-skew-notice"
                      role="status"
                      data-testid="schema-skew-notice"
                    >
                      <span className="schema-skew-notice__text">
                        {t(
                          "shell.this.session.was.written.by.a.newer.version.of.pi.some.content.may.not.display.update.pi.g",
                        )}
                      </span>
                      <button
                        type="button"
                        className="schema-skew-notice__dismiss"
                        aria-label={t("shell.dismiss.notice")}
                        onClick={() => dismissSchemaSkewNotice(selectedSessionKey)}
                      >
                        {t("shell.dismiss")}
                      </button>
                    </div>
                  ) : null}
                  <ConversationTimeline
                    key={selectedSessionKey}
                    transcript={pins.timeline}
                    running={selectedSessionRunning}
                    waitingForPermission={
                      selectedSessionRunning && activeExtensionDialog?.kind === "confirm"
                    }
                    isTranscriptLoading={isTranscriptLoading}
                    transcriptFailed={transcriptFailed}
                    onRetryTranscript={desktop.retry}
                    viewport={viewport}
                    threadSearch={threadSearch}
                    onViewFileInDiff={handleViewFileInDiff}
                    onOpenTurnChange={turnChanges.openTurnChange}
                    onLoadTurnFileDiff={turnChanges.loadTurnFileDiff}
                    onOpenWorkspaceFileLine={handleOpenWorkspaceFileLine}
                    onExtensionAction={runExtensionCardAction}
                    extensionToolLabels={extensionToolLabels}
                    workspace={selectedWorkspace}
                    onForkFromMessage={
                      selectedSession.status === "running" ? undefined : openForkModal
                    }
                    onReplayMessage={replayMessage}
                    onDeleteMessage={deleteMessage}
                    annotations={transcriptAnnotations}
                    platform={api?.platform ?? "linux"}
                  />
                </div>
              </section>
              <ComposerPanel
                permissionControl={permissionControl(selectedWorkspace.path)}
                permissionMode={snapshot.agentPermissionMode}
                sandboxAvailable={snapshot.sandboxAvailable}
                // Dev-only: the strip stays out of the user's UI unless PI_GUI_DEV_DIAGNOSTICS=1.
                diagnostics={
                  api && api.devDiagnostics ? { api, transcript: activeTranscript } : undefined
                }
                key={selectedSessionKey}
                preparingTaskDraft={extensionHostActions.preparingTaskDraft}
                activeSlashCommand={slashMenu.activeSlashFlow?.command}
                activeSlashCommandMeta={slashMenu.activeSlashFlow?.command?.description}
                appliedSlashCommand={slashMenu.appliedSlashCommand}
                attachments={composerAttachments}
                composerDraft={composerDraft}
                composerRef={composerRef}
                runtime={selectedModelRuntime}
                usage={
                  selectedSessionKey
                    ? snapshot?.sessionUsageBySession[selectedSessionKey]
                    : undefined
                }
                extensionFlags={snapshot.extensionFlagsBySession[selectedSessionKey]}
                provider={resolvedSessionProvider}
                modelId={resolvedSessionModelId}
                thinkingLevel={resolvedSessionThinkingLevel}
                onClearSlashCommand={slashMenu.resetSlashUi}
                onComposerKeyDown={handleComposerKeyDown}
                onComposerPaste={handleComposerPaste}
                onComposerDrop={handleComposerDrop}
                onPickAttachments={handlePickAttachments}
                onRemoveAttachment={handleRemoveAttachment}
                onCropAttachment={handleCropAttachment}
                onAnnotateAttachment={handleAnnotateAttachment}
                onSelectSlashCommand={(command) => {
                  slashMenu.applySlashCommandSelection(command, "click");
                }}
                onSelectSlashOption={slashMenu.applySlashOptionSelection}
                onSetModel={handleSetSessionModel}
                onSetThinking={handleSetSessionThinking}
                modelOnboarding={selectedSessionModelOnboarding}
                onOpenModelSettings={(section) =>
                  openSettings(selectedWorkspace?.rootWorkspaceId ?? selectedWorkspace?.id, section)
                }
                onSubmit={submitComposerDraft}
                onStop={stopCurrentRun}
                selectedSession={selectedSession}
                nextStepSuggestion={snapshot.composerSuggestionBySession[selectedSessionKey]}
                lastError={snapshot.lastError}
                selectedSlashCommand={
                  slashMenu.activeSlashOptionCommand ?? slashMenu.selectedSlashCommand
                }
                selectedSlashOption={slashMenu.selectedSlashOption}
                slashOptionEmptyState={slashMenu.slashOptionEmptyState}
                setComposerDraft={setComposerDraft}
                showSlashOptionMenu={slashMenu.showSlashOptionMenu}
                showSlashMenu={slashMenu.showSlashMenu}
                slashOptions={slashMenu.slashOptions}
                slashSections={slashMenu.slashSections}
                showMentionMenu={mentionMenu.showMentionMenu}
                mentionOptions={mentionMenu.mentionOptions}
                selectedMentionIndex={mentionMenu.selectedIndex}
                onSelectMention={mentionMenu.insertMention}
                onEnableMentionExtension={mentionMenu.enableMentionExtension}
                pinnedCards={
                  <PinnedCards
                    pins={pins.visiblePins}
                    collapsedPinIds={pins.collapsedPinIds}
                    onToggle={pins.togglePin}
                    onDismiss={pins.dismissPin}
                    onAction={runExtensionCardAction}
                  />
                }
                extensionDock={shownExtensionDock.dock}
                extensionDockExpanded={isSelectedExtensionDockExpanded}
                onToggleExtensionDock={handleToggleExtensionDock}
                onDismissExtensionDock={shownExtensionDock.dismiss}
                extensionNotices={selectedExtensionUi?.notices}
                annotations={transcriptAnnotations}
                {...goalComposerProps}
              />
              {activeExtensionDialog ? (
                <ExtensionDialog
                  dialog={activeExtensionDialog}
                  onRespond={handleRespondToExtensionDialog}
                />
              ) : null}
              {treeModalState.open ? (
                <TreeModal
                  error={treeModalState.error}
                  loading={treeModalState.loading}
                  submitting={treeModalState.submitting}
                  tree={treeModalState.tree}
                  onClose={closeTreeModal}
                  onNavigate={navigateTreeSelection}
                />
              ) : null}
              {forkModalState.open ? (
                <ForkModal
                  error={forkModalState.error}
                  submitting={forkModalState.submitting}
                  messagePreview={forkModalState.messagePreview}
                  canUseWorktree={canUseWorktree}
                  onClose={closeForkModal}
                  onSubmit={handleForkSubmit}
                />
              ) : null}
            </>
          ) : selectedWorkspace ? (
            <WorkspaceWelcome
              workspaceName={selectedWorkspace.name}
              onNewThread={() =>
                newThread.openSurface(selectedWorkspace.rootWorkspaceId ?? selectedWorkspace.id)
              }
            />
          ) : (
            <section className="canvas canvas--empty">
              <div className="empty-panel">
                <div className="session-header__eyebrow">{t("settings.workspace.label")}</div>
                <h1>{t("shell.open.a.folder.to.start")}</h1>
                <p>
                  {t(
                    "shell.add.project.folders.group.sessions.under.them.and.jump.between.threads.from.the.sidebar",
                  )}
                </p>
              </div>
            </section>
          )}
        </>
        {sidePanelPresent && selectedWorkspace && selectedSession ? (
          <Workbench
            style={workbenchWidth.style}
            closing={!sidePanelVisible}
            view={workbench.view}
            platform={api?.platform ?? "linux"}
            tabHintsVisible={sidePanelTabHintsVisible}
            onResize={workbenchWidth.setWidth}
            onPreviewResize={workbenchWidth.previewWidth}
            onTogglePanel={commands.toggleSidePanel}
            extensionViews={extensionViews.views}
            extensionViewsLoading={extensionViews.loading}
            extensionViewsError={extensionViews.error}
            onReloadExtensionViews={extensionViews.reload}
            onOpenTool={workbench.openTool}
            onActivateTool={workbench.activateTool}
            onCloseTool={workbench.closeTool}
            onShowChooser={workbench.showChooser}
            error={workbench.error || extensionHostActions.fileError}
            loading={!workbench.ready}
            onRetryRestore={workbench.retryRestore}
          >
            {activeExtensionView?.state === "ready" && workbenchTarget && api ? (
              <ExtensionViewPanel
                api={api}
                target={workbenchTarget}
                view={activeExtensionView}
                theme={extensionViewTheme}
                onBeforePrepareTaskDraft={extensionHostActions.beforePrepareTaskDraft}
                onPrepareTaskDraftPendingChange={
                  extensionHostActions.handlePrepareTaskDraftPendingChange
                }
              />
            ) : activeTool && activeTool.kind !== "extension" ? (
              renderSessionWorkbenchTools({
                kind: activeTool.kind,
                selectedSessionKey,
                selectedWorkspace,
                selectedSession,
                api,
                workbench,
                diffFileRequest,
                fileWorkbenchContexts,
                filesWorkspace,
                filesWorktree,
                setComposerDraft,
                focusComposer,
              })
            ) : null}
          </Workbench>
        ) : null}
      </main>
      <SidebarDrawerBackdrop drawer={sidebarDrawer} />
      <DeleteChatDialog threadMenu={threadMenu} />
      {projectModalOpen ? (
        <CreateProjectModal
          api={api}
          onClose={() => setProjectModalOpen(false)}
          onCreated={(project) => {
            setProjectModalOpen(false);
            openCreatedProject(project.folderPaths[0] ?? "").catch(reportProjectNavigationError);
          }}
        />
      ) : null}
      {threadSwitcher.state?.overlayVisible ? (
        <ThreadSwitcher state={threadSwitcher.state} onChoose={threadSwitcher.choose} />
      ) : null}
      {commandPalette}
    </div>
  );
}
