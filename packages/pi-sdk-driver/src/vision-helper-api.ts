import type { AnalyzeImage } from "./vision-helper.js";
/** Load the runtime only when a text-only session actually needs an image. */
export function defaultVisionAnalyzer(agentDir?: string): AnalyzeImage {
  return async (image, question, signal) => {
    const backend = await import("./vision-helper-backend.js");
    return backend.defaultVisionAnalyzer(agentDir)(image, question, signal);
  };
}
export { VISION_DESCRIPTION_PROMPT, visionImageDigest } from "./vision-helper.js";
export type { AnalyzeImage } from "./vision-helper.js";
