import assert from "node:assert/strict";
import test from "node:test";
import { strataRecoveryExtension } from "../dist/local-autonomy.js";
import { limitRepeatedLocalTools } from "../dist/local-only.js";

async function hooks(factory: typeof strataRecoveryExtension) {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  await factory({
    on(name: string, handler: unknown) {
      handlers.set(name, handler as never);
    },
    appendEntry() {},
  } as never);
  return handlers;
}
const ctx = { model: { provider: "strata", baseUrl: "http://127.0.0.1:8080/v1" } };

await test("varied cargo builds share the verification budget until a real change", async () => {
  const h = await hooks(limitRepeatedLocalTools);
  for (let i = 0; i < 3; i++) {
    const command = `cargo build --package app${i}`;
    assert.equal(
      await h.get("tool_call")!({ toolName: "powershell", input: { command } }, ctx),
      undefined,
    );
    await h.get("tool_result")!(
      {
        toolName: "powershell",
        input: { command },
        isError: true,
        content: [{ type: "text", text: `error[E0${i}]: compile failed` }],
      },
      ctx,
    );
  }
  const blocked = (await h.get("tool_call")!(
    { toolName: "powershell", input: { command: "cargo check" } },
    ctx,
  )) as { block?: boolean } | undefined;
  assert.equal(blocked?.block, true);
  await h.get("tool_result")!({ toolName: "edit", isError: false, content: [] }, ctx);
  assert.equal(
    await h.get("tool_call")!({ toolName: "powershell", input: { command: "cargo check" } }, ctx),
    undefined,
  );
});
await test("same shell failure is bounded across changed commands and successful reads, with other tools available", async () => {
  const h = await hooks(limitRepeatedLocalTools);
  const context = { ui: { notify() {} } };
  for (let i = 0; i < 3; i++) {
    await h.get("tool_result")!(
      {
        toolName: "bash",
        isError: true,
        content: [
          { type: "text", text: "WSL has no installed distributions. Run wsl.exe --install." },
        ],
      },
      context,
    );
    await h.get("tool_result")!(
      { toolName: "read", isError: false, content: [{ type: "text", text: `file ${i}` }] },
      context,
    );
  }
  await h.get("tool_result")!({ toolName: "write", isError: false, content: [] }, context);
  const blocked = await h.get("tool_call")!(
    { toolName: "bash", input: { command: "different command" } },
    context,
  );
  assert.equal((blocked as { block?: boolean })?.block, true);
  assert.equal(
    await h.get("tool_call")!(
      { toolName: "powershell", input: { command: "Get-ChildItem" } },
      context,
    ),
    undefined,
  );
  const blocked1 = await h.get("tool_call")!(
    { toolName: "bash", input: { command: "blocked-0" } },
    context,
  );
  const blocked2 = await h.get("tool_call")!(
    { toolName: "bash", input: { command: "blocked-1" } },
    context,
  );
  const blocked3 = await h.get("tool_call")!(
    { toolName: "bash", input: { command: "blocked-2" } },
    context,
  );
  const blocked4 = await h.get("tool_call")!(
    { toolName: "bash", input: { command: "blocked-3" } },
    context,
  );
  assert.equal((blocked1 as { terminate?: boolean })?.terminate, undefined);
  assert.equal((blocked2 as { terminate?: boolean })?.terminate, undefined);
  assert.equal((blocked3 as { terminate?: boolean })?.terminate, undefined);
  assert.equal((blocked4 as { terminate?: boolean })?.terminate, true);
  await h.get("before_agent_start")!({}, context);
  assert.equal(
    await h.get("tool_call")!(
      { toolName: "bash", input: { command: "retry after user continuation" } },
      context,
    ),
    undefined,
  );
  for (let i = 0; i < 3; i++)
    await h.get("tool_result")!(
      { toolName: "bash", isError: true, content: [{ type: "text", text: "Compilation failed" }] },
      context,
    );
  await h.get("tool_call")!({ toolName: "bash", input: { command: "blocked build" } }, context);
  await h.get("tool_result")!({ toolName: "edit", isError: false, content: [] }, context);
  assert.equal(
    await h.get("tool_call")!({ toolName: "bash", input: { command: "test after fix" } }, context),
    undefined,
  );
  for (let i = 0; i < 3; i++)
    await h.get("tool_result")!(
      { toolName: "bash", isError: true, content: [{ type: "text", text: "Compilation failed" }] },
      context,
    );
  const new1 = await h.get("tool_call")!(
    { toolName: "bash", input: { command: "new failure-0" } },
    context,
  );
  const new2 = await h.get("tool_call")!(
    { toolName: "bash", input: { command: "new failure-1" } },
    context,
  );
  const new3 = await h.get("tool_call")!(
    { toolName: "bash", input: { command: "new failure-2" } },
    context,
  );
  const new4 = await h.get("tool_call")!(
    { toolName: "bash", input: { command: "new failure-3" } },
    context,
  );
  const new5 = await h.get("tool_call")!(
    { toolName: "bash", input: { command: "new failure-4" } },
    context,
  );
  assert.equal((new1 as { terminate?: boolean })?.terminate, undefined);
  assert.equal((new2 as { terminate?: boolean })?.terminate, undefined);
  assert.equal((new3 as { terminate?: boolean })?.terminate, undefined);
  assert.equal((new4 as { terminate?: boolean })?.terminate, undefined);
  assert.equal((new5 as { terminate?: boolean })?.terminate, true);
});
await test("known Strata failures enter native retry, but stop and unknown errors are preserved", async () => {
  const h = await hooks(strataRecoveryExtension);
  const event = {
    message: {
      role: "assistant",
      provider: "strata",
      stopReason: "error",
      errorMessage: "The engine stopped unexpectedly (exit code -15); the next request restarts it",
    },
  };
  for (let i = 0; i < 3; i++)
    assert.match(JSON.stringify(await h.get("message_end")!(event, ctx)), /server error/i);
  assert.equal(await h.get("message_end")!(event, ctx), undefined);
  assert.equal(
    await h.get("message_end")!({ message: { ...event.message, stopReason: "aborted" } }, ctx),
    undefined,
  );
  assert.equal(
    await h.get("message_end")!(
      { message: { ...event.message, errorMessage: "invalid API key" } },
      ctx,
    ),
    undefined,
  );
});
await test("one empty Strata final can retry without replaying a tool call", async () => {
  const h = await hooks(strataRecoveryExtension);
  const event = {
    message: {
      role: "assistant",
      provider: "strata",
      stopReason: "stop",
      content: [{ type: "thinking", thinking: "done" }],
    },
  };
  assert.match(JSON.stringify(await h.get("message_end")!(event, ctx)), /server error/i);
  assert.doesNotMatch(JSON.stringify(await h.get("message_end")!(event, ctx)), /server error/i);
  assert.equal(
    await h.get("message_end")!(
      { message: { ...event.message, content: [{ type: "toolCall", id: "one", name: "write" }] } },
      ctx,
    ),
    undefined,
  );
});
await test("long useful tool runs are allowed while repeated output without progress stops", async () => {
  const h = await hooks(limitRepeatedLocalTools);
  const progress = {
    abort() {
      throw new Error("Useful work must not be aborted");
    },
  };
  for (let i = 0; i < 200; i++) {
    assert.equal(
      await h.get("tool_call")!({ toolName: "read", input: { path: `source-${i}.ts` } }, progress),
      undefined,
    );
    await h.get("tool_result")!(
      {
        toolName: "read",
        isError: false,
        content: [{ type: "text", text: `export const value${i}=1` }],
      },
      progress,
    );
  }
  let stopped = false;
  const stalled = { ui: { notify() {} } };
  for (let i = 0; i < 40 && !stopped; i++) {
    await h.get("tool_result")!(
      { toolName: "bash", isError: true, content: [{ type: "text", text: "same failure" }] },
      stalled,
    );
    const result = await h.get("tool_call")!(
      { toolName: "bash", input: { command: `retry-${i}` } },
      stalled,
    );
    if ((result as { terminate?: boolean })?.terminate) stopped = true;
  }
  assert.equal(stopped, true);
});

await test("the same successful result blocks after four repetitions with a next-action hint", async () => {
  const h = await hooks(limitRepeatedLocalTools);
  const ctx = { ui: { notify() {} } };
  for (let i = 0; i < 3; i++) {
    h.get("tool_result")!(
      {
        toolName: "bash",
        isError: false,
        content: [{ type: "text", text: "ART_COUNT=0 ART_EMPTY_CONFIRMED" }],
      },
      ctx,
    );
    assert.equal(
      h.get("tool_call")!({ toolName: "bash", input: { command: `ls-art-${i}` } }, ctx),
      undefined,
    );
  }
  h.get("tool_result")!(
    {
      toolName: "bash",
      isError: false,
      content: [{ type: "text", text: "ART_COUNT=0 ART_EMPTY_CONFIRMED" }],
    },
    ctx,
  );
  const blocked = h.get("tool_call")!(
    { toolName: "bash", input: { command: "ls-art-4" } },
    ctx,
  ) as {
    block?: boolean;
    reason?: string;
  };
  assert.equal(blocked.block, true);
  assert.match(blocked.reason, /already come back 3 times/);
  assert.match(blocked.reason, /next concrete action/);
});

await test("three identical assistant turns warn and block the repeated tool call", async () => {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const sent: { message: { customType?: string; display?: boolean }; options?: unknown }[] = [];
  await limitRepeatedLocalTools({
    on(name: string, handler: unknown) {
      handlers.set(name, handler as never);
    },
    appendEntry() {},
    sendMessage(message: unknown, options?: unknown) {
      sent.push({ message: message as { customType?: string; display?: boolean }, options });
    },
  } as never);
  const ctx = {
    model: { provider: "strata", baseUrl: "http://127.0.0.1:8080/v1" },
    ui: { notify() {} },
  };
  const turn = {
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "В `art/` нужно проверить scaffold-страницы" },
        { type: "toolCall", name: "bash", arguments: { command: "ls art" } },
      ],
    },
  };
  handlers.get("turn_end")!(turn, ctx);
  handlers.get("turn_end")!(turn, ctx);
  assert.equal(sent.length, 0);
  handlers.get("turn_end")!(turn, ctx);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.message.customType, "pi-gui.loop-warning");
  assert.equal(sent[0]?.message.display, false);
  assert.deepEqual(sent[0]?.options, { deliverAs: "steer" });
  const blocked = handlers.get("tool_call")!(
    { toolName: "bash", input: { command: "ls art" } },
    ctx,
  ) as { block?: boolean; terminate?: boolean; reason?: string };
  assert.equal(blocked.block, true);
  assert.match(blocked.reason, /exact bash call three turns in a row/i);
  // A different call to the same tool is still allowed, and a changed turn clears the sticky block.
  assert.equal(
    handlers.get("tool_call")!({ toolName: "bash", input: { command: "git status" } }, ctx),
    undefined,
  );
  handlers.get("turn_end")!(
    { message: { role: "assistant", content: [{ type: "text", text: "Now creating the art" }] } },
    ctx,
  );
  assert.equal(
    handlers.get("tool_call")!({ toolName: "bash", input: { command: "ls art" } }, ctx),
    undefined,
  );
});

await test("re-reading already seen content is bounded while new reads run long (R10 dither)", async () => {
  const h = await hooks(limitRepeatedLocalTools);
  const context = { ui: { notify() {} } };
  // Genuine research: 200 distinct reads must never be stopped.
  for (let i = 0; i < 200; i++) {
    await h.get("tool_result")!(
      {
        toolName: "read",
        isError: false,
        content: [{ type: "text", text: `export const value${i}=1 // unique module body` }],
      },
      context,
    );
    assert.equal(
      await h.get("tool_call")!({ toolName: "read", input: { path: `m-${i}.ts` } }, context),
      undefined,
    );
  }
  // Dither like the live R10 run: overlapping windows of one already-read
  // region — every result differs from the previous one (no stall) and each
  // command is unique (no identical-call block), but every result is a
  // substring of the content this turn already delivered.
  const base =
    "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma";
  await h.get("tool_result")!(
    { toolName: "bash", isError: false, content: [{ type: "text", text: base }] },
    context,
  );
  // 25 unique sliding windows: every output lies inside the already-seen base
  // (contained -> counts as re-reading), yet no two results are identical and
  // no command repeats, so neither the stall nor the identical-call guard fires.
  for (let i = 0; i < 25; i++) {
    const windowText = base.slice(i * 2, i * 2 + 44);
    await h.get("tool_result")!(
      { toolName: "bash", isError: false, content: [{ type: "text", text: windowText }] },
      context,
    );
    const allowed = await h.get("tool_call")!(
      { toolName: "bash", input: { command: `Get-Content src/cli.js -Skip ${73 + i} -First 2` } },
      context,
    );
    if (i < 24) assert.equal(allowed, undefined);
  }
  // The 25th re-read armed the guard; three blocked calls end the turn.
  // The loop above may already have produced a block; count from here and require
  // the unified three-block stop within a few calls.
  let terminated = false;
  for (let i = 0; i < 5 && !terminated; i++) {
    const result = await h.get("tool_call")!(
      { toolName: "bash", input: { command: `Get-Content src/cli.js -Skip ${98 + i} -First 2` } },
      context,
    );
    assert.equal((result as { block?: boolean })?.block, true);
    terminated = Boolean((result as { terminate?: boolean })?.terminate);
  }
  assert.equal(terminated, true);
  // A workspace mutation resets the history on the next turn.
  await h.get("before_agent_start")!({}, context);
  assert.equal(
    await h.get("tool_call")!({ toolName: "bash", input: { command: "fresh" } }, context),
    undefined,
  );
});
