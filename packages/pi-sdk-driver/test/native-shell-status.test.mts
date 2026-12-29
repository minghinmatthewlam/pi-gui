import assert from "node:assert/strict";
import test from "node:test";
import { createPowerShellTool } from "@earendil-works/pi-coding-agent";

await test(
  "installed PowerShell tool preserves native exit codes and diagnostic output",
  { skip: process.platform !== "win32" },
  async () => {
    const tool = createPowerShellTool(process.cwd());
    const warning = await tool.execute("warning", {
      command: "Write-Warning 'warning with error word'; exit 0",
      timeout: 10,
    });
    assert.notEqual(warning.isError, true);
    assert.equal((warning.structuredContent as { exit_code?: number }).exit_code, 0);
    const failed = await tool.execute("failed", {
      command: "node -e 'process.exit(7)'; exit $LASTEXITCODE",
      timeout: 10,
    });
    assert.equal(failed.isError, true);
    assert.equal((failed.structuredContent as { exit_code?: number }).exit_code, 7);
    const parser = await tool.execute("parser", {
      command: "@{ Content-Type = 'application/json' }",
      timeout: 10,
    });
    assert.equal(parser.isError, true);
    assert.match(
      JSON.stringify(parser.content),
      /ParserError|MissingEqualsInHashLiteral|Unexpected token/,
    );
  },
);
