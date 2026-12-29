# pi-gui 1.3.1

[English](#english) · [Русский](#русский)

## English

pi-gui 1.3.1 is a goal-workflow, adaptation and desktop-polish release. `/goal` gains an
active-time budget with a live countdown and one final wrap-up turn; project lessons and recipes
become deduplicated, freshness-aware and measurable; and settings, search, loading states and code
blocks get a focused usability pass.

### Goals and timeline

- Added `/goal HH.MM <task>` active-time budgets. The budget uses `HH.MM` (`0.01`–`24.00`), where
  the fractional part is minutes: `0.5` is 50 minutes, `0.05` is 5 minutes and `0.6` is invalid.
  `24`/`24.00` means 24 hours; `/goal 24` without a task, `/goal 0 <task>` and values above 24.00
  are rejected with a clear notice. Plain `/goal <task>` keeps its previous untimed behavior.
- The countdown appears as `HH:MM` on the Goal chip, in its popover and on the goal card. It counts
  active time only: pause, Stop, run errors, user questions and closing the app freeze the
  remainder, and `/goal resume` continues from the same remainder. An exhausted timer refuses
  resume instead of restarting silently.
- At `00:00` the model gets one final service turn asking it to stop starting new steps, summarize
  what is done and what remains, and report blockers; the goal then pauses with `timeout`. While a
  timer is active the 10-continuation cap is lifted, but the three-continuation no-progress guard
  still applies. The time-up turn renders as a localized `Время вышло` / `Time is up` card.
- `pi-gui.goal-continuation` now renders as a localized collapsible chip instead of exposing the
  raw custom type; the service prompt stays available behind a disclosure, and the raw type remains
  in `data-custom-type` for debugging. Other extension custom messages are unchanged.
- Goal, task and changed-file chips moved into the composer footer, keeping the timeline clear
  while preserving their floating panels.

### Adaptation: lessons, recipes and visibility

- Recipe freshness now follows referenced files plus root/ancestor manifests (`package.json`,
  `pnpm-workspace.yaml`, lockfiles, `tsconfig.json`, `Cargo.toml`, `pyproject.toml`, `go.mod`);
  changing a manifest stops automatic loading while keeping the record in history.
- Lessons and recipes carry intent keys. A lesson is accepted only when the failed and successful
  commands target the same goal (for example, the same `run` script or file), the newest unused
  failure is paired first, one failure yields at most one lesson, and a newer fix replaces an older
  contradictory one. Recipes deduplicate by verification intent, so switching package managers
  replaces the stale command set. Legacy recipes without intent metadata remain in history but
  stop auto-loading.
- Note selection uses token boundaries, weighted stem/synonym scoring and Russian inflection
  matching; empty or noise-only requests select nothing instead of dumping every note. Two
  versions of the same intent are never injected into one turn.
- `usage.helped` is counted only when a run actually executes one of a note's working commands
  (shell or `project_verify`). Settings → Adaptation shows lessons and recipes as separate lists
  with `total / applied / helped` stats, per-note usage, Forget for either kind, and explicit
  loading, empty and error states. The working status row shows the applied note text and
  crossfades to the `helped` phase when the verification runs.
- The behavior stays available for every model and preserves the `PI_GUI_NO_EGRESS=1` policy:
  cloud models remain available, while automatic non-loopback injection stays disabled.
- Updated `docs/agent-adaptation-micro-skills.md`; the harness/benchmark tooling remains dev-only.
  The README measurement tables now include the 20-task cloud and local comparison runs; raw
  development artifacts remain local. A live A/B measurement of adaptation benefit on a model is
  still not claimed by this release.

### Desktop polish and settings

- Added **Settings → About** / **Настройки → О программе**: app name and version (read from Electron
  `app.getVersion()` over a narrow IPC bridge), links to GitHub, Releases and Issues through
  `openExternal`, MIT license and credits, localized in English and Russian.
- Added sidebar thread search matching titles and previews, with All / Active / Pinned filters,
  an explicit empty state and reset action.
- Replaced plain loading text in workbench restore and diff review with a shimmer
  `LoadingSkeleton` that respects `prefers-reduced-motion`.
- Code blocks now show their language label and offer a wrap toggle; the sidebar search field uses
  a single focus ring owned by its wrapper.
- Fixed truncated auto-continuation replies caused by an output-token stop: the agent continues
  bounded responses and resets the continuation budget after settlement.
- `session_search` reindexes asynchronously in slices; search-scope validation is faster and names
  the hard-linked file; the local RAM guard validates the recovery window before unloading a
  model, so an impossible window leaves the running model untouched.

### Compatibility and limits

- Native Pi session history remains the source of truth; no competing history store or migration
  was added. Existing sessions, settings and stored goals remain compatible.
- Goal timers count active agent time, not wall-clock time; pausing the process or closing the app
  is not charged. The timer state lives in the native goal entry (`timeLimitMs`,
  `timeRemainingMs`, `timerFinalTurn`).
- Adaptation notes remain in the workspace's `.pi/project-notes.json`; they are not a global cloud
  memory. No fine-tuning, runtime self-editing or extra always-loaded model calls were added.
- Desktop and driver behavior is verified through unit, driver and targeted Electron checks; the
  release validation table below lists the checks run for this release.

### Testing

- New and updated driver tests cover `HH.MM` parsing/validation, active-time freezing on pause,
  abort, questions, resume, shutdown and session restart, final time-up behavior, removal of the
  continuation cap with the no-progress guard intact, intent deduplication, recipe manifest
  freshness, token-bounded note selection and helped-usage accounting.
- Desktop unit tests cover goal timer formatting, goal progress, timeline working rows, thread
  search/filtering, loading skeleton widths and i18n; Electron core tests cover the About section,
  sidebar search/focus ring, code wrapping, adaptation loading/empty/error states, goal composer
  progress, goal continuation and time-up cards, goal timer UI, lesson facts and micro-skill
  status.
- The release validation table below records the commands run for this release.

## Русский

pi-gui 1.3.1 — релиз, посвящённый работе с целями, адаптации и полировке десктопа. В `/goal`
появился бюджет активного времени с живым обратным отсчётом и одним финальным ходом-итогом;
уроки и рецепты проекта стали дедуплицированными, привязанными к свежести и измеримыми; настройки,
поиск, состояния загрузки и блоки кода получили точечные улучшения.

### Цели и таймлайн

- Добавлены цели с бюджетом активного времени `/goal HH.MM <задача>`. Формат — `HH.MM`
  (`0.01`–`24.00`), дробная часть означает минуты: `0.5` — 50 минут, `0.05` — 5 минут, `0.6`
  недопустимо. `24`/`24.00` — 24 часа; `/goal 24` без задачи, `/goal 0 <задача>` и значения выше
  24.00 отклоняются с понятным сообщением. Обычная команда `/goal <задача>` сохраняет прежнее
  поведение без таймера.
- Обратный отсчёт `HH:MM` показывается на чипе «Цель», в его поповере и на карточке цели.
  Считается только активное время: пауза, Stop, ошибки запуска, вопрос пользователю и закрытие
  приложения замораживают остаток, а `/goal resume` продолжает с того же остатка. Исчерпанный
  таймер отклоняет возобновление вместо молчаливого перезапуска.
- На `00:00` модель получает один финальный служебный ход с просьбой не начинать новые шаги,
  подвести итог сделанного и оставшегося и назвать блокеры; затем цель ставится на паузу с
  причиной `timeout`. Пока таймер активен, лимит 10 автопродолжений снимается, но защита от трёх
  продолжений без прогресса сохраняется. Ход окончания времени отображается локализованной
  карточкой «Время вышло» / «Time is up».
- `pi-gui.goal-continuation` теперь рендерится локализованным сворачиваемым чипом, а не сырым
  custom type; служебный промпт доступен в раскрывающемся блоке, а исходный тип остаётся в
  `data-custom-type` для отладки. Остальные кастомные сообщения расширений не изменены.
- Чипы цели, задач и изменённых файлов перенесены в футер композера: таймлайн остаётся свободным,
  а плавающие панели работают как раньше.

### Адаптация: уроки, рецепты и наглядность

- Свежесть рецептов теперь привязана к файлам из команд и root/ancestor-манифестам (`package.json`,
  `pnpm-workspace.yaml`, lock-файлы, `tsconfig.json`, `Cargo.toml`, `pyproject.toml`, `go.mod`);
  изменение манифеста снимает рецепт с автоподстановки, сохраняя запись в истории.
- Уроки и рецепты получили intent-key. Урок принимается только если упавшая и успешная команды
  нацелены на одну задачу (например, один и тот же скрипт после `run` или файл); выбирается самая
  свежая неиспользованная ошибка, один сбой даёт не больше одного урока, а новое исправление
  заменяет старое противоречивое. Рецепты дедуплицируются по намерению проверки, поэтому смена
  пакетного менеджера заменяет устаревший набор команд. Legacy-рецепты без intent-метаданных
  остаются в истории, но перестают автозагружаться.
- Отбор заметок использует границы токенов, взвешенный скоринг по стемам/синонимам и русские
  словоформы; пустой или шумный запрос не возвращает все заметки. Две версии одного намерения
  никогда не попадают в один ход.
- `usage.helped` учитывается только когда прогон реально выполнил одну из рабочих команд заметки
  (шелл или `project_verify`). Settings → Адаптация показывает уроки и рецепты отдельными
  списками со статистикой `всего / применён / помог`, использованием заметки, кнопкой «Забыть»
  для любого вида и явными состояниями загрузки, пустоты и ошибки. Строка статуса работы
  показывает текст применённой заметки и плавно переключается на фазу `helped`, когда проверка
  выполняется.
- Возможность работает для всех моделей и сохраняет политику `PI_GUI_NO_EGRESS=1`: облачные
  модели остаются доступными, но автоматическая инъекция для non-loopback отключена.
- Обновлён `docs/agent-adaptation-micro-skills.md`; harness/benchmark-инструменты остаются
  dev-only. В README обновлены таблицы замеров, включая сравнение на 20 задачах для облачной и
  локальной моделей; исходные артефакты остаются локальными. Живой A/B-замер выигрыша адаптации
  на модели в этом релизе по-прежнему не заявлен.

### Десктоп и настройки

- Добавлен раздел **Настройки → О программе** / **Settings → About**: название и версия
  приложения (из Electron `app.getVersion()` через узкий IPC-мост), ссылки на GitHub, релизы и
  issues через `openExternal`, лицензия MIT и благодарности, с локализацией на английский и
  русский.
- Добавлен поиск по диалогам в сайдбаре (по названиям и превью) с фильтрами
  Все / Активные / Закреплённые, явным пустым состоянием и сбросом.
- Текстовые заглушки загрузки при восстановлении workbench и просмотре diff заменены на shimmer
  `LoadingSkeleton`, учитывающий `prefers-reduced-motion`.
- В блоках кода показывается язык и появился переключатель переноса строк; поле поиска в
  сайдбаре использует одно focus-ring на обёртке.
- Исправлены обрезанные автопродолжения ответов при остановке по лимиту выходных токенов: агент
  продолжает ограниченные ответы и сбрасывает бюджет продолжений после завершения хода.
- `session_search` переиндексирует асинхронно срезами; проверка scope поиска ускорена и называет
  файл со ссылкой (hard link); локальный RAM-guard проверяет окно восстановления до выгрузки
  модели, поэтому невозможное окно не трогает работающую модель.

### Совместимость и ограничения

- Нативная история сессий Pi остаётся источником истины; конкурирующее хранилище истории или
  миграция не добавлялись. Существующие сессии, настройки и сохранённые цели совместимы.
- Таймер цели считает активное время агента, а не настенные часы; пауза процесса или закрытие
  приложения не списываются. Состояние таймера хранится в нативной записи цели (`timeLimitMs`,
  `timeRemainingMs`, `timerFinalTurn`).
- Заметки адаптации остаются в `.pi/project-notes.json` рабочего пространства и не являются
  глобальной облачной памятью. Fine-tuning, саморедактирование harness в рантайме и лишние
  постоянно загруженные модельные вызовы не добавлены.
- Поведение десктопа и драйвера проверяется unit-, driver- и точечными Electron-проверками;
  таблица валидации ниже фиксирует проверки этого релиза.

### Тестирование

- Новые и обновлённые тесты драйвера покрывают разбор/валидацию `HH.MM`, заморозку активного
  времени на паузе, abort, вопросах, resume, shutdown и рестарте сессии, финальный ход окончания
  времени, снятие лимита продолжений при сохранённой защите от отсутствия прогресса,
  дедупликацию намерений, свежесть рецептов по манифестам, токенный отбор заметок и учёт помощи.
- Desktop unit-тесты покрывают форматирование таймера цели, прогресс цели, строки работы
  таймлайна, поиск/фильтры диалогов, ширины skeleton и i18n; Electron core-тесты — раздел «О
  программе», поиск и focus-ring сайдбара, перенос кода, состояния загрузки/пустоты/ошибки
  адаптации, прогресс цели в композере, карточки продолжения и окончания времени, UI таймера,
  уроки и статус микроскилла.
- Таблица валидации релиза ниже фиксирует выполненные команды.

## Release validation / Проверка релиза

Windows x64; validation results are recorded after the release checks.

| Check / Проверка                                          | Result / Результат                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Release version contract / config (`1.3.1`, tag `v1.3.1`) | Pass (`verify-release-version --tag v1.3.1`, `verify-release-config`)                                                                                                                                                                                                                                                                                                                              |
| Format / lint / architecture / typecheck                  | Pass (`pnpm check`: `format:check`, `lint`, `check:architecture`, `typecheck`)                                                                                                                                                                                                                                                                                                                     |
| Full baseline (`pnpm check`)                              | Pass: guards, catalogs, driver, extension-ui, extension examples, release helpers and desktop unit; driver 784 passed / 0 failed / 2 skipped, release helpers 32 passed, desktop unit 586 passed / 3 skipped                                                                                                                                                                                       |
| Targeted Electron core checks                             | Pass: About en/ru, goal timer UI, goal continuation card, goal composer progress, adaptation settings and loading/empty/error states, lesson facts, micro-skill status, interaction motion; 6/6 in the final batch (about, goal timer, interaction motion). Full unsharded `pnpm e2e` was not rerun; `transcript-annotations` timed out in an earlier combined pass and is not claimed as verified |
| Packaged Windows smoke                                    | Pass: packaged smoke 1/1 on the staged 1.3.1 build; local package used `--config.win.signAndEditExecutable=false` because this host cannot create symlinks in the electron-builder `winCodeSign` cache (the release workflow builds the default config)                                                                                                                                            |
| Git tag / fork push / GitHub Release                      | Pass: tag `v1.3.1` (`d3da900c`) and `main` pushed to `fork`; GitHub Release `v1.3.1` published with bilingual patch notes and 5 Windows assets (setup, portable, blockmap, `latest.yml`, `release-manifest-windows.json`); artifacts were built locally from the tag, staged and verified before upload                                                                                            |
