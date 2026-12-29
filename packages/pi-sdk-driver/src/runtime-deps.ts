import { join, resolve } from "node:path";
import { InMemoryCredentialStore, InMemoryModelsStore } from "@earendil-works/pi-ai";
import { getAgentDir, ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  type CatalogLookup,
  type CatalogModel,
  CustomProviderStore,
} from "./custom-provider-store.js";
import type { RuntimeSupervisorOptions } from "./runtime-supervisor.js";
import { SkillCustomizationStore } from "./skill-customization.js";

export interface RuntimeDependencies {
  readonly agentDir: string;
  readonly modelsJsonPath: string;
  readonly authPath: string;
  readonly customProviderStore: CustomProviderStore;
  readonly skillCustomizationStore: SkillCustomizationStore;
}

function catalogEndpoint(baseUrl: string | undefined): string | undefined {
  if (!baseUrl) return undefined;
  try {
    const url = new URL(baseUrl);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return undefined;
    // OpenCode renamed its public API path; old saved endpoints remain in use.
    const pathname =
      url.hostname === "opencode.ai"
        ? url.pathname.replace(/^\/zen(?=\/|$)/, "/inference")
        : url.pathname;
    return `${url.origin}${pathname.replace(/\/+$/, "")}`;
  } catch {
    return undefined;
  }
}

/** Read capabilities from Pi's catalog without saved model overrides or network requests. */
function createPiCatalogLookup(): CatalogLookup {
  let registry: Promise<ModelRegistry> | undefined;
  return async (providerId, modelId, baseUrl) => {
    try {
      registry ??= ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsStore: new InMemoryModelsStore(),
        modelsPath: null,
        allowModelNetwork: false,
        refreshOnCreate: false,
      }).then((runtime) => new ModelRegistry(runtime));
      const catalog = await registry;
      const endpoint = catalogEndpoint(baseUrl);
      const model =
        catalog.find(providerId, modelId) ??
        (endpoint
          ? catalog
              .getAll()
              .find(
                (candidate) =>
                  candidate.id === modelId && catalogEndpoint(candidate.baseUrl) === endpoint,
              )
          : undefined);
      if (!model) return undefined;
      return {
        input: [...model.input],
        contextWindow: model.contextWindow,
        cost: model.cost,
        reasoning: model.reasoning,
        ...(model.thinkingLevelMap ? { thinkingLevelMap: model.thinkingLevelMap } : {}),
      } satisfies CatalogModel;
    } catch (error) {
      console.warn(
        `Pi catalog lookup failed; endpoint models keep pi's defaults: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return undefined;
    }
  };
}

export function createRuntimeDependencies(
  options: RuntimeSupervisorOptions = {},
): RuntimeDependencies {
  const agentDir = resolve(options.agentDir ?? getAgentDir());
  const modelsJsonPath = join(agentDir, "models.json");
  const authPath = join(agentDir, "auth.json");
  const customProviderStore =
    options.customProviderStore ?? new CustomProviderStore(modelsJsonPath, createPiCatalogLookup());
  const skillCustomizationStore =
    options.skillCustomizationStore ??
    new SkillCustomizationStore(
      options.skillCustomizationPath ?? join(agentDir, "pi-gui-skills.json"),
    );
  return {
    agentDir,
    modelsJsonPath,
    authPath,
    customProviderStore,
    skillCustomizationStore,
  };
}
