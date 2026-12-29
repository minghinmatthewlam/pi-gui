use std::io::{self, Read};

use reqwest::{Client, Url};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Input {
    base_url: String,
    api_key: Option<String>,
}

fn loopback_target(base: &str) -> Result<Url, String> {
    let url =
        Url::parse(&format!("{}/models", base.trim_end_matches('/'))).map_err(|e| e.to_string())?;
    if url.scheme() != "http"
        || !matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Expected a local HTTP provider address".into());
    }
    Ok(url)
}

async fn probe(input: Input) -> Result<Vec<String>, String> {
    let target = loopback_target(&input.base_url)?;
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;
    let mut request = client.get(target.clone());
    if let Some(key) = input.api_key.as_deref().filter(|key| !key.is_empty()) {
        request = request.bearer_auth(key);
    }
    let response = request.send().await.map_err(|e| {
        if e.is_timeout() {
            format!("Timed out after 5s contacting {target}")
        } else {
            e.to_string()
        }
    })?;
    if !response.status().is_success() {
        return Err(format!("{} from {target}", response.status()));
    }
    let payload: Value = response.json().await.map_err(|e| e.to_string())?;
    let entries = payload["data"]
        .as_array()
        .ok_or_else(|| format!("Response from {target} is missing a \"data\" array"))?;
    Ok(entries
        .iter()
        .filter_map(|entry| entry["id"].as_str())
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
        .collect())
}

fn main() {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("model probe runtime");
    let mut body = Vec::new();
    let result = match io::stdin().take(65_536).read_to_end(&mut body) {
        Ok(_) => match serde_json::from_slice(&body) {
            Ok(input) => runtime.block_on(probe(input)),
            Err(error) => Err(error.to_string()),
        },
        Err(error) => Err(error.to_string()),
    };
    let output = match result {
        Ok(models) => json!({"ok": true, "models": models}),
        Err(error) => json!({"ok": false, "error": error}),
    };
    println!("{output}");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accepts_loopback_http() {
        assert!(loopback_target("http://127.0.0.1:1235/v1").is_ok());
        assert!(loopback_target("http://[::1]:1235/v1").is_ok());
        assert!(loopback_target("http://127.0.0.1.example.org:1235/v1").is_err());
        assert!(loopback_target("http://localhost@192.168.1.1/v1").is_err());
    }
}
