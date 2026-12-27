use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EngineHealth {
    pub ok: bool,
    pub name: String,
    pub version: String,
    pub mode: String,
    pub uptime_sec: u64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EngineStats {
    pub allowed: u64,
    pub blocked: u64,
    pub would_block: u64,
    pub by_reason: std::collections::HashMap<String, u64>,
    pub total_spend_usd: f64,
    pub total_events: u64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AuditEvent {
    pub id: u64,
    pub ts: u64,
    pub agent_id: String,
    pub identity: String,
    pub method: String,
    pub path: String,
    pub route_key: String,
    pub verdict: String,
    pub reason: String,
    pub spend_usd: f64,
    pub detail: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct EventsResponse {
    pub events: Vec<AuditEvent>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EngineSnapshot {
    pub health: EngineHealth,
    pub stats: EngineStats,
    pub events: Vec<AuditEvent>,
    pub fetched_at_ms: u128,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum EngineError {
    Unauthorized { message: String },
    Unavailable { message: String },
    InvalidResponse { message: String },
}

#[tauri::command]
pub async fn inspect_engine(
    base_url: String,
    token: String,
) -> Result<EngineSnapshot, EngineError> {
    if token.trim().is_empty() {
        return Err(EngineError::Unauthorized {
            message: "Enter the inspection token from your AgentGuard config.".into(),
        });
    }
    let parsed = url::Url::parse(&base_url).map_err(|_| EngineError::Unavailable {
        message: "Engine URL is invalid.".into(),
    })?;
    let host = parsed.host_str().unwrap_or_default().to_ascii_lowercase();
    let local = host == "localhost"
        || host == "::1"
        || host == "[::1]"
        || host == "127.0.0.1"
        || host.starts_with("127.");
    if (parsed.scheme() != "http" && parsed.scheme() != "https")
        || !local
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.path() != "/"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(EngineError::Unavailable {
            message: "Only a credential-free loopback AgentGuard origin is allowed.".into(),
        });
    }
    let base = base_url.trim_end_matches('/');
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| EngineError::Unavailable {
            message: e.to_string(),
        })?;
    let get = |path: &str| {
        client
            .get(format!("{base}{path}"))
            .header("x-agentguard-token", token.as_str())
    };

    let health_response =
        get("/__agentguard/health")
            .send()
            .await
            .map_err(|e| EngineError::Unavailable {
                message: format!("Cannot reach AgentGuard: {e}"),
            })?;
    if health_response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(EngineError::Unauthorized {
            message: "AgentGuard rejected the inspection token. Check the token in your config."
                .into(),
        });
    }
    if !health_response.status().is_success() {
        return Err(EngineError::Unavailable {
            message: format!(
                "Health endpoint returned HTTP {}.",
                health_response.status()
            ),
        });
    }
    let health: EngineHealth =
        health_response
            .json()
            .await
            .map_err(|e| EngineError::InvalidResponse {
                message: format!("Invalid health response: {e}"),
            })?;

    let stats_response =
        get("/__agentguard/stats")
            .send()
            .await
            .map_err(|e| EngineError::Unavailable {
                message: format!("Stats request failed: {e}"),
            })?;
    if stats_response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(EngineError::Unauthorized {
            message: "AgentGuard rejected the inspection token.".into(),
        });
    }
    if !stats_response.status().is_success() {
        return Err(EngineError::Unavailable {
            message: format!("Stats endpoint returned HTTP {}.", stats_response.status()),
        });
    }
    let stats: EngineStats =
        stats_response
            .json()
            .await
            .map_err(|e| EngineError::InvalidResponse {
                message: format!("Invalid stats response: {e}"),
            })?;

    let events_response = get("/__agentguard/events?limit=50")
        .send()
        .await
        .map_err(|e| EngineError::Unavailable {
            message: format!("Events request failed: {e}"),
        })?;
    if events_response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(EngineError::Unauthorized {
            message: "AgentGuard rejected the inspection token.".into(),
        });
    }
    if !events_response.status().is_success() {
        return Err(EngineError::Unavailable {
            message: format!(
                "Events endpoint returned HTTP {}.",
                events_response.status()
            ),
        });
    }
    let events: EventsResponse =
        events_response
            .json()
            .await
            .map_err(|e| EngineError::InvalidResponse {
                message: format!("Invalid events response: {e}"),
            })?;

    Ok(EngineSnapshot {
        health,
        stats,
        events: events.events,
        fetched_at_ms: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn event_verdicts_and_wire_names_deserialize() {
        let raw = r#"{"allowed":2,"blocked":1,"wouldBlock":3,"byReason":{"rate_limit":1},"totalSpendUsd":0.25,"totalEvents":6}"#;
        let stats: EngineStats = serde_json::from_str(raw).unwrap();
        assert_eq!(stats.would_block, 3);
        assert_eq!(stats.total_events, 6);
    }

    #[test]
    fn health_wire_shape_deserializes() {
        let raw = r#"{"ok":true,"name":"agentguard","version":"1.0.0-rc.3","mode":"observe","uptimeSec":42}"#;
        let health: EngineHealth = serde_json::from_str(raw).unwrap();
        assert_eq!(health.uptime_sec, 42);
    }
}

#[cfg(test)]
mod connection_tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn mock_engine(requests: usize) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            for _ in 0..requests {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                let mut chunk = [0u8; 1024];
                loop {
                    let count = stream.read(&mut chunk).await.unwrap();
                    if count == 0 {
                        break;
                    }
                    request.extend_from_slice(&chunk[..count]);
                    if request.windows(4).any(|window| window == b"\r\n\r\n") {
                        break;
                    }
                }
                let raw = String::from_utf8_lossy(&request).to_ascii_lowercase();
                let path = raw
                    .lines()
                    .next()
                    .unwrap_or("")
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or("");
                let authorized = raw.contains("x-agentguard-token: secret-token");
                let (status, body) = if !authorized {
                    (
                        "401 Unauthorized",
                        r#"{"error":"unauthorized","message":"bad token"}"#.to_string(),
                    )
                } else if path.ends_with("/health") {
                    ("200 OK", r#"{"ok":true,"name":"agentguard","version":"1.0.0-rc.3","mode":"observe","uptimeSec":12}"#.to_string())
                } else if path.ends_with("/stats") {
                    ("200 OK", r#"{"allowed":2,"blocked":1,"wouldBlock":3,"byReason":{"rate_limit":1},"totalSpendUsd":0.25,"totalEvents":6}"#.to_string())
                } else {
                    ("200 OK", r#"{"events":[]}"#.to_string())
                };
                let response = format!("HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                stream.write_all(response.as_bytes()).await.unwrap();
            }
        });
        format!("http://{address}")
    }

    #[tokio::test]
    async fn connects_and_reads_the_three_inspection_endpoints() {
        let url = mock_engine(3).await;
        let snapshot = inspect_engine(url, "secret-token".into()).await.unwrap();
        assert_eq!(snapshot.health.version, "1.0.0-rc.3");
        assert_eq!(snapshot.stats.total_events, 6);
        assert_eq!(snapshot.stats.would_block, 3);
        assert!(snapshot.events.is_empty());
    }

    #[tokio::test]
    async fn distinguishes_an_invalid_inspection_token() {
        let url = mock_engine(1).await;
        let result = inspect_engine(url, "wrong-token".into()).await;
        assert!(matches!(result, Err(EngineError::Unauthorized { .. })));
    }

    #[tokio::test]
    async fn distinguishes_an_unavailable_engine() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);
        let result = inspect_engine(format!("http://{address}"), "secret-token".into()).await;
        assert!(matches!(result, Err(EngineError::Unavailable { .. })));
    }
}
