import assert from "node:assert/strict";
import test from "node:test";
import { toolFailureLesson } from "../dist/local-workflow-checkpoint.js";

await test("cross-toolchain failures get a specific repair without inventing success", () => {
  assert.match(toolFailureLesson("Error: Cannot find module 'left-pad'")!, /module path/);
  assert.match(
    toolFailureLesson("src/app.ts(3,10): error TS2307: Cannot find module './missing'")!,
    /TypeScript cannot resolve/,
  );
  assert.match(toolFailureLesson("ModuleNotFoundError: No module named 'flask'")!, /Python module/);
  assert.match(
    toolFailureLesson("listen EADDRINUSE: address already in use 127.0.0.1:3000")!,
    /port/,
  );
  assert.match(
    toolFailureLesson("ENOENT: no such file or directory, open 'src/nope.ts'")!,
    /path does not exist/,
  );
  assert.match(
    toolFailureLesson(
      "rg: docs/agent-comparison-*.md: Синтаксическая ошибка в имени файла, имени папки или метке тома. (os error 123)",
    )!,
    /glob mask/,
  );
  assert.match(toolFailureLesson("rg: unrecognized file type: tsx")!, /glob mask/);
  assert.match(
    toolFailureLesson("Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'left-pad'")!,
    /working directory/,
  );
  assert.match(
    toolFailureLesson("No test files found, exiting with code 1")!,
    /current working directory/,
  );
  assert.match(toolFailureLesson("Command timed out after 120 seconds")!, /time budget/);
  assert.match(
    toolFailureLesson("ParserError: An empty pipe element is not allowed.")!,
    /avoid empty pipes/,
  );
});

await test("the existing PowerShell lessons keep priority and unrelated output stays unannotated", () => {
  assert.match(
    toolFailureLesson(
      "Get-Content : A parameter cannot be found that matches parameter name 'Offset'.",
    )!,
    /no -Offset/,
  );
  assert.equal(toolFailureLesson("AssertionError: expected 1 to equal 2"), undefined);
  assert.equal(toolFailureLesson("Everything passed"), undefined);
});
