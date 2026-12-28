# Desktop IPC contract

The Tauri frontend invokes only the command names registered in src-tauri/src/lib.rs.

| Command | Purpose |
|---|---|
| get_dashboard_snapshot | Authenticated engine snapshot for overview, activity, policy, connection and usage views. |
| list_activity_events(filters) | Server-side activity search/decision/agent/route filtering. |
| get_event_details(id) | Retrieve one retained event and its decision evidence. |
| get_policy_summary | Read configured route and guard policy state. |
| update_policy(patch) | Update only supported loop-detection and write-deduplication enable flags. |
| reload_policy | Ask the engine to reload its configured policy file. |
| set_enforcement_mode(mode) | Persist observe or enforce through the engine control endpoint. |
| get_connections | Read configured API/MCP endpoint information. |
| run_connection_diagnostics | Explicitly probe the configured upstream and return diagnostics. |
| get_usage_summary(range) | Read engine usage counters. Historical time slicing is not currently exposed. |
| get_settings | Load validated desktop settings and authentication status. |
| save_settings(settings) | Validate loopback URL, verify authenticated AgentGuard health, then persist non-secret settings. |
| test_engine_connection(url, inspectionToken) | Test a candidate loopback URL using the supplied or in-memory token. |
| get_diagnostics_logs | Return the engine's explicit log-retention availability note. |
| export_activity(filters) | Write a filtered, spreadsheet-safe CSV export under the OS app-data directory. |

## Security invariants

- Every engine URL is validated as a literal loopback IP before a request is made. DNS hostnames and non-loopback addresses are rejected.
- No URL credentials, path, query or fragment are accepted.
- The inspection token is sent only as x-agentguard-token and is never persisted in desktop-settings.json.
- The frontend has no direct network fetch path; engine requests are made by Rust.
- Policy/mode mutation is delegated to the engine. The desktop process is not an enforcement authority.
- The Node inspection API validates request shape and only accepts the documented mutation fields.
