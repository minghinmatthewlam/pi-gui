# Harness² (google-research/harness2): разбор и план заимствований для PIGUI

Дата: 2026-12-16.

Источник: <https://github.com/google-research/harness2>, проанализирован свежий `main`
на коммите `6868817518876de8fd170c6a8354daca273b6191` (shallow clone). Прочитаны `README.md`,
`docs/EXPERIMENTS.md`, `docs/BENCHMARKS.md`, `pyproject.toml`, `dependencies/PINNED.md`,
исходники `harness2/core/*`, `harness2/substrate/base.py`, `harness2/config.py`, `harness2/demo.py`
и начало `tests/test_workflow.py`; не каждый файл `harness2/benchmarks/*`, `prompts.py` и
`third_party/*` разбирался построчно. Внешние проценты из README — заявления авторов, локально
не воспроизводились. Тесты upstream на Windows не прогоняются: `pyproject.toml` заявляет
`Operating System :: POSIX`, а `python -m unittest discover -s tests` падает, в частности, с
`ModuleNotFoundError: No module named 'fcntl'`.

## 1. Что такое Harness² в одном абзаце

Исследовательский фреймворк (Python 3.12, Apache-2.0) для **рекурсивной оптимизации harness
вокруг замороженной модели**: harness — это система вокруг LLM (system prompt, guardrails, memory,
tool guidance, subagents, skills, scripts, plugins). Два уровня рекурсии:

- **Task-level**: цикл Propose–Probe–Compose на текущей задаче — базовые прогоны, кандидаты
  правок (инвариантные `INV` и доменные `DOM`), пробы кандидатов, композиция уточнённого
  harness из поведенческих контрастов **без ground-truth/рубрик**.
- **Harnessing-level**: после adoption выбирается один результат (selection), рефлексия
  извлекает урок и сохраняет принятый harness + `EXPERIENCE.md` в per-domain **library**;
  следующие задачи домена читают только более ранние записи.

Режимы: `--mode parallel` (`2k` кандидатов → пробы → `k` независимых композиций) и
`--mode sequential` (`k` шагов с накоплением контекста). По `harness2/core/ledger.py` бюджет
одной задачи — `R = 4k` rollout’ов (`k` base + `2k` кандидатов + `k` финалов) и `P = 3k`
improvement-сессий (`k INV + k DOM + k compose`), с проверкой identity и дублей меток.

## 2. Сравнение модуль к модулю

Наш dev-контур — `scripts/agent-eval/harness-evolution/` (`bundle.mjs`, `gates.mjs`, `cli.mjs`,
`evolution.test.mjs`, `README.md`) и `scripts/agent-eval/micro-skill-bench/metrics.mjs`.

| PIGUI сейчас                                                                                                                 | Где                                                                                                          | Harness²-ориентир                                                                                                                       | Чего у нас нет                                                                                                                    | Что стоит взять                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Компактный bundle результатов: allowlist полей, redaction секретов/домашних путей, обрезка текста, лимит байт, `omittedRows` | `scripts/agent-eval/harness-evolution/bundle.mjs` (`redactText`, `buildEvalBundle`)                          | `core/context.py`: `assert_no_leak_paths`, `assert_no_grader_verdicts`, `assert_tree_has_no_grader_verdicts`                            | Нет проверки answer-key/grader-verdict паттернов; redaction ловит секреты, но не «рубрики/вердикты судьи»                         | **P1:** `denyPatterns`/`leakGlobs` для bundle и proposer-prompt с отказом до записи                                                                        |
| Proposer-prompt и ручной/внешний proposer                                                                                    | `bundle.mjs: proposerPrompt`, `cli.mjs`                                                                      | `core/proposer.py`: scrub env, audit trail, cache fingerprint, harvest workspace, semaphore                                             | Нет формальной поверхности редактирования и аудита/кэша вызовов (у нас модельных вызовов в CLI нет)                               | **P2:** `surface.mjs` с описанием разрешённых путей/лимитов и валидацией patch-манифеста; env/audit — только если появится вызов модели                    |
| Promotion gate: held-out, ≥3 репа, общая модель, paired pooled/accuracy, sign-test, лимит cache-weighted cost                | `gates.mjs: evidenceViolations`, `evolutionGate`                                                             | `core/selection.py`: `run_selection`, `reflect_adoption`, `_distil`; `core/tree.py`: `validate`, `diff_summary`, `diversity`            | Нет проверки полноты матрицы ячеек и дублей ключей; нет валидации самого дерева/патча harness; нет контрастного evidence в bundle | **P1:** budget/coverage ledger в `evidenceViolations`; **P2:** контрасты кандидат↔база в bundle; валидация patch-манифеста                                 |
| Кросс-модельный prompt gate (≥2 профиля, `modelSpecific`)                                                                    | `gates.mjs: crossModelPromptGate`                                                                            | `core/recursion.py`: `_run_parallel`/`run_sequential` (INV vs DOM), `selection.py` (анонимный выбор)                                    | У нас нет анонимизации кандидатов и fallback-процедуры селектора (и не нужна модель-селектор в рантайме)                          | Идею брать только для dev-сравнений: анонимные id и явный fallback к базе в отчётах; не добавлять selector-модель по умолчанию                             |
| Decomposition gate (по умолчанию off, opt-in после A/B и overhead ≤50%)                                                      | `gates.mjs: decompositionGate`                                                                               | `core/recursion.py`: `Stage`/`_accept_tree` (retry + fallback), виды правок INV/DOM/AGG                                                 | Нет валидации предложенного harness-дерева (пути, caps, синтаксис, ссылки) перед замером                                          | **P2:** детерминированная `validateHarnessPatch` (surface + size caps + запрет `dist/`, lockfile, секретов) до gate/коммита                                |
| Метрики и стоимость                                                                                                          | `scripts/agent-eval/micro-skill-bench/metrics.mjs` (`promotionDecision`, `summarizeCriteria`), `ab-cost.mjs` | `core/ledger.py`: `Ledger`, `expected_rollouts=4k`, `expected_sessions=3k`, duplicate labels                                            | В `bench` нет явного ожидаемого числа ячеек и проверки дублей ключей в строках результатов                                        | **P1:** `coverage`/`duplicates` проверка в `evidenceViolations` (и отчёт стоимости по фазам)                                                               |
| Бандл как один JSON, без постоянной библиотеки/индекса                                                                       | `bundle.mjs`, `cli.mjs`                                                                                      | `core/library.py`: `Library` (per run/domain), `INDEX.md`, `EXPERIENCE.md`, `retain/forget`, namespace `benchmark/executor/mode/k/seed` | Нет namespace-ключей и dev-индекса принятых решений; есть runtime `project-notes`/`lesson-facts`/`recipe-facts`                   | **P3:** добавить в bundle метаданные namespace (benchmark/executor/mode/k/seed/модель) и dev-only индекс в `.artifacts/`; не создавать второй runtime-стор |
| Возобновление/кэш замеров                                                                                                    | `micro-skill-bench`: `key` + `skip already recorded`, `ab-cost` `results.jsonl`, `harnessHash`               | `core/schedule.py`: namespace/resume; `proposer.py`: `_call_fingerprint`                                                                | Нет проверки, что после resume матрица полная и ключи уникальны                                                                   | **P1:** проверка матрицы/дублей в gate (см. выше); при добавлении модельных стадий — fingerprint-кэш как в Harness²                                        |
| Документация цикла                                                                                                           | `scripts/agent-eval/harness-evolution/README.md`                                                             | `README.md`, `docs/EXPERIMENTS.md` (web-access warning, resume, partitions)                                                             | Нет предупреждения про сеть/утечку рубрик и фиксации ревизий датасетов в отчёте                                                   | **P2:** раздел про egress/leak в README и требование указывать ревизию данных/моделей в bundle metadata                                                    |

## 3. План заимствований

Приоритеты: **P1** — маленькие детерминированные изменения, сразу усиливающие существующий
gate/bundle; **P2** — следующий этап dev-инструментов; **P3** — только после подтверждённой
пользы, без роста рантайма.

### P1.1. Leak/verdict tripwire в bundle (по мотивам `core/context.py`)

**Проблема.** `buildEvalBundle` редактирует секреты и домашние пути, но не отказывается от
передачи в модель rubric/answer-key/verdict-маркеров (например, `RUBRICS.json`, `answer-key`,
`judge_verdict`, `passed_count`, кастомные globs бенчмарка). У Harness² это отдельный
детерминированный отказ (`assert_no_leak_paths`, `assert_no_grader_verdicts`).

**Изменение.** В `bundle.mjs`:

- `buildEvalBundle(rows, { denyPatterns = [], denyPaths = [], ... })` (или отдельные
  `leakGlobs` + `verdictMarkers`) — до сериализации проверять имена полей/путей и строковые
  значения; при совпадении — бросать ошибку с указанием записи/поля/маркера (без печати
  секретного значения);
- CLI `bundle --deny-pattern <regex>` (повторяемый) и `--deny-path <glob>`;
- тесты: маркер в `detail`/`trace`/`toolNames` → ошибка; чистые данные проходят; `bundle.redactions`
  и лимит байт не меняются; CLI возвращает ненулевой exit code.

**Критерий приёмки.** `node --test scripts/agent-eval/harness-evolution/evolution.test.mjs`
показывает новый кейс с отказом и успехом; `buildEvalBundle` не пишет небезопасный bundle.

### P1.2. Полнота матрицы и уникальность ключей в gate (по мотивам `core/ledger.py`)

**Проблема.** `evidenceViolations` проверяет held-out, `minReps` и общую модель, но gate может
принять неполную матрицу (пропущенные ячейки/армы/дубликаты ключей) как «достаточные» пары.

**Изменение.** В `gates.mjs: evidenceViolations`:

- собирать ключи строк `model|task/step|rep|arm` (для обеих сторон) и отклонять дубликаты с
  перечислением;
- для каждой стороны проверять ожидаемую сетку: все `model × task × arm × rep`,
  представленные в одной из сторон, должны присутствовать и в baseline, и в candidate (или
  явно разрешать `minReps`-подмножество, если задан `allowPartial`); при отсутствии — понятная
  ошибка со списком недостающих ячеек (ограничить вывод первыми 5);
- в результат gate добавить `coverage: { expectedCells, presentCells, duplicates }` и включать
  его в `reason`/`violations`.

**Критерий приёмки.** Тесты на дубликат и на пропущенную ячейку → `approved: false` с
`violations`; полная матрица из P0-тестов по-прежнему `approved: true`.
Команда: `node --test scripts/agent-eval/harness-evolution/evolution.test.mjs`.

### P2.1. Контрастное evidence в bundle (по мотивам `_write_pool`/`decisions` в `recursion.py`, `context.py`)

**Проблема.** Текущий bundle — плоский список строк; proposer видит метрики, но не готовые
поведенческие контрасты «кандидат vs база» на одинаковом ключе пары.

**Изменение.** В `buildEvalBundle` добавить секцию `contrasts` (по ключам `model|task/step|rep`):
для каждой пары arm’ов (например, первый не-`off` против `off`, или все пары) — дельты
`accuracy/pooled/cost/applied/helped`, список изменившихся `detail` (bounded/redacted), счетчики
`passed→failed`/`failed→passed`. Секция должна участвовать в общем лимите `maxBytes` и
уменьшаться/опускаться при trimming (`trimmed`).

**Критерий приёмки.** Тест: две строки одной пары дают ожидаемые дельты и не превышают
`maxBytes`; секреты в `detail` остаются отредоктированными; без пар `contrasts` пуст/отсутствует.

### P2.2. Валидация поверхности патча harness (по мотивам `core/tree.py: SurfaceSpec/validate`)

**Проблема.** Наш dev-цикл предлагает патчи, но нет детерминированной проверки «патч лежит на
разрешённой поверхности и не ломает лимиты/контракты» до коммита и замера.

**Изменение.** Новый `scripts/agent-eval/harness-evolution/surface.mjs` (dev-only, без рантайма):

- `createSurface({ allowPaths, denyPaths, alwaysOn? ... })` с `normalizeRel` (запрет `..`,
  абсолютных путей, выхода за workspace), проверкой glob-правил, лимитов числа файлов/байт;
- `validateProposal({ files: [{path, content?}], surface })`:
  - пути только из allow-list и не из deny-list (например, `dist/`, lockfiles, `.env`, `.git/`);
  - лимит суммарного размера и на файл;
  - для `.json` — `JSON.parse`; для `.mjs`/`.ts` при наличии — базовая проверка расширения/запрет
    секретных паттернов (без запуска кода);
  - возврат структурированного списка ошибок (как `tree.validate`), а не исключения на первой.
- CLI `cli.mjs validate-proposal --manifest <json>`; тесты: path escape, запрещённый `dist/`,
  слишком большой файл, битый JSON отклоняются; корректный набор проходит.

**Ограничение.** Это не полноценный sandbox и не замена ревью/CI; правило «патчи harness проходят
ревью и коммит» остаётся.

### P2.3. Namespace и происхождение в bundle; предупреждение о сети/утечках в README

**Изменение.**

- В `bundle.mjs` метаданные: `namespace: { benchmark?, executor?, mode?, k?, seed? }`
  (передаются опциями CLI `--benchmark/--executor/--mode/--k/--seed`, по умолчанию `unknown`),
  `dataRevision?`/`modelIds` (только явно переданные; не выдумывать).
- В `scripts/agent-eval/harness-evolution/README.md`: короткий раздел «Why deny-patterns»
  (аналогично web-access warning Harness²): не отправлять в proposer рубрики/вердикты/чужие
  данные; фиксировать выбранные модели, split и ревизию данных рядом с результатами.

**Критерий приёмки.** Тест bundle включает `namespace` в JSON и не ломает лимит; README
содержит раздел; проверка — `prettier --check` и тест CLI.

### P3.1. Dev-only индекс принятых решений (по мотивам `core/library.py`)

**Наблюдение.** `Library` у Harness² хранит по (run, domain) принятые harness-деревья и
`EXPERIENCE.md`, перестраивает `INDEX.md` из диска, умеет `retain/forget`, разделяет
namespace по benchmark/executor/mode/k/seed. У PIGUI уже есть runtime-механизмы
`project-notes.ts`, `lesson-facts.ts`, `recipe-facts.ts` — создавать второй runtime-стор ради
dev-цикла нельзя.

**Предложение.** Если после P1–P2 понадобится история решений: писать dev-only
`library.json`/`INDEX.md` в `.artifacts/agent-eval/harness-evolution/` при каждом
`approved` gate (namespace + bundle hash + decision + cost), без влияния на рантайм и без
хранения секретов/пользовательских файлов. Не переносить в прод-сессии.

### P3.2. Аудит/кэш/scrub env для будущего proposer-вызова

Если когда-либо появится автоматический вызов модели-proposer’а в dev-контуре (не в
пользовательских сессиях), обязательны по образцу `core/proposer.py`: очистка env до
провайдерских ключей, audit-файл на каждый вызов, fingerprint-кэш по mission+system+context,
harvest только из разрешённой поверхности (`surface.mjs`), ретраи с таймаутом. Сейчас CLI
намеренно не вызывает модель.

## 4. Что не заимствуем

- **Online self-editing harness в пользовательских сессиях** и 2k+ кандидатов на задачу:
  противоречит принципам PIGUI (harness детерминирован, без always-loaded моделей и лишних
  вызовов; эволюция только оффлайн с ревью).
- **Модель-селектор и анонимный выбор как обязательный этап**: у нас решение принимает
  детерминированный `promotionDecision`/gate, а не ещё один модельный судья; анонимные id
  можно использовать только в отчётах для ручного обзора.
- **Автоматическое включение декомпозиции**: у нас `decompositionGate.enabled` по умолчанию
  `false`; Harness²-подход (INV/DOM/AGG-стадии) не повод включать её без A/B.
- **Тяжёлые адаптеры/патчи upstream-бенчмарков и их лицензии** (`third_party/`,
  `workbuddy-bench` с территориальной лицензией, OpenCode/Codex, Vertex-специфика, Docker).
- **Неограниченная сеть исполнителя и Codex без sandbox**; вместо этого — явные deny-паттерны
  и фиксация ограничений в отчётах.
- **Копирование конкретных чисел/промптов** Harness² (`prompts.py` — 67 КБ) без локального
  A/B: внешние проценты не переносим.

## 5. Проверка и порядок работ

1. P1.1 tripwire + P1.2 ledger-проверки в `evolution.test.mjs` (red/green до реализации).
2. P2.1 contrasts в bundle + P2.2 surface validation + P2.3 namespace/README.
3. Перепроверка: `node --test scripts/agent-eval/harness-evolution/evolution.test.mjs`,
   `node --test scripts/agent-eval/micro-skill-bench/metrics.test.mjs`,
   `pnpm exec prettier --check scripts/agent-eval/harness-evolution/*`,
   `pnpm exec eslint scripts/agent-eval/harness-evolution/*.mjs`.
4. P3 — только после подтверждённой пользы P1–P2; решение фиксировать отдельно и отдельным
   коммитом.

## 6. Открытые вопросы

- Нужны ли `denyPaths`/`denyPatterns` уже сейчас под конкретный тип данных (рубрики Harvey LAB
  vs наши собственные задачи)? До появления реальных бенчмарков с рубриками в PIGUI список
  паттернов должен быть настраиваемым, а не зашитым набором Harness².
- Нужен ли `contrasts` в bundle при малом числе пар (например, `k=1`): возможно, оставлять
  только дельты без `detail`, чтобы не раздувать размер.
- Требовать ли `dataRevision`/`seed` как обязательные поля gate или предупреждать при
  отсутствии: это метаданные полезности, но жёсткий отказ может ломать старые результаты.

## 7. Улики (что именно читалось в Harness²)

- `harness2/core/tree.py`: `SurfaceSpec` (строки 41–60), `normalize_rel`/`is_allowed` (82–112),
  `validate` (336–392), `diff_summary`/`diversity` (393–420), `autotrigger` (192–214).
- `harness2/core/context.py`: `assert_no_leak_paths` (399–417), `assert_no_grader_verdicts`
  (454–491), `assert_tree_has_no_grader_verdicts` (493–519).
- `harness2/core/ledger.py`: `expected_rollouts=4k`, `expected_sessions=3k`, `assert_identity`
  с проверкой дублей (26–36, 50–118).
- `harness2/core/library.py`: `Library.add/rebuild_index/retain/forget`, `EXPERIENCE.md`,
  `INDEX.md`, `root_for` (58–183, 215+).
- `harness2/core/recursion.py`: `_accept_tree`/`_run_stage` (114–264), `run_parallel` (354–462),
  `run_sequential` (463–580).
- `harness2/core/selection.py`: `run_selection` (268–359), `trivial_selection` (360–401),
  `reflect_adoption`/`_distil` (402–470+).
- `harness2/core/proposer.py`: `Proposer.call` (117–200), `env`, `_hide`/audit/cache.
- Наши файлы: `scripts/agent-eval/harness-evolution/bundle.mjs`, `gates.mjs`, `cli.mjs`,
  `evolution.test.mjs`, `README.md`; `scripts/agent-eval/micro-skill-bench/metrics.mjs`.
