import type {
  RuntimeExtensionFlag,
  RuntimeExtensionRecord,
} from "@pi-gui/session-driver/runtime-types";

/**
 * Flags registered by the driver's hidden session factories
 * (local-tool-guidance, research-delegate). They exist only inside sessions,
 * so the workspace runtime snapshot never sees them from the resource loader —
 * the supervisor appends {@link localSessionFlagsRecord} to the snapshot
 * explicitly (R13/R14: the New thread flags selector reads that snapshot).
 * Keep the entries in sync with the registerFlag calls; a unit test asserts
 * the sync against the factories themselves.
 */
export const localSessionFlags: readonly RuntimeExtensionFlag[] = [
  {
    name: "clarify-first",
    type: "boolean",
    default: false,
    description:
      "Ask up to three approach-changing questions before non-trivial tasks (local sessions)",
  },
  {
    name: "research-delegate",
    type: "boolean",
    default: false,
    description: "Enable the read-only delegate_research subagent (local sessions)",
  },
  {
    name: "tdd-first",
    type: "boolean",
    default: false,
    description: "Write the failing test first for behavior changes (local sessions)",
  },
  {
    name: "adaptive-thinking",
    type: "boolean",
    default: false,
    description:
      "Automatically lower routine thinking and escalate after failures (general; off by default)",
  },
];

export const localSessionFlagsRecord: RuntimeExtensionRecord = {
  path: "<inline:pi-gui-session-flags>",
  displayName: "Pi session flags",
  description:
    "Opt-in behavior flags the local driver registers for new threads (clarify-first, research-delegate, tdd-first, adaptive-thinking).",
  enabled: true,
  sourceInfo: {
    path: "<inline:pi-gui-session-flags>",
    source: "builtin",
    scope: "temporary",
    origin: "top-level",
  },
  commands: [],
  tools: [],
  flags: localSessionFlags.map((flag) => flag.name),
  flagDetails: localSessionFlags,
  shortcuts: [],
  diagnostics: [],
};
