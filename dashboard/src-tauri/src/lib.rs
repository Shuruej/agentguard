use reqwest::{Client, Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::net::IpAddr;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::RwLock;

/// Shared state for communicating with the local Node.js AgentGuard engine.
/// The Node.js engine remains the sole enforcement authority; Rust only bridges IPC.
pub struct EngineConfig {
    pub url: String,
    pub inspection_token: Option<String>,
    pub refresh_interval: u64,
    pub log_level: String,
    pub appearance: Value,
}

pub struct AppState {
    pub http: Client,
    pub config: RwLock<EngineConfig>,
}

fn validate_loopback_engine_url(raw: &str) -> Result<String, String> {
    let parsed = Url::parse(raw.trim())
        .map_err(|_| "invalid_engine_url: expected an absolute loopback URL".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("invalid_engine_url: only http and https are supported".to_string());
    }
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || parsed.path() != "/"
    {
        return Err(
            "invalid_engine_url: credentials, paths, query strings and fragments are not allowed"
                .to_string(),
        );
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "invalid_engine_url: missing host".to_string())?;
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let ip: IpAddr = host.parse().map_err(|_| {
        "invalid_engine_url: host must be a loopback IP address (127.0.0.1 or ::1)".to_string()
    })?;
    if !ip.is_loopback() {
        return Err("invalid_engine_url: non-loopback hosts are blocked to prevent inspection-token disclosure".to_string());
    }
    Ok(parsed.origin().ascii_serialization())
}

impl AppState {
    pub fn new() -> Self {
        let http = Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .expect("failed to build reqwest client");
        let configured_url = std::env::var("AGENTGUARD_ENGINE_URL")
            .unwrap_or_else(|_| "http://127.0.0.1:8080".to_string());
        let (engine_url, inspection_token) = match validate_loopback_engine_url(&configured_url) {
            Ok(url) => (url, std::env::var("AGENTGUARD_INSPECTION_TOKEN").ok()),
            Err(_) => ("http://127.0.0.1:8080".to_string(), None),
        };
        Self {
            http,
            config: RwLock::new(EngineConfig {
                url: engine_url,
                inspection_token,
                refresh_interval: 10,
                log_level: "info".to_string(),
                appearance: json!({"density":"comfortable"}),
            }),
        }
    }

    async fn request_json(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
        query: Option<Vec<(String, String)>>,
    ) -> Result<Value, String> {
        let (base_url, token) = {
            let cfg = self.config.read().await;
            (
                cfg.url.trim_end_matches('/').to_string(),
                cfg.inspection_token.clone(),
            )
        };
        let base_url = validate_loopback_engine_url(&base_url)?;
        if !path.starts_with('/') || path.starts_with("//") {
            return Err("invalid_engine_path".to_string());
        }
        let url = format!("{base_url}{path}");
        let mut req = self.http.request(method, &url);
        if let Some(tok) = token.filter(|t| !t.trim().is_empty()) {
            req = req.header("x-agentguard-token", tok);
        }
        if let Some(q) = query {
            req = req.query(&q);
        }
        if let Some(payload) = body {
            req = req.json(&payload);
        }

        let resp = req
            .send()
            .await
            .map_err(|e| format!("engine_unreachable: {e}"))?;

        let status = resp.status();
        if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
            return Err("unauthorized: invalid or missing inspection token".to_string());
        }
        if !status.is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("engine_error ({status}): {text}"));
        }

        resp.json::<Value>()
            .await
            .map_err(|e| format!("invalid_engine_response: {e}"))
    }
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ActivityFilters {
    pub search: Option<String>,
    pub decision: Option<String>,
    pub agent: Option<String>,
    pub route: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExportFilters {
    pub search: Option<String>,
    pub decision: Option<String>,
    pub agent: Option<String>,
    pub route: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    pub engine_url: String,
    #[serde(default)]
    pub refresh_interval: Option<u64>,
    #[serde(default)]
    pub appearance: Option<Value>,
    #[serde(default)]
    pub log_level: Option<String>,
    #[serde(default)]
    pub inspection_token: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestConnectionResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

// ============================================================
// 15 Tauri 2 IPC Commands (per IPC_CONTRACT.md)
// ============================================================

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

#[tauri::command]
async fn get_dashboard_snapshot(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    load_saved_settings(&app, &state).await?;
    let started = Instant::now();
    let health = state
        .request_json(Method::GET, "/__agentguard/health", None, None)
        .await?;
    let stats = state
        .request_json(Method::GET, "/__agentguard/stats", None, None)
        .await?;
    let raw_events = state
        .request_json(
            Method::GET,
            "/__agentguard/events",
            None,
            Some(vec![("limit".into(), "50".into())]),
        )
        .await?;
    let policy_data = state
        .request_json(Method::GET, "/__agentguard/policy", None, None)
        .await?;
    let connection_data = state
        .request_json(Method::GET, "/__agentguard/connections", None, None)
        .await?;
    let events = raw_events
        .get("events")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mapped_events: Vec<Value> = events.iter().map(|e| {
        let ts = e.get("ts").and_then(Value::as_i64).unwrap_or(0);
        let id = e.get("id").map(|v| v.to_string()).unwrap_or_else(|| "unknown".into());
        let method = e.get("method").and_then(Value::as_str).unwrap_or("GET");
        let path = e.get("path").and_then(Value::as_str).unwrap_or("/");
        let reason = e.get("reason").and_then(Value::as_str).unwrap_or("unknown");
        let verdict = e.get("verdict").and_then(Value::as_str).unwrap_or("allowed");
        let agent = e.get("agentId").and_then(Value::as_str).unwrap_or("unverified");
        json!({
            "id": id, "timestamp": ts, "agent": agent, "route": path, "tool": null,
            "decision": verdict, "reason": reason,
            "request": {"id": id, "method": method, "path": path, "headers": {}, "bodyPreview": ""},
            "evidence": [{"label":"Identity","value":e.get("identity").and_then(Value::as_str).unwrap_or("unknown")},
                         {"label":"Route key","value":e.get("routeKey").and_then(Value::as_str).unwrap_or("")},
                         {"label":"Detail","value":e.get("detail").and_then(Value::as_str).unwrap_or("")}]
        })
    }).collect();
    let allowed = stats.get("allowed").and_then(Value::as_u64).unwrap_or(0);
    let blocked = stats.get("blocked").and_then(Value::as_u64).unwrap_or(0);
    let would_block = stats.get("wouldBlock").and_then(Value::as_u64).unwrap_or(0);
    let total = stats
        .get("totalEvents")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let mode = health
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("observe");
    let version = health
        .get("version")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let node_version = health
        .get("nodeVersion")
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_string();
    let uptime = health.get("uptimeSec").and_then(Value::as_u64).unwrap_or(0);
    let (url, authenticated, refresh_interval, appearance, log_level) = {
        let cfg = state.config.read().await;
        (
            cfg.url.clone(),
            cfg.inspection_token
                .as_ref()
                .map(|v| !v.is_empty())
                .unwrap_or(false),
            cfg.refresh_interval,
            cfg.appearance.clone(),
            cfg.log_level.clone(),
        )
    };
    let routes = policy_data
        .get("routes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let route_permissions: Vec<Value> = routes
        .iter()
        .map(|r| {
            json!({
                "route":r.get("path").and_then(Value::as_str).unwrap_or("/"),
                "methods":[r.get("method").and_then(Value::as_str).unwrap_or("*")],
                "agents":[],
                "action":"allow",
                "source":"explicit route allowlist"
            })
        })
        .collect();
    let rate_limits: Vec<Value> = routes
        .iter()
        .filter(|r| r.get("maxPerWindow").and_then(Value::as_u64).is_some())
        .map(|r| {
            json!({
                "id":r.get("path").and_then(Value::as_str).unwrap_or("route"),
                "scope":r.get("path").and_then(Value::as_str).unwrap_or("route"),
                "limit":r.get("maxPerWindow").and_then(Value::as_u64).unwrap_or(0),
                "window":format!("{}s",r.get("windowSec").and_then(Value::as_u64).unwrap_or(60)),
                "action":if mode=="enforce" {"block"} else {"observe"},
                "current":0,"source":"configured policy"
            })
        })
        .collect();
    let budgets = policy_data.get("dailyBudgetUsd").and_then(Value::as_f64).map(|limit| vec![json!({
        "id":"daily-budget","scope":"all agents","limitUsd":limit,
        "spentUsd":stats.get("totalSpendUsd").and_then(Value::as_f64).unwrap_or(0.0),
        "window":"daily","action":if mode=="enforce" {"block"} else {"observe"},"source":"configured policy"
    })]).unwrap_or_default();
    let loop_enabled = policy_data
        .pointer("/loopDetection/enabled")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let dedup_enabled = policy_data
        .pointer("/writeDedup/enabled")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let policy = json!({
        "routePermissions":route_permissions,"rateLimits":rate_limits,"budgets":budgets,
        "loopDetection":{"enabled":loop_enabled,"threshold":policy_data.pointer("/loopDetection/threshold").and_then(Value::as_f64).unwrap_or(0.8),
            "windowSeconds":policy_data.pointer("/loopDetection/windowSeconds").and_then(Value::as_u64).unwrap_or(60),
            "action":if mode=="enforce" {"block"} else {"observe"},"keyBy":"agent + route"},
        "writeDedup":{"enabled":dedup_enabled,"ttlSeconds":policy_data.pointer("/writeDedup/ttlSeconds").and_then(Value::as_u64).unwrap_or(60),
            "key":"agent + route + payload","action":if mode=="enforce" {"block"} else {"observe"}},
        "mcpTools":[],
        "modes":{"observe":{"description":"Record would-block decisions without enforcing ordinary policy violations.","active":mode=="observe"},
                 "enforce":{"description":"Enforce configured policies at the proxy boundary.","active":mode=="enforce"}}
    });
    let health = vec![
        json!({"name":"Authenticated engine inspection","status":"pass","detail":"The local engine inspection API is responding with a valid token."}),
        json!({"name":"Configured upstream","status":"warn","detail":"Not probed during dashboard refresh. Run diagnostics to test upstream reachability."}),
        json!({"name":"HTTP route discovery","status":"warn","detail":format!("{} route policies configured; automatic discovery is unavailable.", routes.len())}),
        json!({"name":"MCP tool discovery","status":"warn","detail":"MCP paths can be configured; automatic tool discovery is unavailable."}),
    ];
    let api = connection_data
        .get("api")
        .cloned()
        .unwrap_or(json!({"status":"disconnected","baseUrl":url}));
    let mcp_paths = policy_data
        .pointer("/mcp/paths")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mcp_endpoint = mcp_paths.first().and_then(Value::as_str).unwrap_or("");
    let connections_view = json!({
        "api":{"status":api.get("status").and_then(Value::as_str).unwrap_or("disconnected"),
            "baseUrl":api.get("baseUrl").and_then(Value::as_str).unwrap_or(&url),
            "routes":routes.len(),"lastDiscovery":null,"discovery":"unavailable"},
        "mcp":{"status":if policy_data.pointer("/mcp/enabled").and_then(Value::as_bool).unwrap_or(true) {"configured"} else {"disabled"},
            "transport":"Streamable HTTP","endpoint":mcp_endpoint,"tools":0,"lastDiscovery":null,"discovery":"unavailable"},
        "health":health,"routes":[],"tools":[]
    });
    let duplicate_writes = stats
        .pointer("/byReason/duplicate_write_blocked")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let loop_blocks = stats
        .pointer("/byReason/semantic_loop_detected")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let all_usage = json!({"label":"All-time audit totals; no time-series pricing data",
        "verifiedPrevented":blocked,"potentialPrevented":would_block,"duplicateWrites":duplicate_writes,
        "loopBlocks":loop_blocks,"unpricedPrevented":blocked+would_block,
        "series":{"labels":[],"values":[]},"byAgent":[],"byRoute":[],"byTool":[]});
    let empty_usage = json!({"label":"No time-window aggregation available from the engine",
        "verifiedPrevented":0,"potentialPrevented":0,"duplicateWrites":0,"loopBlocks":0,"unpricedPrevented":0,
        "series":{"labels":[],"values":[]},"byAgent":[],"byRoute":[],"byTool":[]});
    Ok(json!({
        "engine":{"status":"connected","statusLabel":"Connected","mode":mode,"version":version,"url":url,
            "latencyMs":started.elapsed().as_millis(),"uptimeSeconds":uptime,"lastHandshake":null,
            "nodeVersion":node_version,
            "authenticated":authenticated},
        "metrics":{"requestsProcessed":total,"allowed":allowed,"blocked":blocked,"wouldBlock":would_block,
            "activeAgents":null,"apiRequests":null,"mcpRequests":null,"deltaPct":null},
        "budget":{"monthlyLimitUsd":null,"spentUsd":stats.get("totalSpendUsd").and_then(Value::as_f64).unwrap_or(0.0),
            "rateLimit":{"limit":null,"window":"not configured","current":null},"tokens":{"limit":null,"used":null}},
        "agents":[],"events":mapped_events,"policies":policy,
        "connections":connections_view,
        "usage":{"ranges":{"all":all_usage,"today":empty_usage,"7d":empty_usage,"30d":empty_usage}},
        "settings":{"engineUrl":url,"authConfigured":authenticated,"authTokenMasked":if authenticated {"********"} else {""},
            "refreshInterval":refresh_interval,"appearance":appearance,"configPath":"Engine-managed config",
            "dbPath":"Engine-managed SQLite database","logLevel":log_level,"logs":[]}
    }))
}

#[tauri::command]
async fn list_activity_events(
    filters: ActivityFilters,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let mut query: Vec<(String, String)> = vec![(
        "limit".into(),
        filters.limit.unwrap_or(100).min(1000).to_string(),
    )];
    if let Some(v) = filters.search {
        query.push(("search".into(), v));
    }
    if let Some(v) = filters.decision {
        query.push(("decision".into(), v));
    }
    if let Some(v) = filters.agent {
        query.push(("agent".into(), v));
    }
    if let Some(v) = filters.route {
        query.push(("route".into(), v));
    }
    let raw = state
        .request_json(Method::GET, "/__agentguard/activity", None, Some(query))
        .await?;
    let events = raw
        .get("events")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mapped:Vec<Value>=events.iter().map(|e| {
        let id=e.get("id").map(|v|v.to_string()).unwrap_or_else(||"unknown".into());
        let path=e.get("path").and_then(Value::as_str).unwrap_or("/");
        let method=e.get("method").and_then(Value::as_str).unwrap_or("GET");
        let ts=e.get("ts").and_then(Value::as_i64).unwrap_or(0);
        json!({"id":id,"timestamp":ts,"agent":e.get("agentId").and_then(Value::as_str).unwrap_or("unverified"),
            "route":path,"tool":null,"decision":e.get("verdict").and_then(Value::as_str).unwrap_or("allowed"),
            "reason":e.get("reason").and_then(Value::as_str).unwrap_or("unknown"),
            "request":{"id":id,"method":method,"path":path,"headers":{},"bodyPreview":""},
            "evidence":[{"label":"Identity","value":e.get("identity").and_then(Value::as_str).unwrap_or("unknown")},
                {"label":"Route key","value":e.get("routeKey").and_then(Value::as_str).unwrap_or("")},
                {"label":"Detail","value":e.get("detail").and_then(Value::as_str).unwrap_or("")}]})
    }).collect();
    Ok(
        json!({"events":mapped,"total":raw.get("total").and_then(Value::as_u64).unwrap_or(mapped.len() as u64),"nextCursor":null}),
    )
}

#[tauri::command]
async fn get_event_details(id: String, state: State<'_, AppState>) -> Result<Value, String> {
    let event_id = id
        .parse::<u64>()
        .map_err(|_| "invalid_event_id".to_string())?;
    if event_id == 0 {
        return Err("invalid_event_id".to_string());
    }
    let path = format!("/__agentguard/activity/{event_id}");
    state.request_json(Method::GET, &path, None, None).await
}

#[tauri::command]
async fn get_policy_summary(state: State<'_, AppState>) -> Result<Value, String> {
    let raw = state
        .request_json(Method::GET, "/__agentguard/policy", None, None)
        .await?;
    let mode = raw.get("mode").and_then(Value::as_str).unwrap_or("observe");
    let routes = raw
        .get("routes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let route_permissions: Vec<Value> = routes
        .iter()
        .map(|r| {
            json!({"route":r.get("path").and_then(Value::as_str).unwrap_or("/"),
        "methods":[r.get("method").and_then(Value::as_str).unwrap_or("*")],"agents":[],
        "action":"allow","source":"explicit route allowlist"})
        })
        .collect();
    let rate_limits:Vec<Value>=routes.iter().filter(|r|r.get("maxPerWindow").and_then(Value::as_u64).is_some()).map(|r|json!({
        "id":r.get("path").and_then(Value::as_str).unwrap_or("route"),"scope":r.get("path").and_then(Value::as_str).unwrap_or("route"),
        "limit":r.get("maxPerWindow").and_then(Value::as_u64).unwrap_or(0),
        "window":format!("{}s",r.get("windowSec").and_then(Value::as_u64).unwrap_or(60)),
        "action":if mode=="enforce" {"block"} else {"observe"},"current":0,"source":"configured policy"})).collect();
    let loop_enabled = raw
        .pointer("/loopDetection/enabled")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let dedup_enabled = raw
        .pointer("/writeDedup/enabled")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    Ok(
        json!({"routePermissions":route_permissions,"rateLimits":rate_limits,"budgets":[],
        "loopDetection":{"enabled":loop_enabled,"threshold":raw.pointer("/loopDetection/threshold").and_then(Value::as_f64).unwrap_or(0.8),
            "windowSeconds":raw.pointer("/loopDetection/windowSeconds").and_then(Value::as_u64).unwrap_or(60),
            "action":if mode=="enforce" {"block"} else {"observe"},"keyBy":"agent + route"},
        "writeDedup":{"enabled":dedup_enabled,"ttlSeconds":raw.pointer("/writeDedup/ttlSeconds").and_then(Value::as_u64).unwrap_or(60),
            "key":"agent + route + payload","action":if mode=="enforce" {"block"} else {"observe"}},
        "mcpTools":[],"modes":{"observe":{"description":"Record would-block decisions without enforcing ordinary policy violations.","active":mode=="observe"},
        "enforce":{"description":"Enforce configured policies at the proxy boundary.","active":mode=="enforce"}}}),
    )
}

#[tauri::command]
async fn update_policy(patch: Value, state: State<'_, AppState>) -> Result<Value, String> {
    state
        .request_json(Method::PATCH, "/__agentguard/policy", Some(patch), None)
        .await
}

#[tauri::command]
async fn reload_policy(state: State<'_, AppState>) -> Result<Value, String> {
    state
        .request_json(Method::POST, "/__agentguard/policies/reload", None, None)
        .await
}

#[tauri::command]
async fn set_enforcement_mode(mode: String, state: State<'_, AppState>) -> Result<Value, String> {
    if mode != "observe" && mode != "enforce" {
        return Err("invalid_mode: expected 'observe' or 'enforce'".to_string());
    }
    state
        .request_json(
            Method::POST,
            "/__agentguard/mode",
            Some(json!({ "mode": mode })),
            None,
        )
        .await
}

#[tauri::command]
async fn get_connections(state: State<'_, AppState>) -> Result<Value, String> {
    state
        .request_json(Method::GET, "/__agentguard/connections", None, None)
        .await
}

#[tauri::command]
async fn run_connection_diagnostics(state: State<'_, AppState>) -> Result<Value, String> {
    state
        .request_json(
            Method::POST,
            "/__agentguard/connections/diagnostics",
            None,
            None,
        )
        .await
}

#[tauri::command]
async fn get_usage_summary(range: String, state: State<'_, AppState>) -> Result<Value, String> {
    state
        .request_json(
            Method::GET,
            "/__agentguard/usage",
            None,
            Some(vec![("range".into(), range)]),
        )
        .await
}

async fn load_saved_settings(app: &AppHandle, state: &AppState) -> Result<Value, String> {
    let app_dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let settings_path = app_dir.join("desktop-settings.json");
    let saved: Value = match tokio::fs::read(&settings_path).await {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({})),
        Err(_) => json!({}),
    };
    let mut cfg = state.config.write().await;
    if let Some(raw_url) = saved.get("engineUrl").and_then(Value::as_str) {
        if let Ok(url) = validate_loopback_engine_url(raw_url) {
            cfg.url = url;
        }
    }
    if let Some(interval) = saved.get("refreshInterval").and_then(Value::as_u64) {
        if (1..=60).contains(&interval) {
            cfg.refresh_interval = interval;
        }
    }
    if let Some(level) = saved.get("logLevel").and_then(Value::as_str) {
        if ["error", "warn", "info", "debug"].contains(&level) {
            cfg.log_level = level.to_string();
        }
    }
    if let Some(appearance) = saved.get("appearance") {
        cfg.appearance = appearance.clone();
    }
    Ok(saved)
}

#[tauri::command]
async fn get_settings(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    load_saved_settings(&app, &state).await?;
    let cfg = state.config.read().await;
    Ok(json!({
        "engineUrl": cfg.url,
        "authConfigured": cfg.inspection_token.as_ref().map(|s| !s.is_empty()).unwrap_or(false),
        "authTokenMasked": if cfg.inspection_token.as_ref().map(|s| !s.is_empty()).unwrap_or(false) { "********" } else { "" },
        "refreshInterval": cfg.refresh_interval,
        "appearance": cfg.appearance,
        "configPath": "Engine-managed config",
        "dbPath": "Engine-managed SQLite database",
        "logLevel": cfg.log_level,
        "logs": []
    }))
}

#[tauri::command]
async fn save_settings(
    settings: SettingsPatch,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let engine_url = validate_loopback_engine_url(&settings.engine_url)?;
    let (refresh_interval, appearance, log_level, next_token) = {
        let cfg = state.config.read().await;
        let refresh = settings.refresh_interval.unwrap_or(cfg.refresh_interval);
        if !(1..=60).contains(&refresh) {
            return Err("invalid_refresh_interval: expected 1 to 60 seconds".to_string());
        }
        let level = settings
            .log_level
            .clone()
            .unwrap_or_else(|| cfg.log_level.clone());
        if !["error", "warn", "info", "debug"].contains(&level.as_str()) {
            return Err("invalid_log_level: expected error, warn, info or debug".to_string());
        }
        let appearance = settings
            .appearance
            .clone()
            .unwrap_or_else(|| cfg.appearance.clone());
        let token = settings
            .inspection_token
            .clone()
            .filter(|t| !t.trim().is_empty())
            .or_else(|| cfg.inspection_token.clone());
        (refresh, appearance, level, token)
    };

    let health_url = format!("{engine_url}/__agentguard/health");
    let mut probe = state.http.get(&health_url);
    if let Some(token) = next_token.as_deref().filter(|t| !t.trim().is_empty()) {
        probe = probe.header("x-agentguard-token", token);
    }
    let response = probe
        .send()
        .await
        .map_err(|e| format!("engine_unreachable: {e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "engine_connection_rejected: HTTP {}",
            response.status()
        ));
    }
    let health: Value = response
        .json()
        .await
        .map_err(|e| format!("invalid_engine_response: {e}"))?;
    if health.get("name").and_then(Value::as_str) != Some("agentguard")
        || health.get("ok").and_then(Value::as_bool) != Some(true)
    {
        return Err(
            "engine_identity_mismatch: endpoint did not identify as AgentGuard".to_string(),
        );
    }

    let app_dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    tokio::fs::create_dir_all(&app_dir)
        .await
        .map_err(|e| e.to_string())?;
    let settings_path = app_dir.join("desktop-settings.json");
    let temp_path = app_dir.join("desktop-settings.tmp");
    let persisted = json!({
        "engineUrl": engine_url,
        "refreshInterval": refresh_interval,
        "appearance": appearance,
        "logLevel": log_level
    });
    let bytes = serde_json::to_vec_pretty(&persisted).map_err(|e| e.to_string())?;
    tokio::fs::write(&settings_path, bytes)
        .await
        .map_err(|e| e.to_string())?;
    let _ = tokio::fs::remove_file(&temp_path).await;

    {
        let mut cfg = state.config.write().await;
        cfg.url = engine_url;
        cfg.refresh_interval = refresh_interval;
        cfg.appearance = appearance;
        cfg.log_level = log_level;
        cfg.inspection_token = next_token;
    }
    let updated = get_settings(app, state).await?;
    Ok(json!({ "saved": true, "settings": updated }))
}

#[tauri::command]
async fn test_engine_connection(
    url: String,
    inspection_token: Option<String>,
    state: State<'_, AppState>,
) -> Result<TestConnectionResult, String> {
    let url = match validate_loopback_engine_url(&url) {
        Ok(value) => value,
        Err(error) => {
            return Ok(TestConnectionResult {
                ok: false,
                latency_ms: None,
                version: None,
                error: Some(error),
            })
        }
    };
    let current_token = state.config.read().await.inspection_token.clone();
    let token = inspection_token
        .filter(|t| !t.trim().is_empty())
        .or(current_token);
    let health_url = format!("{url}/__agentguard/health");
    let started = Instant::now();
    let mut req = state.http.get(&health_url);
    if let Some(tok) = token.filter(|t| !t.trim().is_empty()) {
        req = req.header("x-agentguard-token", tok);
    }
    match req.send().await {
        Ok(resp) if resp.status().is_success() => {
            let latency = started.elapsed().as_millis() as u64;
            let body: Value = resp.json().await.unwrap_or_default();
            let valid = body.get("name").and_then(Value::as_str) == Some("agentguard")
                && body.get("ok").and_then(Value::as_bool) == Some(true);
            Ok(TestConnectionResult {
                ok: valid,
                latency_ms: Some(latency),
                version: body
                    .get("version")
                    .and_then(|v| v.as_str())
                    .map(String::from),
                error: if valid {
                    None
                } else {
                    Some("endpoint did not identify as AgentGuard".to_string())
                },
            })
        }
        Ok(resp) => Ok(TestConnectionResult {
            ok: false,
            latency_ms: Some(started.elapsed().as_millis() as u64),
            version: None,
            error: Some(format!("HTTP {}", resp.status())),
        }),
        Err(e) => Ok(TestConnectionResult {
            ok: false,
            latency_ms: None,
            version: None,
            error: Some(e.to_string()),
        }),
    }
}

#[tauri::command]
async fn get_diagnostics_logs(state: State<'_, AppState>) -> Result<Value, String> {
    state
        .request_json(Method::GET, "/__agentguard/diagnostics/logs", None, None)
        .await
}

#[tauri::command]
async fn export_activity(
    filters: ExportFilters,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let mut query: Vec<(String, String)> = Vec::new();
    if let Some(v) = filters.search {
        query.push(("search".into(), v));
    }
    if let Some(v) = filters.decision {
        query.push(("decision".into(), v));
    }
    if let Some(v) = filters.agent {
        query.push(("agent".into(), v));
    }
    if let Some(v) = filters.route {
        query.push(("route".into(), v));
    }

    let (raw_base_url, token) = {
        let cfg = state.config.read().await;
        (cfg.url.clone(), cfg.inspection_token.clone())
    };
    let base_url = validate_loopback_engine_url(&raw_base_url)?;
    let mut req = state
        .http
        .get(format!("{base_url}/__agentguard/activity/export"))
        .query(&query);
    if let Some(tok) = token.filter(|t| !t.trim().is_empty()) {
        req = req.header("x-agentguard-token", tok);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("export_failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("export_failed: HTTP {}", resp.status()));
    }
    let csv = resp
        .text()
        .await
        .map_err(|e| format!("export_read_failed: {e}"))?;
    let out_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tokio::fs::create_dir_all(&out_dir)
        .await
        .map_err(|e| e.to_string())?;
    let out_path = out_dir.join("agentguard-activity-export.csv");
    tokio::fs::write(&out_path, csv)
        .await
        .map_err(|e| e.to_string())?;

    Ok(json!({ "path": out_path.to_string_lossy() }))
}

/// Optional helper to forward live engine events to the frontend channel `agentguard://event`.
#[allow(dead_code)]
pub fn emit_live_event(app: &AppHandle, payload: Value) -> Result<(), String> {
    app.emit("agentguard://event", payload)
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState::new())
        .invoke_handler(tauri::generate_handler![
            get_dashboard_snapshot,
            list_activity_events,
            get_event_details,
            get_policy_summary,
            update_policy,
            reload_policy,
            set_enforcement_mode,
            get_connections,
            run_connection_diagnostics,
            get_usage_summary,
            get_settings,
            save_settings,
            test_engine_connection,
            get_diagnostics_logs,
            export_activity,
        ])
        .run(tauri::generate_context!())
        .expect("error while running AgentGuard desktop application");
}

#[cfg(test)]
mod security_tests {
    use super::validate_loopback_engine_url;

    #[test]
    fn accepts_ipv4_and_ipv6_loopback_urls() {
        assert_eq!(
            validate_loopback_engine_url("http://127.0.0.1:8080").unwrap(),
            "http://127.0.0.1:8080"
        );
        assert_eq!(
            validate_loopback_engine_url("http://[::1]:8080").unwrap(),
            "http://[::1]:8080"
        );
    }

    #[test]
    fn rejects_non_loopback_and_dns_hosts() {
        for url in [
            "http://example.com:8080",
            "http://192.168.1.10:8080",
            "http://10.0.0.2:8080",
            "https://8.8.8.8",
        ] {
            assert!(validate_loopback_engine_url(url).is_err(), "accepted {url}");
        }
    }

    #[test]
    fn rejects_credentials_paths_queries_and_fragments() {
        for url in [
            "http://user:pass@127.0.0.1:8080",
            "http://127.0.0.1:8080/private",
            "http://127.0.0.1:8080/?token=x",
            "http://127.0.0.1:8080/#fragment",
            "file:///tmp/agentguard",
        ] {
            assert!(validate_loopback_engine_url(url).is_err(), "accepted {url}");
        }
    }
}
