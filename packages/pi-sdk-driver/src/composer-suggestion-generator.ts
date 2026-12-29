import type { SessionModelSelection, WorkspaceRef } from "@pi-gui/session-driver";
import {
  runOneShotModelPrompt,
  type OneShotModelDeps,
  type OneShotModelUsage,
} from "./one-shot-model.js";

export interface GenerateComposerSuggestionOptions {
  /** Bounded recent-turn text prepared by the desktop host. */
  readonly context: string;
  readonly language?: "en" | "ru";
  readonly model?: SessionModelSelection;
  readonly signal?: AbortSignal;
}

export interface ComposerSuggestionResult {
  readonly text: string;
  readonly usage?: OneShotModelUsage;
}

type SuggestionCorrection =
  { readonly kind: "empty" } | { readonly kind: "generic"; readonly text: string };

const MAX_COMPOSER_SUGGESTION_CONTEXT = 1600;
const MAX_COMPOSER_SUGGESTION_LENGTH = 400;
const MAX_COMPOSER_SUGGESTION_ATTEMPTS = 2;
const MIN_COMPOSER_SUGGESTION_LENGTH = 6;
// Reasoning models spend the whole budget on a thinking block before emitting
// text, so a 96-token ceiling truncates them to no answer at all. 1024 is a
// ceiling, not a target: non-reasoning models stop after a short answer. If a
// reasoning model still exhausts it, one retry gets a larger budget.
const MAX_COMPOSER_SUGGESTION_TOKENS = 1024;
const RETRY_COMPOSER_SUGGESTION_TOKENS = 2048;
const COMPOSER_SUGGESTION_TIMEOUT_MS = 20_000;
const COMPOSER_SUGGESTION_SYSTEM_PROMPT = [
  "Suggest one concrete next user message for a coding assistant.",
  "Use the latest user's language and base it only on the conversation turn.",
  "Name concrete files, commands, or checks only when they appear in the context.",
  "Prefer the assistant's last question or stated next step.",
  "Write two short sentences: first the concrete next action, then how to verify it with a test, command, or observable result.",
  "Keep both sentences concise; never reply with a bare acknowledgement such as 'Ок', 'Хорошо', 'Да' or 'Продолжай'.",
  "Avoid generic requests to check project status, structure, or suggest next steps; name a concrete action from the turn.",
  "Return only the message text, with no quotes, labels, markdown, or explanation.",
].join("\n");
const GENERIC_ACKNOWLEDGEMENT =
  /^(?:ок(?:ей)?|хорошо|да|ага|угу|ладно|понял[а]?|спасибо|продолжай|давай|погнали|согласен|согласна|ok(?:ay)?|yes|yeah|sure|thanks|thank you|continue|go on|got it|alright|fine|great)$/iu;
const GENERIC_ACKNOWLEDGEMENT_WITH_CONTINUE =
  /^(?:ок(?:ей)?|хорошо|ладно|да|ok(?:ay)?|alright|fine|sure)[\s,.!…-]+(?:продолжай|давай|погнали|continue|go on)$/iu;
const GENERIC_STATUS_HINT =
  /^(?:(?:проверь|проверьте|посмотри|оцени|изучи).*?(?:статус|прогресс|состояние|структур[а-яё]*).*?(?:предложи|предложите|подскажи|подскажите).*?(?:шаг|шаги|план)|(?:check|review|inspect).*?(?:status|progress|state|structure).*?(?:suggest|propose).*?(?:next\s+steps?|plan))[\s,.!…-]*$/iu;

export async function generateComposerSuggestion(
  workspace: WorkspaceRef,
  options: GenerateComposerSuggestionOptions,
  deps: OneShotModelDeps,
): Promise<ComposerSuggestionResult | null> {
  const context = options.context.trim().slice(0, MAX_COMPOSER_SUGGESTION_CONTEXT);
  if (!context || options.signal?.aborted) {
    return null;
  }

  let maxTokens = MAX_COMPOSER_SUGGESTION_TOKENS;
  let correction: SuggestionCorrection | undefined;
  let usage: OneShotModelUsage | undefined;
  for (let attempt = 0; attempt < MAX_COMPOSER_SUGGESTION_ATTEMPTS; attempt += 1) {
    if (options.signal?.aborted) return null;
    const result = await runOneShotModelPrompt(
      workspace,
      {
        systemPrompt: COMPOSER_SUGGESTION_SYSTEM_PROMPT,
        prompt: buildComposerSuggestionPrompt(context, options.language, correction),
        ...(options.model ? { model: options.model } : {}),
        maxTokens,
        timeoutMs: COMPOSER_SUGGESTION_TIMEOUT_MS,
        ...(options.signal ? { signal: options.signal } : {}),
      },
      deps,
    );
    if (!result) return null;
    usage = addUsage(usage, result.usage);
    if (options.signal?.aborted) return null;
    if (result.stopReason === "error" || result.errorMessage) {
      console.warn(
        `[composer-suggestion] model error provider=${options.model?.provider ?? "default"} model=${options.model?.modelId ?? "default"}: ${result.errorMessage ?? "unknown"}`,
      );
      return null;
    }
    const text = normalizeComposerSuggestion(result.text);
    if (text && !isLowValueSuggestion(text)) {
      return { text, ...(usage ? { usage } : {}) };
    }
    if (attempt + 1 >= MAX_COMPOSER_SUGGESTION_ATTEMPTS) {
      console.info(
        `[composer-suggestion] rejected provider=${options.model?.provider ?? "default"} model=${options.model?.modelId ?? "default"} reason=${text ? "generic" : result.stopReason === "length" ? "truncated" : "empty"} text=${JSON.stringify(text ?? "")}`,
      );
      return null;
    }
    if (!text || result.stopReason === "length") {
      maxTokens = RETRY_COMPOSER_SUGGESTION_TOKENS;
    }
    correction = text ? { kind: "generic", text } : { kind: "empty" };
  }
  return null;
}

function buildComposerSuggestionPrompt(
  context: string,
  language: "en" | "ru" | undefined,
  correction: SuggestionCorrection | undefined,
): string {
  const languageLine =
    language === "ru"
      ? "Write in Russian."
      : language === "en"
        ? "Write in English."
        : "Write in the same language as the latest user message.";
  const lines = [
    "Suggest the next user message for this turn in two short sentences: action and verification.",
    languageLine,
    "",
    "<conversation_turn>",
    context,
    "</conversation_turn>",
  ];
  if (correction) {
    lines.push(
      "",
      correction.kind === "generic"
        ? `The previous suggestion ${JSON.stringify(correction.text)} was too generic. Return one concrete next user message in two short sentences: the next action, then how to verify it.`
        : "The previous attempt returned no usable message. Return one concrete next user message in two short sentences: the next action, then how to verify it.",
    );
  }
  return lines.join("\n");
}

function isLowValueSuggestion(text: string): boolean {
  const bare = text.replace(/^[\s"'`«».,!?…~-]+|[\s"'`«».,!?…~-]+$/g, "").trim();
  if (!bare || bare.length < MIN_COMPOSER_SUGGESTION_LENGTH) return true;
  return (
    GENERIC_ACKNOWLEDGEMENT.test(bare) ||
    GENERIC_ACKNOWLEDGEMENT_WITH_CONTINUE.test(bare) ||
    GENERIC_STATUS_HINT.test(bare)
  );
}

function addUsage(
  current: OneShotModelUsage | undefined,
  next: OneShotModelUsage | undefined,
): OneShotModelUsage | undefined {
  if (!next) return current;
  if (!current) return next;
  return {
    input: current.input + next.input,
    output: current.output + next.output,
    cacheRead: current.cacheRead + next.cacheRead,
    cacheWrite: current.cacheWrite + next.cacheWrite,
    total: current.total + next.total,
  };
}

function normalizeComposerSuggestion(raw: string): string | null {
  let normalized = raw.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  normalized = normalized.replace(/^(?:suggestion|next(?:\s+step|\s+message)?|prompt)\s*:\s*/i, "");
  normalized = normalized.replace(/^[-*•]\s+/, "").replace(/^\d+[.)]\s+/, "");
  normalized = stripWrappingQuotes(normalized);
  normalized = normalized.replace(/^`+|`+$/g, "").trim();
  if (!normalized) return null;
  if (normalized.length > MAX_COMPOSER_SUGGESTION_LENGTH) {
    normalized = `${normalized.slice(0, MAX_COMPOSER_SUGGESTION_LENGTH - 3).trimEnd()}...`;
  }
  return normalized || null;
}

function stripWrappingQuotes(value: string): string {
  let current = value.trim();
  while (current.length >= 2) {
    const first = current[0];
    const last = current[current.length - 1];
    if (
      (first === '"' && last === '"') ||
      (first === "'" && last === "'") ||
      (first === "`" && last === "`")
    ) {
      current = current.slice(1, -1).trim();
      continue;
    }
    break;
  }
  return current;
}
