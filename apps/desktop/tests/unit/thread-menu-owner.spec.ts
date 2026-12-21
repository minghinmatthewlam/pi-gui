import { expect, test } from "@playwright/test";
import { createJiti } from "jiti";

const jiti = createJiti(__filename);

test("thread menu capabilities are bound to a target, registration and runtime generation", async () => {
  const { ThreadMenuOwner } = await jiti.import<
    typeof import("../../electron/extensions/thread-menu-owner")
  >("../../electron/extensions/thread-menu-owner.ts");
  const owner = new ThreadMenuOwner();
  const target = { workspaceId: "workspace-a", sessionId: "session-a" };
  const declaration = { id: "name", title: "Name thread", command: "name-ai" };
  const runtime = { target, generation: "one", threadMenuItems: [declaration] };
  owner.replaceRuntime(runtime);
  const [item] = owner.listItems(target);
  expect(item?.title).toBe("Name thread");
  expect(owner.resolveCommand(target, item!.id)).toBe("name-ai");
  expect(owner.resolveCommand({ ...target, sessionId: "another" }, item!.id)).toBeUndefined();
  owner.replaceRuntime(runtime);
  expect(owner.listItems(target)[0]?.id).toBe(item!.id);
  owner.replaceRuntime({ ...runtime, generation: "two" });
  expect(owner.resolveCommand(target, item!.id)).toBeUndefined();
  const next = owner.listItems(target)[0]!;
  expect(next.id).not.toBe(item!.id);
  owner.invalidateRuntime(target, "one");
  expect(owner.resolveCommand(target, next.id)).toBe("name-ai");
  owner.replaceRuntime({ ...runtime, generation: "two", threadMenuItems: [] });
  expect(owner.resolveCommand(target, next.id)).toBeUndefined();
});
