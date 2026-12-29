# Остаток работ — 2026-12-05

Состояние после двух параллельных потоков правок (локальный агент + статистика/UI) и проверки
на реальном Electron. Проверки на момент записи: драйвер `457/457`, desktop unit
`519 passed / 3 skipped`, `typecheck` чистый, packaged smoke и terminal — зелёные, verify-proof
smoke/conversation/maintenance — зелёные.

## Сделано и закрыто тестами

| Пункт                                                                                                                                                                                                                                                                          | Где                                                                                      | Проверка                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `build_state`: какой билд обслуживает чат (dev `out/` или packaged), время сборки и старта, нужен ли перезапуск; dev-entry резолвится через `process.mainModule`                                                                                                               | `packages/pi-sdk-driver/src/build-state.ts`                                              | `test/build-state.test.mts`                                                                          |
| Порог авто-сжатия: глобальный процент в Settings (слайдер, live-применение, «Pi default», сброс)                                                                                                                                                                               | `auto-compact-threshold.ts`, settings UI/state                                           | `test/auto-compact-threshold.test.mts`, core `settings-compaction`                                   |
| Стабильная проекция: граница старых результатов/write-аргументов привязана к последнему user-сообщению. Замер на qwen4-35b: старая граница — 0 кэша и 2,3→7,4 с, новая — весь предыдущий промпт в кэше и ~2,2 с. Включена по умолчанию, `PI_GUI_STABLE_PROJECTION=0` отключает | `projection-flags.ts`, `local-context-budget.ts`, `context-assets.ts`                    | `test/context-assets.test.mts`, `docs/agent-shell-speed-report.md`                                   |
| Классы shell-ошибок для правила «три одинаковых сбоя»; отдельный урок для `Select-String -Recurse`                                                                                                                                                                             | `local-only.ts`, `local-workflow-checkpoint.ts`                                          | `test/local-agent-workflow.test.mts`, `test/local-workflow-checkpoint.test.mts`                      |
| `firstChunkMs` считается на каждое сообщение ассистента                                                                                                                                                                                                                        | `session-supervisor.ts`                                                                  | `test/session-supervisor-persist.test.mts`                                                           |
| Прерванный ответ без текста не становится превью треда                                                                                                                                                                                                                         | `extractPreview`                                                                         | `test/session-supervisor-utils.test.mts`                                                             |
| Переформулировка `next` больше не сбрасывает счётчик гейта «24 запроса»                                                                                                                                                                                                        | `local-workflow-checkpoint.ts`                                                           | `test/local-workflow-checkpoint.test.mts`                                                            |
| `task_checklist`: для обновления достаточно `id` и статуса                                                                                                                                                                                                                     | `task-readiness.ts`                                                                      | `test/task-readiness.test.mts`                                                                       |
| Причина остановки guard'а пишется в тред (`pi-gui.run-stopped`)                                                                                                                                                                                                                | `local-workflow-checkpoint.ts`                                                           | `test/local-workflow-checkpoint.test.mts`                                                            |
| Ledger проваленных проверок: упавший test/build/typecheck/lint нельзя забыть за зелёным прогоном — перед settle форсируется один запрос «rerun or name it as a blocker»                                                                                                        | `verification-ledger.ts`                                                                 | `test/verification-ledger.test.mts`                                                                  |
| `project_verify` печатает свой `Check ID` — evidence для чеклиста копируется, а не выдумывается                                                                                                                                                                                | `project-verification.ts`                                                                | `test/project-verification.test.mts`                                                                 |
| Usage: `compaction`/`toolResult` относятся к последней модели чата; чаты в OS-temp не считаются; хранилище v3 с миграцией v2; `probe`/`infrastructure-fixture`/`unknown` скрыты из карточек, графика и `modelTotals`                                                           | `contracts/usage-stats.ts`, `usage-store.ts`, `usage-stats-data.ts`, `usage-sessions.ts` | `tests/unit/usage-*.spec.ts`                                                                         |
| Agent Test пишет сессии в `<service root>/data/agent`, а не в пользовательский `~/.pi/agent`; модель и ключи приходят в запросе                                                                                                                                                | `agent-test-service.ts`                                                                  | `test/agent-test-service.test.mts`                                                                   |
| Sidebar «Show N more» раскрывает чаты отдельным ключом, а не сворачивает группу                                                                                                                                                                                                | `thread-groups.ts`, `project-groups-view.tsx`, `sidebar.tsx`                             | `tests/unit/thread-groups.spec.ts`                                                                   |
| Статусы: одна `StatusPill` для run/tool/queue/permission/compaction; бейдж «N запущено» у проекта                                                                                                                                                                              | `ui/status-pill.tsx`, `timeline-*`, `styles/*`                                           | `tests/unit/timeline-turns.spec.ts`, `thread-groups.spec.ts`, core `chat-progress`/`queued-messages` |
| Verify-proof работает с локальным endpoint и вторым дисплеем: loopback без `auth.json`, Full access для bash-шага, UTF-16-маркеры, актуальные Settings/Skills/Grouping                                                                                                         | `.agents/skills/verify-pi-gui/scripts/*`                                                 | `prove.sh --smoke`, `--conversation`, `--maintenance`                                                |

## Осталось

1. **Strata и `reasoning_effort`.** Провайдер не пробрасывает уровень, `off` не отключает рассуждения
   (180 thinking-блоков при `thinkingLevel: off`). Это на стороне Strata; `models.json` с бэкапом
   `models.json.bak-thinking-20261205-165347` перезапишется при повторном сохранении провайдера.
2. **OS-уведомления на Windows.** macOS-only packaged-спека уведомлений удалена: продукт только для
   Windows. Реальные тосты проверяются вручную; in-app blue dot и запрос разрешения покрыты core-спеками.
3. **`pnpm audit`.** 74 → 57 прод-адвизори (high 35 → 23, critical нет) патч-оверрайдами в
   `pnpm-workspace.yaml`. Остались major-обновления, которые нельзя делать вслепую: `undici` 8,
   `fast-uri` 3 (вторая линия), `ip-address` 10, `basic-ftp` 6, `glob` 14, `sharp` 0.35, `minimatch` 11,
   `zod` 4; `extract-zip` фикса не имеет. Нужен отдельный PR с прогоном пакета и сайта.
4. **Retired-чаты** сохраняют старые fixture-токены в хранилище; в UI они не видны, чистка не делалась.
5. **Компакция, потерявшая пользовательский ответ** — внутри pi, отдельный механизм.
6. **Stall-guard на «почти одинаковые» успешные вызовы** — сейчас ловится совпадением результата и
   счётчиком checkpoint; отдельная нормализация не делалась.
7. **CI.** Добавлен еженедельный `desktop-packaged-scheduled.yml` (package + packaged smoke/terminal на
   windows-latest). Live-лейн в CI не запускается: нужен реальный провайдер и self-hosted машина;
   native/perf требуют железа.

## Как воспроизвести проверки

```powershell
pnpm --filter @pi-gui/pi-sdk-driver build
pnpm --filter @pi-gui/pi-sdk-driver test          # 457
pnpm --filter @pi-gui/desktop typecheck
pnpm exec playwright test apps/desktop/tests/unit --workers=1 --retries=0   # 519 + 3 skipped

# visible proofs on the second display (real local model)
$env:PI_APP_REAL_AUTH="1"; $env:PI_APP_REAL_AUTH_SOURCE_DIR="$env:USERPROFILE\.pi\agent"
$env:PI_GUI_PROVIDER="strata"; $env:PI_GUI_MODEL="qwen4-35b-a3b-ud-iq4_xs"
$env:PI_APP_TEST_DISPLAY="secondary"
sh .agents/skills/verify-pi-gui/scripts/prove.sh --conversation
sh .agents/skills/verify-pi-gui/scripts/prove.sh --maintenance

# packaged surface
pnpm --filter @pi-gui/desktop run package:win:dir
$env:PI_APP_TEST_MODE="background"
pnpm exec playwright test -c apps/desktop/playwright.config.ts `
  apps/desktop/tests/production/packaged-smoke.spec.ts `
  apps/desktop/tests/production/packaged-terminal.spec.ts --workers=1 --retries=0
```

## Оговорки

- Порог сжатия задаётся слайдером Auto-compaction и окном модели; скрытого бюджета больше нет.
  При проверке кэша сравнить с `PI_GUI_STABLE_PROJECTION=0`.
- `build_state` сообщает только о процессе, в котором работает текущий чат.
- Коммит `wip(desktop)` в истории — снимок незавершённой работы второго потока, а не проверенный результат.
