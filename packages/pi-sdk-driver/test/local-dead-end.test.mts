import assert from "node:assert/strict";
import test from "node:test";
import {
  DEAD_END_LIMIT,
  DeadEndTracker,
  deadEndReason,
  searchIntents,
  searchLiterals,
} from "../dist/local-dead-end.js";

const GUID = "7108fe287d6073ca4a1bd68a4ff06c1b";

await test("search literals come from search actions, not from paths or git history", () => {
  assert.deepEqual(searchLiterals("grep", { pattern: GUID }), [GUID]);
  assert.deepEqual(
    searchLiterals("bash", {
      command: `Select-String -Path *.meta -Pattern "${GUID.toUpperCase()}"`,
    }),
    [GUID],
  );
  // A hash in a read path is an address, not a search.
  assert.deepEqual(searchLiterals("read", { path: `Plugins/${GUID}.dll` }), []);
  // Git history commands are not repeated searches.
  assert.deepEqual(searchLiterals("bash", { command: `git show ${GUID}` }), []);
  // Short identifiers are too common to count.
  assert.deepEqual(searchLiterals("grep", { pattern: "deadbeef" }), []);
});

await test("the same literal blocks after five distinct variants, not after a repeated one", () => {
  const tracker = new DeadEndTracker();
  const search = (command: string) =>
    tracker.observe(`bash ${command}`, searchLiterals("bash", { command }));

  // One command resent five times is one attempt, handled by the exact-repeat guard.
  for (let index = 0; index < 5; index += 1)
    assert.equal(search(`Select-String -Pattern ${GUID} -Path a${index}.txt`), undefined);
  assert.deepEqual(
    tracker.snapshot().map((hit) => hit.attempts),
    [5],
  );

  const sixth = search(`Get-ChildItem -Recurse -Filter *.meta | Select-String ${GUID}`);
  assert.equal(sixth?.literal, GUID);
  assert.equal(sixth?.attempts, DEAD_END_LIMIT);
  assert.match(deadEndReason(sixth!), /different ways/);
  assert.match(deadEndReason(sixth!), /Do not rephrase this search/);

  // A blocked variant does not add an attempt: it stays blocked without inflating.
  assert.equal(search(`Test-Path ${GUID}`)?.attempts, DEAD_END_LIMIT);
});

await test("an unrelated literal still runs, and progress resets the dead end", () => {
  const tracker = new DeadEndTracker();
  const other = "24a0acb6545d17d1196875d5489e91b0";
  for (let index = 0; index < DEAD_END_LIMIT - 1; index += 1)
    tracker.observe(`call ${index}`, [GUID]);
  // The fifth distinct variant still runs; only the next one is blocked.
  assert.equal(tracker.observe("fifth", [GUID]), undefined);
  assert.equal(tracker.observe("sixth", [GUID])?.literal, GUID);
  assert.equal(tracker.observe("fresh", [other]), undefined);
  assert.deepEqual(tracker.snapshot(), [
    { literal: GUID, attempts: DEAD_END_LIMIT, kind: "literal" },
  ]);

  tracker.reset();
  assert.deepEqual(tracker.snapshot(), []);
  assert.equal(tracker.observe("after-reset", [GUID]), undefined);
});

await test("directory listing probes of one target block after distinct variants", () => {
  const tracker = new DeadEndTracker();
  const dir = String.raw`D:\Projects\Games\Clicker`;
  const variants = [
    `Set-Location "${dir}"; $items = Get-ChildItem -Force .\\art; $items.Count; Write-Output "ART_COUNT=$($items.Count)"`,
    `Set-Location "${dir}"; $art = Get-ChildItem -Force .\\art; $art.Count; $art | Select-Object Name,Length; Write-Output "ART_ENUM_DONE"`,
    `Set-Location "${dir}"; $items = @(Get-ChildItem -Force .\\art -ErrorAction SilentlyContinue); Write-Output "ART_COUNT=$($items.Count)"`,
    `Set-Location "${dir}"; $items = Get-ChildItem -Force .\\art; "count=$($items.Count)"; Write-Output "ART_INSPECTION_DONE"`,
  ];
  for (let index = 0; index < variants.length; index += 1) {
    const intents = searchIntents("bash", { command: variants[index] });
    assert.ok(intents.includes("probe:art"), `variant ${index}: ${intents.join(", ")}`);
    assert.equal(
      tracker.observe(
        `probe-${index}`,
        searchLiterals("bash", { command: variants[index] }),
        intents,
      ),
      undefined,
    );
  }
  const wildcard = `Get-ChildItem -Force .\\art\\*.html -ErrorAction SilentlyContinue`;
  const hit = tracker.observe("probe-wildcard", [], searchIntents("bash", { command: wildcard }));
  assert.equal(hit?.kind, "intent");
  assert.equal(hit?.literal, "probe:art");
  assert.match(deadEndReason(hit!), /listed|directory/i);
  // A different directory is a different target.
  assert.equal(
    tracker.observe(
      "probe-docs",
      [],
      searchIntents("bash", { command: "Get-ChildItem -Force .\\docs" }),
    ),
    undefined,
  );
});

await test("url probing and bridge re-initialization are loops without a repeated literal", () => {
  const tracker = new DeadEndTracker();
  const probe = (version: number) => {
    const command = `Invoke-WebRequest -Uri "https://packages.unity.com/com.unity.animation.rigging/-/v${version}.tgz"`;
    return tracker.observe(
      `probe${version}`,
      searchLiterals("bash", { command }),
      searchIntents("bash", { command }),
    );
  };
  for (let version = 0; version < 4; version += 1) assert.equal(probe(version), undefined);
  const hit = probe(4);
  assert.equal(hit?.kind, "intent");
  assert.equal(hit?.literal, "url:https://packages.unity.com/com.unity.animation.rigging/-");
  assert.match(deadEndReason(hit!), /same source/);

  const bridge = new DeadEndTracker();
  const initialize = (index: number) => {
    const command = `& mcp_call.ps1 -Method "initialize" -SessionId ${index}`;
    return bridge.observe(`init${index}`, [], searchIntents("bash", { command }));
  };
  for (let index = 0; index < 6; index += 1) assert.equal(initialize(index), undefined);
  const init = initialize(6);
  assert.equal(init?.literal, "bridge:initialize");
  assert.match(deadEndReason(init!), /re-initialized 6 times/);
});
