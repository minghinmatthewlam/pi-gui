import { ipcMain, shell, dialog, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import path from "node:path";
import type { SessionRef } from "@pi-gui/session-driver";
import type { AgentDiagnostics } from "../../contracts/agent-diagnostics";
import type { AppUpdateState } from "../../contracts/app-update";
import type {
  ComposerAttachment,
  ComposerImageAttachment,
  DesktopAppState,
  WorkspaceSessionTarget,
} from "../../contracts/desktop-state";
import type { CopyImageResult } from "../../contracts/ipc";
import {
  ComposerAttachmentLimitError,
  type ClipboardImageRead,
} from "../../contracts/composer-attachments";
import {
  desktopIpc,
  type ChangedFilesResult,
  type CustomProviderProbeInput,
  type CustomProviderProbeResult,
} from "../../contracts/ipc";
import type { DesktopAppStore } from "../application/app-store";
import {
  decodeCreateProjectInput,
  decodeRenameProjectInput,
  decodeSetProjectFoldersInput,
} from "./request-validation";
import type { NotificationPermissionService } from "../platform/notification-permission";
import type { EditorService } from "../platform/editors/editor-service";
import type { TerminalService } from "../platform/terminal-service";
import type { ThemeManager } from "../platform/theme-manager";
import type { WindowOwner } from "../windows/window-owner";
import type { PendingComposerDraftFlusher } from "../windows/pending-draft-flush";
import { WorkbenchRequests, type WorkbenchOwner } from "./workbench-requests";
import type { DesktopExtensionViewOwner } from "../extensions/extension-view-owner";
import { registerExtensionViewRequests } from "./extension-view-requests";
import { registerReviewRequests, type ReviewRequestsOwner } from "./review-requests";
import { getModelRamLimits, setModelRamLimit } from "../platform/model-ram-limits";
import { saveDiagnosticReport, validateDiagnosticReport } from "../platform/diagnostic-report";
import { readDesktopMemoryUsage } from "../platform/desktop-memory";
import { readSystemTemperature } from "../platform/system-temperature";
import type { NotificationSoundService } from "../platform/notification-sound";
import { mainFrameHandler } from "./main-frame-ipc";
import {
  decodeAgentTestRequest,
  inspectAgentTest,
  saveAgentTestReport,
  promoteAgentTestChange,
} from "../platform/agent-test";
import { assertComposerAttachmentPixels } from "./composer-attachment-pixels";
import type { ActivityHistorySnapshot } from "../../contracts/activity-history";
import { fetchPullRequest } from "../platform/github-pr";
import {
  expectAppView,
  expectBoolean,
  expectComposerAttachments,
  expectCreateSessionInput,
  expectCreateWorktreeInput,
  expectCustomProviderConfig,
  expectCustomProviderProbeInput,
  expectForkThreadInput,
  expectHostUiResponse,
  expectMcpServerExposure,
  expectMcpServerScope,
  expectMcpToolExposure,
  expectMcpToolName,
  expectModelSettingsScopeMode,
  expectAutoCompactThresholdPercent,
  expectNewMcpServerInput,
  expectNavigateSessionTreeOptions,
  expectNonEmptyString,
  expectNotificationPreferences,
  expectOptionalDeliverOptions,
  expectOptionalString,
  expectOptionalThinkingLevel,
  expectRemoveWorktreeInput,
  expectSendChildThreadFollowUpInput,
  expectSaveTaskWorkbenchTemplateInput,
  expectSkillExposure,
  expectSkillSetPatch,
  expectSubagentSettings,
  expectSessionTarget,
  expectRecord,
  expectSetChildSupervisionLoopInput,
  expectStartThreadInput,
  expectString,
  expectStringArray,
  expectTerminalSize,
  expectThemeMode,
  expectThemePresetId,
  expectTextColor,
  expectUiScalePercent,
  expectThreadGrouping,
  expectThinkingLevel,
  expectWorkspaceFileListOptions,
  expectExtensionActionRequest,
} from "./request-validation";
import { runExtensionAction, type AppOperationHost } from "../extensions/app-operations";

type UsageOwner = Pick<DesktopAppStore, "getUsageStats">;

type StateOwner = Pick<
  DesktopAppStore,
  | "getStateForView"
  | "startAgentTest"
  | "getSelectedTranscriptForView"
  | "setActiveView"
  | "setSidebarCollapsed"
  | "setThreadGrouping"
  | "setWorkspaceCollapsed"
  | "setThemeMode"
  | "setThemePresetId"
  | "setUiScalePercent"
  | "setTextColor"
  | "setAutoCompactThresholdPercent"
  | "flushPersistence"
>;

type WorkspaceOwner = Pick<
  DesktopAppStore,
  | "addWorkspace"
  | "selectWorkspace"
  | "renameWorkspace"
  | "removeWorkspace"
  | "reorderWorkspaces"
  | "reorderProjects"
  | "createWorktree"
  | "removeWorktree"
  | "syncCurrentWorkspace"
  | "getWorkspacePath"
  | "getWorkspaceRecords"
>;

type ConversationOwner = Pick<
  DesktopAppStore,
  | "reorderPinnedSessions"
  | "selectSession"
  | "renameSession"
  | "trashSession"
  | "archiveSession"
  | "unarchiveSession"
  | "markSessionRead"
  | "setSessionPinned"
  | "createSession"
  | "startThread"
  | "forkThread"
  | "cancelCurrentRun"
  | "addComposerAttachments"
  | "removeComposerAttachment"
  | "updateComposerDraft"
  | "submitComposer"
  | "composerSubmitNeedsSenderView"
  | "runExtensionCommand"
  | "reportExtensionActionFailure"
  | "getSessionTree"
  | "deleteMessage"
  | "navigateSessionTree"
  | "respondToHostUiRequest"
  | "setSessionModel"
  | "setSessionThinkingLevel"
  | "withError"
>;

type OrchestrationOwner = Pick<
  DesktopAppStore,
  "sendChildThreadFollowUp" | "setChildSupervisionLoop"
>;

type SettingsOwner = Pick<
  DesktopAppStore,
  | "refreshRuntime"
  | "setModelSettingsScopeMode"
  | "setAgentPermissionMode"
  | "setSubagentSettings"
  | "setDefaultModel"
  | "setDefaultThinkingLevel"
  | "loginProvider"
  | "logoutProvider"
  | "setProviderApiKey"
  | "setEnableSkillCommands"
  | "listCustomProviders"
  | "setCustomProvider"
  | "deleteCustomProvider"
  | "setScopedModelPatterns"
  | "setSkillEnabled"
  | "setSkillExposure"
  | "setSkillSetMembership"
  | "createSkillSet"
  | "updateSkillSet"
  | "deleteSkillSet"
  | "setExtensionEnabled"
  | "readAdaptation"
  | "setAdaptationEnabled"
  | "setNoEgressEnabled"
  | "forgetAdaptationNote"
  | "listMcpServers"
  | "addMcpServer"
  | "removeMcpServer"
  | "setMcpServerEnabled"
  | "setMcpServerExposure"
  | "setMcpToolExposure"
  | "setCodemodeAlwaysOn"
  | "setNotificationPreferences"
  | "setIntegratedTerminalShell"
  | "setComposerSuggestionsEnabled"
  | "setModelBehaviorInstructions"
  | "setEnableTransparency"
  | "getSkillFilePath"
  | "getExtensionFilePath"
>;

export type ProjectsOwner = Pick<
  DesktopAppStore,
  "createProject" | "deleteProject" | "renameProject" | "setProjectFolders" | "setProjectPinned"
>;

export interface DesktopIpcOwners {
  readonly state: StateOwner;
  readonly usage: UsageOwner;
  readonly workbench: WorkbenchOwner;
  readonly review: ReviewRequestsOwner;
  readonly extensionViews: DesktopExtensionViewOwner;
  readonly workspace: WorkspaceOwner;
  readonly projects: ProjectsOwner;
  readonly conversation: ConversationOwner;
  readonly orchestration: OrchestrationOwner;
  readonly settings: SettingsOwner;
  readonly composerDraftFlush: Pick<PendingComposerDraftFlusher, "acknowledge" | "flush">;
}

export interface DesktopIpcCapabilities {
  readonly notificationSound: NotificationSoundService;
  readonly ping: () => string;
  readonly theme: ThemeManager;
  readonly editors: EditorService;
  readonly openExternal: (url: string) => Promise<void>;
  readonly pickWorkspace: (window: BrowserWindow) => Promise<DesktopAppState>;
  readonly pickFolder: (window: BrowserWindow) => Promise<string | undefined>;
  readonly createLoginCallbacks: (
    window: BrowserWindow,
  ) => Parameters<DesktopAppStore["loginProvider"]>[2];
  readonly probeCustomProviderModels: (
    input: CustomProviderProbeInput,
  ) => Promise<CustomProviderProbeResult>;
  readonly notificationPermission: () => NotificationPermissionService | undefined;
  readonly terminal: () => TerminalService;
  readonly optionalTerminal: () => TerminalService | undefined;
  readonly setTerminalFocused: (webContentsId: number, focused: boolean) => void;
  readonly setSidePanelFocused: (webContentsId: number, focused: boolean) => void;
  readonly pickComposerAttachments: (
    window: BrowserWindow,
    existing?: readonly ComposerAttachment[],
  ) => Promise<readonly ComposerAttachment[] | undefined>;
  readonly readClipboardImage: () => ClipboardImageRead;
  readonly copyImageToClipboard: (src: string) => Promise<CopyImageResult>;
  readonly captureScreenAttachment: () => Promise<ComposerImageAttachment | null>;
  readonly activityHistory: {
    snapshot(): ActivityHistorySnapshot;
    setEnabled(enabled: boolean): Promise<ActivityHistorySnapshot>;
    clear(): Promise<ActivityHistorySnapshot>;
  };
  readonly validateComposerAttachments: (
    attachments: readonly ComposerAttachment[],
  ) => readonly ComposerAttachment[];
  readonly listWorkspaceFiles: (
    workspacePath: string,
    options?: { readonly force?: boolean },
  ) => Promise<readonly unknown[]>;
  readonly readWorkspaceFile: (workspacePath: string, filePath: string) => Promise<unknown>;
  readonly readWorkspaceImage: (workspacePath: string, filePath: string) => Promise<unknown>;
  readonly revealWorkspaceFile: (workspacePath: string, filePath: string) => Promise<void>;
  readonly getChangedFiles: (workspacePath: string) => Promise<ChangedFilesResult>;
  readonly getFileDiff: (workspacePath: string, filePath: string) => Promise<string>;
  readonly stageFile: (
    workspacePath: string,
    filePath: string,
    options: { readonly sourcePath?: string },
  ) => Promise<void>;
  readonly relaunchApplication: () => void;
  readonly readAppVersion: () => string;
  readonly readAgentDiagnostics: () => Promise<AgentDiagnostics>;
  readonly openAgentDiagnosticsFolder: () => Promise<void>;
  readonly appUpdate: {
    state(): AppUpdateState;
    check(): Promise<AppUpdateState>;
    download(): Promise<AppUpdateState>;
    install(): boolean;
  };
}

export interface RegisterDesktopIpcOptions {
  readonly windows: WindowOwner;
  readonly owners: DesktopIpcOwners;
  readonly capabilities: DesktopIpcCapabilities;
}

function senderWindow(windows: WindowOwner, event: IpcMainInvokeEvent): BrowserWindow {
  return windows.windowForSender(event.sender);
}

export function registerDesktopIpc({
  windows,
  owners,
  capabilities,
}: RegisterDesktopIpcOptions): void {
  const handleMainFrame = mainFrameHandler(windows);
  handleMainFrame(desktopIpc.agentTest, decodeAgentTestRequest, async (input, { event }) => {
    if (input.action === "download") {
      const { filePath, canceled } = await dialog.showSaveDialog(
        windows.windowForSender(event.sender),
        {
          title: "Сохранить отчёт Agent Test",
          defaultPath: `agent-test-${input.runId}.txt`,
          filters: [{ name: "Текстовый отчёт", extensions: ["txt"] }],
        },
      );
      if (!canceled && filePath) await saveAgentTestReport(input.runId, filePath);
      return {};
    }
    if (input.action === "promote") {
      await promoteAgentTestChange(input.changeId);
      return inspectAgentTest({ action: "overview" });
    }
    if (
      input.action !== "run" &&
      input.action !== "baseline" &&
      input.action !== "red" &&
      input.action !== "verify"
    )
      return inspectAgentTest(input);
    const view = windows.viewForSender(event.sender);
    await owners.state.startAgentTest(
      view.selectedWorkspaceId || "",
      view.selectedSessionId || "",
      input,
    );
    return inspectAgentTest({ action: "overview" });
  });
  handleMainFrame(
    desktopIpc.getNotificationSound,
    () => undefined,
    () => capabilities.notificationSound.current(),
  );
  handleMainFrame(
    desktopIpc.chooseNotificationSound,
    () => undefined,
    (_, { window }) => capabilities.notificationSound.choose(window),
  );
  handleMainFrame(
    desktopIpc.resetNotificationSound,
    () => undefined,
    () => capabilities.notificationSound.reset(),
  );
  handleMainFrame(desktopIpc.getModelRamLimits, () => undefined, getModelRamLimits);
  handleMainFrame(
    desktopIpc.setModelRamLimit,
    (raw) => {
      if (
        !raw ||
        typeof raw !== "object" ||
        !("modelId" in raw) ||
        typeof raw.modelId !== "string" ||
        !("limit" in raw) ||
        (raw.limit !== null && typeof raw.limit !== "number")
      ) {
        throw new Error("Invalid model RAM limit.");
      }
      return { modelId: raw.modelId, limit: raw.limit };
    },
    ({ modelId, limit }) => setModelRamLimit(modelId, limit),
  );
  ipcMain.handle(desktopIpc.readUsageStats, () => owners.usage.getUsageStats());
  handleMainFrame(
    desktopIpc.readMemoryUsage,
    () => undefined,
    (_, { window }) => readDesktopMemoryUsage(window.isVisible() && !window.isMinimized()),
  );
  handleMainFrame(
    desktopIpc.readSystemTemperature,
    () => undefined,
    () => readSystemTemperature(),
  );
  handleMainFrame(desktopIpc.saveDiagnosticReport, validateDiagnosticReport, (json, { window }) =>
    saveDiagnosticReport(window, json),
  );
  handleMainFrame(
    desktopIpc.getAgentDiagnostics,
    () => undefined,
    () => capabilities.readAgentDiagnostics(),
  );
  handleMainFrame(
    desktopIpc.openAgentDiagnosticsFolder,
    () => undefined,
    () => capabilities.openAgentDiagnosticsFolder(),
  );
  handleMainFrame(
    desktopIpc.getAppVersion,
    () => undefined,
    () => capabilities.readAppVersion(),
  );
  registerReviewRequests(handleMainFrame, owners.review);
  registerExtensionViewRequests(handleMainFrame, windows, owners.extensionViews);
  const workbench = new WorkbenchRequests(owners.workbench);
  const workbenchSenders = new WeakSet<Electron.WebContents>();
  const trackWorkbenchSender = (sender: Electron.WebContents) => {
    if (!workbenchSenders.has(sender)) {
      workbenchSenders.add(sender);
      sender.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) workbench.resetRenderer(sender);
      });
      sender.once("destroyed", () => workbench.resetRenderer(sender));
    }
    return sender;
  };
  handleMainFrame(desktopIpc.getTaskWorkbenchTemplate, expectSessionTarget, (target, request) => {
    trackWorkbenchSender(request.contents);
    return workbench.get(target);
  });
  handleMainFrame(
    desktopIpc.saveTaskWorkbenchTemplate,
    expectSaveTaskWorkbenchTemplateInput,
    (input, request) => workbench.save(trackWorkbenchSender(request.contents), input),
  );
  const run = (event: IpcMainInvokeEvent, action: () => Promise<DesktopAppState>) =>
    windows.runStateAction(senderWindow(windows, event), action);
  const immediate = (event: IpcMainInvokeEvent, action: () => Promise<DesktopAppState>) =>
    windows.runImmediateStateAction(senderWindow(windows, event), action);
  const requireWorkspacePath = (event: IpcMainInvokeEvent, rawWorkspaceId: unknown): string => {
    windows.windowForSender(event.sender);
    const workspaceId = expectNonEmptyString(rawWorkspaceId, "workspaceId");
    const workspacePath = owners.workspace.getWorkspacePath(workspaceId);
    if (!workspacePath) {
      throw new Error(`Unknown workspace: ${workspaceId}`);
    }
    return workspacePath;
  };
  const reportLimit = (event: IpcMainInvokeEvent, error: ComposerAttachmentLimitError) =>
    run(event, () => owners.conversation.withError(error));
  const runCatchingLimits = async (
    event: IpcMainInvokeEvent,
    action: () => Promise<DesktopAppState>,
  ): Promise<DesktopAppState> => {
    try {
      return await action();
    } catch (error) {
      if (error instanceof ComposerAttachmentLimitError) {
        return reportLimit(event, error);
      }
      throw error;
    }
  };

  ipcMain.handle(desktopIpc.ping, (event) => {
    windows.windowForSender(event.sender);
    return capabilities.ping();
  });
  ipcMain.handle(desktopIpc.getThemeMode, (event) => {
    windows.windowForSender(event.sender);
    return capabilities.theme.getMode();
  });
  ipcMain.handle(desktopIpc.getResolvedTheme, (event) => {
    windows.windowForSender(event.sender);
    return capabilities.theme.getResolvedTheme();
  });
  ipcMain.handle(desktopIpc.setThemeMode, (event, rawMode: unknown) => {
    windows.windowForSender(event.sender);
    const mode = expectThemeMode(rawMode);
    // The store subscription re-points the theme manager, so every window and
    // the native window background follow the new mode without a restart.
    return run(event, () => owners.state.setThemeMode(mode));
  });
  ipcMain.handle(desktopIpc.setThemePresetId, (event, rawPresetId: unknown) => {
    const presetId = expectThemePresetId(rawPresetId);
    return run(event, () => owners.state.setThemePresetId(presetId));
  });
  ipcMain.handle(desktopIpc.setUiScalePercent, (event, rawPercent: unknown) => {
    windows.windowForSender(event.sender);
    const percent = expectUiScalePercent(rawPercent);
    return run(event, () => owners.state.setUiScalePercent(percent));
  });
  ipcMain.handle(desktopIpc.setTextColor, (event, rawColor: unknown) => {
    windows.windowForSender(event.sender);
    const color = expectTextColor(rawColor);
    return run(event, () => owners.state.setTextColor(color));
  });
  ipcMain.handle(desktopIpc.setAutoCompactThresholdPercent, (event, rawPercent: unknown) => {
    windows.windowForSender(event.sender);
    const percent = expectAutoCompactThresholdPercent(rawPercent);
    return run(event, () => owners.state.setAutoCompactThresholdPercent(percent));
  });
  ipcMain.handle(desktopIpc.openExternal, (event, rawUrl: unknown) => {
    windows.windowForSender(event.sender);
    return capabilities.openExternal(expectString(rawUrl, "url"));
  });
  ipcMain.handle(desktopIpc.relaunchApplication, (event) => {
    windows.windowForSender(event.sender);
    capabilities.relaunchApplication();
  });
  ipcMain.handle(desktopIpc.stateRequest, (event) =>
    owners.state.getStateForView(windows.viewForSender(event.sender)),
  );
  ipcMain.handle(desktopIpc.selectedTranscriptRequest, (event) =>
    owners.state.getSelectedTranscriptForView(windows.viewForSender(event.sender)),
  );
  ipcMain.on(desktopIpc.selectedTranscriptResend, (event) => {
    windows.resendSelectedTranscript(event.sender);
  });

  ipcMain.handle(desktopIpc.addWorkspacePath, (event, rawPath: unknown) =>
    run(event, () => owners.workspace.addWorkspace(expectNonEmptyString(rawPath, "workspacePath"))),
  );
  ipcMain.handle(desktopIpc.pickWorkspace, (event) =>
    capabilities.pickWorkspace(senderWindow(windows, event)),
  );
  ipcMain.handle(desktopIpc.createProject, (event, rawInput: unknown) =>
    run(event, () => owners.projects.createProject(decodeCreateProjectInput(rawInput))),
  );
  handleMainFrame(
    desktopIpc.deleteProject,
    (raw) => {
      const input = expectRecord(raw, "deleteProject");
      return {
        projectId: expectNonEmptyString(input.projectId, "projectId"),
        deleteChats: expectBoolean(input.deleteChats, "deleteChats"),
      };
    },
    ({ projectId, deleteChats }, { window }) =>
      windows.runStateAction(window, () =>
        owners.projects.deleteProject(projectId, deleteChats, (sessionPath) =>
          shell.trashItem(sessionPath),
        ),
      ),
  );
  handleMainFrame(
    desktopIpc.setProjectPinned,
    (raw) => {
      const input = expectRecord(raw, "setProjectPinned");
      return {
        projectId: expectNonEmptyString(input.projectId, "projectId"),
        pinned: expectBoolean(input.pinned, "pinned"),
      };
    },
    ({ projectId, pinned }, { window }) =>
      windows.runStateAction(window, () => owners.projects.setProjectPinned(projectId, pinned)),
  );
  ipcMain.handle(desktopIpc.renameProject, (event, rawInput: unknown) =>
    run(event, () => owners.projects.renameProject(decodeRenameProjectInput(rawInput))),
  );
  ipcMain.handle(desktopIpc.setProjectFolders, (event, rawInput: unknown) =>
    run(event, () => owners.projects.setProjectFolders(decodeSetProjectFoldersInput(rawInput))),
  );
  ipcMain.handle(desktopIpc.pickFolder, (event) =>
    capabilities.pickFolder(senderWindow(windows, event)),
  );
  ipcMain.handle(desktopIpc.selectWorkspace, (event, rawWorkspaceId: unknown) =>
    run(event, () =>
      owners.workspace.selectWorkspace(expectNonEmptyString(rawWorkspaceId, "workspaceId")),
    ),
  );
  ipcMain.handle(
    desktopIpc.renameWorkspace,
    (event, rawWorkspaceId: unknown, rawDisplayName: unknown) =>
      run(event, () =>
        owners.workspace.renameWorkspace(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectString(rawDisplayName, "displayName"),
        ),
      ),
  );
  ipcMain.handle(desktopIpc.removeWorkspace, (event, rawWorkspaceId: unknown) =>
    run(event, () =>
      owners.workspace.removeWorkspace(expectNonEmptyString(rawWorkspaceId, "workspaceId")),
    ),
  );
  ipcMain.handle(desktopIpc.reorderWorkspaces, (event, rawOrder: unknown) =>
    run(event, () => owners.workspace.reorderWorkspaces(expectStringArray(rawOrder, "order"))),
  );
  ipcMain.handle(desktopIpc.reorderProjects, (event, rawOrder: unknown) =>
    run(event, () => owners.workspace.reorderProjects(expectStringArray(rawOrder, "order"))),
  );
  ipcMain.handle(desktopIpc.reorderPinnedSessions, (event, rawOrder: unknown) =>
    run(event, () =>
      owners.conversation.reorderPinnedSessions(expectStringArray(rawOrder, "order")),
    ),
  );
  ipcMain.handle(desktopIpc.openWorkspaceInFinder, async (event, rawWorkspaceId: unknown) => {
    await shell.openPath(requireWorkspacePath(event, rawWorkspaceId));
  });
  ipcMain.handle(desktopIpc.listEditors, (event) => {
    windows.windowForSender(event.sender);
    return capabilities.editors.list();
  });
  ipcMain.handle(desktopIpc.setPreferredEditor, (event, rawEditorId: unknown) => {
    windows.windowForSender(event.sender);
    return capabilities.editors.select(expectNonEmptyString(rawEditorId, "editorId"));
  });
  ipcMain.handle(
    desktopIpc.openWorkspaceInEditor,
    async (event, rawWorkspaceId: unknown, rawEditorId: unknown) => {
      const workspacePath = requireWorkspacePath(event, rawWorkspaceId);
      const editorId = expectNonEmptyString(rawEditorId, "editorId");
      return capabilities.editors.open(workspacePath, editorId);
    },
  );
  ipcMain.handle(desktopIpc.createWorktree, (event, rawInput: unknown) =>
    run(event, () => owners.workspace.createWorktree(expectCreateWorktreeInput(rawInput))),
  );
  ipcMain.handle(desktopIpc.removeWorktree, (event, rawInput: unknown) =>
    run(event, () => owners.workspace.removeWorktree(expectRemoveWorktreeInput(rawInput))),
  );
  ipcMain.handle(desktopIpc.syncCurrentWorkspace, (event) =>
    run(event, () => owners.workspace.syncCurrentWorkspace()),
  );

  ipcMain.handle(desktopIpc.selectSession, (event, rawTarget: unknown) => {
    const target = expectSessionTarget(rawTarget);
    return run(event, () => owners.conversation.selectSession(target));
  });
  ipcMain.handle(desktopIpc.renameSession, (event, rawTarget: unknown, rawTitle: unknown) => {
    const target = expectSessionTarget(rawTarget);
    const title = expectString(rawTitle, "title");
    return run(event, () => owners.conversation.renameSession(target, title));
  });
  handleMainFrame(desktopIpc.trashSession, expectSessionTarget, (target, { window }) =>
    windows.runStateAction(window, () =>
      owners.conversation.trashSession(target, (path) => shell.trashItem(path)),
    ),
  );
  ipcMain.handle(desktopIpc.archiveSession, (event, rawTarget: unknown) => {
    const target = expectSessionTarget(rawTarget);
    return run(event, () => owners.conversation.archiveSession(target));
  });
  ipcMain.handle(desktopIpc.unarchiveSession, (event, rawTarget: unknown) => {
    const target = expectSessionTarget(rawTarget);
    return run(event, () => owners.conversation.unarchiveSession(target));
  });
  ipcMain.handle(desktopIpc.markSessionRead, (event, rawTarget: unknown) => {
    const target = expectSessionTarget(rawTarget);
    return run(event, () => owners.conversation.markSessionRead(target));
  });
  ipcMain.handle(desktopIpc.setSessionPinned, (event, rawTarget: unknown, rawPinned: unknown) => {
    const target = expectSessionTarget(rawTarget);
    const pinned = expectBoolean(rawPinned, "pinned");
    // Pin metadata has an explicit target and must not wait for an active prompt to finish.
    return immediate(event, () => owners.conversation.setSessionPinned(target, pinned));
  });
  ipcMain.handle(desktopIpc.setActiveView, (event, rawView: unknown) => {
    const view = expectAppView(rawView);
    return run(event, () => owners.state.setActiveView(view));
  });
  ipcMain.handle(desktopIpc.setSidebarCollapsed, (event, rawCollapsed: unknown) =>
    run(event, () => owners.state.setSidebarCollapsed(expectBoolean(rawCollapsed, "collapsed"))),
  );
  ipcMain.handle(desktopIpc.setThreadGrouping, (event, rawGrouping: unknown) =>
    run(event, () => owners.state.setThreadGrouping(expectThreadGrouping(rawGrouping))),
  );
  ipcMain.handle(
    desktopIpc.setWorkspaceCollapsed,
    (event, rawWorkspaceId: unknown, rawCollapsed: unknown) => {
      const workspaceId = expectNonEmptyString(rawWorkspaceId, "workspaceId");
      const collapsed = expectBoolean(rawCollapsed, "collapsed");
      return run(event, () => owners.state.setWorkspaceCollapsed(workspaceId, collapsed));
    },
  );

  ipcMain.handle(
    desktopIpc.refreshRuntime,
    (event, rawWorkspaceId: unknown, discoverLocalModels: unknown) =>
      run(event, () =>
        owners.settings.refreshRuntime(
          expectOptionalString(rawWorkspaceId, "workspaceId"),
          discoverLocalModels === true,
        ),
      ),
  );
  ipcMain.handle(desktopIpc.setModelSettingsScopeMode, (event, rawMode: unknown) => {
    const mode = expectModelSettingsScopeMode(rawMode);
    return run(event, () => owners.settings.setModelSettingsScopeMode(mode));
  });
  ipcMain.handle(desktopIpc.setAgentPermissionMode, (event, mode: unknown) => {
    if (mode !== "ask" && mode !== "auto" && mode !== "full")
      throw new TypeError("Permission mode must be ask, auto or full.");
    return run(event, () => owners.settings.setAgentPermissionMode(mode));
  });
  ipcMain.handle(desktopIpc.setSubagentSettings, (event, settings: unknown) =>
    run(event, () => owners.settings.setSubagentSettings(expectSubagentSettings(settings))),
  );
  ipcMain.handle(
    desktopIpc.setSessionModel,
    (
      event,
      rawWorkspaceId: unknown,
      rawSessionId: unknown,
      rawProvider: unknown,
      rawModel: unknown,
    ) =>
      run(event, () =>
        owners.conversation.setSessionModel(
          {
            workspaceId: expectNonEmptyString(rawWorkspaceId, "workspaceId"),
            sessionId: expectNonEmptyString(rawSessionId, "sessionId"),
          },
          expectNonEmptyString(rawProvider, "provider"),
          expectNonEmptyString(rawModel, "modelId"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setDefaultModel,
    (event, rawWorkspaceId: unknown, rawProvider: unknown, rawModel: unknown) =>
      run(event, () =>
        owners.settings.setDefaultModel(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawProvider, "provider"),
          expectNonEmptyString(rawModel, "modelId"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setDefaultThinkingLevel,
    (event, rawWorkspaceId: unknown, thinkingLevel: unknown) =>
      run(event, () =>
        owners.settings.setDefaultThinkingLevel(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectOptionalThinkingLevel(thinkingLevel),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setSessionThinkingLevel,
    (event, rawWorkspaceId: unknown, rawSessionId: unknown, thinkingLevel: unknown) =>
      run(event, () =>
        owners.conversation.setSessionThinkingLevel(
          {
            workspaceId: expectNonEmptyString(rawWorkspaceId, "workspaceId"),
            sessionId: expectNonEmptyString(rawSessionId, "sessionId"),
          },
          expectThinkingLevel(thinkingLevel),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.loginProvider,
    (event, rawWorkspaceId: unknown, rawProviderId: unknown) => {
      const window = senderWindow(windows, event);
      return windows.runUnscopedStateAction(window, () =>
        owners.settings.loginProvider(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawProviderId, "providerId"),
          capabilities.createLoginCallbacks(window),
        ),
      );
    },
  );
  ipcMain.handle(
    desktopIpc.logoutProvider,
    (event, rawWorkspaceId: unknown, rawProviderId: unknown) =>
      run(event, () =>
        owners.settings.logoutProvider(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawProviderId, "providerId"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setProviderApiKey,
    (event, rawWorkspaceId: unknown, rawProviderId: unknown, rawApiKey: unknown) =>
      run(event, () =>
        owners.settings.setProviderApiKey(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawProviderId, "providerId"),
          expectString(rawApiKey, "apiKey"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setEnableSkillCommands,
    (event, rawWorkspaceId: unknown, rawEnabled: unknown) =>
      run(event, () =>
        owners.settings.setEnableSkillCommands(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectBoolean(rawEnabled, "enabled"),
        ),
      ),
  );
  ipcMain.handle(desktopIpc.listCustomProviders, (event) => {
    windows.windowForSender(event.sender);
    return owners.settings.listCustomProviders();
  });
  ipcMain.handle(
    desktopIpc.setCustomProvider,
    (event, rawWorkspaceId: unknown, rawConfig: unknown) =>
      run(event, () =>
        owners.settings.setCustomProvider(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectCustomProviderConfig(rawConfig),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.deleteCustomProvider,
    (event, rawWorkspaceId: unknown, rawProviderId: unknown) =>
      run(event, () =>
        owners.settings.deleteCustomProvider(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawProviderId, "providerId"),
        ),
      ),
  );
  ipcMain.handle(desktopIpc.probeCustomProviderModels, (event, rawInput: unknown) => {
    windows.windowForSender(event.sender);
    return capabilities.probeCustomProviderModels(expectCustomProviderProbeInput(rawInput));
  });
  ipcMain.handle(
    desktopIpc.setScopedModelPatterns,
    (event, rawWorkspaceId: unknown, rawPatterns: unknown) =>
      run(event, () =>
        owners.settings.setScopedModelPatterns(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectStringArray(rawPatterns, "patterns"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setSkillEnabled,
    (event, rawWorkspaceId: unknown, rawFilePath: unknown, rawEnabled: unknown) =>
      run(event, () =>
        owners.settings.setSkillEnabled(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawFilePath, "filePath"),
          expectBoolean(rawEnabled, "enabled"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setSkillExposure,
    (event, rawWorkspaceId: unknown, rawFilePath: unknown, rawExposure: unknown) =>
      run(event, () =>
        owners.settings.setSkillExposure(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawFilePath, "filePath"),
          expectSkillExposure(rawExposure, "exposure", true) as
            "catalog" | "deferred" | "off" | null,
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setSkillSetMembership,
    (event, rawWorkspaceId: unknown, rawFilePath: unknown, rawSetId: unknown) =>
      run(event, () =>
        owners.settings.setSkillSetMembership(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawFilePath, "filePath"),
          expectNonEmptyString(rawSetId, "setId"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.createSkillSet,
    (event, rawWorkspaceId: unknown, rawName: unknown, rawMode: unknown) =>
      run(event, () =>
        owners.settings.createSkillSet(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawName, "name"),
          expectSkillExposure(rawMode, "mode") as "catalog" | "deferred" | "off",
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.updateSkillSet,
    (event, rawWorkspaceId: unknown, rawSetId: unknown, rawPatch: unknown) =>
      run(event, () =>
        owners.settings.updateSkillSet(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawSetId, "setId"),
          expectSkillSetPatch(rawPatch),
        ),
      ),
  );
  ipcMain.handle(desktopIpc.deleteSkillSet, (event, rawWorkspaceId: unknown, rawSetId: unknown) =>
    run(event, () =>
      owners.settings.deleteSkillSet(
        expectNonEmptyString(rawWorkspaceId, "workspaceId"),
        expectNonEmptyString(rawSetId, "setId"),
      ),
    ),
  );
  ipcMain.handle(
    desktopIpc.setExtensionEnabled,
    (event, rawWorkspaceId: unknown, rawFilePath: unknown, rawEnabled: unknown) =>
      run(event, () =>
        owners.settings.setExtensionEnabled(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawFilePath, "filePath"),
          expectBoolean(rawEnabled, "enabled"),
        ),
      ),
  );
  ipcMain.handle(desktopIpc.listMcpServers, (event, rawWorkspaceId: unknown) => {
    windows.windowForSender(event.sender);
    return owners.settings.listMcpServers(expectNonEmptyString(rawWorkspaceId, "workspaceId"));
  });
  ipcMain.handle(desktopIpc.readAdaptation, (event, rawWorkspaceId: unknown) => {
    windows.windowForSender(event.sender);
    return owners.settings.readAdaptation(expectNonEmptyString(rawWorkspaceId, "workspaceId"));
  });
  ipcMain.handle(desktopIpc.setAdaptationEnabled, (event, rawEnabled: unknown) => {
    windows.windowForSender(event.sender);
    if (typeof rawEnabled !== "boolean") throw new Error("enabled must be a boolean.");
    return owners.settings.setAdaptationEnabled(rawEnabled);
  });
  ipcMain.handle(desktopIpc.setNoEgressEnabled, (event, rawEnabled: unknown) => {
    windows.windowForSender(event.sender);
    if (typeof rawEnabled !== "boolean") throw new Error("enabled must be a boolean.");
    return owners.settings.setNoEgressEnabled(rawEnabled);
  });
  ipcMain.handle(
    desktopIpc.forgetAdaptationNote,
    (event, rawWorkspaceId: unknown, rawNoteId: unknown) => {
      windows.windowForSender(event.sender);
      return owners.settings.forgetAdaptationNote(
        expectNonEmptyString(rawWorkspaceId, "workspaceId"),
        expectNonEmptyString(rawNoteId, "noteId"),
      );
    },
  );
  ipcMain.handle(desktopIpc.addMcpServer, (event, rawWorkspaceId: unknown, rawServer: unknown) =>
    run(event, () =>
      owners.settings.addMcpServer(
        expectNonEmptyString(rawWorkspaceId, "workspaceId"),
        expectNewMcpServerInput(rawServer),
      ),
    ),
  );
  ipcMain.handle(desktopIpc.removeMcpServer, (event, rawWorkspaceId: unknown, rawName: unknown) =>
    run(event, () =>
      owners.settings.removeMcpServer(
        expectNonEmptyString(rawWorkspaceId, "workspaceId"),
        expectNonEmptyString(rawName, "name"),
      ),
    ),
  );
  ipcMain.handle(
    desktopIpc.setMcpServerEnabled,
    (event, rawWorkspaceId: unknown, rawScope: unknown, rawName: unknown, rawEnabled: unknown) =>
      run(event, () =>
        owners.settings.setMcpServerEnabled(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectMcpServerScope(rawScope),
          expectNonEmptyString(rawName, "name"),
          expectBoolean(rawEnabled, "enabled"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setMcpServerExposure,
    (event, rawWorkspaceId: unknown, rawScope: unknown, rawName: unknown, rawExposure: unknown) =>
      run(event, () =>
        owners.settings.setMcpServerExposure(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectMcpServerScope(rawScope),
          expectNonEmptyString(rawName, "name"),
          expectMcpServerExposure(rawExposure),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setMcpToolExposure,
    (
      event,
      rawWorkspaceId: unknown,
      rawScope: unknown,
      rawName: unknown,
      rawTool: unknown,
      rawExposure: unknown,
    ) =>
      run(event, () =>
        owners.settings.setMcpToolExposure(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectMcpServerScope(rawScope),
          expectNonEmptyString(rawName, "name"),
          expectMcpToolName(rawTool),
          expectMcpToolExposure(rawExposure),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.setCodemodeAlwaysOn,
    (event, rawWorkspaceId: unknown, rawAlwaysOn: unknown) =>
      run(event, () =>
        owners.settings.setCodemodeAlwaysOn(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectBoolean(rawAlwaysOn, "alwaysOn"),
        ),
      ),
  );
  ipcMain.handle(
    desktopIpc.respondToHostUiRequest,
    (event, rawWorkspaceId: unknown, rawSessionId: unknown, rawResponse: unknown) =>
      immediate(event, () =>
        owners.conversation.respondToHostUiRequest(
          {
            workspaceId: expectNonEmptyString(rawWorkspaceId, "workspaceId"),
            sessionId: expectNonEmptyString(rawSessionId, "sessionId"),
          },
          expectHostUiResponse(rawResponse),
        ),
      ),
  );
  ipcMain.handle(desktopIpc.setNotificationPreferences, (event, rawPreferences: unknown) =>
    run(event, () =>
      owners.settings.setNotificationPreferences(expectNotificationPreferences(rawPreferences)),
    ),
  );
  ipcMain.handle(desktopIpc.setIntegratedTerminalShell, (event, rawShellPath: unknown) =>
    run(event, () =>
      owners.settings.setIntegratedTerminalShell(expectString(rawShellPath, "shellPath")),
    ),
  );
  ipcMain.handle(desktopIpc.setComposerSuggestionsEnabled, (event, rawEnabled: unknown) =>
    run(event, () =>
      owners.settings.setComposerSuggestionsEnabled(expectBoolean(rawEnabled, "enabled")),
    ),
  );
  ipcMain.handle(desktopIpc.setModelBehaviorInstructions, (event, rawInstructions: unknown) =>
    run(event, () =>
      owners.settings.setModelBehaviorInstructions(expectString(rawInstructions, "instructions")),
    ),
  );
  ipcMain.handle(desktopIpc.setEnableTransparency, async (event, rawEnabled: unknown) => {
    const window = senderWindow(windows, event);
    const enabled = expectBoolean(rawEnabled, "enabled");
    return windows.runUnscopedStateAction(window, async () => {
      const state = await owners.settings.setEnableTransparency(enabled);
      return state;
    });
  });

  registerTerminalIpc(windows, capabilities);

  ipcMain.handle(desktopIpc.getNotificationPermissionStatus, (event) => {
    windows.windowForSender(event.sender);
    return capabilities.notificationPermission()?.getCurrentStatus() ?? Promise.resolve("unknown");
  });
  ipcMain.handle(desktopIpc.requestNotificationPermission, (event) => {
    windows.windowForSender(event.sender);
    return capabilities.notificationPermission()?.requestPermission() ?? Promise.resolve("unknown");
  });
  ipcMain.handle(desktopIpc.openSystemNotificationSettings, (event) => {
    windows.windowForSender(event.sender);
    return capabilities.notificationPermission()?.openSystemSettings() ?? Promise.resolve();
  });

  ipcMain.handle(desktopIpc.createSession, (event, rawInput: unknown) =>
    run(event, () => owners.conversation.createSession(expectCreateSessionInput(rawInput))),
  );
  ipcMain.handle(desktopIpc.startThread, (event, rawInput: unknown) => {
    const input = expectStartThreadInput(rawInput);
    if (input.attachments?.length) {
      assertComposerAttachmentPixels(input.attachments);
    }
    return run(event, () => owners.conversation.startThread(input));
  });
  ipcMain.handle(desktopIpc.forkThread, (event, rawInput: unknown) =>
    run(event, () => owners.conversation.forkThread(expectForkThreadInput(rawInput))),
  );
  ipcMain.handle(desktopIpc.sendChildThreadFollowUp, (event, rawInput: unknown) =>
    run(event, () =>
      owners.orchestration.sendChildThreadFollowUp(expectSendChildThreadFollowUpInput(rawInput)),
    ),
  );
  ipcMain.handle(desktopIpc.setChildSupervisionLoop, (event, rawInput: unknown) =>
    run(event, () =>
      owners.orchestration.setChildSupervisionLoop(expectSetChildSupervisionLoopInput(rawInput)),
    ),
  );
  ipcMain.handle(
    desktopIpc.openSkillInFinder,
    (event, rawWorkspaceId: unknown, rawFilePath: unknown) => {
      windows.windowForSender(event.sender);
      return openOwnedFileInFinder(
        owners.settings.getSkillFilePath(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawFilePath, "filePath"),
        ),
        expectString(rawFilePath, "filePath"),
        "skill",
      );
    },
  );
  ipcMain.handle(
    desktopIpc.openExtensionInFinder,
    (event, rawWorkspaceId: unknown, rawFilePath: unknown) => {
      windows.windowForSender(event.sender);
      return openOwnedFileInFinder(
        owners.settings.getExtensionFilePath(
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawFilePath, "filePath"),
        ),
        expectString(rawFilePath, "filePath"),
        "extension",
      );
    },
  );

  ipcMain.handle(desktopIpc.cancelCurrentRun, (event) => {
    const target = windows.targetForSender(event.sender);
    // A long slash command can still own the serialized action queue.
    // Stop must bypass that queue and cancel the captured target immediately.
    return immediate(event, () => owners.conversation.cancelCurrentRun(target));
  });
  ipcMain.handle(desktopIpc.pickComposerAttachments, (event) =>
    runCatchingLimits(event, async () => {
      const window = senderWindow(windows, event);
      const target = windows.targetForSender(event.sender);
      const existing = (await windows.stateForWindow(window)).composerAttachments ?? [];
      const attachments = await capabilities.pickComposerAttachments(window, existing);
      if (!attachments?.length) {
        return windows.stateForWindow(window);
      }
      assertComposerAttachmentPixels(attachments);
      return windows.runStateAction(window, () =>
        owners.conversation.addComposerAttachments(target, attachments),
      );
    }),
  );
  ipcMain.handle(desktopIpc.fetchPullRequest, async (event, reference: unknown) => {
    windows.windowForSender(event.sender);
    const target = windows.targetForSender(event.sender);
    const workspacePath = target
      ? owners.workspace.getWorkspacePath(target.workspaceId)
      : undefined;
    if (!workspacePath) throw new Error("No workspace is open for this thread.");
    return fetchPullRequest(expectNonEmptyString(reference, "pull request"), workspacePath);
  });
  ipcMain.handle(desktopIpc.getActivityHistory, (event) => {
    windows.windowForSender(event.sender);
    return capabilities.activityHistory.snapshot();
  });
  ipcMain.handle(desktopIpc.setActivityHistoryEnabled, (event, enabled: unknown) => {
    windows.windowForSender(event.sender);
    return capabilities.activityHistory.setEnabled(enabled === true);
  });
  ipcMain.handle(desktopIpc.clearActivityHistory, (event) => {
    windows.windowForSender(event.sender);
    return capabilities.activityHistory.clear();
  });
  ipcMain.handle(desktopIpc.captureScreenAttachment, (event) =>
    runCatchingLimits(event, async () => {
      const window = senderWindow(windows, event);
      const target = windows.targetForSender(event.sender);
      const attachment = await capabilities.captureScreenAttachment();
      if (!attachment) return windows.stateForWindow(window);
      assertComposerAttachmentPixels([attachment]);
      return windows.runStateAction(window, () =>
        owners.conversation.addComposerAttachments(target, [attachment]),
      );
    }),
  );
  ipcMain.handle(desktopIpc.copyImageToClipboard, async (event, raw: unknown) => {
    windows.windowForSender(event.sender);
    if (typeof raw !== "string" || raw.length > 16 * 1024 * 1024)
      return { ok: false, error: "invalid image source" };
    return capabilities.copyImageToClipboard(raw);
  });
  ipcMain.on(desktopIpc.readClipboardImage, (event) => {
    windows.windowForSender(event.sender);
    event.returnValue = capabilities.readClipboardImage();
  });
  ipcMain.handle(desktopIpc.addComposerAttachments, (event, rawAttachments: unknown) =>
    runCatchingLimits(event, () => {
      const target = windows.targetForSender(event.sender);
      const attachments = capabilities.validateComposerAttachments(
        expectComposerAttachments(rawAttachments),
      );
      assertComposerAttachmentPixels(attachments);
      return run(event, () => owners.conversation.addComposerAttachments(target, attachments));
    }),
  );
  ipcMain.handle(desktopIpc.removeComposerAttachment, (event, rawAttachmentId: unknown) => {
    const target = windows.targetForSender(event.sender);
    return run(event, () =>
      owners.conversation.removeComposerAttachment(
        target,
        expectNonEmptyString(rawAttachmentId, "attachmentId"),
      ),
    );
  });
  handleMainFrame(
    desktopIpc.persistComposerDraft,
    (raw) => {
      const input = expectRecord(raw, "composer draft");
      return {
        target: expectSessionTarget(input.target),
        draft: expectString(input.draft, "draft"),
      };
    },
    async ({ target, draft }, { event, window }) => {
      const state = await owners.state.getStateForView(windows.viewForWindow(window));
      if (
        !state.workspaces.some(
          (workspace) =>
            workspace.id === target.workspaceId &&
            workspace.sessions.some((session) => session.id === target.sessionId),
        )
      ) {
        throw new Error("The draft's task is unavailable");
      }
      await windows.withComposerDraftPersistOrigin(event.sender, () =>
        owners.conversation.updateComposerDraft(target, draft),
      );
    },
  );
  handleMainFrame(
    desktopIpc.pendingComposerDraftFlushed,
    (raw) => {
      if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1)
        throw new TypeError("requestId must be a positive integer");
      return raw;
    },
    (requestId, { contents }) => owners.composerDraftFlush.acknowledge(contents, requestId),
  );
  ipcMain.handle(desktopIpc.updateComposerDraft, (event, rawDraft: unknown, rawTarget: unknown) => {
    // A debounced write can arrive after the window selected another task, so it names its own.
    const target = expectSessionTarget(rawTarget);
    return run(event, () =>
      windows.withComposerDraftPersistOrigin(event.sender, () =>
        owners.conversation.updateComposerDraft(target, expectString(rawDraft, "composerDraft")),
      ),
    );
  });
  ipcMain.handle(desktopIpc.submitComposer, (event, rawText: unknown, rawOptions: unknown) => {
    const target = windows.targetForSender(event.sender);
    const text = expectString(rawText, "text");
    const options = expectOptionalDeliverOptions(rawOptions);
    // Ordinary prompts, skills and prompt templates target a captured session and may await
    // the entire turn. Keep that wait outside the window queue so selection and other windows
    // stay usable. Local and extension commands can change selection (for example an
    // extension creating a child session), so retain their serialized sender-view context.
    const dispatch = owners.conversation.composerSubmitNeedsSenderView(target, text)
      ? run
      : immediate;
    return dispatch(event, () => owners.conversation.submitComposer(target, text, options));
  });
  // Card buttons carry extension-authored data, so only the app's own frame may send them.
  handleMainFrame(
    desktopIpc.runExtensionAction,
    expectExtensionActionRequest,
    async ({ target, action }, { event }) => {
      // Main may have switched threads before the renderer redrew; never act on another one.
      const requireCardThread = () => {
        const selected = windows.targetForSender(event.sender);
        if (
          selected?.workspaceId !== target.workspaceId ||
          selected.sessionId !== target.sessionId
        ) {
          throw new Error("Return to the card's thread to use its buttons");
        }
      };
      requireCardThread();
      // A switch drops the composer's debounced draft, so save it first. Outside the queue:
      // the save itself goes through it.
      const saveDraftBeforeSwitch = () =>
        owners.composerDraftFlush.flush([senderWindow(windows, event)]);
      const host: AppOperationHost = {
        workspacePath: (workspaceId) => owners.workspace.getWorkspacePath(workspaceId),
        openExternal: capabilities.openExternal,
        // Like a typed extension command, it may change selection, so it keeps the window's queue,
        // and checks the thread again once its turn in that queue comes.
        runExtensionCommand: async (sessionRef, command) => {
          await saveDraftBeforeSwitch();
          await run(event, async () => {
            requireCardThread();
            return owners.conversation.runExtensionCommand(sessionRef, command);
          });
        },
        workspaces: () => owners.workspace.getWorkspaceRecords(),
        selectThread: async (resolve) => {
          await saveDraftBeforeSwitch();
          const state = await run(event, async () => {
            requireCardThread();
            return owners.conversation.selectSession(resolve());
          });
          if (state.lastError) throw new Error(state.lastError);
        },
      };
      try {
        return (await runExtensionAction(host, target, action)) ?? null;
      } catch (error) {
        await run(event, async () =>
          owners.conversation.reportExtensionActionFailure(target, error),
        );
        return null;
      }
    },
  );

  ipcMain.handle(desktopIpc.deleteMessage, (event, rawTarget: unknown, rawId: unknown) => {
    const window = senderWindow(windows, event);
    const target = expectSessionTarget(rawTarget);
    const id = expectNonEmptyString(rawId, "messageId");
    return windows.runStateAction(window, () => owners.conversation.deleteMessage(target, id));
  });

  ipcMain.handle(desktopIpc.getSessionTree, (event, rawTarget: unknown) => {
    windows.windowForSender(event.sender);
    return owners.conversation.getSessionTree(expectSessionTarget(rawTarget));
  });
  ipcMain.handle(
    desktopIpc.navigateSessionTree,
    (event, rawTarget: unknown, rawTargetId: unknown, rawOptions: unknown) => {
      const window = senderWindow(windows, event);
      const target = expectSessionTarget(rawTarget);
      const options = expectNavigateSessionTreeOptions(rawOptions);
      const targetId =
        rawTargetId === "" && options.sourceMessageIndex !== undefined
          ? ""
          : expectNonEmptyString(rawTargetId, "targetId");
      return windows.runStateResultAction(window, () =>
        owners.conversation.navigateSessionTree(target, targetId, options),
      );
    },
  );

  registerWorkspaceFileIpc(windows, owners.workspace, capabilities);
  ipcMain.handle(desktopIpc.toggleWindowMaximize, (event) => {
    const window = senderWindow(windows, event);
    if (window.isMaximized()) {
      window.unmaximize();
    } else {
      window.maximize();
    }
  });
  ipcMain.on(desktopIpc.minimizeWindow, (event) => {
    senderWindow(windows, event).minimize();
  });
  ipcMain.on(desktopIpc.closeWindow, (event) => {
    senderWindow(windows, event).close();
  });
  handleMainFrame(
    desktopIpc.getAppUpdateState,
    () => undefined,
    () => capabilities.appUpdate.state(),
  );
  handleMainFrame(
    desktopIpc.checkAppUpdate,
    () => undefined,
    () => capabilities.appUpdate.check(),
  );
  handleMainFrame(
    desktopIpc.downloadAppUpdate,
    () => undefined,
    () => capabilities.appUpdate.download(),
  );
  handleMainFrame(
    desktopIpc.installAppUpdate,
    () => undefined,
    async () => {
      // Save every window's pending draft and the store before the installer quits the app.
      await owners.composerDraftFlush.flush(windows.allWindows());
      await owners.state.flushPersistence();
      if (!capabilities.appUpdate.install()) {
        throw new Error("No downloaded update is ready to install.");
      }
    },
  );
}

function registerTerminalIpc(windows: WindowOwner, capabilities: DesktopIpcCapabilities): void {
  ipcMain.handle(
    desktopIpc.terminalEnsurePanel,
    (event, rawWorkspaceId: unknown, rawScopeId: unknown, rawSize: unknown) =>
      capabilities
        .terminal()
        .ensurePanel(
          windows.windowForSender(event.sender).webContents,
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawScopeId, "terminalScopeId"),
          expectTerminalSize(rawSize),
        ),
  );
  ipcMain.handle(
    desktopIpc.terminalCreateSession,
    (event, rawWorkspaceId: unknown, rawScopeId: unknown, rawSize: unknown) =>
      capabilities
        .terminal()
        .createSession(
          windows.windowForSender(event.sender).webContents,
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawScopeId, "terminalScopeId"),
          expectTerminalSize(rawSize),
        ),
  );
  ipcMain.handle(
    desktopIpc.terminalSetActiveSession,
    (event, rawWorkspaceId: unknown, rawScopeId: unknown, rawTerminalId: unknown) =>
      capabilities
        .terminal()
        .setActiveSession(
          windows.windowForSender(event.sender).webContents,
          expectNonEmptyString(rawWorkspaceId, "workspaceId"),
          expectNonEmptyString(rawScopeId, "terminalScopeId"),
          expectNonEmptyString(rawTerminalId, "terminalId"),
        ),
  );
  ipcMain.handle(desktopIpc.terminalWrite, (event, rawTerminalId: unknown, rawData: unknown) => {
    capabilities
      .optionalTerminal()
      ?.write(
        windows.windowForSender(event.sender).webContents,
        expectNonEmptyString(rawTerminalId, "terminalId"),
        expectString(rawData, "data"),
      );
  });
  ipcMain.handle(desktopIpc.terminalResize, (event, rawTerminalId: unknown, rawSize: unknown) => {
    capabilities
      .optionalTerminal()
      ?.resize(
        windows.windowForSender(event.sender).webContents,
        expectNonEmptyString(rawTerminalId, "terminalId"),
        expectTerminalSize(rawSize),
      );
  });
  ipcMain.handle(
    desktopIpc.terminalRestartSession,
    (event, rawTerminalId: unknown, rawSize: unknown) =>
      capabilities
        .terminal()
        .restart(
          windows.windowForSender(event.sender).webContents,
          expectNonEmptyString(rawTerminalId, "terminalId"),
          expectTerminalSize(rawSize),
        ),
  );
  ipcMain.handle(desktopIpc.terminalCloseSession, (event, rawTerminalId: unknown) =>
    capabilities
      .terminal()
      .close(
        windows.windowForSender(event.sender).webContents,
        expectNonEmptyString(rawTerminalId, "terminalId"),
      ),
  );
  ipcMain.handle(
    desktopIpc.terminalSetTitle,
    (event, rawTerminalId: unknown, rawTitle: unknown) => {
      capabilities
        .optionalTerminal()
        ?.setTitle(
          windows.windowForSender(event.sender).webContents,
          expectNonEmptyString(rawTerminalId, "terminalId"),
          expectString(rawTitle, "title"),
        );
    },
  );
  ipcMain.on(desktopIpc.terminalSetFocused, (event, rawFocused: unknown) => {
    const window = windows.windowForSender(event.sender);
    capabilities.setTerminalFocused(window.webContents.id, expectBoolean(rawFocused, "focused"));
  });
  ipcMain.on(desktopIpc.sidePanelSetFocused, (event, rawFocused: unknown) => {
    const window = windows.windowForSender(event.sender);
    capabilities.setSidePanelFocused(window.webContents.id, expectBoolean(rawFocused, "focused"));
  });
}

function registerWorkspaceFileIpc(
  windows: WindowOwner,
  workspace: WorkspaceOwner,
  capabilities: DesktopIpcCapabilities,
): void {
  ipcMain.handle(
    desktopIpc.listWorkspaceFiles,
    async (event, rawWorkspaceId: unknown, rawOptions: unknown) => {
      windows.windowForSender(event.sender);
      const workspacePath = workspace.getWorkspacePath(
        expectNonEmptyString(rawWorkspaceId, "workspaceId"),
      );
      if (!workspacePath) {
        return [];
      }
      const options = expectWorkspaceFileListOptions(rawOptions);
      return capabilities.listWorkspaceFiles(workspacePath, options);
    },
  );
  ipcMain.handle(
    desktopIpc.readWorkspaceFile,
    async (event, rawWorkspaceId: unknown, rawFilePath: unknown) => {
      windows.windowForSender(event.sender);
      const workspaceId = expectNonEmptyString(rawWorkspaceId, "workspaceId");
      const workspacePath = workspace.getWorkspacePath(workspaceId);
      if (!workspacePath) {
        throw new Error(`Unknown workspace: ${workspaceId}`);
      }
      return capabilities.readWorkspaceFile(workspacePath, expectString(rawFilePath, "filePath"));
    },
  );
  ipcMain.handle(
    desktopIpc.readWorkspaceImage,
    async (event, rawWorkspaceId: unknown, rawFilePath: unknown) => {
      windows.windowForSender(event.sender);
      const workspaceId = expectNonEmptyString(rawWorkspaceId, "workspaceId");
      const workspacePath = workspace.getWorkspacePath(workspaceId);
      if (!workspacePath) {
        throw new Error(`Unknown workspace: ${workspaceId}`);
      }
      return capabilities.readWorkspaceImage(workspacePath, expectString(rawFilePath, "filePath"));
    },
  );
  ipcMain.handle(
    desktopIpc.revealWorkspaceFile,
    async (event, rawWorkspaceId: unknown, rawFilePath: unknown) => {
      windows.windowForSender(event.sender);
      const workspaceId = expectNonEmptyString(rawWorkspaceId, "workspaceId");
      const workspacePath = workspace.getWorkspacePath(workspaceId);
      if (!workspacePath) {
        throw new Error(`Unknown workspace: ${workspaceId}`);
      }
      await capabilities.revealWorkspaceFile(workspacePath, expectString(rawFilePath, "filePath"));
    },
  );
  ipcMain.handle(desktopIpc.getChangedFiles, async (event, rawWorkspaceId: unknown) => {
    windows.windowForSender(event.sender);
    const workspacePath = workspace.getWorkspacePath(
      expectNonEmptyString(rawWorkspaceId, "workspaceId"),
    );
    if (!workspacePath) {
      return {
        state: "unavailable",
        error: {
          code: "workspace-unavailable",
          message: "Changed files are unavailable because this workspace could not be found.",
        },
      } satisfies ChangedFilesResult;
    }
    return capabilities.getChangedFiles(workspacePath);
  });
  ipcMain.handle(
    desktopIpc.getFileDiff,
    async (event, rawWorkspaceId: unknown, rawFilePath: unknown) => {
      windows.windowForSender(event.sender);
      const workspacePath = workspace.getWorkspacePath(
        expectNonEmptyString(rawWorkspaceId, "workspaceId"),
      );
      return workspacePath
        ? capabilities.getFileDiff(workspacePath, expectString(rawFilePath, "filePath"))
        : "";
    },
  );
  ipcMain.handle(
    desktopIpc.stageFile,
    async (event, rawWorkspaceId: unknown, rawFilePath: unknown, rawStagingSourcePath: unknown) => {
      windows.windowForSender(event.sender);
      const workspaceId = expectNonEmptyString(rawWorkspaceId, "workspaceId");
      const workspacePath = workspace.getWorkspacePath(workspaceId);
      if (!workspacePath) {
        throw new Error(`Unknown workspace: ${workspaceId}`);
      }
      await capabilities.stageFile(workspacePath, expectString(rawFilePath, "filePath"), {
        sourcePath: expectOptionalString(rawStagingSourcePath, "stagingSourcePath"),
      });
    },
  );
}

async function openOwnedFileInFinder(
  resolvedPath: string | undefined,
  requestedPath: string,
  kind: "skill" | "extension",
): Promise<void> {
  if (!resolvedPath) {
    throw new Error(`Unknown ${kind}: ${requestedPath}`);
  }
  await shell.openPath(path.dirname(resolvedPath));
}
