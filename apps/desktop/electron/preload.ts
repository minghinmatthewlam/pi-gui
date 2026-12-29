import type {
  ExtensionViewOpenFile,
  DesktopExtensionViewInfo,
  OpenExtensionViewInput,
  ExtensionViewConnection,
  ExtensionViewMessage,
  ExtensionViewCatalogChange,
} from "../contracts/extension-views";
import type { ActivityHistorySnapshot } from "../contracts/activity-history";
import type { AppUpdateState } from "../contracts/app-update";
import type { PullRequestReview } from "../contracts/github-pr";
import { contextBridge, ipcRenderer, webUtils } from "electron";
import { PRELOAD_DEV_RELOAD_MARKER } from "./dev-reload-preload-probe";
import {
  createDesktopCommandSubscription,
  desktopIpc,
  drawWindowControlsArgument,
  devDiagnosticsArgument,
  localOnlyArgument,
  type PiDesktopApi,
  type CustomProviderConfig,
  type CustomProviderProbeInput,
  type CustomProviderProbeResult,
  type McpServerExposure,
  type McpServerScope,
  type McpServersSnapshot,
  type NewMcpServerInput,
  type ChangedFilesResult,
  type DesktopNotificationPermissionStatus,
  type WorkspaceFilePreview,
  type WorkspaceImagePreview,
  type PiDesktopCommand,
  type PiDesktopStateListener,
  type PiDesktopStatePush,
  type PiDesktopSelectedTranscriptListener,
  type TerminalDataEvent,
  type TerminalErrorEvent,
  type TerminalExitEvent,
  type TerminalPanelSnapshot,
  type TerminalSize,
} from "../contracts/ipc";
import type { ExtensionActionEffect, ExtensionActionRequest } from "../contracts/extension-actions";
import type { ClipboardImageRead } from "../contracts/composer-attachments";
import type { CopyImageResult } from "../contracts/ipc";
import type { AdaptationSnapshot } from "../contracts/adaptation";
import type {
  CreateProjectInput,
  RenameProjectInput,
  SetProjectFoldersInput,
} from "../contracts/projects";
import type { DesktopEditorList } from "../contracts/editors";
import type { SaveTaskWorkbenchTemplateInput, TaskWorkbenchTemplate } from "../contracts/workbench";
import type {
  TurnChangesInput,
  TurnChangesResult,
  GetReviewInput,
  ReviewResult,
  ReviewFileInput,
  ReviewFileResult,
  SetReviewFileReviewedInput,
  SetReviewFileReviewedResult,
  ChangeReviewFileStageInput,
  ChangeReviewFileStageResult,
  ChangeReviewHunkInput,
  ChangeReviewWholeInput,
  ChangeReviewActionResult,
} from "../contracts/review";
import type { SessionRef } from "@pi-gui/session-driver/types";
import type {
  NavigateSessionTreeOptions,
  NavigateSessionTreeResult,
  SessionTreeSnapshot,
} from "@pi-gui/session-driver/types";
import type { HostUiResponse } from "@pi-gui/session-driver";
import type { RuntimeSettingsSnapshot } from "@pi-gui/session-driver/runtime-types";
import type {
  AppView,
  ComposerAttachment,
  CreateSessionInput,
  CreateWorktreeInput,
  DesktopAppState,
  ForkThreadInput,
  NotificationPreferences,
  RemoveWorktreeInput,
  SendChildThreadFollowUpInput,
  SetChildSupervisionLoopInput,
  SelectedTranscriptRecord,
  SessionExtensionUiUpdate,
  StartThreadInput,
  ThemePresetId,
  ThreadGrouping,
  WorkspaceSessionTarget,
} from "../contracts/desktop-state";

const devReloadMarkersEnabled = process.env.PI_APP_DEV_RELOAD_MARKERS === "1";

function resolveDevReloadMarkers() {
  if (!devReloadMarkersEnabled) {
    return undefined;
  }

  return {
    preload: PRELOAD_DEV_RELOAD_MARKER,
  };
}

const devReloadMarkers = resolveDevReloadMarkers();

if (devReloadMarkers) {
  contextBridge.exposeInMainWorld("__piDevReloadHost", devReloadMarkers);
}

function subscribeIpc<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const pendingDraftFlushHandlers = new Set<() => Promise<void>>();
ipcRenderer.on(desktopIpc.flushPendingComposerDraft, (_event, requestId: number) => {
  // Always acknowledge, even with no handler, so main never waits out its bound needlessly.
  void Promise.allSettled([...pendingDraftFlushHandlers].map((handler) => handler()))
    .then(() => ipcRenderer.invoke(desktopIpc.pendingComposerDraftFlushed, requestId))
    .catch((error: unknown) => {
      console.error("[preload] pending draft flush acknowledgement failed", error);
    });
});

const appCommands = createDesktopCommandSubscription();
ipcRenderer.on(desktopIpc.appCommand, (_event, command: PiDesktopCommand) => {
  appCommands.deliver(command);
});

contextBridge.exposeInMainWorld("piApp", {
  agentTest: (request) => ipcRenderer.invoke(desktopIpc.agentTest, request),
  platform: process.platform,
  localOnly: process.argv.includes(localOnlyArgument),
  devDiagnostics: process.argv.includes(devDiagnosticsArgument),
  drawsWindowControls: process.argv.includes(drawWindowControlsArgument),
  versions: process.versions,
  getAppVersion: () => ipcRenderer.invoke(desktopIpc.getAppVersion) as Promise<string>,
  getModelRamLimits: () =>
    ipcRenderer.invoke(desktopIpc.getModelRamLimits) as Promise<Record<string, number>>,
  setModelRamLimit: (modelId, limit) =>
    ipcRenderer.invoke(desktopIpc.setModelRamLimit, { modelId, limit }) as Promise<void>,
  saveDiagnosticReport: (json) =>
    ipcRenderer.invoke(desktopIpc.saveDiagnosticReport, json) as Promise<boolean>,
  getAgentDiagnostics: () =>
    ipcRenderer.invoke(desktopIpc.getAgentDiagnostics) as ReturnType<
      PiDesktopApi["getAgentDiagnostics"]
    >,
  openAgentDiagnosticsFolder: () =>
    ipcRenderer.invoke(desktopIpc.openAgentDiagnosticsFolder) as Promise<void>,
  readMemoryUsage: () =>
    ipcRenderer.invoke(desktopIpc.readMemoryUsage) as ReturnType<PiDesktopApi["readMemoryUsage"]>,
  browserSetBounds: (bounds) =>
    ipcRenderer.invoke(desktopIpc.browserSetBounds, bounds) as Promise<void>,
  browserNavigate: (url) =>
    ipcRenderer.invoke(desktopIpc.browserNavigate, url) as ReturnType<
      PiDesktopApi["browserNavigate"]
    >,
  browserBack: () => ipcRenderer.invoke(desktopIpc.browserBack) as Promise<void>,
  browserForward: () => ipcRenderer.invoke(desktopIpc.browserForward) as Promise<void>,
  browserReload: () => ipcRenderer.invoke(desktopIpc.browserReload) as Promise<void>,
  browserPick: () =>
    ipcRenderer.invoke(desktopIpc.browserPick) as ReturnType<PiDesktopApi["browserPick"]>,
  browserGetState: () =>
    ipcRenderer.invoke(desktopIpc.browserGetState) as ReturnType<PiDesktopApi["browserGetState"]>,
  onBrowserState: (listener) => subscribeIpc(desktopIpc.browserState, listener),
  onBrowserToolUsed: (listener) => subscribeIpc(desktopIpc.browserToolUsed, listener),
  readSystemTemperature: () =>
    ipcRenderer.invoke(desktopIpc.readSystemTemperature) as ReturnType<
      PiDesktopApi["readSystemTemperature"]
    >,
  readUsageStats: () =>
    ipcRenderer.invoke(desktopIpc.readUsageStats) as ReturnType<PiDesktopApi["readUsageStats"]>,
  getNotificationSound: () =>
    ipcRenderer.invoke(desktopIpc.getNotificationSound) as ReturnType<
      PiDesktopApi["getNotificationSound"]
    >,
  chooseNotificationSound: () =>
    ipcRenderer.invoke(desktopIpc.chooseNotificationSound) as ReturnType<
      PiDesktopApi["chooseNotificationSound"]
    >,
  resetNotificationSound: () =>
    ipcRenderer.invoke(desktopIpc.resetNotificationSound) as ReturnType<
      PiDesktopApi["resetNotificationSound"]
    >,
  onNotificationSound: (callback) => {
    const listener = (_: Electron.IpcRendererEvent, sound: Parameters<typeof callback>[0]) =>
      callback(sound);
    ipcRenderer.on(desktopIpc.notificationSound, listener);
    return () => {
      ipcRenderer.removeListener(desktopIpc.notificationSound, listener);
    };
  },
  ping: () => ipcRenderer.invoke(desktopIpc.ping) as Promise<string>,
  getState: () => ipcRenderer.invoke(desktopIpc.stateRequest) as Promise<DesktopAppState>,
  getTaskWorkbenchTemplate: (target: SessionRef) =>
    ipcRenderer.invoke(
      desktopIpc.getTaskWorkbenchTemplate,
      target,
    ) as Promise<TaskWorkbenchTemplate | null>,
  saveTaskWorkbenchTemplate: (input: SaveTaskWorkbenchTemplateInput) =>
    ipcRenderer.invoke(desktopIpc.saveTaskWorkbenchTemplate, input) as Promise<void>,
  listExtensionViews: (target: SessionRef) =>
    ipcRenderer.invoke(desktopIpc.listExtensionViews, target) as Promise<
      readonly DesktopExtensionViewInfo[]
    >,
  openExtensionView: (input: OpenExtensionViewInput) =>
    ipcRenderer.invoke(desktopIpc.openExtensionView, input) as Promise<ExtensionViewConnection>,
  sendExtensionViewMessage: (input: ExtensionViewMessage) =>
    ipcRenderer.invoke(desktopIpc.sendExtensionViewMessage, input) as Promise<void>,
  closeExtensionView: (connectionId: string) =>
    ipcRenderer.invoke(desktopIpc.closeExtensionView, connectionId) as Promise<void>,
  onExtensionViewMessage: (listener: (event: ExtensionViewMessage) => void) =>
    subscribeIpc(desktopIpc.extensionViewMessage, listener),
  onExtensionViewCatalogChanged: (listener: (event: ExtensionViewCatalogChange) => void) =>
    subscribeIpc(desktopIpc.extensionViewCatalogChanged, listener),
  onExtensionViewOpenFile: (listener: (event: ExtensionViewOpenFile) => void) =>
    subscribeIpc(desktopIpc.extensionViewOpenFile, listener),
  runExtensionAction: (request: ExtensionActionRequest) =>
    ipcRenderer.invoke(
      desktopIpc.runExtensionAction,
      request,
    ) as Promise<ExtensionActionEffect | null>,
  getTurnChanges: (input: TurnChangesInput) =>
    ipcRenderer.invoke(desktopIpc.getTurnChanges, input) as Promise<TurnChangesResult>,
  getReview: (input: GetReviewInput) =>
    ipcRenderer.invoke(desktopIpc.getReview, input) as Promise<ReviewResult>,
  getReviewFile: (input: ReviewFileInput) =>
    ipcRenderer.invoke(desktopIpc.getReviewFile, input) as Promise<ReviewFileResult>,
  setReviewFileReviewed: (input: SetReviewFileReviewedInput) =>
    ipcRenderer.invoke(
      desktopIpc.setReviewFileReviewed,
      input,
    ) as Promise<SetReviewFileReviewedResult>,
  changeReviewFileStage: (input: ChangeReviewFileStageInput) =>
    ipcRenderer.invoke(
      desktopIpc.changeReviewFileStage,
      input,
    ) as Promise<ChangeReviewFileStageResult>,
  changeReviewHunk: (input: ChangeReviewHunkInput) =>
    ipcRenderer.invoke(desktopIpc.changeReviewHunk, input) as Promise<ChangeReviewActionResult>,
  revertReviewFile: (input: ReviewFileInput) =>
    ipcRenderer.invoke(desktopIpc.revertReviewFile, input) as Promise<ChangeReviewActionResult>,
  changeReviewWhole: (input: ChangeReviewWholeInput) =>
    ipcRenderer.invoke(desktopIpc.changeReviewWhole, input) as Promise<ChangeReviewActionResult>,
  onStateChanged: (listener: PiDesktopStateListener) => {
    const handle = (_event: Electron.IpcRendererEvent, state: PiDesktopStatePush) => {
      listener(state);
    };
    ipcRenderer.on(desktopIpc.stateChanged, handle);
    return () => {
      ipcRenderer.removeListener(desktopIpc.stateChanged, handle);
    };
  },
  getSelectedTranscript: () =>
    ipcRenderer.invoke(
      desktopIpc.selectedTranscriptRequest,
    ) as Promise<SelectedTranscriptRecord | null>,
  onSelectedTranscriptChanged: (listener: PiDesktopSelectedTranscriptListener) => {
    const handle = (
      _event: Electron.IpcRendererEvent,
      payload: Parameters<PiDesktopSelectedTranscriptListener>[0],
    ) => {
      listener(payload);
    };
    ipcRenderer.on(desktopIpc.selectedTranscriptChanged, handle);
    return () => {
      ipcRenderer.removeListener(desktopIpc.selectedTranscriptChanged, handle);
    };
  },
  resendSelectedTranscript: () => ipcRenderer.send(desktopIpc.selectedTranscriptResend),
  onExtensionUiChanged: (listener: (update: SessionExtensionUiUpdate) => void) => {
    const handle = (_event: Electron.IpcRendererEvent, update: SessionExtensionUiUpdate) => {
      listener(update);
    };
    ipcRenderer.on(desktopIpc.extensionUiChanged, handle);
    return () => {
      ipcRenderer.removeListener(desktopIpc.extensionUiChanged, handle);
    };
  },
  onCommand: (listener: (command: PiDesktopCommand) => void) => appCommands.subscribe(listener),
  onWorkspacePicked: (listener: (workspaceId: string) => void) => {
    const handle = (_event: Electron.IpcRendererEvent, workspaceId: string) => {
      listener(workspaceId);
    };
    ipcRenderer.on(desktopIpc.workspacePicked, handle);
    return () => {
      ipcRenderer.removeListener(desktopIpc.workspacePicked, handle);
    };
  },
  onClipboardImagePasted: (listener: (result: ClipboardImageRead) => void) => {
    const handle = (_event: Electron.IpcRendererEvent, result: ClipboardImageRead) => {
      listener(result);
    };
    ipcRenderer.on(desktopIpc.clipboardImagePasted, handle);
    return () => {
      ipcRenderer.removeListener(desktopIpc.clipboardImagePasted, handle);
    };
  },
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  addWorkspacePath: (workspacePath: string) =>
    ipcRenderer.invoke(desktopIpc.addWorkspacePath, workspacePath) as Promise<DesktopAppState>,
  pickWorkspace: () => ipcRenderer.invoke(desktopIpc.pickWorkspace) as Promise<DesktopAppState>,
  createProject: (input: CreateProjectInput) =>
    ipcRenderer.invoke(desktopIpc.createProject, input) as Promise<DesktopAppState>,
  deleteProject: (projectId: string, deleteChats?: boolean) =>
    ipcRenderer.invoke(desktopIpc.deleteProject, {
      projectId,
      deleteChats: deleteChats ?? false,
    }) as Promise<DesktopAppState>,
  setProjectPinned: (projectId: string, pinned: boolean) =>
    ipcRenderer.invoke(desktopIpc.setProjectPinned, {
      projectId,
      pinned,
    }) as Promise<DesktopAppState>,
  renameProject: (input: RenameProjectInput) =>
    ipcRenderer.invoke(desktopIpc.renameProject, input) as Promise<DesktopAppState>,
  setProjectFolders: (input: SetProjectFoldersInput) =>
    ipcRenderer.invoke(desktopIpc.setProjectFolders, input) as Promise<DesktopAppState>,
  pickFolder: () => ipcRenderer.invoke(desktopIpc.pickFolder) as Promise<string | undefined>,
  selectWorkspace: (workspaceId: string) =>
    ipcRenderer.invoke(desktopIpc.selectWorkspace, workspaceId) as Promise<DesktopAppState>,
  renameWorkspace: (workspaceId: string, displayName: string) =>
    ipcRenderer.invoke(
      desktopIpc.renameWorkspace,
      workspaceId,
      displayName,
    ) as Promise<DesktopAppState>,
  removeWorkspace: (workspaceId: string) =>
    ipcRenderer.invoke(desktopIpc.removeWorkspace, workspaceId) as Promise<DesktopAppState>,
  reorderWorkspaces: (workspaceOrder: readonly string[]) =>
    ipcRenderer.invoke(desktopIpc.reorderWorkspaces, workspaceOrder) as Promise<DesktopAppState>,
  reorderProjects: (projectOrder: readonly string[]) =>
    ipcRenderer.invoke(desktopIpc.reorderProjects, projectOrder) as Promise<DesktopAppState>,
  reorderPinnedSessions: (pinnedSessionOrder: readonly string[]) =>
    ipcRenderer.invoke(
      desktopIpc.reorderPinnedSessions,
      pinnedSessionOrder,
    ) as Promise<DesktopAppState>,
  openWorkspaceInFinder: (workspaceId: string) =>
    ipcRenderer.invoke(desktopIpc.openWorkspaceInFinder, workspaceId) as Promise<void>,
  listEditors: () => ipcRenderer.invoke(desktopIpc.listEditors) as Promise<DesktopEditorList>,
  setPreferredEditor: (editorId: string) =>
    ipcRenderer.invoke(desktopIpc.setPreferredEditor, editorId) as Promise<DesktopEditorList>,
  openWorkspaceInEditor: (workspaceId: string, editorId: string) =>
    ipcRenderer.invoke(
      desktopIpc.openWorkspaceInEditor,
      workspaceId,
      editorId,
    ) as Promise<DesktopEditorList>,
  createWorktree: (input: CreateWorktreeInput) =>
    ipcRenderer.invoke(desktopIpc.createWorktree, input) as Promise<DesktopAppState>,
  removeWorktree: (input: RemoveWorktreeInput) =>
    ipcRenderer.invoke(desktopIpc.removeWorktree, input) as Promise<DesktopAppState>,
  openSkillInFinder: (workspaceId: string, filePath: string) =>
    ipcRenderer.invoke(desktopIpc.openSkillInFinder, workspaceId, filePath) as Promise<void>,
  openExtensionInFinder: (workspaceId: string, filePath: string) =>
    ipcRenderer.invoke(desktopIpc.openExtensionInFinder, workspaceId, filePath) as Promise<void>,
  syncCurrentWorkspace: () =>
    ipcRenderer.invoke(desktopIpc.syncCurrentWorkspace) as Promise<DesktopAppState>,
  selectSession: (target: WorkspaceSessionTarget) =>
    ipcRenderer.invoke(desktopIpc.selectSession, target) as Promise<DesktopAppState>,
  renameSession: (target: WorkspaceSessionTarget, title: string) =>
    ipcRenderer.invoke(desktopIpc.renameSession, target, title) as Promise<DesktopAppState>,
  trashSession: (target: WorkspaceSessionTarget) =>
    ipcRenderer.invoke(desktopIpc.trashSession, target) as Promise<DesktopAppState>,
  archiveSession: (target: WorkspaceSessionTarget) =>
    ipcRenderer.invoke(desktopIpc.archiveSession, target) as Promise<DesktopAppState>,
  unarchiveSession: (target: WorkspaceSessionTarget) =>
    ipcRenderer.invoke(desktopIpc.unarchiveSession, target) as Promise<DesktopAppState>,
  markSessionRead: (target: WorkspaceSessionTarget) =>
    ipcRenderer.invoke(desktopIpc.markSessionRead, target) as Promise<DesktopAppState>,
  setSessionPinned: (target: WorkspaceSessionTarget, pinned: boolean) =>
    ipcRenderer.invoke(desktopIpc.setSessionPinned, target, pinned) as Promise<DesktopAppState>,
  createSession: (input: CreateSessionInput) =>
    ipcRenderer.invoke(desktopIpc.createSession, input) as Promise<DesktopAppState>,
  startThread: (input: StartThreadInput) =>
    ipcRenderer.invoke(desktopIpc.startThread, input) as Promise<DesktopAppState>,
  forkThread: (input: ForkThreadInput) =>
    ipcRenderer.invoke(desktopIpc.forkThread, input) as Promise<DesktopAppState>,
  sendChildThreadFollowUp: (input: SendChildThreadFollowUpInput) =>
    ipcRenderer.invoke(desktopIpc.sendChildThreadFollowUp, input) as Promise<DesktopAppState>,
  setChildSupervisionLoop: (input: SetChildSupervisionLoopInput) =>
    ipcRenderer.invoke(desktopIpc.setChildSupervisionLoop, input) as Promise<DesktopAppState>,
  cancelCurrentRun: () =>
    ipcRenderer.invoke(desktopIpc.cancelCurrentRun) as Promise<DesktopAppState>,
  setActiveView: (view: AppView) =>
    ipcRenderer.invoke(desktopIpc.setActiveView, view) as Promise<DesktopAppState>,
  setSidebarCollapsed: (collapsed: boolean) =>
    ipcRenderer.invoke(desktopIpc.setSidebarCollapsed, collapsed) as Promise<DesktopAppState>,
  setThreadGrouping: (grouping: ThreadGrouping) =>
    ipcRenderer.invoke(desktopIpc.setThreadGrouping, grouping) as Promise<DesktopAppState>,
  setWorkspaceCollapsed: (workspaceId: string, collapsed: boolean) =>
    ipcRenderer.invoke(
      desktopIpc.setWorkspaceCollapsed,
      workspaceId,
      collapsed,
    ) as Promise<DesktopAppState>,
  refreshRuntime: (workspaceId?: string, discoverLocalModels?: boolean) =>
    ipcRenderer.invoke(
      desktopIpc.refreshRuntime,
      workspaceId,
      discoverLocalModels,
    ) as Promise<DesktopAppState>,
  setModelSettingsScopeMode: (mode: "app-global" | "per-repo") =>
    ipcRenderer.invoke(desktopIpc.setModelSettingsScopeMode, mode) as Promise<DesktopAppState>,
  setAgentPermissionMode: (mode: DesktopAppState["agentPermissionMode"]) =>
    ipcRenderer.invoke(desktopIpc.setAgentPermissionMode, mode) as Promise<DesktopAppState>,
  setSubagentSettings: (settings: DesktopAppState["subagentSettings"]) =>
    ipcRenderer.invoke(desktopIpc.setSubagentSettings, settings) as Promise<DesktopAppState>,
  setDefaultModel: (workspaceId: string, provider: string, modelId: string) =>
    ipcRenderer.invoke(
      desktopIpc.setDefaultModel,
      workspaceId,
      provider,
      modelId,
    ) as Promise<DesktopAppState>,
  setDefaultThinkingLevel: (
    workspaceId: string,
    thinkingLevel: RuntimeSettingsSnapshot["defaultThinkingLevel"],
  ) =>
    ipcRenderer.invoke(
      desktopIpc.setDefaultThinkingLevel,
      workspaceId,
      thinkingLevel,
    ) as Promise<DesktopAppState>,
  setSessionModel: (workspaceId: string, sessionId: string, provider: string, modelId: string) =>
    ipcRenderer.invoke(
      desktopIpc.setSessionModel,
      workspaceId,
      sessionId,
      provider,
      modelId,
    ) as Promise<DesktopAppState>,
  setSessionThinkingLevel: (
    workspaceId: string,
    sessionId: string,
    thinkingLevel: RuntimeSettingsSnapshot["defaultThinkingLevel"],
  ) =>
    ipcRenderer.invoke(
      desktopIpc.setSessionThinkingLevel,
      workspaceId,
      sessionId,
      thinkingLevel,
    ) as Promise<DesktopAppState>,
  loginProvider: (workspaceId: string, providerId: string) =>
    ipcRenderer.invoke(
      desktopIpc.loginProvider,
      workspaceId,
      providerId,
    ) as Promise<DesktopAppState>,
  logoutProvider: (workspaceId: string, providerId: string) =>
    ipcRenderer.invoke(
      desktopIpc.logoutProvider,
      workspaceId,
      providerId,
    ) as Promise<DesktopAppState>,
  setProviderApiKey: (workspaceId: string, providerId: string, apiKey: string) =>
    ipcRenderer.invoke(
      desktopIpc.setProviderApiKey,
      workspaceId,
      providerId,
      apiKey,
    ) as Promise<DesktopAppState>,
  listCustomProviders: () =>
    ipcRenderer.invoke(desktopIpc.listCustomProviders) as Promise<readonly CustomProviderConfig[]>,
  setCustomProvider: (workspaceId: string, config: CustomProviderConfig) =>
    ipcRenderer.invoke(
      desktopIpc.setCustomProvider,
      workspaceId,
      config,
    ) as Promise<DesktopAppState>,
  deleteCustomProvider: (workspaceId: string, providerId: string) =>
    ipcRenderer.invoke(
      desktopIpc.deleteCustomProvider,
      workspaceId,
      providerId,
    ) as Promise<DesktopAppState>,
  probeCustomProviderModels: (input: CustomProviderProbeInput) =>
    ipcRenderer.invoke(
      desktopIpc.probeCustomProviderModels,
      input,
    ) as Promise<CustomProviderProbeResult>,
  setEnableSkillCommands: (workspaceId: string, enabled: boolean) =>
    ipcRenderer.invoke(
      desktopIpc.setEnableSkillCommands,
      workspaceId,
      enabled,
    ) as Promise<DesktopAppState>,
  setScopedModelPatterns: (workspaceId: string, patterns: readonly string[]) =>
    ipcRenderer.invoke(
      desktopIpc.setScopedModelPatterns,
      workspaceId,
      patterns,
    ) as Promise<DesktopAppState>,
  setSkillEnabled: (workspaceId: string, filePath: string, enabled: boolean) =>
    ipcRenderer.invoke(
      desktopIpc.setSkillEnabled,
      workspaceId,
      filePath,
      enabled,
    ) as Promise<DesktopAppState>,
  setSkillExposure: (
    workspaceId: string,
    filePath: string,
    exposure: "catalog" | "deferred" | "off" | null,
  ) =>
    ipcRenderer.invoke(
      desktopIpc.setSkillExposure,
      workspaceId,
      filePath,
      exposure,
    ) as Promise<DesktopAppState>,
  setSkillSetMembership: (workspaceId: string, filePath: string, setId: string) =>
    ipcRenderer.invoke(
      desktopIpc.setSkillSetMembership,
      workspaceId,
      filePath,
      setId,
    ) as Promise<DesktopAppState>,
  createSkillSet: (workspaceId: string, name: string, mode: "catalog" | "deferred" | "off") =>
    ipcRenderer.invoke(
      desktopIpc.createSkillSet,
      workspaceId,
      name,
      mode,
    ) as Promise<DesktopAppState>,
  updateSkillSet: (
    workspaceId: string,
    setId: string,
    patch: { readonly name?: string; readonly mode?: "catalog" | "deferred" | "off" },
  ) =>
    ipcRenderer.invoke(
      desktopIpc.updateSkillSet,
      workspaceId,
      setId,
      patch,
    ) as Promise<DesktopAppState>,
  deleteSkillSet: (workspaceId: string, setId: string) =>
    ipcRenderer.invoke(desktopIpc.deleteSkillSet, workspaceId, setId) as Promise<DesktopAppState>,
  setExtensionEnabled: (workspaceId: string, filePath: string, enabled: boolean) =>
    ipcRenderer.invoke(
      desktopIpc.setExtensionEnabled,
      workspaceId,
      filePath,
      enabled,
    ) as Promise<DesktopAppState>,
  listMcpServers: (workspaceId: string) =>
    ipcRenderer.invoke(desktopIpc.listMcpServers, workspaceId) as Promise<McpServersSnapshot>,
  readAdaptation: (workspaceId: string) =>
    ipcRenderer.invoke(desktopIpc.readAdaptation, workspaceId) as Promise<AdaptationSnapshot>,
  setAdaptationEnabled: (enabled: boolean) =>
    ipcRenderer.invoke(desktopIpc.setAdaptationEnabled, enabled) as Promise<AdaptationSnapshot>,
  setNoEgressEnabled: (enabled: boolean) =>
    ipcRenderer.invoke(desktopIpc.setNoEgressEnabled, enabled) as Promise<AdaptationSnapshot>,
  forgetAdaptationNote: (workspaceId: string, noteId: string) =>
    ipcRenderer.invoke(
      desktopIpc.forgetAdaptationNote,
      workspaceId,
      noteId,
    ) as Promise<AdaptationSnapshot>,
  addMcpServer: (workspaceId: string, server: NewMcpServerInput) =>
    ipcRenderer.invoke(desktopIpc.addMcpServer, workspaceId, server) as Promise<DesktopAppState>,
  removeMcpServer: (workspaceId: string, name: string) =>
    ipcRenderer.invoke(desktopIpc.removeMcpServer, workspaceId, name) as Promise<DesktopAppState>,
  setMcpServerEnabled: (
    workspaceId: string,
    scope: McpServerScope,
    name: string,
    enabled: boolean,
  ) =>
    ipcRenderer.invoke(
      desktopIpc.setMcpServerEnabled,
      workspaceId,
      scope,
      name,
      enabled,
    ) as Promise<DesktopAppState>,
  setMcpServerExposure: (
    workspaceId: string,
    scope: McpServerScope,
    name: string,
    exposure: McpServerExposure,
  ) =>
    ipcRenderer.invoke(
      desktopIpc.setMcpServerExposure,
      workspaceId,
      scope,
      name,
      exposure,
    ) as Promise<DesktopAppState>,
  setMcpToolExposure: (
    workspaceId: string,
    scope: McpServerScope,
    name: string,
    tool: string,
    exposure: McpServerExposure | null,
  ) =>
    ipcRenderer.invoke(
      desktopIpc.setMcpToolExposure,
      workspaceId,
      scope,
      name,
      tool,
      exposure,
    ) as Promise<DesktopAppState>,
  setCodemodeAlwaysOn: (workspaceId: string, alwaysOn: boolean) =>
    ipcRenderer.invoke(
      desktopIpc.setCodemodeAlwaysOn,
      workspaceId,
      alwaysOn,
    ) as Promise<DesktopAppState>,
  respondToHostUiRequest: (workspaceId: string, sessionId: string, response: HostUiResponse) =>
    ipcRenderer.invoke(
      desktopIpc.respondToHostUiRequest,
      workspaceId,
      sessionId,
      response,
    ) as Promise<DesktopAppState>,
  setNotificationPreferences: (preferences: Partial<NotificationPreferences>) =>
    ipcRenderer.invoke(
      desktopIpc.setNotificationPreferences,
      preferences,
    ) as Promise<DesktopAppState>,
  setIntegratedTerminalShell: (shellPath: string) =>
    ipcRenderer.invoke(
      desktopIpc.setIntegratedTerminalShell,
      shellPath,
    ) as Promise<DesktopAppState>,
  setComposerSuggestionsEnabled: (enabled: boolean) =>
    ipcRenderer.invoke(
      desktopIpc.setComposerSuggestionsEnabled,
      enabled,
    ) as Promise<DesktopAppState>,
  setModelBehaviorInstructions: (instructions: string) =>
    ipcRenderer.invoke(
      desktopIpc.setModelBehaviorInstructions,
      instructions,
    ) as Promise<DesktopAppState>,
  setEnableTransparency: (enabled: boolean) =>
    ipcRenderer.invoke(desktopIpc.setEnableTransparency, enabled) as Promise<DesktopAppState>,
  setUiScalePercent: (percent: number) =>
    ipcRenderer.invoke(desktopIpc.setUiScalePercent, percent) as Promise<DesktopAppState>,
  setTextColor: (color: string | null) =>
    ipcRenderer.invoke(desktopIpc.setTextColor, color) as Promise<DesktopAppState>,
  setAutoCompactThresholdPercent: (percent: number | null) =>
    ipcRenderer.invoke(
      desktopIpc.setAutoCompactThresholdPercent,
      percent,
    ) as Promise<DesktopAppState>,
  setThemePresetId: (presetId: ThemePresetId) =>
    ipcRenderer.invoke(desktopIpc.setThemePresetId, presetId) as Promise<DesktopAppState>,
  ensureTerminalPanel: (
    workspaceId: string,
    terminalScopeId: string,
    size?: Partial<TerminalSize>,
  ) =>
    ipcRenderer.invoke(
      desktopIpc.terminalEnsurePanel,
      workspaceId,
      terminalScopeId,
      size,
    ) as Promise<TerminalPanelSnapshot>,
  createTerminalSession: (
    workspaceId: string,
    terminalScopeId: string,
    size?: Partial<TerminalSize>,
  ) =>
    ipcRenderer.invoke(
      desktopIpc.terminalCreateSession,
      workspaceId,
      terminalScopeId,
      size,
    ) as Promise<TerminalPanelSnapshot>,
  setActiveTerminalSession: (workspaceId: string, terminalScopeId: string, terminalId: string) =>
    ipcRenderer.invoke(
      desktopIpc.terminalSetActiveSession,
      workspaceId,
      terminalScopeId,
      terminalId,
    ) as Promise<TerminalPanelSnapshot>,
  writeTerminal: (terminalId: string, data: string) =>
    ipcRenderer.invoke(desktopIpc.terminalWrite, terminalId, data) as Promise<void>,
  resizeTerminal: (terminalId: string, size: TerminalSize) =>
    ipcRenderer.invoke(desktopIpc.terminalResize, terminalId, size) as Promise<void>,
  restartTerminalSession: (terminalId: string, size?: Partial<TerminalSize>) =>
    ipcRenderer.invoke(
      desktopIpc.terminalRestartSession,
      terminalId,
      size,
    ) as Promise<TerminalPanelSnapshot>,
  closeTerminalSession: (terminalId: string) =>
    ipcRenderer.invoke(
      desktopIpc.terminalCloseSession,
      terminalId,
    ) as Promise<TerminalPanelSnapshot | null>,
  setTerminalTitle: (terminalId: string, title: string) =>
    ipcRenderer.invoke(desktopIpc.terminalSetTitle, terminalId, title) as Promise<void>,
  setTerminalFocused: (focused: boolean) => {
    ipcRenderer.send(desktopIpc.terminalSetFocused, focused);
    return Promise.resolve();
  },
  setSidePanelFocused: (focused: boolean) => {
    ipcRenderer.send(desktopIpc.sidePanelSetFocused, focused);
    return Promise.resolve();
  },
  onTerminalData: (listener: (event: TerminalDataEvent) => void) =>
    subscribeIpc(desktopIpc.terminalData, listener),
  onTerminalExit: (listener: (event: TerminalExitEvent) => void) =>
    subscribeIpc(desktopIpc.terminalExit, listener),
  onTerminalError: (listener: (event: TerminalErrorEvent) => void) =>
    subscribeIpc(desktopIpc.terminalError, listener),
  getNotificationPermissionStatus: () =>
    ipcRenderer.invoke(
      desktopIpc.getNotificationPermissionStatus,
    ) as Promise<DesktopNotificationPermissionStatus>,
  requestNotificationPermission: () =>
    ipcRenderer.invoke(
      desktopIpc.requestNotificationPermission,
    ) as Promise<DesktopNotificationPermissionStatus>,
  openSystemNotificationSettings: () =>
    ipcRenderer.invoke(desktopIpc.openSystemNotificationSettings) as Promise<void>,
  onNotificationPermissionStatusChanged: (
    callback: (status: DesktopNotificationPermissionStatus) => void,
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      status: DesktopNotificationPermissionStatus,
    ) => callback(status);
    ipcRenderer.on(desktopIpc.notificationPermissionStatusChanged, handler);
    return () => {
      ipcRenderer.removeListener(desktopIpc.notificationPermissionStatusChanged, handler);
    };
  },
  fetchPullRequest: (reference: string) =>
    ipcRenderer.invoke(desktopIpc.fetchPullRequest, reference) as Promise<PullRequestReview>,
  getActivityHistory: () =>
    ipcRenderer.invoke(desktopIpc.getActivityHistory) as Promise<ActivityHistorySnapshot>,
  setActivityHistoryEnabled: (enabled: boolean) =>
    ipcRenderer.invoke(
      desktopIpc.setActivityHistoryEnabled,
      enabled,
    ) as Promise<ActivityHistorySnapshot>,
  clearActivityHistory: () =>
    ipcRenderer.invoke(desktopIpc.clearActivityHistory) as Promise<ActivityHistorySnapshot>,
  pickComposerAttachments: () =>
    ipcRenderer.invoke(desktopIpc.pickComposerAttachments) as Promise<DesktopAppState>,
  captureScreenAttachment: () =>
    ipcRenderer.invoke(desktopIpc.captureScreenAttachment) as Promise<DesktopAppState>,
  readClipboardImage: () =>
    ipcRenderer.sendSync(desktopIpc.readClipboardImage) as ClipboardImageRead,
  copyImageToClipboard: (src: string) =>
    ipcRenderer.invoke(desktopIpc.copyImageToClipboard, src) as Promise<CopyImageResult>,
  addComposerAttachments: (attachments: readonly ComposerAttachment[]) =>
    ipcRenderer.invoke(desktopIpc.addComposerAttachments, attachments) as Promise<DesktopAppState>,
  removeComposerAttachment: (attachmentId: string) =>
    ipcRenderer.invoke(
      desktopIpc.removeComposerAttachment,
      attachmentId,
    ) as Promise<DesktopAppState>,
  persistComposerDraft: (input: { readonly target: SessionRef; readonly draft: string }) =>
    ipcRenderer.invoke(desktopIpc.persistComposerDraft, input) as Promise<void>,
  updateComposerDraft: (composerDraft: string, target: SessionRef) =>
    ipcRenderer.invoke(
      desktopIpc.updateComposerDraft,
      composerDraft,
      target,
    ) as Promise<DesktopAppState>,
  onPendingComposerDraftFlush: (handler: () => Promise<void>) => {
    pendingDraftFlushHandlers.add(handler);
    return () => {
      pendingDraftFlushHandlers.delete(handler);
    };
  },
  submitComposer: (text: string, options?: { readonly deliverAs?: "steer" | "followUp" }) =>
    ipcRenderer.invoke(desktopIpc.submitComposer, text, options) as Promise<DesktopAppState>,
  getSessionTree: (target: WorkspaceSessionTarget) =>
    ipcRenderer.invoke(desktopIpc.getSessionTree, target) as Promise<SessionTreeSnapshot>,
  deleteMessage: (target: WorkspaceSessionTarget, messageId: string) =>
    ipcRenderer.invoke(desktopIpc.deleteMessage, target, messageId) as Promise<DesktopAppState>,
  navigateSessionTree: (
    target: WorkspaceSessionTarget,
    targetId: string,
    options?: NavigateSessionTreeOptions,
  ) =>
    ipcRenderer.invoke(desktopIpc.navigateSessionTree, target, targetId, options) as Promise<{
      readonly state: DesktopAppState;
      readonly result: NavigateSessionTreeResult;
    }>,
  listWorkspaceFiles: (workspaceId: string, options?: { readonly force?: boolean }) =>
    ipcRenderer.invoke(desktopIpc.listWorkspaceFiles, workspaceId, options) as Promise<string[]>,
  readWorkspaceFile: (workspaceId: string, filePath: string) =>
    ipcRenderer.invoke(
      desktopIpc.readWorkspaceFile,
      workspaceId,
      filePath,
    ) as Promise<WorkspaceFilePreview>,
  readWorkspaceImage: (workspaceId: string, filePath: string) =>
    ipcRenderer.invoke(
      desktopIpc.readWorkspaceImage,
      workspaceId,
      filePath,
    ) as Promise<WorkspaceImagePreview>,
  revealWorkspaceFile: (workspaceId: string, filePath: string) =>
    ipcRenderer.invoke(desktopIpc.revealWorkspaceFile, workspaceId, filePath) as Promise<void>,
  getChangedFiles: (workspaceId: string) =>
    ipcRenderer.invoke(desktopIpc.getChangedFiles, workspaceId) as Promise<ChangedFilesResult>,
  getFileDiff: (workspaceId: string, filePath: string) =>
    ipcRenderer.invoke(desktopIpc.getFileDiff, workspaceId, filePath) as Promise<string>,
  stageFile: (workspaceId: string, filePath: string, stagingSourcePath?: string) =>
    ipcRenderer.invoke(
      desktopIpc.stageFile,
      workspaceId,
      filePath,
      stagingSourcePath,
    ) as Promise<void>,
  toggleWindowMaximize: () => ipcRenderer.invoke(desktopIpc.toggleWindowMaximize) as Promise<void>,
  minimizeWindow: () => ipcRenderer.send(desktopIpc.minimizeWindow),
  closeWindow: () => ipcRenderer.send(desktopIpc.closeWindow),
  getAppUpdateState: () =>
    ipcRenderer.invoke(desktopIpc.getAppUpdateState) as Promise<AppUpdateState>,
  checkAppUpdate: () => ipcRenderer.invoke(desktopIpc.checkAppUpdate) as Promise<AppUpdateState>,
  downloadAppUpdate: () =>
    ipcRenderer.invoke(desktopIpc.downloadAppUpdate) as Promise<AppUpdateState>,
  installAppUpdate: () => ipcRenderer.invoke(desktopIpc.installAppUpdate) as Promise<void>,
  onAppUpdateState: (listener: (state: AppUpdateState) => void) =>
    subscribeIpc(desktopIpc.appUpdateState, listener),
  openExternal: (url: string) => ipcRenderer.invoke(desktopIpc.openExternal, url) as Promise<void>,
  getThemeMode: () =>
    ipcRenderer.invoke(desktopIpc.getThemeMode) as Promise<"system" | "light" | "dark">,
  getResolvedTheme: () =>
    ipcRenderer.invoke(desktopIpc.getResolvedTheme) as Promise<"light" | "dark">,
  setThemeMode: (mode: "system" | "light" | "dark") =>
    ipcRenderer.invoke(desktopIpc.setThemeMode, mode) as Promise<DesktopAppState>,
  onWindowFocused: (listener: () => void) => subscribeIpc(desktopIpc.windowFocused, listener),
  onThemeChanged: (callback: (theme: "light" | "dark") => void) => {
    const handler = (_event: Electron.IpcRendererEvent, theme: "light" | "dark") => callback(theme);
    ipcRenderer.on(desktopIpc.themeChanged, handler);
    return () => {
      ipcRenderer.removeListener(desktopIpc.themeChanged, handler);
    };
  },
  relaunchApplication: () => ipcRenderer.invoke(desktopIpc.relaunchApplication) as Promise<void>,
} satisfies PiDesktopApi);
