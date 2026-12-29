/**
 * One vocabulary for every eval stand: a cell is `pass`, `fail`, `hung` or `infra`.
 *
 * `hung` and `infra` are not failures of the agent's answer and must never be averaged
 * into accuracy as if the model got the task wrong: `hung` means the agent (or its child
 * process) never finished while producing output — for example `node --test` printing
 * results and then keeping a handle open; `infra` means nothing was produced at all or the
 * grader itself crashed. Both still count in the denominator, but they are counted, named
 * and reported separately.
 *
 * `harnessHash` pins the row to the code that produced it: editing a runner changes the
 * hash, so recorded cells stop matching and are measured again instead of being silently
 * reused across methodology changes.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative } from "node:path";

export const CELL_STATUSES = Object.freeze(["pass", "fail", "hung", "infra"]);

/** Convention: exit code 1 is a grader assertion; anything else non-zero is a crash. */
/**
 * `graderAsserted` matters when a grader crashes after a failed assertion (Node 24 on
 * Windows can die in libuv teardown): the failure is the model's, the crash is noise.
 */
export function cellStatus({ passed, timedOut, infraError, graderCode, graderAsserted = false }) {
  if (timedOut && !infraError) return "hung";
  if (infraError) return "infra";
  if (passed) return "pass";
  if (graderCode === 1 || graderAsserted) return "fail";
  if (typeof graderCode === "number" && graderCode !== 0) return "infra";
  return "fail";
}

/** Stable hash over the harness sources, so a row names the code that produced it. */
export function harnessHash(repoRoot, files) {
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(relative(repoRoot, file)).update(readFileSync(file));
  }
  return hash.digest("hex");
}

/**
 * Pick rows from one harness version. Append-ordered results default to the latest harness,
 * so old rows left after a harness change never mix into summaries, bundles or contrasts.
 * `requested` can be "latest", "all" or an exact harness hash.
 */
export function selectHarnessRows(rows, requested = "latest") {
  const list = Array.isArray(rows) ? rows : [];
  const harnessOf = (row) =>
    typeof row?.harness === "string" && row.harness ? row.harness : "unknown";
  const harnesses = [...new Set(list.map(harnessOf))];
  const mode = requested === undefined || requested === null ? "latest" : requested;
  if (mode === "all")
    return {
      rows: list.slice(),
      harness: harnesses.join(",") || "unknown",
      harnesses,
      omitted: 0,
      mode,
    };
  if (mode === "latest") {
    const harness = list.length ? harnessOf(list.at(-1)) : "unknown";
    const selected = list.filter((row) => harnessOf(row) === harness);
    return { rows: selected, harness, harnesses, omitted: list.length - selected.length, mode };
  }
  if (typeof mode !== "string" || !mode.trim())
    throw new Error('harness must be "latest", "all", or an exact harness hash.');
  if (!harnesses.includes(mode))
    throw new Error(
      `no rows for harness "${mode}". Available harnesses: ${harnesses.slice(0, 4).join(", ") || "none"}.`,
    );
  const selected = list.filter((row) => harnessOf(row) === mode);
  return {
    rows: selected,
    harness: mode,
    harnesses,
    omitted: list.length - selected.length,
    mode: "hash",
  };
}
