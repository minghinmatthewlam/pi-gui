import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

/** Detect the pipeline backend from project files without trusting a single marker. */
export function detectProjectPlatform(projectRoot) {
  const root = resolve(projectRoot);
  if (
    existsSync(join(root, "ProjectSettings/ProjectSettings.asset")) ||
    existsSync(join(root, "Assets/Game"))
  ) {
    return "unity";
  }
  if (
    existsSync(join(root, "package.json")) ||
    existsSync(join(root, "index.html")) ||
    existsSync(join(root, "src"))
  ) {
    return "web";
  }
  return "unknown";
}

export function isWebPlatform(projectRoot) {
  return detectProjectPlatform(projectRoot) === "web";
}

export function isUnityPlatform(projectRoot) {
  return detectProjectPlatform(projectRoot) === "unity";
}
