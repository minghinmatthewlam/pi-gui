import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  selectSidePanel,
} from "../helpers/electron-app";

const PAGE = `<!doctype html>
<html><body>
  <h1>Cloud browser</h1>
  <input id="name" aria-label="Name">
  <p id="echo"></p>
  <script>
    document.getElementById("name").addEventListener("input", (event) => {
      document.getElementById("echo").textContent = "Hello " + event.target.value;
    });
  </script>
</body></html>`;

const CLOUD_PROVIDER = process.env.PI_PROVIDER?.trim() || "opencode1";
const CLOUD_MODEL = process.env.PI_MODEL?.trim() || "deepseek-v4.1-flash";

interface SessionUsage {
  calls: number;
  input: number;
  cacheRead: number;
  output: number;
  tokens: number;
  tools: string[];
  errors: string[];
}

async function readCloudProvider(): Promise<Record<string, unknown> | undefined> {
  const agentConfigDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  try {
    const parsed = JSON.parse(await readFile(join(agentConfigDir, "models.json"), "utf8")) as {
      providers?: Record<string, Record<string, unknown>>;
    };
    const config = parsed.providers?.[CLOUD_PROVIDER];
    if (!config) return undefined;
    const models = Array.isArray(config.models) ? (config.models as { id?: string }[]) : [];
    if (!models.some((model) => model.id === CLOUD_MODEL)) return undefined;
    return config;
  } catch {
    return undefined;
  }
}

async function sessionUsage(agentDir: string): Promise<SessionUsage> {
  const usage: SessionUsage = {
    calls: 0,
    input: 0,
    cacheRead: 0,
    output: 0,
    tokens: 0,
    tools: [],
    errors: [],
  };
  const root = join(agentDir, "sessions");
  const files: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry);
      try {
        if ((await stat(path)).isDirectory()) await walk(path);
        else if (entry.endsWith(".jsonl")) files.push(path);
      } catch {
        // ignored
      }
    }
  };
  await walk(root);
  for (const file of files) {
    const text = await readFile(file, "utf8");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let entry: { type?: string; message?: Record<string, unknown> };
      try {
        entry = JSON.parse(line) as typeof entry;
      } catch {
        continue;
      }
      if (entry.type !== "message" || !entry.message) continue;
      const message = entry.message;
      if (message.role === "assistant") {
        usage.calls += 1;
        const raw = (message.usage ?? {}) as Record<string, number>;
        usage.input += Number(raw.input ?? 0);
        usage.cacheRead += Number(raw.cacheRead ?? 0);
        usage.output += Number(raw.output ?? 0);
        const content = Array.isArray(message.content)
          ? (message.content as { type?: string; name?: string }[])
          : [];
        for (const part of content) {
          if ((part.type === "toolCall" || part.type === "tool_call") && part.name)
            usage.tools.push(part.name);
        }
      }
      if (message.role === "toolResult" && message.isError)
        usage.errors.push(String(message.toolName ?? "unknown"));
    }
  }
  usage.tokens = usage.input + usage.cacheRead + usage.output;
  return usage;
}

test("Cloud model Electron сценарий: открывает страницу, заполняет #name=Ann, отвечает Hello Ann", async () => {
  test.setTimeout(240_000);
  const cloud = await readCloudProvider();
  test.skip(
    !cloud,
    `Cloud provider ${CLOUD_PROVIDER}/${CLOUD_MODEL} is not configured in ~/.pi/agent/models.json.`,
  );
  if (!cloud) return;
  const httpServer = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(PAGE);
  });
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const localUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/`;

  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("cloud-browser");
  await mkdir(workspace, { recursive: true });
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: CLOUD_PROVIDER,
      defaultModel: CLOUD_MODEL,
      enabledModels: [`${CLOUD_PROVIDER}/${CLOUD_MODEL}`],
      retry: { enabled: true, maxRetries: 2, baseDelayMs: 250 },
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({ providers: { [CLOUD_PROVIDER]: cloud } }),
  );

  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "0" },
    testMode: "background",
  });
  const started = Date.now();
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Cloud browser");
    await selectSidePanel(window, "Browser");
    const composer = window.getByTestId("composer");
    await composer.fill(
      `Call tool_search with query "browser" to load the browser tool. Then use the browser tool (action run) to open ${localUrl}, fill #name with "Ann", and read the text of #echo. Finally reply with exactly that text and nothing else.`,
    );
    await composer.press("Enter");
    await expect(window.getByTestId("transcript")).toContainText("Hello Ann", {
      timeout: 180_000,
    });
    const guestText = await harness.electronApp.evaluate(async ({ webContents }) => {
      const guest = webContents
        .getAllWebContents()
        .find((contents) => contents.getURL().startsWith("http://127.0.0.1:"));
      if (!guest) return null;
      return (await guest.executeJavaScript(
        "document.getElementById('echo').textContent",
      )) as string;
    });
    expect(guestText).toBe("Hello Ann");
    await expect(window.getByTestId("browser-url")).toHaveValue(localUrl);

    const usage = await sessionUsage(agentDir);
    console.log(
      "CLOUD_BROWSER_METRICS",
      JSON.stringify({
        provider: CLOUD_PROVIDER,
        model: CLOUD_MODEL,
        wallMs: Date.now() - started,
        ...usage,
      }),
    );
    expect(usage.tools).toContain("browser");
  } finally {
    await harness.close();
    await serverClose(httpServer);
  }
});

function serverClose(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}
