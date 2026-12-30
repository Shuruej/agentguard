# AgentGuard Desktop

![AgentGuard](../docs/brand/assets/wordmark-horizontal-light-crop.jpg)

The application icon, browser favicons and logo usage follow the [AgentGuard brand guidelines](../docs/brand/BRAND_GUIDELINES.md).

AgentGuard Desktop is an optional local control and inspection surface for the AgentGuard Node.js engine. It is not the enforcement engine.

## Connected functionality

- Overview: live engine health, retained audit counters, enforcement mode and recent events.
- Activity: server-side search and decision filtering, event evidence, and filtered CSV export.
- Policies: observe/enforce mode plus loop-detection and write-deduplication enable switches. Route policies are displayed read-only.
- Connections: configured HTTP API and HTTP MCP endpoints, plus an explicit upstream diagnostics probe.
- Usage: all-time audit counters for blocked, would-block, duplicate-write and loop events.
- Settings: local loopback engine URL and optional in-memory inspection-token replacement.

The dashboard refreshes its snapshot every 10 seconds while visible. It does not probe the configured upstream on each refresh; upstream probing happens only when Diagnostics is explicitly run.

## Explicit capability boundaries

This build does not implement automatic API/OpenAPI discovery, MCP server/tool enumeration, arbitrary route/rate/budget authoring, historical time-series analytics, per-agent cost attribution, or retained diagnostics logs. The UI labels these as unavailable instead of presenting fabricated values. Automatic policy discovery remains a separate optional beta capability and is not enabled by this desktop build.

The engine remains the sole enforcement authority. The desktop application only calls authenticated local inspection endpoints and selected policy/mode control endpoints. It does not intercept traffic itself.

## Security model

- Engine URLs must be literal loopback IPs (127.0.0.1 or ::1) using HTTP or HTTPS. DNS names, remote hosts, credentials, URL paths, query strings and fragments are rejected.
- The inspection token is sent only in the x-agentguard-token header to the validated loopback engine.
- The token is held in process memory and is never written to desktop settings.
- The saved engine URL and display settings live in the OS user app-config directory.
- The frontend uses a restrictive Tauri Content Security Policy, no inline JavaScript, and no third-party CDN/font dependency.
- The frontend does not make direct network requests. Rust performs the loopback HTTP calls.

Keep the engine inspection endpoint private. Do not publish it through a public reverse proxy or expose the inspection token in logs, shell history, screenshots or support bundles.

## Requirements

For the engine:
- Node.js 22.13.0 or newer.
- A configured AgentGuard instance with an inspection token.
- The engine must listen on a loopback interface for desktop use.

For the packaged desktop app:
- Windows 10/11 with Microsoft Edge WebView2 Runtime.
- The MSI installs the desktop companion only. The Node.js engine is installed and run separately.

For building from source:
- Node.js 22.13.0 or newer.
- Rust toolchain and Tauri 2 Windows prerequisites (including WebView2 and WiX for MSI bundling).

## Build

From the repository root:

    npm ci
    npm run build
    npm test
    npm audit

Then build the desktop MSI:

    cd dashboard
    npm ci
    npm run build
    cd src-tauri
    cargo test
    cd ..
    npm run tauri -- build --bundles msi

The release installer is written under dashboard/src-tauri/target/release/bundle/msi/.

A repeatable combined build is available at dashboard/Build-Production.ps1. It runs the engine checks, dashboard build, Rust tests and Tauri MSI packaging.

## Run locally

1. Copy agentguard.config.example.json to a private local config file such as agentguard.runtime.json.
2. Set a strong random inspectionToken and confirm the listener uses a local port.
3. Start the engine with node dist/cli.js start --config agentguard.runtime.json.
4. Launch AgentGuard Desktop and connect to http://127.0.0.1:<listenPort>.
5. Paste the inspection token. It is not saved and must be re-entered after restarting the app.

For this repository's Windows development setup, dashboard/Run-AgentGuard.ps1 starts the configured local engine if necessary and opens the release desktop executable. It reads the ignored local agentguard.runtime.json; never commit that file.

## Verification status

The desktop build is a release-candidate artifact, not a stable security certification. Independent Gemini/Claude review, cross-platform CI for this exact candidate, deployment-specific egress validation and final stable-release integrity steps remain separate gates. See the repository-level RELEASE_CHECKLIST.md and RELEASE_EVIDENCE.md.
