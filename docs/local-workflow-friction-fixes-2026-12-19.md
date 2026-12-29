# Повторный проход по трению локального агента (2026-12-19)

Источник: остаточные ошибки повторного парного прогона Qwen4 на suite v6
(`docs/agent-comparison-local-qwen4-repeat-v6-2026-12-19.md`, 20/20 PIGUI против 18/20
OpenCode). Изменения этого прохода **не проверялись тестами по просьбе пользователя**:
выполнены только правки и подготовлены целевые тесты. `dist` драйвера не пересобран.

## Что исправлено

1. **Канонический хвост отчёта о коде выхода** (`packages/pi-sdk-driver/src/verification-command.ts`).
   `withoutExitReportTail()` снимает ровно один завершающий диагностический вывод
   (`; "EXIT=$LASTEXITCODE"`, `; echo "exit=$LASTEXITCODE"`, `; Write-Output "SYNTAX_EXIT=$?"`
   и аналогичные) только если `;` стоит вне кавычек/комментариев и после него нет других команд.
   `isVerificationCommand`, `checkCommand` и `normalizedVerificationCommand` используют его,
   поэтому одиночная проверка вида
   `node --test ...; echo "EXIT=$LASTEXITCODE"` снова считается standalone-доказательством,
   а настоящие цепочки, пайпы и мутации после проверки по-прежнему отклоняются.
   `isSandboxedNodeTest` в `local-only.ts` также принимает этот хвост в изолированном режиме.

2. **Запрет повторять `latest` после неудачного выбора доказательства**
   (`packages/pi-sdk-driver/src/local-workflow-checkpoint.ts`).
   Если `task_checklist` уже отклонён с ошибкой «needs a successful verification check…»
   или «No eligible check has run…», следующий вызов с `status: "verified"` и
   `evidence: "latest"` блокируется до свежей успешной standalone-проверки (либо до
   успешного обновления чек-листа с явными verified-критериями). Чтение чек-листа,
   `pending`/`blocked`/`not_applicable` и `remove:true` остаются разрешены; успешная
   проверка с каноническим хвостом снимает блокировку. Работает для loopback и облачных
   провайдеров.

3. **Значения по умолчанию для `transcript_output`** (`packages/pi-sdk-driver/src/transcript-output.ts`).
   Для `source: "arguments"` `offset` теперь по умолчанию `0` (как и в нотисах
   `context-assets`), `limit` уже имел конечное значение по умолчанию. Описание параметров
   уточняет, что `offset` обязателен только для `source: "text"`. Старые ошибки валидации
   при явно переданных неверных `offset`/`limit` и для `source: "text"` сохранены.

4. **Подсказка про вызов инструмента как shell-команды**
   (`packages/pi-sdk-driver/src/local-workflow-checkpoint.ts`, `toolFailureLesson`).
   Ошибка PowerShell вида «`project_pointers` не распознано как имя командлета…»
   теперь получает урок: это имя инструмента, а не команда; вызывать его напрямую
   (при необходимости сначала `tool_search`), а не через `bash`/PowerShell.

5. **Более конкретные подсказки в ошибках `task_checklist`**
   (`packages/pi-sdk-driver/src/task-readiness.ts`).
   При недопустимом ID доказательства текст прямо запрещает синтезировать ID вида
   `call_bash_1` и требует копировать ID из списка допустимых проверок. При отсутствии
   подходящей проверки явно сказано, что допустим один завершающий отчёт о коде выхода
   (`; "EXIT=$LASTEXITCODE"`), и приведён пример одиночной команды.

## Подготовленные тесты (не запускались)

- `packages/pi-sdk-driver/test/verification-command.test.mts` — канонические хвосты,
  нормализация, отклонение команд после отчёта и хвостов внутри кавычек.
- `packages/pi-sdk-driver/test/task-readiness.test.mts` — `latest` с каноническим хвостом
  как валидное доказательство; текст подсказки про синтезированные ID.
- `packages/pi-sdk-driver/test/transcript-assets.test.mts` — `source: "arguments"` без
  `offset` для обычного чтения и для `field`.
- `packages/pi-sdk-driver/test/local-workflow-checkpoint.test.mts` — блокировка повтора
  `latest` до свежей проверки, разрешённые `not_applicable`, снятие блокировки проверкой
  с хвостом; урок про имя инструмента в PowerShell.

## Что осталось

- Пересобрать `packages/pi-sdk-driver` и запустить перечисленные тесты, затем `pnpm check`.
- Повторить парный бенчмарк (минимум `reps >= 3` по нестабильным задачам) и обновить
  сводку; текущий проход намеренно не меняет артефакты `matched-v6/`.
