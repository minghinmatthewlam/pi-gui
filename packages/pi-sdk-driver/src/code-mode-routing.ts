import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const sourcePath =
  /[\p{L}\p{N}_./\\-]+\.(?:[cm]?jsx?|tsx?|rs|py|cs|java|kt|go|cpp|hpp|c|h|rb|php|swift|sql|css|scss|html|vue|svelte)(?![\p{L}\p{N}_])/giu;
const explanation =
  /^(?:пожалуйста[ ,]+)?(?:объясни|расскажи|опиши|что|почему|как|explain|describe|what|why|how)(?![\p{L}\p{N}_])/iu;
const broadScope =
  /(?:все(?:х)?|несколько|много|по всему|во всём)\s+(?:файл\p{L}*|исходник\p{L}*|модул\p{L}*|проект\p{L}*|репозитор\p{L}*)|\b(?:across the (?:repo|repository|codebase)|multiple (?:source )?files|all (?:source )?files|codebase-wide)\b/iu;
const operation =
  /найди|поищи|прочитай|изучи|исправь|поменяй|измени|обнови|реализуй|перепиши|добавь|напиши|проверь|прогони|запусти|собери|сравни|сопоставь|\b(?:find|search|read|inspect|fix|update|implement|refactor|edit|write|add|verify|run|build|check|compare|diff)\b/iu;

export function needsCodeMode(prompt: string): boolean {
  const text = prompt.trim();
  if (explanation.test(text) || !operation.test(text)) return false;
  const paths = new Set(
    Array.from(text.matchAll(sourcePath), ([path]) => path.replaceAll("\\", "/")),
  );
  return paths.size >= 2 || broadScope.test(text);
}

async function readRoutingMode(root: string): Promise<"auto" | "on" | "manual"> {
  try {
    const config: unknown = JSON.parse(await readFile(join(root, ".pi", "code-mode.json"), "utf8"));
    if (
      config &&
      typeof config === "object" &&
      "mode" in config &&
      (config.mode === "auto" || config.mode === "on")
    )
      return config.mode;
  } catch {
    // Keep manual activation available if a workspace has no valid routing configuration.
  }
  return "manual";
}

export function installCodeModeRouting(pi: ExtensionAPI): void {
  let activatedForTurn = false;
  pi.on("before_agent_start", async (event, ctx) => {
    if (event.messageType !== "user" || !ctx.model) return;
    const mode = await readRoutingMode(ctx.cwd);
    if (mode === "manual" || (mode === "auto" && !needsCodeMode(event.prompt))) return;
    const active = pi.getActiveTools();
    if (active.includes("codemode") || !pi.getAllTools().some((tool) => tool.name === "codemode"))
      return;
    pi.setActiveTools([...active, "codemode"]);
    activatedForTurn = true;
  });
  pi.on("agent_end", () => {
    if (!activatedForTurn) return;
    activatedForTurn = false;
    pi.setActiveTools(pi.getActiveTools().filter((name) => name !== "codemode"));
  });
}
