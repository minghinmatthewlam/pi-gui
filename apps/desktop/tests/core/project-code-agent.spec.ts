import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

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
  return password.split("").reverse().join("");
}
`;

const SESSION_TS = `import { verifySession } from "./auth";

export function restoreSession(user: string): boolean {
  return verifySession(user);
}
`;

test("agent uses the deferred code tool to batch outline, def and refs", async () => {
  test.setTimeout(150_000);
  let step = 0;
  const server = await startScriptedOpenAiServer(() => {
    switch (++step) {
      case 1:
        return { tool: "tool_search", args: { query: "code map refs", limit: 1 } };
      case 2:
        return {
          tool: "code",
          args: {
            action: "run",
            steps: [
              { action: "outline", path: "src/auth.ts" },
              { action: "def", symbol: "verifySession" },
              { action: "refs", symbol: "verifySession" },
            ],
          },
        };
      default:
        return {
          text: "verifySession is declared in src/auth.ts and used by src/session.ts.",
        };
    }
  });

  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("project-code-agent");
  await mkdir(join(workspace, "src"), { recursive: true });
  await writeFile(join(workspace, "src", "auth.ts"), AUTH_TS);
  await writeFile(join(workspace, "src", "crypto.ts"), CRYPTO_TS);
  await writeFile(join(workspace, "src", "session.ts"), SESSION_TS);
  await mkdir(join(workspace, "node_modules", "noise"), { recursive: true });
  await writeFile(
    join(workspace, "node_modules", "noise", "index.js"),
    "export function verifySession() { return 'noise'; }\n",
  );
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "strata",
      defaultModel: "scripted",
      enabledModels: ["strata/scripted"],
      retry: { enabled: true, maxRetries: 3, baseDelayMs: 20 },
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        strata: {
          baseUrl: server.baseUrl,
          api: "openai-completions",
          apiKey: "unused",
          models: [{ id: "scripted", contextWindow: 32768, maxTokens: 4096 }],
        },
      },
    }),
  );

  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Code navigation");
    const composer = window.getByTestId("composer");
    await composer.fill("Find where verifySession is declared and referenced using the code tool.");
    await composer.press("Enter");
    await expect(window.getByTestId("transcript")).toContainText(
      "verifySession is declared in src/auth.ts and used by src/session.ts.",
      { timeout: 60_000 },
    );

    // Deferred tool: loaded by tool_search, then one batched run call.
    expect(server.requests).toHaveLength(3);
    expect(server.requests[0]?.toolNames).not.toContain("code");
    expect(server.requests.some((request) => request.toolNames.includes("code"))).toBe(true);
    const toolResults = server.requests
      .flatMap((request) => request.messages)
      .filter((message) => message.role === "tool")
      .map((message) => message.content)
      .join("\n");
    expect(toolResults).toContain('"ok":true');
    expect(toolResults).toContain('"line":14');
    expect(toolResults).toContain('"path":"src/session.ts"');
    expect(toolResults).not.toContain("node_modules");
  } finally {
    await harness.close();
    await server.close();
  }
});
