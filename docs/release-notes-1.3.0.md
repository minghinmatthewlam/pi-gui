# pi-gui 1.3.0

[English](#english) · [Русский](#русский)

## English

pi-gui 1.3.0 is a verification, workbench and agent-reliability release. The agent now proves
explicit file deliverables deterministically and respects explicit user scope boundaries across a
long session; the desktop adds a goal composer menu, reconnect status and cache-weighted usage
statistics; and the repository gains an offline, dev-only harness-evolution toolkit.

### Verification and agent reliability

- Added deterministic deliverable assertions to `project_verify` (`check: "files"`):
  `format: "json"`, a bounded JSON Schema subset (`type`, `required`, `properties`,
  `additionalProperties` boolean, `items`, `enum`, `const`, `minItems`/`maxItems`,
  `minLength`/`maxLength`, `minimum`/`maximum`), `minBytes`/`maxBytes`, `absent` paths and
  `only` directories that must contain exactly the listed files. Unsupported schema keywords are
  rejected instead of ignored; text/schema checks stay within 1 MiB; errors name the exact file,
  JSON pointer, size or extra/missing file. Checklist evidence for a successful file check now
  includes format/schema fields, and `task_checklist` guidance asks for deliverable criteria to
  be recorded before work.
- Added explicit scope/fidelity guards: when the user clearly says "only these files" or "do not
  touch X" (English or Russian), `edit`/`write` outside the allowed or inside the forbidden paths
  is blocked with a concrete reason for both loopback and non-loopback providers. Explicit scope
  constraints survive context compaction even across long follow-up chains. Ordinary tasks with
  no explicit scope wording are unaffected, read-only access is not restricted, and shell edits
  are not parsed by this guard.
- Shared workspace snapshots and cached project checks reduce repeated verification work while
  keeping checks bound to the current source state.
- Added fault-injection loop-robustness tests for loopback and cloud profiles: malformed JSON
  arguments, provider disconnects and retry-status bounds, empty/partial tool results, and clean
  recovery after a stopped run.

### Desktop workbench and usage

- Added the goal menu in the composer and made slash-command dispatch reliable.
- Project task checks are shown above the composer without a duplicate transcript card.
- Provider reconnect status now shows a bounded attempt counter and failure category in the
  composer/timeline during automatic retries.
- Usage statistics now account for cache-weighted input/read/write/output and history; the
  browser tool exposes diffable page outlines.

### Developer tooling (dev-only, not part of the desktop runtime)

- Micro-skill benchmark: held-out split selection, cache-aware cost accounting, `ab-cost`
  accumulation A/B harness, pooled criterion pass rate, and a deterministic promotion rule
  (paired sign test, minimum delta, minimum pair count and bounded cache-weighted cost).
- Offline harness-evolution toolkit (`scripts/agent-eval/harness-evolution/`): compact redacted
  eval bundles with leak/verdict deny patterns and paths, harness-version selection, bounded
  candidate-vs-baseline contrasts, namespace/provenance metadata, patch-surface validation, a
  cross-model prompt gate and an opt-in decomposition gate. Approved gate decisions can be
  recorded in a dev-only `library.json`/`INDEX.md` decision library with redacted namespace and
  reason. These scripts never run in user sessions and add no always-loaded models.
- Added `docs/harness2-comparison-plan-2026-12-16.md` comparing google-research/harness2 with the
  PIGUI harness-evolution flow.

### Compatibility and limits

- Native Pi session history remains the source of truth; no competing history store was
  introduced. Existing sessions and stored history remain compatible.
- Deliverable checks run only when the request names explicit artifacts or the model calls
  `project_verify`; they do not judge content quality or visual behavior.
- Scope guards cover `edit`/`write`; shell-based edits are outside that guard. Explicit scope
  triggers are required — no scope is inferred from ordinary wording.
- Dev-only eval/evolution tooling is not imported by the desktop app; decomposition remains off by
  default and no runtime self-editing, fine-tuning or extra always-loaded model calls were added.

### Testing

- New and updated unit/regression suites cover deliverable assertions, scope extraction and
  compaction, fault injection, goal composer progress, reconnect status, usage accounting,
  browser outlines and the harness-evolution gates/library.
- Prompt-surface fixture updated for the new tool descriptions; loopback and non-loopback paths
  are covered where behavior differs. The release validation table below records the checks run
  for this release.

## Русский

pi-gui 1.3.0 — релиз проверок, рабочего пространства и надёжности агента. Агент теперь
детерминированно подтверждает явно заданные файлы-артефакты и соблюдает явные границы
пользователя на протяжении длинной сессии; в десктопе появились меню цели в композере, статус
переподключения и статистика Usage с учётом кэша; в репозитории — оффлайн dev-only набор для
эволюции harness.

### Проверки и надёжность агента

- В `project_verify` (`check: "files"`) добавлены детерминированные проверки артефактов:
  `format: "json"`, ограниченное подмножество JSON Schema (`type`, `required`, `properties`,
  `additionalProperties` boolean, `items`, `enum`, `const`, `minItems`/`maxItems`,
  `minLength`/`maxLength`, `minimum`/`maximum`), `minBytes`/`maxBytes`, отсутствующие пути
  `absent` и каталоги `only`, в которых должны быть ровно перечисленные файлы.
  Неподдерживаемые ключи схемы отклоняются, а не игнорируются; текстовые/схемные проверки
  ограничены 1 MiB; ошибки называют конкретный файл, JSON pointer, размер или лишний/недостающий
  файл. Evidence успешной проверки включает поля формата/схемы, а `task_checklist` подсказывает
  фиксировать критерии доставки до начала работы.
- Добавлены явные scope/fidelity-гварды: если пользователь явно говорит «только эти файлы» или
  «не трогай X» (по-русски или по-английски), `edit`/`write` вне разрешённого или внутри
  запретного пути блокируется с конкретной причиной — одинаково для loopback- и
  non-loopback-провайдеров. Явные ограничения сохраняются при компакции контекста даже после
  длинной цепочки follow-up. Обычные задачи без явных слов об ограничениях не затрагиваются,
  чтение не блокируется, а правки через shell этот guard не разбирает.
- Общие снапшоты workspace и кэш проектных проверок уменьшают повторную работу, сохраняя
  привязку проверок к актуальному состоянию исходников.
- Добавлены fault-injection тесты устойчивости цикла для loopback и облачных профилей: битый
  JSON аргументов, обрывы провайдера и границы retry-статуса, пустой/частичный tool result и
  чистое восстановление после остановленного запуска.

### Десктоп и Usage

- Добавлено меню цели в композере и сделана надёжная отправка slash-команд.
- Проверки задач проекта показываются над композером без дублирующей карточки в транскрипте.
- Статус переподключения провайдера показывает ограниченный счётчик попыток и категорию сбоя в
  композере/таймлайне во время автоматических ретраев.
- Статистика Usage учитывает cache-weighted input/read/write/output и историю; браузерный
  инструмент отдаёт diffable-контуры страниц.

### Инструменты разработки (dev-only, не входят в рантайм десктопа)

- Micro-skill bench: выбор held-out сплита, cache-aware учёт стоимости, стенд `ab-cost` для
  накопления, pooled-доля пройденных критериев и детерминированное правило promotion (парный
  sign-test, минимальная дельта, минимум пар и ограниченный рост cache-weighted стоимости).
- Оффлайн-набор эволюции harness (`scripts/agent-eval/harness-evolution/`): компактные
  отредактированные eval-bundle с deny-паттернами/путями против рубрик и вердиктов, выбор
  версии harness, bounded-контрасты кандидат↔база, namespace/provenance, валидация поверхности
  патча, кросс-модельный prompt gate и opt-in decomposition gate. Принятые решения gate можно
  записывать в dev-only библиотеку `library.json`/`INDEX.md` с отредактированными namespace и
  причиной. Эти скрипты не выполняются в пользовательских сессиях и не добавляют постоянно
  загруженных моделей.
- Добавлен `docs/harness2-comparison-plan-2026-12-16.md` — сравнение google-research/harness2 с
  нашим контуром эволюции harness.

### Совместимость и ограничения

- Нативная история сессий Pi остаётся источником истины; конкурирующее хранилище не
  добавлялось. Существующие сессии и сохранённая история совместимы.
- Проверки артефактов срабатывают только когда запрос явно называет файлы или модель вызывает
  `project_verify`; качество содержания и визуальное поведение они не оценивают.
- Scope-гварды покрывают `edit`/`write`; правки через shell вне этого guard. Нужны явные
  триггеры ограничений — из обычных формулировок scope не выводится.
- Dev-only инструменты eval/эволюции не импортируются десктопом; декомпозиция по умолчанию
  выключена, саморедактирования harness в рантайме, fine-tuning и лишних постоянно загруженных
  модельных вызовов не добавлено.

### Тестирование

- Новые и обновлённые unit/regression-наборы покрывают проверки артефактов, извлечение scope и
  компакцию, fault injection, прогресс цели в композере, статус переподключения, учёт Usage,
  браузерные контуры и гейты/библиотеку harness-evolution.
- Фикстура prompt-surface обновлена под новые описания инструментов; там, где поведение
  различается, покрыты loopback- и non-loopback-пути. Таблица валидации ниже фиксирует
  проверки этого релиза.

## Release validation / Проверка релиза

Windows x64; validation results are recorded after the release checks.

| Check / Проверка                                            | Result / Результат                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Release version contract / config (`1.3.0`, tag `v1.3.0`)   | Pass (`verify-release-version --tag v1.3.0`, `verify-release-config`)                                                                                                                                                                                                                                                                                                                                                                          |
| Format / lint / architecture / typecheck                    | Pass (`format:check`, `lint`, `check:architecture`, `typecheck` via `pnpm check`)                                                                                                                                                                                                                                                                                                                                                              |
| Driver suite / release helpers / desktop unit / core checks | Pass (`pnpm check` and `pnpm test:release-helpers`; desktop unit 582 passed, 3 skipped)                                                                                                                                                                                                                                                                                                                                                        |
| Electron Core E2E                                           | Partial: targeted release Electron specs 8/8 passed (goal composer 3, local workflow 1, reconnect 1, task readiness 1, usage history 2); full unsharded local `pnpm e2e` timed out after 30 min (~102 tests) and showed pre-existing failures in older UI/i18n specs (agent-diagnostics, composer-image-limits legacy path, computer-use 4, context-assets, delete-chat heading spacing, extension-custom-messages), not from the 1.3.0 commit |
| Packaged Windows smoke / terminal / `verify:install-copy`   | Pass: packaged smoke 1, packaged terminal 1, `verify:install-copy`; local dir package used `--config.win.signAndEditExecutable=false` because this host cannot create symlinks inside electron-builder `winCodeSign` cache (release workflow builds default config)                                                                                                                                                                            |
| Perf scripts                                                | Not rerun locally (same as 1.2.1); bounded-context/diff review done                                                                                                                                                                                                                                                                                                                                                                            |
| Git tag / fork push / GitHub Release                        | Pass: tag `v1.3.0` (`8af330b8`) pushed to fork; GitHub Release `v1.3.0` published with bilingual patch notes and 5 Windows assets (setup, portable, blockmap, `latest.yml`, `release-manifest-windows.json`); fork Actions did not create a run, so the staged and verified artifacts were built locally from the tag and published through the GitHub API                                                                                     |
