# Разбор работы локальной модели в чате 01a28b21

Сессия: `01a28b21-9cc0-77c2-84a5-99a0720ec383`, проект `D:\Projects\Own_Zapret`.
Модель: `strata / qwen4-35b-a3b-ud-q6_k_xl`, thinking `high`.
Период: 2026-12-18 21:49–22:27 UTC (~38 минут), 492 записи в JSONL.

## Краткая сводка сессии

- 147 ответов ассистента: 131 с вызовами инструментов, 10 обычных финалов, 6 ошибок провайдера.
- Инструменты: 62 `bash` (23 с ненулевым кодом/ошибкой), 57 `read`, 27 `write`, 22 `edit`, 9 `computer_use` (3 ошибки), 1 `ask_user`, 1 `tool_search`.
- Токены по usage: ~375k входных, ~92,6k выходных, ~11,1M `cacheRead`, ~40k reasoning. Средний запрос ~78k токенов, максимальный ~116k.
- Задержки: медиана первого чанка 97 мс, среднее 853 мс, максимум 25,7 с; среднее время ответа 8 с, максимум ~80 с.
- В конце сессии провайдер 6 раз подряд вернул `Connection error.` с нулевыми токенами (22:27:15–22:27:41 UTC), поэтому финальная визуальная проверка интерфейса не была завершена.

## Проблемы и исправления

### 1. PowerShell-пайплайны искажали код возврата

**Наблюдение.** Команды вида `cargo check 2>&1 | Select-Object ...` или `node -e "process.exit(7)" 2>&1 | Select-Object ...; Write-Output ...` давали ложный успех или ложное падение. В сессии `cargo check` с stderr-прогрессом помечался `exit=1`, хотя нативный код был 0; в другом месте `BUILD_EXIT=101` скрывался успешным последним `Write-Output` (exit=0).

**Причина.** Windows PowerShell 5.1 превращает stderr нативной команды в `NativeCommandError` (процесс может выйти с 1 при успешной команде); последующий командлет перекрывает код возврата нативного процесса.

**Исправление.**

- `packages/pi-sdk-driver/src/powershell-exit.ts` — идемпотентно добавляет к PowerShell-команде `if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }`.
- `packages/pi-sdk-driver/src/agent-permissions.ts` — применяет хвост ко всем Windows shell-командам (full/host/sandbox/benchmark).
- `packages/pi-sdk-driver/src/project-verification.ts` — то же для запуска проверок без policy.
- `packages/pi-sdk-driver/test/powershell-exit.test.mts` — 3 регрессии: piped nonzero, stderr progress с exit 0, build-скрипт с печатью успеха и `exit 1`.

**Статус:** исправлено, тесты зелёные.

### 2. Падение build-скрипта не попадало в verification ledger

**Наблюдение.** `powershell ... -File scripts/Build-OwnZapret-Rust.ps1 ...` печатал размеры сборки и завершался `Command exited with code 1`, но агент объявлял production-сборку успешной; verification-ledger не отслеживал такие команды.

**Причина.** `verification-ledger.ts` распознавал только `pnpm/npm/cargo/tsc/playwright/node --test`, но не PowerShell build/package-скрипты; `local-workflow-checkpoint.ts` не давал лессона при ненулевом exit build-скрипта.

**Исправление.**

- `packages/pi-sdk-driver/src/verification-command.ts` — `isBuildOrVerificationScript()` для `powershell/pwsh` и build/package/verify/launch-скриптов (`.ps1/.bat/.cmd`).
- `packages/pi-sdk-driver/src/verification-ledger.ts` — учитывает такие команды и держит провал до зелёного повтора.
- `packages/pi-sdk-driver/src/local-workflow-checkpoint.ts` — добавляет `[Workflow repair]`:
  - при ненулевом exit build-скрипта: «печатные строки успеха не делают результат успешным»;
  - при `NativeCommandError` и структурированном exit 0: поясняет, что это stderr-прогресс, а не провал.
- Тесты в `verification-ledger.test.mts` и `local-workflow-checkpoint.test.mts`.

**Статус:** исправлено, тесты зелёные.

### 3. Completion gate не срабатывал в реальном завершении ассистента

**Наблюдение.** В сессии модель несколько раз завершала ход словами «Готово / миграция завершена» после правок без `task_checklist`, и пользователь возвращал её сообщениями об ошибках. В реальном Pi `canContinue=false`, когда последнее сообщение принадлежит ассистенту, поэтому условие `event.context.canContinue` в гейте не выполнялось; вдобавок в ветке после финального сообщения стоят служебные custom-записи (`pi-gui.response-timing`).

**Причина.** Completion gate для source change без checklist был фактически мёртвым в реальном завершении хода.

**Исправление.**

- `packages/pi-sdk-driver/src/task-readiness.ts`: ищет последнюю запись типа `message` (пропуская custom-записи), считает `completedAssistantReply`, разрешает однократный nudge при `canContinue || completedAssistantReply`, но только если `task_checklist` доступен напрямую или через активный `tool_search` (чтобы не ломать контексты с ограниченным набором инструментов).
- `packages/pi-sdk-driver/test/task-readiness-settle.test.mts` — тест «a completed assistant reply after edits is nudged even when canContinue is false».
- Реальный Electron-сценарий в `apps/desktop/tests/core/agent-regressions.spec.ts`.

**Статус:** исправлено, unit + Electron тесты зелёные.

### 4. Подсказки не требовали проверки пользовательского launcher/UI и аккуратного computer_use

**Наблюдение.** Модель считала доказательством успеха `cargo build`/PID/`Responding=True`, запускала debug-exe вместо пользовательского `Start-OwnZapret.bat`, один раз получила ошибку «Another Computer Use operation owns input», кликала по устаревшему кадру, после остановки `computer_use` отложила проверку и не вернулась к ней после нового сообщения пользователя.

**Исправление.**

- `packages/pi-sdk-driver/src/local-tool-guidance.ts`:
  - Windows: не прятать build/check за `Select-Object`/`Format-Table`, не доверять печатному `EXIT=...`; структурированный exit 0 при `NativeCommandError` — успех, ненулевой exit важнее печатного успеха;
  - Desktop/UI: запускать точный пользовательский entrypoint, проверять свежий кадр/`verify`/`finish`; build/PID/`Responding=true` — не визуальное доказательство;
  - `computer_use`: release перед сменой окна, observe после UI-изменений, при остановке доступа ждать новый ход и повторить проверку;
  - чтение: использовать `project_pointers`/поиск до больших чтений и не перечитывать уже возвращённые диапазоны.
- `apps/desktop/electron/computer-use/computer-use-runtime.ts` — те же правила в `promptGuidelines` инструмента.
- `apps/desktop/electron/computer-use/computer-use-controller.ts` — при занятом окне ошибка называет выбранное окно и предлагает `observe/elements` или `release` перед `start`.
- `packages/pi-sdk-driver/test/fixtures/prompt-surface.json` перегенерирован.
- Тесты: `local-tool-guidance.test.mts`, `apps/desktop/tests/unit/computer-use.spec.ts`.

**Статус:** исправлено, тесты зелёные.

### 5. Необъявленная зависимость `typebox` ломала AgentTestServices

**Наблюдение.** Версия `@pi-gui/pi-sdk-driver` в `AgentTestServices` падала с `Cannot find package 'typebox' imported from .../skill-tools.js`; baseline/red/verify не запускались.

**Причина.** `skill-tools.ts` импортировал `Type` из `typebox`, хотя пакет не объявлял зависимость, а тестовый сервис копирует только `dist`/`package.json` пакета и SDK.

**Исправление.** `packages/pi-sdk-driver/src/skill-tools.ts` использует обычную JSON-схему параметров, как остальные инструменты PIGUI; рантайм-импорт `typebox` удалён, лишняя зависимость не нужна.

**Статус:** исправлено; новые снапшоты версии AgentTestServices импортируются без ошибки.

### 6. Внешний обрыв локального провайдера в конце сессии

**Наблюдение.** После запуска exe в 22:27:02 модель 6 раз получила `Connection error.` с нулевыми токенами; чат оборвался без ответа.

**Статус:** не исправлено в PIGUI — это доступность внешнего локального endpoint `strata`. В отчёте фиксируется как внешний блокер; для продукта остаётся отдельная задача по более явному сообщению/fallback при исчерпании ретраев.

### 7. Проблемы проекта Own_Zapret

Неправильный диагноз Tauri (`../dist` рядом с exe) и отсутствие визуальной проверки после production-сборки — ошибки модели/проекта `Own_Zapret`, файлы которого в этой задаче не изменялись. В PIGUI добавлено требование проверять точный launcher и видимый UI, чтобы такие ошибки ловились до завершения хода.

## Воспроизведённые сценарии после исправлений

### RED до реализации (ручной прогон)

Команда:

```
node --test packages/pi-sdk-driver/test/powershell-exit.test.mts \
  packages/pi-sdk-driver/test/task-readiness-settle.test.mts \
  packages/pi-sdk-driver/test/verification-ledger.test.mts \
  packages/pi-sdk-driver/test/local-tool-guidance.test.mts
```

До реализации: 54 теста, 47 pass, 7 fail — ровно новые регрессии (3 PowerShell, 1 completion gate, 1 verification ledger, 2 guidance).

### GREEN после реализации

- Драйвер (целевые файлы): 94/94 passed (`node --test ...` после `pnpm --filter @pi-gui/pi-sdk-driver build`), включая PowerShell exit, local workflow, task readiness, verification ledger, guidance, skill customization.
- Desktop unit: `computer-use.spec.ts --grep "starting a second window explains"` — 1 passed.
- Реальный Electron core spec:

```
pnpm --filter @pi-gui/desktop run test:e2e:runner -- \
  apps/desktop/tests/core/agent-regressions.spec.ts
```

1 passed (7.1 s): scripted local-модель пишет файл, пытается завершиться без checklist → получает completion-gate сообщение → через `tool_search`/`task_checklist` запускает piped PowerShell с `process.exit(7)` → в следующем запросе присутствуют `Command exited with code 7` и `BUILD_EXIT=7`, финал сообщает о коде 7.

### Agent self-check

Полный `agent_self_check` baseline с модельными стадиями (practical/model/hidden/runtime) занимает десятки минут и был остановлен; механизмы 64/64, practical 3/3, model 2/2, hidden 9/9 успели пройти после исправления `typebox`. Красные/зелёные проверки выполнены целевыми unit- и реальным Electron-тестом выше.
