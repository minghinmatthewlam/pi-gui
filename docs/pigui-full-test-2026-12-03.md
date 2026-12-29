# Полный тест PIGUI — 2026-12-03

> Хост: Windows, ветка `main` с большим незакоммиченным WIP. Всё ниже — факты, если не помечено «гипотеза».
> Использованные команды — в приложении Б, побочные эффекты прогона — в приложении В.

## 1. Условия прогона

| Параметр             | Значение                                                                                                              |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Хост                 | Windows 10.0.26100 x64, 32 ядра, 31.9 ГБ RAM, два дисплея 1920×1080, масштаб 100%                                     |
| Инструменты          | Node v24.16.0, pnpm 10.25.0, git 2.56.1, Playwright 1.58.2, Electron 37.10.3, electron-builder 26.8.1                 |
| Дерево               | HEAD `c9541628` (на 4 коммита впереди `origin/main`); 145 изменённых, ~195 неотслеженных файлов — WIP без коммитов    |
| Сборка               | `apps/desktop/out` пересобиралась в ходе прогона (последний раз 18:50 через `package:win:dir`), исходники не менялись |
| Окна                 | все видимые запуски — на втором дисплее (`PI_APP_TEST_DISPLAY=secondary`) или в фоне (`PI_APP_TEST_MODE=background`)  |
| Модель               | локальный Strata (`G:\Strata\host\server\index.mjs`), `strata/inkling-2-mini-gsq-rco-iq3_s`                           |
| Профиль пользователя | `C:\Users\Idel\.pi\agent` не изменялся: live-спеки и Agent Test копируют конфиг в temp                                |
| Нагрузка             | core-лана шла параллельно с live-ланой (26 мин) и обходами UI; повтор core — без live-нагрузки                        |

## 2. Сводка

| Область                                                                                                                                                | Результат                                                                                                             | Вердикт                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `format:check`                                                                                                                                         | падение, 986 файлов (966 — CRLF-артефакт, 20 реальных)                                                                | WIP + нет `.gitattributes`                                                      |
| `lint`                                                                                                                                                 | падение, 26 ошибок                                                                                                    | WIP                                                                             |
| `check:architecture`                                                                                                                                   | пройден (191 файл)                                                                                                    | ok                                                                              |
| `typecheck`                                                                                                                                            | пройден                                                                                                               | ok                                                                              |
| `test:guards`                                                                                                                                          | 83/120                                                                                                                | все 37 падений — непереносимость харнесса на Windows                            |
| catalogs / pi-sdk-driver / extension-ui                                                                                                                | падение / пройден / 9 из 9                                                                                            | `atomic-write` EPERM на Windows                                                 |
| extension-examples                                                                                                                                     | падение                                                                                                               | нужен `gh`, устаревшие бандлы, POSIX-фикстуры                                   |
| `test:desktop-unit`                                                                                                                                    | падение: 11 спек не загружаются                                                                                       | регрессия WIP (R2)                                                              |
| `windows-sandbox.test.mjs`                                                                                                                             | 6/6 на реальном helper                                                                                                | ok                                                                              |
| `verify-release-config`, `verify:launcher-contract`, `verify:runtime-model-registry`, `verify:packaged-runtime-deps:windows`, `verify:release-version` | пройдены                                                                                                              | ok                                                                              |
| `verify:install-copy`                                                                                                                                  | падение                                                                                                               | README в WIP перестал соответствовать guard                                     |
| `i18n:check`                                                                                                                                           | exit 0, но 30 ключей `zh-CN` без перевода                                                                             | WIP                                                                             |
| `pnpm audit`                                                                                                                                           | 233 адвизори (в prod 104, из них 4 critical)                                                                          | риск                                                                            |
| **E2E core**                                                                                                                                           | **254 passed / 88 failed / 9 skipped** (351, 50.5 мин)                                                                | 72% зелёные                                                                     |
| E2E core, повтор 59 упавших спек                                                                                                                       | 76 passed / 88 failed / 1 skipped (165, 30.4 мин) — те же 88                                                          | падения устойчивые, не нагрузка                                                 |
| **E2E live** (реальная модель)                                                                                                                         | **5 passed / 9 failed / 6 skipped** (26 мин)                                                                          | 7 из 9 — необработанные диалоги согласия (харнесс), 2 — поведение/формат модели |
| E2E native                                                                                                                                             | 5 passed / 0 failed                                                                                                   | ok                                                                              |
| Perf-профили                                                                                                                                           | 4 passed / 1 failed                                                                                                   | падение — фон на Windows                                                        |
| **Agent Test** ×2                                                                                                                                      | 43/53 и 44/53 проверки; скрытые задачи **0/9 и 0/9**                                                                  | отказ песочницы на длинных путях (R19); решения модели проходят 9/9 вне её      |
| Dev-лаунчер                                                                                                                                            | `test:dev:reload` падает (20 с на холодный старт); ручной запуск успешен                                              | ok с оговоркой                                                                  |
| Упакованная сборка                                                                                                                                     | `package:win:dir` за 118 с; приложение стартует, 0 ошибок консоли; штатные `test:prod:*` на Windows не работают (R23) | ok с оговоркой                                                                  |

Главное по существу (не по тестам):

1. **Windows-песочница ломается на длинных путях workspace** (R19) — воспроизведено напрямую; именно она даёт 0/9 в Agent Test — при этом решения модели проходят скрытые ассерты 9/9 вне песочницы.
2. **Диалоги согласия схлопывают переносы строк** (R12) — то, что пользователь подтверждает, читается слитно.
3. **Черновик теряется** при отмене `/tree` и после archive/restore (R1, R17).
4. **Тесты отстали от WIP**: 34 core-падения — новые точки входа UI; `test.fixme` отключил 5 live-сценариев (R13); live-спеки не обрабатывают диалоги согласия (R14).
5. **R2**: новый `local-ram-guard.ts` роняет 11 unit-спек — CI будет красным.

## 3. Статические проверки (`pnpm check` по шагам)

| Шаг                           | Результат            | Причина                                                                                                                                                                                                                                                                                                                  |
| ----------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `format:check`                | падение (986 файлов) | 966 — CRLF-артефакт: `core.autocrlf=true`, нет `.gitattributes`, prettier `endOfLine: "lf"`. Реальные расхождения — 20 файлов (15 неотслеживаемых, 5 закоммиченных: `edit-recovery-hint.ts`, `v3-mechanisms.spec.ts`, `v3-scenarios-b.spec.ts`, `v3-dead-endpoint.spec.ts`, `docs/opencode-task-completion-v3-tests.md`) |
| `lint`                        | падение (26 ошибок)  | `App.tsx`: 2 floating promise (строки 1057, 1477) + `max-lines` 1504 > 1447; 22 × `no-floating-promises` в `.test.mts` драйвера — top-level `test()` без `await`                                                                                                                                                         |
| `check:architecture`          | пройден              | 191 first-party файл                                                                                                                                                                                                                                                                                                     |
| `typecheck`                   | пройден              | все workspace + примеры расширений                                                                                                                                                                                                                                                                                       |
| `test:guards`                 | 83/120               | все 37 падений — пути с `\` в диагностике против `/` в regex; `contract-resolution` возвращает `undefined` для Windows-пути; `test-entrypoints` — «No tests found»                                                                                                                                                       |
| catalogs (`node --test`)      | падение              | `atomic-write.test.mts`: 40 конкурентных `writeFileAtomic` → `EPERM` на `rename` (R5)                                                                                                                                                                                                                                    |
| pi-sdk-driver (`node --test`) | пройден              |                                                                                                                                                                                                                                                                                                                          |
| extension-ui                  | 9/9                  |                                                                                                                                                                                                                                                                                                                          |
| extension-examples            | падение              | `pr-review` требует `gh` (не установлен); browser-бандлы `test-runs`, `usage`, `trace` устарели (`build:check`); `github` — `spawn EFTYPE` (POSIX-фикстура)                                                                                                                                                              |
| `test:release-helpers`        | пройден              |                                                                                                                                                                                                                                                                                                                          |
| `test:desktop-unit`           | падение              | 11 спек не загружаются: `No "exports" main defined … @earendil-works/pi-ai` из нового `local-ram-guard.ts:2` (ESM-only корень, Playwright гоняет CJS). Затронуты и ранее существовавшиеся спеки (`app-store-scheduled-tasks`, `tool-output-images`, `extension-notices`, `run-start-time`…)                              |

Дополнительно:

- `prettier --check . --end-of-line auto` обходит 344 файла в `apps/native/target` (1.8 ГБ, Rust-вывод не исключён в `.prettierignore`).
- `apps/native/` целиком неотслеживаем; `.serena/`, `data/` не игнорируются.
- `verify:install-copy` (`node scripts/verify-install-copy.mjs`) падает: README в WIP больше не содержит ожидаемой фразы про установку с Releases.
- `i18n:check`: `zh-CN: 30 keys still read English` — `timeline.tools.*`, `permissions.*`, `windowControls.*`, `settings.notifications.sound.*`, `settings.general.shell.title`, `files.openFailed`.

## 4. Гигиена

- `CLAUDE.md` — режим `120000` в индексе (symLink), на диске обычный файл с `AGENTS.md` — норма для Windows.
- CI на GitHub: последний зелёный «Desktop Core Trend» на `faf8edd6`; локальная ветка и WIP в CI не валидированы. `gh` не установлен.
- `pnpm audit`: 233 адвизори (5 critical, 112 high); в production — 104 (4 critical, 46 high). Для десктопа критично: `cross-spawn 7.0.6` (командная инъекция при запуске `.cmd` на Windows, исправлено в 7.1.0; используется только `scripts/launcher.mjs`). Остальное — сайт (`next`), `fast-uri`, `undici`, `sharp`, `ws`.
- Security-чеклист `main.ts`: `contextIsolation`, `sandbox`, `nodeIntegration:false`, `setWindowOpenHandler` deny + `openExternalWebUrl`, `will-navigate`/`will-frame-navigate` — чисто.
- `electron-builder` при сборке пишет `dependency not found on disk` для точных версий `parse5@6.0.1`, `retry@0.12.0`, `lru-cache@7.18.3`, `@aws-sdk/token-providers@3.1129.0`, `ws@8.20.0`, `ansi-regex@5.0.1`, `data-uri-to-buffer`… Проверка заголовка `app.asar`: пакеты `parse5`, `ansi-regex`, `retry`, `lru-cache`, `data-uri-to-buffer` в пакете есть (какие версии — не сверял; в workspace hoisted-версии другие: `parse5 5.1.1`, `ansi-regex 6.2.2`, `retry 0.13.1`, `lru-cache 11.2.7`), `@aws-sdk/token-providers` не искал. Приложение стартует; найдут ли зависимые пакеты нужные версии в рантайме (WebSocket-провайдеры, Bedrock) — не проверено. Список `verify:packaged-runtime-deps` проходит, то есть эти версии в нём не учитываются.

## 5. Находки ревью (проверены вручную)

### 5.1 Подтверждено

| #       | Серьёзность             | Где                                                                                                   | Что                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------- | ----------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1      | средняя                 | `apps/desktop/src/features/conversation/hooks/use-tree-fork-modals.tsx:112-148`                       | `openTreeModal` в `useCallback` без `composerDraft`/`flushComposerDraft` в зависимостях → замыкание хранит старый черновик. На реальном Electron после отмены `/tree` набранный текст не возвращается (пусто или сама строка `/tree`). Единственная точка входа — слэш-команда                                                                                                                                                                                                                                                                                                  |
| R2      | высокая (CI)            | `packages/pi-sdk-driver/src/local-ram-guard.ts:2`                                                     | value-импорт из ESM-only корня `@earendil-works/pi-ai` → 11 desktop-unit спек не грузятся в CJS                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| R3      | средняя                 | `packages/pi-sdk-driver/src/custom-provider-store.ts:156-166`                                         | при усадке `loaded_context_length` LM Studio пересчитывается `contextWindow`, но не `maxTokens` → невыполнимый бюджет вывода                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| R4      | средняя                 | `packages/pi-sdk-driver/src/runtime-supervisor.ts:838-845`                                            | в local-only провайдер без loopback-моделей исчезает из списка — сохранённые креды LM Studio не видны, пока сервер выключен                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| R5      | средняя                 | `packages/catalogs/src/node/atomic-write.ts`                                                          | `rename` без ретрая на EPERM/EBUSY — Windows-специфика                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| R6      | средняя                 | `apps/desktop/src/features/conversation/composer-surface.tsx:36-61`                                   | `describeComposerError`: `409`/`network` матчатся как подстрока (порт 4090, число в тексте) → ложный заголовок «сервер недоступен»                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| R7      | низкая                  | `app-store.ts:2784-2881`                                                                              | `deleteProject(…, false)` отменяется следующим `syncProjectCoverage`; из UI путь недостижим — всегда `true`                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| R8      | низкая                  | `app-store.ts:1526-1543`                                                                              | `setThemeMode` игнорирует аргумент, всегда `dark` (сознательное решение WIP; persisted `light`/`system` у существующих пользователей молча заменяется)                                                                                                                                                                                                                                                                                                                                                                                                                          |
| R9      | низкая                  | `App.tsx:296-323`                                                                                     | `openProjectChat` без re-entrancy: двойной клик по «+» создаёт две пустые сессии                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| R10     | низкая                  | `use-thread-actions.ts:210-219`                                                                       | таймер 1600 мс первого копирования снимает второе уведомление                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| R11     | низкая                  | `session-supervisor-utils.ts:278-285`                                                                 | `stopReason === "length"` → failed с советом «Compact the thread» даже если причина — малый `maxTokens`                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **R12** | **средняя**             | `extension-session-ui.tsx:232-234`, `main.css:3081-3086`; тексты — `agent-permissions.ts:170,215,221` | Диалоги согласия («Run in the Pi sandbox?», «Allow file changes?», «Run outside…») рендерят тело в `<p class="extension-dialog__body">` без `white-space: pre-wrap`: `\n` схлопывается, и «Folder: <путь> Network: blocked <команда>» читается одним абзацем (скриншоты в `.artifacts/full-test/e2e-live/results/`)                                                                                                                                                                                                                                                             |
| **R13** | **высокая (тесты)**     | `apps/desktop/tests/live/v3-scenarios-b.spec.ts:213`                                                  | `test.fixme(title, "<строка>", fn)` помечает fixme **не S11, а весь файл**: `playwright test --list` показывает «Total: 5 tests in 1 file», у всех аннотация `fixme@L213`; S11 как тест не объявлен. Сценарии S9, S10, S12, S14, S15 молча не работают                                                                                                                                                                                                                                                                                                                          |
| **R14** | **высокая (тесты)**     | `apps/desktop/tests/live/{queued-messages,parallel-provider-runs,tool-calls,v3-mechanisms}.spec.ts`   | Спеки не обрабатывают новые диалоги согласия (режим «Ask permission»): 7 из 9 падений live-ланы — run висит «busy», на экране «Run in the Pi sandbox?» / «Allow file changes?». Хелперы `chooseAgentPermissionMode`, `approveHostCommand` есть, применены только в `chat-progress-local`                                                                                                                                                                                                                                                                                        |
| **R15** | низкая (a11y)           | `apps/desktop/src/features/threads/thread-actions.tsx:211-232`; `model-selector`                      | Пункты контекстного меню треда — обычные `<button>` внутри `role="menu"`, без `role="menuitem"` (в `project-actions.tsx`, `file-context-menu.tsx`, `sidebar.tsx` роль есть). Кнопки в футере композера имеют имена-статусы: «Selected model is loaded and ready.», «How should Pi approve actions?» — имя не идентифицирует контрол                                                                                                                                                                                                                                             |
| **R16** | средняя (UX Agent Test) | `apps/desktop/src/features/agent-test/`                                                               | Этап со всеми проваленными проверками (0/9) показан зелёной галочкой «Завершён», счётчиков пройдено/провалено в свёрнутой строке нет. По внешнему виду прогон выглядит успешным (`panel-after.png`)                                                                                                                                                                                                                                                                                                                                                                             |
| **R17** | средняя                 | `thread-hierarchy-archive.spec.ts:159`                                                                | После archive/restore родителя черновик композера пуст (`Expected: "中文草稿…"`, `Received: ""`) — в обоих прогонах. Родственно R1: обещание «keeping history and drafts» не выполняется                                                                                                                                                                                                                                                                                                                                                                                        |
| **R18** | низкая                  | `mcp-codemode.spec.ts:20` (live)                                                                      | Модель выдала вызов инструмента текстом `<tool_call>{"name":"code",…}</tool_call>`; приложение показало сырую разметку как ответ, без предупреждения и без выполнения                                                                                                                                                                                                                                                                                                                                                                                                           |
| **R19** | **высокая (Windows)**   | `apps/desktop/sandbox/windows/PiSandbox.cs:133-137, 193`                                              | Песочница ломается на длинных путях. Прямой прогон `pi-sandbox-windows.exe` с растущей длиной `root`: 133, 143, 158 символов — ок (≈1 с); 168, 175, 181, 185, 193, 228 — команда висит до таймаута (exit 124); 233, 238, 242, 248, 255 — exit 125 за 0.3 с с текстом «Слишком длинный путь или имя файла. Полное имя файла должно содержать меньше 260 знаков, а имя каталога - меньше 248 знаков». Гипотеза о месте: `Path.Combine(root, ".pi", "sandbox", "home"…)` и `New-PSDrive … -Root '<root>'`. Воспроизведение: `node .artifacts/full-test/tools/sandbox-longpath.mjs` |
| **R20** | средняя (UX Windows)    | helper `pi-sandbox-windows.exe` → результат инструмента                                               | Текст ошибки приходит в cp866 и показывается кракозябрами: «Pi sandbox unavailable: ���誮� ������… 260 ������» — в логах Agent Test и в транскрипте                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **R21** | средняя (харнесс)       | `tests/helpers/electron-app.ts` (`setElectronWindowSize`) и 12 core-спек                              | На Windows окно с нативной рамкой: inner = outer − 16 px × 39 px (1464×941 при 1480×980). Все проверки «inner == запрошенный размер» падают: 900×600 → 884×561, 1200×760 → 1184×721, 1500×950 → 1484×911                                                                                                                                                                                                                                                                                                                                                                        |
| **R22** | средняя (Agent Test)    | `D:\Projects\AgentTestServices\native\worker.mjs:384-395`                                             | Скрытая проверка (`node verify.cjs`) выполняется **в той же песочнице**, что и команды агента. Когда песочница недоступна, любые решения считаются проваленными. Причины провалов скрытых проверок никуда не пишутся: в `run.json` у check нет поля ошибки, в `report.txt` логов hidden-этапа нет — из UI диагноз невозможен                                                                                                                                                                                                                                                    |
| **R23** | средняя (тесты)         | `apps/desktop/tests/helpers/packaged-app.ts:11-56`                                                    | Helper ищет только macOS-бандл `*.app` и `Contents/MacOS`. Штатные `test:prod:packaged-smoke`, `test:prod:packaged-terminal`, `test:prod:notification-settings` собирают `package:win:dir` и сразу падают: «No .app bundle found under …\release» (6 из 6 тестов за 8 с)                                                                                                                                                                                                                                                                                                        |
| **R24** | низкая (харнесс)        | `tests/helpers/scripted-openai-server.ts:47`                                                          | `JSON.parse(body)` на запросе с пустым телом → `SyntaxError: Unexpected end of JSON input`; роняет новый `agent-permissions.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **R25** | низкая (флак)           | `apps/desktop/scripts/windows-sandbox.test.mjs:171-185`                                               | «deadline kills the AppContainer descendant tree»: под нагрузкой `child-pid.txt` не успевает появиться (`ENOENT` через 5.1 с). В изоляции и во втором прогоне — 6/6                                                                                                                                                                                                                                                                                                                                                                                                             |
| **R26** | низкая (доки)           | `.agents/skills/testing-windows-desktop/SKILL.md:17-18`; `scripts/verify-install-copy.mjs`            | Скилл описывает старый сайдбар («New thread / Threads / Skills / Extensions / Settings», «Open a folder to start»); в WIP — «New thread / Scheduled / Threads», футер «Agent Test / Settings», текст «Open a folder to begin». Guard install-copy падает на новом README                                                                                                                                                                                                                                                                                                        |
| **R27** | низкая (инфра)          | `apps/desktop/package.json` (`test:e2e:runner`)                                                       | Каждый вызов пересобирает `out/` — нельзя повторить прогон, пока открыты другие e2e-окна. JSON-отчёт по относительному `PLAYWRIGHT_JSON_OUTPUT_NAME` кладётся в `apps/desktop/.artifacts/…` (каталог config), а не в cwd                                                                                                                                                                                                                                                                                                                                                        |
| **R28** | низкая (perf)           | `tests/perf/streaming-profile.spec.ts:411`                                                            | «paced wheel scrolling» в скрытом окне на Windows: 2 wheel-события и 6 кадров за 5.8 с (p95 кадра 1013 мс) вместо >50 и >100 — Chromium троттлит скрытое окно; это не продуктовая деградация                                                                                                                                                                                                                                                                                                                                                                                    |

### 5.2 Отсеяно при проверке

- «Утечка `Marshal.FreeHGlobal(handles)` в `PiSandbox.cs`» — helper однозапускный процесс; 24 байта hygiene, не утечка.
- «`marketing:render` ссылается на несуществующий workspace» — `video/package.json` существует (`@pi-app/video`).
- «bash полностью без гейта вне local-only» — в десктопе расширение всегда получает `permissionPolicy`; сценарий только для headless-использования без policy.
- «Hover-действия сообщений некликабельны» (core: `.timeline-message-actions intercepts pointer events`) — в изоляции «Edit message» кликается и в фоне, и в foreground (проба: trial click ok, реальный клик подставляет текст в композер). Падение привязано к состоянию после форка/регенерации — тайминг, не блокирующий дефект.
- «Меню группировки сайдбара пересоздаётся» — в foreground меню стабильно (0 пересозданий за 2.5 с), выбор «Time» отмечается.

### 5.3 i18n и a11y

- 38 из 97 TSX-файлов рендерера содержат строки вне каталогов (эвристика: JSX-текст и литеральные `title`/`aria-label`/`placeholder`).
- Панель Agent Test: 326 русских слов в исходниках, 0 вызовов `t()`; на экране 114 русских слов в английском UI. Русский не является локалью приложения (en, zh-CN).
- Новые WIP-строки на английском без `t()`: `task-diagnostics.tsx`, `tree-modal.tsx`, `new-thread-view.tsx`, `workbench.tsx`, `create-project-modal.tsx`, `fork-modal.tsx`, `header-memory.tsx`.
- `zh-CN`: 30 ключей без перевода (точный список — `pnpm i18n:check`). На экране остаются английскими «New thread», «Scheduled», «Threads», «Customize Sidebar», «Archive thread», «Settings», «Fork», «medium», «Ask permission», плейсхолдер композера, заголовок «Shell».
- A11y-базовая линия (кнопки/ссылки без имени, поля без подписи, картинки без alt): на таймлайне, Files, Review, Terminal, палитре и всех разделах настроек — 0 нарушений; единичные цели <24 px; `aria-label="Этапы проверки"` на `div` без роли; R15.

## 6. Известные долги (задокументированы)

- `test.fixme` один: S11 (`v3-scenarios-b.spec.ts:213`) — recovery после overflow на окне ≤12k. Фактически отключил ещё 5 сценариев (R13).
- TODO/FIXME в исходниках — нет.
- В CI не вызываются: `test:e2e:live`, `test:e2e:native`, `test:prod:*`, `test:perf:*`, `test:dev:reload`, `test:sandbox`.
- «Известное ограничение»: IPC-дедлок `node --test` в песочнице (`docs/agent-shell-speed-report.md:54`).
- `verify-pi-gui/prove.sh` на этом хосте неприменим: не поддерживает кастомный endpoint (Strata) и не учитывает `PI_APP_TEST_DISPLAY` вне test-режима.

## 7. E2E core-лана

Прогон 1: `apps/desktop/tests/core`, 139 файлов, 351 тест, 2 воркера, background, второй дисплей → **254 passed / 88 failed / 9 skipped**, 50.5 мин. Прогон 2 (те же 59 файлов с падениями, 165 тестов, без live-нагрузки) → **76 / 88 / 1**, 30.4 мин. Множество упавших спек совпадает полностью — падения детерминированные; единственное исключение — `computer-use.spec.ts:29` (прошёл во втором прогоне, флак).

Кластеры 88 падений (86 строк `spec:line`, две параметризованы ×2; полная таблица — приложение А):

| Кластер                                       | Тестов | Суть                                                                                                                                                                                                                                                                                                         | Что делать                                                                    |
| --------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| **UI-WIP** — спека не догнала новый интерфейс | 34     | нет кнопок Extensions/Skills (теперь раздел Settings), удалён Appearance, `thread-header-menu` не рендерится, `.session-list > .session-row` заменён, подпись модели без префикса `openai:`, группировка по умолчанию — новая «Projects», контекстное меню вынесено в portal, два `pre` в строке инструмента | обновить спеки под WIP (33 из 33 падают в обоих прогонах)                     |
| **Windows-харнесс**                           | 13     | нативная рамка окна (R21) — 11 тестов; недопустимое имя файла в NTFS (`changed-files:19`); POSIX-вставка в PowerShell-терминал (`integrated-terminal:178`)                                                                                                                                                   | `setContentSize` вместо `setSize` в харнессе; платформенно-зависимые фикстуры |
| **Кандидаты на дефект продукта**              | 38     | см. ниже                                                                                                                                                                                                                                                                                                     | разбор по одному; 37 падают в обоих прогонах                                  |
| Харнесс                                       | 1      | `scripted-openai-server` (R24)                                                                                                                                                                                                                                                                               | ловить пустое тело                                                            |
| Окружение хоста                               | 2      | `mentions-diff:14` (9 пунктов вместо 7), `open-in-editor:18`                                                                                                                                                                                                                                                 | зафиксировать фикстуры                                                        |

Кандидаты, которые стоит разобрать первыми:

1. **Черновик теряется после archive/restore** — `thread-hierarchy-archive:17` (R17).
2. **Review во временных репозиториях** — `review-layout:22`, `review-turns:92`, `review-scopes:258,335`, `turn-changes-card:70`, `changed-files:77` («Git review requires the checkout root»). В моем обходе Review для git-repo работал; гипотеза — CRLF/`core.autocrlf` или определение корня в temp-репо.
3. **Виды расширений** (8 тестов): `extension-view-security:18,111,140`, `extension-workspace-paths:24`, `extension-trace-view:86`, `extension-examples:36`, `extension-view-links:65`, `extension-usage-view:93` — состояние во frame не обновляется после действий. Гипотеза: устаревшие бандлы примеров (то же показывает unit-тест extension-examples) или Windows-пути в sandboxed iframe.
4. **Потоки расширений**: `extension-flags:125` (`/spawn-child` не создаёт сессию), `extension-tool-labels:85`, `extensions-dialogs:141` (уведомление не обновилось), `extensions-session-isolation:26` (заголовок от расширения не применился).
5. **Session lease** — `session-lease:31`: pid держателя lease ≠ pid приложения на Windows; если это не особенность харнесса, межпроцессная защита треда на Windows не работает.
6. Таймлайн и раскладка: `timeline-pinning:517,662,727`, `workbench-tabs:316,474`, `multi-window:357`, `worktrees:113`, `sidebar-ordering:154`, `transcript-annotations:81`, `workspace-file-lines:195`, `cross-project-thread-messages:79`, `sidebar-folder-collapse:12`, `smoke:81`, `worktrees:232`.

9 пропущенных: `app-lifecycle` ×5 (describe только для macOS), `extension-github-view` ×2 и `extension-examples:169` (skip на win32 — POSIX-фикстура), `open-folder:49` (macOS). Все — по условию в коде, не по ошибке.

## 8. Live-лана (реальная модель)

20 тестов, 1 воркер → **5 passed / 9 failed / 6 skipped**, 26.0 мин.

| Итог    | Тесты                                                                                                                                   | Причина                                                                                                                                                                                                                       |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| passed  | `file-attachments`, `streaming-scroll`, `submit-run`, `tree-command`, `v3-dead-endpoint` (S13, fail-fast на мёртвом endpoint за 19 с)   | —                                                                                                                                                                                                                             |
| failed  | `queued-messages:23`, `parallel-provider-runs:13`, `tool-calls:14`, `tool-calls:61`, `v3-mechanisms:117` (S1), `:147` (S7), `:178` (S8) | Диалог согласия не обработан спекой (R14); run остаётся «busy» до таймаута 90–200 с. Дополнительно в `queued-messages`/`tool-calls` промпт требует bash-heredoc, а `bash` на Windows — это PowerShell                         |
| failed  | `mcp-codemode:20`                                                                                                                       | Сырой `<tool_call>` текстом (R18)                                                                                                                                                                                             |
| failed  | `chat-progress-local:15`                                                                                                                | Задача выполнена верно (файл изменён, тема сохранена, «Ran 2 commands», 12 с), но модель не дала текст «вокруг» инструментов: ожидается ≥2 сообщений ассистента, получено 1. Ожидание теста против поведения маленькой модели |
| skipped | `extension-pr-review`                                                                                                                   | skip на win32 (POSIX-фикстура) — по условию                                                                                                                                                                                   |
| skipped | `v3-scenarios-b` ×5                                                                                                                     | Отключены `test.fixme` (R13) — **не по замыслу**                                                                                                                                                                              |

Модель в этом прогоне: команда `python - <<'PY' …` в промпте — гарантированный отказ на Windows; модель умеет PowerShell (в S7 написала `Get-ChildItem -Recurse -Filter …`), но спека этого не ждёт.

## 9. Native-лана

| Спека                             | Результат                                                               |
| --------------------------------- | ----------------------------------------------------------------------- |
| `strata-memory.spec.ts`           | passed — сэмплер определяет процесс Strata отдельно от LM Studio        |
| `notifications.spec.ts`           | passed — синяя точка снимается при возврате фокуса                      |
| `notification-onboarding.spec.ts` | passed — запрос разрешения при сворачивании окна с активной сессией     |
| `paste.spec.ts` ×2                | passed — вставка картинки из реального буфера в композер и в new-thread |
| `open-folder.spec.ts`             | не запускалась: `test.skip(process.platform !== "darwin")`              |
| `computer-use-*.spec.ts` ×4       | не запускались (см. §14)                                                |

Итог: 5/5. Побочный эффект `paste` на буфере обмена — в приложении В.

## 10. Самопроверка Agent Test на реальной модели

Запуск через реальное приложение: кнопка «Agent Test» → «Запустить тесты», изолированная копия сервиса во временном профиле, история пользователя в `D:\Projects\AgentTestServices\data` не затронута. Обе попытки завершились со статусом `completed`, все 5 этапов — «Завершён».

| Этап                          | Прогон 1 (11 мин 38 с, 488 999 токенов) | Прогон 2 (10 мин 41 с, 433 442 токена) |
| ----------------------------- | --------------------------------------- | -------------------------------------- |
| Механизмы агента (контракты)  | 33/33, 0 токенов                        | 33/33                                  |
| Практические задачи           | 3/3                                     | 3/3                                    |
| Возможности модели            | 2/2                                     | 2/2                                    |
| Задачи со скрытыми проверками | **0/9** (stableTasks 0)                 | **0/9** (stableTasks 0)                |
| Сравнение версий (песочница)  | 5/6                                     | 6/6                                    |

- «Сравнение версий» оба раза пишет «Сохранена первая версия PIGUI» — для каждого чистого профиля это первый прогон; сравнение с предыдущей версией в этих условиях не выполнялось.
- Единственное падение песочницы («deadline kills the AppContainer descendant tree») — флак под нагрузкой (R25).

**Почему скрытые задачи 0/9.** Логи прогона 2 (`.artifacts/full-test/agent-test-2/service-data/runs/<id>/hidden.log`):

- 14 сообщений «Pi sandbox unavailable: <cp866-кракозябры> … Command exited with code 125» и 19 упоминаний «sandbox unavailable» от самой модели; 28 предупреждений «workspace integrity label not applied (Win32 5); relying on AppContainer grants».
- Модель ведёт себя правильно: не запрашивает `host_access` (запрещено условием), пишет `solution.cjs` через file-инструменты и честно сообщает: «could not run a Node check in this session», «Verification status: not executed».
- Все 9 решений (`uniqueSorted`, `median`, `countValues` × 3 попытки) **проходят скрытые ассерты вне песочницы**: перепроверено теми же строками из `native/fixtures.js` обычным `node` — 9 из 9 PASS (`node .artifacts/full-test/tools/hidden-recheck.cjs .artifacts/full-test/agent-test-2/service-data/runs/637e6c53-e724-4395-8fef-aad68142fbeb`).
- Проверятор запускает `node verify.cjs` в той же песочнице (`worker.mjs:384-395`), на путях ещё длиннее (`…\checkers\<относительный путь с дефисами>\`), и там `HIDDEN_CHECKS_PASSED` не появляется ни разу.
- Корень — R19: пути задач скрытого этапа в изолированном профиле (`…\pi-gui-user-data-XXXXXX\agent-test-service\data\…\attempt-N\<task>`) — порядка 170–195 символов по архивным копиям прогона и попадают в зону отказа песочницы.

Вывод: 0/9 — не вердикт качеству модели, а отказ песочницы; модель решила все 9 попыток. При этом UI показывает этап как успешно завершённый (R16), а причин не сохраняет (R22).

## 11. Обход интерфейса

Поверхности: пустое состояние, новый тред, таймлайн, Files, Review, Terminal, палитра команд, все 7 разделов настроек, Agent Test, zh-CN, контекстное меню треда, меню группировки. Скриншоты: `.artifacts/full-test/{tour,tour2,tour3-fg,probe,probe-actions-fg}/shots`.

- Вёрстка стабильна, сломанной вёрстки нет. «Пустая полоса» над терминалом оказалась кадром середины анимации: в устоявшемся состоянии `canvas` начинается сразу под заголовком вкладки.
- **Черновик теряется при отмене `/tree`** (дважды) — R1.
- **Раздел «Appearance» и переключатель Light/Dark удалены** в WIP.
- Пустое состояние: заголовок в шапке обрезан до «Open a folder to b…» при свободном месте (подтверждено и в упакованной сборке).
- Общие → Shell на Windows показывает плейсхолдер `/bin/zsh` (косметика).
- Чип «RAM 69–74%» в шапке горит янтарным во всех состояниях, включая пустое.
- Меню группировки: три варианта — Projects (по умолчанию), Time, Workspace; стабильно, выбор отражается `aria-checked`.
- Контекстное меню треда по правому клику работает: Rename thread, Pin thread, Archive thread, Add scheduled task…, Copy session ID, Delete chat… — но без `role="menuitem"` (R15).
- «Edit message» на сообщении пользователя кликается, текст возвращается в композер.
- Встроенный терминал на Windows: `echo FULLTEST_TERMINAL_MARKER` через реальный PTY — пройдено.
- Упакованная сборка (`release/win-unpacked/pi-gui.exe`): пустое состояние и настройки открываются, 0 ошибок в консоли, `pi/1.0.1 Chrome/138 Electron/37.10.3`.

## 12. Dev-лаунчер, упакованная сборка

**Dev-лаунчер.** `test:dev:reload` падает за 48 с: «Timed out waiting for marker renderer=renderer-probe-v1 … connect ECONNREFUSED 127.0.0.1:9333» — бюджет 20 с на холодный старт (сборка main/preload + 4 tsc-watcher) на этом хосте недостаточен; файлы-пробы восстановлены. Ручной запуск `node scripts/dev.mjs` с изолированным `PI_APP_USER_DATA_DIR`, background, второй дисплей: `dev server running … http://localhost:5173/`, `starting electron app...`, `spawn pnpm ENOENT` отсутствует — критерий скилла `testing-windows-desktop` выполнен. Дерево процессов лаунчера остановлено по его же pid.

**Perf** (`tests/perf`, 73 с): 4 passed / 1 failed. 12 параллельных детей: main-loop lag P50 0 мс, P95 1.1 мс, P99 1.6 мс, max 4.4 мс, blocked 2.5%; renderer lag P95 1.7 мс, max 87.3 мс, blocked 8.8%; стриминг короткого треда: 1.46 мс CPU main на дельту, создание сессии во время стрима 99 мс. Кадровые метрики рендерера в скрытом окне не значимы (0–1 кадр). Падение — R28.

**Упакованная сборка.** `package:win:dir` — exit 0 за 118 с, `release/win-unpacked` 512 МБ. Штатные production-спеки на Windows неработоспособны (R23): 6 из 6 падают мгновенно. Сделан ручной smoke через CDP (временная спека, копия в `.artifacts/full-test/tools/specs/`): приложение стартует, рендер загружен, настройки открываются, 0 ошибок консоли; в stderr только строка `DevTools listening`. Не проверено в упакованном виде: терминал, уведомления, виды расширений, установка через setup.exe. Предупреждение electron-builder о ненайденных зависимостях — §4.

## 13. Что улучшить — приоритеты

**P0 — блокирует доверие к тестам и CI**

1. R19: убрать ограничение по длине пути в песочнице (короткие внутренние пути вне `root`, префикс `\\?\` для Win32-вызовов, отказ с понятной ошибкой вместо зависания). После — перегнать скрытый этап Agent Test.
2. R13: вернуть S9, S10, S12, S14, S15 в прогон (`testInfo.fixme(true, reason)` внутри тела S11).
3. R2: deep-импорт вместо корня `@earendil-works/pi-ai` в `local-ram-guard.ts` — вернёт 11 unit-спек.
4. R14: в live-спеках выбирать режим разрешений (`chooseAgentPermissionMode(…, "Full access")`) и давать Windows-совместимые команды либо `test.skip(win32)` там, где промпт требует heredoc.
5. Обновить 34 core-спеки под новый UI (приложение А, кластер UI-WIP).
6. `.gitattributes` (`* text=auto eol=lf`) — снимает 966 файлов с `format:check`; `await` для 22 `test()` в `.test.mts`; floating promises и `max-lines` в `App.tsx`.
7. R23: научить `packaged-app.ts` находить `release/win-unpacked/pi-gui.exe` — иначе packaged-smoke на Windows не существует.

**P1 — продукт**

8. R1/R17: сохранение и восстановление черновика (зависимости `useCallback`, restore после archive).
9. R12: `white-space: pre-wrap` или размеченные поля «Папка / Сеть / Команда» в диалогах согласия; R20: выводить ошибку песочницы в UTF-8.
10. R16/R22: в Agent Test — индикатор провала и счётчики на этапе, хранить причины провалов скрытых проверок, выполнять проверку вне песочницы агента.
11. R5: ретрай/очередь на путь в `atomic-write`.
12. R3, R4, R6: `maxTokens` LM Studio, видимость провайдера в local-only, точный матч ошибок композера.
13. R18: детект нераспарсенного `<tool_call>` в финальном тексте → предупреждение «модель выдала вызов инструмента текстом» и/или повтор.
14. R15: `role="menuitem"`, осмысленные `aria-label` селекторов.

**P2 — инфраструктура и гигиена**

15. R21: `setContentSize` в `setElectronWindowSize`; убрать проверки координат, зависящие от рамки (11 тестов).
16. `pnpm audit`: `cross-spawn` ≥ 7.1.0, обновить `next`/`undici`/`ws` для сайта.
17. CI: Windows-раннер для guards и packaged; live/native/perf/prod — хотя бы по расписанию.
18. `.prettierignore` += `apps/native/target`; `.gitignore` для `.serena/`, `data/`, `apps/native/`.
19. R26: обновить скилл и README install copy.
20. R24, R25, R28: устойчивость харнесса (пустое тело, ожидание pid-файла, видимое окно для wheel-perf).
21. R27: флаг «без пересборки» у `test:e2e:runner`.
22. Разобрать `dependency not found on disk` при `package:win:dir` (§4): сверить версии зависимостей в `app.asar` с требованиями pi-пакетов и добавить их в `verify:packaged-runtime-deps`.

## 14. Не проверено и почему

- **Computer Use**: 3 live-спеки и 4 native-спеки (`computer-use-*.spec.ts`) — управляют реальным указателем, Paint и браузером пользователя (одна проигрывает SoundCloud). Запуск только по отдельному запросу.
- **Облачные провайдеры**: проверялся только локальный Strata.
- **`verify-pi-gui/prove.sh`**: не поддерживает кастомный endpoint и игнорирует `PI_APP_TEST_DISPLAY` вне test-режима — показал бы окна на основном дисплее.
- **Только macOS/Linux** (skip по условию): `open-folder` (native и core), `app-lifecycle` ×5, `extension-github-view` ×2, `extension-examples` PR Review, live `extension-pr-review`; Linux-заголовок окна.
- **Инсталляторы**: `package:win` (NSIS/portable) не собирался; существующие `pi-gui-1.0.1-x64-{setup,portable}.exe` от 30.11 не тронуты и не проверялись.
- **Упакованное приложение**: терминал, уведомления, виды расширений, реальный диалог открытия папки (`open-folder-real`).
- **Сайт и маркетинг**: `pnpm --filter @pi-gui/website build`, `marketing:render`.
- **ОС-уровень уведомлений**: проверялся только in-app blue dot и запрос разрешения, не сами тосты.
- **Другие конфигурации дисплеев**: масштаб ≠ 100%, один дисплей.
- **Корень R19**: место в `PiSandbox.cs` указано гипотезой; нужен прогон helper под отладчиком с длинным `root`.
- **Причины отдельных скрытых проверок Agent Test**: сервис их не пишет (R22); после исправления R19 нужен новый прогон.
- **`pnpm check` целиком**: шаги запускались по отдельности; суммарный `pnpm check` не повторялся.

## Приложение А. Core-падения по тестам

Столбец «Повтор» — статус того же теста во втором прогоне 59 спек. Две строки параметризованы (`interaction-motion:22`, `sidebar-drawer:90`) и дают 88 тестов из 86 строк.

| #   | Спека                                        | Тест                                                                     | Повтор | Кластер   | Причина                                                                              |
| --- | -------------------------------------------- | ------------------------------------------------------------------------ | ------ | --------- | ------------------------------------------------------------------------------------ |
| 1   | `agent-permissions.spec.ts:14`               | permission modes enforce native boundaries, recover an empty Strata fina | FAIL   | харнесс   | харнесс: `scripted-openai-server` падает на `JSON.parse` пустого тела                |
| 2   | `archive.spec.ts:10`                         | archives a hovered thread into a restorable sidebar section              | FAIL   | UI-WIP    | `.session-list > .session-row` больше нет (новый сайдбар)                            |
| 3   | `changed-files.spec.ts:19`                   | preserves an exact changed-file path through diff and stage actions      | FAIL   | WIN       | имя файла с `"`, `>` и табом недопустимо в NTFS                                      |
| 4   | `changed-files.spec.ts:77`                   | shows Git status as unavailable without losing reviewed files            | FAIL   | кандидат  | Review: «Git review requires the checkout root» во временном репо                    |
| 5   | `computer-use.spec.ts:29`                    | window-scoped Computer Use: finish ────────                              | pass   | кандидат  | диалог Computer Use не появился                                                      |
| 6   | `context-rail.spec.ts:15`                    | turn timing markers render without a prompt rail                         | FAIL   | UI-WIP    | `timeline-turn-marker` больше не рендерится                                          |
| 7   | `cross-project-thread-messages.spec.ts:79`   | an agent messages a thread in another project, which shows where it came | FAIL   | кандидат  | второй шаг скриптованного сценария не успел за 5 с (нагрузка)                        |
| 8   | `delete-chat.spec.ts:15`                     | settings is in the sidebar footer and deleting a chat requires confirmat | FAIL   | UI-WIP    | `thread-header-menu` не рендерится                                                   |
| 9   | `custom-endpoints.spec.ts:407`               | custom endpoint dialog supports a long-list keyboard flow with sticky ac | FAIL   | WIN       | нативная рамка окна: 900×600 → 884×561                                               |
| 10  | `delete-chat.spec.ts:106`                    | chat deletion stays pending and keeps the dialog open on a trash error   | FAIL   | UI-WIP    | `thread-header-menu` не рендерится                                                   |
| 11  | `extension-command-compatibility.spec.ts:47` | fails fast for unsupported handoff-like commands and learns terminal-onl | FAIL   | UI-WIP    | нет кнопки Extensions                                                                |
| 12  | `extension-dock-reload.spec.ts:44`           | resets dock expansion on /reload and extension enable or disable transit | FAIL   | UI-WIP    | нет кнопки Extensions                                                                |
| 13  | `extension-dock-reload.spec.ts:95`           | refreshes runtime with new extension output and keeps the dock collapsed | FAIL   | UI-WIP    | нет кнопки Extensions                                                                |
| 14  | `extension-examples.spec.ts:36`              | the actual Test Runs example streams real processes, retains closed-tab  | FAIL   | кандидат  | пример Test Runs: ожидаемый заголовок не появился                                    |
| 15  | `extension-flags.spec.ts:125`                | a session an extension starts in place keeps the thread's flags          | FAIL   | кандидат  | `/spawn-child` не создал новую сессию                                                |
| 16  | `extension-tool-labels.spec.ts:85`           | an extension tool's row shows the label it registered, live and after re | FAIL   | кандидат  | нет ответа ассистента после инструмента расширения                                   |
| 17  | `extension-trace-view.spec.ts:86`            | the Trace example shows a live waterfall of the reply's model calls and  | FAIL   | кандидат  | пример Trace: `trace-args` не найден                                                 |
| 18  | `extension-view-links.spec.ts:65`            | an extension view opens https links and threads beside its own           | FAIL   | кандидат  | https-ссылка из вида не открылась                                                    |
| 19  | `extension-usage-view.spec.ts:93`            | the Usage example totals real pi sessions for the folder and explains wh | FAIL   | кандидат  | строка сессии «Review the redesign PR» не найдена                                    |
| 20  | `extension-view-security.spec.ts:18`         | custom frontend exchanges Chord state while its opaque frame cannot acce | FAIL   | кандидат  | вид расширения: состояние не обновилось после Increment                              |
| 21  | `extension-workspace-paths.spec.ts:24`       | extension cards, views and draft attachments resolve files through a lin | FAIL   | кандидат  | вид расширения: статус «Outside blocked» не показан                                  |
| 22  | `extension-view-security.spec.ts:111`        | a failed author mount keeps conversation editable and Reload view recove | FAIL   | кандидат  | вид расширения: счётчик остался на 0 после Reload view                               |
| 23  | `extensions-dialogs.spec.ts:141`             | renders extension dialogs in the Electron surface and routes responses b | FAIL   | кандидат  | уведомление расширения не обновилось (lines 1 вместо 2)                              |
| 24  | `extension-view-security.spec.ts:140`        | two real windows share one task backend while their frame connections re | FAIL   | кандидат  | два окна: счётчик вида не синхронизировался                                          |
| 25  | `extensions-session-isolation.spec.ts:26`    | keeps extension widgets, status, and title scoped to the active session  | FAIL   | кандидат  | заголовок, заданный расширением, не применился                                       |
| 26  | `extensions.spec.ts:195`                     | labels local package extensions by package root instead of index entrypo | FAIL   | UI-WIP    | нет кнопки Extensions                                                                |
| 27  | `extensions.spec.ts:473`                     | manages extensions and prefers runtime commands over colliding host acti | FAIL   | UI-WIP    | нет кнопки Extensions                                                                |
| 28  | `fork-from-message.spec.ts:15`               | forks a thread from an assistant response into a new sidebar session     | FAIL   | кандидат  | Edit message перехватывается обёрткой после форка (в изоляции клик проходит)         |
| 29  | `extensions.spec.ts:650`                     | switches pi-gui tools off app-wide and keeps them off after a restart    | FAIL   | UI-WIP    | нет `extensions-list`/кнопки Extensions                                              |
| 30  | `extensions.spec.ts:710`                     | lists pi's add-ons as Built into pi and switches them in pi's extensions | FAIL   | UI-WIP    | нет кнопки Extensions                                                                |
| 31  | `interaction-motion.spec.ts:22`              | interaction feedback and motion respect no-preference                    | FAIL   | UI-WIP    | `thread-header-menu` не рендерится                                                   |
| 33  | `integrated-terminal.spec.ts:178`            | writes an oversized terminal paste in chunks instead of dropping it      | FAIL   | WIN       | POSIX-команды в огромной вставке; PowerShell/PTY на Windows                          |
| 34  | `mentions-diff.spec.ts:14`                   | shows workspace file mentions from the composer and inserts the selected | FAIL   | окружение | в меню упоминаний 9 пунктов вместо 7 (лишние файлы во временном workspace)           |
| 35  | `message-actions.spec.ts:15`                 | shows response metrics and regenerates a reply in a separate thread      | FAIL   | кандидат  | Regenerate response перехватывается обёрткой (в изоляции hover-кнопки кликабельны)   |
| 36  | `model-scope-toggle.spec.ts:19`              | switches between app-global and per-repo model scope while worktrees inh | FAIL   | UI-WIP    | подпись модели `gpt-5` без префикса `openai:`                                        |
| 37  | `model-change-keeps-draft.spec.ts:15`        | changing model or thinking from the composer footer keeps the typed prom | FAIL   | UI-WIP    | подпись модели `gpt-5` без префикса `openai:`                                        |
| 38  | `multi-window.spec.ts:295`                   | opens multiple app windows with independent workspace and thread selecti | FAIL   | кандидат  | строка сессии «Beta thread» не найдена                                               |
| 39  | `multi-window.spec.ts:357`                   | keeps each window selection when a background window changes transparenc | FAIL   | кандидат  | прозрачность фонового окна не изменилась                                             |
| 40  | `new-thread-composer.spec.ts:98`             | new thread hides the onboarding notice after picking a thread model      | FAIL   | UI-WIP    | подпись модели `gpt-4o` без префикса `openai:`                                       |
| 41  | `open-in-editor.spec.ts:18`                  | shows the detected editor beside the side panel toggle                   | FAIL   | окружение | `open-in-editor` не показан на этом хосте (детект редактора)                         |
| 42  | `persistence.spec.ts:359`                    | preserves durable ui state when one startup workspace is unavailable     | FAIL   | UI-WIP    | тема принудительно dark → пресет `vscode` (R8)                                       |
| 43  | `review-layout.spec.ts:22`                   | Review shows the diff beside a filterable file tree with Staged and Unst | FAIL   | кандидат  | Review: добавленные строки не найдены в diff                                         |
| 44  | `review-turns.spec.ts:92`                    | Last turn captures actual tool edits and a response pins its own saved c | FAIL   | кандидат  | Last turn: ответ «First capture complete» не появился                                |
| 45  | `review-scopes.spec.ts:258`                  | choosing another review checkout preserves the task and terminal checkou | FAIL   | кандидат  | пункт меню с Windows-путём в `data-option-id` не найден                              |
| 46  | `review-scopes.spec.ts:335`                  | large changed-file lists scroll with bounded row layout and expandable c | FAIL   | кандидат  | Review: длинный список не прокрутился до `source 1999`                               |
| 47  | `session-lease.spec.ts:31`                   | a second pi-gui process cannot open a thread the first one holds         | FAIL   | кандидат  | pid держателя lease ≠ pid приложения (Windows)                                       |
| 48  | `secondary-surface-inset.spec.ts:26`         | Back to app lines up with New thread below the window buttons            | FAIL   | WIN       | расхождение 1 px (рамка окна)                                                        |
| 49  | `settings-general.spec.ts:71`                | settings nav search filters sections, opens the first match and clears o | FAIL   | UI-WIP    | раздел Appearance удалён                                                             |
| 50  | `sidebar-drawer.spec.ts:90`                  | dismisses the narrow sidebar drawer at 560px                             | FAIL   | WIN       | нативная рамка окна: −16 px по ширине                                                |
| 52  | `sidebar-drawer.spec.ts:148`                 | keeps the docked sidebar above the narrow breakpoint                     | FAIL   | WIN       | нативная рамка окна: −16 px по ширине                                                |
| 53  | `sidebar-folder-collapse.spec.ts:12`         | folds a folder group from its row and keeps it folded across restart     | FAIL   | кандидат  | пункт меню Workspace «not stable/detached» (в foreground стабилен)                   |
| 54  | `sidebar-recency.spec.ts:23`                 | caps each time bucket at five and hides workspace headers                | FAIL   | UI-WIP    | группировка по умолчанию — новая «Projects», `Time` не отмечен                       |
| 55  | `sidebar-recency.spec.ts:60`                 | does not bump Today when a thread is opened                              | FAIL   | UI-WIP    | группировка по умолчанию «Projects»: регион Today пуст                               |
| 56  | `sidebar-recency.spec.ts:91`                 | bumps a sent thread to the top of Today                                  | FAIL   | UI-WIP    | группировка по умолчанию «Projects»                                                  |
| 57  | `sidebar-recency.spec.ts:130`                | selects pinned threads first with 1-9 and paints badges while the modifi | FAIL   | UI-WIP    | группировка по умолчанию «Projects»                                                  |
| 58  | `sidebar-recency.spec.ts:214`                | groups seeded Last 7 Days, Last 30 Days, and Older threads               | FAIL   | UI-WIP    | группировка по умолчанию «Projects»                                                  |
| 59  | `sidebar-ordering.spec.ts:154`               | pinned sidebar threads can be reordered and repinned threads return to t | FAIL   | кандидат  | таймаут 60 с при перестановке закреплённых тредов                                    |
| 60  | `sidebar-recency.spec.ts:333`                | caps a long Last 7 Days bucket and sorts the folder by last send         | FAIL   | UI-WIP    | группировка по умолчанию «Projects»                                                  |
| 61  | `sidebar-toggle.spec.ts:119`                 | toggles and persists the primary sidebar from the button and keyboard sh | FAIL   | UI-WIP    | кнопка Appearance удалена                                                            |
| 62  | `sidebar-visual-affordances.spec.ts:12`      | sidebar menus show icons, row actions are centered and settings keeps re | FAIL   | UI-WIP    | `thread-header-menu` не рендерится                                                   |
| 63  | `sidebar-toggle.spec.ts:227`                 | keeps collapsed sidebar out of narrow windows and reopens from the butto | FAIL   | WIN       | нативная рамка окна: 1200×760 → 1184×721                                             |
| 64  | `skills-settings.spec.ts:12`                 | shows skills and settings surfaces from runtime data                     | FAIL   | UI-WIP    | нет кнопки Skills                                                                    |
| 65  | `smoke.spec.ts:81`                           | aligns workspace names with session titles in the sidebar gutter         | FAIL   | кандидат  | пункт меню Workspace «not stable/detached» (в foreground стабилен)                   |
| 66  | `terminal-diff-layout.spec.ts:10`            | Review and Terminal share one side workspace while the composer stays av | FAIL   | WIN       | смещение 16 px между панелями (рамка окна)                                           |
| 67  | `thread-hierarchy-archive.spec.ts:17`        | children nest under their parent; the archive tool archives only finishe | FAIL   | кандидат  | черновик не восстановлен после archive/restore (родственно R1)                       |
| 68  | `thread-menu.spec.ts:28`                     | right-click thread menu supports rename, archive/restore, mark read, and | FAIL   | UI-WIP    | контекстное меню перенесено (portal); пункты без `role=menuitem`, нет «Mark as read» |
| 69  | `thread-menu.spec.ts:170`                    | header and right-click menus match, show shortcuts, and Shift chords ren | FAIL   | UI-WIP    | контекстное меню перенесено (portal)                                                 |
| 70  | `timeline-overflow.spec.ts:224`              | keeps long tool metadata and user rows inside the transcript at wide and | FAIL   | WIN       | нативная рамка окна: 1500×950 → 1484×911                                             |
| 71  | `timeline-overflow.spec.ts:286`              | keeps a run error with a huge unbroken token inside the composer and tra | FAIL   | WIN       | нативная рамка окна                                                                  |
| 72  | `thread-switcher.spec.ts:26`                 | Ctrl-Tab switches threads in most-recently-used order and keeps it acros | FAIL   | UI-WIP    | `.session-list > .session-row` больше нет                                            |
| 73  | `timeline-pinning.spec.ts:517`               | restores a thread's saved off-bottom scroll position after switching ses | FAIL   | кандидат  | восстановление позиции прокрутки: 520 вместо >700                                    |
| 74  | `timeline-pinning.spec.ts:662`               | keeps a reopened virtualized long transcript stable                      | FAIL   | кандидат  | виртуализация: 9 видимых строк вместо ≥10                                            |
| 75  | `timeline-pinning.spec.ts:727`               | keeps the mid-thread viewport stable when the composer grows away from t | FAIL   | кандидат  | стабильность вьюпорта при росте композера                                            |
| 76  | `tool-output-images.spec.ts:28`              | shows images a tool returned in its row, not their base64 text           | FAIL   | UI-WIP    | в строке инструмента два `pre.timeline-tool__pre` (strict mode)                      |
| 77  | `transcript-annotations.spec.ts:81`          | adds transcript selections to chat with comments and sends them before t | FAIL   | кандидат  | таймаут 90 с при добавлении выделения                                                |
| 78  | `turn-changes-card.spec.ts:70`               | a turn that edits files gets a changes card whose rows open that file's  | FAIL   | кандидат  | Review: строка «line two» не найдена в diff                                          |
| 79  | `window-controls.spec.ts:55`                 | every screen has window controls on Linux and none elsewhere             | FAIL   | UI-WIP    | нет кнопки Skills                                                                    |
| 80  | `transcript-annotations.spec.ts:342`         | keeps the selection buttons inside the window when the selection ends at | FAIL   | WIN       | нативная рамка окна: −16 px                                                          |
| 81  | `transcript-annotations.spec.ts:514`         | the narrow sidebar drawer covers selection buttons left over from before | FAIL   | WIN       | нативная рамка окна: −16 px                                                          |
| 82  | `workspace-file-lines.spec.ts:195`           | assistant file lines open in the Files panel and web links stay external | FAIL   | кандидат  | кнопка файловой строки с абсолютным путём не найдена                                 |
| 83  | `workbench-tabs.spec.ts:316`                 | an invalid or orphaned task layout does not block other saved UI state   | FAIL   | кандидат  | `workbench-add-tab` отсоединяется от DOM                                             |
| 84  | `worktrees.spec.ts:113`                      | scopes worktree creation and startup collection to the active profile    | FAIL   | кандидат  | легаси-worktree определён как `primary`                                              |
| 85  | `workbench-tabs.spec.ts:474`                 | keeps one resizable width across tools, chooser, tasks, and restart      | FAIL   | кандидат  | ширина панели после перетаскивания 440 вместо 540                                    |
| 86  | `worktrees.spec.ts:232`                      | shows a worktree icon in the sidebar without a local text badge          | FAIL   | кандидат  | пункт меню Workspace «not stable/detached» (в foreground стабилен)                   |
| 87  | `workbench-tabs.spec.ts:570`                 | shows and selects GPT-6 Sol from the upgraded Pi model catalog           | FAIL   | UI-WIP    | подпись модели изменилась (`gpt-6-sol`)                                              |
| 88  | `worktrees.spec.ts:336`                      | a git worktree the user opens is its own folder and nests the worktrees  | FAIL   | UI-WIP    | два одноимённых элемента `worktree-user-checkout` (группы проектов)                  |

## Приложение Б. Команды

Все запуски из корня репо; полные логи — в `.artifacts/full-test/` (gitignored).

```bash
# Статика (по шагам pnpm check)
pnpm format:check; pnpm lint; pnpm check:architecture; pnpm typecheck; pnpm test:baseline
pnpm test:guards; pnpm --filter @pi-gui/catalogs test; pnpm --filter @pi-gui/pi-sdk-driver test
pnpm --filter @pi-gui/extension-ui test; pnpm test:extension-examples; pnpm test:release-helpers
pnpm test:desktop-unit
node apps/desktop/scripts/windows-sandbox.test.mjs            # через scripts/build-sandbox-helper.mjs
node apps/desktop/scripts/verify-release-config.mjs; pnpm --filter @pi-gui/desktop run verify:launcher-contract
pnpm --filter @pi-gui/desktop run verify:packaged-runtime-deps:windows
node scripts/verify-install-copy.mjs; node scripts/verify-release-version.mjs; pnpm i18n:check; pnpm audit --json

# E2E core (прогон 1) и повтор
PI_APP_TEST_LANE=core PI_APP_REAL_AUTH=0 PI_APP_TEST_MODE=background PI_APP_TEST_DISPLAY=secondary \
PI_APP_TEST_WORKERS=2 pnpm --filter @pi-gui/desktop run test:e2e:runner -- apps/desktop/tests/core \
  --reporter=line,json --output .artifacts/full-test/e2e-core/results
PI_APP_TEST_LANE=core PI_APP_REAL_AUTH=0 PI_APP_TEST_MODE=background PI_APP_TEST_DISPLAY=secondary \
PLAYWRIGHT_JSON_OUTPUT_NAME="D:/Projects/PIGUI/.artifacts/full-test/e2e-core-rerun/report.json" \
node node_modules/playwright/cli.js test -c apps/desktop/playwright.config.ts <59 файлов> --workers=2 \
  --reporter=line,json --output D:/Projects/PIGUI/.artifacts/full-test/e2e-core-rerun/results

# E2E live (без computer-use)
PI_APP_REAL_AUTH=1 PI_APP_REAL_AUTH_SOURCE_DIR="C:/Users/Idel/.pi/agent" PI_GUI_PROVIDER=strata \
PI_GUI_MODEL=inkling-2-mini-gsq-rco-iq3_s PI_APP_TEST_MODE=background PI_APP_TEST_DISPLAY=secondary \
PI_APP_TEST_WORKERS=1 pnpm exec playwright test -c apps/desktop/playwright.config.ts apps/desktop/tests/live \
  --grep-invert "computer-use" --reporter=line,json --output .artifacts/full-test/e2e-live/results

# Native, perf, dev, production — без пересборки, напрямую через CLI
PI_APP_TEST_MODE=foreground PI_APP_TEST_DISPLAY=secondary node node_modules/playwright/cli.js test \
  -c apps/desktop/playwright.config.ts apps/desktop/tests/native/notifications.spec.ts \
  apps/desktop/tests/native/notification-onboarding.spec.ts apps/desktop/tests/native/paste.spec.ts --workers=1
PI_APP_TEST_MODE=background PI_APP_TEST_DISPLAY=secondary node node_modules/playwright/cli.js test \
  -c apps/desktop/playwright.config.ts apps/desktop/tests/perf --workers=1
PI_APP_DEV_RELOAD_MARKERS=1 PI_APP_OPEN_DEVTOOLS=0 PI_APP_TEST_MODE=background PI_APP_TEST_DISPLAY=secondary \
node node_modules/playwright/cli.js test -c apps/desktop/playwright.config.ts apps/desktop/tests/dev/dev-reload.spec.ts
PI_APP_TEST_MODE=background PI_APP_TEST_DISPLAY=secondary node node_modules/playwright/cli.js test \
  -c apps/desktop/playwright.config.ts apps/desktop/tests/production/packaged-smoke.spec.ts \
  apps/desktop/tests/production/packaged-terminal.spec.ts \
  apps/desktop/tests/production/notification-settings-packaged.spec.ts \
  apps/desktop/tests/production/packaged-extension-view.spec.ts --workers=1

# Сборки
pnpm --filter @pi-gui/desktop run package:win:dir
powershell -NoProfile -ExecutionPolicy Bypass -File .artifacts/full-test/tools/dev-launcher-check.ps1

# Песочница и длинные пути (воспроизведение R19)
node .artifacts/full-test/tools/sandbox-longpath.mjs "D:/Projects/PIGUI" \
  "D:/Projects/PIGUI/.artifacts/full-test/sandbox-longpath" "150,165,175,182,188,192,240"

# S11 → весь файл fixme (R13)
node node_modules/playwright/cli.js test -c apps/desktop/playwright.config.ts apps/desktop/tests/live/v3-scenarios-b.spec.ts --list

# Разбор логов ланы
node .artifacts/full-test/tools/lane-failures.cjs .artifacts/full-test/e2e-core/run.clean.log group
node .artifacts/full-test/tools/report-summary.cjs <report.json> "" failures
```

Временные спеки прогона удалены из `apps/desktop/tests/dev/`; копии — в `.artifacts/full-test/tools/specs/`.

## Приложение В. Побочные эффекты и состояние дерева

- **Буфер обмена**: спека `paste` заменяет системный буфер обмена. Планировалось сохранить текст и восстановить, но сохранение упало на ошибке пути — **текст (24 символа), бывший в буфере до прогона, заменён PNG теста и не восстановлен**. Если включена история буфера (Win+V), он доступен там.
- В 17:49 `test:e2e:runner` пересобрал `out/` во время первого прогона Agent Test (моя ошибка планирования); прогон завершился штатно, на результатах не отразилось.
- Пересобраны `apps/desktop/out` и `apps/desktop/release/win-unpacked` (512 МБ), обновлён `release/builder-debug.yml`. Инсталляторы от 30.11 не тронуты.
- После прогона dev-лаунчера `out/main` содержал dev-сборку; `package:win:dir` вернул production-сборку.
- Временные профили: `.artifacts/test-storage/tmp` (15 МБ, 20 каталогов, включая копию сервиса Agent Test с логами прогона 2) и доказательства `.artifacts/full-test` (260 МБ). Не удалялись.
- Дерево git: изменений в отслеживаемых файлах нет, коммитов и смен ветки не было; единственный новый файл — этот отчёт. Все процессы, запущенные прогоном, остановлены; чужие (Strata pid 23088, tsserver) не трогались.

<!-- continuation-results-start -->

## 15. Продолжение исправлений 3 декабря 2026

Первоначальные результаты выше сохранены как исторический срез. Ниже — изменения продолжения и отдельные доказательства. Работа велась в исходном рабочем дереве без переключения ветки и без удаления истории пользователя. Отчёт GLM `live-r14-report.json` разобран: **9 passed / 3 failed / 1 skipped**, несмотря на внешний код завершения 0.

### 15.1 Исправления продукта

- **R1/R17, черновики.** Исправлены зависимости callback `/tree`; переключение треда дожидается сохранения текущего черновика. Отмена `/tree`, переключение и архивирование проверены в Electron. Дополнительно исправлен сброс текста редактора extension dialog при постороннем обновлении объекта состояния.
- **R3/R4, модели.** При уменьшении загруженного окна LM Studio уменьшается и невозможный бюджет ответа. Отдельный список настроенных endpoints позволяет показать отключённый локальный сервер, сохраняя фильтрацию реальных маршрутов local-only.
- **R5, Windows persistence.** Записи одного пути сериализованы; rename повторяется ограниченное время при Windows sharing errors. Удаление прежнего целевого файла перед rename убрано: читатель не видит промежуточного отсутствия файла.
- **R6/R9/R10/R11.** Точная классификация сетевых ошибок без ложных совпадений `4090`/`networking`; защита создания чата от двойного клика; очистка устаревшего таймера уведомления копирования; корректный совет при исчерпании бюджета ответа.
- **R12/R15/R16/R18.** Диалоги сохраняют переносы; пункты меню треда имеют роль menuitem; проваленные проверки Agent Test отмечаются ошибкой со счётчиками; финальный текст `<tool_call>` вызывает предупреждение и не выполняется как команда.
- **R19/R20.** Windows sandbox использует приватный AppContainer runtime-каталог вместо глубокой папки workspace, включает поддержку длинных путей и UTF-8. Сетевые ограничения и запреты доступа к соседним папкам сохранены.
- **Checkpoint capture.** Вместо тысяч временных blob-файлов используется один бинарный поток Git fast-import с marks. Сохранены проверки сырых байтов и гонок, существующий бюджет 64 МиБ. Захват 2000 файлов: около **729 мс** вместо превышения 10 секунд; расширенный вариант — около 542 мс.
- **Review.** Git использует переносимый sentinel `/dev/null`; временные ресурсы очищаются с ограниченным повтором при EBUSY. Подготовка рабочих файлов выполняется с параллельностью 8 и общим резервированием прежнего бюджета 32 МиБ; лимит времени не увеличен. Последний файл списка из 2000 файлов вновь имеет diff. Ширина области кнопок строки согласована с реальной шириной двух действий.

**R7/R8:** недостижимый из текущего UI вариант удаления проекта и фиксированный VS Code dark не превращались в новые функции. Тестовые ожидания Appearance/Light/Transparency приведены к действующей политике ветки.

### 15.2 Контекст и сжатие

Обнаружена дополнительная причина live-сбоев: локальное ограничение shell-вывода сохраняло полный текст во временном файле, но `transcript_output` читал только уже обрезанную запись. Добавлена сохраняемая ссылка с размером и SHA-256; чтение разрешено только для файла ожидаемого имени в temp-каталоге, из выбранной ветки, с лимитом 2 МиБ и проверкой контрольной суммы. Пропавший или изменённый файл даёт явную ошибку, команда повторно не запускается. Поддержан поиск `{id, query}` внутри выбранного результата. Общий поиск истории не сканирует файловую систему.

Точное имя deferred-инструмента на локальной модели без явно заданного limit загружает один инструмент. Ранее поиск `task_checklist` подгружал ещё шесть связанных схем, включая большой `computer_use`, что само переполняло окно 12 К. Явный limit сохранён.

Для локальных окон до 12 К существующий ограниченный резервный summary применяется также при пороговом сжатии. В реальном S11 после этой правки агент дочитал 600 строк, summary оставался около 950 символов, отдельные модельные вызовы для его генерации исчезли. Исходная история и источники сокращённых инструкций сохраняются. Обычные более крупные окна и облачный путь сохраняют штатную модельную компакцию Pi. Финальный адресный S11 прошёл полностью; test.fixme снят. Запрос `project_verify files check` также ограничивается одним явно названным инструментом, если limit не задан.

### 15.3 Тестовая инфраструктура и зависимости

Исправлены загрузка unit-спек (R2), await регистраций driver-тестов, Windows поиск packaged executable (R23), размеры содержимого окна вместо внешней рамки (R21), согласования разрешений в live-спеках (R14), обработка discovery/пустого JSON тестовым провайдером (R24), запись PID потомка до его медленного старта (R25), видимый Windows wheel-perf (R28). Добавлен переносимый `test:e2e:runner -- --no-build`, не требующий sh (R27). Обновлены Windows skill и install-copy guard (R26); сайт больше не обещает отсутствующие в текущем release workflow macOS/Homebrew-сборки.

Добавлены `.gitattributes` и исключения генерируемых данных из форматирования. Windows fixtures используют допустимые имена и junctions, сохраняя патологические Unix-пути на Unix. Селекторы учитывают портал меню, короткое имя модели, новую навигацию и экранирование Windows-путей. Тесты не возвращают намеренно удалённые элементы интерфейса.

`cross-spawn` обновлён до 7.1.0, Next — до 15.5.28, tar — до 7.5.19; pnpm overrides находятся в `pnpm-workspace.yaml`. Аудит после установки: **0 critical, 108 high, 90 moderate, 17 low**. Оставшиеся предупреждения не объявлены устранёнными; массовое обновление зависимостей за рамками проверенных исправлений не выполнялось.

### 15.4 Паритет локальных и облачных моделей

Проверен настоящий request builder Pi SDK с управляемым fetch для loopback и удалённого OpenAI-совместимого URL: Bearer API key, поток текста, структурированные tools, восстановление аргументов и сохранённого вывода, отмена через AbortController. В Electron проверены добавление, изменение и удаление OpenAI-совместимого endpoint, ручной ввод моделей, ошибки и клавиатурный сценарий длинного списка.

Это подтверждает общий контракт агента и возможность подключения любого поддерживаемого OpenAI-совместимого endpoint с ключом. Экономия контекста и защитные бюджеты адаптированы к локальному маршруту; качество решений разных моделей не объявляется одинаковым. Default local-only launcher сохранён.

**Реальный внешний облачный вызов не выполнен:** сохранённой облачной авторизации нет, OPENAI_API_KEY/DEEPSEEK_API_KEY/ZHIPU_API_KEY в окружении отсутствуют. Пользователь разрешил произвольного провайдера с ключом, но рабочего ключа или настроенного облачного профиля не предоставил. Ключи в отчёт не записывались.

### 15.5 Проверки и остаток

| Проверка                                                        | Результат                                                               | Доказательство                                                                                                                      |
| --------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Desktop unit, полный прогон                                     | 491 passed / 3 skipped / 0 failed                                       | `continuation-unit-final.json`                                                                                                      |
| Driver, полный прогон                                           | 382 passed / 0 failed                                                   | `continuation-driver-verified.log`                                                                                                  |
| Guards                                                          | 120 passed; после правки runner ещё 17 профильных passed                | `continuation-guards-final.log`, `continuation-guards-after-runner.log`                                                             |
| Git Review после параллельного чтения                           | 20 passed                                                               | `continuation-review-parallel-unit.log`                                                                                             |
| Transcript/фоновые сообщения после изменений                    | 12 passed                                                               | `continuation-final-owner-unit.log`                                                                                                 |
| Test Runs с настоящими Windows-процессами                       | 12 passed, typecheck passed                                             | `continuation-test-runs-unit-green.log`, `continuation-test-runs-typecheck.log`                                                     |
| Native sandbox                                                  | 7 passed; изменённая проверка потомков отдельно passed                  | `continuation-sandbox-descendant.log` и предыдущий sandbox-прогон продолжения                                                       |
| Hidden validators в исправленной песочнице, корень 230 символов | 9/9 passed на сохранённых решениях, без новых вызовов модели            | `continuation-hidden-proof/results.json`                                                                                            |
| Packaged Electron                                               | 3 passed: запуск чата, Chord extension view, настоящий терминал         | `continuation-packaged.log`                                                                                                         |
| Live: tool-call disclosure, восстановление после reopen, S10    | Адресные проверки passed                                                | `continuation-live-recovery.log`, `continuation-live-exact.log` (в них также сохранены промежуточные падения S11)                   |
| Live S11, окно 12 К                                             | 1 passed, 1.2 минуты; сжатие + чтение + проверенный критерий            | `continuation-live-s11-qualified.log`                                                                                               |
| Видимый Windows wheel-perf                                      | passed; 126 wheel events, 783 frames, P95 20.5 мс, 0% кадров >33 мс     | `continuation-final-three.log`                                                                                                      |
| Архитектурные границы                                           | passed                                                                  | `continuation-architecture.log`                                                                                                     |
| Release helpers                                                 | 26 passed                                                               | `continuation-release-helpers-green2.log`                                                                                           |
| Typecheck, lint, formatting                                     | Полные проверки проходили; последние изменённые пути проверены отдельно | `continuation-typecheck-final.log`, `continuation-eslint-verified.log`, `continuation-format-verified.log`, финальные delivery-логи |
| Desktop и website build                                         | passed                                                                  | `continuation-build-delivery.log`, `continuation-website-copy-build.log`                                                            |

**Core повторялся адресно, а не до случайного зелёного полного запуска.** Набор из 59 первоначально проблемных спецификаций содержит 165 тестов. Первый проверочный проход: 118 passed / 46 failed / 1 skipped. После исправлений повторены только падения: 35 из 46, затем ещё 8 из 11; далее подтверждены восстановление существующего окна и drag/repin. Совокупный текущий результат этого набора: **163 passed / 1 failed / 1 skipped**. Это объединение последних результатов каждого теста, а не утверждение о едином зелёном прогоне всех 165 после последних правок. Единственный skip — офлайн PR Review example с POSIX gh-fixture; Windows-покрытие этого внешнего процесса не выдаётся за выполненное.

**Незакрытый дефект:** `extension-flags.spec.ts` → «a session an extension starts in place keeps the thread's flags». Вызов `ctx.newSession()` может оставить окно на старом выборе; диагностический прогон показал `sessionUpdated` новой неизвестной сессии, пропущенный при `refreshStateDepth=1`. Эксперимент с упорядочиванием обновлений продвинул сценарий до следующей проверки, но весь сценарий не подтвердился: после повторного `/flags-report` отсутствовал ожидаемый статус. Поэтому поздние экспериментальные правки маршрутизации сессий **не оставлены в продукте**, test не ослаблен и не помечен skip. Блокер — несогласованная замена runtime identity, очередь refresh и per-window selection; нужен отдельный воспроизводимый контракт этого перехода. Артефакты: `continuation-mutation-diagnostic/.../mutation-trace.txt`, `continuation-event-refresh-proof.log`, `continuation-event-refresh-settled.log`.

**Завершено:** перечисленные исправления контекста, sandbox, хранения, Review, UX и тестовой инфраструктуры; S11 теперь выполняется штатно. **Регрессии/остаток:** один подтверждённый переход новой runtime-сессии не закрыт; внутренний недостижимый R7 не расширялся в новую функцию; остаются некритические для выбранного патча audit findings. **Готовность:** безусловную release readiness не заявляю из-за указанного дефекта и отсутствия реального внешнего cloud-прогона. API-контракт local/cloud и добавление API-key endpoint проверены отдельно.

Изменения остаются без коммитов в исходном рабочем дереве вместе с предшествующим WIP. Пользовательская история не удалялась. Собранный packaged checkpoint проверялся до последних локальных оптимизаций; финальная доставка исходников пересобрана, повторный packaged sweep после этих правок не выполнялся.

Все доказательства находятся в `.artifacts/full-test/fixes/continuation-*`; промежуточные красные результаты сохранены и не считаются итоговыми зелёными проверками.

Команды адресного воспроизведения (PowerShell из корня):

```powershell
$env:PI_APP_TEST_DISPLAY = "secondary"
$env:PI_APP_TEST_MODE = "foreground"
$env:PI_APP_REAL_AUTH = "0"
node node_modules/playwright/cli.js test -c apps/desktop/playwright.config.ts apps/desktop/tests/core/extension-flags.spec.ts --grep "a session an extension starts" --retries=0 --reporter=line
# Для S11 включить локальную реальную модель и отдельный профиль тестов:
$env:PI_APP_REAL_AUTH = "1"
$env:PI_APP_REAL_AUTH_SOURCE_DIR = "C:\Users\Idel\.pi\agent"
$env:PI_GUI_PROVIDER = "strata"
$env:PI_GUI_MODEL = "inkling-2-mini-gsq-rco-iq3_s"
node node_modules/playwright/cli.js test -c apps/desktop/playwright.config.ts apps/desktop/tests/live/v3-scenarios-b.spec.ts --grep "S11:" --retries=0 --reporter=line
```
