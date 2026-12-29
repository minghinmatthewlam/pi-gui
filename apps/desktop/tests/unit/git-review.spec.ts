import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import {
  changeGitReviewFileRevert,
  changeGitReviewFileStage,
  changeGitReviewHunk,
  changeGitReviewWhole,
  checkGitReviewFileCurrent,
  createGitReview,
  readGitReviewFile,
  splitGitReviewHunks,
  type GitReviewSnapshot,
} from "../../electron/platform/files/git-review";

const execute = promisify(execFile);
async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await execute("git", args, { cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } }))
    .stdout;
}

async function repository(unborn = false): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "pi-gui-git-review-test-"));
  await git(cwd, "init", "-b", "trunk");
  await git(cwd, "config", "user.email", "review@example.invalid");
  await git(cwd, "config", "user.name", "Review fixture");
  await git(cwd, "config", "core.autocrlf", "false");
  if (!unborn) {
    await writeFile(join(cwd, "file.txt"), "base\n");
    await git(cwd, "add", "--", "file.txt");
    await git(cwd, "commit", "-m", "base");
  }
  return cwd;
}

async function uncommitted(
  cwd: string,
  kind: "uncommitted" | "staged" | "unstaged" = "uncommitted",
): Promise<GitReviewSnapshot> {
  const review = await createGitReview(cwd, { kind });
  expect(review.state).toBe("available");
  if (review.state !== "available") throw new Error(review.message);
  return review;
}

async function fileContent(review: GitReviewSnapshot, path: string) {
  const file = review.files.find((entry) => entry.path === path);
  expect(file).toBeDefined();
  const result = await readGitReviewFile(review, file!.id);
  expect(result.state, result.state === "available" ? "" : result.message).toBe("available");
  if (result.state !== "available") throw new Error(result.message);
  return { file: file!, result };
}

test("Staged and Unstaged keep the portions that cancel in the working tree", async () => {
  const cwd = await repository();
  await writeFile(join(cwd, "file.txt"), "staged\n");
  await git(cwd, "add", "file.txt");
  await writeFile(join(cwd, "file.txt"), "base\n");
  const review = await uncommitted(cwd);
  expect(review.files).toHaveLength(1);
  const { file, result } = await fileContent(review, "file.txt");
  expect(file).toMatchObject({
    hasStagedChanges: true,
    hasUnstagedChanges: true,
    lines: { added: 0, removed: 0 },
  });
  expect(result.patch).toBe("");
  expect(result.summary).toContain("cancel");
  expect(result.coverage.state).toBe("complete");
  const staged = await fileContent(await uncommitted(cwd, "staged"), "file.txt");
  expect(staged.result.patch).toContain("+staged");
  expect(staged.file.lines).toEqual({ added: 1, removed: 1 });
  const unstaged = await fileContent(await uncommitted(cwd, "unstaged"), "file.txt");
  expect(unstaged.result.patch).toContain("-staged");
  expect(unstaged.result.patch).toContain("+base");
});

test("Staged and Unstaged list only their side and count untracked lines", async () => {
  const cwd = await repository();
  await writeFile(join(cwd, "file.txt"), "base\nstaged\n");
  await git(cwd, "add", "file.txt");
  await writeFile(join(cwd, "notes.txt"), "one\ntwo");
  const staged = await uncommitted(cwd, "staged");
  expect(staged.files.map((file) => [file.path, file.lines])).toEqual([
    ["file.txt", { added: 1, removed: 0 }],
  ]);
  const unstaged = await uncommitted(cwd, "unstaged");
  expect(unstaged.files.map((file) => [file.path, file.lines])).toEqual([
    ["notes.txt", { added: 2, removed: 0 }],
  ]);
  const notes = unstaged.files[0]!;
  expect((await changeGitReviewFileStage(unstaged, notes.id, "stage")).state).toBe("applied");
  expect(await git(cwd, "diff", "--cached", "--name-only")).toBe("file.txt\nnotes.txt\n");
});

test("Staged ignores working-tree edits and each side reports its own status", async () => {
  const cwd = await repository();
  await writeFile(join(cwd, "file.txt"), "base\nstaged\n");
  await git(cwd, "add", "file.txt");
  await writeFile(join(cwd, "added.txt"), "new\n");
  await git(cwd, "add", "added.txt");
  await writeFile(join(cwd, "added.txt"), "new\nedited\n");
  const staged = await uncommitted(cwd, "staged");
  const file = staged.files.find((entry) => entry.path === "file.txt")!;
  await writeFile(join(cwd, "file.txt"), "working edit after the review\n");
  expect(await checkGitReviewFileCurrent(staged, file.id)).toBeNull();
  expect((await fileContent(staged, "file.txt")).result.patch).toContain("+staged");
  // Staged shows only the index, so it cannot stage working edits it never displayed.
  expect(await changeGitReviewFileStage(staged, file.id, "stage")).toMatchObject({
    code: "unseen-stage-change",
  });
  expect((await changeGitReviewFileStage(staged, file.id, "unstage")).state).toBe("applied");
  const unstaged = await uncommitted(cwd, "unstaged");
  expect(unstaged.files.find((entry) => entry.path === "added.txt")?.status).toBe("modified");
  expect(staged.files.find((entry) => entry.path === "added.txt")?.status).toBe("added");
});

test("compares HEAD with actual bytes after a staged deletion is recreated untracked", async () => {
  const cwd = await repository();
  await git(cwd, "rm", "file.txt");
  await writeFile(join(cwd, "file.txt"), "recreated\n");
  const review = await uncommitted(cwd);
  expect(review.files).toHaveLength(1);
  const { result } = await fileContent(review, "file.txt");
  expect(result.patch).toContain("-base");
  expect(result.patch).toContain("+recreated");
  const staged = await fileContent(await uncommitted(cwd, "staged"), "file.txt");
  expect(staged.result.patch).toContain("deleted file mode");
  const unstaged = await fileContent(await uncommitted(cwd, "unstaged"), "file.txt");
  expect(unstaged.result.patch).toContain("+recreated");
  expect(unstaged.file.lines).toEqual({ added: 1, removed: 0 });
  expect(staged.file.lines).toEqual({ added: 0, removed: 1 });
});

test("a new file at a staged rename's old path stays current, readable and stageable", async () => {
  const cwd = await repository();
  await git(cwd, "mv", "file.txt", "moved.txt");
  await writeFile(join(cwd, "file.txt"), "new at the old path\n");
  const review = await uncommitted(cwd);
  const recreated = review.files.find((entry) => entry.path === "file.txt");
  expect(recreated?.status).toBe("untracked");
  expect(await checkGitReviewFileCurrent(review, recreated!.id)).toBeNull();
  const { result } = await fileContent(review, "file.txt");
  expect(result.patch).toContain("+new at the old path");
  expect((await changeGitReviewFileStage(review, recreated!.id, "stage")).state).toBe("applied");
});

test("detects same-status byte and executable-mode changes before reading or staging", async () => {
  const cwd = await repository();
  await writeFile(join(cwd, "file.txt"), "first edit\n");
  const first = await uncommitted(cwd);
  const file = first.files[0]!;
  const originalStatus = await git(cwd, "status", "--porcelain=v1");
  await writeFile(join(cwd, "file.txt"), "other edit\n");
  expect(await git(cwd, "status", "--porcelain=v1")).toBe(originalStatus);
  expect(await readGitReviewFile(first, file.id)).toMatchObject({ state: "stale" });
  expect(await changeGitReviewFileStage(first, file.id, "stage")).toMatchObject({ state: "stale" });
  expect(await git(cwd, "diff", "--cached")).toBe("");
  const second = await uncommitted(cwd);
  if (process.platform !== "win32") {
    await chmod(join(cwd, "file.txt"), 0o755);
    expect(await checkGitReviewFileCurrent(second, second.files[0]!.id)).toMatchObject({
      state: "stale",
    });
  }
});

test("stages and unstages exact pathological paths, rename pairs, and unborn additions", async () => {
  const cwd = await repository();
  const odd =
    process.platform === "win32"
      ? " leading [glob] spaces файл.txt"
      : ' :(glob)* spaced\t"quoted"\nname.txt';
  await writeFile(join(cwd, odd), "odd content\n");
  let review = await uncommitted(cwd);
  let file = review.files.find((entry) => entry.path === odd)!;
  expect((await fileContent(review, odd)).result.patch).toContain("+odd content");
  expect(await changeGitReviewFileStage(review, file.id, "stage")).toEqual({ state: "applied" });
  expect(await git(cwd, "diff", "--cached", "--name-only", "-z")).toBe(`${odd}\0`);
  review = await uncommitted(cwd);
  file = review.files.find((entry) => entry.path === odd)!;
  expect(await changeGitReviewFileStage(review, file.id, "unstage")).toEqual({ state: "applied" });
  expect(await readFile(join(cwd, odd), "utf8")).toBe("odd content\n");
  await rename(join(cwd, "file.txt"), join(cwd, "renamed.txt"));
  await git(cwd, "add", "-A", "--", "file.txt", "renamed.txt");
  review = await uncommitted(cwd);
  const renamed = review.files.find((entry) => entry.path === "renamed.txt")!;
  expect(renamed).toMatchObject({ status: "renamed", previousPath: "file.txt" });
  expect(await changeGitReviewFileStage(review, renamed.id, "unstage")).toEqual({
    state: "applied",
  });
  expect(await git(cwd, "diff", "--cached")).toBe("");
  const fresh = await repository(true);
  await writeFile(join(fresh, "new.txt"), "first file\n");
  review = await uncommitted(fresh);
  expect(review.headOid).toBeNull();
  expect((await fileContent(review, "new.txt")).result.patch).toContain("+first file");
  expect(await changeGitReviewFileStage(review, review.files[0]!.id, "stage")).toEqual({
    state: "applied",
  });
  review = await uncommitted(fresh);
  expect(await changeGitReviewFileStage(review, review.files[0]!.id, "unstage")).toEqual({
    state: "applied",
  });
  expect(await git(fresh, "ls-files")).toBe("");
  expect(await readFile(join(fresh, "new.txt"), "utf8")).toBe("first file\n");
});

test("stages unstaged edits on top of a staged rename", async () => {
  const cwd = await repository();
  await git(cwd, "mv", "--", "file.txt", "renamed.txt");
  await writeFile(join(cwd, "renamed.txt"), "base\nedited after rename\n");
  const review = await uncommitted(cwd);
  const renamed = review.files.find((entry) => entry.path === "renamed.txt")!;
  expect(renamed).toMatchObject({
    status: "renamed",
    previousPath: "file.txt",
    hasUnstagedChanges: true,
  });
  expect(await changeGitReviewFileStage(review, renamed.id, "stage")).toEqual({
    state: "applied",
  });
  expect(await git(cwd, "diff", "--name-only")).toBe("");
  expect(await git(cwd, "show", ":renamed.txt")).toBe("base\nedited after rename\n");
  expect(await git(cwd, "ls-files")).toBe("renamed.txt\n");
});

test("pins branch merge-base and HEAD while excluding staged, unstaged, and untracked edits", async () => {
  const cwd = await repository();
  await git(cwd, "switch", "-c", "feature");
  await writeFile(join(cwd, "file.txt"), "committed feature\n");
  await git(cwd, "commit", "-am", "feature");
  await writeFile(join(cwd, "file.txt"), "staged dirty\n");
  await git(cwd, "add", "file.txt");
  await writeFile(join(cwd, "file.txt"), "unstaged dirty\n");
  await writeFile(join(cwd, "untracked.txt"), "untracked dirty\n");
  const review = await createGitReview(cwd, { kind: "branch", baseRef: "trunk" });
  expect(review.state).toBe("available");
  if (review.state !== "available") throw new Error(review.message);
  expect(review.files.map((file) => file.path)).toEqual(["file.txt"]);
  const patch = (await fileContent(review, "file.txt")).result.patch;
  expect(patch).toContain("+committed feature");
  expect(patch).not.toContain("dirty");
  await git(cwd, "commit", "-am", "later commit");
  expect((await fileContent(review, "file.txt")).result.patch).toBe(patch);
  expect(await changeGitReviewFileStage(review, review.files[0]!.id, "stage")).toMatchObject({
    state: "unavailable",
    code: "immutable-comparison",
  });
});

test("uses configured remote HEAD and reports missing or unrelated branch bases", async () => {
  const cwd = await repository();
  expect(await createGitReview(cwd, { kind: "branch" })).toMatchObject({
    state: "unavailable",
    code: "missing-base",
  });
  await git(cwd, "update-ref", "refs/remotes/upstream/trunk", "HEAD");
  await git(cwd, "symbolic-ref", "refs/remotes/upstream/HEAD", "refs/remotes/upstream/trunk");
  const resolved = await createGitReview(cwd, { kind: "branch" });
  expect(resolved).toMatchObject({
    state: "available",
    scope: { kind: "branch", baseRef: "refs/remotes/upstream/trunk" },
  });
  expect(await createGitReview(cwd, { kind: "branch", baseRef: "does-not-exist" })).toMatchObject({
    state: "unavailable",
    code: "missing-base",
  });
  await git(cwd, "switch", "--orphan", "unrelated");
  await writeFile(join(cwd, "orphan.txt"), "orphan\n");
  await git(cwd, "add", "orphan.txt");
  await git(cwd, "commit", "-m", "unrelated");
  expect(await createGitReview(cwd, { kind: "branch", baseRef: "trunk" })).toMatchObject({
    state: "unavailable",
    code: "unrelated-base",
  });
});

test("makes binary, deleted, empty, conflict, and submodule coverage explicit", async () => {
  const cwd = await repository();
  await writeFile(join(cwd, "binary.dat"), Buffer.from([1, 0, 2]));
  await writeFile(join(cwd, "empty.txt"), "");
  await unlink(join(cwd, "file.txt"));
  let review = await uncommitted(cwd);
  const binary = (await fileContent(review, "binary.dat")).result;
  expect(binary.coverage).toMatchObject({ state: "partial" });
  expect(binary.coverage.notes.join(" ")).toContain("Binary");
  expect((await fileContent(review, "empty.txt")).result.patch).toContain("new file mode");
  expect((await fileContent(review, "file.txt")).result.patch).toContain("deleted file mode");
  const subOid = (await git(cwd, "rev-parse", "HEAD")).trim();
  await git(cwd, "update-index", "--add", "--cacheinfo", `160000,${subOid},nested`);
  await mkdir(join(cwd, "nested"));
  review = await uncommitted(cwd);
  const submodule = (await fileContent(review, "nested")).result;
  expect(submodule.coverage.state).toBe("partial");
  expect(submodule.coverage.notes.join(" ")).toContain("Submodule");
  const conflict = await repository();
  await git(conflict, "switch", "-c", "other");
  await writeFile(join(conflict, "file.txt"), "other\n");
  await git(conflict, "commit", "-am", "other");
  await git(conflict, "switch", "trunk");
  await writeFile(join(conflict, "file.txt"), "ours\n");
  await git(conflict, "commit", "-am", "ours");
  await git(conflict, "merge", "other").catch(() => undefined);
  review = await uncommitted(conflict);
  const unmerged = await fileContent(review, "file.txt");
  expect(unmerged.file.conflicted).toBe(true);
  expect(unmerged.result.summary).toMatch(/base .*ours .*theirs /);
  expect(unmerged.result.coverage.state).toBe("partial");
  expect(await changeGitReviewFileStage(review, unmerged.file.id, "stage")).toMatchObject({
    state: "unavailable",
  });
  // Staged never reads the working tree, so a conflict there is summarized without a patch.
  const stagedConflict = await fileContent(await uncommitted(conflict, "staged"), "file.txt");
  expect(stagedConflict.result.patch).toBe("");
  expect(stagedConflict.result.summary).toMatch(/Unmerged index stages/);
});

test("renders symlink text without following its target and reports oversized content", async () => {
  const cwd = await repository();
  const secret = join(await mkdtemp(join(tmpdir(), "pi-review-outside-")), "secret.txt");
  await writeFile(secret, "outside-content-must-not-be-read");
  await symlink(
    process.platform === "win32" ? dirname(secret) : secret,
    join(cwd, "link"),
    process.platform === "win32" ? "junction" : "file",
  );
  await writeFile(join(cwd, "large.txt"), Buffer.alloc(8 * 1024 * 1024 + 1, 65));
  const review = await uncommitted(cwd);
  const linkPath =
    process.platform === "win32"
      ? review.files.find((file) => file.path.startsWith("link/"))!.path
      : "link";
  const link = (await fileContent(review, linkPath)).result;
  if (process.platform !== "win32") expect(link.patch).toContain(secret);
  else expect(link.coverage.state).toBe("partial");
  expect(link.patch).not.toContain("outside-content-must-not-be-read");
  const large = (await fileContent(review, "large.txt")).result;
  expect(large.coverage.state).toBe("partial");
  expect(large.coverage.notes.join(" ")).toContain("8 MiB");
});

test("reads captured trees from a separate bare repository", async () => {
  const cwd = await repository();
  const beforeTreeOid = (await git(cwd, "rev-parse", "HEAD^{tree}")).trim();
  await writeFile(join(cwd, "file.txt"), "captured after\n");
  await git(cwd, "commit", "-am", "after");
  const afterTreeOid = (await git(cwd, "rev-parse", "HEAD^{tree}")).trim();
  const directory = await mkdtemp(join(tmpdir(), "pi-review-capture-"));
  const bare = join(directory, "objects.git");
  await git(directory, "clone", "--bare", cwd, bare);
  const review = await createGitReview(bare, {
    kind: "turn",
    checkpointId: "capture-one",
    beforeTreeOid,
    afterTreeOid,
    coverage: { state: "partial", notes: ["Concurrent editor activity may be included."] },
  });
  expect(review.state).toBe("available");
  if (review.state !== "available") throw new Error(review.message);
  expect(review.scope).toEqual({ kind: "turn", checkpointId: "capture-one" });
  expect(review.coverage.state).toBe("partial");
  expect((await fileContent(review, "file.txt")).result.patch).toContain("+captured after");
});

test("rejects nested workspace roots and labels raw-byte conversion coverage", async () => {
  const cwd = await repository();
  await mkdir(join(cwd, "subdirectory"));
  expect(await createGitReview(join(cwd, "subdirectory"), { kind: "uncommitted" })).toMatchObject({
    state: "unavailable",
    code: "nested-workspace",
  });
  expect(
    await createGitReview(join(cwd, "subdirectory"), { kind: "branch", baseRef: "trunk" }),
  ).toMatchObject({ state: "unavailable", code: "nested-workspace" });
  await writeFile(join(cwd, ".gitattributes"), "file.txt eol=crlf\n");
  await writeFile(join(cwd, "file.txt"), "raw converted file\r\n");
  const review = await uncommitted(cwd);
  expect(review.coverage.state).toBe("partial");
  expect(review.coverage.notes.join(" ")).toContain("raw working bytes");
});

test("bounds snapshot hashing and labels a truncated patch rather than a complete result", async () => {
  const cwd = await repository();
  await writeFile(join(cwd, "patch.txt"), "new line\n".repeat(140_000));
  let review = await uncommitted(cwd);
  const patch = (await fileContent(review, "patch.txt")).result;
  expect(patch.coverage.state).toBe("partial");
  expect(patch.coverage.notes.join(" ")).toContain("truncated");
  for (let index = 0; index < 5; index += 1) {
    await writeFile(join(cwd, `large-${index}.txt`), Buffer.alloc(8 * 1024 * 1024, 65));
  }
  review = await uncommitted(cwd);
  const omitted = review.files.find((file) => file.source.working?.note?.includes("budget"));
  expect(omitted).toBeDefined();
  expect(review.coverage.state).toBe("partial");
  expect(review.files.every((file) => file.source.working?.bytes === undefined)).toBe(true);
  const result = await readGitReviewFile(review, omitted!.id);
  expect(result).toMatchObject({ state: "available", coverage: { state: "partial" } });
  expect(await changeGitReviewFileStage(review, omitted!.id, "stage")).toMatchObject({
    state: "unavailable",
  });
});

async function inventory(directory: string, prefix = ""): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    const path = join(prefix, entry.name);
    if (entry.isDirectory()) Object.assign(result, await inventory(directory, path));
    else if (entry.isFile()) {
      const metadata = await stat(join(directory, path));
      result[path] =
        `${metadata.mode}:${metadata.mtimeMs}:${(await readFile(join(directory, path))).toString("base64")}`;
    }
  }
  return result;
}

test("review creation and lazy reads do not mutate user Git files, objects, refs, or index", async () => {
  const cwd = await repository();
  await writeFile(join(cwd, "file.txt"), "staged\n");
  await git(cwd, "add", "file.txt");
  await writeFile(join(cwd, "file.txt"), "working\n");
  const before = await inventory(join(cwd, ".git"));
  const worktreeBefore = await readFile(join(cwd, "file.txt"));
  const review = await uncommitted(cwd);
  await fileContent(review, "file.txt");
  expect(await inventory(join(cwd, ".git"))).toEqual(before);
  expect(await readFile(join(cwd, "file.txt"))).toEqual(worktreeBefore);
});

test("repository ignore rules exclude generated evidence and caches, preserving source and tracked files", async () => {
  const cwd = await repository();
  await writeFile(
    join(cwd, ".gitignore"),
    await readFile(join(__dirname, "../../../..", ".gitignore")),
  );
  await mkdir(join(cwd, ".artifacts"));
  await mkdir(join(cwd, ".pnpm-store"));
  await writeFile(join(cwd, ".artifacts", "tracked.txt"), "baseline\n");
  await git(cwd, "add", ".gitignore");
  await git(cwd, "add", "--force", ".artifacts/tracked.txt");
  await git(cwd, "commit", "-m", "Tracked exception");
  await writeFile(join(cwd, ".artifacts", "backup.bin"), "generated backup");
  await writeFile(join(cwd, ".pnpm-store", "package.bin"), "generated cache");
  await writeFile(join(cwd, ".artifacts", "tracked.txt"), "changed tracked file\n");
  await writeFile(join(cwd, "new-source.ts"), "export const value = 1;\n");
  const review = await uncommitted(cwd);
  expect(review.files.map((file) => file.path).sort()).toEqual([
    ".artifacts/tracked.txt",
    "new-source.ts",
  ]);
  expect(review.coverage.state, JSON.stringify(review.coverage)).toBe("complete");
});

test("inherited Git repository overrides cannot redirect review reads or staging", async () => {
  const cwd = await repository();
  const decoy = await repository();
  await writeFile(join(cwd, "file.txt"), "checkout change\n");
  await writeFile(join(decoy, "decoy.txt"), "decoy change\n");
  const overrides = {
    GIT_DIR: join(decoy, ".git"),
    GIT_WORK_TREE: decoy,
    GIT_INDEX_FILE: join(decoy, ".git", "index"),
  };
  const previous = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]));
  Object.assign(process.env, overrides);
  try {
    const review = await uncommitted(cwd);
    expect(review.files.map((file) => file.path)).toEqual(["file.txt"]);
    await expect(changeGitReviewFileStage(review, review.files[0]!.id, "stage")).resolves.toEqual({
      state: "applied",
    });
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  expect(await git(cwd, "diff", "--cached", "--name-only")).toBe("file.txt\n");
  expect(await git(decoy, "diff", "--cached", "--name-only")).toBe("");
});

test("reviews list only changed paths, so a huge repository's full listings cannot exceed the cap", async () => {
  const cwd = await repository();
  const directory = join(cwd, "a-deep-directory", "with-long-names", "for-listing-output");
  await mkdir(directory, { recursive: true });
  const names = Array.from(
    { length: 300 },
    (_, index) => `a-deep-directory/with-long-names/for-listing-output/tracked-${index}.txt`,
  );
  await Promise.all(names.map((name, index) => writeFile(join(cwd, name), `tracked ${index}\n`)));
  await git(cwd, "add", ".");
  await git(cwd, "commit", "-m", "many files");
  const limits = { maxGitBytes: 4_096 };
  // Whole-index and whole-tree listings are several times larger than the cap.
  expect(Buffer.byteLength(await git(cwd, "ls-files", "--stage", "-z"))).toBeGreaterThan(16_384);
  expect(Buffer.byteLength(await git(cwd, "ls-tree", "-r", "-z", "HEAD"))).toBeGreaterThan(16_384);

  await writeFile(join(cwd, names[0]!), "edited\n");
  await git(cwd, "mv", "--", names[1]!, "renamed.txt");
  await writeFile(join(cwd, "untracked.txt"), "new\n");
  const review = await createGitReview(cwd, { kind: "uncommitted" }, limits);
  expect(review, JSON.stringify(review)).toMatchObject({ state: "available" });
  if (review.state !== "available") throw new Error(review.message);
  expect(review.files.map((file) => [file.path, file.status]).sort()).toEqual(
    [
      [names[0], "modified"],
      ["renamed.txt", "renamed"],
      ["untracked.txt", "untracked"],
    ].sort(),
  );
  const renamed = review.files.find((file) => file.path === "renamed.txt")!;
  expect(renamed.source.base?.oid).toBe((await git(cwd, "rev-parse", `HEAD:${names[1]}`)).trim());
  expect(renamed.source.index).toHaveLength(1);
  const edited = await fileContent(review, names[0]!);
  expect(edited.result.patch).toContain("+edited");

  await git(cwd, "switch", "-c", "feature");
  await git(cwd, "add", "-A");
  await git(cwd, "commit", "-m", "feature");
  const branch = await createGitReview(cwd, { kind: "branch", baseRef: "trunk" }, limits);
  expect(branch, JSON.stringify(branch)).toMatchObject({ state: "available" });
  if (branch.state !== "available") throw new Error(branch.message);
  expect(branch.files.map((file) => file.path).sort()).toEqual(
    [names[0], "renamed.txt", "untracked.txt"].sort(),
  );
  const branchRename = branch.files.find((file) => file.path === "renamed.txt")!;
  expect(branchRename.previousPath).toBe(names[1]);
  expect(branchRename.source.base?.oid).toBe(renamed.source.base?.oid);
  expect(branchRename.source.head).toBeDefined();
});

test("Uncommitted counts staged additions before the first commit", async () => {
  const cwd = await repository(true);
  await writeFile(join(cwd, "first.txt"), "a\nb\nc\n");
  await git(cwd, "add", "first.txt");
  const review = await uncommitted(cwd);
  expect(review.files.map((file) => [file.path, file.lines])).toEqual([
    ["first.txt", { added: 3, removed: 0 }],
  ]);
});

test("Stages, unstages and reverts single hunks", async () => {
  const cwd = await repository();
  const layout = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n");
  await writeFile(join(cwd, "file.txt"), `${layout}\n`);
  await git(cwd, "add", "--", "file.txt");
  await git(cwd, "commit", "-m", "layout");
  const edited = layout
    .replace("line 3\n", "line three-edited\n")
    .replace("line 17\n", "line seventeen-edited\n");
  await writeFile(join(cwd, "file.txt"), `${edited}\n`);

  const review = await uncommitted(cwd, "unstaged");
  const file = review.files.find((entry) => entry.path === "file.txt")!;
  const { result } = await fileContent(review, "file.txt");
  expect(splitGitReviewHunks(result.patch).length).toBe(2);

  // Staging hunk 0 moves only the first edit into the index.
  expect((await changeGitReviewHunk(review, file.id, 0, "stage")).state).toBe("applied");
  const stagedIndex = await git(cwd, "show", ":file.txt");
  expect(stagedIndex).toContain("line three-edited");
  expect(stagedIndex).not.toContain("line seventeen-edited");

  // Unstaging the same hunk empties the index again while the worktree keeps both edits.
  const afterStage = await uncommitted(cwd, "staged");
  const stagedFile = afterStage.files.find((entry) => entry.path === "file.txt")!;
  expect((await changeGitReviewHunk(afterStage, stagedFile.id, 0, "unstage")).state).toBe(
    "applied",
  );
  expect(await git(cwd, "diff", "--cached")).toBe("");
  expect(await git(cwd, "diff")).toContain("line three-edited");

  // Reverting the remaining hunk restores that line and keeps the other edit.
  const afterUnstage = await uncommitted(cwd, "unstaged");
  const unstagedFile = afterUnstage.files.find((entry) => entry.path === "file.txt")!;
  expect((await changeGitReviewHunk(afterUnstage, unstagedFile.id, 0, "revert")).state).toBe(
    "applied",
  );
  const worktree = await readFile(join(cwd, "file.txt"), "utf8");
  expect(worktree).toContain("line 3\n");
  expect(worktree).toContain("line seventeen-edited");
});

test("Reverts a file to HEAD and removes reverted untracked files", async () => {
  const cwd = await repository();
  await writeFile(join(cwd, "file.txt"), "changed\n");
  await writeFile(join(cwd, "notes.txt"), "new\n");
  const review = await uncommitted(cwd);
  const tracked = review.files.find((entry) => entry.path === "file.txt")!;
  expect((await changeGitReviewFileRevert(review, tracked.id)).state).toBe("applied");
  expect(await readFile(join(cwd, "file.txt"), "utf8")).toBe("base\n");

  const after = await uncommitted(cwd);
  const untracked = after.files.find((entry) => entry.path === "notes.txt")!;
  expect(untracked.status).toBe("untracked");
  expect((await changeGitReviewFileRevert(after, untracked.id)).state).toBe("applied");
  expect(await readdir(cwd)).not.toContain("notes.txt");
});

test("Stages, unstages and reverts the whole comparison", async () => {
  const cwd = await repository();
  await writeFile(join(cwd, "a.txt"), "a\n");
  await writeFile(join(cwd, "file.txt"), "changed\n");
  const review = await uncommitted(cwd);
  expect((await changeGitReviewWhole(review, "stage")).state).toBe("applied");
  const staged = await uncommitted(cwd, "staged");
  expect(staged.files.map((file) => file.path).sort()).toEqual(["a.txt", "file.txt"]);
  expect(await git(cwd, "diff")).toBe("");

  const afterStage = await uncommitted(cwd, "staged");
  expect((await changeGitReviewWhole(afterStage, "unstage")).state).toBe("applied");
  expect(await git(cwd, "diff", "--cached")).toBe("");

  const afterUnstage = await uncommitted(cwd);
  expect((await changeGitReviewWhole(afterUnstage, "revert")).state).toBe("applied");
  expect(await git(cwd, "status", "--porcelain")).toBe("");
});

test("hunk actions stage, unstage and revert one hunk without touching the other", async () => {
  const cwd = await repository();
  await writeFile(
    join(cwd, "file.txt"),
    `base
line2
line3
line4
line5
line6
line7
line8
line9
line10
line11
line12
line13
line14
line15
line16
line17
line18
line19
line20
`,
  );
  await git(cwd, "add", "file.txt");
  await git(cwd, "commit", "-m", "lines");
  await writeFile(
    join(cwd, "file.txt"),
    `base
CHANGED2
line3
line4
line5
line6
line7
line8
line9
line10
line11
line12
line13
line14
line15
line16
line17
line18
CHANGED19
line20
`,
  );

  const review = await uncommitted(cwd);
  const { file, result } = await fileContent(review, "file.txt");
  expect(splitGitReviewHunks(result.patch)).toHaveLength(2);

  expect(await changeGitReviewHunk(review, file.id, 1, "stage")).toEqual({ state: "applied" });
  const staged = await git(cwd, "show", ":file.txt");
  expect(staged).toContain("CHANGED19");
  expect(staged).not.toContain("CHANGED2");

  const combined = await uncommitted(cwd);
  const combinedFile = combined.files.find((entry) => entry.path === "file.txt")!;
  expect(await changeGitReviewHunk(combined, combinedFile.id, 1, "unstage")).toEqual({
    state: "applied",
  });
  const unstaged = await git(cwd, "show", ":file.txt");
  expect(unstaged).not.toContain("CHANGED19");
  expect(unstaged).toContain("line8");

  const working = await uncommitted(cwd);
  const workingFile = working.files.find((entry) => entry.path === "file.txt")!;
  expect(await changeGitReviewHunk(working, workingFile.id, 0, "revert")).toEqual({
    state: "applied",
  });
  const content = await readFile(join(cwd, "file.txt"), "utf8");
  expect(content).toContain("line2");
  expect(content).not.toContain("CHANGED2");
  expect(content).toContain("CHANGED19");
});

test("missing git reports an actionable issue instead of a raw spawn error", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-gui-git-review-missing-"));
  const emptyPath = join(cwd, "empty-path");
  await mkdir(emptyPath);
  const originalPath = process.env.PATH;
  process.env.PATH = emptyPath;
  try {
    const review = await createGitReview(cwd, { kind: "uncommitted" });
    expect(review.state).toBe("unavailable");
    if (review.state === "available") throw new Error("Expected an unavailable review");
    expect(review.message).toContain("Git is not available");
    expect(review.message).not.toContain("spawn git ENOENT");
  } finally {
    process.env.PATH = originalPath;
    await rm(cwd, { recursive: true, force: true });
  }
});
