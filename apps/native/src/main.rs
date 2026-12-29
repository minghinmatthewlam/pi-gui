mod history;
mod lmstudio;

use iced::widget::{button, column, container, pick_list, row, scrollable, text, text_input};
use iced::{Color, Element, Fill, Font, Subscription, Task, Theme};
use lmstudio::{Event, Model};
use reqwest::Client;
use std::{path::PathBuf, time::Duration};

#[derive(Clone, Debug)]
enum Action {
    Models(Result<Vec<Model>, String>),
    Refresh,
    Select(Model),
    Draft(String),
    Send,
    Stop,
    NewChat,
    OpenChat(usize),
    Project(String),
    ImportPath(String),
    ImportPi,
    ToggleWorkspace,
    Tick,
    Response(u64, Event),
}

struct App {
    client: Client,
    models: Vec<Model>,
    model: Option<Model>,
    history: Vec<lmstudio::Message>,
    chats: Vec<history::Chat>,
    active: Option<usize>,
    store: Option<PathBuf>,
    project: String,
    import_path: String,
    workspace_open: bool,
    pulse: u8,
    transition: u8,
    draft: String,
    reply: String,
    status: String,
    request_id: u64,
    run: Option<iced::task::Handle>,
}

impl App {
    fn new() -> (Self, Task<Action>) {
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(std::time::Duration::from_secs(5))
            .build()
            .expect("local HTTP client");
        let task = Task::perform(lmstudio::models(client.clone()), Action::Models);
        let mut status = "Подключение к LM Studio…".to_owned();
        let mut store = history::store_path();
        let chats = match store.as_deref().map(history::load).transpose() {
            Ok(chats) => chats.unwrap_or_default(),
            Err(error) => {
                status = format!("Хранилище не прочитано. Запись приостановлена. {error}");
                store = None;
                Vec::new()
            }
        };
        (
            Self {
                client,
                models: Vec::new(),
                model: None,
                history: Vec::new(),
                chats,
                active: None,
                store,
                project: String::new(),
                import_path: String::new(),
                workspace_open: false,
                pulse: 0,
                transition: 0,
                draft: String::new(),
                reply: String::new(),
                status,
                request_id: 0,
                run: None,
            },
            task,
        )
    }

    fn update(&mut self, action: Action) -> Task<Action> {
        match action {
            Action::Refresh => {
                return Task::perform(lmstudio::models(self.client.clone()), Action::Models);
            }
            Action::Models(Ok(models)) => {
                self.model = self
                    .model
                    .take()
                    .filter(|m| models.contains(m))
                    .or_else(|| {
                        models
                            .iter()
                            .find(|m| m.id.starts_with("swift-"))
                            .or_else(|| models.first())
                            .cloned()
                    });
                self.status = if models.is_empty() {
                    "LM Studio не вернула моделей"
                } else {
                    "LM Studio подключена"
                }
                .into();
                self.models = models;
            }
            Action::Models(Err(error)) => self.status = format!("LM Studio недоступна. {error}"),
            Action::Select(model) if self.run.is_none() => self.model = Some(model),
            Action::Draft(draft) => self.draft = draft,
            Action::Project(project) => self.project = project,
            Action::ImportPath(path) => self.import_path = path,
            Action::ToggleWorkspace => self.workspace_open = !self.workspace_open,
            Action::Tick => {
                self.pulse = (self.pulse + 1) % 24;
                self.transition = self.transition.saturating_sub(1);
            }
            Action::OpenChat(index) if self.run.is_none() => self.open_chat(index),
            Action::ImportPi if self.run.is_none() => {
                let path = PathBuf::from(self.import_path.trim().trim_matches('"'));
                match history::import(&path) {
                    Ok(chat) => {
                        let index = self
                            .chats
                            .iter()
                            .position(|entry| entry.source_id == chat.source_id)
                            .unwrap_or(self.chats.len());
                        if index == self.chats.len() {
                            self.chats.push(chat);
                        } else {
                            self.chats[index] = chat;
                        }
                        self.open_chat(index);
                        self.save_chats();
                    }
                    Err(error) => self.status = format!("Не удалось импортировать сессию. {error}"),
                }
            }
            Action::Send if self.can_send() => {
                if self.active.is_none()
                    && !self.project.trim().is_empty()
                    && !PathBuf::from(self.project.trim()).is_dir()
                {
                    self.status = "Укажи существующую папку проекта.".into();
                    return Task::none();
                }
                let Some(model) = self.model.clone() else {
                    return Task::none();
                };
                self.history.push(lmstudio::Message {
                    role: "user".into(),
                    content: std::mem::take(&mut self.draft),
                });
                self.reply.clear();
                self.status = "Ожидание ответа…".into();
                self.persist_history();
                self.request_id += 1;
                let id = self.request_id;
                let (task, handle) = Task::run(
                    lmstudio::chat(self.client.clone(), model.id.clone(), self.history.clone()),
                    move |event| Action::Response(id, event),
                )
                .abortable();
                self.run = Some(handle);
                return task;
            }
            Action::Stop => {
                if let Some(handle) = self.run.take() {
                    handle.abort();
                    self.status = "Запрос остановлен".into();
                    self.finish_reply();
                }
            }
            Action::NewChat if self.run.is_none() => {
                self.active = None;
                self.transition = 3;
                self.history.clear();
                self.reply.clear();
                self.draft.clear();
                self.status = "Новый чат".into();
            }
            Action::Response(id, event) if id == self.request_id && self.run.is_some() => {
                match event {
                    Event::Text(text) => {
                        self.reply.push_str(&text);
                        self.status = "Модель отвечает…".into();
                        return iced::widget::operation::snap_to(
                            "conversation",
                            scrollable::RelativeOffset::END,
                        );
                    }
                    Event::Done => {
                        self.run = None;
                        self.status = "Ответ получен".into();
                        self.finish_reply();
                    }
                    Event::Failed(error) => {
                        self.run = None;
                        self.status = error;
                        self.finish_reply();
                    }
                }
            }
            _ => {}
        }
        Task::none()
    }

    fn open_chat(&mut self, index: usize) {
        let Some(chat) = self.chats.get(index) else {
            return;
        };
        self.active = Some(index);
        self.transition = 3;
        self.project = chat.project.to_string_lossy().into_owned();
        self.history.clone_from(&chat.history);
        self.reply.clear();
        self.draft.clear();
        self.status = if chat.imported {
            "Сессия Pi открыта для чтения"
        } else {
            "Чат открыт"
        }
        .into();
    }

    fn imported(&self) -> bool {
        self.active
            .and_then(|index| self.chats.get(index))
            .is_some_and(|chat| chat.imported)
    }

    fn can_send(&self) -> bool {
        self.run.is_none()
            && self.model.is_some()
            && !self.draft.trim().is_empty()
            && !self.imported()
    }

    fn finish_reply(&mut self) {
        if !self.reply.is_empty() {
            self.history.push(lmstudio::Message {
                role: "assistant".into(),
                content: std::mem::take(&mut self.reply),
            });
            self.persist_history();
        }
    }

    fn persist_history(&mut self) {
        if let Some(index) = self.active {
            self.chats[index].history.clone_from(&self.history);
        } else {
            self.active = Some(self.chats.len());
            self.chats.push(history::Chat {
                title: history::title(&self.history),
                project: PathBuf::from(self.project.trim()),
                history: self.history.clone(),
                ..history::Chat::default()
            });
        }
        self.save_chats();
    }

    fn save_chats(&mut self) {
        if let Some(path) = &self.store {
            if let Err(error) = history::save(path, &self.chats) {
                self.status = format!("Не удалось сохранить чат. {error}");
            }
        } else {
            self.status = "Запись отключена. Сессия доступна до закрытия окна.".into();
        }
    }

    fn subscription(&self) -> Subscription<Action> {
        if self.run.is_some() || self.transition > 0 {
            iced::time::every(Duration::from_millis(75)).map(|_| Action::Tick)
        } else {
            Subscription::none()
        }
    }

    fn view(&self) -> Element<'_, Action> {
        let mut thread = column![].spacing(16).width(Fill);
        let heading = self
            .active
            .and_then(|index| self.chats.get(index))
            .map_or("Новый чат", |chat| chat.title.as_str());
        let title_color =
            Color::from_rgb8(172 - 15 * self.transition, 187, 208 + 7 * self.transition);
        let thread_header = text(heading).size(23).color(title_color);
        if self.history.is_empty() {
            thread = thread.push(text("Выбери локальную модель и отправь сообщение."));
        }
        for message in &self.history {
            thread = thread.push(
                container(
                    column![
                        text(if message.role == "user" {
                            "Вы"
                        } else {
                            if message.role == "toolResult" {
                                "Инструмент Pi"
                            } else {
                                "Модель"
                            }
                        })
                        .size(13),
                        text(&message.content).size(16),
                    ]
                    .spacing(6),
                )
                .padding(14)
                .width(Fill)
                .style(container::rounded_box),
            );
        }
        if !self.reply.is_empty() {
            thread = thread.push(
                container(column![text("Модель").size(13), text(&self.reply)].spacing(6))
                    .padding(14)
                    .width(Fill)
                    .style(container::rounded_box),
            );
        }
        let mut recent = column![].spacing(3).width(Fill);
        for (index, chat) in self.chats.iter().enumerate().rev() {
            let project = chat
                .project
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("Локальные чаты");
            let icon = if chat.imported {
                "↙"
            } else if self.active == Some(index) {
                "◆"
            } else {
                "◇"
            };
            recent = recent.push(
                button(
                    column![
                        text(format!("{icon}  {}", chat.title)).size(14),
                        text(project).size(11),
                    ]
                    .spacing(3),
                )
                .width(Fill)
                .style(if self.active == Some(index) {
                    button::secondary
                } else {
                    button::text
                })
                .on_press_maybe(self.run.is_none().then_some(Action::OpenChat(index))),
            );
        }
        let sidebar = container(
            column![
                row![
                    text("◈").size(23).color(Color::from_rgb8(117, 222, 200)),
                    text("Pi GUI").size(23)
                ]
                .spacing(8),
                button("＋  Новый чат")
                    .width(Fill)
                    .on_press_maybe(self.run.is_none().then_some(Action::NewChat)),
                button("▤  Проект и импорт")
                    .style(button::text)
                    .on_press(Action::ToggleWorkspace),
                scrollable(recent).height(Fill),
                text("●  127.0.0.1:1235").font(Font::MONOSPACE).size(12),
            ]
            .spacing(12),
        )
        .padding(16)
        .width(247)
        .height(Fill)
        .style(container::rounded_box);

        let workspace = self.workspace_open.then(|| {
            container(
                column![
                    text("Проект для нового чата").size(13),
                    text_input("Путь к папке проекта", &self.project)
                        .on_input_maybe(
                            (self.active.is_none() && self.run.is_none())
                                .then_some(Action::Project)
                        )
                        .padding(8),
                    text("Импорт сессии Pi для чтения").size(13),
                    row![
                        text_input("Путь к файлу .jsonl", &self.import_path)
                            .on_input(Action::ImportPath)
                            .padding(8)
                            .width(Fill),
                        button("↙  Импорт").on_press_maybe(
                            (self.run.is_none() && !self.import_path.trim().is_empty())
                                .then_some(Action::ImportPi)
                        )
                    ]
                    .spacing(8),
                ]
                .spacing(7),
            )
            .padding(12)
            .width(Fill)
            .style(container::rounded_box)
        });

        let activity = if self.run.is_some() {
            let alpha = 0.42
                + 0.58
                    * (f32::from(self.pulse) * std::f32::consts::TAU / 24.0)
                        .sin()
                        .abs();
            Color {
                a: alpha,
                ..Color::from_rgb8(117, 222, 200)
            }
        } else {
            Color::from_rgb8(137, 147, 179)
        };
        let picker = pick_list(self.models.as_slice(), self.model.as_ref(), Action::Select)
            .placeholder("Локальная модель");
        let send = button("↑  Отправить").on_press_maybe(self.can_send().then_some(Action::Send));
        row![
            sidebar,
            column![
                row![
                    picker,
                    button("↻  Обновить")
                        .style(button::secondary)
                        .on_press(Action::Refresh)
                ]
                .spacing(8),
                thread_header,
                workspace,
                scrollable(thread)
                    .id("conversation")
                    .height(Fill)
                    .anchor_bottom(),
                row![
                    text_input(
                        if self.imported() {
                            "Сессия Pi доступна для чтения"
                        } else {
                            "Сообщение для локальной модели"
                        },
                        &self.draft
                    )
                    .on_input_maybe((!self.imported()).then_some(Action::Draft))
                    .on_submit(Action::Send)
                    .padding(10)
                    .width(Fill),
                    send,
                    button("■  Стоп").on_press_maybe(self.run.is_some().then_some(Action::Stop)),
                ]
                .spacing(8),
                row![
                    text("●").size(12).color(activity),
                    text(&self.status).size(13)
                ]
                .spacing(6),
            ]
            .spacing(14)
            .width(Fill)
        ]
        .spacing(18)
        .padding(18)
        .into()
    }
}

fn main() -> iced::Result {
    iced::application(App::new, App::update, App::view)
        .title("Pi GUI Native")
        .subscription(App::subscription)
        .theme(Theme::TokyoNight)
        .window_size((1080.0, 720.0))
        .run()
}
