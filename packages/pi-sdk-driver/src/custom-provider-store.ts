import { chmod, readFile } from "node:fs/promises";
import { writeJsonFileAtomic } from "@pi-gui/catalogs/node/atomic-write";
import {
  BUILT_IN_PROVIDER_IDS,
  CUSTOM_PROVIDER_ID_PATTERN,
  CUSTOM_PROVIDER_PLACEHOLDER_API_KEY,
  isValidHttpBaseUrl,
  OPENAI_COMPLETIONS_API,
  PI_GUI_CUSTOM_PROVIDER_MARKER,
  type CustomProviderEntry,
  type CustomProviderInput,
  type CustomProviderModelInput,
} from "./custom-provider-types.js";

export type {
  CustomProviderEntry,
  CustomProviderInput,
  CustomProviderModelInput,
} from "./custom-provider-types.js";
export {
  BUILT_IN_PROVIDER_IDS,
  CUSTOM_PROVIDER_ID_PATTERN,
  CUSTOM_PROVIDER_PLACEHOLDER_API_KEY,
  isValidHttpBaseUrl,
  OPENAI_COMPLETIONS_API,
  PI_GUI_CUSTOM_PROVIDER_MARKER,
} from "./custom-provider-types.js";

interface ModelsJson extends Record<string, unknown> {
  providers?: Record<string, unknown>;
}

/** What pi's built-in catalog declares about a model; absent fields stay undefined. */
export interface CatalogModel {
  readonly input?: readonly ("text" | "image")[];
  readonly contextWindow?: number;
  readonly cost?: Readonly<Record<string, unknown>>;
  readonly reasoning?: boolean;
  readonly thinkingLevelMap?: Readonly<Record<string, string | null>>;
}

/**
 * pi's built-in catalog entry for a provider/model, undefined when unknown. An endpoint
 * model saved without these fields overrides the catalog model and falls to pi's defaults
 * (128000 window, zero price, no reasoning), so the declared values are taken from here.
 */
export type CatalogLookup = (
  providerId: string,
  modelId: string,
  baseUrl?: string,
) => CatalogModel | undefined | Promise<CatalogModel | undefined>;

export class CustomProviderStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly modelsJsonPath: string,
    private readonly catalog: CatalogLookup = () => undefined,
  ) {}

  /** Gives saved endpoint models the window, price and effort levels pi's catalog declares. */
  async backfillCatalogModels(): Promise<void> {
    await this.enqueue(async () => {
      const data = await readModelsJson(this.modelsJsonPath);
      let changed = false;
      for (const [providerId, config] of Object.entries(data.providers ?? {})) {
        if (!isRecord(config) || !isPiGuiCustomProviderConfig(providerId, config)) continue;
        for (const model of Array.isArray(config.models) ? config.models : []) {
          if (!isRecord(model) || typeof model.id !== "string") continue;
          if (
            applyCatalogModel(
              model,
              await this.catalog(
                providerId,
                model.id,
                typeof config.baseUrl === "string" ? config.baseUrl : undefined,
              ),
            )
          )
            changed = true;
        }
      }
      if (changed) await atomicWriteJson(this.modelsJsonPath, data);
    });
  }

  async refreshStrataCapabilities(request = fetch): Promise<void> {
    await this.enqueue(async () => {
      const data = await readModelsJson(this.modelsJsonPath);
      const provider = data.providers?.strata;
      if (
        !isRecord(provider) ||
        typeof provider.baseUrl !== "string" ||
        !Array.isArray(provider.models)
      )
        return;
      const endpoint = new URL(provider.baseUrl.replace(/\/$/, "") + "/models");
      if (
        !["http:", "https:"].includes(endpoint.protocol) ||
        endpoint.username ||
        endpoint.password ||
        !["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)
      )
        return;
      const response = await request(endpoint, {
        signal: AbortSignal.timeout(5000),
        redirect: "error",
      });
      if (!response.ok)
        throw new Error(`Strata capability discovery failed (HTTP ${response.status}).`);
      const catalog: unknown = await response.json();
      if (!isRecord(catalog) || !Array.isArray(catalog.data))
        throw new Error("Invalid Strata model catalog.");
      const vision = new Set<string>();
      const textOnly = new Set<string>();
      for (const entry of catalog.data) {
        if (!isRecord(entry) || typeof entry.id !== "string" || !isRecord(entry.architecture))
          continue;
        const modalities = entry.architecture.input_modalities;
        const list = Array.isArray(modalities)
          ? modalities
          : typeof modalities === "string"
            ? modalities.split(/[\s,]+/)
            : [];
        if (list.includes("image")) vision.add(entry.id);
        else if (list.includes("text")) textOnly.add(entry.id);
      }
      const efforts = new Map(
        catalog.data
          .filter(isRecord)
          .filter((entry) => typeof entry.id === "string")
          .map((entry) => [entry.id as string, reasoningEffortsOf(entry, true)]),
      );
      const windows = new Map(
        catalog.data
          .filter(isRecord)
          .map((entry) => [entry.id, positiveContextLength(entry.context_length)]),
      );
      const nativeModels = await this.nativeInstalledModels(request, endpoint);
      let changed = false;
      for (const model of provider.models) {
        if (!isRecord(model) || typeof model.id !== "string") continue;
        const native = nativeModels.get(model.id);
        const loadedWindow = windows.get(model.id) ?? native?.contextWindow;
        if (
          loadedWindow !== undefined &&
          loadedWindow >= 2 &&
          model.contextWindow !== loadedWindow
        ) {
          model.contextWindow = loadedWindow;
          changed = true;
        }
        if (model.input === undefined) {
          if (vision.has(model.id) || native?.vision === true) {
            model.input = ["text", "image"];
            changed = true;
          } else if (native?.vision === false) {
            model.input = ["text"];
            changed = true;
          }
        } else if (
          Array.isArray(model.input) &&
          model.input.includes("image") &&
          ((textOnly.has(model.id) && !vision.has(model.id)) || native?.vision === false)
        ) {
          // A local server restarted without its projector must not leave a stale
          // image capability that bypasses the local text-only vision helper.
          model.input = ["text"];
          changed = true;
        }
        const reported = typeof model.id === "string" ? (efforts.get(model.id) ?? []) : [];
        const fallback =
          reported.length === 0 && native !== undefined ? strataFamilyEfforts(model.id) : [];
        if (applyServerEfforts(model, reported.length ? reported : fallback)) changed = true;
        if (
          model.maxTokens === undefined &&
          positiveContextLength(model.contextWindow) !== undefined &&
          (native !== undefined || reported.length > 0)
        ) {
          model.maxTokens = localStrataOutputBudget(model.contextWindow as number);
          changed = true;
        }
      }
      if (changed) await atomicWriteJson(this.modelsJsonPath, data);
    });
  }

  /** Optional Strata host enrichment: installed models keep capabilities before a model is loaded. */
  private async nativeInstalledModels(
    request: typeof fetch,
    vaultEndpoint: URL,
  ): Promise<Map<string, { contextWindow?: number; vision?: boolean }>> {
    const result = new Map<string, { contextWindow?: number; vision?: boolean }>();
    let endpoint: URL;
    try {
      endpoint = new URL("/api/native", vaultEndpoint.origin);
    } catch {
      return result;
    }
    if (
      !["http:", "https:"].includes(endpoint.protocol) ||
      endpoint.username ||
      endpoint.password ||
      !["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)
    )
      return result;
    try {
      const response = await request(endpoint, {
        signal: AbortSignal.timeout(5000),
        redirect: "error",
      });
      if (!response.ok) return result;
      const payload: unknown = await response.json();
      if (
        !isRecord(payload) ||
        !isRecord(payload.installed) ||
        !Array.isArray(payload.installed.models)
      )
        return result;
      for (const entry of payload.installed.models) {
        if (!isRecord(entry) || typeof entry.model !== "string") continue;
        const contextWindow = positiveContextLength(entry.context);
        const vision =
          entry.visionEnabled === true || entry.images === "yes"
            ? true
            : entry.images === "off" || entry.visionEnabled === false
              ? false
              : undefined;
        result.set(entry.model, {
          ...(contextWindow !== undefined ? { contextWindow } : {}),
          ...(vision !== undefined ? { vision } : {}),
        });
      }
    } catch {
      /* Older Strata hosts have no /api/native; /v1/models still works. */
    }
    return result;
  }

  async list(): Promise<readonly CustomProviderEntry[]> {
    return this.enqueue(async () => {
      const data = await readModelsJson(this.modelsJsonPath);
      return readCustomProviders(data);
    });
  }

  /** Read-only identities, including offline built-ins and configs this app must not edit. */
  async listEndpoints(): Promise<readonly { providerId: string; baseUrl: string }[]> {
    return this.enqueue(async () => {
      const data = await readModelsJson(this.modelsJsonPath);
      return Object.entries(data.providers ?? {}).flatMap(([providerId, config]) =>
        isRecord(config) && typeof config.baseUrl === "string"
          ? [{ providerId, baseUrl: config.baseUrl }]
          : [],
      );
    });
  }

  async set(input: CustomProviderInput): Promise<void> {
    validateInput(input);
    await this.enqueue(async () => {
      const data = await readModelsJson(this.modelsJsonPath);
      const providers = ensureProvidersRecord(data);
      const existing = providers[input.providerId];
      if (
        Object.hasOwn(providers, input.providerId) &&
        (!isRecord(existing) || !isPiGuiCustomProviderConfig(input.providerId, existing))
      ) {
        throw new Error(
          `Provider ID "${input.providerId}" already exists in models.json and is not managed by pi-gui.`,
        );
      }
      providers[input.providerId] = await toProviderConfig(input, this.catalog);
      await atomicWriteJson(this.modelsJsonPath, data);
    });
  }

  async refreshLmStudioModels(request = fetch): Promise<void> {
    await this.enqueue(async () => {
      const data = await readModelsJson(this.modelsJsonPath);
      const provider = data.providers?.lmstudio;
      if (!isRecord(provider) || typeof provider.baseUrl !== "string") return;
      const endpoint = new URL("/api/v0/models", provider.baseUrl);
      if (
        !["http:", "https:"].includes(endpoint.protocol) ||
        !["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)
      ) {
        throw new Error("LM Studio model discovery requires a loopback endpoint.");
      }
      const response = await request(endpoint, {
        signal: AbortSignal.timeout(5000),
        redirect: "error",
      });
      if (!response.ok)
        throw new Error(`LM Studio model discovery failed (HTTP ${response.status}).`);
      const catalog: unknown = await response.json();
      if (!isRecord(catalog) || !Array.isArray(catalog.data)) {
        throw new Error("LM Studio returned an invalid model list.");
      }
      if (provider.models !== undefined && !Array.isArray(provider.models)) {
        throw new Error("LM Studio models.json configuration has an invalid model list.");
      }
      const models: unknown[] = provider.models ?? [];
      const existing = new Map(models.filter(isRecord).map((model) => [model.id, model]));
      let updatedContext = false;
      const additions = [];
      for (const entry of catalog.data) {
        if (
          !isRecord(entry) ||
          typeof entry.id !== "string" ||
          !entry.id.trim() ||
          (entry.type !== "llm" && entry.type !== "vlm")
        )
          continue;
        const loaded = positiveContextLength(entry.loaded_context_length);
        const maximum = positiveContextLength(entry.max_context_length);
        const current = existing.get(entry.id);
        if (current) {
          if (loaded !== undefined && loaded >= 2) {
            if (current.contextWindow !== loaded) {
              current.contextWindow = loaded;
              updatedContext = true;
            }
            if (
              typeof current.maxTokens === "number" &&
              current.maxTokens > Math.floor(loaded / 2)
            ) {
              current.maxTokens = Math.floor(loaded / 2);
              updatedContext = true;
            }
          }
          if (entry.type === "vlm") {
            if (current.input === undefined) {
              current.input = ["text", "image"];
              updatedContext = true;
            }
          } else if (Array.isArray(current.input) && current.input.includes("image")) {
            current.input = ["text"];
            updatedContext = true;
          }
          if (applyServerEfforts(current, reasoningEffortsOf(entry))) updatedContext = true;
          continue;
        }

        const contextWindow = Math.min(loaded ?? 24576, maximum ?? Infinity);
        if (contextWindow < 2) continue;
        const model: Record<string, unknown> = {
          id: entry.id,
          name: entry.id,
          input: entry.type === "vlm" ? ["text", "image"] : ["text"],
          reasoning: false,
          contextWindow,
          maxTokens: Math.min(4096, Math.floor(contextWindow / 2)),
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        };
        applyServerEfforts(model, reasoningEffortsOf(entry));
        additions.push(model);
        existing.set(entry.id, model);
      }
      if (updatedContext || additions.length) {
        provider.models = [...models, ...additions];
        await atomicWriteJson(this.modelsJsonPath, data);
      }
    });
  }

  async delete(providerId: string): Promise<boolean> {
    return this.enqueue(async () => {
      const data = await readModelsJson(this.modelsJsonPath);
      const providers = data.providers;
      if (!providers || !Object.hasOwn(providers, providerId)) {
        return false;
      }
      const existing = providers[providerId];
      if (!isRecord(existing) || !isPiGuiCustomProviderConfig(providerId, existing)) {
        return false;
      }
      delete providers[providerId];
      await atomicWriteJson(this.modelsJsonPath, data);
      return true;
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => undefined);
    return next;
  }
}

function validateInput(input: CustomProviderInput): void {
  if (!CUSTOM_PROVIDER_ID_PATTERN.test(input.providerId)) {
    throw new Error(
      `Provider ID must be lowercase alphanumerics or dashes (max 64 chars): ${JSON.stringify(input.providerId)}`,
    );
  }
  if (!isValidHttpBaseUrl(input.baseUrl)) {
    throw new Error(
      `Base URL must start with http:// or https://: ${JSON.stringify(input.baseUrl)}`,
    );
  }
  if (input.models.length === 0) {
    throw new Error("At least one model is required.");
  }
  for (const model of input.models) {
    if (!model.id || typeof model.id !== "string") {
      throw new Error("Model id is required.");
    }
    if (model.contextWindow !== undefined && !Number.isFinite(model.contextWindow)) {
      throw new Error(`Model ${model.id} has non-numeric contextWindow.`);
    }
  }
}

async function toProviderConfig(
  input: CustomProviderInput,
  catalog: CatalogLookup,
): Promise<Record<string, unknown>> {
  const trimmedKey = input.apiKey?.trim();
  return {
    baseUrl: input.baseUrl,
    api: OPENAI_COMPLETIONS_API,
    apiKey: trimmedKey ? trimmedKey : CUSTOM_PROVIDER_PLACEHOLDER_API_KEY,
    [PI_GUI_CUSTOM_PROVIDER_MARKER]: true,
    models: await Promise.all(
      input.models.map(async (model) => {
        const entry: Record<string, unknown> = { id: model.id };
        if (model.contextWindow !== undefined) {
          entry.contextWindow = model.contextWindow;
        }
        applyCatalogModel(entry, await catalog(input.providerId, model.id, input.baseUrl));
        return entry;
      }),
    ),
  };
}

/** Fills only what the saved model does not declare; explicit values always win. */
function applyCatalogModel(
  model: Record<string, unknown>,
  catalog: CatalogModel | undefined,
): boolean {
  if (!catalog) return false;
  const before = JSON.stringify(model);
  if (model.input === undefined && catalog.input) model.input = [...catalog.input];
  if (
    positiveContextLength(model.contextWindow) === undefined &&
    catalog.contextWindow !== undefined
  ) {
    model.contextWindow = catalog.contextWindow;
  }
  if (!isRecord(model.cost) && catalog.cost !== undefined) {
    model.cost = { ...catalog.cost };
  }
  if (typeof model.reasoning !== "boolean" && typeof catalog.reasoning === "boolean") {
    model.reasoning = catalog.reasoning;
  }
  if (
    model.reasoning === true &&
    model.thinkingLevelMap === undefined &&
    catalog.thinkingLevelMap
  ) {
    model.thinkingLevelMap = { ...catalog.thinkingLevelMap };
  }
  if (model.reasoning === true) enableReasoningEffort(model);
  return JSON.stringify(model) !== before;
}

/**
 * pi sends `reasoning_effort` to an OpenAI-compatible endpoint only when this is set;
 * without it a chosen effort level would change nothing.
 */
function enableReasoningEffort(model: Record<string, unknown>): void {
  const compat = isRecord(model.compat) ? model.compat : {};
  if (compat.supportsReasoningEffort !== undefined) return;
  model.compat = { ...compat, supportsReasoningEffort: true };
}

const PI_EFFORTS: ReadonlySet<string> = new Set([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

function localStrataOutputBudget(contextWindow: number): number {
  return Math.max(4096, Math.min(32768, Math.floor(contextWindow * 0.3)));
}

function strataFamilyEfforts(id: string): string[] {
  if (/^nemochonk(?:[-_]|$)/i.test(id)) return ["off", "low", "high", "max"];
  if (/^(?:muse-glimmer|glimmer)(?:[-_]|$)/i.test(id)) return ["low", "medium", "high", "xhigh"];
  if (/^qwen4(?:[-_]|$)/i.test(id)) return ["off", "low", "high", "xhigh"];
  return [];
}

/** Effort names a local server reports that pi knows how to send. */
function reasoningEffortsOf(entry: Record<string, unknown>, strata = false): string[] {
  const reported = entry.supported_reasoning_efforts;
  if (Array.isArray(reported))
    return reported.filter(
      (effort): effort is string => typeof effort === "string" && PI_EFFORTS.has(effort),
    );
  // Older Strata catalogs omit efforts. Its API accepts these exact family words;
  // omission means the server default, not off. Do not infer this for other hosts/models.
  if (
    strata &&
    reported === undefined &&
    entry.owned_by === "strata" &&
    typeof entry.id === "string"
  )
    return strataFamilyEfforts(entry.id);
  return [];
}

function strataFamilyLevelMap(
  modelId: string,
  efforts: readonly string[],
): Record<string, string | null> {
  const base = Object.fromEntries(efforts.map((effort) => [effort, effort])) as Record<
    string,
    string | null
  >;
  if (/^nemochonk(?:[-_]|$)/i.test(modelId)) {
    if (base.off !== undefined) base.off = "none";
    base.minimal = null;
    base.medium = null;
    if (base.max !== undefined) base.xhigh = null;
    return base;
  }
  if (/^(?:muse-glimmer|glimmer)(?:[-_]|$)/i.test(modelId)) {
    base.off = null;
    base.minimal = null;
    return base;
  }
  if (/^qwen4(?:[-_]|$)/i.test(modelId)) {
    base.minimal = null;
    base.medium = null;
    return base;
  }
  return base;
}

/** Gives a server-synced model the effort levels its server reports. */
function applyServerEfforts(model: Record<string, unknown>, efforts: readonly string[]): boolean {
  if (efforts.length === 0) return false;
  const before = JSON.stringify(model);
  const off = isRecord(model.thinkingLevelMap) ? model.thinkingLevelMap.off : undefined;
  const modelId = typeof model.id === "string" ? model.id : "";
  model.reasoning = true;
  model.thinkingLevelMap = {
    ...strataFamilyLevelMap(modelId, efforts),
    ...(typeof off === "string" || off === null ? { off } : {}),
  };
  enableReasoningEffort(model);
  return JSON.stringify(model) !== before;
}

function readCustomProviders(data: ModelsJson): readonly CustomProviderEntry[] {
  const providers = data.providers;
  if (!providers) {
    return [];
  }
  const entries: CustomProviderEntry[] = [];
  for (const [providerId, rawConfig] of Object.entries(providers)) {
    if (!isRecord(rawConfig)) {
      continue;
    }
    const config = rawConfig;
    if (!isPiGuiCustomProviderConfig(providerId, config)) {
      continue;
    }
    const baseUrl = typeof config.baseUrl === "string" ? config.baseUrl : undefined;
    if (!baseUrl) {
      continue;
    }
    const models = Array.isArray(config.models)
      ? (config.models as unknown[])
          .map((raw): CustomProviderModelInput | undefined => {
            if (!raw || typeof raw !== "object") {
              return undefined;
            }
            const modelConfig = raw as Record<string, unknown>;
            if (typeof modelConfig.id !== "string" || !modelConfig.id) {
              return undefined;
            }
            const contextWindow =
              typeof modelConfig.contextWindow === "number" ? modelConfig.contextWindow : undefined;
            return contextWindow !== undefined
              ? { id: modelConfig.id, contextWindow }
              : { id: modelConfig.id };
          })
          .filter((entry): entry is CustomProviderModelInput => entry !== undefined)
      : [];
    const rawApiKey = typeof config.apiKey === "string" ? config.apiKey : undefined;
    const apiKey = rawApiKey === CUSTOM_PROVIDER_PLACEHOLDER_API_KEY ? undefined : rawApiKey;
    entries.push({
      providerId,
      baseUrl,
      ...(apiKey !== undefined ? { apiKey } : {}),
      models,
    });
  }
  entries.sort((left, right) => left.providerId.localeCompare(right.providerId));
  return entries;
}

function isPiGuiCustomProviderConfig(providerId: string, config: Record<string, unknown>): boolean {
  if (config[PI_GUI_CUSTOM_PROVIDER_MARKER] === true) {
    return true;
  }
  if (BUILT_IN_PROVIDER_IDS.has(providerId)) {
    return false;
  }
  return (
    config.api === OPENAI_COMPLETIONS_API &&
    typeof config.baseUrl === "string" &&
    Array.isArray(config.models) &&
    config.models.length > 0
  );
}

function ensureProvidersRecord(data: ModelsJson): Record<string, unknown> {
  return (data.providers ??= {});
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isMissingFileError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function readModelsJson(path: string): Promise<ModelsJson> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFileError(error)) {
      return {};
    }
    throw error;
  }
  if (text.trim().length === 0) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `${path} is not valid JSON. Fix or remove the file before editing custom endpoints from the app. (${
        error instanceof Error ? error.message : String(error)
      })`,
    );
  }
  if (!isRecord(parsed)) {
    throw new Error(`${path} must contain a JSON object at the top level.`);
  }
  if (Object.hasOwn(parsed, "providers") && !isRecord(parsed.providers)) {
    throw new Error(
      `${path} must contain a JSON object for providers. Existing data was not changed.`,
    );
  }
  return { ...parsed, ...(isRecord(parsed.providers) ? { providers: parsed.providers } : {}) };
}

async function atomicWriteJson(path: string, data: Record<string, unknown>): Promise<void> {
  await writeJsonFileAtomic(path, data);
  await restrictToOwner(path);
}

/**
 * models.json holds provider keys verbatim because Pi reads the same file from its CLI, so the
 * file cannot be encrypted without breaking that contract. On POSIX keep it owner-only; on
 * Windows the profile ACL is the boundary. The write itself always succeeds: a chmod problem
 * must not turn a saved provider into an error.
 */
async function restrictToOwner(filePath: string): Promise<void> {
  if (process.platform === "win32") return;
  try {
    await chmod(filePath, 0o600);
  } catch {
    // Best effort; the caller still owns the saved configuration.
  }
}

function positiveContextLength(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}
