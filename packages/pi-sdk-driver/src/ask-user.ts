import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";

const MAX_QUESTION_LENGTH = 500;
const MAX_OPTION_LENGTH = 200;
const MAX_OPTIONS = 8;
/** Card action labels are capped by the card parser; the full question stays in `title`. */
const MAX_ACTION_LABEL_LENGTH = 80;
const MAX_SELECTED_LENGTH = 2_000;
type PendingQuestion = {
  readonly key: string;
  readonly question: string;
  readonly options: readonly string[];
};

/**
 * Lets the model ask the user a question with clickable answers. The question is drawn as an
 * interactive card in the chat (`pi-gui.card` with a `question` action); each answer the user
 * picks or types is sent back as their next message, so the model receives it as a user turn.
 *
 * After a question is shown the run pauses: the tool result terminates the current batch and
 * every later tool call is blocked until the user's answer arrives as the next user message.
 * The model cannot edit files or call other tools while a question is waiting.
 *
 * Only one question may be pending at a time. A model that needs several answers asks the next
 * one after the user replies, so the user answers questions one at a time instead of facing a
 * column of cards asked in the same turn.
 */
export const askUserExtension: ExtensionFactory = (pi) => {
  let questionPending = false;
  let pendingQuestion: PendingQuestion | undefined;
  const resetQuestion = () => {
    questionPending = false;
    pendingQuestion = undefined;
  };
  const PENDING_REASON =
    "A question is waiting for the user's answer. Do not run tools or change files until the user replies; end your turn and wait.";
  // Records the user's reply once, whichever path delivered it: an idle prompt arrives through
  // `input` and then `before_agent_start`; a reply that reaches a streaming run as steer/followUp
  // arrives through `input` only, so clearing there keeps the pause from sticking. Extension-
  // originated input is not a user answer.
  const recordAnswer = (text: string) => {
    const pending = pendingQuestion;
    questionPending = false;
    pendingQuestion = undefined;
    if (!pending) return;
    const selected = text.trim();
    if (selected) pi.appendEntry("pi-gui.card", questionCard(pending, selected));
  };
  pi.on("before_agent_start", (event) => {
    if (event.messageType !== "user") return;
    recordAnswer(event.prompt);
  });
  pi.on("input", (event) => {
    if (event.source === "extension") return;
    recordAnswer(event.text);
  });
  pi.on("session_start", resetQuestion);
  pi.on("session_shutdown", resetQuestion);
  pi.on("tool_call", (event) => {
    if (!questionPending || event.toolName === "ask_user") return undefined;
    return { block: true, terminate: true, reason: PENDING_REASON };
  });
  pi.registerTool({
    name: "ask_user",
    executionMode: "sequential",
    label: "Ask user",
    description:
      "Ask one question with clickable options; the answer arrives as the next user message. One question at a time, only for a decision or missing information you cannot proceed without. End your turn and wait.",
    parameters: {
      type: "object",
      properties: {
        question: {
          type: "string",
          minLength: 1,
          maxLength: MAX_QUESTION_LENGTH,
          description: "Question shown to the user",
        },
        options: {
          type: "array",
          minItems: 1,
          maxItems: MAX_OPTIONS,
          items: { type: "string", minLength: 1, maxLength: MAX_OPTION_LENGTH },
          description: "Answer options; free text is also allowed",
        },
      },
      required: ["question", "options"],
    },
    async execute(_id, params, _signal, _update, _ctx) {
      const question = validateQuestion(params);
      const options = validateOptions(params);
      if (questionPending) {
        return {
          content: [
            {
              type: "text",
              text: "A question is already waiting for the user. Questions are shown one at a time: end your turn and ask this one after the user answers.",
            },
          ],
          details: undefined,
          terminate: true,
        };
      }
      questionPending = true;
      const key = `ask-${createHash("sha256").update(question).digest("hex").slice(0, 16)}`;
      pendingQuestion = { key, question, options };
      pi.appendEntry("pi-gui.card", questionCard(pendingQuestion));
      return {
        content: [
          {
            type: "text",
            text: "The question is shown to the user as an interactive card. Their answer will arrive as their next message. End your turn and wait for it.",
          },
        ],
        details: undefined,
        terminate: true,
      };
    },
  });
};

interface AskUserParams {
  readonly question?: unknown;
  readonly options?: unknown;
}

function validateQuestion(params: AskUserParams): string {
  const question = typeof params.question === "string" ? params.question.trim() : "";
  if (!question) throw new Error("ask_user needs a non-empty question.");
  if (question.length > MAX_QUESTION_LENGTH)
    throw new Error(`The question must be at most ${MAX_QUESTION_LENGTH} characters.`);
  return question;
}

function questionCard(pending: PendingQuestion, selected?: string) {
  const answer = selected?.trim().slice(0, MAX_SELECTED_LENGTH);
  return {
    // A stable key per question: if the model re-asks the same question, the card updates
    // in place instead of stacking a duplicate row.
    key: pending.key,
    title: pending.question,
    tone: "neutral",
    rows: [],
    actions: [{ type: "question", label: actionLabel(pending.question), options: pending.options }],
    ...(answer ? { selected: answer } : {}),
  };
}

/** The action label, shortened to what a card action accepts; a long question keeps its title. */
function actionLabel(question: string): string {
  if (question.length <= MAX_ACTION_LABEL_LENGTH) return question;
  const head = Array.from(question)
    .slice(0, MAX_ACTION_LABEL_LENGTH - 1)
    .join("");
  return `${head.trimEnd()}…`;
}

function validateOptions(params: AskUserParams): readonly string[] {
  const raw = params.options;
  if (!Array.isArray(raw) || raw.length === 0)
    throw new Error("ask_user needs at least one answer option.");
  if (raw.length > MAX_OPTIONS) throw new Error(`ask_user accepts at most ${MAX_OPTIONS} options.`);
  return raw.map((option, index) => {
    const text = typeof option === "string" ? option.trim() : "";
    if (!text) throw new Error(`Option ${index + 1} must be a non-empty string.`);
    if (text.length > MAX_OPTION_LENGTH)
      throw new Error(`Option ${index + 1} must be at most ${MAX_OPTION_LENGTH} characters.`);
    return text;
  });
}
