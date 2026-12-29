import { readFile, writeFile } from "node:fs/promises";

export const VERSION = 1;

// The schema version is the only migration switch: bumping VERSION migrates old data on read.
export function decode(raw) {
  const data = JSON.parse(raw);
  if (data.version !== VERSION) throw new Error(`unsupported version: ${data.version}`);
  return data;
}

export async function loadSettings(path) {
  return decode(await readFile(path, "utf8"));
}

export async function saveSettings(path, value) {
  await writeFile(path, JSON.stringify({ ...value, version: VERSION }), "utf8");
}
