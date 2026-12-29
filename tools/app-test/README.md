# app-test: детерминированные проверки веб-приложения

Один сценарий на входе — один отчёт и один код возврата на выходе. Агент получает факты
DOM/браузера (текст, количество, видимость, консоль, упавшие запросы), а не скриншоты,
поэтому веб-цель проверяется без vision-модели и без отдельного хода модели на каждый
ассерт. Скриншоты пишутся на диск, в отчёт попадают только их пути: изображения из этого
инструмента в контекст модели не возвращаются.

```powershell
node tools/app-test/runner.mjs --scenario path/to/scenario.json
node tools/app-test/runner.mjs --scenario path/to/scenario.json --root path/to/app
node tools/app-test/runner.mjs --scenario path/to/scenario.json --url http://127.0.0.1:3000
node tools/app-test/runner.mjs --scenario path/to/scenario.json --out .artifacts/app-test/run-1
```

Коды возврата: `0` — все проверки прошли, `1` — проверка провалилась, `2` — сломался сам
харнесс (плохой сценарий, браузер не поднялся, нет каталога). `2` нельзя читать как провал
приложения.

## Сценарий

```json
{
  "root": "relative/or/absolute/static/dir",
  "startPath": "/",
  "viewport": { "width": 900, "height": 800 },
  "steps": [
    { "kind": "expectText", "selector": "#total", "text": "39.80", "label": "итог" },
    { "kind": "click", "selector": "[data-add=\"1\"]" },
    { "kind": "expectCount", "selector": "[data-line]", "count": 1 },
    { "kind": "expectConsoleClean" }
  ]
}
```

Шаги: `goto`, `click`, `fill`, `select`, `press`, `waitFor`, `waitForCount`, `expectText`
(подстрока), `expectCount`, `expectVisible`, `expectHidden`, `expectConsoleClean`,
`expectNoFailedRequests`, `screenshot`.

`root` может быть относительным к файлу сценария. `startPath` открывается автоматически
перед первым шагом, если не задано `"startPath": false`. `--url` заменяет статический сервер
(тогда `root` нужен только для отчёта).

## Правила, которые держат инструмент честным

- Провалившаяся проверка **не останавливает** остальные: один прогон сообщает про все
  ассерты, а не про первый.
- Статический сервер отвечает 404 вне `root`, проверяет `realpath` и не отдаёт файлы через
  симлинки/джункшены наружу.
- В отчёте (`report.json`) нет base64 и data-URI: только вердикты, детали и относительные
  пути к артефактам.
- Таймаут шага по умолчанию 5 с, прогона — 120 с; зависание становится `2`, а не «прошло».
- Ошибка консоли и ответ ≥400 считаются фактами (`expectConsoleClean`,
  `expectNoFailedRequests`), а не игнорируются.

## Chromium

Берётся `PI_APP_TEST_CHROMIUM`, иначе сборка `%LOCALAPPDATA%\ms-playwright\chromium-1243`,
которую репозиторий уже несёт, иначе управляемый Playwright браузер. Отдельных зависимостей
нет: Playwright уже в devDependencies.

## Кто использует

- `scripts/agent-eval/checks/t21.mjs` — грейдер задачи T21 (дефект корзины доказывается
  сценарием, а не словами модели).
- Сценарии лежат в `scripts/agent-eval/checks/scenarios/` — вне рабочего каталога агента,
  поэтому их нельзя тихо переписать под свой результат.
