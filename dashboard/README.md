# AgentGuard Desktop

An optional local desktop companion for the AgentGuard Node.js/TypeScript engine.

## What it does

- Connects to an already-running AgentGuard instance.
- Reads the authenticated `/__agentguard/health`, `/__agentguard/stats` and `/__agentguard/events?limit=50` endpoints.
- Displays retained-window request totals, enforcement mode, recent audit events and block reasons.
- Persists only the local engine URL and polling interval in the operating-system user's app config directory.
- Keeps the inspection token in application memory only. It is not written to settings or logs.

## What it does not do

- It does not start, stop, or configure the AgentGuard engine.
- It does not implement policy decisions or write to the engine database.
- It does not change observe/enforce mode or any route policy.
- It does not expose a network listener or connect to remote hosts.
- It does not provide an all-time audit history. The engine's event endpoint is bounded by its retention policy and the dashboard requests only the latest 50 events.

The existing Node.js/TypeScript engine remains the sole enforcement authority. The CLI works independently and does not require this dashboard.

## Requirements

- Node.js 22.13+
- Rust 1.97 or newer
- Tauri 2 prerequisites for your operating system
- A running local AgentGuard instance with `inspectionToken` configured

## Development

From this directory:

```powershell
npm install
npm run tauri dev
```

Production frontend build:

```powershell
npm run build
```

Rust checks:

```powershell
cd src-tauri
cargo check
cargo test
```

## Connect

1. Start AgentGuard with its normal CLI and config.
2. Open AgentGuard Desktop.
3. Enter the local listener URL, normally `http://127.0.0.1:8080`.
4. Paste the `inspectionToken` value from the AgentGuard config.
5. Select Connect.

The dashboard accepts loopback URLs only. The inspection token is sent only as `x-agentguard-token` to the local inspection endpoints. A 401 is shown separately from an unavailable engine.

## Security notes

- Keep the AgentGuard inspection endpoint private; do not expose it through a public edge proxy.
- The dashboard intentionally uses read-only inspection endpoints.
- The token is not persisted. Re-enter it after restarting the desktop app.
- Do not place credentials in the engine URL.
