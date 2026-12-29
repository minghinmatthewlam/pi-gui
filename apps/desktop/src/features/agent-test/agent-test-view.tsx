import { useEffect, useRef, useState } from "react";
import type { PiDesktopApi } from "../../../contracts/ipc";
import type { AgentTestRun, AgentTestStatus, AgentTestChange } from "../../../contracts/agent-test";
import { ChangeReport } from "./change-report";
import { SecondarySurface } from "../../app/secondary-surface";
import { TerminalIcon } from "../../ui/icons";
import { stageOutcome, stageCheckCounts } from "./stage-outcome";

const labels: Record<AgentTestStatus, string> = {
  queued: "В очереди",
  pending: "Ожидает",
  running: "Выполняется",
  completed: "Завершён",
  incomplete: "Не завершён",
  cancelled: "Остановлен",
};
const stamp = (date?: string) => (date ? new Date(date).toLocaleString("ru-RU") : "—");
const time = (ms: number) =>
  ms < 60000
    ? `${Math.floor(ms / 1000)} с`
    : `${Math.floor(ms / 60000)} мин ${Math.floor((ms % 60000) / 1000)} с`;
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function AgentTestView({
  api,
  modelName,
  onBack,
}: {
  api: PiDesktopApi;
  modelName?: string;
  onBack: () => void;
}) {
  const [runs, setRuns] = useState<AgentTestRun[]>([]);
  const [changes, setChanges] = useState<AgentTestChange[]>([]);
  const [selected, setSelected] = useState("");
  const [stageId, setStageId] = useState("");
  const [online, setOnline] = useState(false);
  const [serviceProblem, setServiceProblem] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [updated, setUpdated] = useState("");
  const [log, setLog] = useState("");
  const [query, setQuery] = useState("");
  const [follow, setFollow] = useState(true);
  const [more, setMore] = useState(false);
  const [totalBytes, setTotalBytes] = useState(0);
  const [selectionPaused, setSelectionPaused] = useState(false);
  const output = useRef<HTMLPreElement>(null);
  const cursor = useRef(0);
  const loadMore = useRef<() => void>(() => {});
  const refresh = async () => {
    const result = await api.agentTest({ action: "overview" });
    setRuns(result.runs || []);
    setChanges(result.changes || []);
    setOnline(Boolean(result.online));
    setServiceProblem(result.problem || "");
    setUpdated(new Date().toLocaleTimeString("ru-RU"));
  };
  useEffect(() => {
    let disposed = false;
    let inFlight = false;
    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await api.agentTest({ action: "overview" });
        if (!disposed) {
          setRuns(result.runs || []);
          setChanges(result.changes || []);
          setOnline(Boolean(result.online));
          setServiceProblem(result.problem || "");
          setUpdated(new Date().toLocaleTimeString("ru-RU"));
        }
      } catch (error) {
        if (!disposed) setError(errorText(error));
      } finally {
        inFlight = false;
        if (!disposed) setLoading(false);
      }
    };
    poll().catch((error: unknown) => setError(errorText(error)));
    const timer = setInterval(() => {
      poll().catch((error: unknown) => setError(errorText(error)));
    }, 2000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [api]);
  const run =
    runs.find((item) => item.id === selected) ||
    runs.find((item) => item.status === "running") ||
    runs.at(-1);
  const stage =
    run?.stages.find((item) => item.id === stageId) ||
    run?.stages.find((item) => item.status === "running") ||
    run?.stages[0];
  const runId = run?.id;
  const actualStageId = stage?.id;
  useEffect(() => {
    if (runId && actualStageId && !stageId) setStageId(actualStageId);
  }, [runId, actualStageId, stageId]);
  useEffect(() => {
    let disposed = false;
    let inFlight = false;
    cursor.current = 0;
    setLog("");
    setQuery("");
    setMore(false);
    setTotalBytes(0);
    const poll = async () => {
      if (!runId || !actualStageId || inFlight) return;
      inFlight = true;
      try {
        const data = await api.agentTest({
          action: "logs",
          runId,
          stageId: actualStageId,
          offset: cursor.current,
        });
        if (!disposed) {
          cursor.current = data.cursor || 0;
          setLog((previous) => (previous + (data.text || "")).slice(-500000));
          setMore(Boolean(data.hasMore));
          setTotalBytes(data.totalBytes || 0);
        }
      } catch (error) {
        if (!disposed) setError(errorText(error));
      } finally {
        inFlight = false;
      }
    };
    loadMore.current = () => {
      poll().catch((error: unknown) => setError(errorText(error)));
    };
    poll().catch((error: unknown) => setError(errorText(error)));
    const timer = setInterval(() => {
      poll().catch((error: unknown) => setError(errorText(error)));
    }, 2000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [api, runId, actualStageId]);
  const displayed = query
    ? log
        .split("\n")
        .filter((line) => line.toLowerCase().includes(query.toLowerCase()))
        .join("\n")
    : log;
  useEffect(() => {
    const node = output.current;
    if (!node) return;
    const next =
      displayed ||
      (query ? "В загруженной части совпадений нет." : "Вывод появится после начала этапа.");
    if (node.textContent === next) return;
    const selection = window.getSelection();
    const paused = Boolean(
      selection &&
      !selection.isCollapsed &&
      (node.contains(selection.anchorNode) || node.contains(selection.focusNode)),
    );
    if (paused) {
      if (!selectionPaused) setSelectionPaused(true);
      return;
    }
    if (selectionPaused) setSelectionPaused(false);
    const scroll = node.scrollTop;
    node.textContent = next;
    node.scrollTop = follow ? node.scrollHeight : scroll;
  });
  const perform = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
      await refresh();
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  const download = () =>
    perform(async () => {
      if (!run) return;
      await api.agentTest({ action: "download", runId: run.id });
    });
  const active = run?.stages.find((item) => item.status === "running");
  const completed = run?.stages.filter((item) => item.status === "completed").length || 0;
  const comparison = run?.stages.find((item) => item.id === "runtime")?.metrics;
  const nav = [...runs].reverse().map((item) => ({
    id: item.id,
    title: `${new Date(item.createdAt).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })} · ${labels[item.status]}`,
    group: "Последние прогоны",
    icon: <TerminalIcon />,
    keywords: [item.id, stamp(item.createdAt), item.model?.id || ""],
  }));
  return (
    <SecondarySurface
      title="Agent Test"
      testId="agent-test-surface"
      onBack={onBack}
      navItems={nav}
      activeNavId={run?.id}
      onSelectNav={(id) => {
        setSelected(id);
        setStageId("");
      }}
    >
      <section className="agent-test">
        <header className="agent-test__header">
          <div>
            <h1>Agent Test</h1>
            <p>Самопроверка PIGUI на модели текущего чата</p>
          </div>
          <button
            className="agent-test__primary"
            disabled={!modelName || busy || Boolean(serviceProblem)}
            title={serviceProblem || (!modelName ? "Откройте чат и выберите модель" : undefined)}
            onClick={() => {
              perform(async () => {
                const result = await api.agentTest({ action: "run" });
                setRuns(result.runs || []);
                setSelected(result.runs?.at(-1)?.id || "");
                setStageId("");
              }).catch((error: unknown) => setError(errorText(error)));
            }}
          >
            {busy ? "Подождите…" : "Запустить тесты"}
          </button>
        </header>
        <div className="agent-test__connection">
          <span>{modelName ? `Модель чата: ${modelName}` : "Откройте чат и выберите модель"}</span>
          <span>
            {serviceProblem ||
              (online ? "Сервис на связи" : "Сервис выключен · запустится вместе с тестами")}
            {updated ? ` · ${updated}` : ""}
          </span>
        </div>
        {error ? (
          <p role="alert" className="agent-test__error">
            {error}
          </p>
        ) : null}
        <ChangeReport
          change={changes.find((change) => change.id === run?.change?.id) || changes.at(-1)}
          canRun={Boolean(modelName) && !serviceProblem}
          online={online}
          busy={busy}
          onPhase={(action, changeId) => {
            perform(async () => {
              const result = await api.agentTest({ action, changeId });
              setRuns(result.runs || []);
              setChanges(result.changes || []);
              setSelected(result.runs?.at(-1)?.id || "");
              setStageId("");
            }).catch((error: unknown) => setError(errorText(error)));
          }}
          onSelectRun={(id) => {
            if (runs.some((run) => run.id === id)) {
              setSelected(id);
              setStageId("");
            } else
              setError(
                "Журнал удалён по правилу хранения двух прогонов. Итоги этой фазы сохранены в отчёте изменения.",
              );
          }}
          onPromote={(changeId) => {
            perform(() => api.agentTest({ action: "promote", changeId })).catch((error: unknown) =>
              setError(errorText(error)),
            );
          }}
        />
        {loading ? (
          <p role="status">Читаем историю…</p>
        ) : !run ? (
          <div className="agent-test__empty">
            <h2>Проверки ещё не запускались</h2>
            <p>
              Все пять этапов выполняются по очереди. Здесь появятся ход работы, результаты и
              журналы. Запустить их можно кнопкой выше или попросить агента в чате.
            </p>
          </div>
        ) : (
          <>
            <div className="agent-test__run-heading">
              <div>
                <h2>{run.model?.id}</h2>
                <p>
                  {stamp(run.createdAt)} ·{" "}
                  <span data-status={run.status}>{labels[run.status]}</span>
                </p>
              </div>
              <div className="agent-test__actions">
                <button
                  disabled={busy}
                  onClick={() => {
                    download().catch((error: unknown) => setError(errorText(error)));
                  }}
                >
                  Скачать отчёт
                </button>
                {online && ["running", "queued"].includes(run.status) ? (
                  <button
                    disabled={busy || run.cancelling}
                    onClick={() => {
                      perform(() => api.agentTest({ action: "cancel", runId: run.id })).catch(
                        (error: unknown) => setError(errorText(error)),
                      );
                    }}
                  >
                    {run.cancelling ? "Остановка…" : "Остановить прогон"}
                  </button>
                ) : null}
              </div>
            </div>
            <div className="agent-test__summary">
              <span data-testid="agent-test-tokens">
                <strong>
                  {typeof run.metrics?.tokens === "number"
                    ? run.metrics.tokens.toLocaleString("ru-RU")
                    : run.metrics?.knownTokens
                      ? `≥ ${run.metrics.knownTokens.toLocaleString("ru-RU")}`
                      : "—"}
                </strong>{" "}
                токенов за прогон{run.metrics?.tokens === null ? " · данные неполные" : ""}
              </span>
              <span>
                <strong>
                  {completed} / {run.stages.length}
                </strong>{" "}
                этапов завершены
              </span>
              <span>
                <strong>
                  {run.stages.reduce((n, item) => n + Number(item.metrics?.passed || 0), 0)}
                </strong>{" "}
                проверок пройдено
              </span>
              <span>
                <strong>
                  {run.stages.reduce((n, item) => n + Number(item.metrics?.failed || 0), 0)}
                </strong>{" "}
                не пройдено
              </span>
              <span>
                <strong>
                  {run.startedAt
                    ? time(
                        Date.parse(run.finishedAt || new Date().toISOString()) -
                          Date.parse(run.startedAt),
                      )
                    : "—"}
                </strong>{" "}
                время прогона
              </span>
              <span>Качество решений учитывается отдельно от завершённости</span>
            </div>
            <div className="agent-test__activity" role="status">
              {active ? (
                <>
                  <strong>{active.title}</strong>
                  <p>{active.progress?.message || "Подготовка этапа"}</p>
                  <p>
                    {active.modelActivity &&
                    Date.now() - Date.parse(active.modelActivity.time) >= 60000
                      ? `От модели нет данных ${time(Date.now() - Date.parse(active.modelActivity.time))}. Ожидание продолжается; остановка доступна вручную.`
                      : "Общего ограничения по времени нет. Процесс продолжается."}
                  </p>
                </>
              ) : run.status === "completed" ? (
                "Все этапы завершились и сохранили результаты."
              ) : run.status === "queued" ? (
                "Прогон начнётся после предыдущего."
              ) : run.status === "cancelled" ? (
                "Прогон остановлен. Частичные результаты сохранены."
              ) : (
                "Незавершённые этапы отмечены ниже; уже собранные логи сохранены."
              )}
            </div>
            <div className="agent-test__stages" aria-label="Этапы проверки">
              {run.stages.map((item, index) => (
                <button
                  key={item.id}
                  aria-pressed={stage?.id === item.id}
                  data-status={stageOutcome(item)}
                  onClick={() => setStageId(item.id)}
                >
                  <span>
                    {stageOutcome(item) === "failed"
                      ? "!"
                      : item.status === "completed"
                        ? "✓"
                        : index + 1}
                  </span>
                  <span>
                    <strong>{item.title}</strong>
                    <small>{item.reason || item.name}</small>
                    {stageCheckCounts(item).passed + stageCheckCounts(item).failed > 0 ? (
                      <small>
                        Пройдено: {stageCheckCounts(item).passed} · ошибок:{" "}
                        {stageCheckCounts(item).failed}
                      </small>
                    ) : null}
                  </span>
                  <span>
                    {stageOutcome(item) === "failed" ? "Есть ошибки" : labels[item.status]}
                  </span>
                </button>
              ))}
            </div>
            {comparison?.comparison ? (
              <section className="agent-test__comparison">
                <h2>Сравнение версий PIGUI</h2>
                {comparison.comparison === "baseline-created" ? (
                  <p>Сохранена первая версия. Сравнение появится при следующем прогоне.</p>
                ) : comparison.comparison === "dependency-mismatch" ? (
                  <p>SDK изменился. Для сравнения нужны зависимости предыдущей версии.</p>
                ) : (
                  <>
                    {comparison.comparison === "same-code-repeat" ? (
                      <p>Код не изменился: два последовательных запуска одного снимка.</p>
                    ) : null}
                    <table>
                      <thead>
                        <tr>
                          {["Версия", "Пройдено", "Время", "Токены", "Инструменты"].map((title) => (
                            <th key={title}>{title}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {[
                          ["Предыдущая", "previous", comparison.baseline],
                          ["Текущая", "current", comparison.current],
                        ].map(([label, prefix, version]) => (
                          <tr key={String(prefix)}>
                            <td>
                              {label} · {version}
                            </td>
                            <td>
                              {comparison[prefix + "Passed"]} / {comparison.comparisonTasks}
                            </td>
                            <td>{time(Number(comparison[prefix + "DurationMs"] || 0))}</td>
                            <td>{comparison[prefix + "Tokens"] ?? "Нет данных"}</td>
                            <td>{comparison[prefix + "ToolCalls"] ?? "Нет данных"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                )}
              </section>
            ) : null}
            {stage ? (
              <section className="agent-test__journal">
                <div className="agent-test__run-heading">
                  <h2>{stage.title} · журнал</h2>
                  <span>{Math.round(totalBytes / 1024)} КБ</span>
                </div>
                <div className="agent-test__log-controls">
                  <input
                    type="search"
                    aria-label="Поиск в загруженной части журнала"
                    placeholder="Поиск в загруженной части журнала"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                  <label>
                    <input
                      type="checkbox"
                      checked={follow}
                      onChange={(event) => setFollow(event.target.checked)}
                    />{" "}
                    Следить за выводом
                  </label>
                </div>
                <pre
                  ref={output}
                  tabIndex={0}
                  aria-label="Журнал этапа"
                  data-testid="agent-test-log"
                />
                {selectionPaused ? <p>Новый вывод ожидает снятия выделения.</p> : null}
                {more ? <button onClick={() => loadMore.current()}>Загрузить ещё</button> : null}
                <p>
                  Последний вывод: {stamp(stage.lastOutputAt)}. Логи сохраняются и при незавершённых
                  этапах.
                </p>
                {stage.checks?.length ? (
                  <details>
                    <summary>Результаты отдельных проверок</summary>
                    {stage.checks.map((check, index) => (
                      <p key={index}>
                        {check.id}:{" "}
                        {check.passed === true
                          ? "пройдена"
                          : check.passed === false
                            ? "не пройдена"
                            : "нет оценки"}
                        {check.error ? ` · ${check.error}` : ""}
                      </p>
                    ))}
                  </details>
                ) : null}
              </section>
            ) : null}
          </>
        )}
      </section>
    </SecondarySurface>
  );
}
