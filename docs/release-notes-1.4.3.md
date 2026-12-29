# pi-gui 1.4.3

[English](#english) · [Русский](#русский)

## English

pi-gui 1.4.3 is a Computer Use release: the agent works in background windows
without stealing focus or the pointer, can batch sequential input into one model
round-trip, and observes windows as compact text by default.

### Computer Use

- **Background input by default.** Agent actions go to the selected window through
  window messages and UI Automation without focusing it or moving the system pointer,
  so you can keep working in another window. Explicit `input_mode: "system"` keeps the
  real pointer and keyboard for applications that ignore background input.
- **Batched input.** `action: "batch"` runs up to 8 sequential steps (click, drag,
  type, key, scroll) in one tool call and one model round-trip; every step is validated
  against the captured frame before the first input, significant steps still request
  approval, and only the final frame and element delta are returned.
- **Text-first observations.** `start`, `observe`, `verify` and `finish` return compact
  accessibility elements (up to 30, bounded labels and values) without a screenshot;
  request an image with `include_image: true`, optionally limited by `crop` and
  `max_edge`. Action results carry only changed and removed elements, and text-only
  models call the local vision helper only when an image is requested.
- **Long-lived native helper.** One helper process per session replaces a spawn per
  request; phase and provider timings can be logged with `PI_GUI_COMPUTER_USE_TIMING=1`.

### Good to know

- Chat history stays in Pi’s native session files. Existing chats and settings open as
  before.
- Current build: Pi SDK 1.4.0, Electron 37.10.3, CLI on Node 24.

### Before release

The shared baseline (`pnpm check`), driver and desktop unit suites, targeted Electron
flows (browser scope, home scroll, large paste, diagnostics, `ask_user` pause) and
Windows packaged smoke/terminal checks passed. The full Electron suite and live-provider
runs were not repeated for this patch release.

The Computer Use changes additionally passed the unit and native helper suites, targeted
Electron core scenarios (including an inactive/window-background run), and a live-provider
latency run; the Windows package includes the native computer-use helper.

## Русский

pi-gui 1.4.3 — выпуск, посвящённый Computer Use: агент работает с фоновыми окнами,
не перехватывая фокус и курсор, может объединять последовательный ввод в один
round-trip модели и по умолчанию наблюдает окна компактным текстом.

### Computer Use

- **Фоновый ввод по умолчанию.** Действия агента уходят выбранному окну через оконные
  сообщения и UI Automation, не активируя его и не двигая системный курсор — можно
  продолжать работать в другом окне. Явный `input_mode: "system"` оставляет реальные
  мышь и клавиатуру для приложений, игнорирующих фоновый ввод.
- **Пакетный ввод.** `action: "batch"` выполняет до 8 последовательных шагов (клик,
  перетаскивание, текст, клавиша, колесо) за один вызов инструмента и один round-trip
  модели; каждый шаг проверяется по снятому кадру до первого ввода, значимые шаги
  по-прежнему запрашивают подтверждение, а возвращается только итоговый кадр и дельта
  элементов.
- **Текстовые наблюдения.** `start`, `observe`, `verify` и `finish` возвращают
  компактные элементы доступности (до 30, с ограниченными метками и значениями) без
  скриншота; картинка запрашивается через `include_image: true` и может быть
  ограничена `crop` и `max_edge`. Результаты действий содержат только изменённые и
  удалённые элементы, а текстовые модели обращаются к локальному vision-хелперу только
  при запросе изображения.
- **Долгоживущий нативный хелпер.** Один процесс хелпера на сессию вместо запуска на
  каждый запрос; метки фаз и провайдера включаются через
  `PI_GUI_COMPUTER_USE_TIMING=1`.

### Полезно знать

- История чатов по-прежнему хранится в родных файлах сессий Pi. Старые чаты и настройки
  открываются как раньше.
- Текущая сборка: Pi SDK 1.4.0, Electron 37.10.3, CLI на Node 24.

### Перед выпуском

Общая базовая проверка (`pnpm check`), unit-тесты драйвера и десктопа, точечные
Electron-сценарии (область браузера, скролл главной, большая вставка, диагностика,
пауза `ask_user`) и smoke/терминал упакованной Windows-сборки прошли. Полный набор
Electron-сценариев и проверки с реальным провайдером для этого патч-релиза не
повторялись.

Изменения Computer Use дополнительно прошли unit- и native-наборы хелпера, точечные
Electron core-сценарии (включая неактивное окно / фоновый ввод) и live-замер с реальным
провайдером; в Windows-пакет входит нативный хелпер computer-use.
