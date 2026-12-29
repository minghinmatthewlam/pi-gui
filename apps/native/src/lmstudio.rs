use iced::futures::Stream;
use reqwest::Client;
use serde::{Deserialize, Serialize};

const BASE_URL: &str = "http://127.0.0.1:1235/v1";
/// Maximum silence between stream chunks before the request is stopped.
pub const STREAM_IDLE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(90);

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Model {
    pub id: String,
}

impl std::fmt::Display for Model {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.id)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Message {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Text(String),
    Done,
    Failed(String),
}

#[derive(Default)]
struct Decoder {
    pending: Vec<u8>,
}

impl Decoder {
    fn push(&mut self, bytes: &[u8]) -> Result<Vec<Event>, String> {
        self.pending.extend_from_slice(bytes);
        let mut events = Vec::new();
        while let Some(end) = self.pending.iter().position(|&byte| byte == b'\n') {
            let line = std::str::from_utf8(&self.pending[..end]).map_err(|e| e.to_string())?;
            if let Some(data) = line.trim_end_matches('\r').strip_prefix("data:") {
                let data = data.trim_start();
                if data == "[DONE]" {
                    events.push(Event::Done);
                } else {
                    let chunk: serde_json::Value =
                        serde_json::from_str(data).map_err(|e| e.to_string())?;
                    if let Some(error) = chunk.pointer("/error/message").and_then(|v| v.as_str()) {
                        events.push(Event::Failed(error.to_owned()));
                        break;
                    }
                    if let Some(text) = chunk
                        .pointer("/choices/0/delta/content")
                        .and_then(|v| v.as_str())
                    {
                        events.push(Event::Text(text.to_owned()));
                    }
                    if chunk
                        .pointer("/choices/0/finish_reason")
                        .and_then(|v| v.as_str())
                        == Some("length")
                    {
                        events.push(Event::Failed("Ответ достиг лимита токенов.".into()));
                        break;
                    }
                }
            }
            self.pending.drain(..=end);
        }
        Ok(events)
    }
}

pub async fn models(client: Client) -> Result<Vec<Model>, String> {
    #[derive(Deserialize)]
    struct Listing {
        data: Vec<Model>,
    }

    let response = client
        .get(format!("{BASE_URL}/models"))
        .timeout(std::time::Duration::from_secs(5))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    let listing: Listing = response.json().await.map_err(|e| e.to_string())?;
    Ok(listing
        .data
        .into_iter()
        .filter(|model| !model.id.starts_with("text-embedding-"))
        .collect())
}

pub fn chat(client: Client, model: String, messages: Vec<Message>) -> impl Stream<Item = Event> {
    chat_with_timeout(
        client,
        format!("{BASE_URL}/chat/completions"),
        model,
        messages,
        STREAM_IDLE_TIMEOUT,
    )
}

fn timeout_message(idle_timeout: std::time::Duration) -> String {
    format!(
        "LM Studio stream idle timeout (нет данных {:?}): запрос остановлен.",
        idle_timeout
    )
}

fn chat_with_timeout(
    client: Client,
    url: String,
    model: String,
    messages: Vec<Message>,
    idle_timeout: std::time::Duration,
) -> impl Stream<Item = Event> {
    async_stream::stream! {
        let request = client.post(url).json(&serde_json::json!({
            "model": model, "messages": messages, "stream": true, "max_tokens": 4096
        }));
        let mut response = match tokio::time::timeout(idle_timeout, request.send()).await {
            Ok(Ok(response)) => match response.error_for_status() {
                Ok(response) => response,
                Err(error) => { yield Event::Failed(error.to_string()); return; }
            },
            Ok(Err(error)) => { yield Event::Failed(error.to_string()); return; }
            Err(_) => { yield Event::Failed(timeout_message(idle_timeout)); return; }
        };
        let mut decoder = Decoder::default();
        loop {
            let chunk = match tokio::time::timeout(idle_timeout, response.chunk()).await {
                Ok(Ok(chunk)) => chunk,
                Ok(Err(error)) => { yield Event::Failed(error.to_string()); return; }
                Err(_) => { yield Event::Failed(timeout_message(idle_timeout)); return; }
            };
            match chunk {
                Some(chunk) => match decoder.push(&chunk) {
                    Ok(events) => for event in events {
                        let done = matches!(event, Event::Done | Event::Failed(_));
                        yield event;
                        if done { return; }
                    },
                    Err(error) => { yield Event::Failed(error); return; }
                },
                None => { yield Event::Failed("Поток закрылся до завершения ответа.".into()); return; }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_stream_across_byte_boundaries() {
        let mut stream = Decoder::default();
        let frame =
            "data: {\"choices\":[{\"delta\":{\"content\":\"Привет\"}}]}\r\n\r\ndata: [DONE]\n\n";
        let bytes = frame.as_bytes();
        let mut events = Vec::new();
        for chunk in bytes.chunks(1) {
            events.extend(stream.push(chunk).unwrap());
        }
        assert_eq!(events, [Event::Text("Привет".into()), Event::Done]);
    }

    #[test]
    fn keeps_text_before_a_token_limit_in_the_same_network_chunk() {
        let mut stream = Decoder::default();
        let bytes = b"data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\ndata: {\"choices\":[{\"finish_reason\":\"length\"}]}\n";
        let events = stream.push(bytes).unwrap();
        assert_eq!(events.first(), Some(&Event::Text("partial".into())));
        assert!(matches!(events.last(), Some(&Event::Failed(_))));
    }

    #[test]
    fn stalled_stream_finishes_with_idle_timeout() {
        use iced::futures::StreamExt;
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::time::{Duration, Instant};

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0u8; 2048];
            let _ = stream.read(&mut request);
            stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n",
                )
                .unwrap();
            stream.flush().unwrap();
            // Keep the response open without sending another chunk.
            std::thread::sleep(Duration::from_millis(400));
        });

        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let started = Instant::now();
        let events = runtime.block_on(async {
            let client = Client::builder().build().unwrap();
            let stream = chat_with_timeout(
                client,
                format!("http://{address}/v1/chat/completions"),
                "test-model".into(),
                vec![Message {
                    role: "user".into(),
                    content: "hello".into(),
                }],
                Duration::from_millis(60),
            );
            let mut stream = Box::pin(stream);
            let mut events = Vec::new();
            while let Some(event) = stream.next().await {
                let done = matches!(event, Event::Done | Event::Failed(_));
                events.push(event);
                if done {
                    break;
                }
            }
            events
        });
        assert!(started.elapsed() < Duration::from_millis(350));
        assert!(
            events
                .iter()
                .any(|event| matches!(event, Event::Text(text) if text == "partial"))
        );
        assert!(matches!(
            events.last(),
            Some(Event::Failed(message)) if message.contains("idle timeout")
        ));
        let _ = server.join();
    }
}
