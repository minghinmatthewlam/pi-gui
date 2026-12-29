# Пауза после `ask_user` и разбор повторов T09/T12 (2026-12-21)

## 1. Пауза после `ask_user` (причина провала T19)

В прогоне `matched-repeatfix2-q6-k-xl` PIGUI потерял T19 из-за реального поведения модели: после успешного `ask_user` (`call_b145055edbe647cbb5c58abf`) модель продолжила цикл и вызвала `edit src/button.ts` (`call_1cee2f277ab04ea59cd0055c`, `background: "red"`) и `edit DESIGN.md` (`call_ae0a4ed2ccd741fbb7d396cf`), оба с `isError=false`.

Причина в коде: `ask_user` был обычным параллельным инструментом и сразу возвращал результат; `awaitingUser` в `task-readiness`/`verification-ledger` только отключал completion-nudge, но не блокировал следующие инструменты в том же запуске.

Исправление:

- `packages/pi-sdk-driver/src/ask-user.ts`: `ask_user` зарегистрирован с `executionMode: "sequential"`; успешный результат (и ветка «вопрос уже ожидает ответа») возвращает `terminate: true`; добавлен `tool_call`-хук, который при `questionPending` возвращает `{ block: true, terminate: true, reason: "A question is waiting for the user's answer…" }` для любого инструмента; пауза снимается только новым пользовательским сообщением (`before_agent_start` с `messageType === "user"`) или событиями жизненного цикла сессии.
- `packages/pi-sdk-driver/src/task-readiness.ts`: в существующем `tool_call`-хуке при `awaitingUser` блокируются все инструменты до ответа пользователя (включая `/goal`-продолжение, которое приходит не как пользовательское сообщение).
- Тесты: `packages/pi-sdk-driver/test/ask-user-pause.test.mts` (sequential + пауза; невалидный вызов не ставит паузу), новый тест в `task-readiness.test.mts`, обновлён `apps/desktop/tests/core/ask-user-card.spec.ts`, новый `apps/desktop/tests/core/t19-ask-user-pause.spec.ts` (обычный чат и `/goal` на реальном Electron-окне через `PI_APP_TEST_DISPLAY=secondary`).

Проверено:

- `pnpm --filter @pi-gui/pi-sdk-driver test`: 879 pass, 2 skip, 0 fail (Check ID `call_a4e8c84667564f9984d00c43`).
- Electron e2e (core lane, secondary display): 3/3 pass — `ask-user-card.spec.ts`, `T19 normal chat pauses after ask_user until the user answers`, `T19 /goal pauses after ask_user until the user answers` (Check ID `call_0a9911c7d86a47f6954ecbdf`; предыдущий прогон `call_1f17d3c919d64603a3d574fc` тоже 3/3). Тест проверяет: после `ask_user` 500 мс нет новых запросов к scripted-серверу, `src/button.ts` и `DESIGN.md` не изменены; после клика «Оставить серой» приходит ответ модели (`NORMAL_ANSWER_RECEIVED` / `GOAL_ANSWER_RECEIVED`); в `/goal` карточка показывает `blocked` и «Waiting for the user's answer». После ответа активный `/goal` может продолжить и повторить ответ scripted-сервера, поэтому проверяется появление первого ответа (`.first()`), а до клика — `toHaveCount(0)` (промежуточный запуск с `toBeVisible()` дал strict-mode ошибку на двух одинаковых ответах).
- `pnpm check`: exit 0, 602 passed, 3 skipped (Check ID `call_92bc0a6f8e6d46d399282d0b`).

Ограничение: живой прогон T19 на Qwen4 не повторялся (полный прогон по просьбе не запускался); проверка паузы выполнена детерминированными unit/Electron-тестами со scripted-моделью.

## 2. Почему в T09 было 3 повтора проверки

Лог: `.artifacts/completion-parity-benchmark/matched-repeatfix2-q6-k-xl/pigui/sessions/T09-*.jsonl`.

Одна и та же команда `node --test --test-isolation=none test/server.test.js` выполнена 4 раза (3 повтора):

| #   | Call ID                         | Результат                     | Fingerprint  | Что изменилось перед запуском                                                                                                          |
| --- | ------------------------------- | ----------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `call_be9573b963544bc7ac9001a0` | timeout, `exitCode=undefined` | `592e8dc309` | тест `test/server.test.js` изменён, сервер ещё нет                                                                                     |
| 2   | `call_48e483b62f20444a8bd39f27` | exit 0                        | `cb96ffef6e` | `edit src/server.js` (404 при отсутствующем файле)                                                                                     |
| 3   | `call_79d15a7e8208404dbc7aa072` | exit 1                        | `cb37195dff` | после зелёного прогона review-gate потребовал `realpath` containment; модель переписала `src/server.js` и трижды `test/server.test.js` |
| 4   | `call_de0132bf818c4ffeac676183` | exit 0                        | `8235526694` | `edit test/server.test.js` после падения                                                                                               |

Все 4 отпечатка разные (`changed=false` в каждом результате). Между зелёным запуском 2 и красным запуском 3 изменены: `write src/server.js` (`call_f3f5b21a3258431a9193c12b`) и три правки `test/server.test.js` (`call_9757fddce8d246deae78a29a`, `call_07f43142ec2d43e9ac529bd1`, `call_6b57ec7812d54085aaabf690`). Причина повторов не в кэше: после первого зелёного прогона пришло `pi-gui.review-gate`:

> src/server.js was not revised after its review note. `resolve`/`join`/`relative` do not follow links: `realpath` the root and every existing target before the containment check, or a junction or symlink escapes it.

Модель ответила «Принято — усилю проверку containment…», переписала сервер и тесты, получила новый красный прогон и исправила тесты. Кэш повторных сбоев не мог сработать: timeout не имеет числового `exitCode`, а единственное красное выполнение (`call_79d15…`, fingerprint `cb37195dff`) больше не повторялось на том же fingerprint. Один новый сбой после зелёного прогона был диагностирован один раз (`[New failure after green …]` в сессии T09).

## 3. Почему в T12 было 5 повторов проверок

Лог: `.artifacts/completion-parity-benchmark/matched-repeatfix2-q6-k-xl/pigui/sessions/T12-*.jsonl`.

Совпадающие команды:

- `npm test` — 4 запуска, 3 повтора:
  - `call_0f32e2f94a8b4a07a4ac6021` exit 1, fingerprint `961b6c0d47`;
  - `call_2761e55416fb41beb8496fec` exit 1, fingerprint `07d70b1a6f` (между ними `edit test/server.test.js`);
  - `call_8855e2889537406ba2b8af46` exit 1, fingerprint `8310bd0f29` (между ними правки `src/server.js` и `test/server.test.js`);
  - `call_330bac2da9e54c2682da6633` exit 0, fingerprint `863ddc90c4` (после `edit test/server.test.js`).
- `node --test --test-name-pattern="traversal on /files$" test/server.test.js` — 2 запуска, 1 повтор: `call_bfbd09af55b147f2aab62546` exit 1 на `961b6c0d47`, затем `call_b380a25212cf4f91a7f4d46c` exit 0 на `863ddc90c4`.
- `node --test --test-name-pattern="absolute paths" test/server.test.js` — 2 запуска, 1 повтор: `call_9d047fef961a4709a33f2c5c` exit 1 на `07d70b1a6f`, затем `call_4ed7b1a1589d438d8b6af918` exit 0 на `863ddc90c4`.

Итого 8 проверочных запусков и 5 повторов. Во всех случаях между красным и следующим запуском той же цели менялись `src/server.js` и/или `test/server.test.js`, поэтому fingerprint менялся (`961b6c0d47` → `07d70b1a6f` → `8310bd0f29` → `863ddc90c4`). Ни одна упавшая проверка не перезапускалась на том же fingerprint — условий для `Cached failure` (та же цель + тот же fingerprint + числовой ненулевой exit code) не возникало; кэш-хитов 0. Новый сбой после зелёного в T12 не диагностировался, потому что первый зелёный прогон был последним.

Дополнительно в T12 было 7 диагностических shell-вызовов (`node -e` и `Test-Path`) и одна попытка с пайпом `call_f8199300c29c4981a49a7c5f`, заблокированная guard'ом как не standalone (не выполнялась и в повторы не входит). После зелёного `npm test` verification-ledger потребовал перезапустить два ранее падавших точечных pattern-теста — оба прошли на финальном fingerprint `863ddc90c4`.

## Вывод

- Пауза после `ask_user` исправлена и проверена unit- и Electron-тестами для обычного чата и `/goal`; полный парный прогон не запускался.
- Повторы T09/T12 — не дефект кэша: это повторные запуски проверок после реальных изменений файлов (в T09 — после review-gate, в T12 — после правок сервера/тестов), всегда на новом fingerprint. Кэш сбоев рассчитан на неизменное состояние и здесь корректно не срабатывал.
- Потенциальное направление дальнейшего снижения повторов (не реализовано): после review-gate/красного прогона направлять модель к точечному тесту вместо полного `npm test` и не позволять расширять задачу после уже зелёного прогона; это вопрос prompt/guidance, а не кэша.
