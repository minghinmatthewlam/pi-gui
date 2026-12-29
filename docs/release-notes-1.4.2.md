# pi-gui 1.4.2

[English](#english) · [Русский](#русский)

## English

pi-gui 1.4.2 is a reliability release: the agent handles long local sessions and
interrupted questions more gracefully, the desktop app fixes three visible glitches,
and Settings now shows how much context was saved.

### Agent reliability

- **Questions survive a steered reply.** When a chat was answering a question while
  the model was still streaming, the next `ask_user` could fail with a hidden stop.
  A user reply now always confirms the pending question — a second `ask_user` returns
  a short notice instead of an error, and other tools stay paused while the question
  is waiting.
- **Loops stop sooner.** Repeated directory listings of one folder, repeated identical
  successful results, and three identical assistant turns in a row are now blocked
  with a hint to move on. The exploration budget is no longer fully refilled by a
  single edit or checklist checkpoint: it is halved.
- **Local models see their reasoning controls.** Strata models get family fallback
  effort levels (NemoChonk, Glimmer, Qwen4), `reasoning: true`, and `off → none` on
  the wire; installed-model capabilities (context, vision, reasoning, output budget)
  are read from `/api/native` as well as `/v1/models`.
- **Old output keeps its meaning.** When older tool results are clipped, the notice
  now carries a short gist of the omitted region (headings and signatures for files,
  key lines for shell output) so the model stops re-reading the same document.
- **Saved context is measurable.** Settings → Diagnostics shows **Context saved**,
  aggregated from projection events, and `transcript_output` search returns a bounded
  snippet for saved shell output.

### Desktop

- **Browser opens only where it was asked.** If the agent uses the browser while you
  are viewing another chat, the Browser panel opens in the originating chat, not in
  the one on screen.
- **No stray scrollbar on the home screen.** The aurora wash is clipped at its widest
  animation frame.
- **Composer stays compact.** A large pasted draft with a next-step hint keeps the
  input and the hint within the normal height instead of stretching to the screen.

### Good to know

- Chat history stays in Pi’s native session files. Existing chats and settings open as
  before.
- Current build: Pi SDK 1.4.0, Electron 37.10.3, CLI on Node 24.

### Before release

The shared baseline (`pnpm check`), driver and desktop unit suites, targeted Electron
flows (browser scope, home scroll, large paste, diagnostics, `ask_user` pause) and
Windows packaged smoke/terminal checks passed. The full Electron suite and live-provider
runs were not repeated for this patch release.

## Русский

pi-gui 1.4.2 — надёжностный выпуск: агент устойчивее ведёт себя в долгих локальных
сессиях и с прерванными вопросами, в десктопе исправлены три заметных дефекта, а в
настройках видно, сколько контекста сэкономлено.

### Надёжность агента

- **Вопросы переживают ответ во время стрима.** Если пользователь отвечал на вопрос,
  пока модель ещё стримила, следующий `ask_user` мог упасть со скрытой остановкой.
  Теперь ответ пользователя всегда подтверждает ожидающий вопрос — повторный
  `ask_user` возвращает короткое уведомление вместо ошибки, а остальные инструменты
  остаются на паузе, пока вопрос ждёт ответа.
- **Циклы останавливаются раньше.** Повторные листинги одного каталога, одинаковые
  успешные результаты и три подряд одинаковых хода ассистента блокируются с подсказкой
  перейти к действию. Бюджет исследования больше не пополняется полностью одной правкой
  или чекпоинтом чек-листа — он делится пополам.
- **Локальные модели получают управление reasoning.** Для Strata-моделей заданы
  уровни усилий по семействам (NemoChonk, Glimmer, Qwen4), `reasoning: true` и
  `off → none` на проводе; возможности установленных моделей (контекст, vision,
  reasoning, выходной бюджет) читаются из `/api/native`, а не только из `/v1/models`.
- **Старые выводы сохраняют смысл.** При обрезке старых результатов в уведомлении
  остаётся краткая суть пропущенного фрагмента (заголовки и сигнатуры для файлов,
  ключевые строки для shell-вывода), поэтому модель перестаёт перечитывать один и тот
  же документ.
- **Сэкономленный контекст измерим.** Settings → Diagnostics показывает
  **Context saved** по событиям проекции, а поиск `transcript_output` возвращает
  ограниченный сниппет для сохранённого shell-вывода.

### Десктоп

- **Браузер открывается только там, где его попросили.** Если агент использует браузер,
  пока вы смотрите другой чат, панель Browser открывается в чате-источнике, а не в
  текущем на экране.
- **На главном экране больше нет лишнего скролла.** Aurora-подложка обрезается по
  границам на самом широком кадре анимации.
- **Композер остаётся компактным.** Большая вставка текста вместе с подсказкой
  следующего шага держит поле ввода и подсказку в обычной высоте и не растягивается
  на весь экран.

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
