/**
 * Measures Strata's conversation cache on an OpenAI-compatible endpoint.
 *
 * The rule this probe exists for: reuse is per conversation checkpoint, not per token
 * prefix. A prompt that continues the parked conversation reuses all but its last few
 * tokens; a prompt that diverges anywhere (edited last message, edited middle message,
 * different system prompt) reuses nothing, even when 99% of the tokens are shared.
 *
 * Usage (the endpoint is reached from the host, not from the Pi sandbox):
 *   node scripts/agent-eval/perf/prompt-cache.mjs
 *   PI_STRATA_BASE_URL=http://127.0.0.1:47831/v1 PI_STRATA_MODEL=qwen4-... node scripts/agent-eval/perf/prompt-cache.mjs
 *
 * The engine's own log carries the authoritative numbers ("prompt N tokens = M reused");
 * this probe records what a client can observe: cached_tokens, TTFT and total time.
 */
const baseUrl = process.env.PI_STRATA_BASE_URL ?? "http://127.0.0.1:47831/v1";

const filler = (chars, tag) => {
  const line = `Line %i (${tag}): notes kept stable so the cache can be measured. `;
  let text = "";
  let index = 0;
  while (text.length < chars) text += line.replace("%i", String(++index));
  return text.slice(0, chars);
};

async function listModel() {
  if (process.env.PI_STRATA_MODEL) return process.env.PI_STRATA_MODEL;
  const response = await fetch(`${baseUrl}/models`);
  if (!response.ok) throw new Error(`Model list failed: ${response.status}`);
  const body = await response.json();
  const [first] = body?.data ?? [];
  if (!first?.id) throw new Error("The endpoint reports no model.");
  return first.id;
}

async function probe(label, model, messages) {
  const started = performance.now();
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0,
      max_tokens: 16,
      stream: true,
      stream_options: { include_usage: true },
    }),
  });
  if (!response.ok) throw new Error(`${label}: ${response.status} ${await response.text()}`);
  let firstAt = 0;
  let usage = null;
  let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") continue;
      let parsed;
      try {
        parsed = JSON.parse(payload);
      } catch {
        continue;
      }
      if (parsed.usage) usage = parsed.usage;
      const delta = parsed.choices?.[0]?.delta ?? {};
      if ((delta.content || delta.reasoning_content) && !firstAt) firstAt = performance.now();
    }
  }
  return {
    label,
    promptTokens: usage?.prompt_tokens ?? null,
    cachedTokens: usage?.prompt_tokens_details?.cached_tokens ?? null,
    ttftMs: firstAt ? Math.round(firstAt - started) : null,
    totalMs: Math.round(performance.now() - started),
  };
}

const model = await listModel();
const system = "You are a terse assistant.\n" + filler(6000, "sys");
const history = [
  { role: "user", content: filler(3000, "u1") },
  { role: "assistant", content: filler(2500, "a1") },
  { role: "user", content: filler(3000, "u2") },
  { role: "assistant", content: filler(2500, "a2") },
];
const conversation = (question) => [
  { role: "system", content: system },
  ...history,
  { role: "user", content: question },
];
const withEditedHistory = (index, text) => {
  const messages = conversation("Reply OK.");
  messages[index + 1] = { role: messages[index + 1].role, content: text };
  return messages;
};

const rows = [];
rows.push(await probe("new conversation", model, conversation("Reply OK.")));
rows.push(await probe("exact repeat", model, conversation("Reply OK.")));
rows.push(
  await probe("continue (append a turn)", model, [
    ...conversation("Reply OK."),
    { role: "assistant", content: "OK" },
    { role: "user", content: "Reply OK again." },
  ]),
);
rows.push(await probe("edited last user message", model, conversation("Reply DONE.")));
rows.push(await probe("edited middle message", model, withEditedHistory(2, filler(3000, "u2b"))));
rows.push(
  await probe("changed system prompt", model, [
    { role: "system", content: "You are a helpful assistant.\n" + filler(6000, "sys") },
    ...history,
    { role: "user", content: "Reply OK." },
  ]),
);

console.log(JSON.stringify({ baseUrl, model, rows }, null, 2));
