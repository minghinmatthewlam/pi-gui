# pi-gui 1.4.4

[English](#english) · [Русский](#русский)

## English

pi-gui 1.4.4 is a reliability release: links in chat get a proper context menu,
MCP tools come back after a session is resumed, in-app updates recover from a failed
incremental download, and a leaked `codemode` block no longer ends the conversation.

### Links in chat

- **Context menu for file, folder and web links.** Right-click a file or folder link in
  a reply to copy it or reveal it in Explorer; web and mail links offer copy (and web
  links also open the page). The menu is also reachable from the keyboard with
  `Shift+F10` or the ContextMenu key, and labels are aligned with the file menu.
- **Honest failures.** A failed reveal or open shows the localized error instead of the
  wrong "Could not copy" text; directory reveal reports `shell.openPath` errors instead
  of silently succeeding.

### MCP recovery

- **MCP tools survive resume.** If a chat is resumed while its MCP server is
  unreachable (for example Unity is not running yet), the server used to stay in a
  `failed` state until a manual `/reload`, and `tool_search` found nothing. Failed or
  disconnected servers are now retried before an agent run and when `tool_search` or
  `codemode` runs, so tools appear without a reload.
- Ships through the existing `@earendil-works/pi-coding-agent` patch; the lockfile hash
  is updated.

### In-app updates

- **Skipped releases land on the latest build.** An installed 1.4.1 asked for 1.4.3
  now retries a failed incremental (differential) download once as a plain full
  download of the same update instead of stopping at an error state. The full-download
  flag resets on the next `update-available`.

### Agent runtime

- **Leaked `codemode` markup no longer ends a turn.** When a model writes a codemode
  call as plain text (`<codemode>…</invoke>`) instead of a structured tool call, the raw
  source is stripped from the reply before it is saved, and the run continues with a
  hidden nudge asking for a proper tool call (bounded to two recoveries per turn).
  Fenced code examples, real tool calls and non-`stop` outcomes are left untouched.
- **Localized copy toasts.** Copy confirmations for code blocks, diffs, Mermaid,
  previews, charts, text selection, thread id, the file editor and the image viewer
  use the locale catalogs instead of hardcoded English.

### Good to know

- Chat history stays in Pi's native session files. Existing chats and settings open as
  before.
- Current build: Pi SDK 1.4.0, Electron 37.10.3, CLI on Node 24.

### Before release

`pnpm typecheck`, `pnpm --filter @pi-gui/pi-sdk-driver test` and the targeted unit and
core specs for the changed surfaces passed (update skipped-release retry, leaked
codemode recovery, link context menu, i18n). The full Electron suite, packaged smoke
and live-provider runs were not repeated for this patch release; known host-specific
failures (`workspace-files.spec.ts`, `transcript-annotations.spec.ts`) reproduce on the
previous release as well.

## Русский

pi-gui 1.4.4 — релиз надёжности: у ссылок в чате появилось контекстное меню, MCP-инструменты
возвращаются после возобновления сессии, встроенное обновление восстанавливается после
неудачной инкрементальной загрузки, а утёкший блок `codemode` больше не завершает диалог.

### Ссылки в чате

- **Контекстное меню для ссылок на файлы, папки и веб-страницы.** Правый клик по ссылке на
  файл или папку в ответе позволяет скопировать её или показать в проводнике; для веб- и
  mail-ссылок доступно копирование (а веб-ссылки ещё и открываются). Меню открывается и с
  клавиатуры: `Shift+F10` или клавиша ContextMenu; подписи выровнены как в файловом меню.
- **Честные ошибки.** Неудачное «Показать в проводнике» или «Открыть» показывает
  локализованную ошибку вместо неверного «Не удалось скопировать»; показ папки сообщает об
  ошибке `shell.openPath`, а не делает вид, что всё прошло.

### Восстановление MCP

- **MCP-инструменты переживают возобновление.** Если чат возобновили, пока MCP-сервер
  недоступен (например, Unity ещё не запущен), сервер оставался в состоянии `failed` до
  ручного `/reload`, а `tool_search` ничего не находил. Теперь серверы в состоянии
  `failed`/`disconnected` переподключаются перед запуском агента и при вызове `tool_search`
  или `codemode`, поэтому инструменты появляются без перезагрузки.
- Работает через существующий патч `@earendil-works/pi-coding-agent`; хеш в lockfile
  обновлён.

### Встроенные обновления

- **Пропущенные релизы приводят на последнюю сборку.** Установленная 1.4.1, которой
  предложена 1.4.3, при сбое инкрементальной (differential) загрузки один раз повторяет её
  как обычную полную загрузку того же обновления, а не остаётся с ошибкой. Флаг полной
  загрузки сбрасывается при следующем `update-available`.

### Агентский рантайм

- **Утёкшая разметка `codemode` больше не завершает ход.** Если модель пишет вызов codemode
  обычным текстом (`<codemode>…</invoke>`) вместо структурированного вызова инструмента,
  исходный код вырезается из ответа до сохранения, а ход продолжается скрытой подсказкой
  вызвать инструмент правильно (не более двух восстановлений за ход). Примеры в fenced-блоках,
  настоящие вызовы инструментов и исходы, отличные от `stop`, не затрагиваются.
- **Локализованные тосты копирования.** Подтверждения копирования для блоков кода, diff,
  Mermaid, превью, графиков, выделенного текста, ID треда, редактора файла и просмотра
  изображения используют каталоги локалей вместо зашитого английского.

### Полезно знать

- История чатов по-прежнему хранится в родных файлах сессий Pi. Старые чаты и настройки
  открываются как раньше.
- Текущая сборка: Pi SDK 1.4.0, Electron 37.10.3, CLI на Node 24.

### Перед выпуском

`pnpm typecheck`, `pnpm --filter @pi-gui/pi-sdk-driver test` и точечные unit/core-спеки
затронутых поверхностей (повтор полной загрузки при пропущенном релизе, восстановление после
утёкшего codemode, меню ссылок, i18n) прошли. Полный набор Electron-сценариев, smoke
упакованной сборки и проверки с реальным провайдером для этого патч-релиза не повторялись;
известные падения на этом хосте (`workspace-files.spec.ts`, `transcript-annotations.spec.ts`)
воспроизводятся и на предыдущем релизе.
