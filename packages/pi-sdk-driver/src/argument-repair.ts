/**
 * Deterministic argument repair over the SDK `prepareArguments` contract, which runs
 * before schema validation (pi-agent-core agent-loop). Pi 1.4.0 already coerces
 * number/boolean strings recursively (pi-ai validateToolArguments), and `edit`
 * repairs JSON-string `edits` locally; structured fields of pi-gui's own tools had
 * no equivalent repair, so a JSON-string argument failed validation outright.
 *
 * Only strict `JSON.parse` of strings that begin with `[` or `{`; no guessing, no
 * meaning changes, no permission-relevant fields.
 *
 * Call sites bridge the SDK's `(args: unknown) => Static<TParams>` contract with
 * `as never`: the repair either returns the input unchanged or a shallow copy with
 * parsed fields, so the static shape is preserved and the inferred schema type is
 * not nameable at the call site.
 */

/** Refusal cap: oversized strings stay untouched so validation reports them. */
const MAX_JSON_CHARS = 65_536;

export function repairJsonStringFields(args: unknown, fields: readonly string[]): unknown {
  if (!args || typeof args !== "object" || Array.isArray(args)) return args;
  const source = args as Record<string, unknown>;
  let changed = false;
  const repaired: Record<string, unknown> = { ...source };
  for (const field of fields) {
    const value = repaired[field];
    if (
      typeof value !== "string" ||
      value.length > MAX_JSON_CHARS ||
      !(value.startsWith("[") || value.startsWith("{"))
    )
      continue;
    try {
      repaired[field] = JSON.parse(value);
      changed = true;
    } catch {
      // Not valid JSON: keep the original so validation reports the real input.
    }
  }
  return changed ? repaired : args;
}
