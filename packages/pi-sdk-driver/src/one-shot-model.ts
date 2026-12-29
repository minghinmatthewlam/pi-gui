import { join } from "node:path";
import {
  SessionManager,
  SettingsManager,
  createExtensionRuntime,
  createAgentSession,
  ModelRuntime,
  type CreateAgentSessionOptions,
  type ResourceLoader,
} from "@earendil-works/pi-coding-agent";
import type { SessionModelSelection, WorkspaceRef } from "@pi-gui/session-driver";
import { messageText as sessionMessageText } from "./session-supervisor-utils.js";
import { assertLocalModel, isLoopbackModel } from "./local-only.js";
import { withCredentialContext } from "./credential-context.js";

export interface OneShotModelUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly total: number;
}

export interface OneShotModelResult {
  readonly text: string;
  readonly usage?: OneShotModelUsage;
  readonly stopReason?: string;
  readonly errorMessage?: string;
}

export interface RunOneShotModelOptions {
  readonly systemPrompt: string;
  readonly prompt: string;
  readonly model?: SessionModelSelection;
  readonly maxTokens: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface OneShotModelDeps {
  readonly agentDir: string;
}

/**
 * Runs one bounded, tool-free model request in an isolated in-memory session.
 * Used for small background helpers (thread titles, next-step hints); it never
 * inherits the user's session history, tools, extensions, or reasoning level.
 */
export async function runOneShotModelPrompt(
  workspace: WorkspaceRef,
  options: RunOneShotModelOptions,
  deps: OneShotModelDeps,
): Promise<OneShotModelResult | null> {
  const prompt = options.prompt.trim();
  if (!prompt || options.signal?.aborted) {
    return null;
  }

  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: false },
  });
  const resourceLoader = createOneShotResourceLoader(options.systemPrompt);
  const modelRuntime = await ModelRuntime.create({
    authPath: join(deps.agentDir, "auth.json"),
    modelsPath: join(deps.agentDir, "models.json"),
    refreshOnCreate: false,
  });
  await modelRuntime.refresh({ allowNetwork: false });

  const createOptions: CreateAgentSessionOptions = {
    cwd: workspace.path,
    agentDir: deps.agentDir,
    modelRuntime,
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.inMemory(),
    tools: [],
    thinkingLevel: "off",
  };
  if (options.model) {
    const selectedModel = modelRuntime.getModel(options.model.provider, options.model.modelId);
    if (!selectedModel) {
      console.warn(
        `[one-shot-model] model not found provider=${options.model.provider} model=${options.model.modelId}`,
      );
      return null;
    }
    createOptions.model = { ...selectedModel, maxTokens: options.maxTokens };
  }

  const { session } = await createAgentSession(createOptions);
  session.agent.streamFunction = withCredentialContext(session.agent.streamFunction);
  const handleAbort = () => {
    void session.abort().catch(() => undefined);
  };
  options.signal?.addEventListener("abort", handleAbort, { once: true });
  const timeout = setTimeout(handleAbort, options.timeoutMs ?? 30_000);
  try {
    if (options.signal?.aborted) {
      return null;
    }
    if (!session.model) {
      console.warn("[one-shot-model] session has no model");
      return null;
    }
    assertLocalModel(session.model);
    if (session.model.maxTokens > options.maxTokens) {
      await session.setModel({ ...session.model, maxTokens: options.maxTokens });
    }
    const auth = await session.modelRuntime.getAuth(session.model.provider);
    if (!auth?.auth.apiKey) {
      if (!isLoopbackModel(session.model)) {
        console.warn(
          `[one-shot-model] no auth provider=${session.model.provider} model=${session.model.id}`,
        );
        return null;
      }
      await session.modelRuntime.setRuntimeApiKey(session.model.provider, "local");
    }

    await session.prompt(prompt, { source: "interactive" });
    const lastAssistant = extractLastAssistant(session);
    return {
      text: lastAssistant?.text ?? "",
      ...(lastAssistant?.usage ? { usage: lastAssistant.usage } : {}),
      ...(lastAssistant?.stopReason ? { stopReason: lastAssistant.stopReason } : {}),
      ...(lastAssistant?.errorMessage ? { errorMessage: lastAssistant.errorMessage } : {}),
    };
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", handleAbort);
    session.dispose();
  }
}

function createOneShotResourceLoader(systemPrompt: string): ResourceLoader {
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => systemPrompt,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
}

function extractLastAssistant(session: { readonly messages: readonly unknown[] }):
  | {
      readonly text: string;
      readonly usage?: OneShotModelUsage;
      readonly stopReason?: string;
      readonly errorMessage?: string;
    }
  | undefined {
  for (let index = session.messages.length - 1; index >= 0; index -= 1) {
    const message = session.messages[index];
    if (!isRecord(message) || message.role !== "assistant") {
      continue;
    }
    const usage = readUsage(message.usage);
    const stopReason = typeof message.stopReason === "string" ? message.stopReason : undefined;
    const errorMessage =
      typeof message.errorMessage === "string" ? message.errorMessage : undefined;
    return {
      text: sessionMessageText(message),
      ...(usage ? { usage } : {}),
      ...(stopReason ? { stopReason } : {}),
      ...(errorMessage ? { errorMessage } : {}),
    };
  }
  return undefined;
}

function readUsage(value: unknown): OneShotModelUsage | undefined {
  if (!isRecord(value)) return undefined;
  const count = (key: string): number => {
    const field = value[key];
    return typeof field === "number" && Number.isFinite(field) && field > 0 ? field : 0;
  };
  const input = count("input");
  const output = count("output");
  const cacheRead = count("cacheRead");
  const cacheWrite = count("cacheWrite");
  const total = count("totalTokens") || input + output + cacheRead + cacheWrite;
  if (total === 0) return undefined;
  return { input, output, cacheRead, cacheWrite, total };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
