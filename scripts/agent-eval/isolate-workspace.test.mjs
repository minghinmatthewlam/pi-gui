import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isolateWorkspace, removeWorktree } from "./isolate-workspace.mjs";

function git(cwd, args, options = {}) {
  const result = spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    ...options,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      ...options.env,
    },
  });
  assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

await test("isolates dirty tracked and untracked files into a baseline commit", async () => {
  const base = await mkdtemp(join(tmpdir(), "pi-gui-isolate-"));
  const repo = join(base, "source");
  const target = join(base, "worktree");
  const manifestPath = join(base, "baseline.json");
  try {
    await import("node:fs/promises").then((fs) => fs.mkdir(join(repo, "src"), { recursive: true }));
    git(repo, ["init"]);
    await writeFile(join(repo, "src", "tracked.txt"), "baseline\n");
    git(repo, ["add", "src/tracked.txt"]);
    git(repo, ["commit", "-m", "initial"]);
    const sourceHead = git(repo, ["rev-parse", "HEAD"]).trim();
    await writeFile(join(repo, "src", "tracked.txt"), "dirty change\n");
    await writeFile(join(repo, "src", "untracked.txt"), "untracked\n");

    const manifest = await isolateWorkspace({ source: repo, target, manifestPath });
    assert.equal(manifest.sourceHead, sourceHead);
    assert.notEqual(manifest.baselineCommit, sourceHead);
    assert.equal(manifest.dirtyTracked, true);
    assert.deepEqual(manifest.untracked, ["src/untracked.txt"]);
    assert.equal(
      (await readFile(join(target, "src", "tracked.txt"), "utf8")).replace(/\r\n/g, "\n"),
      "dirty change\n",
    );
    assert.equal(await readFile(join(target, "src", "untracked.txt"), "utf8"), "untracked\n");
    assert.equal(
      JSON.parse(await readFile(manifestPath, "utf8")).baselineCommit,
      manifest.baselineCommit,
    );

    // Source repository remains dirty but otherwise untouched.
    assert.equal(
      (await readFile(join(repo, "src", "tracked.txt"), "utf8")).replace(/\r\n/g, "\n"),
      "dirty change\n",
    );
    assert.match(git(repo, ["status", "--short"]), /src\/tracked\.txt/);

    // New work in the worktree diffs only against the isolated baseline.
    await writeFile(join(target, "src", "tracked.txt"), "run change\n");
    await writeFile(join(target, "src", "new.txt"), "run new\n");
    git(target, ["add", "-A"]);
    git(target, ["commit", "-m", "run"]);
    assert.deepEqual(
      git(target, ["diff", "--name-only", manifest.baselineCommit, "HEAD"])
        .trim()
        .split("\n")
        .sort(),
      ["src/new.txt", "src/tracked.txt"],
    );

    await removeWorktree({ source: repo, target });
    await assert.rejects(async () => stat(target));
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

await test("rejects a target path inside the source repository", async () => {
  const base = await mkdtemp(join(tmpdir(), "pi-gui-isolate-inside-"));
  const repo = join(base, "source");
  try {
    await import("node:fs/promises").then((fs) => fs.mkdir(repo, { recursive: true }));
    git(repo, ["init"]);
    await writeFile(join(repo, "file.txt"), "x\n");
    git(repo, ["add", "file.txt"]);
    git(repo, ["commit", "-m", "initial"]);
    await assert.rejects(
      () => isolateWorkspace({ source: repo, target: join(repo, "nested") }),
      /outside the source repository/,
    );
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
