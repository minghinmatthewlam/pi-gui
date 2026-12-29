import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const {
  extractDeclarations,
  distinctiveIdentifiers,
  runCodeTool,
  projectCodeExtension,
  clearCodeCaches,
  codeCacheStats,
} = await import("../dist/project-code.js");

async function fixture(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-project-code-"));
  for (const [file, text] of Object.entries(files)) {
    await mkdir(join(root, file, ".."), { recursive: true });
    await writeFile(join(root, file), text);
  }
  return root;
}

const AUTH_TS = `import { hashPassword } from "./crypto";

export class AuthService {
  private async fetchUser(id: string): Promise<string> {
    return id;
  }

  async login(user: string, password: string): Promise<boolean> {
    const hashed = hashPassword(password);
    return verifySession(user) && hashed.length > 0;
  }
}

export function verifySession(user: string): boolean {
  return user.length > 2;
}
`;

const CRYPTO_TS = `export function hashPassword(password: string): string {
  const saltHash = password.split("").reverse().join("");
  return saltHash;
}
`;

const SESSION_TS = `import { verifySession } from "./auth";

export function restoreSession(user: string): boolean {
  return verifySession(user);
}
`;

const APP_PY = `def compute(value):
    return value * 2


class Store:
    async def load(self, key):
        return key
`;

const LIB_RS = `pub struct Config {
    pub name: String,
}

pub async fn run(config: Config) {
    let label = config.name;
}
`;

const SERVER_GO = `package main

type Server struct {
	Name string
}

func (s *Server) Handle(req string) string {
	return req
}
`;

async function workspace(): Promise<string> {
  return fixture({
    "src/auth.ts": AUTH_TS,
    "src/crypto.ts": CRYPTO_TS,
    "src/session.ts": SESSION_TS,
    "src/app.py": APP_PY,
    "src/lib.rs": LIB_RS,
    "src/server.go": SERVER_GO,
    "docs/notes.md": "# Notes\nLogin and session flow described here.\n",
    "node_modules/noise/index.js": "export function verifySession() { return 'noise'; }\n",
    ".env": "SECRET=verifySession login\n",
  });
}

await test("extractDeclarations understands several languages and skips control flow", () => {
  const source = [
    "import { hashPassword } from './crypto';",
    "export async function loadUser(id: string): Promise<User> {",
    "  if (count > 0) {",
    "  for (let i = 0; i < 3; i++) {",
    "  private async fetchUser(id: string): Promise<string> {",
    "  const cached = new Map<string, User>();",
    "  const handler = async (req: Request) => {",
    "// function commentedOut() {}",
    "* class CommentedClass {",
    "export class UserService {",
    "export type UserId = string;",
    "def compute_total(values):",
    "class StoreRepository:",
    "  async def fetch_all(self):",
    "pub async fn run_worker(ctx: Ctx) {",
    "pub struct Config {",
    "type Server struct {",
    "func (s *Server) Handle(req string) string {",
    "public static void main(String[] args) {",
  ].join("\n");
  const declarations = extractDeclarations(source);
  const entries = declarations.map((entry) => `${entry.line}:${entry.kind}:${entry.name}`);
  assert.ok(entries.includes("2:function:loadUser"), entries.join(" | "));
  assert.ok(entries.includes("5:method:fetchUser"), entries.join(" | "));
  assert.ok(entries.includes("6:variable:cached"), entries.join(" | "));
  assert.ok(entries.includes("10:class:UserService"), entries.join(" | "));
  assert.ok(entries.includes("11:type:UserId"), entries.join(" | "));
  assert.ok(entries.includes("12:function:compute_total"), entries.join(" | "));
  assert.ok(entries.includes("13:class:StoreRepository"), entries.join(" | "));
  assert.ok(entries.includes("15:function:run_worker"), entries.join(" | "));
  assert.ok(entries.includes("16:struct:Config"), entries.join(" | "));
  assert.ok(entries.includes("18:method:Handle"), entries.join(" | "));
  assert.ok(entries.includes("19:method:main"), entries.join(" | "));
  const names = declarations.map((entry) => entry.name);
  for (const control of ["if", "for", "i", "commentedOut", "CommentedClass"])
    assert.ok(!names.includes(control), `unexpected control declaration ${control}`);
});

await test("distinctiveIdentifiers ranks named declarations above stop words", () => {
  const ids = distinctiveIdentifiers(AUTH_TS, 8);
  assert.ok(ids.includes("verifySession"), ids.join(","));
  assert.ok(ids.includes("AuthService"), ids.join(","));
  assert.ok(!ids.includes("string"), ids.join(","));
});

await test("map returns ranked generic declarations and excludes noise and secrets", async () => {
  const root = await workspace();
  clearCodeCaches();
  const result = await runCodeTool(root, { action: "map", limit: 12 });
  const files = result.files as { path: string; decls: [number, string, string][] }[];
  const paths = files.map((entry) => entry.path);
  assert.ok(paths.includes("src/auth.ts"), paths.join(","));
  assert.ok(paths.includes("src/app.py"), paths.join(","));
  assert.ok(paths.includes("src/lib.rs"), paths.join(","));
  assert.ok(paths.includes("src/server.go"), paths.join(","));
  assert.ok(!paths.some((path) => path.startsWith("node_modules/")), paths.join(","));
  assert.ok(!paths.includes(".env"), paths.join(","));
  const auth = files.find((entry) => entry.path === "src/auth.ts");
  assert.ok(auth?.decls.some((entry) => entry[1] === "function" && entry[2] === "verifySession"));
  assert.ok(auth?.decls.some((entry) => entry[1] === "class" && entry[2] === "AuthService"));
  assert.equal(result.totalFiles, 6);
});

await test("outline lists symbols of a file and rejects unsafe paths", async () => {
  const root = await workspace();
  clearCodeCaches();
  const outline = await runCodeTool(root, { action: "outline", path: "src/auth.ts" });
  const symbols = outline.symbols as [number, string, string, string][];
  assert.ok(
    symbols.some(
      (entry) =>
        entry[0] === 14 &&
        entry[1] === "function" &&
        entry[2] === "verifySession" &&
        entry[3].includes("verifySession"),
    ),
    JSON.stringify(symbols),
  );
  assert.ok(symbols.some((entry) => entry[2] === "AuthService"));
  assert.ok(symbols.some((entry) => entry[2] === "login"));
  await assert.rejects(
    runCodeTool(root, { action: "outline", path: "../outside.ts" }),
    /workspace|inside/i,
  );
  await assert.rejects(runCodeTool(root, { action: "outline", path: ".env" }), /searchable/i);
  await assert.rejects(runCodeTool(root, { action: "outline", path: "src" }), /file/i);
});

await test("def finds declaration candidates and prefers declarations over usages", async () => {
  const root = await workspace();
  clearCodeCaches();
  const result = await runCodeTool(root, { action: "def", symbol: "verifySession" });
  const declarations = result.declarations as { path: string; line: number; kind: string }[];
  assert.ok(
    declarations.some(
      (entry) => entry.path === "src/auth.ts" && entry.line === 14 && entry.kind === "function",
    ),
    JSON.stringify(declarations),
  );
  assert.ok(!declarations.some((entry) => entry.path.startsWith("node_modules/")));
  const python = await runCodeTool(root, { action: "def", symbol: "compute" });
  assert.ok(
    (python.declarations as { path: string; line: number }[]).some(
      (entry) => entry.path === "src/app.py" && entry.line === 1,
    ),
  );
  const usageOnly = await runCodeTool(root, { action: "def", symbol: "length" });
  assert.equal((usageOnly.declarations as unknown[]).length, 0);
  assert.ok(Array.isArray(usageOnly.fallback));
});

await test("refs groups occurrences by file with declaration and call tags", async () => {
  const root = await workspace();
  clearCodeCaches();
  const result = await runCodeTool(root, { action: "refs", symbol: "verifySession" });
  const files = result.files as { path: string; count: number; hits: [number, number, string][] }[];
  const paths = files.map((entry) => entry.path);
  assert.ok(paths.includes("src/auth.ts"), paths.join(","));
  assert.ok(paths.includes("src/session.ts"), paths.join(","));
  assert.ok(!paths.some((path) => path.startsWith("node_modules/")), paths.join(","));
  assert.ok(!paths.includes(".env"));
  assert.equal(files[0]?.path, "src/auth.ts");
  const authHits = files.find((entry) => entry.path === "src/auth.ts")?.hits ?? [];
  assert.ok(
    authHits.some((hit) => hit[2] === "decl"),
    JSON.stringify(authHits),
  );
  const sessionHits = files.find((entry) => entry.path === "src/session.ts")?.hits ?? [];
  assert.ok(
    sessionHits.some((hit) => hit[2] === "call"),
    JSON.stringify(sessionHits),
  );
  assert.ok((result.total as number) >= 4);
  const withSnippet = await runCodeTool(root, {
    action: "refs",
    symbol: "verifySession",
    snippet: true,
  });
  const first = (withSnippet.files as { hits: unknown[][] }[])[0]?.hits[0];
  assert.equal(first?.length, 4);
});

await test("related finds files linked by shared identifiers and path mentions", async () => {
  const root = await workspace();
  clearCodeCaches();
  const result = await runCodeTool(root, { action: "related", path: "src/auth.ts" });
  const related = result.related as { path: string; why: string[] }[];
  const paths = related.map((entry) => entry.path);
  assert.ok(paths.includes("src/session.ts"), JSON.stringify(related));
  assert.ok(!paths.includes(".env"), JSON.stringify(related));
  assert.ok(!paths.some((path) => path.startsWith("node_modules/")), JSON.stringify(related));
  assert.ok(paths.includes("src/crypto.ts"), JSON.stringify(related));
  const session = related.find((entry) => entry.path === "src/session.ts");
  assert.ok(session && session.why.length > 0);
  const bySymbol = await runCodeTool(root, { action: "related", symbol: "verifySession" });
  const symbolPaths = (bySymbol.related as { path: string }[]).map((entry) => entry.path);
  assert.ok(symbolPaths.includes("src/auth.ts"));
  assert.ok(symbolPaths.includes("src/session.ts"));
});

await test("git related: hasGitMetadata sees new .git, git-log cache hits, clearCodeCaches resets", async (t) => {
  if (spawnSync("git", ["--version"], { encoding: "utf8" }).status !== 0) {
    t.skip("git is not available");
    return;
  }
  const root = await fixture({
    "src/alpha.ts": "export function alphaValue(input: number): number {\n  return input + 1;\n}\n",
    "src/omega.ts": "export function omegaValue(input: number): number {\n  return input * 3;\n}\n",
  });
  clearCodeCaches();
  const before = await runCodeTool(root, { action: "related", path: "src/alpha.ts" });
  const beforePaths = (before.related as { path: string }[]).map((entry) => entry.path);
  assert.ok(beforePaths.includes("src/omega.ts"));
  const run = (args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
  assert.equal(run(["init"]).status, 0);
  assert.equal(run(["config", "user.email", "test@example.com"]).status, 0);
  assert.equal(run(["config", "user.name", "Test User"]).status, 0);
  assert.equal(run(["add", "."]).status, 0);
  assert.equal(run(["-c", "commit.gpgsign=false", "commit", "-m", "initial"]).status, 0);

  const fresh = await runCodeTool(root, { action: "related", path: "src/omega.ts", limit: 5 });
  const freshAlpha = (fresh.related as { path: string; why: string[] }[]).find(
    (entry) => entry.path === "src/alpha.ts",
  );
  assert.ok(
    freshAlpha?.why.some((reason) => reason.startsWith("cochange:")),
    JSON.stringify(fresh.related),
  );
  const afterMiss = codeCacheStats();
  assert.ok(afterMiss.gitEntries >= 1);
  assert.ok(afterMiss.gitBytes <= 64 * 1024);

  const reused = await runCodeTool(root, { action: "related", path: "src/omega.ts", limit: 6 });
  assert.ok((reused.related as { path: string }[]).some((entry) => entry.path === "src/alpha.ts"));
  const afterHit = codeCacheStats();
  assert.ok(afterHit.gitHits >= 1, JSON.stringify(afterHit));
  clearCodeCaches();
  const cleared = codeCacheStats();
  assert.equal(cleared.gitEntries, 0);
  assert.equal(cleared.gitHits, 0);
  assert.equal(cleared.gitMisses, 0);
});

await test("run batches steps in one call and stops on the first error", async () => {
  const root = await workspace();
  clearCodeCaches();
  const ok = await runCodeTool(root, {
    action: "run",
    steps: [
      { action: "outline", path: "src/auth.ts" },
      { action: "def", symbol: "hashPassword" },
      { action: "refs", symbol: "hashPassword" },
    ],
  });
  assert.equal(ok.ok, true);
  assert.equal((ok.results as unknown[]).length, 3);
  assert.equal(typeof ok.ms, "number");
  const failed = await runCodeTool(root, {
    action: "run",
    steps: [
      { action: "outline", path: "missing.ts" },
      { action: "refs", symbol: "verifySession" },
    ],
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.failedAt, 0);
  const results = failed.results as { error?: string }[];
  assert.equal(results.length, 1);
  assert.match(results[0]?.error ?? "", /Path not found/);
  await assert.rejects(runCodeTool(root, { action: "run", steps: [] }), /non-empty/);
  await assert.rejects(
    runCodeTool(root, { action: "run", steps: [{ action: "run", steps: [] }] }),
    /non-run/,
  );
  await assert.rejects(runCodeTool(root, { action: "nope" }), /Unknown code action/);
});

await test("budgets bound output size and mark truncation", async () => {
  const root = await workspace();
  clearCodeCaches();
  const map = await runCodeTool(root, { action: "map", budget_tokens: 64 });
  assert.ok(JSON.stringify(map).length <= 64 * 4, `map too big: ${JSON.stringify(map).length}`);
  assert.equal(map.truncated, true);
  const outline = await runCodeTool(root, {
    action: "outline",
    path: "src/auth.ts",
    budget_tokens: 64,
  });
  assert.ok(JSON.stringify(outline).length <= 64 * 4);
  const crowded = await fixture(
    Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => [
        `src/feature-module-${index}.ts`,
        `export function verifySession(value: string): boolean { return value.length > ${index}; }\n`,
      ]),
    ),
  );
  const refs = await runCodeTool(crowded, {
    action: "refs",
    symbol: "verifySession",
    budget_tokens: 64,
  });
  assert.ok(JSON.stringify(refs).length <= 64 * 4);
  assert.equal(refs.truncated, true);
});

await test("tiny LRU cache returns the same result and stays under its byte cap", async () => {
  const root = await workspace();
  clearCodeCaches();
  const first = await runCodeTool(root, { action: "refs", symbol: "verifySession" });
  const statsAfterMiss = codeCacheStats();
  assert.equal(statsAfterMiss.misses, 1);
  const second = await runCodeTool(root, { action: "refs", symbol: "verifySession" });
  const statsAfterHit = codeCacheStats();
  assert.equal(statsAfterHit.hits, 1);
  assert.deepEqual(second, first);
  assert.ok(statsAfterHit.bytes <= 192 * 1024);
  clearCodeCaches();
  await runCodeTool(root, { action: "refs", symbol: "verifySession" }, { cacheTtlMs: 0 });
  await runCodeTool(root, { action: "refs", symbol: "verifySession" }, { cacheTtlMs: 0 });
  const statsDisabled = codeCacheStats();
  assert.equal(statsDisabled.hits, 0);
  assert.equal(statsDisabled.entries, 0);
});

await test("def and refs share one ripgrep scan and the scan cache stays bounded", async () => {
  const root = await workspace();
  clearCodeCaches();
  await runCodeTool(root, { action: "def", symbol: "verifySession" });
  await runCodeTool(root, { action: "refs", symbol: "verifySession" });
  const stats = codeCacheStats();
  assert.equal(stats.scanMisses, 1);
  assert.equal(stats.scanHits, 1);
  assert.ok(stats.scanEntries >= 1);
  assert.ok(stats.scanBytes <= 96 * 1024);
});

await test("Node fallback without ripgrep returns the same core facts", async () => {
  const root = await workspace();
  clearCodeCaches();
  const options = { forceFallback: true };
  const refs = await runCodeTool(root, { action: "refs", symbol: "verifySession" }, options);
  const paths = (refs.files as { path: string }[]).map((entry) => entry.path);
  assert.ok(paths.includes("src/auth.ts"), paths.join(","));
  assert.ok(paths.includes("src/session.ts"), paths.join(","));
  assert.ok(!paths.includes(".env"));
  const def = await runCodeTool(root, { action: "def", symbol: "compute" }, options);
  assert.ok(
    (def.declarations as { path: string; line: number }[]).some(
      (entry) => entry.path === "src/app.py" && entry.line === 1,
    ),
  );
  const map = await runCodeTool(root, { action: "map" }, options);
  assert.ok(
    (map.files as { path: string }[]).some((entry) => entry.path === "src/lib.rs"),
    JSON.stringify(map),
  );
});

await test("extension registers a deferred code tool that executes actions", async () => {
  const root = await workspace();
  clearCodeCaches();
  let tool:
    | {
        name?: string;
        exposure?: string;
        promptSnippet?: string;
        parameters?: { properties?: Record<string, unknown> };
        execute: (id: string, input: Record<string, unknown>) => Promise<unknown>;
      }
    | undefined;
  const pi = {
    registerTool: (definition: typeof tool) => {
      tool = definition;
    },
    on: () => undefined,
    getFlag: () => undefined,
    sendUserMessage: () => undefined,
  };
  await projectCodeExtension(root)(pi as never);
  assert.equal(tool?.name, "code");
  assert.equal(tool?.exposure, "deferred");
  assert.match(tool?.promptSnippet ?? "", /code/);
  assert.ok(tool?.parameters?.properties?.steps);
  const raw = (await tool!.execute("1", { action: "outline", path: "src/auth.ts" })) as {
    content: { text: string }[];
  };
  const parsed = JSON.parse(raw.content[0]!.text) as { symbols: unknown[][] };
  assert.ok(parsed.symbols.some((entry) => entry[2] === "AuthService"));
});
