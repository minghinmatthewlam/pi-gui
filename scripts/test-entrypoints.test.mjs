import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);

test("root e2e delegates to the built, isolated desktop core lane", async () => {
  const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  const desktop = JSON.parse(await readFile(path.join(root, "apps/desktop/package.json"), "utf8"));
  const rootConfig = await readFile(path.join(root, "playwright.config.ts"), "utf8");
  const desktopConfig = await readFile(
    path.join(root, "apps/desktop/playwright.config.ts"),
    "utf8",
  );
  assert.equal(manifest.scripts.e2e, "pnpm --filter @pi-gui/desktop run test:e2e:core");
  assert.match(desktop.scripts["test:e2e:core"], /^pnpm build && /);
  assert.match(desktop.scripts["test:e2e:core"], /PI_APP_TEST_MODE=background/);
  assert.match(
    desktop.scripts["test:e2e:core"],
    /playwright test -c apps\/desktop\/playwright\.config\.ts apps\/desktop\/tests\/core$/,
  );
  // Root delegates directly to the desktop config; keep the two important
  // safeguards checked without spawning Playwright and rediscovering 300 specs.
  assert.match(rootConfig, /export \{ default \} from ["']\.\/apps\/desktop\/playwright\.config/);
  assert.match(desktopConfig, /forbidOnly:\s*Boolean\(process\.env\.CI\)/);
});

test("CI Playwright configuration forbids focused tests without launching discovery", async () => {
  const desktopConfig = await readFile(path.join(root, "apps/desktop/playwright.config.ts"), "utf8");
  assert.match(desktopConfig, /forbidOnly:\s*Boolean\(process\.env\.CI\)/);
  assert.match(desktopConfig, /testIgnore:\s*["']\*\*\/demo\/\*\*["']/);
});

test("desktop tests use one public Electron helper entrypoint", async () => {
  const testRoot = path.join(root, "apps/desktop/tests");
  const entries = await readdir(testRoot, { recursive: true, withFileTypes: true });
  const bypasses = [];

  for (const entry of entries) {
    if (!entry.isFile() || !/\.(?:ts|tsx)$/.test(entry.name)) {
      continue;
    }
    const filePath = path.join(entry.parentPath, entry.name);
    if (filePath.endsWith("helpers/electron-app.ts")) {
      continue;
    }
    const source = await readFile(filePath, "utf8");
    if (/helpers\/(?:native-input|packaged-app)/.test(source)) {
      bypasses.push(path.relative(root, filePath));
    }
  }

  assert.deepEqual(bypasses, [], `Import Electron helper internals through electron-app.ts only`);
  const publicHelper = await readFile(
    path.join(root, "apps/desktop/tests/helpers/electron-app.ts"),
    "utf8",
  );
  assert.match(publicHelper, /export \* from "\.\/native-input"/);
  assert.match(publicHelper, /from "\.\/packaged-app"/);
});

test("the public Electron helper loads through Playwright and the marketing script loader", async () => {
  const fixtureDir = await mkdtemp(path.join(tmpdir(), "pi-gui-helper-entrypoint-"));
  const desktopConfig = path.join(root, "apps/desktop/playwright.config.ts");
  const configPath = path.join(fixtureDir, "playwright.config.ts");
  await writeFile(
    configPath,
    [
      `import desktop from ${JSON.stringify(desktopConfig)};`,
      `export default { ...desktop, testDir: ${JSON.stringify(path.join(root, "apps/desktop/tests/core"))}, testMatch: "**/smoke.spec.ts" };`,
    ].join("\n"),
  );
  const result = spawnSync(
    process.execPath,
    [require.resolve("@playwright/test/cli"), "test", "--config", configPath, "--list"],
    {
      cwd: root,
      env: { ...process.env, PI_APP_TEST_MODE: "background" },
      encoding: "utf8",
      timeout: 15_000,
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /adds a workspace to an empty launched app/);

  const { createJiti } = require("jiti");
  const jiti = createJiti(path.join(root, "scripts/jiti-loader-probe.cjs"));
  const helper = await jiti.import(path.join(root, "apps/desktop/tests/helpers/electron-app.ts"));
  assert.equal(typeof helper.launchDesktop, "function");
});

test("Core shards cover each discovered test exactly once and default to one worker in CI", () => {
  const list = (shard) => {
    const result = spawnSync(
      process.execPath,
      [
        require.resolve("@playwright/test/cli"),
        "test",
        "-c",
        "apps/desktop/playwright.config.ts",
        "apps/desktop/tests/core",
        "--list",
        "--reporter=json",
        ...(shard ? [`--shard=${shard}/4`] : []),
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          CI: "true",
          PI_APP_TEST_MODE: "background",
          PI_APP_TEST_WORKERS: "",
          PLAYWRIGHT_JSON_OUTPUT_NAME: "",
          PLAYWRIGHT_JSON_OUTPUT_FILE: "",
        },
        encoding: "utf8",
        timeout: 60_000,
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const report = JSON.parse(result.stdout);
    assert.equal(report.config.workers, 1);
    assert.equal(report.config.fullyParallel, false);
    const ids = [];
    function visit(suites) {
      for (const suite of suites) {
        for (const spec of suite.specs ?? []) {
          for (const test of spec.tests) ids.push(`${spec.id}:${test.projectId}`);
        }
        visit(suite.suites ?? []);
      }
    }
    visit(report.suites);
    return ids;
  };
  const full = list();
  assert.ok(full.length > 0);
  const shards = [1, 2, 3, 4].map(list);
  for (const shard of shards) assert.ok(shard.length > 0);
  const combined = shards.flat();
  assert.equal(new Set(combined).size, combined.length, "A test must not run in two shards");
  assert.deepEqual(combined.sort(), full.sort(), "Shards must not omit tests");
});

test("every desktop spec has a known lane and lane commands cannot mix suites", async () => {
  const lanes = new Set(["unit", "core", "live", "native", "production", "dev", "perf", "demo"]);
  const files = await readdir(path.join(root, "apps/desktop/tests"), { recursive: true });
  for (const file of files.filter((file) => file.endsWith(".spec.ts"))) {
    assert.ok(lanes.has(file.split(path.sep)[0]), `Unclassified desktop spec: ${file}`);
  }
  const { scripts } = JSON.parse(
    await readFile(path.join(root, "apps/desktop/package.json"), "utf8"),
  );
  for (const lane of ["core", "live", "native"]) {
    assert.ok(scripts[`test:e2e:${lane}`].includes(`apps/desktop/tests/${lane}`));
  }
  assert.match(scripts["test:e2e:core"], /PI_APP_TEST_LANE=core/);
  assert.equal(scripts["test:e2e:ci:mac"], "pnpm run test:e2e:core");
  for (const [name, command] of Object.entries(scripts)) {
    const match = name.match(/^test:(core|live|native|prod):/);
    if (match) {
      const lane = match[1] === "prod" ? "production" : match[1];
      for (const pathMatch of command.matchAll(/apps\/desktop\/tests\/(\w+)/g)) {
        assert.equal(pathMatch[1], lane, `${name} selects the wrong lane`);
      }
    }
    if (command.includes("apps/desktop/tests/live")) {
      assert.ok(
        command.startsWith("node scripts/require-live-auth.mjs && "),
        `${name} must preflight live auth`,
      );
    }
  }
});

test("requested live runs fail before build when auth configuration is missing", () => {
  const script = path.join(root, "apps/desktop/scripts/require-live-auth.mjs");
  for (const env of [
    { PI_APP_REAL_AUTH: "", PI_APP_REAL_AUTH_SOURCE_DIR: "" },
    { PI_APP_REAL_AUTH: "1", PI_APP_REAL_AUTH_SOURCE_DIR: "relative/path" },
    {
      PI_APP_REAL_AUTH: "1",
      PI_APP_REAL_AUTH_SOURCE_DIR: path.join(root, "missing-live-auth-source"),
    },
  ]) {
    const result = spawnSync(process.execPath, [script], {
      env: { ...process.env, ...env },
      encoding: "utf8",
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /No provider tests ran/);
  }
});
