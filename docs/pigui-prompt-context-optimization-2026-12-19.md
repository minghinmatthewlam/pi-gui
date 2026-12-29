# Сокращение постоянного промпта и исходящей истории PIGUI — 19 декабря 2026

## Цель

Уменьшить постоянную часть запроса (guidance, схемы инструментов) и старую историю,
не меняя нативную сессию Pi и не ухудшая прохождение T01–T20. База для сравнения:
IQ3_XXS PIGUI-only из `matched-iq3-xxs` (2 674 264 токена, 266 HTTP-запросов,
501,6 с, 38 ошибок инструментов, 20/20 PASS).

## Что изменено

1. **Повторяющийся guidance сжат** (`local-tool-guidance.ts`): те же правила
   изложены короче; для окон ≤12 288 добавлен отдельный плотный профиль
   (`compact-tool-guidance.ts`, 8,8–9,4 тыс. символов в зависимости от набора
   инструментов). Строки для deferred-инструментов не попадают в профиль, пока
   инструмент не активен (кроме краткого правила `task_checklist`).
2. **`task_checklist` не требует `tool_search`**: остаётся deferred в первом
   запросе, но completion-gate при невыполненном чек-листе активирует его через
   `setActiveTools`; модель получает критерии без поиска инструмента. Правила
   evidence/recovery сохранены; тесты проверяют отсутствие `task_checklist` в
   первом запросе и появление после правок без `tool_search`.
3. **Схемы инструментов сокращены**:
   - источник: `ask_user`, `build_state`, `project_pointers`, `project_docs`,
     `delegate_research`, `project_verification`, `transcript_output`,
     `agent_self_check`, `task_checklist`, shell-описание (`agent-permissions`),
     `rich-markdown-guidance`;
   - локальная проекция запроса (`compactLocalToolSchemas`): короткие описания и
     параметры для permission-shell (`bash`/`powershell`), `project_pointers`,
     `ask_user`, `project_docs`, `delegate_research`, `build_state`,
     `task_checklist`; `tool_search` сжимается в общем addon-wrapper
     (`compactAddonToolDefinition`), поэтому одинаково работает на loopback и
     cloud.
4. **История**: `compactHistoricalAssets` теперь сворачивает и старые успешные
   shell-команды (`bash`/`powershell`, поле `/command`) в omission notice с
   точным `transcript_output(id, source:"arguments", field)`; старые результаты
   инструментов ограничены 900 символами (было 1200) с сохранением
   диагностических выдержек и ID для восстановления. Нативные записи сессии не
   изменяются.
5. **Первый запрос** (loopback, 131 072 окно, 11 стартовых инструментов):
   **20 500 символов** против 25 133 у базы (`-18,4%`); средний first-prompt
   usage в финальном прогоне **4 806 токенов** против 5 679 (`-15,4%`).

## Проверки

- `node --test packages/pi-sdk-driver/test/*.test.mts` — **840 pass, 2 skip, 0 fail**.
- `node --test scripts/agent-eval/task-suite/fixtures.test.mjs` — **4 pass**.
- `node scripts/agent-eval/prompt-surface.mjs --check` — фикстура актуальна
  (46 092 символа).
- `pnpm check` — **exit 0** (format, lint, architecture, typecheck, baseline;
  desktop unit **602 passed, 3 skipped**).
- `pnpm --filter @pi-gui/desktop build` — exit 0.
- Electron core на втором дисплее (`PI_APP_TEST_DISPLAY=secondary`):
  `context-assets.spec.ts`, `task-readiness.spec.ts`,
  `local-agent-workflow.spec.ts` — **4 passed (2.2m)**, включая восстановление
  старых аргументов через `transcript_output` без перезапуска команд.

## Пилотные прогоны T01–T20 (IQ3_XXS, PIGUI-only, reps=1)

Все прогоны — **20/20 PASS, 0 timeouts**. `reps=1` — это smoke, а не статистика:
разброс траекторий на одной и той же модели очень велик. r1–r5 — промежуточные
варианты (ранняя автоактивация чек-листа и/или compact-guidance на 131k), r6 —
финальная конфигурация (deferred-чек-лист + автоактивация на completion-gate,
полный сокращённый guidance на 131k).

| Прогон                            |      PASS |        Токены |    HTTP |   Wall, с | Tool calls | Ошибки | Примечание                                |
| --------------------------------- | --------: | ------------: | ------: | --------: | ---------: | -----: | ----------------------------------------- |
| `matched-iq3-xxs` (база)          |     20/20 |     2 674 264 |     266 |     501,6 |        293 |     38 | исходная база                             |
| `opt5-iq3-xxs`                    |     20/20 |     2 644 557 |     260 |     812,6 |        282 |     28 | предыдущая оптимизация                    |
| `opt-prompt-context-iq3-xxs` (r1) |     20/20 |     2 679 418 |     270 |     714,3 |        285 |     46 | checklist активен с 1-го хода             |
| `opt-prompt-context-iq3-xxs-r2`   |     20/20 |     2 937 326 |     283 |     645,5 |        305 |     51 | checklist активен с 1-го хода             |
| `opt-prompt-context-iq3-xxs-r3`   |     20/20 |     2 619 958 |     289 |     676,9 |        312 |     62 | compact на 131k, автоактивация после edit |
| `opt-prompt-context-iq3-xxs-r4`   |     20/20 |     2 607 522 |     267 |     780,0 |        288 |     47 | полный guidance, автоактивация после edit |
| `opt-prompt-context-iq3-xxs-r5`   |     20/20 |     3 376 441 |     328 |     662,4 |        343 |     72 | + усиленные правила checklist             |
| **r6 (финал)**                    | **20/20** | **2 404 216** | **259** | **512,6** |    **279** | **35** | deferred + активация на completion-gate   |

Итог r6 к базе `matched-iq3-xxs`:

- токены: 2 674 264 → 2 404 216 (**−10,1%**);
- HTTP-запросы: 266 → 259 (**−2,6%**);
- tool calls: 293 → 279 (**−4,8%**);
- ошибки инструментов: 38 → 35 (**−7,9%**);
- wall time: 501,6 → 512,6 с (**+2,2%**; HTTP-время Strata 441,3 → 463,3 с,
  средняя латентность 1,66 → 1,79 с/запрос — внешний дрейф, не рост объёма).

К `opt5`: токены −9,1% (prompt 2 319 747 против 2 565 311, −9,6%; completion
84 469 против 79 246, +6,6%), запросы 259 против 260, ошибки 35 против 28
(выше opt5, но ниже исходной базы 38), wall −36,9% (HTTP 463,3 с против 704,4 с).

## Ограничения и выводы

- Пилоты `reps=1`; разброс токенов 2,40–3,38 млн при одной модели и одинаковом
  наборе задач. Для статистически значимого сравнения нужен `reps>=3` на
  стабильном сервере Strata; r6 — лучший и последний из серии, а не среднее.
- Промежуточные r1–r5 показали, что ранняя активация `task_checklist`
  увеличивает число его вызовов и ошибок валидации, а слишком телеграфный
  compact-профиль на 131k уступает полному сокращённому профилю; в финале
  compact оставлен только для реально малых окон ≤12 288.
- Метрика wall time к базе не улучшена из-за латентности Strata; запросы,
  токены и ошибки снижены.
- Парный прогон с OpenCode после этих изменений не повторялся; артефакты
  `matched/`, `matched-v6/`, `matched-iq3-xxs/`, `opt1..opt5-iq3-xxs/` не
  изменялись. Новые артефакты лежат в
  `.artifacts/completion-parity-benchmark/opt-prompt-context-iq3-xxs*/`.
- Все 20 задач проходят; интерактивные Electron-спеки проходят. Остаётся
  внешний блокер предыдущего этапа: стабильность/латентность Strata для
  воспроизводимого снижения wall time.
