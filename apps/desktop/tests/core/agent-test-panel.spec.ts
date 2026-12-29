import { expect, test } from "@playwright/test";
import { copyFile, mkdir, writeFile, readFile, access, rename } from "node:fs/promises";
import path from "node:path";
import { createServer } from "node:net";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  createNamedThread,
  selectSession,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

async function panelFixture() {
  const provider = await startScriptedOpenAiServer(() => ({
    text: "Infrastructure fixture. No solution.",
  }));
  const userData = await makeUserDataDir();
  const agentDir = path.join(userData, "agent");
  await mkdir(agentDir, { recursive: true });
  await writeFile(path.join(agentDir, "auth.json"), "{}");
  await writeFile(
    path.join(agentDir, "settings.json"),
    JSON.stringify({
      packages: [],
      defaultProvider: "lmstudio",
      defaultModel: "scripted",
      enabledModels: ["lmstudio/scripted"],
    }),
  );
  await writeFile(
    path.join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        lmstudio: {
          baseUrl: provider.baseUrl,
          api: "openai-completions",
          apiKey: "fixture-private-key",
          models: [{ id: "scripted", contextWindow: 32768, maxTokens: 4096 }],
        },
      },
    }),
  );
  const serviceRoot = path.join(userData, "agent-test-service");
  await mkdir(serviceRoot, { recursive: true });
  await copyFile(
    path.resolve(__dirname, "../helpers/fixtures/agent-test-server.cjs"),
    path.join(serviceRoot, "server.js"),
  );
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  if (!address || typeof address === "string") throw Error("Missing port");
  const port = address.port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const workspace = await makeWorkspace("agent-test-panel");
  const harness = await launchDesktop(userData, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    testMode: "foreground",
    envOverrides: {
      PI_GUI_LOCAL_ONLY: "1",
      PI_GUI_SELF_CHECK_ROOT: serviceRoot,
      PI_GUI_SELF_CHECK_URL: `http://127.0.0.1:${port}`,
    },
  });
  return { provider, userData, serviceRoot, port, harness };
}

test("Agent Test opens like Settings, starts its service lazily, shows logs and stops owned service on quit", async () => {
  test.setTimeout(120000);
  const { provider, serviceRoot, port, harness } = await panelFixture();
  let ownedPid: number | undefined;
  try {
    const window = await harness.firstWindow();
    // Agent Test moved from the sidebar into Settings → Tests.
    if (!(await window.getByTestId("settings-surface").isVisible())) {
      await window.getByRole("button", { name: "Settings", exact: true }).click();
    }
    const entry = window.getByRole("button", { name: "Agent Test", exact: true });
    await expect(entry).toBeVisible();
    await entry.click();
    await expect(window.getByTestId("agent-test-surface")).toBeVisible();
    await expect(window.getByRole("button", { name: "Запустить тесты" })).toBeDisabled();
    await expect(window.getByText("Проверки ещё не запускались")).toBeVisible();
    await expect(access(path.join(serviceRoot, "data/server.pid"))).rejects.toThrow();
    await window.getByRole("button", { name: /Back to app/ }).click();
    await createNamedThread(window, "Agent Test UI proof");
    await window.getByTestId("composer").fill("Несохранённый черновик перед Agent Test");
    if (!(await window.getByTestId("settings-surface").isVisible())) {
      await window.getByRole("button", { name: "Settings", exact: true }).click();
    }
    await window.getByRole("button", { name: "Agent Test", exact: true }).click();
    await expect(window.getByText("Модель чата: scripted")).toBeVisible();
    await window.getByRole("button", { name: "Запустить тесты" }).click();
    await expect(window.getByText(/Сервис на связи/)).toBeVisible();
    await expect(window.getByTestId("agent-test-log")).toContainText(/PIGUI|сборки|TAP/);
    const history = JSON.parse(
      await readFile(path.join(serviceRoot, "data/runs/runs.json"), "utf8"),
    ) as { model: { id: string }; stages: unknown[] }[];
    expect(history[0]?.model.id).toBe("scripted");
    expect(history[0]?.stages).toHaveLength(5);
    expect(await window.getByTestId("agent-test-surface").innerText()).not.toContain(
      "fixture-private-key",
    );
    ownedPid = Number(await readFile(path.join(serviceRoot, "data/server.pid"), "utf8"));
    await window.screenshot({
      path: test.info().outputPath("agent-test-running.png"),
      fullPage: true,
    });
    await window.getByRole("button", { name: "Остановить прогон" }).click();
    await expect(window.getByRole("button", { name: "Остановить прогон" })).toHaveCount(0);
    await expect(window.getByTestId("agent-test-surface")).toContainText("Прогон остановлен");
    const planned = await fetch(`http://127.0.0.1:${port}/api/changes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "UI · проверка нового поведения",
        expectations: [
          {
            id: "F1",
            behavior: "Новая функция сохраняет правильный результат",
            errors: ["Отсутствующий вход объясняется пользователю"],
            tests: ["packages/pi-sdk-driver/test/agent-self-check.test.mts"],
            cases: [
              {
                file: "packages/pi-sdk-driver/test/agent-self-check.test.mts",
                name: "self-check sends current chat model and resolved session auth, returns run handle without credentials",
              },
            ],
          },
        ],
      }),
    });
    expect(planned.status).toBe(201);
    await expect(window.getByTestId("agent-test-change")).toContainText(
      "Новая функция сохраняет правильный результат",
    );
    await expect(window.getByTestId("agent-test-change")).toContainText("Готовность изменения");
    await expect(window.getByTestId("agent-test-change")).toContainText("Не подтверждена");
    await window.getByRole("button", { name: "Запустить исходный прогон" }).click();
    await expect(window.getByRole("button", { name: "Остановить прогон" })).toBeVisible();
    const changes = (await (await fetch(`http://127.0.0.1:${port}/api/changes`)).json()) as {
      changes: { baseline?: { run: { model: { id: string }; change: { phase: string } } } }[];
    };
    expect(changes.changes[0]?.baseline?.run.model.id).toBe("scripted");
    expect(changes.changes[0]?.baseline?.run.change.phase).toBe("baseline");
    await window.getByRole("button", { name: "Остановить прогон" }).click();
    await expect(window.getByRole("button", { name: "Остановить прогон" })).toHaveCount(0);
    await expect(
      window
        .getByTestId("agent-test-change")
        .getByRole("button", { name: "Остановлен · открыть журнал" }),
    ).toBeVisible();
    await window.screenshot({
      path: test.info().outputPath("agent-test-change.png"),
      fullPage: true,
    });
    await writeFile(path.join(serviceRoot, "data/health-mode"), "incompatible");
    await expect(window.getByTestId("agent-test-surface")).toContainText(
      "Несовместимая версия API",
    );
    await expect(window.getByTestId("agent-test-change")).toContainText(
      "UI · проверка нового поведения",
    );
    await expect(window.getByRole("button", { name: "Запустить тесты" })).toBeDisabled();
    await window.screenshot({ path: test.info().outputPath("agent-test-incompatible.png") });
    await writeFile(path.join(serviceRoot, "data/health-mode"), "stale");
    await expect(window.getByTestId("agent-test-surface")).toContainText(
      "устарел относительно кода",
    );
    await writeFile(path.join(serviceRoot, "data/health-mode"), "fresh");
    await expect(window.getByTestId("agent-test-surface")).toContainText("Сервис на связи");
    await expect(window.getByRole("button", { name: "Запустить тесты" })).toBeEnabled();
    await window.getByRole("button", { name: /Back to app/ }).click();
    // Agent Test is opened from Settings, so Back returns to Settings, not the chat.
    await expect(window.getByTestId("settings-surface")).toBeVisible();
    await selectSession(window, "Agent Test UI proof");
    await expect(window.getByTestId("composer")).toBeVisible();
    await expect(window.getByTestId("composer")).toHaveValue(
      "Несохранённый черновик перед Agent Test",
    );
  } finally {
    await harness.close();
    await provider.close();
  }
  expect(ownedPid).toBeTruthy();
  await expect
    .poll(() => {
      try {
        process.kill(ownedPid!, 0);
        return true;
      } catch {
        return false;
      }
    })
    .toBe(false);
});

test("Agent Test explains report states and keeps offline export available", async () => {
  test.setTimeout(120000);
  const { provider, serviceRoot, port, harness, userData } = await panelFixture();
  const state = (mode: "ready" | "not-ready" | "unverified" | "missing") => {
    const run = {
      id: "fixture-1",
      status: "completed",
      createdAt: "2026-12-03T00:00:00Z",
      model: { id: "scripted" },
      metrics: { tokens: 125, knownTokens: 125 },
      change: { id: "state-change", phase: "verify" },
      stages: [
        {
          id: "model",
          title: "Model",
          name: "Model",
          status: "completed",
          metrics: {
            passed: mode === "not-ready" ? 0 : 1,
            failed: mode === "not-ready" ? 9 : 0,
            tokens: 125,
          },
        },
      ],
    };
    const report = {
      completion: "completed",
      readiness: mode === "missing" ? "unverified" : mode,
      regressions: {
        status: mode === "not-ready" ? "found" : mode === "ready" ? "none" : "unverified",
        items: mode === "not-ready" ? [{ id: "new-regression", stageId: "model" }] : [],
        preExistingFailures: mode === "not-ready" ? [{ id: "old-failure", stageId: "model" }] : [],
      },
      expectations: [
        {
          id: "F1",
          status: mode === "ready" ? "passed" : mode === "not-ready" ? "failed" : "unverified",
        },
      ],
      missing: mode === "unverified" ? ["Нет независимого подтверждения"] : [],
    };
    const change = {
      id: "state-change",
      title: "State coverage",
      createdAt: run.createdAt,
      expectations: [
        {
          id: "F1",
          behavior: "Expected behavior",
          errors: ["Missing input"],
          tests: ["feature.test.mts"],
        },
      ],
      baseline: { run: { ...run, id: "baseline" }, valid: true },
      red: { run: { ...run, id: "red" }, valid: true, observed: true },
      verify: { run, valid: true },
      ...(mode === "missing" ? {} : { report }),
    };
    return { runs: [run], changes: [change] };
  };
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Agent Test states");
    if (!(await window.getByTestId("settings-surface").isVisible())) {
      await window.getByRole("button", { name: "Settings", exact: true }).click();
    }
    await window.getByRole("button", { name: "Agent Test", exact: true }).click();
    await window.getByRole("button", { name: "Запустить тесты" }).click();
    await expect(window.getByTestId("agent-test-log")).toContainText("PIGUI fixture log");
    const change = window.getByTestId("agent-test-change");
    const setState = async (mode: "ready" | "not-ready" | "unverified" | "missing") =>
      writeFile(path.join(serviceRoot, "data/view-state.json"), JSON.stringify(state(mode)));
    await setState("ready");
    await expect(change).toContainText("Заявленные проверки пройдены");
    await expect(window.getByTestId("agent-test-tokens")).toContainText("125");
    await expect(
      change.getByRole("button", { name: "Добавить проверки в постоянный набор" }),
    ).toBeEnabled();
    await setState("not-ready");
    await expect(window.locator('.agent-test__stages [data-status="failed"]')).toContainText(
      "ошибок: 9",
    );
    await expect(change).toContainText("Есть ошибки");
    await expect(change).toContainText("new-regression");
    await change.getByText(/Проблемы, существовавшие до изменения/).click();
    await expect(change.getByText("model: old-failure", { exact: true })).toBeVisible();
    await expect(
      change.getByRole("button", { name: "Добавить проверки в постоянный набор" }),
    ).toHaveCount(0);
    await setState("unverified");
    await expect(change).toContainText("Не подтверждена");
    await setState("missing");
    await expect(change).toContainText("В старой записи нет отчёта");
    await setState("ready");
    await expect(change).toContainText("Заявленные проверки пройдены");
    await fetch(`http://127.0.0.1:${port}/__fixture__/shutdown`, { method: "POST" });
    await expect(window.getByTestId("agent-test-surface")).toContainText("Сервис выключен");
    await expect(
      change.getByRole("button", { name: "Добавить проверки в постоянный набор" }),
    ).toBeDisabled();
    const destination = path.join(userData, "offline-agent-test.txt");
    await harness.electronApp.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, destination);
    await window.getByRole("button", { name: "Скачать отчёт" }).click();
    await expect
      .poll(() => readFile(destination, "utf8").catch(() => ""))
      .toContain("PIGUI fixture log");
    await rename(path.join(serviceRoot, "server.js"), path.join(serviceRoot, "server.js.disabled"));
    await expect(window.getByTestId("agent-test-surface")).toContainText(
      "Agent Test не установлен",
    );
    await expect(window.getByRole("button", { name: "Запустить тесты" })).toBeDisabled();
    await expect(window.getByRole("button", { name: "Скачать отчёт" })).toBeEnabled();
    await window.screenshot({ path: test.info().outputPath("agent-test-offline.png") });
  } finally {
    await harness.close();
    await provider.close();
  }
});
