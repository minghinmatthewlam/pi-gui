import { dialog, type BrowserWindow } from "electron";
import { writeFile } from "node:fs/promises";

export function validateDiagnosticReport(raw: unknown): string {
  if (typeof raw !== "string" || Buffer.byteLength(raw, "utf8") > 8 * 1024 * 1024)
    throw new Error("Diagnostic report must be JSON text up to 8 MiB.");
  const value: unknown = JSON.parse(raw);
  if (
    !value ||
    typeof value !== "object" ||
    !("version" in value) ||
    value.version !== 1 ||
    !("operations" in value) ||
    !Array.isArray(value.operations)
  )
    throw new Error("Invalid diagnostic report.");
  return raw;
}

export async function saveDiagnosticReport(window: BrowserWindow, json: string): Promise<boolean> {
  const result = await dialog.showSaveDialog(window, {
    title: "Export diagnostic report",
    defaultPath: "pi-task-report.json",
    filters: [{ name: "JSON report", extensions: ["json"] }],
  });
  if (result.canceled || !result.filePath) return false;
  await writeFile(result.filePath, json, { encoding: "utf8", mode: 0o600 });
  return true;
}
