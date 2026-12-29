#!/usr/bin/env node
/**
 * Isolate a benchmark run from its source repository.
 *
 * Creates a detached git worktree at HEAD, copies the source working tree's
 * tracked diff and untracked (non-ignored) files into it, then commits that
 * snapshot inside the temporary worktree. All later changes are therefore
 * attributable only to the run, while the source checkout stays untouched.
 *
 *   node scripts/agent-eval/isolate-workspace.mjs isolate --repo <path> --target <path> [--manifest <file>]
 *   node scripts/agent-eval/isolate-workspace.mjs remove --repo <path> --target <path>
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, lstat, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const GIT_MAX_BUFFER = 256 * 1024 * 1024;

function git(cwd, args, options = {}) {
  const result = spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    maxBuffer: GIT_MAX_BUFFER,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ""}${result.stdout ?? ""}`.trim();
    throw new Error(`git ${args.join(" ")} failed (${result.status}): ${detail}`);
  }
  return result.stdout ?? "";
}

function inside(root, candidate) {
  const rel = relative(root, candidate);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * @param {{ source: string; target: string; manifestPath?: string }} options
 */
export async function isolateWorkspace({ source, target, manifestPath }) {
  const requestedSource = resolve(source);
  const sourceRoot = git(requestedSource, ["rev-parse", "--show-toplevel"]).trim();
  const targetRoot = resolve(target);
  if (inside(sourceRoot, targetRoot) || resolve(sourceRoot) === targetRoot) {
    throw new Error("Isolated worktree target must be outside the source repository.");
  }
  const sourceHead = git(sourceRoot, ["rev-parse", "--verify", "HEAD"]).trim();
  if (!sourceHead) throw new Error("Source repository needs at least one commit.");
  try {
    await stat(targetRoot);
    throw new Error(`Target already exists: ${targetRoot}`);
  } catch (error) {
    if (error?.code !== "ENOENT" && !/Target already exists/.test(String(error?.message)))
      throw error;
    if (/Target already exists/.test(String(error?.message))) throw error;
  }
  await mkdir(dirname(targetRoot), { recursive: true });

  const patch = git(sourceRoot, ["diff", "HEAD", "--binary"]);
  const untrackedRaw = git(sourceRoot, ["ls-files", "--others", "--exclude-standard", "-z"]);
  const untracked = untrackedRaw.split("\0").filter(Boolean).sort();

  let added = false;
  try {
    git(sourceRoot, ["worktree", "add", "--detach", targetRoot, "HEAD"]);
    added = true;
    if (patch.trim()) {
      git(targetRoot, ["apply", "--binary", "--whitespace=nowarn"], { input: patch });
    }
    for (const rel of untracked) {
      if (isAbsolute(rel) || rel.split(/[\\/]/).some((part) => part === "..")) {
        throw new Error(`Unsafe untracked path: ${rel}`);
      }
      const from = join(sourceRoot, rel);
      const to = join(targetRoot, rel);
      if (!inside(targetRoot, to)) throw new Error(`Untracked path escapes target: ${rel}`);
      const info = await lstat(from);
      if (!info.isFile()) throw new Error(`Untracked path is not a regular file: ${rel}`);
      await mkdir(dirname(to), { recursive: true });
      await copyFile(from, to);
      await chmod(to, Number(info.mode) & 0o777).catch(() => undefined);
    }
    if (patch.trim() || untracked.length > 0) {
      git(targetRoot, ["add", "-A"]);
      git(
        targetRoot,
        [
          "-c",
          "commit.gpgsign=false",
          "commit",
          "--no-verify",
          "-m",
          "pi-gui benchmark baseline snapshot",
        ],
        {
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "pi-gui benchmark",
            GIT_AUTHOR_EMAIL: "benchmark@pi-gui.local",
            GIT_COMMITTER_NAME: "pi-gui benchmark",
            GIT_COMMITTER_EMAIL: "benchmark@pi-gui.local",
          },
        },
      );
    }
    const baselineCommit = git(targetRoot, ["rev-parse", "HEAD"]).trim();
    const manifest = {
      createdAt: new Date().toISOString(),
      sourceRoot,
      sourceHead,
      target: targetRoot,
      baselineCommit,
      dirtyTracked: patch.trim().length > 0,
      patchSha256: createHash("sha256").update(patch).digest("hex"),
      untracked,
    };
    if (manifestPath) {
      const path = resolve(manifestPath);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    }
    return manifest;
  } catch (error) {
    if (added) {
      spawnSync("git", ["-C", sourceRoot, "worktree", "remove", "--force", targetRoot], {
        encoding: "utf8",
      });
    }
    throw error;
  }
}

export async function removeWorktree({ source, target }) {
  const sourceRoot = git(resolve(source), ["rev-parse", "--show-toplevel"]).trim();
  const targetRoot = resolve(target);
  git(sourceRoot, ["worktree", "remove", "--force", targetRoot]);
  git(sourceRoot, ["worktree", "prune"]);
  return { sourceRoot, removed: targetRoot };
}

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const values = {};
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--"))
      throw new Error(`Missing value for --${key}`);
    values[key] = value;
    index += 1;
  }
  if (command !== "isolate" && command !== "remove") {
    throw new Error(
      "Usage: isolate-workspace.mjs <isolate|remove> --repo <path> --target <path> [--manifest <file>]",
    );
  }
  if (!values.repo || !values.target) throw new Error("Both --repo and --target are required.");
  return { command, ...values };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === "remove") {
    const result = await removeWorktree({ source: args.repo, target: args.target });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const result = await isolateWorkspace({
    source: args.repo,
    target: args.target,
    ...(args.manifest ? { manifestPath: args.manifest } : {}),
  });
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
