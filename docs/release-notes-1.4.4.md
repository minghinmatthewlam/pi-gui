# pi-gui 1.4.4

[English](#english) · [Русский](#русский)

## English

pi-gui 1.4.4 is a reliability and polish release. Links in chat now have a context
menu, MCP tools come back after a resumed session without a manual `/reload`,
in-app updates still land on the latest version when a skipped release's incremental
download fails, a leaked `codemode` block no longer ends a reply, and copy
confirmations speak your UI language.

### Links in chat

- **Context menu for file, folder and web links.** Right-click a file or folder link in
  a reply to copy it or reveal it in Explorer. Web links can be copied or opened, mail
  links can be copied. The same menu opens from the keyboard with `Shift+F10` or the
  ContextMenu key, and item labels are aligned with the file menu.
- **Honest errors.** A failed "Show in Explorer" or "Open link" now shows the matching
  localized error instead of the wrong "Could not copy" text, and revealing a folder
  reports a real failure instead of silently doing nothing.
- **`mailto:` links** offer only "Copy link", since the app deliberately opens only
  web (http/https) addresses externally.

### MCP recovery

- **MCP tools survive a resumed session.** If a chat is resumed while its MCP server is
  unreachable (for example Unity is not running yet), the server used to stay in a
  `failed` state until a manual `/reload` and `tool_search` found nothing. Failed or
  disconnected servers are now retried before every agent run and whenever `tool_search`
  or `codemode` is used, so tools appear again without a reload.
- This ships through the existing `@earendil-works/pi-coding-agent` patch (lockfile hash
  updated); no new always-loaded tools or models were added.

### In-app updates

- **Skipped releases still land on the latest build.** An app installed on 1.4.1 that is
  offered 1.4.3 no longer stops on an error if the incremental (differential) download
  fails — it retries once as a plain full download of the same update. The full-download
  mode resets on the next available update.

### Agent runtime

- **A leaked `codemode` block no longer ends the turn.** When a model writes a codemode
  call as plain text (`<codemode>…</invoke>`) instead of a structured tool call, the raw
  source is removed from the reply before it is saved, and the run continues with a
  hidden nudge asking for a proper tool call (at most two recoveries per turn). Code
  examples inside fenced blocks, real tool calls and non-`stop` outcomes are untouched.
- **Localized copy confirmations.** Copy toasts for code blocks, diffs, Mermaid, previews,
  charts, selected text, thread id, the file editor and the image viewer use the locale
  catalogs instead of hardcoded English.

### Also

- One-off error-card screenshots taken next to the desktop specs are ignored by Git.

### Good to know

- Chat history still lives in Pi's native session files. Existing chats and settings open
  as before.
- Current build: Pi SDK 1.4.0, Electron 37.10.3, CLI on Node 24.

### Verification

- `pnpm check` passed: formatting, lint (`--max-warnings 0`), architecture guards,
  typecheck, and the baseline suite (602 tests passed, 3 skipped).
- `pnpm test:release-helpers` (32 passed), `pnpm verify:release-config` and
  `pnpm verify:release-version` (valid for 1.4.4).
- `pnpm --filter @pi-gui/pi-sdk-driver test`: 938 tests, 936 passed, 2 skipped.
- Targeted core specs for changed surfaces (link menu, external links, interaction
  motion, app update button, workspace file lines, message markdown, message actions):
  16 passed.
- Packaged build: `package:win:dir` succeeded; the packaged `app.asar` contains version
  1.4.4 and the MCP retry patch; `packaged-smoke` and `packaged-terminal` passed.
- Perf scroll profile: 3 passed. `test:perf:parallel-children` passed after the
  benchmark's fixture lifts Settings → Subagents `maxParallel` to its child count
  (capped at the product limit of 8); the default limit is still 1.
- Not repeated for this patch release: the full Electron core suite (a 30-minute run
  reached ~120 of 207 specs; the failures seen there are pre-existing host issues such as
  `delete-chat.spec.ts`, `agent-regressions.spec.ts`, `extension-custom-messages.spec.ts`,
  `workspace-files.spec.ts`, `transcript-annotations.spec.ts`, none in the 1.4.4 diff) and
  live-provider runs.

## Русский

pi-gui 1.4.4 — релиз надёжности и мелких улучшений. У ссылок в чате появилось контекстное
меню, MCP-инструменты возвращаются после возобновления сессии без ручного `/reload`,
встроенное обновление доводит до последней версии даже при сбое инкрементальной загрузки
пропущенного релиза, утёкший блок `codemode` больше не обрывает ответ, а подтверждения
копирования говорят на языке интерфейса.

### Ссылки в чате

- **Контекстное меню для ссылок на файлы, папки и веб-страницы.** Правый клик по ссылке
  на файл или папку в ответе — «Копировать» или «Показать в проводнике». Веб-ссылки можно
  скопировать или открыть, mail-ссылки — скопировать. Меню открывается и с клавиатуры:
  `Shift+F10` или клавиша ContextMenu; подписи выровнены как в файловом меню.
- **Честные ошибки.** Неудачное «Показать в проводнике» или «Открыть ссылку» показывает
  нужную локализованную ошибку вместо неверного «Не удалось скопировать», а показ папки
  сообщает о реальной ошибке, а не делает вид, что всё прошло.
- **Ссылки `mailto:`** предлагают только «Копировать ссылку» — приложение осознанно
  открывает во внешнем браузере только веб-адреса (http/https).

### Восстановление MCP

- **MCP-инструменты переживают возобновление сессии.** Если чат возобновили, пока
  MCP-сервер недоступен (например, Unity ещё не запущен), сервер оставался в состоянии
  `failed` до ручного `/reload`, а `tool_search` ничего не находил. Теперь серверы в
  состоянии `failed`/`disconnected` переподключаются перед каждым запуском агента и при
  вызове `tool_search` или `codemode`, поэтому инструменты снова появляются без перезагрузки.
- Работает через существующий патч `@earendil-works/pi-coding-agent` (хеш в lockfile
  обновлён); новые постоянно загружаемые инструменты и модели не добавлялись.

### Встроенные обновления

- **Пропущенные релизы всё равно приводят на последнюю сборку.** Приложение на 1.4.1,
  которому предложена 1.4.3, больше не останавливается на ошибке, если инкрементальная
  (differential) загрузка не удалась — оно один раз повторяет её как обычную полную
  загрузку того же обновления. Режим полной загрузки сбрасывается при следующем
  доступном обновлении.

### Агентский рантайм

- **Утёкший блок `codemode` больше не завершает ход.** Если модель пишет вызов codemode
  обычным текстом (`<codemode>…</invoke>`) вместо структурированного вызова инструмента,
  исходный код вырезается из ответа до сохранения, а ход продолжается скрытой подсказкой
  вызвать инструмент правильно (не более двух восстановлений за ход). Примеры в fenced-блоках,
  настоящие вызовы инструментов и исходы, отличные от `stop`, не затрагиваются.
- **Локализованные подтверждения копирования.** Тост-подтверждения для блоков кода, diff,
  Mermaid, превью, графиков, выделенного текста, ID треда, редактора файла и просмотра
  изображения используют каталоги локалей вместо зашитого английского.

### Также

- Разовые скриншоты карточек ошибок рядом с desktop-спеками теперь игнорируются Git.

### Полезно знать

- История чатов по-прежнему хранится в родных файлах сессий Pi. Старые чаты и настройки
  открываются как раньше.
- Текущая сборка: Pi SDK 1.4.0, Electron 37.10.3, CLI на Node 24.

### Проверка

- `pnpm check` прошёл: форматирование, lint (`--max-warnings 0`), архитектурные guard'ы,
  typecheck и базовый набор (602 теста прошло, 3 пропущено).
- `pnpm test:release-helpers` (32 прошло), `pnpm verify:release-config` и
  `pnpm verify:release-version` (валидно для 1.4.4).
- `pnpm --filter @pi-gui/pi-sdk-driver test`: 938 тестов, 936 прошло, 2 пропущено.
- Точечные core-спеки затронутых поверхностей (меню ссылок, внешние ссылки, анимации
  взаимодействия, кнопка обновления, строки файлов, markdown, действия сообщений):
  16 прошло.
- Упакованная сборка: `package:win:dir` собрался; в `app.asar` есть версия 1.4.4 и
  MCP-патч; `packaged-smoke` и `packaged-terminal` прошли.
- Perf-профиль прокрутки: 3 прошло. `test:perf:parallel-children` прошёл: фикстура
  бенчмарка поднимает `maxParallel` из «Settings → Subagents» до числа детей (не выше
  продуктового максимума 8); лимит по умолчанию остался 1.
- Для этого патч-релиза не повторялись: полный Electron core-suite (за 30 минут прогон
  дошёл до ~120 из 207 спеков; падения там — известные проблемы хоста, например
  `delete-chat.spec.ts`, `agent-regressions.spec.ts`, `extension-custom-messages.spec.ts`,
  `workspace-files.spec.ts`, `transcript-annotations.spec.ts`, ни одно не входит в diff
  1.4.4) и прогоны с реальным провайдером.
