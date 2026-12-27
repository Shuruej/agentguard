use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardSettings {
    pub engine_url: String,
    pub poll_interval_ms: u64,
}

impl Default for DashboardSettings {
    fn default() -> Self {
        Self {
            engine_url: "http://127.0.0.1:8080".into(),
            poll_interval_ms: 3000,
        }
    }
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| format!("Cannot create settings directory: {e}"))?;
    Ok(dir.join("dashboard-settings.json"))
}

#[tauri::command]
pub fn load_settings(app: AppHandle) -> Result<DashboardSettings, String> {
    let path = settings_path(&app)?;
    if !path.exists() {
        return Ok(DashboardSettings::default());
    }
    let raw =
        fs::read_to_string(path).map_err(|e| format!("Cannot read dashboard settings: {e}"))?;
    let settings: DashboardSettings =
        serde_json::from_str(&raw).map_err(|e| format!("Dashboard settings are invalid: {e}"))?;
    validate_settings(&settings)?;
    Ok(settings)
}

#[tauri::command]
pub fn save_settings(
    app: AppHandle,
    settings: DashboardSettings,
) -> Result<DashboardSettings, String> {
    validate_settings(&settings)?;
    let path = settings_path(&app)?;
    let temp = path.with_extension("json.tmp");
    let data = serde_json::to_vec_pretty(&settings).map_err(|e| e.to_string())?;
    fs::write(&temp, data).map_err(|e| format!("Cannot write settings: {e}"))?;
    fs::rename(&temp, &path).map_err(|e| format!("Cannot replace settings: {e}"))?;
    Ok(settings)
}

pub fn validate_settings(settings: &DashboardSettings) -> Result<(), String> {
    let parsed = url::Url::parse(&settings.engine_url)
        .map_err(|_| "Engine URL must be a valid URL".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Engine URL must use HTTP or HTTPS".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Do not put credentials in the engine URL".into());
    }
    if parsed.path() != "/" || parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(
            "Engine URL must contain only the local origin, without a path, query, or fragment"
                .into(),
        );
    }
    let host = parsed.host_str().unwrap_or_default().to_ascii_lowercase();
    let local = host == "localhost"
        || host == "::1"
        || host == "[::1]"
        || host == "127.0.0.1"
        || host.starts_with("127.");
    if !local {
        return Err("The desktop dashboard only connects to a loopback AgentGuard listener".into());
    }
    if settings.poll_interval_ms < 1000 || settings.poll_interval_ms > 60000 {
        return Err("Polling interval must be between 1000 and 60000 milliseconds".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(url: &str) -> DashboardSettings {
        DashboardSettings {
            engine_url: url.into(),
            poll_interval_ms: 3000,
        }
    }

    #[test]
    fn accepts_loopback_origins() {
        assert!(validate_settings(&settings("http://127.0.0.1:8080")).is_ok());
        assert!(validate_settings(&settings("http://localhost:8080")).is_ok());
        assert!(validate_settings(&settings("https://[::1]:8080")).is_ok());
    }

    #[test]
    fn rejects_non_loopback_hosts() {
        assert!(validate_settings(&settings("https://example.com")).is_err());
        assert!(validate_settings(&settings("http://192.168.1.10:8080")).is_err());
    }

    #[test]
    fn rejects_credentials_and_non_origin_urls() {
        assert!(validate_settings(&settings("http://user:pass@127.0.0.1:8080")).is_err());
        assert!(validate_settings(&settings("http://127.0.0.1:8080/path")).is_err());
        assert!(validate_settings(&settings("http://127.0.0.1:8080/?token=x")).is_err());
    }

    #[test]
    fn rejects_unsafe_poll_intervals() {
        let mut config = settings("http://127.0.0.1:8080");
        config.poll_interval_ms = 100;
        assert!(validate_settings(&config).is_err());
    }
}
