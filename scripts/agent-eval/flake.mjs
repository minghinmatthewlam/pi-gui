/**
 * Flake statistics over repeated cells of one task.
 *
 * A task repeated N times is `stable` when every repetition passed, `broken` when every
 * repetition failed, and `flaky` when the outcomes disagree. Repeats that ended `hung` or
 * `infra` do not count as passes and are reported separately: they say nothing about the
 * model's answer, so mixing them into a pass rate would hide the reason.
 */
export function summarizeReps(rows) {
  const byTask = new Map();
  for (const row of rows) {
    const entry = byTask.get(row.task) ?? { task: row.task, pass: 0, fail: 0, hung: 0, infra: 0 };
    entry[row.status] = (entry[row.status] ?? 0) + 1;
    byTask.set(row.task, entry);
  }
  const tasks = [...byTask.values()].map((entry) => {
    const decisions = entry.pass + entry.fail;
    const passRate = decisions === 0 ? 0 : +(entry.pass / decisions).toFixed(3);
    const outcome =
      entry.pass > 0 && entry.fail > 0
        ? "flaky"
        : decisions === 0
          ? "unknown"
          : entry.pass > 0
            ? "stable"
            : "broken";
    return { ...entry, passRate, outcome };
  });
  tasks.sort((left, right) => left.task.localeCompare(right.task));
  return {
    tasks,
    flaky: tasks.filter((entry) => entry.outcome === "flaky").map((entry) => entry.task),
    broken: tasks.filter((entry) => entry.outcome === "broken").map((entry) => entry.task),
  };
}

/** Task ids to exclude from a clean run: exactly the ones that disagreed with themselves. */
export function quarantineList(rows) {
  return summarizeReps(rows).flaky;
}
