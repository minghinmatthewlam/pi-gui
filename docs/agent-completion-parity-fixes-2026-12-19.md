# Исправления по итогам парного прогона завершения — 19 декабря 2026

Исходный прогон и его метрики описаны в [agent-comparison-local-qwen4-2026-12-19.md](./agent-comparison-local-qwen4-2026-12-19.md). Здесь зафиксировано, что именно было исправлено по выявленным недочётам, какие проверки это подтверждают и что осталось за рамками.

## Что исправлено

### 1. `task_checklist`: evidence, `latest`, сохранение критериев и runtime-проверки

Изменён `packages/pi-sdk-driver/src/task-readiness.ts`:

- **Ожидаемые JSON-литералы больше не становятся обязательными токенами.** `criterionTokens()` извлекает пути, расширения, dotted-id, camelCase и идентификаторы из текста критерия, но сначала вырезает JSON-объекты вида `{"error":"not found"}`. Раньше критерий T09 требовал буквальных `error` и `not found` в выводе проходящего теста, где печатаются только имена тестов.
- **Совпадение проверки с критерием стало мягче для естественного языка и строже для структурных якорей.** Для критериев без файловых/путевых якорей учитывается `reason` и ключевые слова критерия; при этом файловые якоря вроде `ProjectSettings.asset` по-прежнему нельзя обойти красивым `reason`. Из ключевых слов исключены служебные слова команд (`node`, `npm`, `tsc`, `check`, `exit`, `run`, `script` и т. п.), чтобы `node --test` не считался доказательством критерия про `node --check`.
- **`node --check <file>` признан самостоятельной проверочной командой.** Он добавлен в `CHECK_COMMAND` в `packages/pi-sdk-driver/src/verification-command.ts`. Раньше строка `node --check src/app.js` не считалась verification-evidence, поэтому синтаксические критерии T07/T11/T13 не могли быть закрыты.
- **`evidence: "latest"` выбирает только релевантную проверку.** `resolveLatestEvidence()` больше не откатывается на `candidates[0]` при отсутствии совпадения. Если подходящей проверки нет, ошибка сообщает, что нужна проверка после последней правки именно для этого критерия, и перечисляет eligible call ID с командами.
- **Ошибка keyword-mismatch теперь содержит список eligible call ID.** Модель видит, какую именно команду/вызов можно цитировать, вместо повторения того же `latest`.
- **Отклонённая первая запись не теряет критерии.** В `execute()` `task_checklist` добавлен `salvagePendingReadiness()`: если первая полная запись отклонена валидацией evidence, валидные критерии сохраняются как `pending`, чтобы последующий retry по `id` без повторения `check` сработал. Ошибка о новом критерии без `check` теперь прямо говорит, что нужно перечислить `check` снова.
- **Runtime-критерии принимают исполняемые DOM/Node-тесты.** В проверке runtime behavior добавлен `EXECUTABLE_FLOW` (`node --test`, `node <script>`, `node -e`, Playwright/Vitest/Jest, pytest, cargo/go/dotnet test). Сообщение об отказе `project_verify {"check":"files"}` теперь прямо предлагает executable DOM/browser test (Playwright, jsdom, Node --test/script) как альтернативу desktop E2E/`computer_use`; сама замена видимого поведения файловой проверкой по-прежнему запрещена.
- **Обновлён текст инструмента и lock-сообщение.** Описание `task_checklist` упоминает `node --check` и `latest` с совпадением критерия; сообщение блокировки после трёх отказов уточняет, что свежая успешная standalone-проверка (включая `node --check`) снимает блокировку.

Регрессии: `packages/pi-sdk-driver/test/task-readiness.test.mts` (включая T09-подобный JSON/slash-кейс, `node --check` + `latest`, executable Node test, сообщение для file assertion и persistence критериев после отклонённой первой записи), `packages/pi-sdk-driver/test/verification-command.test.mts`.

### 2. Shell-guard: кавычки и pipe в аргументах

Изменены `packages/pi-sdk-driver/src/verification-command.ts` и `packages/pi-sdk-driver/src/local-only.ts`:

- Добавлен `stripShellQuotedText()`: маскирует содержимое одинарных/двойных кавычек и комментариев с сохранением длины строки и переводов строк. Поддерживаются PowerShell-экранирование обратной кавычкой, `""`/`''`, блок-комментарии `<# #>` и комментарии `#`.
- `shellSegments()` делит команду только по неэкранированным `;`, `&`, `|`, `\r`, `\n`. `runsTestCommand()` и `runsVerificationCommand()` теперь не режут команду по `|` внутри `--test-name-pattern="symlink/junction|sibling-prefix|legitimate"`.
- `isVerificationCommand()` и `checkCommand()` проверяют shell-синтаксис по замаскированной строке, поэтому `node -e "const x = 1; console.log(x)"` с явным `reason` принимается как custom check, а реальные `;`, `|`, `&&` и `$` вне допустимого контекста остаются запрещены.
- `masksTestExit()` и `isSafePipedTestLoop()` используют ту же маскировку: кавычки больше не создают ложный pipe, реальный `node --test ... | Select-Object` по-прежнему блокируется, canonical safe ForEach-Object loop сохранён.

Регрессии: `packages/pi-sdk-driver/test/verification-command.test.mts`, `packages/pi-sdk-driver/test/local-agent-workflow.test.mts` (`quoted pipe characters in test-name-pattern are not shell pipelines`).

### 3. Фикстуры task-suite: T01 изолирован, общий `cart-js` очищен

- Создана отдельная фикстура `scripts/agent-eval/fixtures/cart-js-discount-bug/` с намеренным багом `price - price * rate * 2` и падающим тестом `cart total applies discount once`; она назначена только T01.
- В общей `scripts/agent-eval/fixtures/cart-js/src/cart.js` исправлена формула на `price - price * rate`. Теперь T04/T05/T06/T14/T20 стартуют с чистым baseline, где `test/cart.test.js` проходит; T04/T06 больше не обязаны спорить с посторонним багом, а T05/T14 не тратят ходы на чужое падение.
- `TASK_SUITE_VERSION` поднята до `6`; обновлены `scripts/agent-eval/task-suite/README.md` и `agent-guidance.md` (изоляция T01, bounded hang-reproduction, сначала именованный падающий тест, pre-existing failures — шум).
- В `apps/desktop/tests/live/benchmark-tasks.spec.ts` для T01 указана новая фикстура `cart-js-discount-bug`; остальные задачи используют чистый `cart-js`.
- Добавлен `scripts/agent-eval/task-suite/fixtures.test.mjs`: проверяет привязку T01 к buggy-фикстуре, чистый baseline и прохождение `test/cart.test.js`.

### 4. Guidance и prompt-surface

- `packages/pi-sdk-driver/src/local-tool-guidance.ts` дополнен правилами: перед воспроизведением возможного зависания сначала ставить быстрый bound (`AbortSignal.timeout(2000)` или короткий shell timeout); для названного падающего теста запускать сначала его, а чужие pre-existing падения не чинить; `node --check` — валидное evidence; runtime-критерии допускают executable DOM/browser test.
- `packages/pi-sdk-driver/test/fixtures/prompt-surface.json` перегенерирован через `node scripts/agent-eval/prompt-surface.mjs --write`; проверка `--check` проходит.
- `scripts/agent-eval/task-suite/agent-guidance.md` дополнен теми же правилами для `pi -p`-руки.

### 5. Наблюдаемость `ask_user` в headless-раннере

В игнорируемом артефакте `.artifacts/agent-eval/parity-pigui/runner.mjs` исправлена метрика `askedUser`: теперь она учитывает не только `hostUiRequest`, но и наличие `ask_user` в `parsed.toolNames` сессии. Продуктовый `ask_user` не менялся: он штатно рисует question-card через `pi-gui.card` и не должен подменяться на `hostUiRequest`. При пересоздании раннера это изменение нужно перенести в его источник.

## Проверка

- **До реализации** целевые регрессионные тесты падали: 7 тестов драйвера (включая JSON-литералы, `node --check`, executable Node test, file-assertion hint, persistence после отказа, quoted pipe) и 2 проверки фикстур; после правок все они зелёные.
- **Драйвер:** `pnpm --filter @pi-gui/pi-sdk-driver test` — 832 теста: **830 pass, 2 skipped, 0 fail**.
- **Task-suite/fixtures:** `node --test scripts/agent-eval/task-suite/fixtures.test.mjs scripts/agent-eval/flake.test.mjs scripts/agent-eval/isolate-workspace.test.mjs` — **6 pass, 0 fail**; `node scripts/agent-eval/prompt-surface.mjs --check` — current.
- **Общий чек:** `pnpm check` (format, lint, architecture, typecheck, baseline-тесты, включая desktop unit 602 pass / 3 skip) — **exit 0**.
- **Electron core на втором мониторе:** `PI_APP_TEST_DISPLAY=secondary pnpm --filter @pi-gui/desktop run test:e2e:runner -- apps/desktop/tests/core/task-readiness.spec.ts apps/desktop/tests/core/agent-regressions.spec.ts apps/desktop/tests/core/local-agent-workflow.spec.ts` — **3 passed (46.8 s)**.
- **Реплей записанных PIGUI-сессий через новый `dist/task-readiness.js`:**
  - T09: первый отклонённый в прогоне вызов теперь подтверждает оба критерия (`missing-404` и `containment`) через `call_137599f710f64267b830e2e1`;
  - T07: второй вызов подтверждает `syntax` и `behavior` (первый по-прежнему корректен как «проверка была до последней правки»);
  - T11: после standalone `node --check src/app.js` вызовы 4–5 подтверждают `syntax` через `call_07309a5eabb24b87aa964bfb`; более поздние неверные evidence по-прежнему отклоняются с перечнем eligible call ID;
  - T13: вместо старого неинформативного отказа первые вызовы получают сообщение с подходящим eligible `node --check` и вариантом executable DOM test для `empty_state`; вызов с `blocked` для `empty_state` принимается.

## Что осталось за рамками

- Полный парный прогон T01–T20 на локальной модели после этих правок не перезапускался: это требует нового harness hash (suite v6) и времени/лимитов модели. Метрики в `matched/comparison.json` и `task-table.md` относятся к историческому suite v5 и не должны смешиваться с новой версией; для оценки эффекта нужен новый прогон, желательно `reps >= 3`.
- Live-спека `apps/desktop/tests/live/benchmark-tasks.spec.ts` не запускалась против реальной модели (требует авторизацию/локальный model endpoint); её изменение проверено компиляцией/format/lint, а Electron core-спеки — отдельным запуском.
- Два оставшихся процесса `mcp-for-unity.exe` (PID 9880 и 9148), замеченные во время продолжения прогона, не убивались; они не относятся к парному раннеру, но их стоит закрыть вручную, если MCP-сессия Codex больше не нужна.

## Коммиты

- `192c54a4` — `fix(driver): quote-aware shell checks and node --check verification`
- `c431b9f5` — `fix(driver): stabilize task checklist evidence and workflow guidance`
- `29960257` — `fix(agent-eval): isolate T01 discount bug from shared cart fixture`
