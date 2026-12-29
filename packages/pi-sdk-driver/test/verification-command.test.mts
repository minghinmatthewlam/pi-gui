import assert from "node:assert/strict";
import test from "node:test";
import {
  checkCommand,
  isCustomNodeCheck,
  isTemporaryVerificationPath,
  isVerificationCommand,
  normalizedVerificationCommand,
  runsTestCommand,
  runsVerificationCommand,
  shellChangesOnlyTemporaryArtifacts,
  withoutExitReportTail,
} from "../dist/verification-command.js";

await test("a leading cd or Set-Location does not invalidate a standalone check", () => {
  for (const command of [
    "cd D:\\Projects\\PIGUI; pnpm test:desktop-unit",
    'Set-Location "D:\\Projects\\PIGUI"; pnpm test:desktop-unit',
    "Push-Location D:\\Projects\\PIGUI; pnpm --filter @pi-gui/desktop typecheck",
  ]) {
    assert.equal(checkCommand(command), true, command);
    assert.equal(isVerificationCommand(command), true, command);
  }
  // A real compound command after the directory change is still rejected.
  assert.equal(checkCommand("cd D:\\Projects\\PIGUI; pnpm test; rm result.txt"), false);
  assert.equal(isVerificationCommand("cd D:\\Projects\\PIGUI; pnpm test; rm result.txt"), false);
  assert.equal(runsVerificationCommand("cd D:\\Projects\\PIGUI; pnpm test"), true);
  assert.equal(isVerificationCommand("Get-ChildItem -Recurse"), false);
});

await test("Playwright through pnpm exec or npx is a standalone verification command", () => {
  for (const command of [
    "pnpm exec playwright test -c apps/desktop/playwright.config.ts apps/desktop/tests/core/a.spec.ts",
    "pnpm --filter @pi-gui/desktop exec playwright test -c apps/desktop/playwright.config.ts apps/desktop/tests/core/a.spec.ts",
    "npx playwright test -c apps/desktop/playwright.config.ts apps/desktop/tests/core/a.spec.ts",
  ]) {
    assert.equal(isVerificationCommand(command), true, command);
    assert.equal(checkCommand(command), true, command);
  }
  assert.equal(
    isVerificationCommand(
      "pnpm exec playwright test -c apps/desktop/playwright.config.ts apps/desktop/tests/core/a.spec.ts && rm -rf out",
    ),
    false,
  );
});

await test("node --check and quoted CLI arguments are standalone verification commands", () => {
  assert.equal(isVerificationCommand("node --check src/app.js"), true);
  assert.equal(checkCommand("node --check src/app.js"), true);
  const quotedPipe =
    'node --test --test-isolation=none --test-name-pattern="symlink/junction|sibling-prefix|legitimate" test/server.test.js';
  assert.equal(isVerificationCommand(quotedPipe), true);
  assert.equal(checkCommand(quotedPipe), true);
  assert.equal(
    checkCommand(
      'node -e "const x = 1; console.log(x)"',
      "custom probe prints the response status",
    ),
    true,
  );
  assert.equal(isVerificationCommand("node --check src/app.js; echo done"), false);
  assert.equal(
    isVerificationCommand(
      'node --test --test-name-pattern="a|b" test/x.js | Select-Object -First 1',
    ),
    false,
  );
  assert.equal(runsTestCommand("node scratch/modal-test.mjs"), true);
  assert.equal(runsTestCommand("node modal.js"), false);
});

await test("colon exit report and exit-preserving temporary cleanup stay standalone", () => {
  const colon = 'node --test --test-isolation=none test/a.test.js; echo "exit: $LASTEXITCODE"';
  assert.equal(isVerificationCommand(colon), true);
  assert.equal(checkCommand(colon), true);
  assert.equal(withoutExitReportTail(colon), "node --test --test-isolation=none test/a.test.js");
  assert.equal(
    normalizedVerificationCommand(colon),
    normalizedVerificationCommand("node --test --test-isolation=none test/a.test.js"),
  );
  const cleanup =
    "node --test test/a.test.js; $code = $LASTEXITCODE; Remove-Item -LiteralPath (Join-Path $PWD.ProviderPath 'test-search.mjs') -ErrorAction SilentlyContinue; exit $code";
  assert.equal(isVerificationCommand(cleanup), true);
  assert.equal(checkCommand(cleanup), true);
  const custom =
    "node .tmp_verify.cjs; $code = $LASTEXITCODE; Remove-Item -LiteralPath (Join-Path $PWD.ProviderPath '.tmp_verify.cjs') -ErrorAction SilentlyContinue; exit $code";
  assert.equal(checkCommand(custom, "runtime diagnostics"), true);
  assert.equal(checkCommand(custom), false);
  assert.equal(
    isVerificationCommand(
      "node --test test/a.test.js; Remove-Item -LiteralPath '.tmp_verify.cjs' -ErrorAction SilentlyContinue",
    ),
    false,
  );
  assert.equal(
    isVerificationCommand(
      "node --test test/a.test.js; $code = $LASTEXITCODE; Remove-Item -LiteralPath src/app.js -ErrorAction SilentlyContinue; exit $code",
    ),
    false,
  );
});

await test("multiline quoted inline Node checks are standalone but unquoted multiline commands are not", () => {
  const multiline =
    "node -e \"\nimport('./src/cart.js').then(({ summarizeOrders }) => {\n  console.log('identical: true');\n});\n\"";
  assert.equal(checkCommand(multiline, "compares old and new summarizeOrders"), true);
  assert.equal(isCustomNodeCheck(multiline), true);
  assert.equal(runsTestCommand(multiline), false);
  assert.equal(isVerificationCommand("node --check src/app.js\nRemove-Item src/app.js"), false);
  assert.equal(
    checkCommand("node --check src/app.js\nRemove-Item src/app.js", "custom check"),
    false,
  );
  assert.equal(checkCommand("node --test test/a.js\nnode --test test/b.js"), false);
});

await test("smoke and scratch helper names and prefixed exit reports stay temporary", () => {
  for (const path of [
    "scratch_verify.mjs",
    "verify_summarizeOrders.mjs",
    "check_perf.mjs",
    "tests/search-smoke.js",
  ])
    assert.equal(isTemporaryVerificationPath(path), true, path);
  for (const path of [
    "scripts/verify-export.js",
    "tests/search.test.js",
    "src/verify.ts",
    "packages/app/scratch_verify.mjs",
  ])
    assert.equal(isTemporaryVerificationPath(path), false, path);
  const report = 'node --check src/app.js; echo "check exit: $LASTEXITCODE"';
  assert.equal(isVerificationCommand(report), true);
  assert.equal(checkCommand(report), true);
  assert.equal(withoutExitReportTail(report), "node --check src/app.js");
  assert.equal(
    normalizedVerificationCommand(report),
    normalizedVerificationCommand("node --check src/app.js"),
  );
  const nodeCleanup =
    "node -e \"import('node:fs/promises').then(fs => Promise.all([fs.rm('scratch-root',{recursive:true}),fs.rm('scratch-root-inside.txt',{force:true})]))\"";
  assert.equal(shellChangesOnlyTemporaryArtifacts(nodeCleanup), true);
  assert.equal(
    shellChangesOnlyTemporaryArtifacts(
      "node -e \"import('node:fs/promises').then(fs => fs.rm('src/app.js'))\"",
    ),
    false,
  );
  assert.equal(
    shellChangesOnlyTemporaryArtifacts(
      "node -e \"import('node:fs/promises').then(fs => fs.rm('scratch-root'))\"; Set-Content src/app.js x",
    ),
    false,
  );
});

await test("a single trailing exit-code report keeps a standalone check eligible", () => {
  const testCommand = "node --test --test-isolation=none test/cart.test.js test/csv.test.js";
  for (const tail of [
    '; "EXIT=$LASTEXITCODE"',
    '; echo "exit=$LASTEXITCODE"',
    '; Write-Output "TEST_EXIT=$LASTEXITCODE"',
    '; Write-Output "SYNTAX_EXIT=$?"',
    "; echo EXIT=$LASTEXITCODE",
  ]) {
    const command = `${testCommand}${tail}`;
    assert.equal(isVerificationCommand(command), true, command);
    assert.equal(checkCommand(command), true, command);
    assert.equal(withoutExitReportTail(command), testCommand, command);
    assert.equal(
      normalizedVerificationCommand(command),
      normalizedVerificationCommand(testCommand),
      command,
    );
  }
  assert.equal(
    checkCommand(
      'node scratch/test-pagination.mjs; echo "exit=$LASTEXITCODE"',
      "the pagination test asserts page reset and clamping",
    ),
    true,
  );
  // Only the diagnostic report may follow the check; mutations and extra commands stay invalid.
  for (const command of [
    "node --test test/a.js; echo '; EXIT=$LASTEXITCODE'",
    'node --test "case; EXIT=$LASTEXITCODE"',
  ])
    assert.equal(withoutExitReportTail(command), command, command);
  for (const command of [
    'node --test test/a.js; echo "EXIT=$LASTEXITCODE"; rm test/a.js',
    'node --test test/a.js; echo "EXIT=$LASTEXITCODE" && rm test/a.js',
    "node --test test/a.js; echo ok",
    'node --test test/a.js; echo "EXIT=$LASTEXITCODE" | Select-Object -Last 1',
  ])
    assert.equal(isVerificationCommand(command), false, command);
});

await test("npx package-pinned TypeScript and module inline checks are standalone", () => {
  for (const command of [
    "npx --yes -p typescript tsc --noEmit -p tsconfig.json",
    'npx -p typescript tsc --noEmit -p tsconfig.json; Write-Output "EXIT=$LASTEXITCODE"',
    "npx --yes --package=typescript tsc --noEmit",
  ]) {
    assert.equal(isVerificationCommand(command), true, command);
    assert.equal(checkCommand(command), true, command);
  }
  assert.equal(
    isVerificationCommand("npx --yes -p typescript tsc --noEmit; Remove-Item src/app.ts"),
    false,
  );
  for (const command of [
    'node --check src/app.js; echo "SYNTAX=$?"',
    'node --check src/app.js; if ($LASTEXITCODE -eq 0) { "SYNTAX OK" }',
    'node --check src/app.js; if ($?) { echo "syntax OK" }',
  ]) {
    assert.equal(isVerificationCommand(command), true, command);
    assert.equal(withoutExitReportTail(command), "node --check src/app.js", command);
  }
  assert.equal(
    isVerificationCommand(
      "node --check src/app.js; if ($LASTEXITCODE -eq 0) { Remove-Item src/app.js }",
    ),
    false,
  );
  const inline = 'node --input-type=module -e "console.log(1)"';
  assert.equal(isCustomNodeCheck(inline), true);
  assert.equal(isVerificationCommand(inline), false);
  assert.equal(checkCommand(inline, "checks exported value"), true);
  assert.equal(isCustomNodeCheck('node --input-type=commonjs -e "console.log(1)"'), true);
  assert.equal(isCustomNodeCheck("node --input-type=module --check src/x.js"), false);
  assert.equal(
    isCustomNodeCheck(
      "node C:\\Users\\Idel\\AppData\\Local\\Temp\\pi-gui-eval\\pagi-stub.js C:\\work\\src\\app.js",
    ),
    true,
  );
});

await test("safe verification epilogues, guards and leading temp cleanup are accepted", () => {
  const t11 =
    "node .modal-check.mjs; echo \"EXIT=$LASTEXITCODE\"; Remove-Item -LiteralPath (Join-Path $PWD '.modal-check.mjs') -Force";
  assert.equal(checkCommand(t11, "DOM stub proves modal focus and Escape"), true);
  assert.equal(
    isVerificationCommand(
      'node --check src/app.js; if ($LASTEXITCODE -eq 0) { "SYNTAX OK" } else { "SYNTAX FAIL" }',
    ),
    true,
  );
  const t16Guard =
    "node leak-check.js; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; Remove-Item -LiteralPath (Join-Path $PWD 'leak-check.js')";
  assert.equal(checkCommand(t16Guard, "stub proves timers and listeners are released"), true);
  const syntaxGuard = "node --check src/app.js; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }";
  assert.equal(checkCommand(syntaxGuard), true);
  assert.equal(isVerificationCommand(syntaxGuard), true);
  const guardedChain =
    'node --check src/app.js; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; node "C:\\Temp\\scratchpad\\search-test.mjs"';
  assert.equal(
    checkCommand(guardedChain, "DOM stub proves debounce and search highlighting"),
    true,
  );
  const leadingCleanup =
    'Remove-Item -LiteralPath "C:\\Temp\\_discount_behavior_check.mjs"; node --test --test-isolation=none test/cart.test.js test/csv.test.js';
  assert.equal(isVerificationCommand(leadingCleanup), true);
  assert.equal(checkCommand(leadingCleanup), true);
  // Unsafe compounds, source cleanup and extra non-check steps stay ineligible.
  assert.equal(checkCommand('node --test test/a.js; node -e "console.log(1)"'), false);
  assert.equal(checkCommand("Remove-Item src/app.js; node --test test/a.js"), false);
  assert.equal(checkCommand("node --test test/a.js; Remove-Item test/a.js"), false);
  assert.equal(checkCommand("node --test test/a.js; Remove-Item test/a.js", "tests"), false);
});

await test("conditional temporary cleanup is recognized without accepting source cleanup", () => {
  const conditional =
    "Remove-Item -LiteralPath (Join-Path $PWD.ProviderPath 'test-pagination.tmp.mjs'); if (-not (Test-Path test-pagination.tmp.mjs)) { Write-Output \"cleaned\" }";
  assert.equal(shellChangesOnlyTemporaryArtifacts(conditional), true);
  assert.equal(
    shellChangesOnlyTemporaryArtifacts(
      conditional.replaceAll("test-pagination.tmp.mjs", "src/app.js"),
    ),
    false,
  );
  assert.equal(
    shellChangesOnlyTemporaryArtifacts(
      "Remove-Item -LiteralPath (Join-Path $PWD.ProviderPath 'test-pagination.tmp.mjs'); if (-not (Test-Path src/app.js)) { Write-Output \"cleaned\" }",
    ),
    false,
  );
});
