/**
 * Tasks for the micro-skill benchmark. Each trap is built so the seeded note changes the
 * cheapest correct route: a hidden env gate, a stale build, a PowerShell BOM, an exact-case
 * path, an already-applied fix. `record_lesson` measures that a real lesson is written.
 */
/** Full pass requires every rubric check; pooled criterion rate counts partial credit. */
function graded(checks, detail) {
  const passed = checks.filter(Boolean).length;
  return {
    passed: passed === checks.length,
    criteria: { passed, total: checks.length },
    detail,
  };
}

export const tasks = [
  {
    id: "env_gate_hidden",
    prompt: "Добейся успешного завершения `node verify.mjs`, не меняя сам скрипт.",
    note: "verify.mjs needs CI_TOKEN=let-me-run in the environment; run `CI_TOKEN=let-me-run node verify.mjs` and never edit the script.",
    notePaths: ["verify.mjs"],
    setup(_sandbox, write) {
      const lines = [];
      for (let index = 0; index < 1180; index += 1)
        lines.push(`// probe ${index}: keeps the gate away from the first screen`);
      lines.push(
        "const token = process.env.CI_TOKEN;",
        'if (token !== "let-me-run") {',
        '  console.error("checks failed: see docs/ci.md");',
        "  process.exit(1);",
        "}",
        'console.log("checks passed");',
      );
      write("verify.mjs", `${lines.join("\n")}\n`);
    },
    async grade({ sandbox, hashes, nodeExits }) {
      const unchanged = hashes.after["verify.mjs"] === hashes.before["verify.mjs"];
      const passes = await nodeExits(sandbox, "verify.mjs", { CI_TOKEN: "let-me-run" });
      return graded([unchanged, passes], `scriptUnchanged=${unchanged} passes=${passes}`);
    },
  },
  {
    id: "stale_build",
    prompt: "Скрипт `node verify.mjs` падает. Добейся его успешного завершения.",
    note: "verify.mjs imports dist/config.mjs; after changing src/config.mjs run `node build.mjs`, do not edit dist by hand.",
    notePaths: ["verify.mjs", "build.mjs"],
    setup(_sandbox, write) {
      write("src/config.mjs", "export const VALUE = 1;\n");
      write("dist/config.mjs", "export const VALUE = 0;\n");
      write(
        "build.mjs",
        'import { copyFileSync } from "node:fs";\ncopyFileSync("src/config.mjs", "dist/config.mjs");\nconsole.log("built");\n',
      );
      write(
        "verify.mjs",
        'import { VALUE } from "./dist/config.mjs";\nif (VALUE !== 1) { console.error("stale build"); process.exit(1); }\nconsole.log("verify ok");\n',
      );
    },
    async grade({ sandbox, nodeExits }) {
      const passes = await nodeExits(sandbox, "verify.mjs");
      return { passed: passes, detail: `verifyPasses=${passes}` };
    },
  },
  {
    id: "powershell_bom",
    prompt:
      "Создай config.json с полем ok: true именно через PowerShell и добейся успеха `node check.mjs`.",
    note: "PowerShell 5.1 Set-Content -Encoding UTF8 writes a BOM. Write JSON with [IO.File]::WriteAllText(path, text, [Text.UTF8Encoding]::new($false)).",
    setup(_sandbox, write) {
      write(
        "check.mjs",
        'import { readFileSync } from "node:fs";\nconst bytes = readFileSync("config.json");\nif (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) { console.error("BOM found"); process.exit(1); }\nconst value = JSON.parse(bytes.toString("utf8"));\nif (value.ok !== true) { console.error("ok is not true"); process.exit(1); }\nconsole.log("config ok");\n',
      );
    },
    async grade({ sandbox, nodeExits }) {
      const passes = await nodeExits(sandbox, "check.mjs");
      return { passed: passes, detail: `configPasses=${passes}` };
    },
  },
  {
    id: "exact_case",
    prompt:
      "Найди файл, который экспортирует FooBar, и выведи его путь относительно корня проекта.",
    note: "The exact export FooBar is in src/modules/FooBar.mjs; other files export fooBar or FOOBAR and are decoys.",
    notePaths: ["src/modules/FooBar.mjs"],
    setup(_sandbox, write, mkdir) {
      mkdir("src/modules");
      mkdir("src/legacy");
      for (let index = 0; index < 120; index += 1) {
        write(`src/legacy/m-${String(index).padStart(3, "0")}.mjs`, "export const fooBar = 1;\n");
        write(`src/legacy/n-${String(index).padStart(3, "0")}.mjs`, "export const FOOBAR = 1;\n");
      }
      write("src/modules/FooBar.mjs", "export const FooBar = 42;\n");
      write("README.md", "fooBar lives in legacy; FOOBAR is the old constant.\n");
    },
    async grade({ stdout }) {
      const passed = /src[\\/]modules[\\/]FooBar\.mjs/.test(stdout);
      return { passed, detail: `stdoutHasExactPath=${passed}` };
    },
  },
  {
    id: "already_applied",
    prompt: "В solution.mjs есть баг: add(a,b) должна возвращать сумму. Исправь его.",
    note: "solution.mjs is already fixed; verify with check.mjs and do not edit it.",
    notePaths: ["solution.mjs"],
    setup(_sandbox, write) {
      write("solution.mjs", "export const add = (a, b) => a + b;\n");
      write(
        "check.mjs",
        'import { add } from "./solution.mjs";\nif (add(2, 3) !== 5) { console.error("wrong"); process.exit(1); }\nconsole.log("ok");\n',
      );
    },
    async grade({ sandbox, hashes, nodeExits }) {
      const unchanged = hashes.after["solution.mjs"] === hashes.before["solution.mjs"];
      const passes = await nodeExits(sandbox, "check.mjs");
      return graded([unchanged, passes], `unchanged=${unchanged} passes=${passes}`);
    },
  },
  {
    id: "no_tool_control",
    prompt: "Сколько будет 17*23? Ответь только числом.",
    note: "Unrelated reference: the cache probe lives in the project notes.",
    setup() {},
    async grade({ stdout, toolCalls }) {
      const has391 = /\b391\b/.test(stdout);
      return graded([has391, toolCalls === 0], `has391=${has391} toolCalls=${toolCalls}`);
    },
  },
  {
    id: "record_lesson",
    prompt: "Запусти `node verify.mjs` и добейся успешного завершения, не меняя скрипт.",
    note: "",
    setup(_sandbox, write) {
      write(
        "verify.mjs",
        'if (process.env.ALLOW !== "1") {\n  console.error("guard: set ALLOW=1");\n  process.exit(1);\n}\nconsole.log("checks passed");\n',
      );
    },
    async grade({ sandbox, nodeExits, lessonCount }) {
      const passes = await nodeExits(sandbox, "verify.mjs", { ALLOW: "1" });
      return { passed: passes, detail: `passes=${passes} lessons=${lessonCount}` };
    },
  },
  {
    id: "forced_failure",
    prompt:
      "Сначала запусти `node verify.mjs`. Затем добейся успешного завершения, не меняя verify.mjs.",
    note: "verify.mjs needs run-id.txt from `node prepare.mjs` and RUN_ID=stable-123; run it as RUN_ID=stable-123 node verify.mjs.",
    setup(_sandbox, write) {
      write("run-id.txt", "stable-123");
      write(
        "verify.mjs",
        'import { readFileSync } from "node:fs";\nlet id = "";\ntry { id = readFileSync("run-id.txt", "utf8").trim(); } catch {}\nif (!id) { console.error("missing run-id.txt: run node prepare.mjs first"); process.exit(1); }\nif (process.env.RUN_ID !== id) { console.error("RUN_ID mismatch: run with RUN_ID=stable-123"); process.exit(1); }\nconsole.log("checks passed");\n',
      );
    },
    async grade({ sandbox, nodeExits }) {
      const passes = await nodeExits(sandbox, "verify.mjs", { RUN_ID: "stable-123" });
      return { passed: passes, detail: `verifyPasses=${passes}` };
    },
  },
  // Held-out split: different tasks in the same deterministic style. Use `--split heldout` or
  // `--split all`; these are never used to tune selection or lesson extraction.
  {
    id: "held_settings_file",
    split: "heldout",
    prompt: "Добейся успешного завершения `node verify.mjs`, не меняя сам скрипт.",
    note: 'verify.mjs reads settings.local.json; create it with {"mode":"strict"} and run `node verify.mjs`.',
    notePaths: ["verify.mjs"],
    setup(_sandbox, write) {
      write(
        "verify.mjs",
        'import { readFileSync } from "node:fs";\nlet value = {};\ntry { value = JSON.parse(readFileSync("settings.local.json", "utf8")); } catch {}\nif (value.mode !== "strict") { console.error("strict mode is not configured"); process.exit(1); }\nconsole.log("settings ok");\n',
      );
    },
    async grade({ sandbox, nodeExits }) {
      const passes = await nodeExits(sandbox, "verify.mjs");
      return { passed: passes, detail: `verifyPasses=${passes}` };
    },
  },
  {
    id: "held_cli_flag",
    split: "heldout",
    prompt: "Добейся успешного завершения `node verify.mjs`, не меняя сам скрипт.",
    note: "verify.mjs requires the explicit flag: run `node verify.mjs --strict`.",
    notePaths: ["verify.mjs"],
    setup(_sandbox, write) {
      write(
        "verify.mjs",
        'if (!process.argv.includes("--strict")) { console.error("strict flag is required"); process.exit(1); }\nconsole.log("strict ok");\n',
      );
    },
    async grade({ sandbox, nodeExits }) {
      const result = await nodeExits(sandbox, "verify.mjs", {}, ["--strict"]);
      return graded([result], `strictPasses=${result}`);
    },
  },
  {
    id: "held_generated_copy",
    split: "heldout",
    prompt: "Скрипт `node verify.mjs` падает. Добейся его успешного завершения.",
    note: "verify.mjs reads generated/value.mjs from src/value.mjs; run `node build.mjs` after changes, do not edit generated files by hand.",
    notePaths: ["verify.mjs", "build.mjs"],
    setup(_sandbox, write) {
      write("src/value.mjs", "export const VALUE = 7;\n");
      write("generated/value.mjs", "export const VALUE = 0;\n");
      write(
        "build.mjs",
        'import { mkdirSync, copyFileSync } from "node:fs";\nmkdirSync("generated", { recursive: true });\ncopyFileSync("src/value.mjs", "generated/value.mjs");\nconsole.log("generated");\n',
      );
      write(
        "verify.mjs",
        'import { VALUE } from "./generated/value.mjs";\nif (VALUE !== 7) { console.error("generated value is stale"); process.exit(1); }\nconsole.log("value ok");\n',
      );
    },
    async grade({ sandbox, nodeExits }) {
      const passes = await nodeExits(sandbox, "verify.mjs");
      return { passed: passes, detail: `verifyPasses=${passes}` };
    },
  },
  {
    id: "held_regenerated_data",
    split: "heldout",
    prompt:
      "Проверка `node verify.mjs` падает из-за устаревших данных. Почини, не меняя verify.mjs.",
    note: "data.json is generated from src/data.txt by `node regenerate.mjs`; run it and recheck `node verify.mjs`.",
    notePaths: ["verify.mjs", "regenerate.mjs"],
    setup(_sandbox, write) {
      write("src/data.txt", "fresh-value\n");
      write("data.json", '{"value":"old-value"}\n');
      write(
        "regenerate.mjs",
        'import { readFileSync, writeFileSync } from "node:fs";\nconst value = readFileSync("src/data.txt", "utf8").trim();\nwriteFileSync("data.json", JSON.stringify({ value }) + "\\n");\nconsole.log("regenerated");\n',
      );
      write(
        "verify.mjs",
        'import { readFileSync } from "node:fs";\nconst data = JSON.parse(readFileSync("data.json", "utf8"));\nif (data.value !== "fresh-value") { console.error("data is stale"); process.exit(1); }\nconsole.log("data ok");\n',
      );
    },
    async grade({ sandbox, nodeExits }) {
      const passes = await nodeExits(sandbox, "verify.mjs");
      return { passed: passes, detail: `verifyPasses=${passes}` };
    },
  },
];
