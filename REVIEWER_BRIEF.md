# Independent review brief: AgentGuard 1.0.0-rc.3

## Exact commit for fresh independent review

Review only this source commit and its tree:
- Repository: https://github.com/agi-guard/agentguard
- Branch: hardening/rc3-high-fix
- Commit: f02cb844bcedf6149663464f655d584d774233d1

Earlier Gemini and Claude reviews were against older commits. Verify the remediation commits and tests, but do not treat prior review results as a pass for this commit. Report only reproducible findings with severity, file/line, impact, and a concrete reproduction. Do not modify the repository.

Review this exact source candidate and its Windows x64 desktop companion. Do not make changes or silently fix issues during the review. Report findings first so they can be reconciled against one source of truth.

## Review goals

1. Find security vulnerabilities, bypasses, correctness defects, race conditions, data-loss paths and misleading product claims.
2. Verify that the proxy remains the only enforced path and identify direct-network, shell, browser, database, socket and alternate MCP bypasses.
3. Independently reproduce the core behavior and the desktop IPC/control flows.
4. Challenge assumptions in the tests. Do not treat a green test suite or doctor report as proof of deployment security.

## Required review areas

### Core proxy and policy
- Authentication and agent identity binding.
- Default-deny behavior and unmatched routes.
- Observe/enforce transitions and atomic config persistence.
- Exact budget arithmetic, reservation atomicity, concurrency and SQLite contention.
- Rate limits, semantic-loop detection and write deduplication, including each global enable switch.
- Idempotency semantics and safe retries.
- Header filtering, SSRF, redirects, DNS rebinding, path encoding, Unicode and numeric precision.
- Shutdown behavior, memory growth, TLS/HTTP2 and upstream failures.

### MCP and integrations
- MCP initialize, notifications, cancellation, tool calls and protocol lifecycle exemptions.
- HTTP MCP transport compatibility and error handling.
- Webhook authentication, redirects, body coverage and secret handling.
- Confirm that discovery is not silently enabled. Automatic API/OpenAPI and HTTP MCP discovery is optional beta, disabled by default, and must require human review before applying suggested policies.

### Desktop companion
- Loopback URL validation in Rust; reject DNS names and non-loopback addresses.
- Inspection-token handling, memory-only behavior and absence from saved settings/logs/exports.
- Tauri IPC argument validation and command registration.
- Settings save/test behavior and engine identity verification.
- Mode and policy toggles, server-side activity filtering, event detail retrieval and filtered CSV export.
- CSV formula injection and export limits.
- CSP, external resource loading, frontend network access and local inspection API exposure.
- Check that unsupported discovery, historical analytics and cost attribution are labelled unavailable, not fabricated.

### Packaging and operations
- Node engine package contents, dependency install scripts and CLI startup.
- Windows MSI contents, version metadata, install/uninstall behavior and WebView2 requirements.
- Launcher process lifecycle, environment variable propagation, duplicate-engine protection and logs.
- Deployment egress controls needed to prevent bypassing AgentGuard.

## Commands to run

From repository root:

    npm ci
    npm run build
    npm test
    npm audit
    node dist/cli.js doctor --config <private-config-path> --json

For the desktop:

    cd dashboard
    npm ci
    npm audit
    npm run build
    cd src-tauri
    cargo fmt --check
    cargo clippy --all-targets -- -D warnings
    cargo test
    cd ..
    npm run tauri -- build --bundles msi

Do not paste private config, inspection tokens, API keys or customer data into the review report.

## Required report format

For each finding include:
- Severity: P0 / P1 / P2 / P3.
- Exact file and line or function.
- Preconditions and realistic impact.
- Minimal reproduction or test.
- Whether it affects the engine, desktop client, packaging or deployment.
- Recommended fix and regression test.

Also provide:
- Tests and commands actually run, with pass/fail counts.
- Any skipped checks and why.
- A list of remaining bypass paths.
- A clear final verdict: block release / acceptable for further verification / ready for release.

A clean report must distinguish code-level protection from deployment controls. AgentGuard cannot prevent bypasses that the host/network still permits.
