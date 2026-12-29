import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionSupervisor } from "../dist/session-supervisor.js";

type Factory = { readonly name?: string };

function extensionNames(options: {
  resourceLoaderOptions?: { extensionFactories?: Factory[]; noExtensions?: boolean };
}): string[] {
  return (options.resourceLoaderOptions?.extensionFactories ?? [])
    .map((entry) => entry.name)
    .filter((name): name is string => typeof name === "string");
}

function createOptions(
  supervisor: SessionSupervisor,
  workspacePath: string,
): { resourceLoaderOptions?: { extensionFactories?: Factory[]; noExtensions?: boolean } } {
  const call = supervisor as unknown as {
    baseCreateOptions: (
      workspace: { workspaceId: string; path: string; displayName: string },
      sessionManager: unknown,
      extensionFlagValues: unknown,
    ) => { resourceLoaderOptions?: { extensionFactories?: Factory[]; noExtensions?: boolean } };
  };
  return call.baseCreateOptions(
    { workspaceId: "ws-1", path: workspacePath, displayName: "ws-1" },
    {},
    undefined,
  );
}

await test("local-only wiring loads its guards and no pi add-ons", async () => {
  const previous = process.env.PI_GUI_LOCAL_ONLY;
  const agentDir = await mkdtemp(join(tmpdir(), "pi-local-only-extensions-"));
  try {
    process.env.PI_GUI_LOCAL_ONLY = "1";
    const local = new SessionSupervisor({ agentDir, catalogStorage: {} as never });
    const options = createOptions(local, agentDir);
    const names = extensionNames(options);
    assert.ok(names.includes("pi-gui-local-tool-search"));
    assert.ok(names.includes("pi-gui-local-tool-repeats"));
    assert.ok(!names.includes("mcp"), "MCP must not load in local-only mode");
    assert.ok(!names.includes("codemode"), "Code mode must not load in local-only mode");
    assert.ok(
      !names.includes("tool-search"),
      "pi's tool-search add-on must not load in local-only",
    );
    assert.equal(options.resourceLoaderOptions?.noExtensions, true);

    delete process.env.PI_GUI_LOCAL_ONLY;
    const full = new SessionSupervisor({ agentDir, catalogStorage: {} as never });
    const fullNames = extensionNames(createOptions(full, agentDir));
    for (const name of ["mcp", "codemode", "tool-search"]) {
      assert.ok(fullNames.includes(name), `${name} should load outside local-only mode`);
    }
  } finally {
    if (previous === undefined) delete process.env.PI_GUI_LOCAL_ONLY;
    else process.env.PI_GUI_LOCAL_ONLY = previous;
  }
});
