/** Prepares a fenced diff for InlineDiff, adding a synthetic hunk for simple +/- snippets. */
export function normalizeDiffSource(code: string): string {
  const text = code.replace(/\r\n/g, "\n").replace(/\n$/, "");
  if (/^@@/m.test(text)) return `${text}\n`;
  let oldCount = 0;
  let newCount = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("---") || line.startsWith("+++")) continue;
    if (line.startsWith("-")) oldCount += 1;
    else if (line.startsWith("+")) newCount += 1;
    else {
      oldCount += 1;
      newCount += 1;
    }
  }
  return `--- a\n+++ b\n@@ -1,${Math.max(1, oldCount)} +1,${Math.max(1, newCount)} @@\n${text}\n`;
}

/** The new-file path from a unified diff header, if one is present. */
export function diffTargetPath(code: string): string | null {
  for (const line of code.split(/\r?\n/)) {
    const match = /^\+\+\+\s+(.+)$/.exec(line);
    if (!match) continue;
    const raw = (match[1] ?? "").split("\t")[0]?.trim() ?? "";
    if (!raw || raw === "/dev/null") return null;
    const unquoted = raw.replace(/^"|"$/g, "");
    return unquoted.replace(/^[ab]\//, "");
  }
  return null;
}
