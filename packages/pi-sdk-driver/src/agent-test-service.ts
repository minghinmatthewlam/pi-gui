import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, open, access } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export function assertAgentTestHealth(value: unknown): void {
  const health = value as {
    ok?: boolean;
    service?: string;
    apiVersion?: number;
    fresh?: boolean;
  } | null;
  if (!health?.ok || health.service !== "pigui-agent-test" || health.apiVersion !== 3)
    throw Error(
      "Несовместимая версия API Agent Test. Обновите и перезапустите сервис (требуется API 3).",
    );
  if (health.fresh !== true)
    throw Error(
      "Agent Test устарел относительно кода на диске. Перезапустите сервис перед новым прогоном.",
    );
}

export function agentTestBaseUrl(): URL {
  const url = new URL(process.env.PI_GUI_SELF_CHECK_URL || "http://127.0.0.1:8787");
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw Error("Self-check service must use an http localhost/loopback URL.");
  return url;
}
export function agentTestRoot(): string {
  const configured = process.env.PI_GUI_SELF_CHECK_ROOT?.trim();
  if (!configured)
    throw Error(
      "Agent Test is not configured. Set PI_GUI_SELF_CHECK_ROOT to the installed service directory.",
    );
  return path.resolve(configured);
}

/** Self-check runs keep their sessions under the service, never in the user's ~/.pi/agent. */
export function agentTestAgentDir(root: string): string {
  return path.join(root, "data", "agent");
}

/**
 * The service spawns the app that runs the check; that app resolves its agent dir from this env.
 * The chat model and its credentials arrive in the run request, so no user config is needed here.
 */
export function agentTestServiceEnv(
  root: string,
  base: NodeJS.ProcessEnv,
  port: string,
  parentPid: number,
): NodeJS.ProcessEnv {
  return {
    ...base,
    ELECTRON_RUN_AS_NODE: "1",
    PORT: port || "80",
    ATS_PARENT_PID: String(parentPid),
    PI_CODING_AGENT_DIR: agentTestAgentDir(root),
  };
}

/** Host-owned lifecycle. Reusing an independent service never transfers ownership. */
export class AgentTestService {
  private child: ChildProcess | undefined;
  private starting: Promise<void> | undefined;
  private stopping = false;
  constructor(private readonly options: { root: string; baseUrl: string }) {}
  get ownedPid(): number | undefined {
    return this.child?.pid;
  }
  async ensure(): Promise<void> {
    if (this.stopping) throw Error("PIGUI is closing; self-check cannot start.");
    if (!this.starting)
      this.starting = this.start().finally(() => {
        this.starting = undefined;
      });
    return this.starting;
  }
  private async ready(): Promise<boolean> {
    let response: Response;
    try {
      response = await fetch(new URL("/api/health", this.options.baseUrl), {
        signal: AbortSignal.timeout(1500),
        redirect: "error",
      });
    } catch {
      return false;
    }
    const body: unknown = await response.json().catch(() => null);
    assertAgentTestHealth(body);
    if (!response.ok) throw Error(`Agent Test health HTTP ${response.status}`);
    return true;
  }
  private async start(): Promise<void> {
    if (await this.ready()) return;
    const root = this.options.root;
    try {
      await access(path.join(root, "server.js"));
    } catch {
      throw Error(`Agent Test не установлен: ${root}. Укажите PI_GUI_SELF_CHECK_ROOT.`);
    }
    if (this.stopping) throw Error("PIGUI is closing.");
    if (!this.child) {
      await mkdir(path.join(root, "data"), { recursive: true });
      await mkdir(agentTestAgentDir(root), { recursive: true });
      const output = await open(path.join(root, "data/server.stdout.log"), "a");
      const errors = await open(path.join(root, "data/server.stderr.log"), "a");
      try {
        const child = spawn(process.execPath, [path.join(root, "server.js")], {
          cwd: root,
          windowsHide: true,
          env: agentTestServiceEnv(
            root,
            process.env,
            new URL(this.options.baseUrl).port,
            process.pid,
          ),
          stdio: ["ignore", output.fd, errors.fd, "ipc"],
        });
        this.child = child;
        child.on("error", () => {
          if (this.child === child) this.child = undefined;
        });
        child.on("exit", () => {
          if (this.child === child) this.child = undefined;
        });
      } finally {
        await output.close();
        await errors.close();
      }
    }
    for (let i = 0; i < 100; i++) {
      if (await this.ready()) return;
      if (!this.child || this.stopping) break;
      await delay(100);
    }
    await this.stopChild();
    throw Error(
      `Не удалось запустить Agent Test. Проверьте ${path.join(root, "data/server.stderr.log")}`,
    );
  }
  private async stopChild(): Promise<void> {
    const child = this.child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill();
      }, 4000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      if (child.exitCode !== null) {
        clearTimeout(timer);
        resolve();
        return;
      }
      if (child.connected) child.send({ type: "shutdown" }, () => {});
      else child.kill();
    });
    if (this.child === child) this.child = undefined;
  }
  async stop(): Promise<void> {
    this.stopping = true;
    await this.starting?.catch(() => {});
    await this.stopChild();
  }
}
let service: AgentTestService | undefined;
let serviceKey = "";
export async function ensureAgentTestService(): Promise<void> {
  const base = agentTestBaseUrl();
  const key = agentTestRoot() + base.href;
  if (!service || key !== serviceKey) {
    if (service?.ownedPid)
      throw Error("Настройки Agent Test изменены; сначала завершите принадлежащий PIGUI сервис.");
    service = new AgentTestService({ root: agentTestRoot(), baseUrl: base.href });
    serviceKey = key;
  }
  await service.ensure();
}
export async function stopAgentTestService(): Promise<void> {
  await service?.stop();
}
