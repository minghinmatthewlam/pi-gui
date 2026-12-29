# Система задач, целей и проверок PIGUI

Дата: 2026-12-18.

Документ описывает контур `goal` → `task_checklist` → проверки → `agent_self_check`,
разбирает различия локальных и облачных моделей и фиксирует план исправлений.
Он опирается на реализацию в `packages/pi-sdk-driver/src`, `packages/pi-sdk-driver/test`
и `apps/desktop/src/features/conversation`; отдельно отмечено, что подтверждено
транскриптом сессии `01a28574-f12b-7663-b9cc-01a02f5d4749`, а что является выводом из кода.

## 1. Карта системы

| Контур                         | Где живёт                                                                                                                                                 | Назначение                                                                 |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Нативная ветка Pi              | JSONL сессии, `sessionManager.getBranch()`                                                                                                                | Единственный источник истины для сообщений, карточек, чек-листа и цели     |
| `task_checklist` / Task checks | `task-readiness.ts`, custom-entry `pi-gui.readiness.v1`                                                                                                   | Критерии приёмки и их доказательства                                       |
| Goal / таймер                  | `goal.ts`, `pi-gui.goal.v1`, `pi-gui.goal` card, `goal-progress.ts`, `goal-timer.ts`                                                                      | Управление целью, активным временем, продолжениями и финальным ходом       |
| Проверки                       | `project-verification.ts`, `verification-check-cache.ts`, `verification-summary.ts`, `verification-ledger.ts`, shell-инструменты в `agent-permissions.ts` | Запуск проверок, кэш, сводки, контроль неисчезнувших ошибок                |
| Защита от циклов               | `local-workflow-checkpoint.ts`, `recovery-state.ts`, `local-dead-end.ts`                                                                                  | Лимиты повторов, exploration, checkpoint, dead-end, long-run карточка      |
| Контекст и восстановление      | `local-context-budget.ts`, `local-compaction-state.ts`, `context-policy.ts`, `task-recovery.ts`, `output-limit-continuation.ts`                           | Проекция tool-результатов, компакция, восстановление после обрыва/overflow |
| Agent Test                     | `agent-self-check.ts`, `agent-test-service.ts`, `apps/desktop/electron/platform/agent-test.ts`, `apps/desktop/src/features/agent-test/*`                  | Отдельная мета-проверка изменений кода: plan → baseline → red → verify     |
| Диагностика                    | `task-diagnostics.tsx`, `contracts/task-diagnostics.ts`                                                                                                   | Наблюдаемость: calls, errors, repeats, compactions, tool-time              |
| Scheduled tasks                | `apps/desktop/electron/scheduled-tasks/*`                                                                                                                 | Отдельные задачи по расписанию; не связаны с goal/checklist                |

### 1.1. Task checklist и доказательства

`task_checklist` регистрируется `taskReadinessExtension` как deferred-инструмент; при
активной цели `goalExtension` добавляет `task_checklist` и `goal_status` в активные
инструменты.

Правила (`task-readiness.ts`):

- 1–8 критериев; `id` 1–24 символа; `check` до 180 символов; статусы
  `pending | verified | blocked | not_applicable`; `reason` до 240; `evidence` — ID
  tool-call'а; `revised` — правка формулировки.
- `verified` требует успешного standalone verification-вызова **после последнего
  изменения файлов** (`lastEdit`): shell build/test/typecheck/lint, `project_verify`
  или `computer_use`/GUI/MCP с `reason`.
- `project_verify files` не может доказывать видимое поведение (анимации/UI/консоль);
  для этого нужен runtime/E2E/computer_use. Проверка копий в `_verify` запрещена, если
  критерий про реальные файлы.
- Релевантность доказательства проверяется по токенам критерия и/или `reason`
  (`criterionTokens`, `evidenceMatchesCriterion`, `evidenceRelevance`). Критерий без
  явных токенов и без `reason` может быть отклонён.
- Нельзя ослабить формулировку критерия (`droppedAcceptanceTerms`), удалить или
  переписать verified-критерий.
- `blocked` и `not_applicable` требуют `reason`. Важно: `blocked` принимается
  чек-листом, но `goal_status complete` принимает только `verified` и `not_applicable`.
- На settle для loopback-моделей включены дополнительные completion/review gates
  (заявленное изменение без edit/write, изменение исходников без чек-листа, замечания
  по документации/путям/тестам). Для cloud эти gates отключены.

### 1.2. Goal и активный таймер

`goal.ts` хранит цель в `pi-gui.goal.v1` и карточку `pi-gui.goal`.

- `/goal <task>`, `/goal HH.MM <task>`, `status`, `pause`/`stop`, `complete`, `resume`.
- Формат времени: `HH.MM`, 0.01–24.00, дробная часть — минуты (`0.5` = 50 минут,
  `0.05` = 5 минут, `0.6` — ошибка), `24`/`24.00` = 24 часа. `/goal 24` без задачи,
  `0`, `0.00`, `24.01`, `25`, `1.234` отклоняются.
- Таймер считает активное время: `timerSegment` вычитает `Date.now() - startedAt`
  только пока goal `active`; пауза/Stop/ошибка/вопрос/`session_shutdown`/`session_start`
  закрывают сегмент и сохраняют `timeRemainingMs`; `resume` продолжает с остатка;
  исчерпанный таймер не возобновляется.
- При `00:00` на settle первый раз выдаётся один финальный ход с сообщением
  `pi-gui.goal-time-up` («Time is up…»), второй settle ставит `paused` с
  `pauseKind: "timeout"`.
- Обычная цель ограничена 10 автопродолжениями и 3 продолжениями без прогресса;
  активный таймер снимает оба ограничения, чтобы агент работал до `00:00`. Прогрессом
  считается успешный edit/write/apply_patch/project_verify или
  verification-команда/подтверждённое изменение исходников.
- `goal_status complete` требует readiness-снимок после старта цели, все критерии
  `verified`/`not_applicable` и хотя бы один `verified`, если файлы менялись; для
  таймерной цели до истечения времени возвращается ошибка с требованием продолжать
  конкретные улучшения (ручное `/goal complete` остаётся доступно пользователю).
  `goal_status blocked` требует конкретную причину; `ask_user` переводит активную цель
  в `blocked + waitingForAnswer` и следующий пользовательский ход возвращает её в
  `active`.
- UI (`goal-progress.ts`, `goal-timer.ts`, `goal-progress-bar.tsx`) строит чипы
  Goal/Tasks/Changes из последних карточек `pi-gui.goal` и `readiness-*`; таймер
  показывается на чипе, в поповере и на карточке, тикает раз в секунду только при
  `active`, на паузе показывает сохранённый остаток; `formatGoalTimer` использует
  `Math.ceil` и показывает `00:01` до последней минуты, `00:00` — expired.

Наблюдаемое несоответствие: комментарий `parseGoalTimeToken` ранее утверждал, что `.5`
означает 50 минут, но регулярка требует ведущую цифру (`^\d+...`), поэтому `/goal .5 task`
не распознаётся как таймер, а уходит в цель с текстом `.5 task`. Комментарий уточнён на
`0.5`; публичный контракт и документация используют `0.5`.

### 1.3. Проверки, кэш и ledger

- `project_verify`: `build/test/typecheck/lint` через объявленные скрипты или Cargo;
  `check: "files"` — 1–16 файлов, `contains`, `format: "json"`, ограниченное
  подмножество JSON Schema, `minBytes/maxBytes`, `absent`, `only`; лимиты 1 MiB,
  глубины/узлы, realpath-проверка, можно проверять файлы других открытых workspace.
- `VerificationCheckCache`: до 16 записей и 12k символов output на сессию; очищается на
  новом пользовательском ходе; ключ — эффективный cwd + нормализованная команда
  (после `a447a254` `cd ...; cargo test` и `cargo test` дают один ключ), для
  `project_verify` — root + check + команда. Cache hit возвращает новый tool-call ID и
  текст «already succeeded on an unchanged workspace…».
- `verificationSummaryExtension` добавляет к shell-результатам сводку
  `exit=...; passed=...; failed=...` для Cargo/Node/pytest/jest/dotnet/maven.
- `verificationLedgerExtension` не даёт неуспешной проверке исчезнуть за зелёным
  прогоном: на settle делает 2 напоминания локальной модели и 1 облачной, если в
  финальном отчёте нет признания/упоминания; при `ask_user`/`goal_status blocked`
  автоповтор отключается. Распознавание основано на эвристиках runner/shape.
- `local-workflow-checkpoint.ts`: общие для loopback/cloud лимиты (после `a447a254`):
  одинаковый успешный verification-вызов без изменения исходников блокируется после 2
  успехов; 24 разные успешные проверки без изменения исходников — лимит; 3 подряд
  ошибки `task_checklist` с разными аргументами блокируют следующий вызов; изменение
  файлов/успешный чек-лист сбрасывают счётчики. Локально дополнительно работают
  exploration-limit 48, лимит 3 пополнений чек-листом, блокировка одинаковой падающей
  команды после 2 ошибок, dead-end поиск, one-time редиректы shell-чтений, failure
  lessons, long-run карточка (раз в 20 минут, теперь и из `tool_result`).

### 1.4. Контекст, компакция и восстановление

- `usesTranscriptBudget`: bounded-projection получают все OpenAI-compatible модели —
  loopback и cloud, включая большие окна; другие API-формы пока используют нативную
  компакцию Pi.
- Проекция (`local-context-budget.ts`): свежие tool-результаты ~3600, старые ~900,
  последние 2 результата; сворачивание повторных чтений, старых Cargo-ошибок, Pi docs,
  tool prompts, схем; при суммаризации отключается reasoning и ограничивается `maxTokens`;
  `guardLocalOutputBudget` не даёт отправить запрос без места под ответ. Старые plain
  `reasoning_content`-блоки не пересылаются, если compat не требует replay; структурированные
  подписи и reasoning последнего хода сохраняются. `shellOutputCapExtension` ограничивает
  `bash`/`powershell` 12 000 символов для loopback и cloud с полным файлом для восстановления.
  Пороги компакции зависят от окна (30/18% или 40/10% для маленьких окон), пользовательские
  настройки приоритетнее.
- Для больших окон (`≥65 536`) без `.pi/tool-search.json` отложенные встроенные/PIGUI-инструменты
  предзагружаются в пределах 5% окна (не более 8 000 токенов), чтобы loadout и system prompt не
  менялись посреди сессии; MCP и skills с deferred-экспозицией остаются на `tool_search`.
- `localOverflowCompactionExtension` делает детерминированную сводку при overflow/
  неудачной threshold-компакции/маленьком окне только для loopback или окна ≤65 536:
  исходный запрос, blocked actions, dead ends, файлы, highlights, previous summary
  (до 1500/5800 символов). Большие cloud-окна используют нативную компакцию Pi, но их
  запросы проходят bounded projection.
- `protectCompactionSummary` добавляет к сводке transcript facts (scope, последние
  инструкции, файлы, чек-лист, последние проверки). Точные tool-call ID доказательств в
  сводку не попадают — только статус/команда/фрагмент.
- `taskRecoveryExtension` на первом/продолжающем ходе добавляет до 1200 символов:
  git status, недавние пути, последние проверки с пометкой «passed then», startup
  notes. Работает для всех, кроме non-loopback при `PI_GUI_NO_EGRESS=1`.
- `outputLimitContinuationExtension` делает до 2 скрытых продолжений при
  `stopReason: "length"`, сбрасывается на `agent_settled`.

### 1.4a. Scope-fidelity и подтверждения

`task-readiness` блокирует `edit`/`write` вне явно заданной области (`scope-fidelity.ts`).
Аддитивные разрешения («разрешено менять Games/*», «Да, разрешить правку src/ui.rs…»,
вариант ответа из `ask_user`) больше не превращаются в эксклюзивный whitelist: они
расширяют уже существующий whitelist и снимают одноимённые запреты. Эксклюзивными
остаются формулировки с «только»/`only`. В режиме полного доступа (`full`) scope-guard
не блокирует правки: полный доступ — это явное разрешение пользователя на host-доступ.

### 1.5. Agent Test / self-check

Отдельный контур проверки изменений кода, не равный пользовательскому goal/checklist:

- `agent_self_check` — deferred-инструмент; работает через локальный host-service
  (по умолчанию `http://127.0.0.1:8787`, API v3, проверка `fresh: true`, root из
  `PI_GUI_SELF_CHECK_ROOT`). Сервис спавнится PIGUI, сессии хранит в
  `<root>/data/agent/sessions`.
- Фазы: `plan` ожиданий с файлами и точными именами тестов → `baseline` (5 постоянных
  этапов + старые сценарии + новые именованные случаи) → `red` (новое именованное
  assertion-падение до реализации) → реализация → `verify` (тесты и модель неизменны
  после RED) → `promote/demote`.
- Этапы: `mechanisms` (детерминированные проверки), `practical`/`model`/`hidden`
  (модельные задачи; hidden — несколько попыток), `runtime` (сравнение с baseline),
  `regression-tests` (Node/Electron harness), `change-tests`.
- В наблюдавшемся прогоне baseline/verify занимали ~12 минут и расходовали сотни тысяч
  токенов модели (baseline: practical ~100k, model ~54k, hidden ~284k, runtime ~202k по
  метрикам Agent Test). Состояние сервиса/прогонов теряется при рестарте PIGUI:
  незавершённые фазы помечаются `incomplete`, `valid=false`. RED чувствителен к
  изменению файлов тестов даже форматированием.
- UI Agent Test (`agent-test-view.tsx`) опрашивает overview/logs каждые 2 секунды,
  показывает этапы, tail лога до 500k, отчёт изменения и скачивание.

### 1.6. Диагностика и scheduled tasks

- `TaskDiagnostics` показывает по загруженному чату calls, errors, repeats, argument
  errors, clipped results, omitted bytes, измеренное tool-time, changed files,
  compactions; отчёт ограничен последними 500 операциями и excerpt 2000 символов.
  Повторы — наблюдение, а не защита; shell-изменения файлов не считаются edit/write.
- Scheduled tasks (`apps/desktop/electron/scheduled-tasks/*`) — отдельная автоматизация:
  `create/list/update_scheduled_task`, расписания once/daily/weekly/interval с timezone,
  цель new-thread/existing-thread, выполнение пока приложение открыто, история runs
  ограничена, ошибка переводит задачу в paused. С goal/таймером/чек-листом не связаны.

## 2. Наблюдаемый инцидент 01a28574

Сессия `01a28574-f12b-7663-b9cc-01a02f5d4749` (SusukiGame, Qwen4 via Strata):

- 21:07:48 модель переключена на локальную `strata/qwen4-35b-a3b-ud-q6_k_xl`; до ~21:19
  шла нормальная работа (фиксы героя/врагов, тесты, коммиты).
- 21:19:18 сработал `pi-gui.goal-continuation` для часовой цели.
- После `task_checklist` с критериями `bench`/`screens` модель не смогла подтвердить
  их обычным `cargo test`, поставила `blocked`, а `goal_status complete` требует
  `verified`/`not_applicable`. Затем она начала придумывать evidence-ID.
- С 21:23:05 до 21:48:31: 915 ответов ассистента, 905 вызовов `cargo test`, 904 cache-
  хита, 0 текстовых/thinking-блоков, ~107.5M cache-read токенов и 59k output токенов,
  5 компакций. Цель остановилась по Stop с остатком 20:22.
- Вывод: поведение локальной модели (деградация в repetitive tool-call loop) наложилось
  на тупик контракта `blocked` vs `verified/not_applicable`, потерю точных ID при
  компакции и отсутствие тогда guard’а на повторные успешные cached verification.

## 3. Проблемы локальной модели

1. Опаковые tool-call ID доказательств и длинный контекст: после компакций/проекции
   локальная модель теряет ID и начинает галлюцинировать `call_...`; в ошибке видны
   только 3 последних eligible ID.
2. Компакция сохраняет статусы/команды, но не точные evidence ID; маленькие окна
   (≤ 12 288) сжимают агрессивнее.
3. Тупик `blocked` vs `not_applicable` в goal completion.
4. Строгая/непрозрачная релевантность доказательств: критерии без явных токенов и без
   `reason` отклоняются; локальная модель чаще забывает `reason`.
5. Рассогласование `isVerificationCommand` и `runsVerificationCommand`: кэш может
   принять compound-команду, которую чек-лист потом не считает standalone evidence.
6. Кэш-повтор как дешёвый цикл: каждый cache hit — новый tool-call ID и успех;
   до `a447a254` repeated verification не считался повтором. Новый guard покрывает
   shell-команды, но **не покрывает `project_verify`**.
7. Долгий tool-цикл без settle: таймер и goal no-progress проверяются на settle;
   long-run карточка раньше была только на `turn_end`.
8. Локальный context budget/проекция может удалить точный вывод/ID, нужный для
   доказательства.
9. Больше локальных gate’ов (review/completion/exploration/dead-end), чем у cloud;
   защищают от ложного завершения, но повышают число ходов.
10. Stale cache при параллельном `edit` + проверке в одном батче: в сессии cached
    `cargo test` вернул результат старого прогона (13 тестов вместо 14), потому что
    fingerprint снимается на batch-before до применения edit.
11. Локальному scheduled task/Agent Test нужен поднятый и загруженный endpoint.

## 4. Проблемы облачной модели

1. Те же контракты `task_checklist`/`goal`: тупик blocked/not_applicable, `reason`,
   запрет `project_verify files` для видимого поведения.
2. Меньше локальных gate’ов: completion/review gates, exploration-limit, dead-end,
   failure lessons и long-run карточка отключены для non-loopback. Shared verification/
   checklist caps работают, но произвольные циклы чтения/поиска и молчаливые долгие
   прогоны защищены слабее.
3. Стоимость повторов: кэш экономит исполнение shell, но модель всё равно отправляет
   контекст; 900 повторов были бы платными запросами.
4. Для больших cloud-окон bounded projection запросов теперь работает, но локальная
   overflow-компакция и `protectCompactionSummary` по-прежнему отключены — действует
   нативная компакция Pi; при многих компакциях точные ID/детали всё ещё могут теряться.
5. API-специфика: rate-limit/overload/stream interruption требуют reconnect/retry и
   корректного `paused` с resume; `PI_GUI_NO_EGRESS=1` отключает project notes/lessons/
   task-recovery для non-loopback.
6. Agent Test на облачной модели тратит оплачиваемые токены на baseline/verify/hidden/
   runtime; при недоступности провайдера фаза incomplete.
7. Scheduled tasks требуют доступности провайдера и ключей в момент запуска.

## 5. Общие риски

- Таймер цели не прерывает уже идущий tool-цикл/долгий запрос: проверка остатка только
  в `agent_before_settle`.
- Пока приложение открыто и goal active, таймер считает wall-clock; сон ОС/зависание
  процесса не распознаются как пауза.
- `isProgress` в goal считает успешный `project_verify`/verification-команду прогрессом,
  включая cache hit; на settle no-progress guard может не сработать.
- `verification-ledger` — эвристика по известным runner’ам/shape; нестандартные
  обёртки и кастомные проверки могут не распознаться.
- `goal_status complete` требует readiness после старта goal: старые критерии нужно
  перезаписать/обновить внутри цели.
- UI-проекция целей зависит от карточек `pi-gui.goal` и `readiness-*`; таймер на чипе
  считается от `createdAt` карточки и может дрейфовать при смене часов/сне.
- Agent Test чувствителен к рестарту сервиса и любым изменениям тестов после RED;
  hidden-раннер может завершиться `incomplete`.

## 6. План исправлений

Приоритет P0/P1 (в работе):

- [x] Ограничить повторные успешные/кэшированные shell verification без изменения
      исходников и серию ошибок `task_checklist` с выдуманными ID; long-run карточка из
      `tool_result`; нормализация `cd`-префикса в cache key (`a447a254`).
- [x] Распространить repeat-guard на `project_verify` (включая кэш-хиты), чтобы
      повторные успешные проверки без изменения файлов блокировались так же, как shell.
      Покрыто loopback и cloud, timeout не влияет на ключ повтора.
- [x] При исчерпанном таймере цели блокировать новые tool-вызовы (и в финальном
      time-up ходе) с указанием подвести итог, чтобы модель не могла продолжать цикл после
      00:00. Уже запущенный долгий shell-запрос по-прежнему не прерывается до settle.
- [x] Улучшить сообщение `goal_status complete` при `blocked`/`pending` критериях:
      назвать критерии и явно предложить `not_applicable`/`remove` или
      `goal_status blocked` с конкретным решением.
- [x] Закрыть stale-cache при параллельном `edit`/`write` + проверке в одном батче:
      generation изменения исходников привязана к cache-entry; намерение `edit`/`write`
      инвалидирует старый cache hit, а результат, полученный во время изменения, не
      кэшируется.
- [x] Уточнить комментарий `.5` vs `0.5` в `parseGoalTimeToken` (контракт остался
      `0.5` = 50 минут).
- [x] Исправить `scope-fidelity`: аддитивные разрешения и подтверждения из диалога
      (`Да, разрешить правку ...`, варианты `ask_user`) не сужают доступ, а в режиме
      полного доступа scope-guard не блокирует `edit`/`write` для loopback и cloud.
- [x] Улучшить UX evidence ID и сохранение ID в compaction/checkpoint для локальных
      моделей: `evidence: "latest"`/`"last"` разрешается в последний подходящий успешный
      check после последней правки, ошибки listing содержат eligible ID, compaction хранит
      call ID, а settle один раз напоминает закрыть pending-критерии при готовом evidence;
      после 3 ошибок `task_checklist` разрешены `not_applicable`/remove, а новый успешный
      check снова открывает verified-обновления.
- [ ] Добавить общие (не только loopback) in-run ограничители для длинных
      не-verification циклов и видимую long-run карточку для cloud.
- [ ] Сделать таймер/предохранитель активного времени способным прерывать/останавливать
      in-flight tool-loop, а не только проверяться на settle.
- [ ] Укрепить Agent Test: устойчивость к рестарту/неполному hidden-отчёту, более
      понятная диагностика и сохранение состояния фаз.

## 7. Сводка

- **Задачи (`task_checklist`)** — строгий, но хрупкий контракт доказательств: сильная
  защита от ложного `verified`, но слабая эргономика для локальных моделей (длинные ID,
  потеря контекста, `blocked` vs `not_applicable`).
- **Цели (`goal`)** — нативный автомат с продолжениями и активным таймером; его главный
  пробел — проверка времени/прогресса только на settle и отсутствие прерывания
  in-flight цикла.
- **Проверки** — `project_verify` + shell + кэш + ledger дают хорошие доказательства;
  повторные успешные shell- и `project_verify`-вызовы ограничены общим guard’ом,
  cache-entry привязан к generation изменения исходников, поэтому параллельный
  edit+check больше не отдаёт stale cache.
- **Локальная модель** — страдает от потери точных ID/контекста, строгих правил
  evidence и собственной склонности к repetitive tool-call циклам; зато получает больше
  локальных gate’ов и подсказок.
- **Облачная модель** — лучше держит контекст/ID, но имеет меньше in-run защит, платит
  за повторы и зависит от API-стабильности; контракт чек-листа/цели для неё тот же.
- **Agent Test** — отдельная тяжёлая мета-система проверки изменений (5 этапов + model
  tasks + Electron), требующая локального сервиса и аккуратного состояния; её нельзя
  смешивать с пользовательским goal/checklist.
- **Scheduled tasks** — независимая автоматизация по расписанию; на неё влияет только
  доступность выбранной модели/провайдера и открытое приложение.
