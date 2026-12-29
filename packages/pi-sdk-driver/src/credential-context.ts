import type { AgentSessionRuntime } from "@earendil-works/pi-coding-agent";

type StreamFunction = AgentSessionRuntime["session"]["agent"]["streamFunction"];

const GITHUB_TOKEN = /\b(?:github_pat_[A-Za-z0-9_]{22,255}|gh[pousr]_[A-Za-z0-9]{20,255})\b/g;

export function redactGitHubTokens(text: string): string {
  return text.replace(GITHUB_TOKEN, "[REDACTED_GITHUB_TOKEN]");
}

/** Copy only changed JSON-like context nodes; leave image bytes and native history intact. */
function projectCredentials(value: unknown): unknown {
  if (typeof value === "string") return redactGitHubTokens(value);
  if (Array.isArray(value)) {
    const projected = value.map(projectCredentials);
    return projected.some((item, index) => item !== value[index]) ? projected : value;
  }
  if (!value || typeof value !== "object" || ("type" in value && value.type === "image"))
    return value;
  let changed = false;
  const projected = Object.entries(value).map(([key, item]) => {
    const next = projectCredentials(item);
    changed ||= next !== item;
    return [key, next];
  });
  return changed ? Object.fromEntries(projected) : value;
}

/** Pi uses this stream for ordinary turns and its own LLM compaction calls. */
export function withCredentialContext(stream: StreamFunction): StreamFunction {
  return (model, context, options) =>
    stream(model, projectCredentials(context) as typeof context, options);
}
