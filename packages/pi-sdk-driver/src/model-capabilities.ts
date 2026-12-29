import { type Api, getSupportedThinkingLevels, type Model } from "@earendil-works/pi-ai";
import { isLoopbackModel } from "./local-only.js";

type CapabilitySource = Pick<Model<Api>, "reasoning" | "thinkingLevelMap" | "baseUrl">;

/**
 * What the composer needs to offer a model's real effort levels and to skip
 * local-only UI. The levels are the ones pi can send to the provider.
 */
export function modelCapabilities(model: CapabilitySource): {
  readonly thinkingLevels: readonly string[];
  readonly local: boolean;
} {
  return {
    thinkingLevels: getSupportedThinkingLevels(model as Model<Api>),
    local: isLoopbackModel(model),
  };
}
