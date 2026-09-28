import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";

/**
 * Shape of the models the runtime registry hands back. The catalog cache stores
 * the very same objects, so overlay entries can be used anywhere a registry
 * model is expected (session creation, auth resolution, model switching).
 */
export type CatalogModel = NonNullable<ReturnType<ModelRegistry["find"]>>;

/**
 * File name of pi's persisted pi.dev catalog cache. The pi CLI writes it next to
 * `models.json` and revalidates it on its own refresh schedule; this driver only
 * reads it (see `ModelCatalogOverlay`).
 */
export const MODEL_CATALOG_STORE_FILE = "models-store.json";

const DEFAULT_INPUT: CatalogModel["input"] = ["text"];
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 16_384;
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/**
 * Read-only overlay of the pi.dev model catalog cache (`models-store.json`) that
 * pi itself keeps next to `models.json`.
 *
 * pi overlays that cache onto its bundled catalogs, which is how a model such as
 * `deepseek/deepseek-flash` is selectable in the CLI even though it is absent
 * from the bundled pi-ai catalog. The desktop driver targets pi 0.80.6, whose
 * runtime has no catalog overlay at all, so the GUI used to judge such a model
 * (and any saved default pointing at it) as unavailable. This overlay closes
 * that gap without writing to the cache: the CLI stays the only writer.
 *
 * Every failure mode is non-fatal — a missing or corrupt cache simply leaves the
 * previous snapshot in place, so the runtime falls back to its bundled catalog.
 */
export class ModelCatalogOverlay {
  private models: readonly CatalogModel[] = [];
  private modelsByKey = new Map<string, CatalogModel>();
  private hasLoaded = false;
  private reportedInvalidStore = false;

  constructor(private readonly storePath: string) {}

  /** Build the overlay for a runtime's `models.json` path, mirroring pi's own lookup. */
  static forModelsPath(modelsJsonPath: string): ModelCatalogOverlay {
    return new ModelCatalogOverlay(join(dirname(modelsJsonPath), MODEL_CATALOG_STORE_FILE));
  }

  /**
   * Re-read the catalog cache. Unreadable stores keep the previous snapshot so a
   * transient failure cannot make available models flap to unavailable.
   */
  async refresh(): Promise<void> {
    let content: string;
    try {
      content = await readFile(this.storePath, "utf8");
    } catch {
      return;
    }
    this.applyContent(content);
  }

  list(): readonly CatalogModel[] {
    this.loadOnce();
    return this.models;
  }

  find(provider: string, modelId: string): CatalogModel | undefined {
    this.loadOnce();
    return this.modelsByKey.get(catalogModelKey(provider, modelId));
  }

  /**
   * Session paths can resolve a model before the first runtime snapshot, so the
   * first lookup reads synchronously instead of reporting a spurious unknown
   * model. The file is small (a per-provider catalog cache) and this runs at most
   * once per process.
   */
  private loadOnce(): void {
    if (this.hasLoaded) {
      return;
    }
    this.hasLoaded = true;
    try {
      this.applyContent(readFileSync(this.storePath, "utf8"));
    } catch {
      // Same policy as refresh(): no cache means no overlay.
    }
  }

  private applyContent(content: string): void {
    this.hasLoaded = true;
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      if (!this.reportedInvalidStore) {
        this.reportedInvalidStore = true;
        console.warn(`[pi-gui] Ignoring unreadable model catalog cache: ${this.storePath}`);
      }
      return;
    }
    const models = parseCatalogModels(parsed);
    this.models = models;
    this.modelsByKey = new Map(
      models.map((model) => [catalogModelKey(model.provider, model.id), model]),
    );
  }
}

export interface MergeCatalogModelsOptions {
  /** Providers the runtime already knows. Entries for anything else are ignored. */
  readonly providers?: ReadonlySet<string>;
}

/**
 * Append catalog-only models to the runtime's model list.
 *
 * Additive on purpose. pi applies a cached overlay only when its `lastModified`
 * is newer than the bundled catalog's generated timestamp, and the runtime this
 * driver targets (0.80.6) exposes no such timestamp. Never overriding bundled
 * metadata therefore keeps a stale cache from regressing pricing, context
 * windows or compat flags, while a catalog-only model still becomes selectable.
 */
export function mergeCatalogModels(
  registryModels: readonly CatalogModel[],
  catalogModels: readonly CatalogModel[],
  options: MergeCatalogModelsOptions = {},
): readonly CatalogModel[] {
  const known = new Set<string>();
  const knownApis = new Set<string>();
  for (const model of registryModels) {
    known.add(catalogModelKey(model.provider, model.id));
    knownApis.add(model.api);
  }
  const merged = [...registryModels];
  for (const model of catalogModels) {
    const key = catalogModelKey(model.provider, model.id);
    if (known.has(key)) {
      continue;
    }
    if (options.providers && !options.providers.has(model.provider)) {
      continue;
    }
    // The cache is written by whichever pi version ran last, so it can name an
    // API stream this runtime does not implement; offering such a model would
    // only turn into a request-time failure.
    if (!knownApis.has(model.api)) {
      continue;
    }
    known.add(key);
    merged.push(model);
  }
  return merged;
}

export function catalogModelKey(provider: string, modelId: string): string {
  return `${provider}:${modelId}`;
}

function parseCatalogModels(value: unknown): readonly CatalogModel[] {
  if (!isRecord(value)) {
    return [];
  }
  const models: CatalogModel[] = [];
  for (const [providerId, entry] of Object.entries(value)) {
    if (!isRecord(entry) || !Array.isArray(entry.models)) {
      continue;
    }
    for (const candidate of entry.models) {
      const model = toCatalogModel(providerId, candidate);
      if (model) {
        models.push(model);
      }
    }
  }
  return models;
}

function toCatalogModel(providerId: string, value: unknown): CatalogModel | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const id = readString(value.id);
  const api = readString(value.api);
  const baseUrl = readString(value.baseUrl);
  if (!id || !api || !baseUrl) {
    return undefined;
  }
  const thinkingLevelMap = readThinkingLevelMap(value.thinkingLevelMap);
  const headers = readStringRecord(value.headers);
  const compat = isRecord(value.compat) ? (value.compat as CatalogModel["compat"]) : undefined;
  return {
    id,
    name: readString(value.name) ?? id,
    api,
    provider: providerId,
    baseUrl,
    reasoning: value.reasoning === true,
    input: readInput(value.input),
    cost: readCost(value.cost),
    contextWindow: readPositiveNumber(value.contextWindow) ?? DEFAULT_CONTEXT_WINDOW,
    maxTokens: readPositiveNumber(value.maxTokens) ?? DEFAULT_MAX_TOKENS,
    ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
    ...(headers ? { headers } : {}),
    ...(compat ? { compat } : {}),
  };
}

function readInput(value: unknown): CatalogModel["input"] {
  if (!Array.isArray(value)) {
    return [...DEFAULT_INPUT];
  }
  const input = value.filter(
    (entry): entry is "text" | "image" => entry === "text" || entry === "image",
  );
  return input.length > 0 ? input : [...DEFAULT_INPUT];
}

function readCost(value: unknown): CatalogModel["cost"] {
  if (!isRecord(value)) {
    return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  }
  const tiers = readCostTiers(value.tiers);
  return {
    input: readNumber(value.input) ?? 0,
    output: readNumber(value.output) ?? 0,
    cacheRead: readNumber(value.cacheRead) ?? 0,
    cacheWrite: readNumber(value.cacheWrite) ?? 0,
    ...(tiers ? { tiers } : {}),
  };
}

function readCostTiers(value: unknown): NonNullable<CatalogModel["cost"]["tiers"]> | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const tiers: NonNullable<CatalogModel["cost"]["tiers"]> = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }
    const inputTokensAbove = readNumber(entry.inputTokensAbove);
    if (inputTokensAbove === undefined) {
      continue;
    }
    tiers.push({
      inputTokensAbove,
      input: readNumber(entry.input) ?? 0,
      output: readNumber(entry.output) ?? 0,
      cacheRead: readNumber(entry.cacheRead) ?? 0,
      cacheWrite: readNumber(entry.cacheWrite) ?? 0,
    });
  }
  return tiers.length > 0 ? tiers : undefined;
}

function readThinkingLevelMap(value: unknown): CatalogModel["thinkingLevelMap"] | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const map: NonNullable<CatalogModel["thinkingLevelMap"]> = {};
  for (const level of THINKING_LEVELS) {
    const entry = value[level];
    if (typeof entry === "string" || entry === null) {
      map[level] = entry;
    }
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

function readStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const record: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") {
      record[key] = entry;
    }
  }
  return Object.keys(record).length > 0 ? record : undefined;
}

function readString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readPositiveNumber(value: unknown): number | undefined {
  const number = readNumber(value);
  return number !== undefined && number > 0 ? number : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
