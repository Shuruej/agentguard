# AgentGuard

<p align="center">
  <img src="docs/brand/assets/wordmark-horizontal-light-crop.jpg" alt="AgentGuard" width="620" />
</p>

[Brand guidelines and logo assets](docs/brand/BRAND_GUIDELINES.md)

**Open-source execution-safety tool for AI-agents.**

AgentGuard is a free, open-source, self-hosted HTTP reverse proxy and Node.js middleware that sits between AI-agents and the APIs or HTTP-based MCP servers they use, applying deterministic controls against repeated actions, runaway request volume, uncontrolled daily spend, and invalid requests. Enforcement does not depend on an LLM.

## Try it quickly

```bash
git clone --branch v1.0.0-beta.1 https://github.com/agi-guard/agentguard.git
cd agentguard
npm ci
npm run build
node dist/cli.js version
# agentguard 1.0.0-beta.1
node dist/cli.js init --config agentguard.config.json
node dist/cli.js doctor --config agentguard.config.json
```

Start in `observe` mode, add your real routes and verified keys, then review `would_block` events before enabling enforcement. A runnable Streamable HTTP MCP server example is in [`examples/express-mcp-server.mjs`](examples/express-mcp-server.mjs).

> **Release:** `AgentGuard Beta` (`v1.0.0-beta.1`) | **License:** MIT | **Status:** public beta; seeking developer testing

> **Feedback:** [Report a bug](https://github.com/agi-guard/agentguard/issues/new/choose) | [Discussions](https://github.com/agi-guard/agentguard/discussions) | [Beta launch and free distribution plan](BETA_LAUNCH_PLAN.md)

This is an early beta, not a security-certified product or a production security guarantee. The beta includes the RC3 hardening pass, which addresses review findings across identity binding, Unicode and lossless request fingerprints, fail-closed route defaults, webhook request representation, strict configuration validation, path normalization, inspection access and request-body resource limits. It also adds soak and transport smoke tests. Independent security review is still needed. See [Changelog](CHANGELOG.md) for release-candidate changes. Release acceptance gates are tracked in [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md). Verification methodology and evidence retention rules are documented in [evidence/README.md](evidence/README.md), with the current release measurements in [RELEASE_EVIDENCE.md](RELEASE_EVIDENCE.md).

Drop AgentGuard in front of **any backend/API or HTTP MCP server**:

- **Standalone reverse proxy:** `agentguard start --config agentguard.config.json`
- **Importable Node.js middleware:** `createAgentGuard(config, store).middleware`

No Docker, Redis, or cloud account is required. State is persisted in a local
SQLite database using the pinned `better-sqlite3` native runtime driver through a `Store` interface. The native driver adds an install-time binary, but avoids Node's experimental built-in SQLite API. WAL commits use SQLite `synchronous=FULL` so write reservations are durable before upstream requests are sent.

---

## Features

| Feature | Behavior |
| --- | --- |
| Modes | `observe` logs `would_block` and lets traffic pass; `enforce` blocks with HTTP status and headers |
| Identity tagging | `verified_agent`, `unverified_agent`, `unverified_bot`, `human`; optional `requireVerifiedKeys: true` rejects missing or unknown API keys with HTTP 401 before they can create principals, including in observe mode; conflicting `Authorization` and `x-api-key` credentials are rejected with HTTP 400; verified `x-agent-id` values are scoped to the API-key hash |
| MCP lifecycle and tool safety | JSON-RPC lifecycle methods receive duplicate-write and semantic-loop exemptions only on recognized MCP routes; configured route rate limits, budgets and validation still apply. A configured `POST` MCP route's rate cap also applies to session `DELETE` requests at the same path; a wildcard-method route can cap all methods explicitly. Ordinary REST routes cannot obtain MCP handling by sending MCP-shaped JSON. Batch arrays are rejected; MCP requests require UTF-8 JSON and identity content encoding. Protocol retrieval methods (including resource-template listing) are reads; `tools/call` is a write by default unless its exact name is in `mcp.readOnlyTools`. |
| Canonical paths | Policy matching uses a lowercase canonical path that accounts for percent-decoded separators, servlet matrix parameters, and trailing dot/space variants. Upstream forwarding preserves the original encoded request path and casing. Encoded slashes are supported and remain encoded upstream; backslashes, null bytes, encoded query/fragment delimiters and malformed percent-encoding are rejected with HTTP 400. |
| Unmatched routes | Generated configuration defaults to `defaultPolicy: "deny"`. Configurations that omit `defaultPolicy` retain `"allow"` for backward compatibility, and `agentguard doctor` warns. |
| Semantic loop detection | Optional sliding-window Jaccard similarity, disabled by default to avoid false positives on polling and pagination. Enable `semanticLoopDetection: true` only on routes where repeated similar requests are genuinely unsafe. |
| Duplicate write guard | Tracks writes as `pending`, `committed`, `released`, or `uncertain`; blocks active duplicates with `409`. A completed upstream `2xx` commits; non-`2xx` outcomes remain uncertain by default. Explicitly `readOnly: true` non-MCP HTTP routes skip duplicate-write reservations; MCP operations remain protected by protocol classification or the exact tool allowlist. |
| Idempotency-Key | Does not disable duplicate protection. The key is scoped to principal + route + payload; reusing a key with a different payload returns `422 idempotency_key_conflict`. |
| Per-route caps and daily budget | Route rate limits and a SQLite-persisted daily budget limit |
| Reverse-proxy request-body resource limits | 10 MiB per body, 64 MiB aggregate buffered bodies and 32 concurrent body reads; read slots are released as soon as the request body is received, while aggregate buffer accounting remains until the upstream request body has been flushed (not for the lifetime of a streaming response); stalled bodies time out and release capacity; excess in-flight body reads receive HTTP 503 with Retry-After |
| Validation hooks | Route-level `block` or fail-closed webhook validation. Webhook origins must be explicitly allowlisted; DNS names resolving to non-public IPs are rejected and validated DNS addresses are pinned. Redirects are rejected and validator responses are capped at 64 KiB. |
| Inspection endpoints | `GET /__agentguard/health`, `/stats`, and `/events?limit=50`; requires `inspectionToken` from every client; without a configured token, inspection endpoints return 401. The token is compared in constant time and never forwarded upstream. Do not expose inspection routes through a public edge proxy. |

---

## Configuration

The generated starter configuration is deliberately non-disruptive: `mode` starts as `observe`, unmatched routes use `defaultPolicy: "deny"`, `routes` and `verifiedKeys` start empty, `requireVerifiedKeys` defaults to `false` for compatibility, and MCP HTTP handling is enabled for `/mcp`. For a protected deployment, configure real `verifiedKeys` and set `requireVerifiedKeys: true`; this rejects unauthenticated and unknown-key traffic even in observe mode. This authentication gate is intentionally not observational. Observe mode records `would_block` decisions but does not enforce ordinary policy violations. Add explicit route rules and verified API keys, run `agentguard doctor`, inspect the decisions, then switch to `mode: "enforce"` when the policy matches your application. Protocol-invalid MCP requests and conflicting credentials remain hard errors.

Every supported setting can be overridden in the JSON config. Global defaults cover the general budget, rate window, semantic-loop threshold, write-deduplication window, listener, upstream timeout, database path, explicit MCP paths (default `/mcp`), the exact `mcp.readOnlyTools` allowlist and `webhookAllowedOrigins`. Webhook validation requires an exact scheme/host/port origin in that allowlist. Route-level settings override the global rate window and add per-route request limits, costs and validation. Unknown keys and invalid values are rejected instead of silently ignored. See [Configuration reference](CONFIGURATION.md) for the beginner, custom and advanced configuration levels, supported fields, defaults and decision explanations.

## MCP server example

The repository includes a small Express/Streamable HTTP server that runs behind the standalone AgentGuard proxy. Install its example-only dependencies, set an API key, and start it:

```bash
npm ci
npm run build
# Set AGENTGUARD_API_KEY to a non-production test key
node examples/express-mcp-server.mjs
```

The example listens on `http://127.0.0.1:8080/mcp` and protects the backend MCP server on port `3001`. Configure your MCP client to use that URL and send the same `x-api-key` header. It starts in `observe` mode; switch to `enforce` only after checking the example policy.

MCP `tools/call` is protected as a write unless the operator explicitly lists its exact tool name in `mcp.readOnlyTools`. Only add tools whose implementation is guaranteed to have no side effects. An allowlisted tool still consumes configured rate and budget limits and still passes through validation hooks.

## Install, build and test

Requires Node.js **22.13.0 or newer**. Local persistence uses the `better-sqlite3` native SQLite driver; npm installs a platform prebuilt binary when available, and otherwise may require the platform's C/C++ build tools.

```bash
npm ci
npm run build
npm test
npm run test:mcp
```

## Optional desktop dashboard

AgentGuard also includes an optional local Tauri desktop companion in [`dashboard/`](dashboard/README.md). It connects to an already-running engine through the authenticated read-only inspection endpoints. It does not start another engine, change policy, or replace the CLI. The dashboard is separate from the core enforcement path and is not required to run AgentGuard.

## Quick start

```bash
node dist/cli.js init --config agentguard.config.json
# Starter config uses observe mode, deny-by-default routing, no demo routes,
# and a generated private inspection token. Add your own routes and verified keys.
node dist/cli.js doctor --config agentguard.config.json
# Review the warnings, then change mode to "enforce" when ready.
# Machine-readable output for scripts and AI agents:
node dist/cli.js doctor --config agentguard.config.json --json
node dist/cli.js start --config agentguard.config.json
```

If a process or machine stops while a write is in flight, inspect unresolved reservations with `node dist/cli.js writes --config agentguard.config.json`. Verify the upstream system and ensure the original request is no longer in flight before resolving one:

```bash
node dist/cli.js reconcile --config agentguard.config.json --id <write-id> --outcome committed --confirm-upstream-checked
# Or, only if the side effect definitely did not happen:
node dist/cli.js reconcile --config agentguard.config.json --id <write-id> --outcome released --confirm-upstream-checked
```

Releasing refunds the reservation's recorded budget and route-rate slot. Graceful shutdown drains active work for up to 30 seconds before aborting remaining sockets.

## Node.js middleware

For an Express 5 application, load the same config and SQLite store, capture the original request bytes in the body-parser `verify` hook, then mount AgentGuard before application routes:

```js
import express from "express";
import { createAgentGuard } from "./dist/guard.js";
import { createSqliteStore } from "./dist/store.js";
import { loadConfig } from "./dist/config.js";

const config = loadConfig("agentguard.config.json");
const store = createSqliteStore(config.dbPath);
const guard = createAgentGuard(config, store);
const app = express();

function preserveRawBody(req, _res, buffer) {
  req.rawBody = Buffer.from(buffer);
}

app.use(express.json({ verify: preserveRawBody }));
app.use(express.urlencoded({ extended: false, verify: preserveRawBody }));
app.use(guard.middleware);

// Mount application routes after AgentGuard.
```

The raw-body hook preserves the exact bytes for webhook validation and request fingerprinting while leaving the parsed `req.body` available to the application. Configure equivalent body size and timeout limits in your host framework; middleware mode does not control the host server's global body-parser limits.

Inspection endpoints are served on the proxy port and require the generated `x-agentguard-token` header:

- `GET /__agentguard/health`
- `GET /__agentguard/stats`
- `GET /__agentguard/events?limit=50`

If you use the example JSON instead of `agentguard init`, set a private `inspectionToken` of at least 32 characters. Without it, inspection endpoints return `401`.

---

## Write reservations and Idempotency-Key

A mutating request is reserved as `pending` before validation and forwarding so concurrent duplicates cannot race through the proxy. After the upstream outcome is known:

- Upstream `2xx`: reservation becomes `committed` for `writeDedupWindowSec`.
- Upstream non-`2xx` responses, including `4xx`: reservation becomes `uncertain`; retries are blocked with `409` until the upstream outcome is checked. This is conservative because an HTTP status alone does not prove that no side effect occurred.
- A route may set `releaseWriteOn4xx: true` only when the upstream API guarantees that every `4xx` response occurs before any side effect. In that case, a `4xx` releases the reservation and permits a corrected retry.

A timeout does not prove that the upstream failed to perform its side effect. Pending and uncertain reservations remain protected beyond writeDedupWindowSec and are not removed by routine pruning. Committed and released records are pruned after 24 hours. Operators should reconcile an uncertain operation with the upstream system before retrying it.

An `Idempotency-Key` is recorded alongside the principal, route and payload hash. Reusing the same key with a different payload returns HTTP `422`. Repeating an already-reserved payload remains blocked even if a client supplies a new or random key. AgentGuard does not replay a previously stored upstream response; the upstream service should also implement its own idempotency contract for consequential writes.

The duplicate-write fingerprint includes the HTTP method, original encoded path (with caller casing preserved), exact query string and canonical request body. Query parameters are not reordered or semantically normalized because parameter ordering and encoding can be application- or signature-sensitive. Use a stable `Idempotency-Key` and the upstream service's own idempotency contract for consequential operations; do not rely on payload similarity to identify semantically equivalent requests. For MCP `tools/call` requests, the JSON-RPC `id` and SDK-generated `params._meta.progressToken` are excluded because they identify transport progress, not a distinct tool action; other `_meta` fields remain fingerprinted.

## Path normalization

AgentGuard maintains two path representations. Policy matching uses a lowercase canonical path so route controls behave consistently. Upstream forwarding uses a separately validated raw path that preserves the caller's original encoding and casing, which matters for case-sensitive resource IDs and routes. The policy representation decodes percent-encoding, collapses repeated separators, resolves dot segments, strips servlet-style matrix parameters and trims trailing dots/spaces per segment before case-insensitive matching. This deliberately errs toward applying a configured restriction when common upstream stacks may normalize a path into the same resource. The forwarding representation validates but preserves the original raw path exactly, including percent-encoded reserved characters, repeated separators, dot segments, trailing slash and caller casing. Encoded slashes such as GitLab-style `group%2Fproject` identifiers remain encoded on the upstream request. Backslashes, null bytes, encoded query/fragment delimiters, nested encoded traversal/control delimiters and malformed percent-encoding are rejected. Route paths match exactly unless they end in an explicit `*` prefix wildcard; `/` matches only the root path. Configure route paths in lowercase.

JSON-RPC batch arrays are not supported on MCP routes. Send one JSON-RPC request per HTTP request. MCP routes reject compressed request bodies, duplicate JSON object keys and JSON nested beyond 128 container levels, and require valid UTF-8 JSON. A UTF-8 BOM is accepted for parsing; UTF-16 and malformed JSON bodies are rejected. Only paths explicitly listed in `mcp.paths` are treated as MCP routes; the default is `/mcp`.

## Transport and deployment

The built-in listener accepts HTTP/1.1 only. It does not terminate TLS or serve HTTP/2, and it does not negotiate HTTP/2 with upstreams. Put AgentGuard behind a maintained TLS/HTTP/2 edge proxy such as Caddy, Nginx or Envoy; bind AgentGuard to loopback or a private interface and block public access to `__agentguard` inspection paths. A starting Caddy configuration is in `deploy/Caddyfile.example`. AgentGuard forwards upstream responses as streams, including `text/event-stream` responses; the automated suite includes a first-event latency and multi-event SSE regression. AgentGuard can forward to `http://` or `https://` upstreams using HTTP/1.1 and Node.js certificate verification.

Run the 10-minute memory/latency soak with `npm run test:soak`; it then adds a 60-second idle/GC drain to measure retained memory. For an actual deployed TLS/HTTP2 edge, set `AGENTGUARD_EDGE_URL` and run `npm run test:edge` (set `AGENTGUARD_EDGE_API_PATH` if your health route differs). For a trusted HTTPS upstream, set `AGENTGUARD_HTTPS_UPSTREAM_URL` and run `npm run test:https-upstream`. Set `AGENTGUARD_SOAK_MS` and `AGENTGUARD_SOAK_CONCURRENCY` to adjust duration and concurrency. PowerShell examples are in [Contributing](CONTRIBUTING.md). These tests check memory growth and health-endpoint latency; they are not a substitute for a multi-day production soak or real deployment testing through your chosen TLS edge proxy.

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

The verified MCP subset is Streamable HTTP with official SDK coverage for
`tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`
and `prompts/get`. SSE response forwarding and Authorization, `Last-Event-ID`
and `MCP-Protocol-Version` header forwarding have regression coverage. Full
OAuth authorization flows, completion behavior, resumability and legacy SSE
are not independently certified in this release candidate; JSON-RPC batch
arrays are rejected. MCP over stdio remains outside the enforcement boundary.

AgentGuard v1.0 does **not** directly intercept or control:

- Shell commands, child processes, terminal access or local code execution.
- Direct filesystem reads/writes, local browser automation or desktop actions.
- MCP over stdio or other non-HTTP transports.
- Direct API/SDK/network calls that bypass the proxy or middleware.
- Database connections or cloud actions that do not traverse a protected route.

The aggregate request-body buffer limits and receive timeouts apply to the standalone reverse proxy. For middleware deployments, configure the host application body parser with appropriate size, concurrency and timeout limits; pre-parsed request bodies are allocated by the host application.

Audit events are retained for 30 days and settled daily-spend rows for 90 days; pending and uncertain write records remain until reconciled. These retention periods are fixed in this release.

A local agent can bypass a proxy if it retains an unrestricted direct network
path. Use network egress controls, OS/container permissions and backend
authorization to close those paths. AgentGuard is an enforcement layer, not a
replacement for least-privilege credentials or authorization in the backend.

Validation hooks are configured per route. A custom webhook can inspect an MCP
JSON-RPC body and apply tool-specific decisions; per-tool policy logic must be implemented in the configured webhook. The webhook receives the raw request body (including base64 bytes) and query string, so only send it to a destination you trust to process that data.

Webhook destinations must appear in the global `webhookAllowedOrigins` list as exact origins, for example `https://validator.example.com` or `http://127.0.0.1:4100`. Wildcards, paths, credentials and query strings are not accepted in the allowlist entries. AgentGuard resolves DNS names, rejects non-public/special-use answers, and pins a validated address for the actual request to reduce DNS-rebinding risk. Redirects are rejected, and webhook response bodies are limited to 64 KiB.

An explicitly allowlisted literal private IP is an operator-approved exception intended for controlled local/private deployments. Do not add arbitrary private addresses or user-controlled destinations. Prefer a dedicated validator hostname with a public address, and use host/container/firewall egress rules as a second layer.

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

Please include your Node.js version, operating system, minimal configuration, reproduction steps, and redacted logs. Never include API keys, tokens, customer data, or production secrets. See [Contributing](CONTRIBUTING.md) for the test workflow and [Security Policy](SECURITY.md) for private vulnerability reporting.

## Optional desktop companion

A Windows Tauri desktop console is available under dashboard/README.md. Coding agents should follow IF YOU ARE A AI AGENT.md before integrating routes or MCP tools. It connects to the local Node.js engine through authenticated loopback inspection endpoints. It can change observe/enforce mode, toggle the global loop and write-dedup guards, inspect filtered audit events, export CSV, and run explicit upstream diagnostics.

The desktop app is not the enforcement engine and does not intercept traffic. It intentionally does not claim automatic OpenAPI/MCP discovery, arbitrary route-policy authoring, historical analytics or per-agent cost attribution. See dashboard/IPC_CONTRACT.md and its security model before connecting it to an engine.

Build the Windows release candidate with:

    powershell -ExecutionPolicy Bypass -File dashboard/Build-Production.ps1

The MSI installs the desktop companion only. The Node.js engine remains a separately installed/running service.

## License

MIT
