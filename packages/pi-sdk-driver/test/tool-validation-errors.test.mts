import assert from "node:assert/strict";
import test from "node:test";
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";

const drawSchema = {
  type: "object",
  properties: {
    ops: {
      type: "array",
      items: {
        anyOf: [
          {
            type: "object",
            properties: {
              kind: { type: "string", const: "pixels" },
              points: { type: "array", items: { type: "object" } },
            },
            required: ["kind", "points"],
            additionalProperties: false,
          },
          {
            type: "object",
            properties: {
              kind: { type: "string", const: "grid" },
              rows: { type: "array", items: { type: "string" } },
              legend: { type: "object", additionalProperties: { type: "string" } },
            },
            required: ["kind", "legend"],
            additionalProperties: false,
          },
        ],
      },
    },
  },
  required: ["ops"],
};

const tool = { name: "draw", parameters: drawSchema };

await test("discriminated union validation reports the matching branch field, not every branch", () => {
  assert.throws(
    () =>
      validateToolArguments(tool, {
        name: "draw",
        arguments: { ops: [{ kind: "grid", rows: ["x"], legend: ["#fff"] }] },
      }),
    (error: Error) => {
      assert.match(error.message, /ops\.0\.legend: must be object/);
      assert.doesNotMatch(error.message, /points|schema is false|must be equal to constant/);
      return true;
    },
  );
});

await test("discriminated union validation points at the invalid array item", () => {
  assert.throws(
    () =>
      validateToolArguments(tool, {
        name: "draw",
        arguments: {
          ops: [
            { kind: "grid", rows: ["x"], legend: { A: "#fff" } },
            { kind: "grid", rows: ["x"], legend: "bad" },
          ],
        },
      }),
    /ops\.1\.legend: must be object/,
  );
});

await test("a missing or unknown discriminator gets one focused error", () => {
  assert.throws(
    () => validateToolArguments(tool, { name: "draw", arguments: { ops: [{ kind: "bogus" }] } }),
    /ops\.0\.kind: must be one of: "pixels", "grid"/,
  );
});
