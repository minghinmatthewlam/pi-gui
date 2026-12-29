import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface ScriptedChatMessage {
  readonly role: string;
  readonly content: string;
  readonly imageCount?: number;
}

export interface ScriptedChatRequest {
  readonly messages: readonly ScriptedChatMessage[];
  readonly toolNames: readonly string[];
  /** The model id the client sent, when present. */
  readonly model?: string;
  /** The effort level the agent sent as `reasoning_effort`, when it sent one. */
  readonly reasoningEffort?: string;
}

/** One model reply: plain text, or a single tool call that pi runs before asking again. */
export type ScriptedReply =
  | { readonly text: string }
  | { readonly tool: string; readonly args: Readonly<Record<string, unknown>> };

export interface ScriptedOpenAiServer {
  readonly baseUrl: string;
  readonly requests: readonly ScriptedChatRequest[];
  readonly close: () => Promise<void>;
}

/**
 * An OpenAI-compatible chat endpoint whose replies a test scripts from the request, so a
 * real pi agent loop runs real tools without a provider login.
 */
export async function startScriptedOpenAiServer(
  reply: (request: ScriptedChatRequest) => ScriptedReply | Promise<ScriptedReply>,
  lmStudioModels?: readonly string[],
  modelCatalog: readonly Readonly<Record<string, unknown>>[] = [],
  host = "127.0.0.1",
): Promise<ScriptedOpenAiServer> {
  const requests: ScriptedChatRequest[] = [];
  let calls = 0;
  const server = createServer((request, response) => {
    if (request.url === "/api/v0/models" && lmStudioModels) {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ data: lmStudioModels.map((id) => ({ id, type: "llm" })) }));
      return;
    }
    if (request.method === "GET" && request.url === "/v1/models") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ data: modelCatalog }));
      return;
    }
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on("end", () => {
      let payload: {
        messages?: { role: string; content: unknown }[];
        tools?: { function?: { name?: string } }[];
        model?: unknown;
        reasoning_effort?: unknown;
      };
      try {
        payload = JSON.parse(body) as typeof payload;
        if (
          !payload ||
          !Array.isArray(payload.messages) ||
          (payload.tools !== undefined && !Array.isArray(payload.tools))
        )
          throw new Error("Invalid request");
      } catch {
        response.writeHead(400, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "Invalid chat request" }));
        return;
      }
      const scripted: ScriptedChatRequest = {
        messages: (payload.messages ?? []).map((message) => ({
          role: message.role,
          content: contentText(message.content),
          ...(Array.isArray(message.content) &&
          message.content.some(
            (part: unknown) =>
              !!part && typeof part === "object" && "type" in part && part.type === "image_url",
          )
            ? {
                imageCount: message.content.filter(
                  (part: unknown) =>
                    !!part &&
                    typeof part === "object" &&
                    "type" in part &&
                    part.type === "image_url",
                ).length,
              }
            : {}),
        })),
        toolNames: (payload.tools ?? []).flatMap((tool) =>
          tool.function?.name ? [tool.function.name] : [],
        ),
        ...(typeof payload.model === "string" ? { model: payload.model } : {}),
        ...(typeof payload.reasoning_effort === "string"
          ? { reasoningEffort: payload.reasoning_effort }
          : {}),
      };
      requests.push(scripted);
      Promise.resolve()
        .then(() => reply(scripted))
        .then((next) => {
          response.writeHead(200, { "Content-Type": "text/event-stream" });
          const chunk = (delta: unknown, finishReason: string | null) =>
            response.write(
              `data: ${JSON.stringify({
                id: "scripted",
                object: "chat.completion.chunk",
                model: "scripted",
                choices: [{ index: 0, delta, finish_reason: finishReason }],
              })}\n\n`,
            );
          if ("tool" in next) {
            calls += 1;
            chunk(
              {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: `scripted-call-${calls}`,
                    type: "function",
                    function: { name: next.tool, arguments: JSON.stringify(next.args) },
                  },
                ],
              },
              null,
            );
            chunk({}, "tool_calls");
          } else {
            chunk({ role: "assistant", content: next.text }, null);
            chunk({}, "stop");
          }
          response.end("data: [DONE]\n\n");
        })
        .catch((error: unknown) => {
          response.writeHead(500, { "Content-Type": "text/plain" });
          response.end(error instanceof Error ? error.message : String(error));
        });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return {
    baseUrl: `http://${host}:${(server.address() as AddressInfo).port}/v1`,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part: unknown) => {
        const text = typeof part === "object" && part ? (part as { text?: unknown }).text : "";
        return typeof text === "string" ? text : "";
      })
      .join("");
  }
  return "";
}
