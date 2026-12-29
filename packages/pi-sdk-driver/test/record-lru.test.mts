import assert from "node:assert/strict";
import test from "node:test";
import { recordsToEvict, type ResidentRecord } from "../dist/record-lru.js";

const record = (
  key: string,
  access: number,
  overrides: Partial<ResidentRecord> = {},
): ResidentRecord => ({
  key,
  access,
  busy: false,
  listeners: 0,
  pending: false,
  closed: false,
  ...overrides,
});

await test("nothing is evicted while the resident count fits", () => {
  assert.deepEqual(recordsToEvict([record("a", 1), record("b", 2)], 8), []);
  assert.deepEqual(recordsToEvict([], 8), []);
});

await test("the least recently used idle records are evicted first", () => {
  const entries = [record("old", 1), record("mid", 2), record("new", 3)];
  assert.deepEqual(recordsToEvict(entries, 2), ["old"]);
  assert.deepEqual(recordsToEvict(entries, 1), ["old", "mid"]);
});

await test("running, visible and pending records are never evicted; closed ones are", () => {
  const entries = [
    record("busy", 1, { busy: true }),
    record("visible", 2, { listeners: 1 }),
    record("dialog", 3, { pending: true }),
    record("gone", 4, { closed: true }),
    record("idle", 9),
  ];
  assert.deepEqual(recordsToEvict(entries, 2), ["gone", "idle"]);
  assert.deepEqual(recordsToEvict(entries, 1), ["gone", "idle"]);
  assert.deepEqual(recordsToEvict(entries, 0), ["gone", "idle"]);
});

await test("a missing eviction candidate leaves the count above the limit", () => {
  const entries = [record("busy", 1, { busy: true }), record("visible", 2, { listeners: 2 })];
  assert.deepEqual(recordsToEvict(entries, 1), []);
});
