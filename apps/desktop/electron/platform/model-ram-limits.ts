import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeJsonFileAtomic } from "@pi-gui/catalogs/node/atomic-write";
import { readDesktopMemoryUsage } from "./desktop-memory";

let path: string;
let thresholds: Record<string, number> = {};
let queue = Promise.resolve();

export async function initializeModelRamLimits(userDataDir: string): Promise<void> {
  path = join(userDataDir, "model-ram-limits.json");
  try {
    const saved: unknown = JSON.parse(await readFile(path, "utf8"));
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      thresholds = Object.fromEntries(
        Object.entries(saved).filter(
          ([, value]) => typeof value === "number" && Number.isFinite(value) && value > 0,
        ),
      ) as Record<string, number>;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      console.warn("[pi-gui] Could not read model RAM limits", error);
    }
  }
}

export function getModelRamLimits(): Record<string, number> {
  return { ...thresholds };
}

export function setModelRamLimit(modelId: string, limit: number | null): Promise<void> {
  if (
    !modelId.trim() ||
    modelId.length > 512 ||
    (limit !== null && (!Number.isFinite(limit) || limit < 0.1 || limit > 1024))
  ) {
    return Promise.reject(new Error("Enter a valid model RAM limit from 0.1 to 1024 GiB."));
  }
  const update = queue.then(async () => {
    const next = { ...thresholds };
    if (limit === null) delete next[modelId];
    else Object.defineProperty(next, modelId, { value: limit, enumerable: true });
    await writeJsonFileAtomic(path, next);
    thresholds = next;
  });
  queue = update.catch(() => undefined);
  return update;
}

export const modelRamGuard = {
  limitGiB(modelId: string): number | undefined {
    return process.platform === "win32" && Object.hasOwn(thresholds, modelId)
      ? thresholds[modelId]
      : undefined;
  },
  sample() {
    const sample = readDesktopMemoryUsage(true);
    return {
      ...(sample.llamaServerPrivateWorkingSetBytes !== undefined
        ? { processBytes: sample.llamaServerPrivateWorkingSetBytes }
        : {}),
      availableBytes: sample.systemTotalBytes - sample.systemUsedBytes,
      totalBytes: sample.systemTotalBytes,
    };
  },
};
