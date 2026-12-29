import {
  parseExtensionAction,
  type ExtensionFlagValues,
  type HostUiResponse,
} from "@pi-gui/session-driver";
import type { ExtensionActionRequest } from "../../contracts/extension-actions";
import type {
  CreateProjectInput,
  RenameProjectInput,
  SetProjectFoldersInput,
} from "../../contracts/projects";
import type { NavigateSessionTreeOptions } from "@pi-gui/session-driver/types";
import type {
  RuntimeSettingsSnapshot,
  RuntimeSkillExposure,
} from "@pi-gui/session-driver/runtime-types";
import {
  SUBAGENT_EFFORT_VALUES,
  SUBAGENT_MAX_PARALLEL_MAX,
  SUBAGENT_MAX_PARALLEL_MIN,
  type SubagentSettings,
} from "@pi-gui/session-driver";
import {
  isThemeMode,
  isThemePresetId,
  type AppView,
  type ComposerAttachment,
  type CreateSessionInput,
  type CreateWorktreeInput,
  type ForkThreadInput,
  type ModelSettingsScopeMode,
  type NotificationPreferences,
  type RemoveWorktreeInput,
  type SendChildThreadFollowUpInput,
  type SetChildSupervisionLoopInput,
  type StartThreadInput,
  type ThemeMode,
  type ThemePresetId,
  type ThreadGrouping,
  type WorkspaceSessionTarget,
  clampUiScalePercent,
  clampAutoCompactThresholdPercent,
  isThreadGrouping,
} from "../../contracts/desktop-state";
import { isTextColor } from "../../contracts/theme";
import type {
  CustomProviderConfig,
  CustomProviderProbeInput,
  McpServerExposure,
  McpServerScope,
  NewMcpServerInput,
  TerminalSize,
} from "../../contracts/ipc";
import { assertComposerAttachmentsAccepted } from "../../contracts/composer-attachments";
import {
  decodeTaskWorkbenchTemplate,
  type SaveTaskWorkbenchTemplateInput,
} from "../../contracts/workbench";

export function expectSaveTaskWorkbenchTemplateInput(
  value: unknown,
): SaveTaskWorkbenchTemplateInput {
  const input = expectRecord(value, "workbench save");
  if (Object.keys(input).some((key) => !["target", "template", "sequence"].includes(key))) {
    throw new TypeError("workbench save contains an unsupported field");
  }
  if (
    typeof input.sequence !== "number" ||
    !Number.isSafeInteger(input.sequence) ||
    input.sequence < 1
  ) {
    throw new TypeError("workbench sequence must be a positive safe integer");
  }
  return {
    target: expectSessionTarget(input.target),
    template: decodeTaskWorkbenchTemplate(input.template),
    sequence: input.sequence,
  };
}

export function expectString(value: unknown, name: string): string {
  if (typeof value !== "string") {
    throw new TypeError(`${name} must be a string`);
  }
  return value;
}

function expectInputRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected an object payload");
  }
  return value as Record<string, unknown>;
}

export function expectNonEmptyString(value: unknown, name: string): string {
  const parsed = expectString(value, name).trim();
  if (!parsed) {
    throw new TypeError(`${name} must not be empty`);
  }
  return parsed;
}

export function expectOptionalString(value: unknown, name: string): string | undefined {
  return value === undefined ? undefined : expectString(value, name);
}

export function expectBoolean(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") {
    throw new TypeError(`${name} must be a boolean`);
  }
  return value;
}

function expectOptionalBoolean(value: unknown, name: string): boolean | undefined {
  return value === undefined ? undefined : expectBoolean(value, name);
}

function expectOptionalNonEmptyString(value: unknown, name: string): string | undefined {
  return value === undefined ? undefined : expectNonEmptyString(value, name);
}

function expectOptionalNonNegativeInteger(value: unknown, name: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${name} must be a non-negative integer`);
  }
  return value;
}

export function expectStringArray(value: unknown, name: string): readonly string[] {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    throw new TypeError(`${name} must be an array of strings`);
  }
  return value;
}

export function expectRecord(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function expectSkillExposure(
  value: unknown,
  name = "exposure",
  nullable = false,
): RuntimeSkillExposure | null {
  if (nullable && value === null) return null;
  if (value !== "catalog" && value !== "deferred" && value !== "off") {
    throw new TypeError(`${name} must be catalog, deferred, off${nullable ? ", or null" : ""}`);
  }
  return value;
}

export function expectSkillSetPatch(value: unknown): {
  readonly name?: string;
  readonly mode?: RuntimeSkillExposure;
} {
  const record = expectRecord(value, "patch");
  if (Object.keys(record).some((key) => key !== "name" && key !== "mode")) {
    throw new TypeError("patch contains an unsupported field");
  }
  const name = record.name === undefined ? undefined : expectNonEmptyString(record.name, "name");
  const mode =
    record.mode === undefined
      ? undefined
      : (expectSkillExposure(record.mode, "mode") as RuntimeSkillExposure);
  if (name === undefined && mode === undefined) {
    throw new TypeError("patch must include name or mode");
  }
  return { ...(name !== undefined ? { name } : {}), ...(mode !== undefined ? { mode } : {}) };
}

export function expectSessionTarget(value: unknown, name = "target"): WorkspaceSessionTarget {
  const record = expectRecord(value, name);
  return {
    workspaceId: expectNonEmptyString(record.workspaceId, `${name}.workspaceId`),
    sessionId: expectNonEmptyString(record.sessionId, `${name}.sessionId`),
  };
}

export function expectAppView(value: unknown, name = "view"): AppView {
  if (
    value !== "threads" &&
    value !== "new-thread" &&
    value !== "skills" &&
    value !== "extensions" &&
    value !== "settings"
  ) {
    throw new TypeError(`${name} must be a supported app view`);
  }
  return value;
}

export function expectThreadGrouping(value: unknown, name = "grouping"): ThreadGrouping {
  if (!isThreadGrouping(value)) {
    throw new TypeError(`${name} must be time or workspace`);
  }
  return value;
}

export function expectThemeMode(value: unknown, name = "mode"): ThemeMode {
  if (!isThemeMode(value)) {
    throw new TypeError(`${name} must be system, light, or dark`);
  }
  return value;
}

export function expectThemePresetId(value: unknown, name = "presetId"): ThemePresetId {
  if (!isThemePresetId(value)) {
    throw new TypeError(`${name} must be a supported theme preset`);
  }
  return value;
}

export function expectUiScalePercent(value: unknown, name = "uiScalePercent"): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a number`);
  }
  return clampUiScalePercent(value);
}

/** `null` clears the override; a string must be a plain `#rrggbb` colour. */
export function expectTextColor(value: unknown, name = "textColor"): string | null {
  if (value === null) return null;
  if (!isTextColor(value)) {
    throw new TypeError(`${name} must be a #rrggbb colour or null`);
  }
  return value;
}

/** `null` clears the threshold (follow pi's settings); otherwise an integer percent in the 50–95 band. */
export function expectAutoCompactThresholdPercent(
  value: unknown,
  name = "autoCompactThresholdPercent",
): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a number or null`);
  }
  return clampAutoCompactThresholdPercent(value);
}

export function expectModelSettingsScopeMode(
  value: unknown,
  name = "mode",
): ModelSettingsScopeMode {
  if (value !== "app-global" && value !== "per-repo") {
    throw new TypeError(`${name} must be app-global or per-repo`);
  }
  return value;
}

export function expectThinkingLevel(
  value: unknown,
  name = "thinkingLevel",
): NonNullable<RuntimeSettingsSnapshot["defaultThinkingLevel"]> {
  if (
    value !== "off" &&
    value !== "minimal" &&
    value !== "low" &&
    value !== "medium" &&
    value !== "high" &&
    value !== "xhigh" &&
    value !== "max"
  ) {
    throw new TypeError(`${name} must be a supported thinking level`);
  }
  return value;
}

export function expectOptionalThinkingLevel(
  value: unknown,
  name = "thinkingLevel",
): RuntimeSettingsSnapshot["defaultThinkingLevel"] {
  return value === undefined ? undefined : expectThinkingLevel(value, name);
}

export function expectCreateWorktreeInput(value: unknown): CreateWorktreeInput {
  const record = expectRecord(value, "input");
  return {
    workspaceId: expectNonEmptyString(record.workspaceId, "input.workspaceId"),
    fromSessionWorkspaceId: expectOptionalNonEmptyString(
      record.fromSessionWorkspaceId,
      "input.fromSessionWorkspaceId",
    ),
    fromSessionId: expectOptionalNonEmptyString(record.fromSessionId, "input.fromSessionId"),
  };
}

export function expectRemoveWorktreeInput(value: unknown): RemoveWorktreeInput {
  const record = expectRecord(value, "input");
  return {
    workspaceId: expectNonEmptyString(record.workspaceId, "input.workspaceId"),
    worktreeId: expectNonEmptyString(record.worktreeId, "input.worktreeId"),
  };
}

export function expectCreateSessionInput(value: unknown): CreateSessionInput {
  const record = expectRecord(value, "input");
  return {
    workspaceId: expectNonEmptyString(record.workspaceId, "input.workspaceId"),
    title: expectOptionalString(record.title, "input.title"),
  };
}

export function expectStartThreadInput(value: unknown): StartThreadInput {
  const record = expectRecord(value, "input");
  const environment = record.environment;
  if (environment !== "local" && environment !== "worktree") {
    throw new TypeError("input.environment must be local or worktree");
  }
  return {
    rootWorkspaceId: expectNonEmptyString(record.rootWorkspaceId, "input.rootWorkspaceId"),
    environment,
    prompt: expectOptionalString(record.prompt, "input.prompt"),
    attachments:
      record.attachments === undefined
        ? undefined
        : expectComposerAttachments(record.attachments, "input.attachments"),
    provider: expectOptionalNonEmptyString(record.provider, "input.provider"),
    modelId: expectOptionalNonEmptyString(record.modelId, "input.modelId"),
    thinkingLevel: expectOptionalString(record.thinkingLevel, "input.thinkingLevel"),
    extensionFlags:
      record.extensionFlags === undefined
        ? undefined
        : expectExtensionFlags(record.extensionFlags, "input.extensionFlags"),
  };
}

/** Flag values keyed by flag name; which names and types are valid is checked against the runtime in main. */
function expectExtensionFlags(value: unknown, label: string): ExtensionFlagValues {
  return Object.fromEntries(
    Object.entries(expectRecord(value, label)).map(([name, flagValue]) => {
      if (!name.trim()) throw new TypeError(`${label} flag names must be non-empty`);
      if (typeof flagValue !== "boolean" && typeof flagValue !== "string") {
        throw new TypeError(`${label}.${name} must be a boolean or string`);
      }
      return [name, flagValue] as const;
    }),
  );
}

export function expectForkThreadInput(value: unknown): ForkThreadInput {
  const record = expectRecord(value, "input");
  const environment = record.environment;
  if (environment !== "local" && environment !== "worktree") {
    throw new TypeError("input.environment must be local or worktree");
  }
  const position = record.position;
  if (
    position !== undefined &&
    position !== "before" &&
    position !== "at" &&
    position !== "after"
  ) {
    throw new TypeError("input.position must be before, at, or after");
  }
  return {
    sourceWorkspaceId: expectNonEmptyString(record.sourceWorkspaceId, "input.sourceWorkspaceId"),
    sourceSessionId: expectNonEmptyString(record.sourceSessionId, "input.sourceSessionId"),
    rootWorkspaceId: expectNonEmptyString(record.rootWorkspaceId, "input.rootWorkspaceId"),
    environment,
    sourceMessageId: expectOptionalNonEmptyString(record.sourceMessageId, "input.sourceMessageId"),
    sourceMessageIndex: expectOptionalNonNegativeInteger(
      record.sourceMessageIndex,
      "input.sourceMessageIndex",
    ),
    userMessageIndex: expectOptionalNonNegativeInteger(
      record.userMessageIndex,
      "input.userMessageIndex",
    ),
    position,
  };
}

export function expectSendChildThreadFollowUpInput(value: unknown): SendChildThreadFollowUpInput {
  const record = expectRecord(value, "input");
  return {
    childThreadId: expectNonEmptyString(record.childThreadId, "input.childThreadId"),
    text: expectString(record.text, "input.text"),
  };
}

export function expectSetChildSupervisionLoopInput(value: unknown): SetChildSupervisionLoopInput {
  const record = expectRecord(value, "input");
  if (record.gate !== "continue" && record.gate !== "stop") {
    throw new TypeError("input.gate must be continue or stop");
  }
  return {
    childThreadId: expectNonEmptyString(record.childThreadId, "input.childThreadId"),
    gate: record.gate,
  };
}

export function expectNotificationPreferences(value: unknown): Partial<NotificationPreferences> {
  const record = expectRecord(value, "preferences");
  let preferences: Partial<NotificationPreferences> = {};
  for (const key of ["backgroundCompletion", "backgroundFailure", "attentionNeeded"] as const) {
    if (Object.hasOwn(record, key)) {
      preferences = { ...preferences, [key]: expectBoolean(record[key], `preferences.${key}`) };
    }
  }
  if (Object.hasOwn(record, "soundVolume")) {
    const volume = record.soundVolume;
    if (typeof volume !== "number" || !Number.isFinite(volume) || volume < 0 || volume > 1) {
      throw new TypeError("Sound volume must be between 0 and 1.");
    }
    preferences = { ...preferences, soundVolume: volume };
  }
  return preferences;
}

export function expectCustomProviderConfig(value: unknown): CustomProviderConfig {
  const record = expectRecord(value, "config");
  if (!Array.isArray(record.models)) {
    throw new TypeError("config.models must be an array");
  }
  return {
    providerId: expectNonEmptyString(record.providerId, "config.providerId"),
    baseUrl: expectNonEmptyString(record.baseUrl, "config.baseUrl"),
    apiKey: expectOptionalString(record.apiKey, "config.apiKey"),
    models: record.models.map((model, index) => {
      const entry = expectRecord(model, `config.models[${index}]`);
      const contextWindow = entry.contextWindow;
      if (
        contextWindow !== undefined &&
        (typeof contextWindow !== "number" ||
          !Number.isSafeInteger(contextWindow) ||
          contextWindow <= 0)
      ) {
        throw new TypeError(`config.models[${index}].contextWindow must be a positive integer`);
      }
      return {
        id: expectNonEmptyString(entry.id, `config.models[${index}].id`),
        contextWindow,
      };
    }),
  };
}

export function expectSubagentSettings(value: unknown): SubagentSettings {
  const record = expectRecord(value, "subagentSettings");
  const modelMode = record.modelMode;
  if (modelMode !== "inherit" && modelMode !== "default" && modelMode !== "model") {
    throw new TypeError("modelMode must be inherit, default or model");
  }
  const effort = record.effort;
  if (
    typeof effort !== "string" ||
    !(SUBAGENT_EFFORT_VALUES as readonly string[]).includes(effort)
  ) {
    throw new TypeError("effort must be inherit, default or a thinking level");
  }
  const maxParallel = record.maxParallel;
  if (
    typeof maxParallel !== "number" ||
    !Number.isInteger(maxParallel) ||
    maxParallel < SUBAGENT_MAX_PARALLEL_MIN ||
    maxParallel > SUBAGENT_MAX_PARALLEL_MAX
  ) {
    throw new TypeError(
      `maxParallel must be an integer from ${SUBAGENT_MAX_PARALLEL_MIN} to ${SUBAGENT_MAX_PARALLEL_MAX}`,
    );
  }
  const provider = expectOptionalString(record.provider, "provider")?.trim();
  const modelId = expectOptionalString(record.modelId, "modelId")?.trim();
  if (modelMode === "model" && (!provider || !modelId)) {
    throw new TypeError("model provider and modelId are required for model mode");
  }
  return {
    modelMode,
    ...(modelMode === "model" ? { provider: provider!, modelId: modelId! } : {}),
    effort: effort as SubagentSettings["effort"],
    maxParallel,
  };
}

export function expectMcpServerScope(value: unknown): McpServerScope {
  if (value !== "global" && value !== "project") {
    throw new TypeError("scope must be global or project");
  }
  return value;
}

export function expectMcpServerExposure(value: unknown): McpServerExposure {
  if (value !== "codemode" && value !== "deferred" && value !== "direct" && value !== "hidden") {
    throw new TypeError("exposure must be codemode, deferred, direct or hidden");
  }
  return value;
}

export function expectMcpToolExposure(value: unknown): McpServerExposure | null {
  return value === null ? null : expectMcpServerExposure(value);
}

/** MCP tool names (or `*` patterns) as they appear in pi's `toolExposure` map. */
export function expectMcpToolName(value: unknown): string {
  const tool = expectNonEmptyString(value, "tool");
  if (tool.length > 128 || /[\u0000-\u001f\u007f]/.test(tool)) {
    throw new TypeError("tool must be 1-128 characters without control characters");
  }
  return tool;
}

/** pi's rule for MCP server names (`validateMcpServerConfig` in pi's `core/mcp-servers.js`). */
const MCP_SERVER_NAME = /^[A-Za-z0-9_-]+$/;

/** Main re-validates in the driver (URL scheme, empty command); this checks the IPC shape. */
export function expectNewMcpServerInput(value: unknown): NewMcpServerInput {
  const record = expectRecord(value, "server");
  const name = expectNonEmptyString(record.name, "server.name");
  if (!MCP_SERVER_NAME.test(name)) {
    throw new TypeError('server.name may only use letters, digits, "_" and "-"');
  }
  const description = expectOptionalString(record.description, "server.description");
  const named = description === undefined ? { name } : { name, description };
  if (record.url !== undefined) {
    if (record.command !== undefined || record.args !== undefined) {
      throw new TypeError("server needs either a url or a command, not both");
    }
    return { ...named, url: expectNonEmptyString(record.url, "server.url") };
  }
  return {
    ...named,
    command: expectNonEmptyString(record.command, "server.command"),
    args: record.args === undefined ? [] : [...expectStringArray(record.args, "server.args")],
  };
}

export function expectCustomProviderProbeInput(value: unknown): CustomProviderProbeInput {
  const record = expectRecord(value, "input");
  return {
    baseUrl: expectNonEmptyString(record.baseUrl, "input.baseUrl"),
    apiKey: expectOptionalString(record.apiKey, "input.apiKey"),
  };
}

export function expectHostUiResponse(value: unknown): HostUiResponse {
  const record = expectRecord(value, "response");
  const requestId = expectNonEmptyString(record.requestId, "response.requestId");
  const variants = [
    typeof record.value === "string",
    typeof record.confirmed === "boolean",
    record.cancelled === true,
  ].filter(Boolean).length;
  if (variants !== 1) {
    throw new TypeError("response must contain exactly one of value, confirmed, or cancelled");
  }
  if (typeof record.value === "string") {
    return { requestId, value: record.value };
  }
  if (typeof record.confirmed === "boolean") {
    return { requestId, confirmed: record.confirmed };
  }
  return { requestId, cancelled: true };
}

export function expectNavigateSessionTreeOptions(value: unknown): NavigateSessionTreeOptions {
  const record = expectRecord(value, "options");
  return {
    summarize: expectOptionalBoolean(record.summarize, "options.summarize"),
    sourceMessageIndex: expectOptionalNonNegativeInteger(
      record.sourceMessageIndex,
      "options.sourceMessageIndex",
    ),
    customInstructions: expectOptionalString(
      record.customInstructions,
      "options.customInstructions",
    ),
  };
}

export function expectTerminalSize(value: unknown, name = "size"): TerminalSize {
  const record = expectRecord(value, name);
  const cols = record.cols;
  const rows = record.rows;
  if (typeof cols !== "number" || !Number.isSafeInteger(cols) || cols <= 0) {
    throw new TypeError(`${name}.cols must be a positive integer`);
  }
  if (typeof rows !== "number" || !Number.isSafeInteger(rows) || rows <= 0) {
    throw new TypeError(`${name}.rows must be a positive integer`);
  }
  return { cols, rows };
}

export function expectWorkspaceFileListOptions(
  value: unknown,
): { readonly force?: boolean } | undefined {
  if (value === undefined) {
    return undefined;
  }
  const record = expectRecord(value, "options");
  return { force: expectOptionalBoolean(record.force, "options.force") };
}

export function expectComposerAttachments(
  value: unknown,
  name = "attachments",
): readonly ComposerAttachment[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`${name} must be an array`);
  }
  const attachments = value.map((attachment, index) => {
    const itemName = `${name}[${index}]`;
    const record = expectRecord(attachment, itemName);
    const common = {
      id: expectNonEmptyString(record.id, `${itemName}.id`),
      name: expectNonEmptyString(record.name, `${itemName}.name`),
      mimeType: expectNonEmptyString(record.mimeType, `${itemName}.mimeType`),
    };
    if (record.kind === "image") {
      return {
        ...common,
        kind: "image" as const,
        data: expectNonEmptyString(record.data, `${itemName}.data`),
      };
    }
    if (record.kind === "file") {
      const sizeBytes = expectOptionalNonNegativeInteger(record.sizeBytes, `${itemName}.sizeBytes`);
      return {
        ...common,
        kind: "file" as const,
        fsPath: expectNonEmptyString(record.fsPath, `${itemName}.fsPath`),
        sizeBytes,
      };
    }
    throw new TypeError(`${itemName}.kind must be image or file`);
  });
  return assertComposerAttachmentsAccepted([], attachments);
}

export function expectOptionalDeliverOptions(
  value: unknown,
): { readonly deliverAs?: "steer" | "followUp" } | undefined {
  if (value === undefined) {
    return undefined;
  }
  const record = expectRecord(value, "options");
  if (record.deliverAs === undefined) {
    return {};
  }
  if (record.deliverAs !== "steer" && record.deliverAs !== "followUp") {
    throw new TypeError("options.deliverAs must be steer or followUp");
  }
  return { deliverAs: record.deliverAs };
}

/** A card button's click. The action is extension-authored data, parsed by its one parser. */
export function expectExtensionActionRequest(raw: unknown): ExtensionActionRequest {
  const input = expectRecord(raw, "extension action request");
  const action = parseExtensionAction(input.action);
  if (!action) throw new Error("pi-gui does not support this button's action");
  return { target: expectSessionTarget(input.target), action };
}

export function decodeCreateProjectInput(value: unknown): CreateProjectInput {
  const record = expectInputRecord(value);
  if (!Array.isArray(record.folderPaths) || record.folderPaths.length === 0) {
    throw new Error("input.folderPaths must contain at least one folder");
  }
  return {
    ...(typeof record.name === "string" ? { name: record.name } : {}),
    folderPaths: record.folderPaths.map((entry) =>
      expectNonEmptyString(entry, "input.folderPaths[]"),
    ),
  };
}

export function decodeRenameProjectInput(value: unknown): RenameProjectInput {
  const record = expectInputRecord(value);
  return {
    projectId: expectNonEmptyString(record.projectId, "input.projectId"),
    name: expectNonEmptyString(record.name, "input.name"),
  };
}

export function decodeSetProjectFoldersInput(value: unknown): SetProjectFoldersInput {
  const record = expectInputRecord(value);
  if (!Array.isArray(record.folderPaths) || record.folderPaths.length === 0) {
    throw new Error("input.folderPaths must contain at least one folder");
  }
  return {
    projectId: expectNonEmptyString(record.projectId, "input.projectId"),
    folderPaths: record.folderPaths.map((entry) =>
      expectNonEmptyString(entry, "input.folderPaths[]"),
    ),
  };
}
