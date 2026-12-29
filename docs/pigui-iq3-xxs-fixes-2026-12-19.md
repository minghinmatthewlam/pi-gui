# Исправления PIGUI по итогам прогона IQ3_XXS — 19 декабря 2026

Источник проблем — парный прогон T01–T20 на `qwen4-35b-a3b-ukisai-gsq-rco-iq3_xxs`
(`docs/agent-comparison-local-iq3-xxs-2026-12-19.md`). Правки сделаны только в
PIGUI-стороне; тесты, сборка и новый бенчмарк по просьбе пользователя не запускались.

## Что изменено

1. **`task_checklist`: кастомные Node-проверки снова видны в подсказках**
   (`packages/pi-sdk-driver/src/task-readiness.ts`).
   - Добавлен поиск недавних успешных standalone-команд вида `node tmp-test.cjs` /
     `node -e ...`, которые не проходят `checkCommand` без `reason`, но могут быть
     приняты с объяснением критерия.
   - Ошибки `evidence: "latest"` и выбора evidence теперь показывают такие вызовы
     (`call_id ("node ...")`) и прямо требуют добавить `reason` к критерию; при
     наличии обычных проверок подсказка сохраняет их список.
   - Отдельно указано, что запись временного тестового файла тоже считается правкой,
     поэтому для другого критерия после неё нужен свежий стандартный check.
   - Добавлен регрессионный тест в `packages/pi-sdk-driver/test/task-readiness.test.mts`
     (не запускался).

2. **`project_notes`: понятная ошибка при неверном evidence**
   (`packages/pi-sdk-driver/src/project-notes-extension.ts`).
   - При отказе сохранения в тексте перечисляются до трёх последних успешных
     tool-call ID текущей ветки с именем инструмента; модель может скопировать
     точный ID вместо выдуманного `bash:2`.
   - Неуспешные tool-result в подсказку не попадают; `evidence:user` сохранён.
   - Добавлен тест в `packages/pi-sdk-driver/test/project-notes.test.mts`
     (не запускался).

3. **T08: фикстура `ledger-types` теперь объявляет TypeScript**
   (`scripts/agent-eval/fixtures/ledger-types/package.json`, `scripts/agent-eval/task-suite/tasks.mjs`,
   `apps/desktop/tests/live/benchmark-tasks.spec.ts`).
   - В `devDependencies` добавлен `typescript: "5.9.3"` (версия из корневого lock-файла),
     чтобы `pnpm install` давал рабочий `tsc` до диагностики трёх ошибок типов.
   - Промпт T08 в task-suite и live-спеке теперь начинается с `Сначала \`pnpm install\``.
   - `TASK_SUITE_VERSION` поднята до `7`; обновлены `README.md`, `agent-guidance.md`
     (отдельный совет про отсутствующий локальный бинарник пакета) и
     `fixtures.test.mjs` (добавлена проверка devDependency и промпта).
   - Тесты не запускались.

4. **Шлюз бенчмарка: ложные `AbortError` при нормальном закрытии потока**
   (`.artifacts/completion-parity-benchmark/pairs.mjs`, ignored-артефакт).
   - `abort()` теперь вызывается только если `res.writableEnded` ещё `false`;
     обработчик `close` снимается в `finally`. Завершённые 200-ответы с usage больше не
     должны помечаться `cancelled/AbortError`.

## Что не менялось

- OpenCode и его раннер, включая неинтерактивный `question` в T19, не изменялись.
- Артефакты Q6 и завершённый прогон `matched-iq3-xxs` не перезаписывались.
- Повторный бенчмарк, тесты драйвера, `pnpm check` и пересборка `dist` в этом проходе
  не выполнялись по указанию пользователя.
