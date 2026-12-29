# pi-gui 1.4.0

[English](#english) · [Русский](#русский)

## English

pi-gui 1.4.0 makes everyday work with the agent calmer and more predictable: you can
write while it is busy, see what happened after a question or an error, ask about
pictures even with a text-only model, and get answers with diagrams, diffs, media and
tables. It also adds clearer controls for helpers, skills and tools.

### While the agent is working

- **Write without a queue.** If the agent is still working, pressing <kbd>Enter</kbd>
  or Send now passes your message straight to it as a steering note. The separate
  queued-messages panel is gone, so there is no second list to manage.
- **Useful next-step hints.** After a reply, PIGUI can offer a short next message in the
  input field. The hint suggests one concrete action and how to check it. Press
  <kbd>Tab</kbd> to accept it, <kbd>Esc</kbd> to hide it, or just start typing. Hints
  never send on their own and can be turned off in **Settings → General → Composer
  suggestions**. Each hint uses one small extra model request containing only a short,
  redacted summary of the latest turn.
- **Questions stay in the chat.** After you choose an answer, the question card becomes
  a quiet **«Выбрано: <answer>»** line and remains there after reopening the chat. While
  a question is waiting for your answer, the agent pauses its work instead of running
  other tools.
- **Quieter errors.** Errors in the chat are now one short title with an icon. There is
  no big box, border, background or “Details” button; the text is muted with a slight
  red hint, while red is reserved for the icon.
- **Simpler composer.** Model and thinking effort now sit together in one control, with
  a draggable effort slider and a cleaner layout.

### In the conversation

- Answers can show diagrams that fit the message width, highlighted code changes,
  workspace images, audio and video players, safe HTML/SVG previews, charts and tables
  made from CSV/TSV/JSON files. Tables can be searched and sorted. Empty duplicate
  link blocks under replies are gone.
- The Browser panel opens by itself when the agent starts using the browser.

### Pictures even without a vision model

- **Local image help.** Text-only models can now work with pictures. When you attach an
  image, or the agent opens one from the workspace, PIGUI reads it locally on your PC
  and gives the model a short description. Your original image stays unchanged in the
  chat history.
- **Ask about one small detail.** Need the exact text on a label, a model name, an
  error code or the color of a button? PIGUI zooms into the right part of the picture
  and re-reads the relevant line. Small print can still be misread, and the helper only
  looks at the image you supplied.
- **Switching models is safer.** If a model stops supporting images, PIGUI notices
  immediately instead of failing the next message. If you switch to a model with a
  smaller context window, overly long history is shortened before sending so the turn
  does not break.

### Helpers, skills and tools

- **Fewer ritual checks.** Regular tasks no longer require filling in a checklist;
  checklists remain for `/goal` or when you ask for them. After a failed check the agent
  reuses that result instead of running everything again, and it better understands
  Windows command failures and Russian wording. If an edit fails, the next attempt
  points at the part that actually failed.
- **Settings → Subagents.** Choose which model helps with a subtask, how hard it should
  think, and how many helper tasks may run at once (1–8).
- **Skills, sets and MCP tools.** Group skills into sets and choose whether a set or a
  skill is shown in the model’s hints, loaded only when needed, or kept as a command
  only. For an MCP server or an individual tool, choose how it is exposed or hide it;
  Settings shows an estimate of how much prompt space it uses.
- **For game projects.** New starter guidance and templates cover Unity and web games
  on Three.js, including free asset catalogs, asset budgets and quality checks.

### Faster and steadier desktop

- Long chats update and scroll more smoothly, search no longer slows the whole window,
  and terminal/syntax features load when needed instead of at startup.
- Scheduled tasks keep their state across restarts, session renames stay in sync, and
  stalled LM Studio streams time out cleanly instead of hanging.

### Good to know

- Chat history stays in Pi’s native session files. Existing chats, settings and saved
  goals open as before; answer records are stored in the same chat entry.
- Next-step hints make one small extra model request after suitable replies. Turn them
  off in **Settings → General → Composer suggestions** if you prefer.
- Local image recognition runs on your CPU and may take a few seconds on a detailed
  screenshot. It is a reading aid, not a guarantee of perfect OCR.
- Current build: Pi SDK 1.4.0, Electron 37.10.3, CLI on Node 24.

### Before release

Basic checks, driver and desktop tests, the main Electron flows (hints, steering,
questions, pause and cards) and packaged Windows smoke/terminal checks passed. The
release workflow builds the final installers with default settings. The full 200+ spec
Electron suite, a live provider pass and performance runs were not repeated locally
for this release.

## Русский

pi-gui 1.4.0 делает ежедневную работу с агентом спокойнее и понятнее: можно писать,
пока он ещё отвечает, видеть, что осталось после вопроса или ошибки, спрашивать о
картинках даже у текстовой модели и получать ответы со схемами, изменениями кода,
медиа и таблицами. А ещё появились более понятные настройки помощников, навыков и
инструментов.

### Пока агент работает

- **Пишите без очереди.** Если агент ещё работает, <kbd>Enter</kbd> или кнопка
  отправки сразу передаёт сообщение как уточнение. Отдельная панель очереди удалена —
  больше не нужно следить за вторым списком сообщений.
- **Полезная подсказка следующего шага.** После ответа PIGUI может предложить в поле
  ввода короткую следующую фразу: конкретное действие и способ проверить результат.
  <kbd>Tab</kbd> принимает подсказку, <kbd>Esc</kbd> скрывает, а если начать печатать,
  она исчезнет сама. Подсказки ничего не отправляют без вас и отключаются в
  **Settings → General → Composer suggestions**. Каждая подсказка — один небольшой
  дополнительный запрос к модели, в который попадает только краткая сводка последнего
  хода без секретов.
- **Вопросы остаются в чате.** После выбора варианта карточка вопроса превращается в
  спокойную строку **«Выбрано: <ответ>»** и сохраняется после повторного открытия чата.
  Пока вопрос ждёт ответа, агент приостанавливает работу и не запускает другие
  инструменты.
- **Ошибки стали тише.** Ошибка в чате — это короткая строка с иконкой и заголовком, без
  большой плашки, рамки, фона и кнопки «Подробнее». Текст приглушённый с лёгким красным
  оттенком, а красный остаётся только у иконки.
- **Проще поле ввода.** Модель и уровень размышлений теперь рядом в одном элементе,
  уровень можно плавно менять ползунком.

### В переписке

- В ответах могут показываться схемы по ширине сообщения, изменения кода с подсветкой,
  картинки из проекта, аудио и видео, безопасные HTML/SVG-превью, графики и таблицы из
  CSV/TSV/JSON. Таблицы можно искать и сортировать. Лишние повторяющиеся блоки ссылок
  под ответами убраны.
- Панель браузера открывается сама, когда агент начинает им пользоваться.

### Картинки даже без зрения у модели

- **Локальная помощь с изображениями.** Текстовые модели теперь тоже могут работать с
  картинками. Когда вы прикрепляете изображение или агент открывает его из проекта,
  PIGUI распознаёт картинку локально на вашем компьютере и передаёт модели короткое
  описание. Оригинал остаётся в истории чата без изменений.
- **Можно уточнить мелкую деталь.** Нужен точный текст на кнопке, название модели, код
  ошибки или цвет элемента? PIGUI увеличивает нужный участок картинки и перечитывает
  подходящую строку. Мелкий текст всё ещё может распознаваться с ошибкой, а помощник
  видит только то изображение, которое вы дали.
- **Смена модели безопаснее.** Если модель перестала поддерживать картинки, PIGUI сразу
  это учитывает и следующее сообщение не падает. При переходе на модель с меньшим
  контекстом слишком длинная история заранее сокращается, чтобы ответ не сорвался.

### Помощники, навыки и инструменты

- **Меньше лишней отчётности.** Для обычных задач больше не нужно заполнять чек-лист —
  он остался для `/goal` и явных просьб. После неудачной проверки агент использует её
  результат вместо повторного запуска всего подряд, лучше понимает ошибки команд
  Windows и русские формулировки. Если правка не удалась, следующая попытка точнее
  указывает на проблемное место.
- **Settings → Subagents.** Можно выбрать модель для подзадач, глубину её размышлений и
  сколько помощников запускать одновременно (1–8).
- **Навыки, наборы и MCP-инструменты.** Навыки можно объединять в наборы и выбирать,
  показывать ли их модели, загружать только по необходимости или оставить командой.
  Для MCP-сервера или отдельного инструмента можно выбрать способ подключения или
  скрыть его; Settings показывает примерный объём места в подсказке.
- **Для игровых проектов.** Добавлены стартовые рекомендации и шаблоны для Unity и
  веб-игр на Three.js, включая каталоги бесплатных ассетов, бюджеты и проверки качества.

### Быстрее и стабильнее

- Длинные чаты плавнее обновляются и прокручиваются, поиск больше не тормозит всё окно,
  а терминал и подсветка кода подключаются по мере необходимости.
- Запланированные задачи сохраняют состояние после перезапуска, переименования чатов не
  расходятся, а зависшие потоки LM Studio завершаются по таймауту, а не висят.

### Полезно знать

- История чатов по-прежнему хранится в родных файлах сессий Pi. Старые чаты, настройки и
  сохранённые цели открываются как раньше; отметка об ответе хранится в той же записи
  чата.
- Подсказки следующего шага делают один небольшой дополнительный запрос к модели после
  подходящего ответа. Их можно выключить в **Settings → General → Composer
  suggestions**.
- Локальное распознавание картинок работает на процессоре и на подробном скриншоте
  может занять несколько секунд. Это помощник для чтения, а не гарантия идеального OCR.
- Текущая сборка: Pi SDK 1.4.0, Electron 37.10.3, CLI на Node 24.

### Перед выпуском

Базовые проверки, тесты драйвера и десктопа, основные сценарии в Electron (подсказки,
отправка во время работы, вопросы, пауза и карточки), а также smoke и терминал
упакованной Windows-сборки прошли. Финальные установщики релизный workflow собирает с
обычными настройками. Полный набор из 200+ Electron-сценариев, проверка с реальным
провайдером и замеры производительности локально для этого релиза не повторялись.
