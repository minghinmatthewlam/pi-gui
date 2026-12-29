import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { isLoopbackModel } from "./local-only.js";

export interface LocalRamGuardOptions {
  readonly limitGiB: (modelId: string) => number | undefined;
  readonly sample: () => {
    readonly processBytes?: number;
    readonly availableBytes: number;
    readonly totalBytes: number;
  };
}

type StreamFunction = AgentSession["agent"]["streamFunction"];

const GIB = 1024 ** 3;
const inFlight = new Map<string, number>();
const reloading = new Set<string>();

export function recoveryWindow(context: number, maxTokens: number): number | undefined {
  const next = Math.max(4096, maxTokens * 2, Math.floor(context / 2));
  return next < context ? next : undefined;
}

type LoadConfig = {
  context_length: number;
  parallel?: number;
  eval_batch_size?: number;
  flash_attention?: boolean;
  offload_kv_cache_to_gpu?: boolean;
  num_experts?: number;
};
type Catalog = {
  models: { key: string; loaded_instances: { id: string; config: LoadConfig }[] }[];
};

export function withLocalRamGuard(
  stream: StreamFunction,
  guard: LocalRamGuardOptions,
  status: (text: string) => void,
  applyWindow: (contextWindow: number) => void,
  onThinking?: (active: boolean) => void,
): StreamFunction {
  let lastRecovery: string | undefined;

  return async (model, context, options) => {
    if (model.provider !== "lmstudio" || !isLoopbackModel(model))
      return stream(model, context, options);
    const endpoint = new URL(model.baseUrl).origin;
    const limit = guard.limitGiB(model.id);
    if (limit === undefined && !reloading.has(endpoint)) {
      inFlight.set(endpoint, (inFlight.get(endpoint) ?? 0) + 1);
      const done = () => {
        const remaining = (inFlight.get(endpoint) ?? 1) - 1;
        if (remaining) inFlight.set(endpoint, remaining);
        else inFlight.delete(endpoint);
      };
      try {
        const answer = await stream(model, context, options);
        void answer.result().then(done, done);
        return answer;
      } catch (error) {
        done();
        throw error;
      }
    }
    const output = createAssistantMessageEventStream();
    const parent = options?.signal;
    const turn = `${model.id}:${[...context.messages].reverse().find((message) => message.role === "user")?.timestamp ?? 0}`;
    const check = () => {
      if (limit === undefined) return;
      const sample = guard.sample();
      if (sample.processBytes !== undefined && sample.processBytes >= limit * GIB) {
        return `llama-server.exe reached ${limit} GiB`;
      }
      if (
        sample.totalBytes > 0 &&
        sample.availableBytes <= Math.max(GIB, sample.totalBytes * 0.05)
      ) {
        return "Available system RAM is critically low";
      }
    };
    const request = async <T>(path: string, body?: object): Promise<T> => {
      const timeout = AbortSignal.timeout(body ? 60_000 : 5000);
      const response = await fetch(new URL(path, endpoint), {
        method: body ? "POST" : "GET",
        headers: {
          ...(body ? { "Content-Type": "application/json" } : {}),
          ...(options?.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: parent ? AbortSignal.any([parent, timeout]) : timeout,
      });
      if (!response.ok) throw new Error(`LM Studio ${path} returned HTTP ${response.status}`);
      return (await response.json()) as T;
    };
    const generate = async (current: typeof model) => {
      const stop = new AbortController();
      const preflight = check();
      if (preflight) return { exceeded: preflight } as const;
      let exceeded: string | undefined;
      const timer = setInterval(() => {
        exceeded ??= check();
        if (exceeded) stop.abort();
      }, 1000);
      try {
        const source = await stream(current, context, {
          ...options,
          signal: parent ? AbortSignal.any([parent, stop.signal]) : stop.signal,
          maxTokens: Math.min(options?.maxTokens ?? current.maxTokens, current.maxTokens),
        });
        for await (const event of source) {
          if (event.type === "thinking_start") onThinking?.(true);
          if (event.type === "thinking_end") onThinking?.(false);
        }
        const result = await source.result();
        return { result, exceeded };
      } finally {
        clearInterval(timer);
        onThinking?.(false);
      }
    };
    const publish = (result: AssistantMessage) => {
      // Keep interrupted output private, including any incomplete tool calls.
      output.push({ type: "start", partial: { ...result, content: [] } });
      for (const [contentIndex, part] of result.content.entries()) {
        if (part.type === "text" && part.text) {
          output.push({ type: "text_delta", contentIndex, delta: part.text, partial: result });
        }
      }
      output.end(result);
    };

    const run = async () => {
      if (reloading.has(endpoint))
        throw new Error("LM Studio is recovering from a RAM limit in another Pi request.");
      inFlight.set(endpoint, (inFlight.get(endpoint) ?? 0) + 1);
      try {
        const first = await generate(model);
        parent?.throwIfAborted();
        if (!first.exceeded) {
          if (first.result) publish(first.result);
          return;
        }

        status(`${first.exceeded}. Generation paused.`);
        if (inFlight.get(endpoint) !== 1) throw new Error("another Pi request is using LM Studio");
        reloading.add(endpoint);
        const catalog = await request<Catalog>("/api/v1/models");
        const instances = catalog.models.flatMap((entry) =>
          entry.loaded_instances.map((instance) => ({ ...instance, key: entry.key })),
        );
        const [instance] = instances;
        if (
          instances.length !== 1 ||
          !instance ||
          instance.id !== model.id ||
          (instance.config.parallel ?? 1) !== 1
        ) {
          throw new Error(
            "automatic unloading requires exactly one loaded instance of this model and parallelism set to 1",
          );
        }
        // Validate the recovery before unloading: an impossible recovery must not
        // leave LM Studio with no model loaded.
        const window = recoveryWindow(
          Math.min(instance.config.context_length, model.contextWindow),
          model.maxTokens,
        );
        if (lastRecovery === turn || window === undefined) {
          throw new Error(
            "the limit was reached again or there is no smaller usable context window",
          );
        }
        status("Unloading the model to free RAM…");
        await request("/api/v1/models/unload", { instance_id: instance.id });
        lastRecovery = turn;
        const enoughToLoad = () => {
          const sample = guard.sample();
          return (
            sample.availableBytes >= Math.max(2 * GIB, sample.totalBytes * 0.08, (limit ?? 0) * GIB)
          );
        };
        if (!enoughToLoad()) {
          // Process sampling is asynchronous. Give Windows one fresh sample after unload.
          await new Promise<void>((resolve) => setTimeout(resolve, 1100));
          if (!enoughToLoad()) {
            throw new Error("system RAM is still critically low after unloading");
          }
        }
        const { eval_batch_size, flash_attention, offload_kv_cache_to_gpu, num_experts } =
          instance.config;
        status(`Loading the model with a ${window.toLocaleString()}-token context…`);
        const loaded = await request<{ instance_id: string; load_config?: LoadConfig }>(
          "/api/v1/models/load",
          {
            model: instance.key,
            context_length: window,
            eval_batch_size,
            flash_attention,
            offload_kv_cache_to_gpu,
            num_experts,
            echo_load_config: true,
          },
        );
        if (loaded.instance_id !== model.id) {
          await request("/api/v1/models/unload", { instance_id: loaded.instance_id });
          throw new Error("LM Studio returned a different model instance ID");
        }
        const contextWindow = loaded.load_config?.context_length ?? window;
        applyWindow(contextWindow);
        // Refresh once; the native sampler delivers its result by the next tick.
        guard.sample();
        await new Promise<void>((resolve) => setTimeout(resolve, 1100));
        parent?.throwIfAborted();
        const pressureAfterLoad = check();
        if (pressureAfterLoad) {
          await request("/api/v1/models/unload", { instance_id: model.id });
          throw new Error(pressureAfterLoad);
        }
        status("Model reloaded. Repeating the interrupted request…");
        const second = await generate({ ...model, contextWindow });
        parent?.throwIfAborted();
        if (second.exceeded) {
          await request("/api/v1/models/unload", { instance_id: model.id });
          throw new Error(second.exceeded);
        }
        if (second.result) {
          if (second.result.stopReason !== "error")
            status("RAM recovery finished. Continuing this chat.");
          publish(second.result);
        }
      } finally {
        reloading.delete(endpoint);
        const remaining = (inFlight.get(endpoint) ?? 1) - 1;
        if (remaining) inFlight.set(endpoint, remaining);
        else inFlight.delete(endpoint);
      }
    };
    void run().catch((error: unknown) => {
      const reason = parent?.aborted ? "aborted" : "error";
      const message = error instanceof Error ? error.message : String(error);
      if (reason === "error") status(`RAM recovery paused: ${message}`);
      output.end({
        role: "assistant",
        content: [],
        api: model.api,
        model: model.id,
        provider: model.provider,
        timestamp: Date.now(),
        stopReason: reason,
        errorMessage: reason === "aborted" ? "Cancelled" : `RAM recovery paused: ${message}`,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      });
    });
    return output;
  };
}
