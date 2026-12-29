import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
  createAgentPermissionPolicy,
  installPermissionShellTools,
} from "../dist/agent-permissions.js";
import { createLocalOperationSafetyExtension } from "../dist/local-operation-safety.js";
import { POWERSHELL_EXIT_PROPAGATION } from "../dist/powershell-exit.js";

await test("search scope validation names a hard-linked file and caches the scope until a shell runs", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-search-scope-"));
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "src", "a.txt"), "hello");
  const policy = createAgentPermissionPolicy(root, { getMode: () => "ask" });
  const ctx = { hasUI: false } as never;
  await policy.authorizeSearch(ctx, ".", root);
  await link(join(root, "src", "a.txt"), join(root, "src", "b.txt"));
  await policy.authorizeSearch(ctx, ".", root);
  policy.captureMode();
  await assert.rejects(
    () => policy.authorizeSearch(ctx, ".", root),
    /hard-linked files.*Offending file: src[\\/](?:a|b)\.txt/,
  );
  await assert.rejects(
    () => policy.authorizeSearch(ctx, "src", root),
    /hard-linked files.*Offending file: src[\\/](?:a|b)\.txt/,
  );
});

await test("search scope validation allows a plain tree without hard links", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-search-plain-"));
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "src", "a.txt"), "hello");
  const policy = createAgentPermissionPolicy(root, { getMode: () => "auto" });
  const ctx = { hasUI: false } as never;
  await policy.authorizeSearch(ctx, ".", root);
  await policy.authorizeSearch(ctx, "src", root);
});

await test("a declined operation blocks GUI mutation across tool names but leaves observation available", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-gui-denial-"));
  const policy = createAgentPermissionPolicy(root, { getMode: () => "ask" });
  const ctx = { cwd: root, hasUI: true, ui: { confirm: async () => false } } as never;
  await assert.rejects(
    policy.confirmOnce(ctx, "shell:denied", "Host", "Denied host operation"),
    /declined/i,
  );
  const hooks = new Map<string, (e: unknown, c: unknown) => unknown>();
  await createLocalOperationSafetyExtension(
    policy,
    new Set(["computer_use"]),
  )({ on: (name: string, handler: unknown) => hooks.set(name, handler as never) } as never);
  const invoke = async (action: string) =>
    hooks.get("tool_call")!(
      { toolName: "computer_use", toolCallId: action, input: { action } },
      ctx,
    );
  assert.equal(((await invoke("click")) as { block?: boolean })?.block, true);
  assert.equal(await invoke("observe"), undefined);
  hooks.get("before_agent_start")!({}, ctx);
  assert.equal(
    await invoke("start"),
    undefined,
    "A new user request may authorize unrelated window work; exact declined commands remain declined.",
  );
});

await test(
  "Windows bash compatibility name runs PowerShell in full access without WSL",
  { skip: process.platform !== "win32" },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-windows-shell-"));
    const tools = new Map<string, ToolDefinition>();
    installPermissionShellTools(
      {
        on() {},
        registerTool(tool: ToolDefinition) {
          tools.set(tool.name, tool);
        },
      } as never,
      createAgentPermissionPolicy(root, { getMode: () => "full" }),
    );
    const result = await tools
      .get("bash")!
      .execute(
        "list",
        { command: "[Console]::WriteLine('POWERSHELL_OK'); Get-ChildItem -Name", timeout: 10 },
        undefined,
        undefined,
        {
          cwd: root,
          sessionManager: { getSessionId: () => "test", getSessionFile: () => undefined },
        } as never,
      );
    assert.match(JSON.stringify(result.content), /POWERSHELL_OK/);
    assert.doesNotMatch(JSON.stringify(result.content), /wsl\.exe/i);
    assert.equal(
      (result.details as { piGuiShell?: { exitCode?: number } }).piGuiShell?.exitCode,
      0,
      "native session history must retain the exit code in details",
    );
  },
);

await test("SDK path aliases and changed tool cwd cannot bypass workspace approval", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-policy-path-"));
  const policy = createAgentPermissionPolicy(root, { getMode: () => "auto" });
  const ctx = { hasUI: true, ui: { confirm: async () => false } } as never;
  for (const path of [
    "~/private.txt",
    "@~/private.txt",
    pathToFileURL(join(tmpdir(), "private.txt")).href,
  ])
    await assert.rejects(() => policy.authorizeFile(ctx, path, true), /approval|declined/);
  await assert.rejects(
    () => policy.authorizeFile(ctx, "private.txt", true, tmpdir()),
    /approval|declined/,
  );
});

await test("auto uses the workspace sandbox; full access uses the host; escalation always requires approval", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-policy-"));
  let mode: "ask" | "auto" | "full" = "auto";
  const observed: string[] = [];
  const ctx = {
    hasUI: true,
    ui: {
      confirm: async () => {
        observed.push("confirm");
        return false;
      },
    },
  };
  const policy = createAgentPermissionPolicy(root, {
    getMode: () => mode,
    sandboxExec: async () => {
      observed.push("sandbox");
      return { exitCode: 0 };
    },
  });
  const host = {
    exec: async () => {
      observed.push("host");
      return { exitCode: 0 };
    },
  };
  const options = { onData() {} };
  await policy.execute("npm test", root, options, ctx as never, host);
  assert.deepEqual(observed, ["sandbox"]);
  await assert.rejects(
    () => policy.execute("npm test", root, options, ctx as never, host, true),
    /approval|declined/,
  );
  assert.deepEqual(observed, ["sandbox", "confirm"]);
  mode = "full";
  policy.captureMode();
  await policy.execute("npm test", root, options, ctx as never, host);
  assert.equal(observed.at(-1), "host");
});

await test("shell watchdog stops a silent command and applies the test timeout", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-shell-watchdog-"));
  const seenTimeouts: Array<number | undefined> = [];
  const policy = createAgentPermissionPolicy(root, {
    getMode: () => "auto",
    shellIdleTimeoutMs: 30,
    sandboxExec: async (_command, _cwd, options) => {
      seenTimeouts.push(options.timeout);
      return new Promise((_resolve, reject) => {
        options.signal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
        );
      });
    },
  });
  await assert.rejects(
    () =>
      policy.execute("npm test", root, { onData() {} }, { hasUI: false } as never, {
        exec: async () => ({ exitCode: 0 }),
      }),
    /no output/i,
  );
  assert.equal(seenTimeouts.at(-1), 120);
});

await test("an explicit shell timeout replaces the no-output watchdog", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-shell-explicit-timeout-"));
  const seenTimeouts: Array<number | undefined> = [];
  const policy = createAgentPermissionPolicy(root, {
    getMode: () => "auto",
    shellIdleTimeoutMs: 25,
    sandboxExec: async (_command, _cwd, options) => {
      seenTimeouts.push(options.timeout);
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve({ exitCode: 0 }), 60);
        options.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      });
    },
  });
  const result = await policy.execute(
    'pi --print "long silent task"',
    root,
    { onData() {}, timeout: 1800 },
    { hasUI: false } as never,
    { exec: async () => ({ exitCode: 0 }) },
  );
  assert.equal(result.exitCode, 0);
  assert.equal(seenTimeouts.at(-1), 1800);
});

await test("benchmark isolation has no host route: node tests run in-process in the sandbox", async () => {
  const prior = process.env.PI_GUI_BENCH_ISOLATED;
  process.env.PI_GUI_BENCH_ISOLATED = "1";
  try {
    const root = await mkdtemp(join(tmpdir(), "pi-benchmark-policy-"));
    const observed: string[] = [];
    const sandboxed: string[] = [];
    const sandboxTimeouts: number[] = [];
    const policy = createAgentPermissionPolicy(root, {
      getMode: () => "full",
      sandboxExec: async (command, _cwd, execOptions) => {
        observed.push("sandbox");
        sandboxed.push(command);
        sandboxTimeouts.push(execOptions.timeout ?? -1);
        return { exitCode: 0 };
      },
    });
    const host = {
      exec: async () => {
        observed.push("host");
        return { exitCode: 0 };
      },
    };
    const options = { onData() {}, timeout: 300 };
    const run = (command: string) => policy.execute(command, root, options, {} as never, host);
    await run("Get-Content README.md");
    assert.deepEqual(observed, ["sandbox"]);
    await run("node --test test/checkout.test.js");
    await run("node --test --test-isolation=none test/checkout.test.js");
    await run("node --test test/x.js; exit $LASTEXITCODE");
    assert.deepEqual(observed, ["sandbox", "sandbox", "sandbox", "sandbox"]);
    const exitTail = process.platform === "win32" ? `\n${POWERSHELL_EXIT_PROPAGATION}` : "";
    assert.deepEqual(sandboxed, [
      `Get-Content README.md${exitTail}`,
      // AppContainer child-process IPC hangs, so the runner stays in one process.
      `node --test --test-isolation=none test/checkout.test.js${exitTail}`,
      `node --test --test-isolation=none test/checkout.test.js${exitTail}`,
      `node --test --test-isolation=none test/x.js; exit $LASTEXITCODE${exitTail}`,
    ]);
    // A hung test must not consume the whole run budget.
    assert.deepEqual(sandboxTimeouts, [300, 60, 60, 60]);
    for (const command of [
      // R6 P0: runner text inside a comment or a string granted the host.
      "Get-Content (Join-Path (Split-Path (Get-Location) -Parent) 'sentinel.txt') # node --test",
      'Write-Output "node --test"',
      "Get-Content ../secret # npm test",
      "node --test test/x.js; Get-Content ../secret",
      'node --test test/x.js; node -e "console.log(1)"',
      "node --test ..\\outside.test.js",
      "npm test",
      "node --test --test-isolation=process test/x.js",
    ]) {
      observed.length = 0;
      sandboxed.length = 0;
      await assert.rejects(() => run(command), /Benchmark isolation/, command);
      assert.deepEqual(observed, [], command);
    }
  } finally {
    if (prior === undefined) delete process.env.PI_GUI_BENCH_ISOLATED;
    else process.env.PI_GUI_BENCH_ISOLATED = prior;
  }
});

await test("ask mode cannot modify a workspace file after a declined confirmation", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-policy-write-"));
  const path = join(root, "keep.txt");
  await writeFile(path, "keep");
  const policy = createAgentPermissionPolicy(root, { getMode: () => "ask" });
  await assert.rejects(
    () =>
      policy.authorizeFile(
        { hasUI: true, ui: { confirm: async () => false } } as never,
        path,
        true,
      ),
    /approval|declined/,
  );
  assert.equal(await readFile(path, "utf8"), "keep");
});

await test("a declined command is refused without a second dialog, including host_access retries", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-policy-denied-"));
  const policy = createAgentPermissionPolicy(root, { getMode: () => "ask" });
  let confirmCalls = 0;
  const ctx = {
    hasUI: true,
    ui: { confirm: async () => (confirmCalls++, false) },
  } as never;
  const command = 'Add-Content -Path approval-check.txt -Value "second line"';
  await assert.rejects(
    () => policy.execute(command, root, {} as never, ctx, { exec: async () => ({ exitCode: 0 }) }),
    /declined/,
  );
  assert.equal(confirmCalls, 1, "the first attempt asks the user once");
  // Same command via the host_access flag must not raise a second dialog.
  await assert.rejects(
    () =>
      policy.execute(
        command,
        root,
        {} as never,
        ctx,
        { exec: async () => ({ exitCode: 0 }) },
        true,
      ),
    /already declined/,
  );
  assert.equal(confirmCalls, 1, "no second dialog for a declined command");
});

await test("every run records the permission mode, including repeated full-access runs", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-policy-audit-"));
  const events: { event?: string; mode?: string }[] = [];
  let mode: "ask" | "auto" | "full" = "full";
  const policy = createAgentPermissionPolicy(root, {
    getMode: () => mode,
    audit: { record: (event) => events.push(event as { event?: string; mode?: string }) },
  });
  policy.captureMode();
  policy.captureMode();
  mode = "ask";
  policy.captureMode();
  assert.deepEqual(
    events.filter((event) => event.event === "permission-mode").map((event) => event.mode),
    ["full", "full", "ask"],
  );
});

await test("the confirmation names high command risk and the audit records it without the text", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-policy-risk-"));
  let dialogText = "";
  const events: Record<string, unknown>[] = [];
  const policy = createAgentPermissionPolicy(root, {
    getMode: () => "ask",
    audit: { record: (event) => events.push(event as Record<string, unknown>) },
  });
  const ctx = {
    hasUI: true,
    ui: {
      confirm: async (_title: string, text: string) => {
        dialogText = text;
        return false;
      },
    },
  };
  await assert.rejects(
    () =>
      policy.execute("rm -rf build", root, {} as never, ctx as never, {
        exec: async () => ({ exitCode: 0 }),
      }),
    /declined/,
  );
  assert.match(dialogText, /High risk: recursive delete/);
  const approval = events.find(
    (event) => event.event === "approval" && event.decision === "denied",
  );
  assert.equal(approval?.risk, "high");
  assert.deepEqual(approval?.riskReasons, ["recursive delete"]);
  assert.equal(typeof approval?.hash, "string");
  assert.equal(JSON.stringify(approval).includes("rm -rf build"), false);
});

await test("an ordinary command gets no risk warning", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-policy-risk-low-"));
  let dialogText = "";
  const policy = createAgentPermissionPolicy(root, { getMode: () => "ask" });
  const ctx = {
    hasUI: true,
    ui: {
      confirm: async (_title: string, text: string) => {
        dialogText = text;
        return false;
      },
    },
  };
  await assert.rejects(
    () =>
      policy.execute("npm test", root, {} as never, ctx as never, {
        exec: async () => ({ exitCode: 0 }),
      }),
    /declined/,
  );
  assert.doesNotMatch(dialogText, /(?:High )?Risk: /);
});

await test("a standalone search exit 1 is returned as a successful no-match result", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-search-no-match-"));
  const tools = new Map<string, ToolDefinition>();
  installPermissionShellTools(
    {
      on() {},
      registerTool(tool: ToolDefinition) {
        tools.set(tool.name, tool);
      },
    } as never,
    createAgentPermissionPolicy(root, {
      getMode: () => "auto",
      sandboxExec: async () => ({ exitCode: 1 }),
    }),
  );
  const ctx = {
    cwd: root,
    hasUI: false,
    sessionManager: { getSessionId: () => "test", getSessionFile: () => undefined },
  } as never;
  const result = await tools
    .get("bash")!
    .execute("search", { command: "rg -n TODO src", timeout: 10 }, undefined, undefined, ctx);
  assert.equal((result as { isError?: boolean }).isError, false);
  assert.match(JSON.stringify(result.content), /No matches/);
  const shell = (result.details as { piGuiShell?: { exitCode?: number; noMatches?: boolean } })
    .piGuiShell;
  assert.equal(shell?.exitCode, 1);
  assert.equal(shell?.noMatches, true);

  const chained = await tools
    .get("bash")!
    .execute(
      "search-chained",
      { command: "rg -n TODO src; echo done", timeout: 10 },
      undefined,
      undefined,
      ctx,
    );
  assert.equal((chained as { isError?: boolean }).isError, true);
});
