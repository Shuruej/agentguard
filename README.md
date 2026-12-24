# AgentGuard

**Deterministic safety and resource controls for AI agents.**

AgentGuard is a self-hosted HTTP reverse proxy and Node.js middleware that sits between AI agents and the APIs or HTTP-based MCP servers they use. It applies predictable controls to repeated actions, request volume, daily spend, and configured validation rules, without requiring an LLM in the enforcement path.

> **Release candidate:** `v1.0.0-rc.1` · **License:** MIT · **Status:** seeking independent developer testing

This is an early release candidate, not a security-certified product. The current test suite and official MCP SDK integration test pass, but independent security review is still needed.
Drop AgentGuard in front of **any backend/API or HTTP MCP server**:

- **Standalone reverse proxy:** `agentguard start --config agentguard.config.json`
- **Importable Node.js middleware:** `createAgentGuard(config, store).middleware`

No Docker, Redis, or cloud account is required. State is persisted in a local
SQLite database through a `Store` interface.

---

## Features

| Feature | Behavior |
| --- | --- |
| Modes | `observe` logs `would_block` and lets traffic pass; `enforce` blocks with HTTP status and headers |
| Identity tagging | `verified_agent`, `unverified_agent`, `unverified_bot`, `human`; verified `x-agent-id` values are scoped to the API-key hash |
| MCP lifecycle exemption | JSON-RPC lifecycle methods (`initialize`, `notifications/initialized`, `tools/list`, `resources/list`, `prompts/list`, `ping`) are exempt from rate limits when MCP support is enabled |
| Semantic loop detection | Sliding-window Jaccard similarity over POST bodies and GET query strings; blocks with `429`, `Retry-After` and an agent-readable instruction |
| Duplicate write guard | Blocks identical repeat mutating calls (`POST`/`PUT`/`PATCH`/`DELETE` and MCP `tools/call`) with `409`, unless an `Idempotency-Key` is provided |
| Per-route caps and daily budget | Route rate limits and a SQLite-persisted daily budget limit |
| Validation hooks | Route-level `block` or fail-closed webhook validation; webhook receives a reduced request context and must return `2xx` with `{ "allow": true }` |
| Inspection endpoints | `GET /__agentguard/health`, `/stats`, and `/events?limit=50`; localhost-only unless protected by `inspectionToken` |

---

## Install, build and test

Requires Node.js **22.5 or newer**.

```bash
npm ci
npm run build
npm test
npm run test:mcp
```

## Quick start

```bash
node dist/cli.js init --config agentguard.config.json
# Edit targetUrl and verifiedKeys in the generated file.
node dist/cli.js doctor --config agentguard.config.json
# Machine-readable output for scripts and AI agents:
node dist/cli.js doctor --config agentguard.config.json --json
node dist/cli.js start --config agentguard.config.json
```

Inspection endpoints are served on the proxy port:

- `GET /__agentguard/health`
- `GET /__agentguard/stats`
- `GET /__agentguard/events?limit=50`

---

## Security model and coverage boundaries

AgentGuard enforces controls **only on requests that actually pass through its
HTTP reverse proxy or through middleware installed on the relevant application
routes**. Operators must ensure agents cannot bypass that enforcement path.

AgentGuard v1.0 covers:

- HTTP/HTTPS requests forwarded through the configured reverse proxy.
- Requests that pass through the Node.js middleware where it is mounted.
- HTTP-based MCP JSON-RPC messages sent through those protected routes.
- Request-level budgets, route limits, duplicate-write detection, loop detection
  and configured route validation.

AgentGuard v1.0 does **not** directly intercept or control:

- Shell commands, child processes, terminal access or local code execution.
- Direct filesystem reads/writes, local browser automation or desktop actions.
- MCP over stdio or other non-HTTP transports.
- Direct API/SDK/network calls that bypass the proxy or middleware.
- Database connections or cloud actions that do not traverse a protected route.

A local agent can bypass a proxy if it retains an unrestricted direct network
path. Use network egress controls, OS/container permissions and backend
authorization to close those paths. AgentGuard is an enforcement layer, not a
replacement for least-privilege credentials or authorization in the backend.

Validation hooks are configured per route. A custom webhook can inspect an MCP
JSON-RPC body and apply tool-specific decisions, but v1.0 does not include a
built-in per-tool permission language or a global agent identity/reputation
network.

Webhook redirects are rejected. Administrators must still configure webhook
destinations they trust and apply appropriate outbound network restrictions;
redirect blocking alone is not a complete SSRF or egress-control solution.

The configured upstream receives the request headers that AgentGuard forwards.
Treat upstreams and credentials accordingly.

---

## Help test the release candidate

If you build MCP servers or agent-driven APIs, please try AgentGuard against a local test service before using it with production credentials or consequential operations.

1. Install dependencies and run the build and automated tests.
2. Start with `observe` mode and run `agentguard doctor`.
3. Route a local HTTP API or Streamable HTTP MCP server through AgentGuard.
4. Exercise normal calls, repeated mutating calls, retries, rate limits, budget limits, webhook rejection, and upstream failures.
5. Report reproducible bugs, compatibility problems, false positives, latency, and bypass paths through GitHub Issues.

Please include your Node.js version, operating system, minimal configuration, reproduction steps, and redacted logs. Never include API keys, tokens, customer data, or production secrets.
## License

MIT
