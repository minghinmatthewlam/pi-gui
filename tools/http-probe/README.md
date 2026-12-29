# http-probe: контрактные проверки HTTP-сервиса

Один сценарий на входе — один отчёт и один код возврата. Каждый шаг даёт ровно одну
проверку; провал не останавливает остальные.

```powershell
node tools/http-probe/runner.mjs --scenario scripts/agent-eval/checks/scenarios/orders-api.json --url http://127.0.0.1:4000
node tools/http-probe/runner.mjs --scenario path/to/scenario.json --out .artifacts/http-probe/run-1
```

Коды возврата: `0` — все проверки прошли, `1` — проверка провалилась, `2` — сломался
харнесс (плохой сценарий, недоступный хост, невалидный ответ). `2` — не провал сервиса.

## Сценарий

```json
{
  "baseUrl": "http://127.0.0.1:4000",
  "defaultHeaders": { "content-type": "application/json" },
  "steps": [
    { "kind": "request", "method": "GET", "path": "/orders" },
    { "kind": "expectStatus", "status": 200 },
    { "kind": "expectHeader", "name": "content-type", "contains": "application/json" },
    { "kind": "expectJsonPath", "path": "items.0.id", "equals": 1 },
    { "kind": "expectNoSecrets" }
  ]
}
```

Шаги: `request` (method, path, headers, body/строка), `expectStatus`, `expectHeader`
(contains), `expectJsonPath` (equals), `expectBodyContains`, `expectBodyAbsent`,
`expectLatency` (maxMs), `expectNoSecrets` (пароли, токены, ключи, Bearer, AKIA).

## Негативные входы как проверки

Битый JSON, отрицательные значения, неверный метод, обход пути — это обычные шаги
`request`: тело-строка отправляется как есть, а следующий шаг утверждает код. Так
контракт проверяется не только на «счастливом» пути.

## Что проверено

`tools/http-probe/acceptance.mjs` — на фикстуре `scripts/agent-eval/fixtures/orders-api`:
22 проверки проходят (exit 0), заведомо неверное ожидание даёт exit 1, недоступный хост —
exit 2. Сценарий: `scripts/agent-eval/checks/scenarios/orders-api.json`.
