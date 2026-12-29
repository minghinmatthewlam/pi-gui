# pi-gui 1.2.1

[English](#english) · [Русский](#русский)

## English

pi-gui 1.2.1 is a polish and agent-reliability release: the workbench gains goal/task progress above the composer and refreshed settings/Usage panels, while the agent loop gets bounded verification summaries and cache, adaptive thinking, session handoff, clearer guidance and fixes for readiness, goal pause state and stale verification failures.

### Goal, composer and workbench UI

- Added compact goal/task chips above the composer: task progress (`X/Y`), file changes (`+added −removed`), and floating task/change panels that open above the chips without shifting the chat or composer. Panels close on Escape, outside click or a second chip click; task rows show verified, next, pending and blocked states, and changed files open the diff view.
- Added the goal completion divider (`Worked for N s`) in the transcript while keeping the goal card; chips disappear when the goal completes.
- Added `@vscode/codicons` icons and accessible `@radix-ui/react-tooltip` tooltips to the Usage statistics panel; pruned the redundant `framer-motion` dependency because existing CSS animations already cover those transitions.
- Polished all settings panels in navigation order with group icons, restrained entrance/hover motion, Diagnostics coverage and updated English/Russian strings. Fixed duplicate tooltip/flaky visual checks with deterministic focus and selector handling.
- Added MCP server `Exposure` control in Settings → MCP (`codemode`, `deferred`, `direct`, `hidden`) backed by `mcp.json`, with IPC validation, preload/contracts wiring and RU/EN labels. Secrets remain main-process only.
- Computer Use becomes recoverable (`ComputerUsePausedError`) when the originating chat is hidden instead of terminating input ownership as a hard failure.

### Agent runtime, context and verification

- Added opt-in `adaptive-thinking` session flag (default `false`): supported thinking levels are capped to the user ceiling, routine turns start lower, failures escalate one supported step, and nested `codemode` errors/cancelled calls count as failures even when the script result is not an `isError`.
- Added deferred `session_handoff` tool for bounded summaries from verified branch facts: latest user goal, edited files, structured verification summaries, open task criteria and latest tool error.
- Added bounded shell metadata (effective cwd, duration, background launch detection, exit code) and a per-turn verification cache keyed by a workspace source fingerprint; an explicit `timeout` disables the separate 90 s silent-command watchdog.
- Added structured verification output parsing (`[Verification summary: exit=…; passed=…; failed=…; ignored=…]`) for common runners, large-read metadata/hints, and near-match edit recovery hints (whitespace-insensitive or unique first-line anchor) without rewriting files or inventing success.
- Fixed task readiness against the persisted SDK `codemode` shape (`details.calls` with JSON `args`): empty or read-only codemode scripts no longer invalidate verified criteria, while nested edits/writes/mutating shell calls still do.
- Goal pause states are now explicit (`user`, `interrupted`, `reopened`): an automatically interrupted run resumes on the next user turn, while `/goal pause`, `/goal stop` and reopened sessions still require `/goal resume`.
- Fixed verification ledger handling of `Set-Location`/`$env:` wrappers and piped output, tracked hidden nonzero exits (`PW_EXIT`/verification summary), and cleared stale failures from dynamic `$files`/glob targets or deleted temporary Playwright specs after a green matching run.
- `pnpm exec playwright test` / `npx playwright test` are now recognised standalone verification commands. Guidance adds a stop rule after repeated identical failures, actual-state rechecks before completion, no criterion weakening/flake masking, tool/environment contract checks, checkpoint commits and loopback/non-loopback coverage.
- Added MCP-via-codemode guidance (check `isError`, read `content` not `structuredContent.text`, inspect complex schemas once, track returned IDs, verify batch effects) and sandbox binding rules; added discriminated-union validation patches for `@earendil-works/pi-ai` and the bundled `pi-coding-agent` so schema errors name the exact field.
- Added checkpoint cache/baseline isolation helper (`scripts/agent-eval/isolate-workspace.mjs`) and tests.

### Testing and compatibility

- Preserved native Pi session history as the source of truth; no competing history store was introduced.
- New behavior is covered for both loopback and non-loopback endpoints where model behavior differs. Remote MCP/cloud live checks remain opt-in.
- `docs/release-notes-1.2.1.md` validation table records checks executed for this release; full CI baseline remains available through `pnpm check`.

## Русский

pi-gui 1.2.1 — релиз полировки и надёжности агента: в рабочем пространстве появились прогресс цели/задач над композером и обновлённые панели настроек/Usage, а агентский цикл получил ограниченные кэш и сводки проверок, адаптивный thinking, handoff-инструмент, более понятные правила и исправления readiness, паузы цели и устаревших failed-check.

### Цель, композер и интерфейс

- Над композером добавлены компактные чипы цели/задач: прогресс (`X/Y`), изменения файлов (`+added −removed`), а раскрывающиеся панели задач и файлов открываются всплывающим слоем над чипами без сдвига чата и композера. Панели закрываются по Escape, клику вне и повторному клику по чипу; строки задач показывают verified, next, pending и blocked, а файлы открывают diff.
- Добавлен разделитель завершения цели (`Время работы: N с`) в транскрипте с сохранением карточки цели; при завершении чипы исчезают.
- В панель статистики Usage добавлены иконки `@vscode/codicons` и доступные тултипы `@radix-ui/react-tooltip`; лишняя зависимость `framer-motion` удалена, поскольку существующие CSS-анимации уже покрывают переходы.
- Все панели настроек в порядке навигации отполированы иконками групп, сдержанными анимациями входа/hover и покрытием Diagnostics; обновлены переводы en/ru. Нестабильные проверки тултипов стабилизированы детерминированной фокусировкой и селекторами.
- В Settings → MCP добавлен селектор `Exposure` (`codemode`, `deferred`, `direct`, `hidden`) с сохранением в `mcp.json`, IPC-валидацией, пробросом через preload/контракты и подписями RU/EN. Секреты остаются только в main-процессе.
- Ошибка Computer Use при скрытии исходного чата стала восстановимой (`ComputerUsePausedError`) вместо жёсткой потери управления вводом.

### Агент, контекст и проверки

- Добавлен опциональный флаг `adaptive-thinking` (по умолчанию `false`): поддерживаемые уровни ограничены ceiling пользователя, рутинные ходы стартуют ниже, ошибки повышают на один supported-уровень, а вложенные ошибки/отмены `codemode` считаются сбоем даже при `isError=false` у скрипта.
- Добавлен отложенный инструмент `session_handoff` для ограниченной сводки проверенных фактов ветки: последняя цель, изменённые файлы, структурированные проверки, открытые критерии и последняя ошибка инструмента.
- Добавлены ограниченные метаданные shell (эффективный cwd, длительность, определение фонового запуска, exit code) и кэш проверок на ход по fingerprint исходников; явный `timeout` отключает отдельный 90-секундный watchdog молчания.
- Добавлены разбор структурированных сводок проверок (`[Verification summary: exit=…; passed=…; failed=…; ignored=…]`) для распространённых runner'ов, метаданные больших чтений и подсказки восстановления `edit` по ближайшему совпадению (без переписывания файлов и без выдумывания успеха).
- Исправлен readiness под сохранённый формат SDK `codemode` (`details.calls` с JSON-строкой `args`): пустые и read-only скрипты больше не инвалидируют verified-критерии, а вложенные edit/write/мутирующий shell — инвалидируют.
- Пауза цели теперь явная (`user`, `interrupted`, `reopened`): автоматически прерванный запуск возобновляется следующим пользовательским ходом, а `/goal pause`, `/goal stop` и переоткрытие сессии по-прежнему требуют `/goal resume`.
- Исправлен verification-ledger для обёрток `Set-Location`/`$env:` и piped-вывода, учтены скрытые ненулевые коды (`PW_EXIT`/verification summary), а устаревшие проверки динамических `$files`/glob и удалённых временных Playwright-спеков снимаются зелёным прогоном.
- `pnpm exec playwright test` и `npx playwright test` признаны standalone verification-командами. В guidance добавлены stop-правило после повторяющихся ошибок, перечитывание фактического state перед завершением, запрет ослаблять критерии/маскировать флейки, проверка контрактов и окружения, коммиты-контрольные точки и покрытие loopback/non-loopback.
- Добавлены MCP/codemode-правила (проверять `isError`, читать `content` вместо `structuredContent.text`, один раз смотреть сложные схемы, вести ID, проверять эффект батча) и запрет переобъявлять sandbox-биндинги; добавлены патчи discriminated-union валидации для `@earendil-works/pi-ai` и bundled `pi-coding-agent`, чтобы ошибки схемы называли точное поле.
- Добавлен helper изоляции baseline/worktree (`scripts/agent-eval/isolate-workspace.mjs`) с тестами.

### Совместимость и проверки

- Нативная история Pi остаётся источником истины; конкурирующее хранилище не добавлялось.
- Новое поведение покрыто для loopback- и non-loopback-эндпоинтов там, где поведение модели различается; облачные live-проверки остаются опциональными.
- Таблица валидации в `docs/release-notes-1.2.1.md` фиксирует проверки этого релиза; полный CI baseline доступен через `pnpm check`.

## Release validation / Проверка релиза

Windows x64; validation results are recorded after the release build.

| Check / Проверка                                                   | Result / Результат                                                                                                                  |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Release version contract / config (`1.2.1`, tag `v1.2.1`)          | Pass (`verify:release-version --tag v1.2.1`, `verify:release-config`)                                                               |
| Format / lint / architecture / typecheck                           | Pass (`format:check`, `lint`, `check:architecture`, `typecheck`)                                                                    |
| Driver suite / release helpers / desktop unit / core checks        | Driver 737 pass + 2 platform skips; desktop unit 573 pass + 3 skips; guards, catalogs, extension-ui, examples, release helpers pass |
| Targeted real Electron flows (goal composer, settings, usage, MCP) | Pass: goal composer + readiness 2, settings visual 10, usage/MCP 4                                                                  |
| Live Electron + Strata Qwen4 scenarios                             | Pass: read-only codemode readiness and interrupted goal resume, 2 scenarios                                                         |
| Windows x64 artifacts + staged manifest verify                     | Pass: setup.exe, portable.exe, blockmap, latest.yml staged and verified by `release-artifacts.mjs`                                  |
| Packaged smoke / install-copy                                      | Pass: packaged smoke 1, packaged terminal 1, `verify:install-copy`                                                                  |
| Full local core E2E sweep / perf scripts                           | Not rerun locally; targeted Electron suites above passed                                                                            |
| Git tag / fork push / GitHub Release                               | Pass: fork `main` + tag `v1.2.1` pushed; GitHub Release published with Windows x64 artifacts                                        |
