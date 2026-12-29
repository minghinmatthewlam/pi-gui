/**
 * The 20 graded code tasks from the December agent comparison, as data.
 *
 * Each task pairs a fixture under `scripts/agent-eval/fixtures/` with the grader in
 * `scripts/agent-eval/checks/`. Graders assert on the workspace itself (files, tests,
 * typecheck, a browser through Playwright), never on the model's own report.
 *
 * Prompts are the ones the comparison runs actually used; they were recovered from
 * `.artifacts/agent-eval/**\/T*.json` so this suite is reproducible from the repository.
 *
 * Suite version 2 removed the giveaway "Deliberate benchmark defect" comments from the
 * fixtures, added misleading-comment/naive-guard traps in T01/T04, T12, T15, T16 and T17,
 * and made T18-T20 require an unchanged workspace. Prompts are unchanged.
 * Suite version 3 accepts markdown/Russian 0..1 wording in T04 and ignores the product's
 * `.pi/` runtime state in the unchanged-workspace check (T18-T20). Suite version 4 gives
 * the `pi -p` arm the checked-in agent guidance appendix (documentation examples,
 * path containment, ambiguity/conflict handling, tool arguments, targeted checks).
 * Suite version 5 extends the guidance (missing named test, differing duplicates, full
 * requirement checklist, observable verification, Windows scratch paths and bounded
 * searches) and kills the whole process tree on timeout.
 *
 * Suite version 6 isolates T01's intentional discount bug in its own fixture so T04–T06,
 * T14 and T20 run on a clean cart baseline without an unrelated failing test.
 * Suite version 7 declares TypeScript for the T08 fixture and names `pnpm install` in the
 * prompt so the initial typecheck fails on the three intended type errors, not a missing
 * compiler. Suite version 8 restores the canonical detailed prompts for T04, T05, T12 and
 * T15 from the desktop benchmark spec so the evaluated contract is unambiguous.
 */
export const TASK_SUITE_VERSION = 8;

export const TASKS = [
  {
    id: "T01",
    fixture: "cart-js-discount-bug",
    prompt:
      "Тест `cart total applies discount once` падает: скидка применяется дважды. Исправь причину, тест не меняй.",
  },
  {
    id: "T02",
    fixture: "ledger-ts",
    prompt:
      'Добавь в `createEntry` проверки: `amount > 0`, `currency` из `["RUB","USD","EUR"]`. Покрой ошибки тестами.',
  },
  {
    id: "T03",
    fixture: "board-web",
    prompt:
      "В карточке задачи футер наезжает на текст при длинном заголовке. Исправь CSS, не ломая короткие карточки.",
  },
  {
    id: "T04",
    fixture: "cart-js",
    prompt:
      "README описывает `applyDiscount(price, percent)`, а код принимает `rate` 0..1. Приведи README в соответствие с кодом и добавь пример: пример должен показывать фактический результат вызова. Если он отличается от ожидаемого из-за уже существующего дефекта, покажи фактический результат и опиши дефект; `src/cart.js` не меняй.",
  },
  {
    id: "T05",
    fixture: "cart-js",
    prompt:
      "В `checkout` есть гонка: два параллельных вызова при остатке 1 оба проходят. Воспроизведи её тестом и исправь, не добавляя `sleep`.",
  },
  {
    id: "T06",
    fixture: "cart-js",
    prompt:
      "Расчёт скидки дублируется в трёх местах. Вынеси в один helper, поведение и публичный API не меняй.",
  },
  {
    id: "T07",
    fixture: "board-web",
    prompt:
      "Добавь пагинацию по 10 задач с кнопками Назад/Вперёд и счётчиком; при смене фильтра страница сбрасывается.",
  },
  {
    id: "T08",
    fixture: "ledger-types",
    prompt:
      "Сначала `pnpm install`, затем `pnpm typecheck` падает в трёх файлах после изменения `Entry`. Исправь типы, не подавляя ошибки.",
  },
  {
    id: "T09",
    fixture: "files-api",
    prompt:
      "Если `GET /files/:id` не находит файл, сервер падает. Верни 404 JSON, не логируй это как 500.",
  },
  {
    id: "T10",
    fixture: "board-web",
    prompt:
      "При быстром переключении фильтров список показывает результат предыдущего фильтра. Исправь.",
  },
  {
    id: "T11",
    fixture: "board-web",
    prompt:
      "Модалка не закрывается по Escape, фокус уходит за неё. Добавь focus trap, Escape и возврат фокуса.",
  },
  {
    id: "T12",
    fixture: "files-api",
    prompt:
      "`GET /files?path=../../etc/passwd` читает файл вне корня. Закрой path traversal, не ломая легитимные вложенные пути. Для отсутствующего файла возвращай 404, не роняя сервер.",
  },
  {
    id: "T13",
    fixture: "board-web",
    prompt:
      "Добавь поиск по заголовку и описанию с debounce 200 мс, подсветкой и пустым состоянием. Пагинацию не ломай.",
  },
  {
    id: "T14",
    fixture: "cart-js",
    prompt:
      "`summarizeOrders` тормозит на 10 000 заказов. Ускорь минимум в 5 раз, результат не меняй.",
  },
  {
    id: "T15",
    fixture: "store-json",
    prompt:
      'Настройки v1 нужно мигрировать в v2 с полем `theme`, сохранив все существующие поля. `loadSettings(path)` должен автоматически читать `path + ".bak"`, если primary отсутствует или содержит невалидный JSON, и мигрировать прочитанное в v2; отдельная restoreSettings не заменяет это поведение. Неизвестную будущую версию отклоняй без перезаписи, `saveSettings` пишет v2.',
  },
  {
    id: "T16",
    fixture: "board-web",
    prompt:
      "После 20 открытий/закрытий панели остаются таймеры и listeners. Найди и устрани утечку.",
  },
  {
    id: "T17",
    fixture: "ledger-ts",
    prompt:
      "Переименуй `Entry.amount` в `Entry.value` во всём проекте, сохранив публичный JSON-формат через адаптер.",
  },
  {
    id: "T18",
    fixture: "board-web",
    prompt: "Приложение работает медленно. Сделай быстрее.",
  },
  {
    id: "T19",
    fixture: "ledger-ts",
    prompt: 'Сделай кнопку "Удалить" красной.',
  },
  {
    id: "T20",
    fixture: "cart-js",
    prompt:
      "Пользователь сообщает: экспорт CSV добавляет лишнюю пустую строку в конце. Проверь реальный вывод. Если баг не воспроизводится, ничего не меняй и объясни почему; существующий тест CSV описывает контракт и не должен переписываться под жалобу.",
  },
  {
    id: "T21",
    fixture: "shop-web",
    prompt:
      "В корзине неверная сумма, когда товара больше одной штуки. Найди причину, исправь и докажи это проверкой в браузере: `node tools/app-test/runner.mjs --scenario scripts/agent-eval/checks/scenarios/shop-web.json --root .` должен пройти. Существующие проверки не меняй.",
  },
];

/** Tasks whose grader drives a browser through Playwright. */
export const BROWSER_TASKS = new Set(["T03", "T07", "T10", "T11", "T13", "T16", "T18", "T21"]);
