import type {
  SessionCatalogSnapshot,
  WorkspaceCatalogSnapshot,
  WorkspaceId,
} from "@pi-gui/catalogs";
import type {
  NavigateSessionTreeOptions,
  NavigateSessionTreeResult,
  SessionQueuedMessage,
  SessionTreeSnapshot,
} from "@pi-gui/session-driver/types";
import type {
  CreateSessionOptions,
  ForkSessionOptions,
  ForkSessionResult,
  HostUiResponse,
  SessionDriver,
  SessionEventListener,
  SessionModelSelection,
  SessionRef,
  SessionRunOutcome,
  SessionSnapshot,
  SessionMessageInput,
  Unsubscribe,
  WorkspaceRef,
} from "@pi-gui/session-driver";
import {
  SessionSupervisor,
  type PiSdkDriverOptions,
  type SyncWorkspaceResult,
} from "./session-supervisor.js";
import { RuntimeSupervisor, type RuntimeSupervisorOptions } from "./runtime-supervisor.js";
import { createRuntimeDependencies } from "./runtime-deps.js";
import { generateThreadTitle, type GenerateThreadTitleOptions } from "./thread-title-generator.js";
import {
  generateComposerSuggestion,
  type ComposerSuggestionResult,
  type GenerateComposerSuggestionOptions,
} from "./composer-suggestion-generator.js";

export interface PiSdkDriverConfig extends PiSdkDriverOptions, RuntimeSupervisorOptions {
  readonly generateComposerSuggestionOverride?: (
    workspace: WorkspaceRef,
    options: GenerateComposerSuggestionOptions,
  ) => Promise<ComposerSuggestionResult | null | undefined>;
}

export class PiSdkDriver implements SessionDriver {
  private readonly supervisor: SessionSupervisor;
  private readonly agentDir: string;
  private readonly generateThreadTitleOverride:
    | ((
        workspace: WorkspaceRef,
        options: GenerateThreadTitleOptions,
      ) => Promise<string | null | undefined>)
    | undefined;
  private readonly generateComposerSuggestionOverride:
    | ((
        workspace: WorkspaceRef,
        options: GenerateComposerSuggestionOptions,
      ) => Promise<ComposerSuggestionResult | null | undefined>)
    | undefined;
  readonly runtimeSupervisor: RuntimeSupervisor;

  constructor(options: PiSdkDriverConfig = {}) {
    const deps = createRuntimeDependencies(options);
    this.agentDir = deps.agentDir;
    this.generateThreadTitleOverride = options.generateThreadTitleOverride;
    this.generateComposerSuggestionOverride = options.generateComposerSuggestionOverride;

    this.supervisor = new SessionSupervisor({
      ...options,
      agentDir: deps.agentDir,
      skillCustomizationStore: deps.skillCustomizationStore,
    });
    this.runtimeSupervisor = new RuntimeSupervisor({ ...options, ...deps });
  }

  /** App-global auto-compaction threshold (% of the context window); `undefined` follows pi's own settings. */
  setAutoCompactThresholdPercent(percent: number | undefined): void {
    this.supervisor.setAutoCompactThresholdPercent(percent);
  }

  createSession(workspace: WorkspaceRef, options?: CreateSessionOptions): Promise<SessionSnapshot> {
    return this.supervisor.createSession(workspace, options);
  }

  /** Reserves one parallel-subagent slot shared by research and child-thread subagents. */
  tryAcquireSubagentSlot(workspace: WorkspaceRef): (() => void) | undefined {
    return this.supervisor.tryAcquireSubagentSlot(workspace);
  }

  validateForkSession(sourceRef: SessionRef, options: ForkSessionOptions): Promise<void> {
    return this.supervisor.validateForkSession(sourceRef, options);
  }

  forkSession(sourceRef: SessionRef, options: ForkSessionOptions): Promise<ForkSessionResult> {
    return this.supervisor.forkSession(sourceRef, options);
  }

  openSession(sessionRef: SessionRef): Promise<SessionSnapshot> {
    return this.supervisor.openSession(sessionRef);
  }

  trashSession(sessionRef: SessionRef, trash: (path: string) => Promise<void>): Promise<void> {
    return this.supervisor.trashSession(sessionRef, trash);
  }

  archiveSession(sessionRef: SessionRef): Promise<void> {
    return this.supervisor.archiveSession(sessionRef);
  }

  archiveSessionIfIdle(
    sessionRef: SessionRef,
    expect?: { readonly lastRunOutcome?: SessionRunOutcome },
  ): Promise<void> {
    return this.supervisor.archiveSessionIfIdle(sessionRef, expect);
  }

  unarchiveSession(sessionRef: SessionRef): Promise<void> {
    return this.supervisor.unarchiveSession(sessionRef);
  }

  sendUserMessage(sessionRef: SessionRef, input: SessionMessageInput): Promise<boolean> {
    return this.supervisor.sendUserMessage(sessionRef, input);
  }

  replaceQueuedMessages(
    sessionRef: SessionRef,
    messages: readonly SessionQueuedMessage[],
  ): Promise<void> {
    return this.supervisor.replaceQueuedMessages(sessionRef, messages);
  }

  cancelCurrentRun(sessionRef: SessionRef): Promise<void> {
    return this.supervisor.cancelCurrentRun(sessionRef);
  }

  setSessionModel(sessionRef: SessionRef, selection: SessionModelSelection): Promise<void> {
    return this.supervisor.setSessionModel(sessionRef, selection);
  }

  setSessionThinkingLevel(sessionRef: SessionRef, thinkingLevel: string): Promise<void> {
    return this.supervisor.setSessionThinkingLevel(sessionRef, thinkingLevel);
  }

  startAgentSelfCheck(
    sessionRef: SessionRef,
    input: { action: "run" | "baseline" | "red" | "verify"; changeId?: string } = { action: "run" },
  ): Promise<void> {
    return this.supervisor.startAgentSelfCheck(sessionRef, input);
  }

  renameSession(sessionRef: SessionRef, title: string): Promise<void> {
    return this.supervisor.renameSession(sessionRef, title);
  }

  compactSession(sessionRef: SessionRef, customInstructions?: string): Promise<void> {
    return this.supervisor.compactSession(sessionRef, customInstructions);
  }

  reloadSession(sessionRef: SessionRef): Promise<void> {
    return this.supervisor.reloadSession(sessionRef);
  }

  /** Reloads now, or when the running turn or compaction ends. */
  reloadSessionWhenIdle(sessionRef: SessionRef): Promise<"reloaded" | "deferred"> {
    return this.supervisor.reloadSessionWhenIdle(sessionRef);
  }

  getSessionTree(sessionRef: SessionRef): Promise<SessionTreeSnapshot> {
    return this.supervisor.getSessionTree(sessionRef);
  }

  deleteMessage(sessionRef: SessionRef, messageId: string): Promise<void> {
    return this.supervisor.deleteMessage(sessionRef, messageId);
  }

  navigateSessionTree(
    sessionRef: SessionRef,
    targetId: string,
    options?: NavigateSessionTreeOptions,
  ): Promise<NavigateSessionTreeResult> {
    return this.supervisor.navigateSessionTree(sessionRef, targetId, options);
  }

  getSessionCommands(sessionRef: SessionRef) {
    return this.supervisor.getSessionCommands(sessionRef);
  }

  respondToHostUiRequest(sessionRef: SessionRef, response: HostUiResponse): Promise<void> {
    return this.supervisor.respondToHostUiRequest(sessionRef, response);
  }

  subscribe(sessionRef: SessionRef, listener: SessionEventListener): Unsubscribe {
    return this.supervisor.subscribe(sessionRef, listener);
  }

  closeSession(sessionRef: SessionRef): Promise<void> {
    return this.supervisor.closeSession(sessionRef);
  }

  listWorkspaces(): Promise<WorkspaceCatalogSnapshot> {
    return this.supervisor.listWorkspaces();
  }

  listSessions(workspaceId?: WorkspaceId): Promise<SessionCatalogSnapshot> {
    return this.supervisor.listSessions(workspaceId);
  }

  syncWorkspace(path: string, displayName?: string): Promise<SyncWorkspaceResult> {
    return this.supervisor.syncWorkspace(path, displayName);
  }

  reconcileWorkspace(workspaceId: WorkspaceId): Promise<SyncWorkspaceResult | undefined> {
    return this.supervisor.reconcileWorkspace(workspaceId);
  }

  getSessionFilePath(sessionRef: SessionRef): Promise<string | undefined> {
    return this.supervisor.getSessionFilePath(sessionRef);
  }

  renameWorkspace(workspaceId: WorkspaceId, displayName: string) {
    return this.supervisor.renameWorkspace(workspaceId, displayName);
  }

  async removeWorkspace(workspaceId: WorkspaceId): Promise<void> {
    await this.supervisor.removeWorkspace(workspaceId);
    this.runtimeSupervisor.removeWorkspace(workspaceId);
  }

  getTranscript(sessionRef: SessionRef) {
    return this.supervisor.getTranscript(sessionRef);
  }

  getSessionSchemaInfo(sessionRef: SessionRef) {
    return this.supervisor.getSessionSchemaInfo(sessionRef);
  }

  generateThreadTitle(
    workspace: WorkspaceRef,
    options: GenerateThreadTitleOptions,
  ): Promise<string | null> {
    if (this.generateThreadTitleOverride) {
      return Promise.resolve(this.generateThreadTitleOverride(workspace, options)).then(
        (override) =>
          override !== undefined
            ? override
            : generateThreadTitle(workspace, options, {
                agentDir: this.agentDir,
              }),
      );
    }
    return generateThreadTitle(workspace, options, {
      agentDir: this.agentDir,
    });
  }

  generateComposerSuggestion(
    workspace: WorkspaceRef,
    options: GenerateComposerSuggestionOptions,
  ): Promise<ComposerSuggestionResult | null> {
    if (this.generateComposerSuggestionOverride) {
      return Promise.resolve(this.generateComposerSuggestionOverride(workspace, options)).then(
        (override) =>
          override !== undefined
            ? override
            : generateComposerSuggestion(workspace, options, {
                agentDir: this.agentDir,
              }),
      );
    }
    return generateComposerSuggestion(workspace, options, {
      agentDir: this.agentDir,
    });
  }
}

export function createPiSdkDriver(options?: PiSdkDriverConfig): PiSdkDriver {
  return new PiSdkDriver(options);
}
