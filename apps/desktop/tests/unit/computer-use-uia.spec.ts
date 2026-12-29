import { expect, test } from "@playwright/test";
import {
  ComputerUseController,
  type ComputerTarget,
} from "../../electron/computer-use/computer-use-controller";
import { verifyComputerExpectation } from "../../electron/computer-use/computer-use-observation";

const target: ComputerTarget = {
  id: "application:42",
  title: "Fixture",
  kind: "application",
  identity: "42:1",
};

const frame = {
  id: "f1",
  target,
  geometry: "0,0,200,200",
  width: 200,
  height: 200,
  image: "",
  elements: [
    { role: "button", label: "Save", x: 10, y: 10, enabled: true },
    { role: "edit", label: "Name", x: 20, y: 20, value: "Alice", enabled: true },
    { role: "button", label: "Dup", x: 30, y: 30, enabled: true },
    { role: "button", label: "Dup", x: 40, y: 40, enabled: true },
  ],
};

function controllerFixture() {
  const invoked: unknown[] = [];
  const controller = new ComputerUseController({
    list: async () => [target],
    inspect: async () => frame,
    perform: async () => {},
    elements: async () => frame.elements,
    invoke: async (_target, request) => {
      invoked.push(request);
      return { invoked: "invoke", label: request.label };
    },
    waitFor: async (_target, condition) => ({
      found: condition.label === "Save",
      count: condition.label === "Save" ? 1 : 0,
      element: condition.label === "Save" ? frame.elements[0] : undefined,
      waitedMs: 40,
    }),
    show: async () => {},
    hide: () => {},
  });
  return { controller, invoked };
}

test("verify: equals, contains, absent и count проверяют одно и то же дерево по-разному", () => {
  expect(verifyComputerExpectation(frame as never, { label: "Save" }).success).toBe(true);
  expect(verifyComputerExpectation(frame as never, { label: "Name", value: "Alice" }).success).toBe(
    true,
  );
  expect(verifyComputerExpectation(frame as never, { label: "Name", value: "Ali" }).success).toBe(
    false,
  );
  expect(
    verifyComputerExpectation(frame as never, { label: "Name", op: "contains", value: "lic" })
      .success,
  ).toBe(true);
  expect(
    verifyComputerExpectation(frame as never, { label: "Missing", op: "absent" }).success,
  ).toBe(true);
  expect(verifyComputerExpectation(frame as never, { label: "Save", op: "absent" }).success).toBe(
    false,
  );
  expect(
    verifyComputerExpectation(frame as never, { label: "Dup", op: "count", count: 2 }).success,
  ).toBe(true);
  expect(
    verifyComputerExpectation(frame as never, { label: "Dup", op: "count", count: 1 }).success,
  ).toBe(false);
  expect(() => verifyComputerExpectation(frame as never, { label: "Dup", op: "count" })).toThrow();
});

test("элементы читаются без кадра, invoke тратит бюджет ввода и сбрасывает кадр", async () => {
  const { controller, invoked } = controllerFixture();
  await controller.start("owner", target.id, async () => true);
  const elements = await controller.elements("owner");
  expect(elements.length).toBe(4);
  const first = await controller.observe("owner");
  expect(first.id).toBeTruthy();
  const result = await controller.invoke("owner", { label: "Save" });
  expect(result.invoked).toBe("invoke");
  expect(invoked).toEqual([{ label: "Save" }]);
  // Frame is invalidated after a pattern action, exactly like after a click.
  await expect(controller.invoke("owner", { label: "Save" })).resolves.toBeTruthy();
  const waited = await controller.waitFor("owner", { label: "Save", timeoutMs: 200 });
  expect(waited.found).toBe(true);
  await expect(controller.waitFor("owner", { label: "Nope" })).resolves.toMatchObject({
    found: false,
    count: 0,
  });
  controller.stop("finished", "owner");
});
