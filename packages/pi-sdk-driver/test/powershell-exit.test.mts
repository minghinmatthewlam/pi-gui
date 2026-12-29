import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
  createAgentPermissionPolicy,
  installPermissionShellTools,
} from "../dist/agent-permissions.js";

async function shellTool() {
  const root = await mkdtemp(join(tmpdir(), "pi-powershell-exit-"));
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
  const execute = (command: string) =>
    tools.get("powershell")!.execute("id", { command, timeout: 30 }, undefined, undefined, {
      cwd: root,
      sessionManager: { getSessionId: () => "test", getSessionFile: () => undefined },
    } as never);
  return { root, execute };
}

await test(
  "piped native failure keeps nonzero exit status",
  { skip: process.platform !== "win32" },
  async () => {
    const { execute } = await shellTool();
    const result = await execute(
      `node -e "process.exit(7)" 2>&1 | Select-Object -Last 1; Write-Output "BUILD_EXIT=$LASTEXITCODE"`,
    );
    assert.equal(result.isError, true);
    assert.equal((result.structuredContent as { exit_code?: number }).exit_code, 7);
    assert.equal(
      (result.details as { piGuiShell?: { exitCode?: number } }).piGuiShell?.exitCode,
      7,
    );
    assert.match(JSON.stringify(result.content), /Command exited with code 7/);
  },
);

await test(
  "piped stderr progress with exit 0 stays successful",
  { skip: process.platform !== "win32" },
  async () => {
    const { execute } = await shellTool();
    const result = await execute(
      `powershell -NoProfile -NonInteractive -Command "Write-Output ok; [Console]::Error.WriteLine('progress')" 2>&1 | Select-Object -Last 5`,
    );
    assert.notEqual(result.isError, true);
    assert.equal((result.structuredContent as { exit_code?: number }).exit_code, 0);
    assert.equal(
      (result.details as { piGuiShell?: { exitCode?: number } }).piGuiShell?.exitCode,
      0,
    );
    assert.match(JSON.stringify(result.content), /ok/);
  },
);

await test(
  "build script printing success then exiting 1 stays failed",
  { skip: process.platform !== "win32" },
  async () => {
    const { root, execute } = await shellTool();
    await mkdir(join(root, "scripts"), { recursive: true });
    await writeFile(
      join(root, "scripts", "Build-Demo.ps1"),
      'Write-Output "Folder : demo"\nWrite-Output "Built: 36 MB"\nexit 1\n',
    );
    const result = await execute(
      `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Build-Demo.ps1 2>&1 | Select-Object -Last 3; Write-Output "DONE"`,
    );
    assert.equal(result.isError, true);
    assert.equal((result.structuredContent as { exit_code?: number }).exit_code, 1);
    assert.match(JSON.stringify(result.content), /Built: 36 MB/);
    assert.match(JSON.stringify(result.content), /Command exited with code 1/);
  },
);
