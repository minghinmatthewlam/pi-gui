import type { AgentTestChange } from "../../../contracts/agent-test";
const phaseNames = {
  baseline: "До реализации · постоянные сценарии",
  red: "До реализации · новые тесты обнаруживают проблему",
  verify: "После реализации · постоянные и новые сценарии",
} as const;
const states = {
  pending: "Ожидает",
  queued: "В очереди",
  running: "Выполняется",
  completed: "Завершён",
  incomplete: "Не завершён",
  cancelled: "Остановлен",
} as const;
export function ChangeReport({
  change,
  canRun,
  online,
  busy,
  onPhase,
  onSelectRun,
  onPromote,
}: {
  change?: AgentTestChange;
  canRun: boolean;
  online: boolean;
  busy: boolean;
  onPhase: (phase: "baseline" | "red" | "verify", id: string) => void;
  onSelectRun: (id: string) => void;
  onPromote: (id: string) => void;
}) {
  if (!change)
    return (
      <section className="agent-test__change">
        <h2>Проверка новой функции</h2>
        <p>
          До правок попросите агента записать ожидаемое поведение и ошибки. Затем он проверит
          исходную версию, новые тесты до реализации и результат после изменений. Кнопка «Запустить
          тесты» запускает постоянный набор.
        </p>
      </section>
    );
  const active = [change.baseline, change.red, change.verify].some(
    (entry) => entry && ["running", "queued"].includes(entry.run.status),
  );
  const phase =
    !change.baseline || !change.baseline.valid || change.baseline.run.status !== "completed"
      ? "baseline"
      : !change.red?.observed
        ? "red"
        : "verify";
  const report = change.report;
  return (
    <section className="agent-test__change" data-testid="agent-test-change">
      <h2>{change.title}</h2>
      <div className="agent-test__outcomes">
        <div>
          <small>Завершённость итогового прогона</small>
          <strong>{states[report.completion] || "Ожидает"}</strong>
        </div>
        <div>
          <small>Регрессии относительно исходной версии</small>
          <strong>
            {report.regressions.status === "found"
              ? `Найдено: ${report.regressions.items.length}`
              : report.regressions.status === "none"
                ? "Не обнаружены"
                : "Пока не подтверждено"}
          </strong>
        </div>
        <div>
          <small>Готовность изменения</small>
          <strong>
            {report.readiness === "ready"
              ? "Заявленные проверки пройдены"
              : report.readiness === "not-ready"
                ? "Есть ошибки"
                : "Не подтверждена"}
          </strong>
        </div>
      </div>
      <ol className="agent-test__phases">
        {(["baseline", "red", "verify"] as const).map((key) => {
          const entry = change[key];
          return (
            <li key={key}>
              <span>{phaseNames[key]}</span>
              {entry ? (
                <button onClick={() => onSelectRun(entry.run.id)}>
                  {states[entry.run.status]} · открыть журнал
                </button>
              ) : (
                <span>Ещё не запускался</span>
              )}
              {key === "red" && change.red?.run.status === "completed" ? (
                <small>
                  {change.red.observed
                    ? "Тесты обнаружили исходную проблему"
                    : "Нужный RED не подтверждён: проверьте тесты и ошибки запуска"}
                </small>
              ) : null}
            </li>
          );
        })}
      </ol>
      <div className="agent-test__actions">
        <button disabled={!canRun || busy || active} onClick={() => onPhase(phase, change.id)}>
          {phase === "baseline"
            ? "Запустить исходный прогон"
            : phase === "red"
              ? "Проверить новые тесты до реализации"
              : "Проверить после реализации"}
        </button>
        {report.readiness === "ready" ? (
          <button disabled={busy || !online} onClick={() => onPromote(change.id)}>
            Добавить проверки в постоянный набор
          </button>
        ) : null}
      </div>
      <details>
        <summary>Ожидаемое поведение и обработка ошибок</summary>
        {change.expectations.map((item) => (
          <div key={item.id} className="agent-test__requirement">
            <strong>
              {item.id} · {item.behavior}
            </strong>
            <p>Ошибки: {item.errors.join("; ")}</p>
            <small>
              {report.expectations.find((e) => e.id === item.id)?.status === "passed"
                ? "Проверки пройдены"
                : report.expectations.find((e) => e.id === item.id)?.status === "failed"
                  ? "Есть ошибки"
                  : "Ещё не подтверждено"}
              {item.ui ? " · настоящий Electron" : ""}
            </small>
            <details>
              <summary>Файлы проверок</summary>
              {item.tests.map((file) => (
                <p key={file}>
                  <code>{file}</code>
                </p>
              ))}
            </details>
          </div>
        ))}
      </details>
      {report.regressions.items.length ? (
        <div role="status">
          <strong>Что работало до правок и сломалось после</strong>
          {report.regressions.items.map((item, index) => (
            <p key={index}>
              {item.stageId}: {item.id}
            </p>
          ))}
        </div>
      ) : null}
      {report.missing.length ? (
        <details>
          <summary>Что ещё не подтверждено · {report.missing.length}</summary>
          {report.missing.map((message, index) => (
            <p key={index}>{message}</p>
          ))}
        </details>
      ) : null}
      {report.regressions.preExistingFailures.length ? (
        <details>
          <summary>
            Проблемы, существовавшие до изменения · {report.regressions.preExistingFailures.length}
          </summary>
          {report.regressions.preExistingFailures.map((item, index) => (
            <p key={index}>
              {item.stageId}: {item.id}
            </p>
          ))}
        </details>
      ) : null}
    </section>
  );
}
