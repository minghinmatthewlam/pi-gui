use crate::lmstudio::Message;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct Chat {
    pub title: String,
    pub project: PathBuf,
    pub history: Vec<Message>,
    #[serde(default)]
    pub imported: bool,
    #[serde(default)]
    pub source_id: Option<String>,
}

pub fn store_path() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .map(|root| root.join("Pi GUI Native").join("chats.json"))
}

pub fn load(path: &Path) -> io::Result<Vec<Chat>> {
    match fs::read(path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e),
    }
}

pub fn save(path: &Path, chats: &[Chat]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let pending = path.with_extension(format!("{}.tmp", std::process::id()));
    fs::write(&pending, serde_json::to_vec(chats)?)?;
    fs::rename(pending, path)
}

pub fn title(history: &[Message]) -> String {
    history
        .iter()
        .find(|m| m.role == "user")
        .map(|m| {
            m.content
                .lines()
                .next()
                .unwrap_or_default()
                .chars()
                .take(55)
                .collect()
        })
        .filter(|title: &String| !title.is_empty())
        .unwrap_or_else(|| "Новый чат".into())
}

pub fn import(path: &Path) -> io::Result<Chat> {
    read_pi(&fs::read_to_string(path)?)
}

fn read_pi(source: &str) -> io::Result<Chat> {
    let mut lines = source.lines();
    let header: Value = serde_json::from_str(lines.next().unwrap_or_default())?;
    let (Some(project), Some(id)) = (header["cwd"].as_str(), header["id"].as_str()) else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "В файле нет заголовка сессии Pi",
        ));
    };
    if header["type"] != "session" {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Файл не является сессией Pi",
        ));
    }
    let entries: Vec<Value> = lines
        .filter(|line| !line.trim().is_empty())
        .map(serde_json::from_str)
        .collect::<Result<_, _>>()?;
    let index: HashMap<&str, &Value> = entries
        .iter()
        .filter_map(|entry| Some((entry["id"].as_str()?, entry)))
        .collect();
    let mut history = Vec::new();
    let mut name = None;
    let mut cursor = entries.iter().rev().find(|entry| entry["id"].is_string());
    let mut traversed = 0;
    while let Some(entry) = cursor {
        traversed += 1;
        if traversed > entries.len() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Цикл в истории сессии Pi",
            ));
        }
        if entry["type"] == "session_info" && name.is_none() {
            name = entry["name"].as_str();
        }
        let message = &entry["message"];
        if entry["type"] == "message"
            && let Some(role @ ("user" | "assistant" | "toolResult")) = message["role"].as_str()
        {
            let content = if let Some(text) = message["content"].as_str() {
                text.into()
            } else {
                message["content"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|part| part["type"] == "text")
                    .filter_map(|part| part["text"].as_str())
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            if !content.is_empty() {
                history.push(Message {
                    role: role.into(),
                    content,
                });
            }
        }
        cursor = entry["parentId"]
            .as_str()
            .and_then(|id| index.get(id).copied());
    }
    history.reverse();
    Ok(Chat {
        title: name.map(str::to_owned).unwrap_or_else(|| title(&history)),
        project: project.into(),
        history,
        imported: true,
        source_id: Some(id.into()),
    })
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_the_latest_pi_branch() {
        let source = r#"{"type":"session","id":"session","cwd":"D:/Project"}
{"type":"message","id":"u","parentId":null,"message":{"role":"user","content":[{"type":"text","text":"question"}]}}
{"type":"message","id":"old","parentId":"u","message":{"role":"assistant","content":[{"type":"text","text":"old branch"}]}}
{"type":"message","id":"new","parentId":"u","message":{"role":"assistant","content":[{"type":"text","text":"current branch"}]}}"#;
        let chat = read_pi(source).unwrap();
        assert_eq!(chat.history.len(), 2);
        assert_eq!(chat.history[1].content, "current branch");
        assert!(chat.imported);
    }

    #[test]
    fn saves_and_replaces_history() {
        let path = std::env::temp_dir().join(format!(
            "pi-gui-history-test-{}/chats.json",
            std::process::id()
        ));
        let mut chat = Chat {
            title: "first title".into(),
            ..Chat::default()
        };
        save(&path, std::slice::from_ref(&chat)).unwrap();
        chat.title = "updated title".into();
        save(&path, &[chat]).unwrap();
        assert_eq!(load(&path).unwrap()[0].title, "updated title");
        fs::remove_file(path).unwrap();
    }
}
