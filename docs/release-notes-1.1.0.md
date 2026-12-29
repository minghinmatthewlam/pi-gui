# pi-gui 1.1.0

[English](#english) · [Русский](#русский)

## English

This update improves everyday conversation workflows, image handling, local-agent verification and project search. It also introduces bilingual documentation for this fork.

### Conversation and interface

- Fixed duplicate image attachments when Chromium exposes one clipboard image through both `items` and `files`.
- Added message deletion with confirmation. It removes the selected message and its following response from the active branch/context using native Pi history; saved history and project files remain intact. Messages already incorporated into a later summary require an earlier fork instead of silently rewriting that summary.
- Added inline and display mathematical formulas using locally bundled KaTeX, CSS and fonts. Incomplete streaming formulas and invalid syntax no longer break the message; unsafe links and trusted macros remain disabled.
- Kept streaming word animation out of KaTeX/MathML subtrees to preserve formula rendering.
- Added Pi-themed agent status icons and consistent marks for queued, running, completed, failed and compaction states, with transitions and reduced-motion handling.
- Fixed repeated Review loading while session updates arrive during streaming. Review refresh now follows checkout identity rather than newly allocated context arrays.
- Added an actionable error when Git is missing instead of an opaque spawn failure.
- Fixed unhandled asynchronous errors in activity recording, update checks, Review actions and preview operations. Extracted the workbench rendering helper without changing its panel behavior.

### Images and vision models

- Fixed missing image-input metadata when matching provider catalog models to custom endpoints. OpenCode Go DeepSeek Flash can inherit its catalog vision capability; an explicit text-only override is preserved.
- Added Windows Media OCR alongside the existing lightweight CPU vision helper. The combined reader preserves original labels, paths and numbers, including Russian text, and labels partial/fallback evidence.
- Image helpers run only when needed. Native vision bypasses the text-only helper; OCR is short-lived, and the vision process unloads after 15 seconds of idle time.
- Bounded image dimensions, reader output and concurrency. The existing helper stays CPU-only with two threads and a single request slot; this update does not add an always-loaded model.

### Agent verification and recovery

- Strengthened completion/readiness checks for documentation examples, path handling and verification evidence. A string such as `exit` in tool output is not treated as an actual process exit status.
- Improved guidance for reproducing reported bugs, preserving existing contracts and reporting a verified no-op when the alleged defect is absent.
- Added checks and guidance for missing-file handling and symlink/junction escapes in relevant request-path edits. These are workflow heuristics, not a general security proof.
- Recognized standalone `node --test` as verification and improved sandbox guidance for Node test isolation.
- Limited test commands to 120 seconds by default unless an explicit timeout is raised; isolated benchmarks retain their 60-second limit.
- Tightened benchmark command/path isolation and updated recovery/checkpoint/verification-ledger behavior and regression fixtures.
- Improved live benchmark collection of terminal outcomes and failures. The historical comparison is not replaced by a new full model benchmark in this release.

### Search, sandbox and performance

- Accelerated index metadata refresh and bounded concurrent literal search without adding a persistent shell or a cross-request path-resolution cache.
- Reduced cold index reads, including Electron-host reads, and closed streams correctly on completion/cancellation.
- Enforced read limits when files grow after their size check. Search reports partial coverage rather than claiming a complete result after an internal deadline.
- Fixed Windows path-glob behavior through a pinned Pi SDK patch.
- Fixed Windows sandbox cache invalidation around permission changes and external hardlinks, and kept cancellation scoped to the owning operation.
- Added deterministic tool, cache, cancellation, boundary and Electron lifecycle regressions plus reusable performance measurement scripts.

Selected local development measurements on Windows:

| Scenario                             |         Before → after | Reduction |
| ------------------------------------ | ---------------------: | --------: |
| Warm index refresh, 4,000 files, p50 |     805.30 → 322.52 ms |     60.0% |
| No-match search, 4,000 files, p50    | 3,933.87 → 1,393.02 ms |     64.6% |
| Cold index, Node, median             | 2,751.65 → 1,257.26 ms |     54.3% |
| Cold index, Electron, median         | 2,072.85 → 1,098.23 ms |     47.0% |

Warm rows use five warm-ups and 30 measured calls per variant; cold rows use five independent processes, with the OS cache retained. Cold comparisons start from an already optimized revision, and the Electron index microbenchmark has no BrowserWindow. These percentages are not additive or end-to-end response-time guarantees. Full methodology and the small historical same-model OpenCode comparison are in the [English README](../README.md#benchmarks) and [Russian README](../README.ru.md#benchmarks).

### Documentation and maintenance

- Rebuilt the English README and added a Russian README with language switching, fork download links, capabilities, setup, permissions and qualified benchmark results. Upstream attribution and the MIT license remain intact.
- Updated agent/desktop verification guidance, live fixtures and storage helpers; isolated test processes and retained evidence remain separate from user history.
- Fixed the remaining 11 lint errors without weakening lint rules, and aligned existing formatting with pinned Prettier.
- Synchronized product versions to 1.1.0.
- Updated installation-copy checks for this fork's bilingual Windows download instructions. Packaged dependency verification now honors explicit workspace security pins, with regression checks rejecting unrelated or unexpected version drift.

### Compatibility and limits

- Existing Pi session history remains the source of truth. Deleting a message does not undo executed commands or physically erase all historical copies.
- Windows OCR depends on installed recognition languages. OCR may confuse similar glyphs; it is not guaranteed visual understanding. Helper assets may download on first use.
- Image capability inheritance requires a matching model/provider configuration; it does not enable images for every model whose name contains DeepSeek.
- Broad searches of 20,000 files can remain partial; narrow the scope or use grep for recovery.
- README comparisons are self-reported development runs, not independent rankings, billing estimates or guarantees for other models. No automatic learner or additional always-loaded model was introduced.
- The repository-wide check is not fully green on this Windows host: the existing offline PR Review example integration test uses a POSIX `gh` executable fixture and PATH separator and fails before exercising the extension. This is separate from application runtime verification. An existing lease-race test also missed its fixed startup deadline in a concurrent run; the full driver suite passed when files ran serially (598 passed, two platform skips).

## Русский

Обновление улучшает работу с диалогами и изображениями, проверку результатов локального агента и поиск по проекту. Документация форка теперь доступна на двух языках.

### Диалоги и интерфейс

- Исправлена двойная вставка изображения, когда Chromium одновременно представляет картинку буфера через `items` и `files`.
- Добавлено удаление сообщения с подтверждением. Выбранное сообщение и следующий ответ исключаются из активной ветки/контекста через нативную историю Pi; сохранённая история и файлы проекта остаются. Если сообщение уже вошло в последующий summary, предлагается раннее ответвление вместо скрытого переписывания summary.
- Добавлены строчные и отдельные математические формулы через локальный KaTeX, CSS и шрифты. Незавершённые формулы при streaming и ошибки синтаксиса не ломают сообщение; небезопасные ссылки и доверенные макросы отключены.
- Анимация слов больше не изменяет поддеревья KaTeX/MathML.
- Добавлены Pi-иконки агента и единые обозначения очереди, работы, завершения, ошибок и compaction с переходами и учётом reduced motion.
- Исправлены повторные загрузки Review во время streaming: обновление зависит от идентичности checkout, а не от пересоздания массивов контекста.
- При отсутствии Git показывается понятное сообщение с действием вместо непрозрачной ошибки запуска процесса.
- Исправлены необработанные асинхронные ошибки записи активности, проверки обновлений, действий Review и предпросмотра. Отрисовка инструментов рабочего пространства вынесена в отдельный helper с сохранением поведения панелей.

### Изображения и vision-модели

- Исправлена потеря метаданных image input при сопоставлении каталога провайдеров с пользовательскими endpoint. DeepSeek Flash через OpenCode Go наследует поддержку изображений из совпадающей записи каталога; явное ограничение text-only сохраняется.
- К существующему лёгкому CPU vision-помощнику добавлен Windows Media OCR. Объединённый читатель сохраняет исходные надписи, пути и числа, включая русский текст, и обозначает частичные/резервные результаты.
- Помощники запускаются по необходимости. Native vision обходит помощник для текстовых моделей; OCR работает коротким процессом, vision-процесс выгружается после 15 секунд простоя.
- Ограничены размер изображения, объём результата и параллельность. Vision-помощник остаётся CPU-only, с двумя потоками и одним выполняемым запросом; постоянно загруженная модель не добавлена.

### Проверка результатов и восстановление агента

- Усилены проверки завершения и готовности результата для примеров документации, путей и подтверждений проверок. Текст `exit` в выводе инструмента не считается реальным кодом завершения процесса.
- Улучшены инструкции по воспроизведению ошибок, сохранению существующих контрактов и отчёту о проверенном отсутствии дефекта без ненужных правок.
- Добавлены проверки и подсказки для отсутствующих файлов и выхода через symlink/junction при соответствующих изменениях обработки путей запроса. Это эвристики рабочего процесса, а не универсальное доказательство безопасности.
- Отдельный `node --test` распознаётся как проверка; уточнены инструкции для изоляции Node-тестов в песочнице.
- Тестовые команды по умолчанию ограничены 120 секундами, если явно не увеличен timeout; в изолированных benchmark остаётся 60 секунд.
- Усилена изоляция команд и путей benchmark, обновлены recovery, checkpoint, verification ledger и регрессионные фикстуры.
- Улучшен live-коллектор конечных состояний и ошибок. Новый полный сравнительный прогон моделей в этот релиз не входит.

### Поиск, песочница и производительность

- Ускорены обновление метаданных индекса и ограниченно-параллельный буквальный поиск без постоянного shell и межзапросного кеша разрешения путей.
- Сокращено холодное чтение индекса, в том числе в Electron; исправлено закрытие потоков при завершении и отмене.
- Ограничено чтение файлов, выросших после проверки размера. При внутреннем дедлайне поиск явно сообщает о частичном покрытии.
- Исправлены Windows path-glob через закреплённый патч Pi SDK.
- Исправлена инвалидация кеша песочницы Windows при изменениях разрешений и внешних hardlink; отмена ограничена своей операцией.
- Добавлены детерминированные проверки инструментов, кеша, отмены, границ и жизненного цикла Electron, а также переиспользуемые скрипты измерений.

Выбранные локальные замеры разработки на Windows:

| Сценарий                                         |             До → после | Сокращение |
| ------------------------------------------------ | ---------------------: | ---------: |
| Обновление прогретого индекса, 4 000 файлов, p50 |     805.30 → 322.52 мс |      60.0% |
| Поиск без совпадений, 4 000 файлов, p50          | 3 933.87 → 1 393.02 мс |      64.6% |
| Холодный индекс, Node, медиана                   | 2 751.65 → 1 257.26 мс |      54.3% |
| Холодный индекс, Electron, медиана               | 2 072.85 → 1 098.23 мс |      47.0% |

Прогретые сценарии: пять прогревочных и 30 измеряемых вызовов на вариант; холодные — пять независимых процессов, кеш ОС не очищался. Холодные сравнения начинаются с уже оптимизированной ревизии, микротест индекса Electron выполняется без BrowserWindow. Проценты не складываются и не обещают такое же ускорение полного ответа. Методика и небольшое историческое сравнение с OpenCode на одной модели приведены в [English README](../README.md#benchmarks) и [русском README](../README.ru.md#benchmarks).

### Документация и сопровождение

- Переработан английский README и добавлен русский: переключение языка, загрузки форка, возможности, установка, разрешения и замеры с ограничениями. Авторство upstream и лицензия MIT сохранены.
- Обновлены инструкции проверок агента/десктопа, live-фикстуры и storage helpers; изолированные тестовые процессы и доказательства отделены от пользовательской истории.
- Исправлены оставшиеся 11 lint-ошибок без ослабления правил; существующие файлы приведены к закреплённому Prettier.
- Версии продукта синхронизированы на 1.1.0.
- Проверка инструкций установки обновлена для двух README и Windows-загрузок форка. Проверка зависимостей пакета теперь учитывает явные security pins workspace; регрессионные тесты сохраняют отказ для посторонних и неожиданных версий.

### Совместимость и ограничения

- Нативная история Pi остаётся источником истины. Удаление сообщения не отменяет выполненные команды и не стирает физически все копии истории.
- Windows OCR зависит от установленных языков распознавания и может путать похожие символы; понимание изображения не гарантируется. Ресурсы помощника могут скачиваться при первом использовании.
- Наследование image input требует совпадающей конфигурации модели/провайдера; поддержка не включается всем моделям со словом DeepSeek в названии.
- Широкий поиск по 20 000 файлов может быть частичным; для восстановления нужно сузить область или использовать grep.
- Сравнения README — собственные замеры разработки, а не независимый рейтинг, расчёт стоимости или гарантия для других моделей. Автоматический learner и дополнительная постоянно загруженная модель не добавлены.
- Общая проверка репозитория на этом Windows-хосте не полностью зелёная: существующий offline integration test примера PR Review использует POSIX-фикстуру `gh` и разделитель PATH и падает до проверки расширения. Это отдельное ограничение, не результат проверки приложения в работе. Также существующий тест гонки lease не уложился в фиксированное время старта при параллельном прогоне; весь драйвер прошёл при последовательном запуске файлов: 598 успешных тестов и два платформенных пропуска.

## Release validation / Проверка релиза

Windows x64, one Electron worker on the secondary display / один Electron worker на втором дисплее.

| Check / Проверка                                                                                                  | Result / Результат                                       |
| ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Driver, serial files / Драйвер, последовательные файлы                                                            | 598 pass, 2 platform skips                               |
| Desktop unit                                                                                                      | 548 pass, 3 skips                                        |
| Selected real Electron regressions / Выбранные регрессии в Electron                                               | 8 pass                                                   |
| Packaged app: startup, terminal, extension state / Упакованное приложение: запуск, терминал, состояние расширения | All three verified; extension check passed in foreground |
| Release helpers / Релизные helpers                                                                                | 32 pass                                                  |
| Final test-entrypoint and media guards / Финальные проверки точек запуска тестов и медиа                          | 12 pass                                                  |
| Packaged dependency graph, imports, models and x64 PE / Граф зависимостей, импорты, модели и x64 PE               | Pass                                                     |
| Installer and portable archive integrity / Целостность installer и portable                                       | Pass                                                     |

The packaged extension counter check failed in background mode and passed unchanged in a foreground rerun. The earlier failed run is retained; this is not a claim that every run was green. The repository-wide check limitation is described above. Linux packages and a fresh full model comparison were not verified in this Windows release run.

Проверка счётчика расширения в пакете упала в фоновом режиме и прошла без изменений при повторе с видимым окном. Первый неуспешный прогон сохранён; все прогоны не объявляются зелёными. Ограничение общей проверки репозитория описано выше. Linux-пакеты и новое полное сравнение моделей в этом Windows-прогоне не проверялись.
