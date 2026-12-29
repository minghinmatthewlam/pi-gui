# Release process

Обязательный pre-release чеклист перед каждым релизом. Опирается на зафиксированном
CI baseline ([ci-baseline.md](ci-baseline.md)), скриптах root `package.json` и
`apps/desktop/package.json`, а также на правилах из корневого `AGENTS.md`.
Live-лейн E2E (реальные провайдеры) в обязательный baseline не входит — он помечен
как отдельный (`scripts/require-live-auth.mjs`).

## 1. Базовые проверки (всегда, полностью)

1. `pnpm check` — полный baseline из `ci-baseline.md`:
   - `pnpm format:check` (Prettier, без автоформата);
   - `pnpm lint` (`--max-warnings 0`, включая type-aware guard'ы промисов и `any`);
   - `pnpm check:architecture` (renderer не тянет Node/Electron/Pi runtime);
   - `pnpm typecheck` (все workspace'ы + оба extension examples);
   - `pnpm test:baseline` (architecture-тесты, driver/extension-helper тесты,
     examples, freshness browser-бандла, release-helper тесты, desktop unit).
2. `pnpm test:release-helpers` — тесты самого релизного пайплайна (storage,
   packaged dependency version, release artifacts, github-release-state,
   download retry, verify-linux-release, release version).
3. `pnpm verify:release-config` и `pnpm verify:release-version` — конфигурация и
   согласованность версии релиза. (Входят в `release:win` как gate.)

## 2. Desktop E2E

4. `pnpm e2e` — Electron Core suite (`apps/desktop/tests/core`), 4 шарда.
   На этом Windows-хосте — второй дисплей (`PI_APP_TEST_DISPLAY=secondary`),
   Windows-проверки выполнять последовательно.
5. Verification на реальном Electron-фейсе по skills
   `.agents/skills/verify-pi-gui/SKILL.md`: отправка/стриминг, переключение треда,
   инструменты, stop, drafts, рестарт. Отдельный settings smoke не заменяет
   разговорный flow.

## 3. Проверка packaged-артефактов (релизная сборка, не dev)

6. `pnpm --filter @pi-gui/desktop package:win:dir` →
   `pnpm --filter @pi-gui/desktop test:prod:packaged-smoke` и
   `test:prod:packaged-terminal` — smoke и терминал на packaged-сборке.
7. `pnpm verify:install-copy` — корректность инсталляционной копии.
8. Для Linux-релиза: `package:linux` + `verify-linux-release` (покрывается
   `test:release-helpers` и `ci-baseline`).

## 4. Релиз

9. `pnpm release:win` (`--publish always`) — финальный gate:
   `verify-release-version` → `verify-release-config` → `typecheck` → `build` →
   `package-windows --publish always`.
10. Release notes в формате `docs/release-notes-<version>.md`.

## 5. Предрелизная оптимизация (всегда)

Методология — [agent-tool-performance-plan.md](agent-tool-performance-plan.md) и
принцип AGENTS.md: «keep model context and tool results bounded... measure full
costs before claiming savings». Оптимизация фиксирует отсутствие регрессий, а не
добавляет новые постоянно загруженные механизмы.

1. **Perf-сценарии против baseline** (существующие скрипты):
   - `pnpm --filter @pi-gui/desktop test:perf:parallel-children`
     (`tests/perf/parallel-children-profile.spec.ts`);
   - `pnpm --filter @pi-gui/desktop test:perf:scroll`
     (`tests/perf/streaming-profile.spec.ts`, paced wheel, `--repeat-each=3`).
     Сравнить с последним зафиксированным perf-результатом; регрессия — блокер релиза.
2. **Бюджет ресурсов перед прогоном**: задать бюджет RAM/диска и число процессов;
   при превышении останавливать только собственную проверку. Не устанавливать новые
   веса и зависимости ради baseline. Не перезапускать и не выгружать пользовательскую
   модель LM Studio.
3. **Холодная/тёплая цена sandbox**: для затронутых permission/sandbox изменений
   проверить cold и warm стоимость отдельно (native helper/PowerShell запускаются на
   каждую команду — по плану оптимизации), а не суммарную среднюю.
4. **Bounded context и инструменты**: проверить, что за релиз не добавлены
   постоянно загруженные модели/инструменты или вызовы без измеренной выгоды;
   tools загружаются on demand.
5. **Bundle freshness**: `test:baseline` включает проверку актуальности browser-
   бандла — убедиться, что в release-сборке нет устаревших сгенерированных файлов.
6. **Diff review перед релизом**: лишние абстракции, дублирующие пути, unsafe escapes,
   устаревший код; упростить в рамках скоупа и повторить затронутые проверки.

## Отчётность

Перед объявлением релиза отдельно сообщить: что проверено (со ссылкой на успешные
запуски), что заблокировано и почему, что осталось непроверенным. Прохождение
typecheck/build не считается runtime-доказательством — для desktop-критериев нужен
реальный Electron-прогон (п. 2, 3).
