# Улучшения и исправления проблем агента — 2026-12-15

Документ фиксирует улучшения по итогам замера локальной `strata/qwen4-35b-a3b-ud-q6_k_xl`
на 10 итерациях улучшения `D:\Projects\Own_Zapret` (сессия `own-zapret-bench-10`).
Подробные числа замера: `own-zapret-local-model-benchmark-2026-12-15.md` и
`own-zapret-local-model-benchmark-problems-2026-12-15.md` в корне репозитория.

## 1. Что показал замер

- 151 вызов модели, 152 вызова инструментов, 17 082 697 токенов:
  98,72% — `cacheRead`, 0,75% — `output`, 0,53% — `input`.
- 23 мин 38 с активного времени: 86,5% — генерация модели, 13,4% — инструменты.
- Инструменты: 72 `bash` (190,2 с из 190,6 с), 22 `read` (49,3 тыс. атрибутированных
  токенов — главный токенный потребитель), 55 `edit` (3 ошибки), 3 `write`.
- `maxPrompt` вырос с 38 467 до 198 837 токенов (~75,9% окна 262 144).
- Главный сбой методики: синхронный `pi --print` с явным `timeout=1800` был убит
  shell idle-watchdog через 90 с без вывода; потеряно 89,2 с и 89 541 токен.
- Повторные `cargo test && cargo clippy` (25 пар) дали основную часть времени `bash`.
- Полные чтения больших файлов (`ui_egui.rs`, `app.rs`) дали основную часть
  токенов инструментов.
- Три ошибки `edit` — несовпадение `oldText`/идентичная замена; самая дорогая
  стоила 52,2 с генерации.

## 2. Улучшения в этом репозитории (PIGUI)

| Приоритет | Область        | Улучшение                                                                                                                                                                                                                 | Статус             |
| --------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| P0        | Shell          | Явно переданный `timeout` отключает отдельный 90-секундный no-output watchdog; без явного `timeout` watchdog сохраняет прежнее поведение (90 с; тесты — до 120 с)                                                         | Сделано 2026-12-15 |
| P0        | Shell help     | Обновить описание параметра `timeout` и текст ошибки watchdog, чтобы было понятно, как разрешить долгую молчащую команду                                                                                                  | Сделано 2026-12-15 |
| P1        | Guidance       | В `local-tool-guidance.ts` добавить правило: читать диапазоны больших файлов, не перечитывать файл целиком после каждой правки; при ошибке `edit` перечитывать точный фрагмент и повторять с меньшим уникальным `oldText` | Сделано 2026-12-15 |
| P1        | Guidance       | Добавить правило батчить проверки: быстрый целевой чек между правками, полный `test`/`clippy` — после группы правок, а не после каждой                                                                                    | Сделано 2026-12-15 |
| P1        | Prompt surface | Пересобрать `prompt-surface.json` после изменения описаний/подсказок и покрыть изменения тестами                                                                                                                          | Сделано 2026-12-15 |

## 3. Улучшения вне этого репозитория / отдельные решения

| Приоритет | Область      | Улучшение                                                                                                                                                                            | Где / как                                                                                                                 |
| --------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| P1        | Own_Zapret   | Явно отклонять точные дубликаты путей в ZIP до распаковки (сейчас `zip` crate дедуплицирует их сам); сохранить совместимость с обычными архивами Flowseal                            | Сделано 2026-12-15: сверка EOCD/ZIP64 до `ZipArchive`, тест `extract_rejects_exact_duplicate_paths`; 45 passed, 1 ignored |
| P2        | Оркестрация  | Для длинных молчащих CLI-запусков использовать фоновый раннер с опросом результата или `--mode json`, а не синхронный `--print`                                                      | Применено в замере; после фикса watchdog не обязательно                                                                   |
| P2        | Контекст     | Делить длинные сессии на логические или компактить после ~120–140 тыс. prompt-токенов; снижать `thinking` для рутинных правок                                                        | Задокументировано; поведение и настройки не менялись                                                                      |
| P2        | Окружение    | Почистить устаревшие записи `enabledModels` в `~/.pi/agent/settings.json` (28 предупреждений на запуск)                                                                              | Сделано 2026-12-15: удалено 29 записей, бэкап рядом, `pi --version` без предупреждений                                    |
| P2        | Computer use | При переключении активного чата `computer_use` останавливается с `Originating chat is no longer visible` и `input-failed`; менять safety-контракт без отдельного UX-решения не стали | Сделано 2026-12-15: `ComputerUsePausedError` вместо terminal `input-failed`; safety сохранён; unit 30/30                  |
| P2        | Проверка GUI | Визуально проверить окно `Own_Zapret` после UI-правок (палитра, прокрутка, inline-валидация, Telegram-подсказка)                                                                     | Осталось: не проверялось вживую                                                                                           |

## 4. Критерии приёмки текущих изменений

- RED: новый тест в `agent-permissions.test.mts` падает на текущем коде — команда с
  явным `timeout` всё равно обрывается no-output watchdog.
- GREEN: после фикса тест проходит; существующий тест на 90-секундный watchdog без
  явного `timeout` продолжает проходить; жёсткий deadline `timeout` по-прежнему
  передаётся в shell operations.
- Guidance-тесты проверяют новые правила; `prompt-surface.json` пересобран и
  `prompt-surface.test.mts` проходит.
- Сборка и тесты `@pi-gui/pi-sdk-driver`, Prettier по изменённым файлам.

## 5. Результаты выполнения (2026-12-15)

- Во время работы баг подтверждён ещё раз: `pnpm ... build` и `node --test ...` с явным
  `timeout` были остановлены старым watchdog через 90 с без вывода.
- RED: `agent-permissions.test.mts` — 1 новый тест упал с `Shell command produced no output`;
  `local-tool-guidance.test.mts` — 2 новых/обновлённых теста упали (19 passed, 2 failed).
- GREEN после правок:
  - `tsc -p packages/pi-sdk-driver/tsconfig.json` — exit 0;
  - `node --test packages/pi-sdk-driver/test/agent-permissions.test.mts
packages/pi-sdk-driver/test/local-tool-guidance.test.mts` — 33 passed, 0 failed;
  - `node --test packages/pi-sdk-driver/test/prompt-surface.test.mts` — 3 passed;
  - полный `node --test --test-reporter=dot "packages/pi-sdk-driver/test/**/*.test.mts"` — exit 0, 26,0 с;
  - `node scripts/agent-eval/prompt-surface.mjs --check` — актуально (41 256 символов);
  - Prettier `--check` и ESLint по изменённым файлам — exit 0.
- `local-tool-guidance.ts`: добавлены правила про чтение только изменяемых диапазонов,
  повтор `edit` с меньшим уникальным фрагментом и батчинг быстрых/полных проверок;
  правило про `timeout` дополнено отключением 90-секундного idle-guard.
- `prompt-surface.json`: пересобран намеренно; diff 2 строки.

## 6. Второй этап исправлений (2026-12-15)

- **Own_Zapret / ZIP-дубликаты:** RED — `extract_rejects_exact_duplicate_paths` упал
  с `exact duplicate paths must be rejected: ()`. Добавлена `declared_zip_entries()`:
  до `ZipArchive::new` сверяется число записей из EOCD/ZIP64 с `zip.len()`; если crate
  схлопнул точные дубликаты, возвращается ошибка «Дублирующийся или конфликтующий путь
  в архиве». GREEN: `cargo test` — 45 passed, 1 ignored, 0 failed; `cargo clippy
--all-targets -- -D warnings` — exit 0; `cargo fmt --check` — exit 0;
  `cargo build --release` — 32,8 с, exit 0; `--smoke` — exit 0, `profiles=20`,
  `targets=13`, `engines_started=false`, `network_requests=false`.
- **Окружение:** в `~/.pi/agent/settings.json` удалено 29 устаревших `opencode-go/*`
  из `enabledModels` (35 → 6; остались `strata/*` и `opencode1/*`), бэкап:
  `settings.json.bak-clean-enabled-models-2026-12-15`. `pi --version` — 0 предупреждений
  `No models match pattern` (было ~28 на запуск).
- **Computer use:** `computer-use-desktop.ts` при скрытом originating chat бросает
  `ComputerUsePausedError` вместо обычной ошибки, поэтому `act`/`observe` больше не
  вызывают терминальный `stop("input-failed")`; проверка видимости чужого чата
  сохранена. Добавлен тест контроллера «a paused backend error keeps input ownership
  recoverable after observing again». Проверки: `computer-use.spec.ts` — 30 passed;
  `tsc` electron/desktop — exit 0; desktop build — успешно (`built in 4.22s`),
  `main.js` обновлён и содержит исправление; `prompt-surface` и ESLint/Prettier — чисто.
- **Не закрыто:** живая визуальная проверка окна `Own_Zapret`; полноценный Electron e2e
  для shell watchdog/computer-use; автоматическое принудительное компактирование
  контекста (осталось рекомендацией, чтобы не менять поведение).

## 7. Общие улучшения агента после раунда 2 (2026-12-15)

Без привязки к `Own_Zapret` — механизмы работают для любого проекта:

- **Структурированная сводка проверок** (`packages/pi-sdk-driver/src/verification-summary.ts`):
  парсер `summarizeVerificationOutput` понимает `cargo test` (несколько suites),
  `node --test`, `pytest`, `jest/vitest`, `dotnet`, `maven`; расширение
  `verificationSummaryExtension` на `tool_result` добавляет к результату проверочной
  shell-команды строку вида `[Verification summary: exit=0; passed=47; failed=0; ignored=1; suites=3; runner=cargo.]`
  и структурированные `details.piGuiVerification`. Не зависит от модели/провайдера,
  идемпотентно, не меняет текст ошибок и уже размеченные результаты. Зарегистрировано
  в `session-supervisor.ts` (`pi-gui-verification-summary`). 5 тестов.
- **Подсказка при неудачном `edit`** (`edit-recovery-hint.ts`): помимо случая
  «замена уже применена», теперь при отсутствии `oldText` ищется уникальное
  совпадение без учёта пробелов/переносов и возвращаются номера строк, либо
  консервативный уникальный якорь по первой строке; модель получает совет перечитать
  диапазон и повторить правку. Существующий local-only gate и контракт сохранены.
  3 новых теста (10/10 в файле).
- **Метаданные больших `read`** (`read-result-metadata.ts`): для полного чтения файла
  без `offset/limit` размером >10 000 символов (и без уже обрезанного вывода)
  добавляется `[Read size: N lines, M chars... offset/limit]` и
  `details.piGuiReadHint`; содержимое файла не изменяется, малые/диапазонные/
  обрезанные/ошибочные чтения не трогаются. Зарегистрировано как
  `pi-gui-read-result-metadata`. 3 теста.
- **Проверки:** `tsc -p packages/pi-sdk-driver/tsconfig.json` — exit 0; целевые
  тесты `verification-summary` + `edit-recovery-hint` + `read-result-metadata` —
  18/18; полный набор драйвера (`node --test --test-reporter=dot`) — exit 0, 28,1 с;
  `prompt-surface.mjs --check` — актуально; ESLint/Prettier/`git diff --check` — чисто.
- **Остаётся на следующие шаги:** адаптивный `thinking`/порог контекста для всех
  провайдеров (в PIGUI уже есть `local-context-budget`/`auto-compact-threshold`, но
  raw CLI-прогон их не использует). Остальные пункты закрыты в разделе 8.
  Изменённый `dist` драйвера подхватывается запущенным PIGUI после перезапуска.

## 8. Третий этап общих исправлений: shell-метаданные, кэш проверок, baseline/worktree

- **Метаданные shell** (`packages/pi-sdk-driver/src/shell-result-metadata.ts`,
  интеграция в `agent-permissions.ts`): `details.piGuiShell` теперь содержит `cwd`,
  `durationMs`, `background` и `exitCode`; при ведущих `cd`/`Set-Location` вычисляется
  эффективный `cwd`, а в `content` добавляется короткая строка `[Shell cwd: …]`.
  Для `Start-Process`/`Start-Job`/`start /b`/POSIX `&` детектируется фон и
  добавляется предупреждение проверить результат/PID. Реальные команды и
  permissions не меняются. 3 теста + проверка через реальный PowerShell.
- **Кэш/дедупликация проверок** (`verification-check-cache.ts`, интеграция в
  `agent-permissions.ts`): успешная проверочная команда (`runsVerificationCommand`)
  запоминается с `workspaceSourceFingerprint`; повторная та же команда при неизменных
  файлах возвращает кэшированный успешный результат с `details.piGuiVerificationCache.hit=true`
  и без запуска shell. При изменении файлов fingerprint не совпадает — команда
  выполняется заново; на новом пользовательском ходе (`before_agent_start`)
  кэш очищается. Лимит 16 записей, вывод кэша ограничен 12 000 символов.
  Проверено реальным PowerShell-прогоном `cargo fmt --check`: первый запуск
  выполняется, второй берётся из кэша, после изменения файла снова выполняется.
  4 теста (включая интеграционный).
- **Изоляция baseline/worktree для замеров** (`scripts/agent-eval/isolate-workspace.mjs`):
  `isolate --repo <src> --target <dir> [--manifest <file>]` создаёт detached git
  worktree от HEAD, применяет tracked-diff и копирует untracked (неигнорируемые)
  файлы исходного дерева, затем коммитит baseline-снимок в временном worktree;
  исходный репозиторий не меняется. `remove --repo <src> --target <dir>` удаляет
  временный worktree. Манифест хранит `sourceHead`, `baselineCommit`, hash патча и
  список untracked. 2 теста (грязный tracked+untracked, запрет target внутри repo).
- **Проверки этапа:** `tsc -p packages/pi-sdk-driver/tsconfig.json` — exit 0;
  целевые тесты (`verification-cache`, `shell-result-metadata`, `agent-permissions`,
  `verification-summary`, `edit-recovery-hint`, `read-result-metadata`) — 37/37;
  `scripts/agent-eval/isolate-workspace.test.mjs` — 2/2; полный набор драйвера
  (`node --test --test-reporter=dot`) — exit 0, 22,2 с; `prompt-surface`, Prettier,
  ESLint и `git diff --check` — чисто.

## 9. Оптимизации токенов/контекста (2026-12-15)

- **Стабильность сессии:** в общие guidance добавлено правило не менять модель,
  активный набор инструментов и системный промпт внутри задачи, а нужные
  deferred-инструменты загружать один раз до основной работы. Это сохраняет
  prompt-prefix cache; пользовательские переключения модели/инструментов не
  блокируются.
- **Компактные схемы и on-demand инструменты:** проверено, что уже работают
  `compactLocalToolSchemas`, `compactToolPrompt`, `compactBuiltinRules`,
  `selectDeferredToolPreload`/`tool_search`, `codemode` и deferred-exposure;
  правило стабильности дополняет их рекомендацией загружать инструменты заранее.
- **Чтение диапазонов:** сохранён `read-result-metadata` (метаданные и напоминание
  `offset/limit` для больших полных чтений) и правило guidance; полные чтения >10k
  символов теперь явно сопровождаются размером и подсказкой.
- **Батчинг проверок:** правило guidance (быстрый targeted check между правками,
  полный `test`/`lint` после группы) + кэш успешных проверок по workspace
  fingerprint и сброс на новом ходе.
- **Адаптивный `thinking`** (`adaptive-thinking.ts`, флаг `adaptive-thinking` в
  `session-flags.ts`, **default false**): стартует с пониженного supported-уровня
  относительно пользовательского ceiling (high→medium, medium→low), повышает на один
  supported-уровень после `isError` tool result, не превышает ceiling, сбрасывается на
  новом пользовательском ходе, учитывает `getSupportedThinkingLevels` модели
  (non-reasoning → no-op), ручной выбор уровня становится новым ceiling, при
  выключении флага возвращается ceiling. Добавлено расширение `pi-gui-adaptive-thinking`.
- **Microsummary handoff** (`session-handoff.ts`, deferred-инструмент
  `session_handoff`, зарегистрирован как `pi-gui-session-handoff`): собирает
  ограниченную сводку из фактов ветки — последняя цель пользователя, файлы из
  `edit`/`write`, структурированные проверки с `exit/passed/failed/ignored/suites`,
  открытые критерии `task_checklist` и последнюю ошибку инструмента; ничего не
  выводит и не заменяет evidence. `max_chars` 200–4000 (default 1200).
- **Проверки:** `tsc` — exit 0; целевые тесты `adaptive-thinking`,
  `session-handoff`, `local-tool-guidance` — 29/29; `prompt-surface` — 3/3
  (фикстура намеренно обновлена до 42 223 символов); полный набор драйвера —
  exit 0, 22,1 с; ESLint, Prettier `--check`, `git diff --check` — чисто.

## 10. MCP-интеграция и Aseprite (2026-12-15)

- **Глобальный конфиг:** `~/.pi/agent/mcp.json` → `aseprite-ai-artist`
  0.9.0, установлен локально в `~/.pi/agent/mcp-tools/aseprite-ai-artist`
  (`node .../dist/cli.js serve` вместо `npx @latest`), headless Aseprite 1.3.18.7.
  Добавлены `description`, `exposure: "codemode"` и
  `toolExposure: { "preflight": "direct", "look": "direct" }`.
  Замер: `pi mcp list` — 715/741 мс (было 2 743–3 466 мс); direct MCP-схемы —
  5 751 байт вместо 55 402; весь payload инструментов — 10 894 вместо 62 596 байт;
  в system prompt появилась секция `mcp_servers` (302 символа).
- **PIGUI driver:** `mcp-config.ts` читает/сохраняет `exposure` и `toolExposure`
  (неизвестные tool-ключи отфильтровываются в списке; env/headers/oauth остаются
  только в main), добавлен `setMcpServerExposure`; проброшено через
  runtime-supervisor, app-store, IPC, preload и контракт. Secrets в UI не
  редактируются намеренно.
- **Settings → MCP:** у каждого сервера появился select `Exposure`
  (`codemode`/`deferred`/`direct`/`hidden`), значение по умолчанию — `codemode`;
  изменения пишутся в `mcp.json` и перезагружают открытые сессии. RU/EN
  переводы добавлены.
- **Общие guidance-правила:** в `local-tool-guidance.ts` добавлены правила для
  MCP через codemode (CallToolResult `content`/`structuredContent`/`isError`,
  проверка `isError`, чтение текста из `content`, `image(result.content[0])`,
  `describeTool`/`describeNamespace` перед сложными схемами, ID из create-вызовов
  вместо имён, проверка эффекта батча) и запрет переобъявлять sandbox-биндинги
  codemode (`tools`, `store`, `load`, `ALL_TOOLS`, ...).
- **Проверки:** targeted driver 33/33; полный драйвер — exit 0, 28,2 с;
  `prompt-surface --check` — 42 223 символа; desktop typecheck и build — 0;
  Electron unit `ipc-request-validation` — 11/11; core `mcp-settings` — 2/2
  (43,7 с, реальный Electron, second display); ESLint/Prettier/architecture/
  `git diff --check` — 0; smoke на локальной модели: 16,3 с, 31 036 токенов,
  direct MCP tools 2 + секция `mcp_servers`, один восстановленный SyntaxError
  `const tools` (покрыт новым правилом).
- **Upstream-фиксы Aseprite MCP:** локальный клон v0.9.0
  (`~/.pi/agent/mcp-tools/aseprite-ai-artist-src`, commit `7f8e757`) пропатчен и
  пересобран, глобальный `mcp.json` указывает на его `dist/cli.js`:
  `sprite_manage op="new"` принимает `name` как alias несохранённого спрайта
  (`extension/ai-artist.lua`, поиск/список/palette/draw работают по alias,
  стабильный `#id` сохраняется, alias чистится на close); `doctor --headless`
  проверяет batch-Aseprite через `HeadlessClient` и возвращает 0/1 без требования
  live-расширения (`src/cli.ts`). Патч сохранён в
  `.artifacts/aseprite-zombies-2026-12-15/_bench/aseprite-ai-artist-upstream-fixes-2026-12-15.patch`.
- **Точные ошибки валидации:** `patches/@earendil-works__pi-ai@1.4.0.patch`
  (и такой же hunk в `patches/@earendil-works__pi-coding-agent@1.4.0.patch` для
  bundled CLI) выбирает ветку discriminated union по `kind` и чистит дубли
  `anyOf`/`additionalProperties`; `validateToolArguments` теперь даёт
  `ops.0.legend: must be object` вместо шума чужих веток. Оба пакета применены
  через `pnpm-workspace.yaml`/lockfile; новый тест
  `tool-validation-errors.test.mts` — 3/3.
- **Проверено на реальном Aseprite:** upstream `npm test` — 135 тестов
  (129 pass, 6 skip); `doctor --headless` — exit 0; headless MCP smoke
  `new name=01-walker` → `list` → `palette` → `draw grid` → `close` — ok;
  raw `pi` CLI smoke — 11,7 с, 24 487 токенов, точная ошибка валидатора и
  создание/закрытие `01-walker`; после финального `pnpm install`: full driver
  exit 0 (24,6 с), desktop typecheck 0, eslint/prettier/architecture/
  `git diff --check` — 0.
- **Оптимизации по итогам 16×16-раунда:**
  - `palette set`: `startIndex` + `replace:true` теперь явная `invalid_args`
    ошибка (не silent ignore), описания `palette`/`sprite_manage` документируют
    indexed index 0 = transparent;
  - `look ascii`: `GlyphTable` резервирует только реально используемые в регионе
    палитровые глифы; off-palette цвета берут свободные слоты (исправлен
    `too_large` на дефолтной 256-цветной RGB-палитре), добавлен тест;
  - общее MCP-guidance: blocked/empty/partial результат значит батч не применился;
    не передавать аргумент, описанный как игнорируемый с другим флагом; проверять
    один элемент крупного батча; `describeNamespace/searchTools/describeTool/
ALL_TOOLS` — глобальные биндинги, не члены `tools`; `describeTool` и IDs
    из create-вызовов уже были добавлены ранее;
  - upstream-тесты — 137 тестов (131 pass, 6 skip); реальный headless smoke
    `palette invalid_args` + RGB `look ascii` с 8 off-palette цветами — ok;
    targeted driver 36/36; A/B `thinking=medium` на 16×16: 230,5 с / 503 393
    токена против 283,7 с / 744 982 у high (−18,7% времени, −32,4% токенов) при
    сопоставимом качестве; отчёт `mcp-aseprite-thinking-ab-16x16-2026-12-15.md`.
