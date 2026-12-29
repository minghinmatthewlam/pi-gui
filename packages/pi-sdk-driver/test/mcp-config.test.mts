import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addMcpServer,
  listMcpServers,
  removeMcpServer,
  setMcpServerEnabled,
  setMcpServerExposure,
  setMcpToolExposure,
} from "../dist/mcp-config.js";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "pi-gui-mcp-config-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "workspace");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  return { agentDir, cwd, globalPath: join(agentDir, "mcp.json") };
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

await test("editing one server keeps every other field, key and the file's indentation", () => {
  const { agentDir, cwd, globalPath } = setup();
  const original = {
    autoEnableCodemode: false,
    mcpServers: {
      docs: {
        url: "https://example.com/mcp",
        headers: { Authorization: "Bearer ${DOCS_TOKEN}" },
        oauth: { clientId: "abc" },
        exposure: "direct",
      },
      files: { command: "npx", args: ["-y", "server"], env: { SECRET: "s3cret" } },
    },
    somethingElse: { keep: true },
  };
  writeFileSync(globalPath, `${JSON.stringify(original, null, "\t")}\n`);

  setMcpServerEnabled({ agentDir, cwd }, "global", "files", false);
  const disabled = readFileSync(globalPath, "utf8");
  assert.match(disabled, /^\t"autoEnableCodemode"/m, "tab indentation is kept");
  assert.deepEqual(readJson(globalPath), {
    ...original,
    mcpServers: {
      ...original.mcpServers,
      files: { ...original.mcpServers.files, enabled: false },
    },
  });

  setMcpServerEnabled({ agentDir, cwd }, "global", "files", true);
  assert.deepEqual(readJson(globalPath), original, "switching back on deletes `enabled`");

  addMcpServer(
    { agentDir, cwd },
    { name: "local", command: "node", args: ["server.mjs", "--flag"] },
  );
  assert.deepEqual(readJson(globalPath), {
    ...original,
    mcpServers: {
      ...original.mcpServers,
      local: { command: "node", args: ["server.mjs", "--flag"] },
    },
  });

  assert.equal(removeMcpServer(agentDir, "local"), true);
  assert.deepEqual(readJson(globalPath), original);
  assert.equal(removeMcpServer(agentDir, "local"), false);
});

await test("listing returns no secrets and marks project servers", () => {
  const { agentDir, cwd, globalPath } = setup();
  writeFileSync(
    globalPath,
    JSON.stringify({
      mcpServers: {
        docs: {
          url: "https://user:pass@example.com/mcp",
          headers: { Authorization: "Bearer TOKEN" },
          enabled: false,
        },
        files: { command: "npx", args: ["-y", "server"], env: { SECRET: "s3cret" } },
        keyed: { url: "https://example.com/mcp?api_key=QUERYKEY#frag", env: {} },
        signin: { url: "https://example.com/oauth", oauth: { clientSecret: "CLIENTSECRET" } },
        broken: { url: "not a url?key=RAWKEY" },
      },
    }),
  );
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(
    join(cwd, ".pi", "mcp.json"),
    JSON.stringify({ mcpServers: { project: { command: "./run" } } }),
  );

  const listing = listMcpServers({ agentDir, cwd });
  assert.deepEqual(listing, {
    globalConfigPath: globalPath,
    servers: [
      {
        name: "docs",
        scope: "global",
        transport: "http",
        url: "https://example.com/mcp",
        enabled: false,
        hasHiddenSettings: true,
      },
      {
        name: "files",
        scope: "global",
        transport: "stdio",
        command: "npx",
        args: ["-y", "server"],
        enabled: true,
        hasHiddenSettings: true,
      },
      {
        name: "keyed",
        scope: "global",
        transport: "http",
        url: "https://example.com/mcp?…",
        enabled: true,
        hasHiddenSettings: false,
      },
      {
        name: "signin",
        scope: "global",
        transport: "http",
        url: "https://example.com/oauth",
        enabled: true,
        hasHiddenSettings: true,
      },
      {
        name: "broken",
        scope: "global",
        transport: "http",
        url: "(invalid URL)",
        enabled: true,
        hasHiddenSettings: false,
      },
      {
        name: "project",
        scope: "project",
        transport: "stdio",
        command: "./run",
        args: [],
        enabled: true,
        hasHiddenSettings: false,
      },
    ],
    errors: [],
  });
  assert.doesNotMatch(
    JSON.stringify(listing),
    /s3cret|TOKEN|pass|QUERYKEY|frag|CLIENTSECRET|RAWKEY/,
  );

  setMcpServerEnabled({ agentDir, cwd }, "project", "project", false);
  assert.deepEqual(readJson(join(cwd, ".pi", "mcp.json")), {
    mcpServers: { project: { command: "./run", enabled: false } },
  });
});

await test("exposure is listed and editable without losing hidden settings or field order", () => {
  const { agentDir, cwd, globalPath } = setup();
  writeFileSync(
    globalPath,
    JSON.stringify(
      {
        mcpServers: {
          sprite: {
            command: "node",
            args: ["server.mjs"],
            env: { SECRET: "s3cret" },
            description: "Pixel art tools",
            exposure: "codemode",
            toolExposure: { preflight: "direct", look: "direct", ignored: "bogus" },
          },
        },
      },
      null,
      2,
    ),
  );
  const first = listMcpServers({ agentDir, cwd });
  assert.deepEqual(first.errors, []);
  assert.equal(first.servers[0]?.exposure, "codemode");
  assert.deepEqual(first.servers[0]?.toolExposure, { preflight: "direct", look: "direct" });
  assert.doesNotMatch(JSON.stringify(first), /s3cret/);

  setMcpServerExposure({ agentDir, cwd }, "global", "sprite", "deferred");
  const saved = readJson(globalPath) as {
    mcpServers: { sprite: Record<string, unknown> };
  };
  assert.equal(saved.mcpServers.sprite.exposure, "deferred");
  assert.deepEqual(saved.mcpServers.sprite.env, { SECRET: "s3cret" });
  assert.deepEqual(saved.mcpServers.sprite.toolExposure, {
    preflight: "direct",
    look: "direct",
    ignored: "bogus",
  });
  assert.equal(listMcpServers({ agentDir, cwd }).servers[0]?.exposure, "deferred");

  assert.throws(
    () => setMcpServerExposure({ agentDir, cwd }, "global", "sprite", "bogus" as never),
    /Invalid MCP exposure/,
  );
  assert.throws(
    () => setMcpServerExposure({ agentDir, cwd }, "global", "missing", "direct"),
    /does not define MCP server/,
  );
});

await test("per-tool exposure overrides persist, update and clear without touching other fields", () => {
  const { agentDir, cwd, globalPath } = setup();
  const original = {
    autoEnableCodemode: false,
    mcpServers: {
      sprite: {
        command: "node",
        args: ["server.mjs"],
        env: { SECRET: "s3cret" },
        description: "Pixel art tools",
        exposure: "deferred",
        toolExposure: { preflight: "direct", "look_*": "codemode" },
      },
    },
  };
  writeFileSync(globalPath, `${JSON.stringify(original, null, 2)}\n`);

  setMcpToolExposure({ agentDir, cwd }, "global", "sprite", "write_marker", "hidden");
  assert.deepEqual(readJson(globalPath), {
    ...original,
    mcpServers: {
      sprite: {
        ...original.mcpServers.sprite,
        toolExposure: {
          preflight: "direct",
          "look_*": "codemode",
          write_marker: "hidden",
        },
      },
    },
  });
  assert.deepEqual(listMcpServers({ agentDir, cwd }).servers[0]?.toolExposure, {
    preflight: "direct",
    "look_*": "codemode",
    write_marker: "hidden",
  });

  setMcpToolExposure({ agentDir, cwd }, "global", "sprite", "preflight", "codemode");
  setMcpToolExposure({ agentDir, cwd }, "global", "sprite", "look_*", null);
  setMcpToolExposure({ agentDir, cwd }, "global", "sprite", "write_marker", null);
  assert.deepEqual(readJson(globalPath), {
    ...original,
    mcpServers: {
      sprite: {
        ...original.mcpServers.sprite,
        toolExposure: { preflight: "codemode" },
      },
    },
  });
  setMcpToolExposure({ agentDir, cwd }, "global", "sprite", "preflight", null);
  assert.deepEqual(readJson(globalPath), {
    ...original,
    mcpServers: {
      sprite: {
        command: "node",
        args: ["server.mjs"],
        env: { SECRET: "s3cret" },
        description: "Pixel art tools",
        exposure: "deferred",
      },
    },
  });
  assert.equal(
    "toolExposure" in
      (readJson(globalPath) as { mcpServers: { sprite: Record<string, unknown> } }).mcpServers
        .sprite,
    false,
    "clearing the last override removes the empty toolExposure map",
  );

  assert.throws(
    () => setMcpToolExposure({ agentDir, cwd }, "global", "sprite", " ", "direct"),
    /must not be empty/,
  );
  assert.throws(
    () => setMcpToolExposure({ agentDir, cwd }, "global", "sprite", "x".repeat(129), "direct"),
    /1-128 characters/,
  );
  assert.throws(
    () => setMcpToolExposure({ agentDir, cwd }, "global", "sprite", "bad\u0000name", "direct"),
    /control characters/,
  );
  assert.throws(
    () =>
      setMcpToolExposure({ agentDir, cwd }, "global", "sprite", "write_marker", "bogus" as never),
    /Invalid MCP exposure/,
  );
  assert.throws(
    () => setMcpToolExposure({ agentDir, cwd }, "global", "missing", "write_marker", "direct"),
    /does not define MCP server/,
  );

  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(
    join(cwd, ".pi", "mcp.json"),
    JSON.stringify({ mcpServers: { local: { command: "node", exposure: "direct" } } }),
  );
  setMcpToolExposure({ agentDir, cwd }, "project", "local", "quiet_*", "hidden");
  assert.deepEqual(readJson(join(cwd, ".pi", "mcp.json")), {
    mcpServers: {
      local: { command: "node", exposure: "direct", toolExposure: { "quiet_*": "hidden" } },
    },
  });
});

await test("a file that does not parse is reported and never overwritten", () => {
  const { agentDir, cwd, globalPath } = setup();
  const broken = '{ "mcpServers": { "files": { "command": "npx", } ';
  writeFileSync(globalPath, broken);

  assert.throws(
    () => addMcpServer({ agentDir, cwd }, { name: "local", command: "node" }),
    /mcp\.json/,
  );
  assert.throws(() => setMcpServerEnabled({ agentDir, cwd }, "global", "files", false));
  assert.throws(() => removeMcpServer(agentDir, "files"));
  assert.equal(readFileSync(globalPath, "utf8"), broken);

  const listing = listMcpServers({ agentDir, cwd });
  assert.deepEqual(listing.servers, []);
  assert.equal(listing.errors.length, 1);
});

await test("new servers are validated and never replace an existing one", () => {
  const { agentDir, cwd, globalPath } = setup();
  assert.throws(() => addMcpServer({ agentDir, cwd }, { name: " ", command: "node" }), /name/);
  assert.throws(() => addMcpServer({ agentDir, cwd }, { name: "a", command: "  " }), /command/);
  assert.throws(
    () => addMcpServer({ agentDir, cwd }, { name: "a", url: "file:///etc/passwd" }),
    /URL/,
  );
  assert.throws(() => addMcpServer({ agentDir, cwd }, { name: "a", url: "not a url" }), /URL/);
  assert.equal(existsSync(globalPath), false, "nothing is written for rejected input");

  addMcpServer({ agentDir, cwd }, { name: "remote", url: "https://example.com/mcp" });
  assert.throws(
    () => addMcpServer({ agentDir, cwd }, { name: "remote", command: "node" }),
    /already exists/,
  );
  assert.deepEqual(readJson(globalPath), {
    mcpServers: { remote: { url: "https://example.com/mcp" } },
  });
});

await test("server names follow pi's rule and Object keys are ordinary names", () => {
  const { agentDir, cwd, globalPath } = setup();
  for (const name of ["my docs", "docs.v2", "docs/api", "dócs"]) {
    assert.throws(
      () => addMcpServer({ agentDir, cwd }, { name, command: "node" }),
      /Invalid MCP server name/,
    );
  }
  assert.equal(existsSync(globalPath), false, "nothing is written for rejected names");

  assert.equal(removeMcpServer(agentDir, "toString"), false);
  for (const name of ["toString", "constructor", "__proto__"]) {
    addMcpServer({ agentDir, cwd }, { name, command: "node" });
  }
  assert.deepEqual(savedNames(globalPath), ["toString", "constructor", "__proto__"]);
  assert.deepEqual(
    listMcpServers({ agentDir, cwd }).servers.map((server) => server.name),
    ["toString", "constructor", "__proto__"],
  );
  assert.throws(
    () => addMcpServer({ agentDir, cwd }, { name: "__proto__", command: "node" }),
    /already exists/,
  );

  setMcpServerEnabled({ agentDir, cwd }, "global", "__proto__", false);
  assert.equal(removeMcpServer(agentDir, "__proto__"), true);
  assert.equal(removeMcpServer(agentDir, "constructor"), true);
  assert.equal(removeMcpServer(agentDir, "hasOwnProperty"), false);
  assert.throws(
    () => setMcpServerEnabled({ agentDir, cwd }, "global", "valueOf", false),
    /does not define/,
  );
  assert.deepEqual(savedNames(globalPath), ["toString"]);
});

function savedNames(path: string): string[] {
  return Object.keys((readJson(path) as { mcpServers: object }).mcpServers);
}

await test("stdio arguments that look like credentials are masked in listings", () => {
  const { agentDir, cwd, globalPath } = setup();
  const args = [
    "-y",
    "@example/server",
    "--api-key",
    "ARG_SECRET_1",
    "--token=ARG_SECRET_2",
    "GITHUB_TOKEN=ARG_SECRET_3",
    "--header",
    "Authorization: Bearer ARG_SECRET_4",
    "--password",
    "--verbose",
    "--port",
    "8080",
    "LOG_LEVEL=debug",
    "https://example.com/data",
    "https://example.com/mcp?api_key=ARG_SECRET_5",
    "https://user:ARG_SECRET_6@example.com/mcp",
    "SERVER_URL=https://example.com/mcp?t=ARG_SECRET_7",
  ];
  writeFileSync(globalPath, JSON.stringify({ mcpServers: { tools: { command: "npx", args } } }));

  const [server] = listMcpServers({ agentDir, cwd }).servers;
  assert.deepEqual(server?.args, [
    "-y",
    "@example/server",
    "--api-key",
    "•••",
    "--token=•••",
    "GITHUB_TOKEN=•••",
    "--header",
    "Authorization: •••",
    "--password",
    "--verbose",
    "--port",
    "8080",
    "LOG_LEVEL=debug",
    "https://example.com/data",
    "https://example.com/mcp?…",
    "https://example.com/mcp",
    "SERVER_URL=https://example.com/mcp?…",
  ]);
  assert.doesNotMatch(JSON.stringify(server), /ARG_SECRET/);
  assert.deepEqual(
    (readJson(globalPath) as { mcpServers: { tools: { args: string[] } } }).mcpServers.tools.args,
    args,
    "the file keeps the real values",
  );
});

await test("a new server whose name differs from another only by - and _ is refused", () => {
  const { agentDir, cwd, globalPath } = setup();
  addMcpServer({ agentDir, cwd }, { name: "my-docs", command: "node" });
  assert.throws(
    () => addMcpServer({ agentDir, cwd }, { name: "my_docs", command: "node" }),
    /"my-docs" already exists/,
  );

  mkdirSync(join(cwd, ".pi"));
  writeFileSync(
    join(cwd, ".pi", "mcp.json"),
    JSON.stringify({ mcpServers: { "team-search": { command: "node" } } }),
  );
  assert.throws(
    () => addMcpServer({ agentDir, cwd }, { name: "team_search", command: "node" }),
    /"team-search" already exists/,
    "a clash with this project's file would make pi skip the project's server",
  );
  // The same name overrides the global server in pi, so it is not a clash.
  addMcpServer({ agentDir, cwd }, { name: "team-search", url: "https://example.com/mcp" });
  assert.deepEqual(savedNames(globalPath), ["my-docs", "team-search"]);
});

await test("a new global server is refused when it clashes with another open folder's", () => {
  const { agentDir, cwd, globalPath } = setup();
  const other = mkdtempSync(join(tmpdir(), "pi-gui-mcp-other-"));
  mkdirSync(join(other, ".pi"));
  writeFileSync(
    join(other, ".pi", "mcp.json"),
    JSON.stringify({ mcpServers: { "my-docs": { command: "node" } } }),
  );
  assert.throws(
    () => addMcpServer({ agentDir, cwd }, { name: "my_docs", command: "node" }, [other]),
    /"my-docs" already exists in .*pi-gui-mcp-other-/,
    "pi would skip the other folder's server once the global file has the new one",
  );
  addMcpServer({ agentDir, cwd }, { name: "my-docs", command: "node" }, [other]);
  assert.deepEqual(savedNames(globalPath), ["my-docs"]);
});

await test("listings name the servers pi skips, and why", () => {
  const { agentDir, cwd, globalPath } = setup();
  writeFileSync(
    globalPath,
    JSON.stringify({
      mcpServers: {
        "my-docs": { command: "node" },
        my_docs: { command: "node" },
        shared: { url: "https://example.com/mcp", auth: { provider: "radius" } },
      },
    }),
  );
  mkdirSync(join(cwd, ".pi"));
  writeFileSync(
    join(cwd, ".pi", "mcp.json"),
    JSON.stringify({
      mcpServers: {
        shared: { command: "node" },
        repo: { url: "https://example.com/repo", auth: { provider: "radius" } },
        both: { url: "https://example.com/both", command: "node", auth: { provider: "radius" } },
      },
    }),
  );

  const listing = listMcpServers({ agentDir, cwd });
  assert.deepEqual(
    listing.servers.map((server) => `${server.scope}:${server.name}`),
    [
      "global:my-docs",
      "global:my_docs",
      "global:shared",
      "project:shared",
      "project:repo",
      "project:both",
    ],
  );
  assert.equal(listing.errors.length, 3);
  assert.match(listing.errors[0] ?? "", /skips MCP server "my_docs".*clashes with "my-docs"/);
  assert.match(listing.errors[1] ?? "", /skips MCP server "repo".*only allowed in the global/);
  // pi takes a server with both a url and a command as http.
  assert.match(listing.errors[2] ?? "", /skips MCP server "both".*only allowed in the global/);
  assert.equal(
    listing.servers.find((server) => server.name === "shared" && server.scope === "global")
      ?.hasHiddenSettings,
    true,
    "a server signed in through a provider has settings removing it would lose",
  );
});

await test("a description is saved when given and listed with the server", () => {
  const { agentDir, cwd, globalPath } = setup();
  addMcpServer(
    { agentDir, cwd },
    { name: "docs", description: "  Searches the team's docs ", url: "https://example.com/mcp" },
  );
  addMcpServer({ agentDir, cwd }, { name: "files", description: "  ", command: "node" });
  assert.deepEqual(readJson(globalPath), {
    mcpServers: {
      docs: { url: "https://example.com/mcp", description: "Searches the team's docs" },
      files: { command: "node" },
    },
  });
  assert.deepEqual(
    listMcpServers({ agentDir, cwd }).servers.map((server) => server.description),
    ["Searches the team's docs", undefined],
  );
});
