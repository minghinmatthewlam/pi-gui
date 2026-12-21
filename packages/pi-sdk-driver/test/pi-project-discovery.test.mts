import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import {
  aggregateDiscoveredProjects,
  readWorkspaceHistoryProjects,
} from "../dist/pi-project-discovery.js";

const root = join(tmpdir(), "pi-gui-discovery-fixtures");
const alpha = join(root, "alpha");
const beta = join(root, "beta");

await test("counts sessions per project and keeps the newest activity", () => {
  const result = aggregateDiscoveredProjects([
    { cwd: alpha, modified: new Date("2026-01-01T00:00:00.000Z") },
    { cwd: alpha, modified: new Date("2026-03-01T00:00:00.000Z") },
    { cwd: beta, modified: new Date("2026-02-01T00:00:00.000Z") },
  ]);

  assert.deepEqual(result.projects, [
    {
      path: alpha,
      name: basename(alpha),
      sessionCount: 2,
      lastUsedAt: "2026-03-01T00:00:00.000Z",
    },
    {
      path: beta,
      name: basename(beta),
      sessionCount: 1,
      lastUsedAt: "2026-02-01T00:00:00.000Z",
    },
  ]);
  assert.equal(Number.isNaN(Date.parse(result.scannedAt)), false);
});

await test("folds one folder recorded with a trailing separator into a single project", () => {
  const result = aggregateDiscoveredProjects([
    { cwd: alpha, modified: new Date("2026-01-01T00:00:00.000Z") },
    { cwd: `${alpha}${sep}`, modified: new Date("2026-01-02T00:00:00.000Z") },
  ]);

  assert.equal(result.projects.length, 1);
  assert.equal(result.projects[0]?.path, alpha);
  assert.equal(result.projects[0]?.sessionCount, 2);
  assert.equal(result.projects[0]?.lastUsedAt, "2026-01-02T00:00:00.000Z");
});

await test("keeps history-only directories and skips blank cwds", () => {
  const result = aggregateDiscoveredProjects(
    [
      { cwd: "   ", modified: new Date("2026-01-01T00:00:00.000Z") },
      { cwd: alpha, modified: new Date("2026-01-05T00:00:00.000Z") },
    ],
    [{ path: beta, lastUsedAt: "2026-02-01T00:00:00.000Z" }],
  );

  const summary = result.projects.map((project) => `${project.path}:${project.sessionCount}`);
  assert.deepEqual(summary, [`${beta}:0`, `${alpha}:1`]);
});

await test("merges history metadata into a project that also has sessions", () => {
  const result = aggregateDiscoveredProjects(
    [{ cwd: alpha, modified: new Date("2026-01-01T00:00:00.000Z") }],
    [
      { path: alpha, lastUsedAt: "2026-02-01T00:00:00.000Z" },
      { path: alpha, lastUsedAt: "2026-01-15T00:00:00.000Z" },
    ],
  );

  assert.equal(result.projects.length, 1);
  assert.equal(result.projects[0]?.sessionCount, 1);
  assert.equal(result.projects[0]?.lastUsedAt, "2026-02-01T00:00:00.000Z");
});

await test("reads workspace-history metadata and ignores broken entries", async () => {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-gui-history-"));
  try {
    const historyRoot = join(agentDir, "state", "workspace-history", "workspaces");
    await mkdir(join(historyRoot, "hash-alpha"), { recursive: true });
    await writeFile(
      join(historyRoot, "hash-alpha", "meta.json"),
      JSON.stringify({
        version: 1,
        workspaceHash: "hash-alpha",
        cwd: alpha,
        createdAt: "2026-01-01T00:00:00.000Z",
        lastUsedAt: "2026-02-03T04:05:06.000Z",
      }),
      "utf8",
    );
    await mkdir(join(historyRoot, "hash-broken"), { recursive: true });
    await writeFile(join(historyRoot, "hash-broken", "meta.json"), "{ not json", "utf8");
    await mkdir(join(historyRoot, "hash-without-cwd"), { recursive: true });
    await writeFile(
      join(historyRoot, "hash-without-cwd", "meta.json"),
      JSON.stringify({ version: 1 }),
      "utf8",
    );

    assert.deepEqual(await readWorkspaceHistoryProjects(agentDir), [
      { path: alpha, lastUsedAt: "2026-02-03T04:05:06.000Z" },
    ]);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

await test("falls back to createdAt and reports nothing when the extension is absent", async () => {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-gui-history-created-"));
  const emptyAgentDir = await mkdtemp(join(tmpdir(), "pi-gui-history-missing-"));
  try {
    const historyRoot = join(agentDir, "state", "workspace-history", "workspaces");
    await mkdir(join(historyRoot, "hash-alpha"), { recursive: true });
    await writeFile(
      join(historyRoot, "hash-alpha", "meta.json"),
      JSON.stringify({ version: 1, cwd: alpha, createdAt: "2026-01-02T00:00:00.000Z" }),
      "utf8",
    );

    assert.deepEqual(await readWorkspaceHistoryProjects(agentDir), [
      { path: alpha, lastUsedAt: "2026-01-02T00:00:00.000Z" },
    ]);
    assert.deepEqual(await readWorkspaceHistoryProjects(emptyAgentDir), []);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
    await rm(emptyAgentDir, { recursive: true, force: true });
  }
});
