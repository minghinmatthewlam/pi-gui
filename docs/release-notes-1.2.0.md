# pi-gui 1.2.0

[English](#english) · [Русский](#русский)

## English

pi-gui 1.2.0 is a broad workflow release: the workbench gains a full Browser panel and a language-agnostic code navigation tool, agent adaptation works for every model with an explicit no-egress policy, and Windows computer use, sandbox performance and verification tooling are expanded without adding always-loaded models.

### Browser and workbench

- Replaced the preview panel with a full **Browser** side panel. The page lives in Electron main as a sandboxed `WebContentsView` with a shared in-memory partition; the user and the agent operate the same page.
- Any `http(s)` URL opens without a confirmation dialog. Non-web schemes (`file:`, `javascript:`, `data:`) and URLs with credentials are rejected; popups, permission requests and downloads are blocked.
- Added the deferred `browser` tool with navigation, DOM text/elements/snapshot, click/fill/press, waits, expectation checks, console/network checks and screenshots returned as file paths. `action:run` executes up to 20 steps in one model round trip and stops on the first failed step.
- Worked around Electron 37.10.3 history quirkiness (`getActiveIndex()`/`length()`, `goToOffset(±1)`) and ignored `ERR_ABORTED` during server redirects. Panel bounds are scaled from CSS pixels to DIP by the current zoom factor.
- Routed browser panel IPC through the shared main-frame handler so subframes cannot invoke browser operations.
- Shortened the `browser` description (361 → 195 characters), prompt snippet (52 → 42) and bounded `expectText` output (240 → 160). The cloud Electron flow completes the local page task in 3–4 model calls with 21,911–21,944 tokens in local runs versus 22,123 before trimming.

### Language-agnostic code navigation

- Added the deferred `code` tool: `map`, `outline`, `def`, `refs`, `related` and batched `run` (up to 8 steps), with no LSP, no per-language grammar and no persistent index. Declaration extraction uses language-independent line heuristics across common languages.
- Searches use on-demand ripgrep or a bounded Node fallback; results are capped by `budget_tokens` (64–2048) and compact line/kind/location output, never file bodies. Paths are confined to the workspace with `realpath`; `.env`, lockfiles, minified files and skip directories are excluded everywhere, including the fallback.
- Added tiny bounded LRU caches (192 KB results, 96 KB scans, 64 KB git-log entries, TTL 20 s). `hasGitMetadata` detects a newly created `.git` without restart, and `related` reuses cached `git log` co-change data; `git log --full-diff` fixes co-change discovery, and `clearCodeCaches()` resets every cache and counter.
- The Node fallback now uses an 8-worker bounded read pool with size-aware buffers: synthetic fallback `refs` improved from 530 ms to 123 ms (−77%) with the same results. Warm repeated `related` on a real repository improved from 172.6 ms to 100.4 ms (−42%).
- On the current cloud model (`opencode1/deepseek-v4.1-flash`), the 3-run `related` arm passed 3/3 with a median of 4,047 tokens, 5.8 s and 2 tool calls versus 6,579 tokens, 9.1 s and 7 calls for the baseline arm. The `nav` task passed 3/3 in both arms; the CLI harness keeps `code` active while production exposes it as deferred.

### Agent adaptation and context

- Lessons, verification recipes and micro-skills are available to every model with a capability fallback. Automatic injection is disabled for non-loopback models when the no-egress switch or `PI_GUI_NO_EGRESS=1` is active; cloud models remain available.
- Added deferred `session_search` over native Pi transcripts, goal continuations with verified criteria, task-readiness and verification-ledger updates, completion nudges, and read-only nested codemode detection (including `code` and `browser`).
- `prompt-surface` snapshot fixture and tests keep tool descriptions and schemas stable; `code` is deferred and `read-only` nested checks no longer invalidate previously verified criteria.
- Added adaptation UI with learning switch/forget, lesson usage counts and scoped freshness based on files named by the lesson.

### Windows computer use, sandbox and performance

- Expanded Windows computer use with UIA+ `elements`/`invoke`/`waitFor`/`verify`, `watch` frame checks, and full-access mode that opens approved windows without a confirmation dialog while keeping visible controls and Stop/Escape revocation. Ask/approve modes keep their confirmation flow.
- Added a persistent Windows AppContainer sandbox host (`PiSandbox.cs --serve` + client): warm sandbox commands improved from 891 ms to 14.6 ms, cwd/env state resets between commands, and one-shot isolation semantics remain covered by tests. Idle reset, session expiry, timeout/cancel and watchdog bounds are explicit.
- Cached executable lookup in the pinned Pi SDK patch, reducing full-access shell p50 from 359 ms to 206 ms (−43%). Shell timeouts have a 300 s default (60 s in tests), with an idle watchdog.
- Kept model context and tool results bounded; no always-loaded model or unbounded background loop was added.

### Interface and localization

- Added image viewer fit/zoom/copy, draggable project order in the sidebar, cleaner project-grouped chat rows, GPU-only temperature chip, MCP status/error pill in the sidebar footer, and polish for disabled actions, hover rows and agent status overflow.
- Localization now covers English and Russian; the unused `zh-CN` locale was removed. Added regression coverage for row hover, status overflow and session eviction.

### Testing and verification

- Added unit and real Electron coverage for browser URL/bounds/tool, browser panel, browser agent, cloud browser live (auto-skips when no provider config is present), `code` tool and project-code agent, computer-use full-access/UIA/watch, and sidebar/status/eviction regressions.
- Added self-contained acceptance tooling (`scripts/agent-eval/code-tool/acceptance.test.mjs`): benchmark runs inside the test, cloud-model summary check skips cleanly without artifacts, and lint is a separate check. Acceptance takes about 2.9 s.
- Added agent evaluation tools and fixtures (`tools/app-test`, `tools/http-probe`, task suite, AB/micro-skill batteries, code-tool benchmark/runner, prompt-surface snapshot).
- Fixed the PR Review and GitHub example fixtures for Windows: resolve a `gh.cmd` shim and PATH delimiter, and run Node-script gh fixtures through `node` instead of relying on a POSIX shebang.

Selected local development measurements on Windows (details and methodology in the [English README](../README.md#benchmarks) and [Russian README](../README.ru.md#benchmarks)):

| Scenario                                             |                      Before |                       After |                           Change |
| ---------------------------------------------------- | --------------------------: | --------------------------: | -------------------------------: |
| Windows shell, full access, p50                      |                      359 ms |                      206 ms |                       43% faster |
| Windows sandbox, warm auto/bash command              |                      891 ms |                     14.6 ms |                       61× faster |
| `code` fallback without ripgrep (synthetic repo)     |                      530 ms |                      123 ms |                       77% faster |
| `code` related, warm repeat (git-log cache)          |                    172.6 ms |                    100.4 ms |                       42% faster |
| Cloud `code` related, 3 runs (`deepseek-v4.1-flash`) | 6,579 tok / 9.1 s / 7 calls | 4,047 tok / 5.8 s / 2 calls | 38.5% fewer tokens, 36.4% faster |

### Compatibility and limits

- Existing Pi session history remains the source of truth; no competing history store was introduced.
- The Browser panel is one shared in-memory page per window. Downloads and popups are intentionally blocked; screenshots are paths to temporary files, not base64 data.
- Deferred tools load on demand through `tool_search`; the CLI code benchmark forces `code` active, so production token overhead for simple navigation can differ.
- Native Windows sandbox and computer-use features target Windows x64. Linux/macOS behavior and packaging remain covered by CI configuration; local checks for this entry were run on Windows.
- Cloud live checks require a configured provider/model in the agent `models.json` and skip otherwise. README comparisons are self-reported development runs, not independent rankings, billing estimates or guarantees for other models or quanta.
- Local validation for this entry covered driver tests, release helpers/config/version checks, workspace and desktop typechecks, format/lint/architecture checks, the self-contained acceptance/benchmark wrapper and targeted real Electron flows. The local desktop-unit run reached 229 passing tests before the 300 s command limit; the full baseline runs in CI `pnpm check`. Windows x64 setup/portable artifacts were built locally, staged and verified with `release-artifacts.mjs`; the GitHub Actions Release workflow did not trigger in this fork, so the release was published manually and Linux packages were not built. A full local desktop core E2E sweep and packaged installer smoke were not rerun as part of this local release entry.

## Русский

pi-gui 1.2.0 — крупный рабочий релиз: в рабочем пространстве появилась полноценная панель Browser и языконезависимый инструмент навигации `code`, адаптация агента работает для всех моделей с явной политикой no-egress, а управление компьютером Windows, производительность песочницы и средства проверки расширены без добавления постоянно загруженных моделей.

### Browser и рабочее пространство

- Панель предпросмотра заменена полноценной панелью **Browser**. Страница живёт в main-процессе Electron как изолированный `WebContentsView` с общей in-memory-сессией; пользователь и агент работают с одной страницей.
- Любой `http(s)` URL открывается без диалога подтверждения. Не-web схемы (`file:`, `javascript:`, `data:`) и URL с credentials отклоняются; всплывающие окна, запросы разрешений и загрузки заблокированы.
- Добавлен отложенный инструмент `browser`: навигация, текст/DOM/elements/snapshot, клик/ввод/клавиши, ожидания, проверки, консоль/сеть и скриншоты в виде путей к файлам. `action:run` выполняет до 20 шагов за один обмен с моделью и останавливается на первом неуспешном шаге.
- Учтены особенности истории Electron 37.10.3 (`getActiveIndex()`/`length()`, `goToOffset(±1)`); `ERR_ABORTED` при серверном редиректе не считается ошибкой. Границы панели пересчитываются из CSS-пикселей в DIP по текущему масштабу.
- IPC панели Browser переведён на общий main-frame helper, поэтому subframe не может вызывать операции браузера.
- Сокращены описание `browser` (361 → 195 симв.), prompt snippet (52 → 42) и лимит `expectText` (240 → 160). Облачный Electron-сценарий выполняет локальную задачу за 3–4 вызова модели и 21 911–21 944 токена в локальных прогонах против 22 123 до сокращения.

### Языконезависимая навигация по коду

- Добавлен отложенный инструмент `code`: `map`, `outline`, `def`, `refs`, `related` и пакетный `run` (до 8 шагов), без LSP, грамматик по языкам и постоянного индекса. Объявления извлекаются строковыми эвристиками для распространённых языков.
- Поиск идёт через ripgrep по требованию или ограниченный Node-fallback; вывод ограничен `budget_tokens` (64–2048) и компактными строками/локациями без тел файлов. Пути ограничены workspace через `realpath`; `.env`, lock-файлы, минифицированные файлы и skip-каталоги исключаются везде, включая fallback.
- Добавлены небольшие ограниченные LRU-кэши (192 КБ результаты, 96 КБ сканы, 64 КБ git-log, TTL 20 с). `hasGitMetadata` видит новый `.git` без перезапуска, `related` переиспользует кэш `git log`; `git log --full-diff` исправляет поиск co-change, а `clearCodeCaches()` сбрасывает все кэши и счётчики.
- Node-fallback использует пул из 8 воркеров с буферами по размеру файла: synthetic `refs` ускорен с 530 мс до 123 мс (−77%) с теми же результатами. Тёплый повтор `related` на реальном репозитории ускорен с 172,6 мс до 100,4 мс (−42%).
- На текущей облачной модели (`opencode1/deepseek-v4.1-flash`) `related` прошёл 3/3 за 3 прогона: медиана 4 047 токенов, 5,8 с и 2 вызова инструмента против 6 579 токенов, 9,1 с и 7 вызовов у baseline. `nav` прошёл 3/3 в обоих плечах; в CLI-стенде `code` принудительно активен, в production он deferred.

### Адаптация агента и контекст

- Уроки, рецепты проверок и micro-skills доступны всем моделям с capability fallback. Автоматическая инъекция отключается для non-loopback моделей переключателем no-egress или `PI_GUI_NO_EGRESS=1`; облачные модели остаются доступными.
- Добавлен отложенный `session_search` по нативным транскриптам Pi, цели с verified-критериями, обновления task-readiness и verification-ledger, completion-подсказки и распознавание read-only вложенного codemode (включая `code` и `browser`).
- Фикстура `prompt-surface` и тесты фиксируют описания и схемы инструментов; `code` отложен, а read-only вложенные проверки больше не инвалидируют ранее verified-критерии.
- Добавлен интерфейс адаптации с переключателем обучения/забывания, счётчиками использования уроков и freshness по файлам, названным в уроке.

### Управление компьютером Windows, песочница и производительность

- Управление компьютером расширено UIA+ действиями `elements`/`invoke`/`waitFor`/`verify`, проверками кадров `watch` и режимом полного доступа, где разрешённые окна открываются без диалога подтверждения, но видимые элементы управления и отзыв через Stop/Escape сохраняются. В Ask/Approve подтверждение остаётся.
- Добавлен постоянный Windows AppContainer sandbox-host (`PiSandbox.cs --serve` + клиент): прогретые команды песочницы ускорены с 891 мс до 14,6 мс, cwd/env сбрасываются между командами, изоляция one-shot подтверждена тестами. Явно заданы idle-reset, срок сессии, timeout/cancel и watchdog.
- Закэширован поиск исполняемых файлов в закреплённом патче Pi SDK: p50 shell в полном доступе снижен с 359 мс до 206 мс (−43%). Таймаут shell по умолчанию 300 с (60 с в тестах), с idle-watchdog.
- Контекст модели и результаты инструментов остаются ограниченными; постоянно загруженные модели и неограниченные фоновые циклы не добавлены.

### Интерфейс и локализация

- Добавлены просмотр изображений с fit/zoom/copy, перетаскивание порядка проектов в сайдбаре, более чистые строки сгруппированных чатов, GPU-чип температуры, индикатор/ошибка MCP в футере сайдбара и полировка disabled-действий, hover-строк и переполнения статуса агента.
- Локализация включает английский и русский; неиспользуемый `zh-CN` удалён. Добавлены регрессионные проверки hover строк, переполнения статуса и вытеснения сессий.

### Тестирование и проверка

- Добавлены unit- и реальные Electron-проверки для browser URL/bounds/tool, панели Browser, browser-agent, облачного live-браузера (скипается без конфига провайдера), `code` и project-code agent, computer-use full-access/UIA/watch, а также регрессии сайдбара/статуса/eviction.
- Добавлена самодостаточная приёмка (`scripts/agent-eval/code-tool/acceptance.test.mjs`): бенчмарк запускается внутри теста, проверка облачного summary корректно скипается без артефактов, lint вынесен отдельно. Приёмка занимает около 2,9 с.
- Добавлены инструменты и фикстуры оценки агента (`tools/app-test`, `tools/http-probe`, task suite, AB/micro-skill-батареи, code-tool benchmark/runner, снимок prompt-surface).
- Исправлены фикстуры примеров PR Review и GitHub для Windows: находятся `gh.cmd` shim и корректный разделитель PATH, а Node-скрипты фикстур `gh` запускаются через `node`, без расчёта на POSIX shebang.

Выбранные локальные замеры разработки на Windows (методика — в [английском README](../README.md#benchmarks) и [русском README](../README.ru.md#benchmarks)):

| Сценарий                                                   |                             До |                         После |                      Изменение |
| ---------------------------------------------------------- | -----------------------------: | ----------------------------: | -----------------------------: |
| Windows shell, полный доступ, p50                          |                         359 мс |                        206 мс |                 на 43% быстрее |
| Windows sandbox, прогретая auto/bash-команда               |                         891 мс |                       14.6 мс |               в 61 раз быстрее |
| `code` fallback без ripgrep (synthetic)                    |                         530 мс |                        123 мс |                 на 77% быстрее |
| `code` related, тёплый повтор (кэш git-log)                |                       172.6 мс |                      100.4 мс |                 на 42% быстрее |
| Облачный `code` related, 3 прогона (`deepseek-v4.1-flash`) | 6 579 ток. / 9.1 с / 7 вызовов | 4 047 ток. / 5.8 с / 2 вызова | −38.5% токенов, −36.4% времени |

### Совместимость и ограничения

- Нативная история Pi остаётся источником истины; конкурирующее хранилище истории не добавлялось.
- Browser — одна общая in-memory-страница на окно. Загрузки и popup намеренно заблокированы; скриншоты возвращаются как пути к временным файлам, а не base64.
- Отложенные инструменты загружаются по требованию через `tool_search`; CLI-бенчмарк принудительно держит `code` активным, поэтому накладные расходы токенов в production для простой навигации могут отличаться.
- Нативные песочница и управление компьютером ориентированы на Windows x64. Поведение и упаковка Linux/macOS остаются в зоне конфигурации CI; локальные проверки этого релиза выполнены на Windows.
- Облачные live-проверки требуют настроенного провайдера/модели в `models.json` агента и иначе скипаются. Замеры README — собственные замеры разработки, а не независимый рейтинг, расчёт стоимости или гарантия для других моделей и квантов.
- Локальная проверка этого релиза покрыла driver-тесты, release helpers/config/version, typecheck workspace и desktop, format/lint/architecture, самодостаточную приёмку/бенчмарк и целевые реальные Electron-сценарии. Локальный прогон desktop unit дошёл до 229 успешных тестов и упёрся в 300-секундный лимит команды; полный baseline выполняется в CI `pnpm check`. Windows x64 setup/portable-артефакты собраны локально, разложены и проверены через `release-artifacts.mjs`; GitHub Actions Release-workflow в этом форке не запустился, поэтому релиз опубликован вручную, а Linux-пакеты не собирались. Полный локальный прогон всех desktop core E2E и smoke упакованного установщика в рамках этой локальной записи не повторялись.

## Release validation / Проверка релиза

Windows x64; локальные проверки и целевые Electron-сценарии.

| Check / Проверка                                                                 | Result / Результат                                              |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Driver suite                                                                     | 695 pass, 2 platform skips, 0 fail                              |
| Self-contained acceptance + benchmark                                            | 6/6 pass, ~2.9 s                                                |
| Targeted real Electron flows (browser panel ×3, browser agent, cloud live, code) | 5 pass in final sweep; browser agent passed in preceding sweep  |
| Workspace + desktop typecheck                                                    | Pass                                                            |
| Format / lint / architecture / guards / extension examples / release helpers     | Pass                                                            |
| Desktop unit (local Windows)                                                     | 229 passed before the 300 s local command limit; full run in CI |
| Release config / release version (`v1.2.0`)                                      | Pass                                                            |
| Windows x64 artifacts (local build + staged manifest verify)                     | setup.exe, portable.exe, blockmap, latest.yml verified          |
| Release workflow / Linux packages                                                | Workflow did not trigger in fork; manual Windows release        |
| Full local desktop core E2E sweep / packaged installer smoke                     | Not rerun in this local entry                                   |
