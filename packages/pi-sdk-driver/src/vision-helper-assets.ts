import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const revision = "1abed04b6fe71314d8c446a1371c03d7c332266d";
const repo = `https://huggingface.co/LiquidAI/LFM2.5-VL-450M-GGUF/resolve/${revision}/`;
const assets = [
  {
    name: "LFM2.5-VL-450M-Q4_K_M.gguf",
    url: repo + "LFM2.5-VL-450M-Q4_K_M.gguf?download=true",
    sha: "1093f1331319199bbcacdbd7ecc9aa6e5678db6b55073948d0f508be90c8ab68",
  },
  {
    name: "mmproj-LFM2.5-VL-450m-Q8_0.gguf",
    url: repo + "mmproj-LFM2.5-VL-450m-Q8_0.gguf?download=true",
    sha: "ebfc428baa37efad8bae93864f914b2634a09009f91ad59f974fe1a1565d8561",
  },
  {
    name: "llama-b12977-win-cpu-x64.zip",
    url: "https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-cpu-x64.zip",
    sha: "1c61e1b217253870cd32b1f8b066c8d9873776b30a3f26720f33468361dd78f8",
  },
] as const;
const ready = new Map<string, Promise<void>>();
async function fileHash(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}
async function install(root: string, signal?: AbortSignal) {
  await mkdir(root, { recursive: true });
  for (const asset of assets) {
    signal?.throwIfAborted();
    const path = join(root, asset.name);
    const exists = await stat(path).then(
      () => true,
      () => false,
    );
    if (exists) {
      if ((await fileHash(path)) !== asset.sha)
        throw new Error(`Vision asset checksum mismatch: ${asset.name}`);
      continue;
    }
    const response = await fetch(asset.url, {
      signal: AbortSignal.any([AbortSignal.timeout(600_000), ...(signal ? [signal] : [])]),
    });
    if (!response.ok || !response.body)
      throw new Error(`Vision download failed: HTTP ${response.status}`);
    const partial = path + `.${randomUUID()}.partial`;
    await pipeline(Readable.fromWeb(response.body as never), createWriteStream(partial), {
      signal,
    });
    if ((await fileHash(partial)) !== asset.sha)
      throw new Error(`Vision download checksum mismatch: ${asset.name}`);
    await rename(partial, path);
  }
  const executable = join(root, "llama-b12977", "llama-server.exe");
  if (
    !(await stat(executable).then(
      () => true,
      () => false,
    ))
  ) {
    await promisify(execFile)(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Expand-Archive -LiteralPath $env:PIGUI_VISION_ARCHIVE -DestinationPath $env:PIGUI_VISION_RUNTIME -Force",
      ],
      {
        windowsHide: true,
        signal,
        timeout: 60_000,
        env: {
          ...process.env,
          PIGUI_VISION_ARCHIVE: join(root, assets[2].name),
          PIGUI_VISION_RUNTIME: join(root, "llama-b12977"),
        },
      },
    );
  }
}

/** Pinned official assets, verified once per process; no requests before the first image. */
export async function ensureVisionAssets(root: string, signal?: AbortSignal) {
  if (process.platform !== "win32" || process.arch !== "x64")
    throw new Error("The built-in vision helper currently supports Windows x64.");
  let pending = ready.get(root);
  if (!pending) {
    pending = install(root, signal);
    ready.set(root, pending);
  }
  try {
    await pending;
  } catch (error) {
    ready.delete(root);
    throw error;
  }
  signal?.throwIfAborted();
  return {
    executable: join(root, "llama-b12977", "llama-server.exe"),
    model: join(root, assets[0].name),
    projector: join(root, assets[1].name),
  };
}
