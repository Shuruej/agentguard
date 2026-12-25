# AgentGuard

**A lightweight execution-safety gateway for AI agent developers.**

AgentGuard is a free, open-source, self-hosted HTTP reverse proxy and Node.js middleware for independent AI-agent developers and small AI automation teams. It sits between an agent and the APIs or HTTP-based MCP servers it uses, applying deterministic controls against repeated actions, runaway request volume, uncontrolled daily spend, and invalid requests. Enforcement does not depend on an LLM.

> **Current branch:** `hardening/rc3` (unreleased) | **Latest tag:** `v1.0.0-rc.2` · **License:** MIT · **Status:** seeking independent developer testing

This is an early release candidate, not a security-certified product. The RC3 branch hardens conflicting credential handling, pending/uncertain write retention, MCP request encoding and aggregate request-body buffering. Independent security review is still needed.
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
| Identity tagging | `verified_agent`, `unverified_agent`, `unverified_bot`, `human`; conflicting `Authorization` and `x-api-key` credentials are rejected with HTTP 400; verified `x-agent-id` values are scoped to the API-key hash |
| MCP lifecycle exemption | JSON-RPC lifecycle methods are exempt from rate limits; batch arrays are rejected on paths containing an `mcp` segment; MCP requests require UTF-8 JSON and reject non-identity `Content-Encoding` with HTTP 415 |
| Canonical paths | Policy matching and upstream forwarding use the same normalized path: percent-decoded, lowercase, duplicate slashes collapsed, dot segments resolved, and trailing slash removed. Encoded separators and ambiguous control/delimiter bytes are rejected with HTTP 400. |
| Unmatched routes | `defaultPolicy: "allow" | "deny"`; defaults to `allow` for backward compatibility, and `agentguard doctor` warns. Use `deny` to reject paths without an explicit route. |
| Semantic loop detection | Sliding-window Jaccard similarity over POST bodies and GET query strings; blocks with `429`, `Retry-After` and an agent-readable instruction |
| Duplicate write guard | Tracks writes as `pending`, `committed`, or `uncertain`; blocks active duplicates with `409`. A completed upstream `2xx` commits, a `4xx` releases, and a `5xx`/timeout/socket error remains uncertain. |
| Idempotency-Key | Does not disable duplicate protection. The key is scoped to principal + route + payload; reusing a key with a different payload returns `422 idempotency_key_conflict`. |
| Per-route caps and daily budget | Route rate limits and a SQLite-persisted daily budget limit |
| Reverse-proxy request-body resource limits | 10 MiB per body, 64 MiB aggregate buffered bodies and 32 concurrent body reads; excess in-flight load receives HTTP 503 with Retry-After |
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

## Write reservations and Idempotency-Key

A mutating request is reserved as `pending` before validation and forwarding so concurrent duplicates cannot race through the proxy. After the upstream outcome is known:

- Upstream `2xx`: reservation becomes `committed` for `writeDedupWindowSec`.
- Upstream `4xx`: reservation is released, allowing a corrected or legitimate retry.
- Upstream `5xx`, timeout, socket failure, or an indeterminate response: reservation becomes `uncertain`; retries are blocked with `409` and the response detail identifies `state=uncertain`.

A timeout does not prove that the upstream failed to perform its side effect. Pending and uncertain reservations remain protected beyond writeDedupWindowSec and are not removed by routine pruning. Committed and released records are pruned after 24 hours. Operators should reconcile an uncertain operation with the upstream system before retrying it.

An `Idempotency-Key` is recorded alongside the principal, route and payload hash. Reusing the same key with a different payload returns HTTP `422`. Repeating an already-reserved payload remains blocked even if a client supplies a new or random key. AgentGuard does not replay a previously stored upstream response; the upstream service should also implement its own idempotency contract for consequential writes.

## Path normalization

AgentGuard canonicalizes the incoming path once and uses that exact canonical path for both route policy evaluation and upstream forwarding. Canonicalization lowercases paths, safely decodes and URI-re-encodes percent-encoding, collapses repeated slashes, resolves POSIX dot segments and removes trailing slashes except for the root path. Encoded slash/backslash, null bytes, encoded query/fragment delimiters and malformed percent-encoding are rejected. Configure route paths in lowercase. This deliberately makes path matching case-insensitive and can change behavior for case-sensitive upstream applications; test route compatibility before deployment.

JSON-RPC batch arrays are not supported on MCP routes. Send one JSON-RPC request per HTTP request. MCP routes reject compressed request bodies and require valid UTF-8 JSON. A UTF-8 BOM is accepted for parsing; UTF-16 and malformed JSON bodies are rejected. Paths containing an mcp segment are treated as MCP routes.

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

The aggregate request-body buffer limits apply to the standalone reverse proxy. For middleware deployments, configure the host application body parser with appropriate size and concurrency limits; pre-parsed request bodies are allocated by the host application.

A local agent can bypass a proxy if it retains an unrestricted direct network
path. Use network egress controls, OS/container permissions and backend
authorization to close those paths. AgentGuard is an enforcement layer, not a
replacement for least-privilege credentials or authorization in the backend.

Validation hooks are configured per route. A custom webhook can inspect an MCP
JSON-RPC body and apply tool-specific decisions; per-tool policy logic must be implemented in the configured webhook.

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
