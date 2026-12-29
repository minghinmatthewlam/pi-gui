# pi-gui 1.4.1

[English](#english) · [Русский](#русский)

## English

pi-gui 1.4.1 focuses on reliability and a calmer daily workflow: sending a message
while the agent is busy no longer trips over repeated keys, hints stay visible when
you need them, and the game-creation workflow checks real results instead of guessing.

### Writing while the agent works

- **Steering is steadier.** Press <kbd>Enter</kbd> or Send while the agent is running
  and your message goes straight to the current turn. Pressing <kbd>Enter</kbd> again
  on an empty field, or double-clicking Send, no longer stops the run by accident.
- **Nothing is lost on a hiccup.** If a steering message cannot start, its text and
  attachments come back to the input field. Stop removes a message that never started
  instead of leaving a phantom bubble, while messages that already started stay in the
  chat.
- **Drafts and attachments are protected.** A background message to another chat no
  longer clears what you typed there. Images pasted while a message is being sent, or
  after a failed send, remain in the composer.
- **Skills and templates steer too.** Slash skills and prompt templates sent during a
  run are delivered as steering messages instead of failing as “already streaming”.

### Hints and text

- **Hints stay visible.** The next-step hint remains while you type and appears when a
  background chat finishes after you return to it. It still never sends anything on its
  own.
- **Tidier wrapped code.** When Text Wrap is enabled, code blocks no longer have extra
  space above the first line.

### Simpler sidebar — scheduled tasks removed

The separate “Scheduled” feature is gone, along with its sidebar entry, editor, badge
and commands. Existing chats and settings open as before; previously configured
scheduled jobs no longer run.

### Game projects

- **A guided path from idea to result.** Unity and web (Three.js) game projects get a
  step-by-step workflow: starter templates, free asset selection, gameplay and UI
  contracts, real captures and checks before the agent can call the work finished.
- **Checks look at the real game.** Verification covers actual gameplay screenshots,
  held keys, flow states, interface and palette consistency, audio cues and fresh
  evidence after the last change. A bootstrap skeleton is no longer mistaken for a
  finished game.

### Good to know

- Chat history stays in Pi’s native session files. Existing chats and settings open as
  before.
- Next-step hints make one small extra model request after suitable replies. Turn them
  off in **Settings → General → Composer suggestions** if you prefer.
- Current build: Pi SDK 1.4.0, Electron 37.10.3, CLI on Node 24.

### Before release

The shared baseline (`pnpm check`), driver and desktop unit suites, targeted Electron
flows (steering, Stop, attachments, drafts, questions and game gates) and Windows
packaged smoke/terminal checks passed. The full 200+ Electron spec suite, a live
provider pass and performance runs were not repeated locally for this patch release.

## Русский

pi-gui 1.4.1 — обновление надёжности и спокойной повседневной работы: отправка
сообщения во время ответа агента больше не срабатывает от повторного нажатия, подсказки
остаются на месте, а сценарий создания игр проверяет реальный результат, а не догадки.

### Писать, пока агент работает

- **Отправка стала надёжнее.** <kbd>Enter</kbd> или кнопка отправки во время работы
  сразу передаёт сообщение в текущий ход. Повторный <kbd>Enter</kbd> на пустом поле
  или двойной клик по кнопке больше случайно не останавливает запуск.
- **При сбое ничего не теряется.** Если уточнение не удалось запустить, его текст и
  вложения возвращаются в поле ввода. Stop убирает сообщение, которое ещё не началось,
  и не оставляет пузырь-призрак; уже начавшиеся сообщения остаются в чате.
- **Черновики и вложения защищены.** Фоновое сообщение в другой чат больше не стирает
  набранный там текст. Картинки, вставленные во время отправки или после ошибки,
  остаются в поле ввода.
- **Skills и шаблоны тоже работают как уточнения.** Слэш-навыки и шаблоны подсказок,
  отправленные во время выполнения, доставляются как steer, а не падают с ошибкой
  «already streaming».

### Подсказки и текст

- **Подсказки не пропадают.** Подсказка следующего шага остаётся видимой, пока вы
  печатаете, и появляется при возвращении в фоновый чат, где завершился ход. Сама по
  себе она ничего не отправляет.
- **Аккуратные перенесённые блоки кода.** При включённом Text Wrap у кода больше нет
  лишнего отступа над первой строкой.

### Проще сайдбар — «По расписанию» убрано

Отдельная функция «По расписанию» удалена вместе с пунктом сайдбара, редактором,
бейджем и командами. Существующие чаты и настройки открываются как раньше; ранее
созданные задачи по расписанию больше не выполняются.

### Игровые проекты

- **Пошаговый путь от идеи до результата.** Для игр на Unity и веб-игр (Three.js)
  появился понятный сценарий: стартовые шаблоны, подбор бесплатных ассетов, договорённости
  по геймплею и интерфейсу, реальные снимки и проверки перед тем, как агент назовёт
  работу готовой.
- **Проверки смотрят на настоящую игру.** Учитываются реальные кадры игровых сцен,
  удержание клавиш, состояния сценария, согласованность интерфейса и палитры, звуковые
  подсказки и свежесть доказательств после последней правки. Стартовый каркас больше
  не принимается за готовую игру.

### Полезно знать

- История чатов по-прежнему хранится в родных файлах сессий Pi. Старые чаты и настройки
  открываются как раньше.
- Подсказки следующего шага делают один небольшой дополнительный запрос к модели после
  подходящего ответа. Их можно выключить в **Settings → General → Composer
  suggestions**.
- Текущая сборка: Pi SDK 1.4.0, Electron 37.10.3, CLI на Node 24.

### Перед выпуском

Общая базовая проверка (`pnpm check`), unit-тесты драйвера и десктопа, точечные
Electron-сценарии (отправка, Stop, вложения, черновики, вопросы и игровые проверки), а
также smoke и терминал упакованной Windows-сборки прошли. Полный набор из 200+
Electron-сценариев, проверка с реальным провайдером и замеры производительности
локально для этого патч-релиза не повторялись.
