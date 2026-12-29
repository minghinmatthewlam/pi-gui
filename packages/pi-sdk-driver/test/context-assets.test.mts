import assert from "node:assert/strict";
import test from "node:test";
import { isOmissionNotice } from "../dist/context-assets.js";
import { withLocalContextBudget } from "../dist/local-context-budget.js";

const large = "historical file contents\n".repeat(500);
const image = { type: "image", mimeType: "image/png", data: "x".repeat(6000) };
const system = {
  role: "system",
  toolsAdded: [{ name: "tool_search", description: "Load tools", parameters: { type: "object" } }],
};
const call = (id: string, name = "write") => ({
  role: "assistant",
  content: [
    {
      type: "toolCall",
      id,
      name,
      arguments:
        name === "edit"
          ? { path: "a.ts", edits: [{ oldText: large, newText: large }] }
          : { path: "a.ts", content: large },
    },
  ],
});
const result = (id: string, isError = false, images = false) => ({
  role: "toolResult",
  toolCallId: id,
  toolName: "write",
  isError,
  content: images
    ? [{ type: "text", text: "historical capture" }, image]
    : [{ type: "text", text: "Done" }],
});
const model = {
  api: "openai-completions",
  baseUrl: "http://127.0.0.1:1235/v1",
  contextWindow: 32768,
  maxTokens: 4096,
};
async function project(
  messages: unknown[],
  local = true,
  contextWindow = model.contextWindow,
): Promise<unknown[]> {
  let received: unknown[] = [];
  const stream = ((_model: unknown, context: { messages: unknown[] }) => {
    received = context.messages;
    return {};
  }) as never;
  await withLocalContextBudget(stream)(
    { ...model, contextWindow, baseUrl: local ? model.baseUrl : "https://example.com" } as never,
    { messages } as never,
    {},
  );
  return received;
}

await test("only old successful write/edit/shell strings shrink; pending, failed, latest two and other tools stay intact", async () => {
  const messages = [
    system,
    call("old-edit", "edit"),
    result("old-edit"),
    call("old-write"),
    result("old-write"),
    call("old-shell", "bash"),
    result("old-shell"),
    call("failure"),
    result("failure", true),
    call("other", "custom"),
    result("other"),
    call("recent-1"),
    result("recent-1"),
    call("recent-2"),
    result("recent-2"),
    call("pending"),
  ];
  // A long shell command is historical argument payload too; its original stays in the branch.
  const shellCall = messages[5] as unknown as {
    content: { arguments: Record<string, unknown> }[];
  };
  shellCall.content[0]!.arguments = {
    command: "node -e " + JSON.stringify("x".repeat(3000)),
  };
  const original = structuredClone(messages);
  const projected = await project(messages);
  assert.ok(JSON.stringify(projected).length < JSON.stringify(messages).length - 20000);
  assert.match(JSON.stringify(projected[1]), /transcript_output.*arguments/);
  assert.match(JSON.stringify(projected[1]), /\/edits\/0\/newText/);
  assert.match(JSON.stringify(projected[3]), /old-write/);
  assert.match(JSON.stringify(projected[5]), /old-shell.*\/command/);
  for (const index of [7, 9, 11, 13, 15]) assert.deepEqual(projected[index], messages[index]);
  assert.deepEqual(messages, original);
  // Both small and large cloud windows get the same bounded projection as local windows.
  assert.ok(
    JSON.stringify(await project(messages, false)).length < JSON.stringify(messages).length,
  );
  assert.ok(
    JSON.stringify(await project(messages, false, 200_000)).length <
      JSON.stringify(messages).length,
  );
  assert.deepEqual(await project(projected, false, 1_000_000), projected);
});

await test("temporary verification helper writes keep their arguments so rewrites do not copy an omission notice", async () => {
  const messages = [
    system,
    { role: "user", content: [{ type: "text", text: "task" }] },
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "tmp-write",
          name: "write",
          arguments: { path: ".tmp-check.mjs", content: large },
        },
      ],
    },
    result("tmp-write"),
    call("source-write"),
    result("source-write"),
    { role: "user", content: [{ type: "text", text: "next task" }] },
  ];
  const original = structuredClone(messages);
  const projected = (await project(messages)) as {
    content: { arguments: { content: string } }[];
  }[];
  assert.equal(projected[2]!.content[0]!.arguments.content, large);
  assert.equal(isOmissionNotice(projected[4]!.content[0]!.arguments.content), true);
  assert.deepEqual(messages, original);
});

await test("old result images have recovery notices while newest two image results and user images stay exact", async () => {
  // The newest-two rule is the legacy boundary; the anchored mode compacts everything before the
  // last user message, which is covered by its own test below.
  const previous = process.env.PI_GUI_STABLE_PROJECTION;
  process.env.PI_GUI_STABLE_PROJECTION = "0";
  try {
    const messages = [
      system,
      result("image-old", false, true),
      result("text-only"),
      result("image-recent-1", false, true),
      result("more-text"),
      result("image-recent-2", false, true),
      { role: "user", content: [image] },
    ];
    const original = structuredClone(messages);
    const projected = await project(messages);
    assert.doesNotMatch(JSON.stringify(projected[1]), /"type":"image"/);
    assert.match(JSON.stringify(projected[1]), /image-old.*source.*image.*imageIndex/);
    for (const index of [3, 5, 6]) assert.deepEqual(projected[index], messages[index]);
    assert.deepEqual(messages, original);
    assert.deepEqual(await project(messages.slice(1)), messages.slice(1));
  } finally {
    if (previous === undefined) delete process.env.PI_GUI_STABLE_PROJECTION;
    else process.env.PI_GUI_STABLE_PROJECTION = previous;
  }
});

await test("the omission notice is recognized only as a whole argument: projected and copied notices yes, quoted notices and code no", async () => {
  const projected = (await project([
    system,
    call("old-write"),
    result("old-write"),
    call("recent-1"),
    result("recent-1"),
    call("recent-2"),
    result("recent-2"),
  ])) as { content: { arguments: { content: unknown } }[] }[];
  const notice = projected[1].content[0].arguments.content;
  assert.equal(typeof notice, "string");
  assert.equal(isOmissionNotice(notice), true);
  assert.equal(isOmissionNotice(`${notice}\n`), true);
  // Copied from a session where the model wrote the notice into a new file with an invented ID.
  assert.equal(
    isOmissionNotice(
      '[Historical data omitted from this request. Recover with transcript_output({"id":"call_2e36bddcfbe047a1a6c97d2d","source":"arguments","field":"/content","offset":0}); load it with tool_search first.]',
    ),
    true,
  );
  assert.equal(isOmissionNotice(`export const notice = ${JSON.stringify(notice)};`), false);
  assert.equal(isOmissionNotice(`${notice}\nexport const x = 1;`), false);
  assert.equal(isOmissionNotice(large), false);
  assert.equal(isOmissionNotice(undefined), false);
});

await test("stable projection compacts earlier runs only, so the prefix survives new results", async () => {
  const previous = process.env.PI_GUI_STABLE_PROJECTION;
  process.env.PI_GUI_STABLE_PROJECTION = "1";
  try {
    const messages = [
      system,
      { role: "user", content: [{ type: "text", text: "first task" }] },
      call("old-write"),
      result("old-write"),
      { role: "user", content: [{ type: "text", text: "second task" }] },
      call("current-write"),
      result("current-write"),
    ];
    type WriteCall = { arguments: { content: unknown } };
    const projected = (await project(messages)) as { content: WriteCall[] }[];
    assert.equal(isOmissionNotice(projected[2]!.content[0]!.arguments.content), true);
    assert.equal(projected[5]!.content[0]!.arguments.content, large);

    // Appending this run's results must not rewrite anything before them.
    const appended = [...messages, result("current-write-2")];
    const after = (await project(appended)) as { content: WriteCall[] }[];
    assert.deepEqual(after.slice(0, messages.length), projected.slice(0, messages.length));
  } finally {
    if (previous === undefined) delete process.env.PI_GUI_STABLE_PROJECTION;
    else process.env.PI_GUI_STABLE_PROJECTION = previous;
  }
});
