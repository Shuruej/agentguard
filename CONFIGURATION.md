# AgentGuard configuration reference

AgentGuard has three practical configuration levels. They are documentation and workflow levels, not separate runtime editions.

## 1. Starter defaults

Run `agentguard init` to create a safe starter file. It uses:

- `mode: "observe"`: ordinary policy violations are logged as `would_block` while requests continue upstream. This lets a developer inspect compatibility before enforcing rules.
- `defaultPolicy: "deny"`: unmatched routes are treated as policy violations. In observe mode they are reported rather than blocked; in enforce mode they are blocked.
- `routes: []`: no fictional demo endpoints or placeholder webhook URLs are installed. Add rules for the application's real routes.
- `verifiedKeys: []`: no fake API key is presented as a real credential. Add the API keys used by the protected application.
- `requireVerifiedKeys: false`: backward-compatible permissive default. Set to `true` to require a configured key on every request; missing or unknown keys receive HTTP 401 even in observe mode.
- `listenHost: "127.0.0.1"`: local-only listener by default.
- `listenPort: 8080` and `targetUrl: "http://127.0.0.1:3000"` as editable connection examples.
- `dailyBudgetUsd: 5`, `windowSec: 60`, `maxSimilarCalls: 3`, `similarityThreshold: 0.8`, and `writeDedupWindowSec: 60` as starter control thresholds.
- MCP HTTP handling enabled for `/mcp`.
- `webhookAllowedOrigins: []`: no webhook destination is trusted until the operator adds an exact origin.
- A fresh 256-bit inspection token generated for each new config.
- `upstreamTimeoutMs: 120000`, `requestBodyIdleTimeoutMs: 15000`, `requestBodyTimeoutMs: 120000` and `dbPath: "./agentguard.db"`.

The generated config is a starting point, not a claim that these limits fit every workload. Run `agentguard doctor`, inspect `would_block` events, add actual routes and keys, and change `mode` to `enforce` only after reviewing the results.

## 2. Custom configuration

All supported settings are edited in `agentguard.config.json`. Unknown keys and invalid values fail validation; they are not silently ignored.

### Core and identity

| Setting | Default when omitted | Purpose |
| --- | --- | --- |
| `mode` | required | `observe` reports policy decisions; `enforce` blocks them. |
| `targetUrl` | required | HTTP/HTTPS upstream origin. |
| `defaultPolicy` | `allow` for backward compatibility | `deny` blocks unmatched routes in enforce mode. New generated configs choose `deny`. |
| `verifiedKeys` | `[]` | API keys recognized as verified agent credentials. Supply real secrets privately. |
| `requireVerifiedKeys` | `false` | When `true`, every request must present a key from `verifiedKeys`; missing and unknown keys are hard-rejected with HTTP 401 before policy evaluation, including in observe mode. This is an authentication boundary, not an observe-only policy signal. Requires at least one configured key. |
| `agentIdHeader` | `x-agent-id` | Header used to associate requests with an agent identity. Credential and reserved transport headers are rejected. |
| `listenHost` | `127.0.0.1` | Listener interface. Non-loopback listeners require an inspection token of at least 32 characters. |
| `listenPort` | `8080` | Local proxy port. |
| `webhookAllowedOrigins` | `[]` | Exact HTTP(S) origins permitted for route validation webhooks, including port when non-default. No wildcard or path entries. |

### Budgets, rate and repeated actions

| Setting | Default when omitted | Purpose |
| --- | --- | --- |
| `dailyBudgetUsd` | disabled (`undefined`) | Per-principal daily spend ceiling. Set to `0` to disallow positive-cost requests. |
| `windowSec` | `60` | Default rate-limit window used when a route does not specify one. |
| `maxSimilarCalls` | `3` | Number of similar calls tolerated by the semantic loop detector in its sliding window. |
| `similarityThreshold` | `0.8` | Similarity threshold from greater than zero through `1`. |
| `writeDedupWindowSec` | `60` | Window for committed/released write deduplication records. Pending and uncertain writes remain protected beyond this window. |

A route may set `releaseWriteOn4xx: true` only when the upstream API contract guarantees that every 4xx response occurs before any side effect. Otherwise, non-2xx outcomes remain `uncertain` and must be reconciled before retrying.
- upstreamTimeoutMs: optional integer from 1 to 3,600,000 milliseconds. Overrides the global upstream idle timeout for this route; use a larger value for long-running LLM/MCP calls.

### Route-level overrides

Each route may also set upstreamTimeoutMs to an integer from 1 to 3,600,000 milliseconds. This overrides the global upstreamTimeoutMs for that route. It is an upstream socket-inactivity timeout, not a total execution deadline. Use a larger value for long-running LLM generation or MCP tools that may remain silent while working.

If an upstream stream times out or fails after response headers have been sent, AgentGuard aborts the downstream connection. It does not send a clean end-of-stream that could make a truncated SSE/MCP response appear successful. Any associated write remains uncertain and must be reconciled before retrying.


Each entry in `routes` supports:

- `path` (required): canonical route path; matching is exact unless a final `*` explicitly enables prefix matching. A route `/` matches only the root path; trailing slashes are canonicalized to the corresponding exact path.
- `method`: `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`, or `*` (default).
- `maxPerWindow`: positive integer request cap for this route.
- `windowSec`: positive integer window override for this route.
- `costPerCallUsd`: non-negative cost charged to the daily budget.
- `readOnly`: optional boolean, default `false`. For ordinary non-MCP HTTP routes only, explicitly declares that this exact route/method is side-effect-free so duplicate-write reservations are skipped. It never overrides MCP method or `tools/call` protection. Use narrow route rules; do not mark a wildcard containing write endpoints as read-only. Route rate limits, daily budgets and validation still apply. Semantic-loop detection is disabled by default and can be enabled explicitly with `semanticLoopDetection: true`.
- `semanticLoopDetection`: optional boolean override. Defaults to `false` for every route. Set `true` only when repeated similar requests are genuinely unsafe; ordinary polling and pagination should not be blocked by a heuristic.
- `releaseWriteOn4xx`: optional boolean, default `false`. Set `true` only when the upstream API guarantees that every `4xx` response occurs before any side effect. Otherwise, non-`2xx` write outcomes remain `uncertain` and block retries until reconciled.
- upstreamTimeoutMs: optional integer from 1 to 3,600,000 milliseconds. Overrides the global upstream idle timeout for this route; use a larger value for long-running LLM/MCP calls.
- `validation`: `{ "action": "block" }` or `{ "action": "webhook", "webhookUrl": "https://...", "timeoutMs": 3000 }`.

Example:

A search API that uses `POST` but only reads data can opt out of duplicate-write reservations on that exact route. Keep rate limits and other controls enabled:

```json
{
  "path": "/v1/search",
  "method": "POST",
  "readOnly": true,
  "maxPerWindow": 30,
  "semanticLoopDetection": false
}
```

This flag is only applied to non-MCP routes.

```json
{
  "mode": "observe",
  "targetUrl": "http://127.0.0.1:3000",
  "defaultPolicy": "deny",
  "verifiedKeys": ["replace-with-a-real-key"],
  "requireVerifiedKeys": true,
  "webhookAllowedOrigins": ["https://validator.example.com"],
  "dailyBudgetUsd": 10,
  "windowSec": 60,
  "maxSimilarCalls": 5,
  "similarityThreshold": 0.85,
  "writeDedupWindowSec": 120,
  "routes": [
    {
      "path": "/v1/jobs/*",
      "method": "POST",
      "maxPerWindow": 30,
      "windowSec": 60,
      "costPerCallUsd": 0.02
    },
    {
      "path": "/v1/payments",
      "method": "POST",
      "costPerCallUsd": 0.05,
      "validation": {
        "action": "webhook",
        "webhookUrl": "https://validator.example.com/agentguard",
        "timeoutMs": 3000
      }
    }
  ]
}
```

### Global loop and duplicate-write switches

- loopDetectionEnabled (boolean, default true): globally enables/disables semantic-loop detection for routes that opt in with semanticLoopDetection: true.
- writeDedupEnabled (boolean, default true): globally enables/disables duplicate-write reservations. Disabling it does not disable authentication, route policy, budgets, rate limits, or request validation.

These switches are exposed by the authenticated local desktop inspection API. Keep them enabled unless you have a specific, tested reason to change them.

### MCP, storage and operations

| Setting | Default when omitted | Purpose |
| --- | --- | --- |
| `mcp.enabled` | `true` | Enable HTTP MCP lifecycle handling and MCP-specific request validation. Duplicate-write and semantic-loop exemptions apply only on recognized MCP routes; configured route rate limits, budgets and validation remain active. A configured `POST` route also supplies the rate cap for session `DELETE` requests at the same MCP path. |
| `mcp.paths` | `["/mcp"]` | Additional exact MCP paths or final `/*` prefix patterns. |
| `mcp.readOnlyTools` | `[]` | Exact, case-sensitive MCP tool names guaranteed to have no side effects. These `tools/call` requests skip duplicate-write reservations and semantic-loop detection. Unlisted tools remain writes by default; route rate limits, budgets and validation still apply. |
| `inspectionToken` | unset for hand-written config; generated by `init` | Required by inspection endpoints. Never expose it to upstreams or commit it. |
| `dbPath` | `./agentguard.db` | SQLite database path; `:memory:` is available for ephemeral use. |
| `upstreamTimeoutMs` | `120000` | Upstream request timeout in milliseconds. |
| `requestBodyIdleTimeoutMs` | `15000` | Maximum time with no incoming request-body data before AgentGuard returns HTTP 408 and releases the body-reader slot. |
| `requestBodyTimeoutMs` | `120000` | Absolute maximum time allowed to receive a request body, even if data keeps arriving. Must be greater than or equal to the idle timeout. |

## 3. Advanced operation

- Use `observe` first to discover compatibility issues and false positives. `would_block` means the policy would have blocked the request in enforce mode.
- Use `enforce` after reviewing the observed events and adding explicit route rules.
- MCP protocol retrieval/discovery methods such as `resources/read`, `resources/templates/list`, `prompts/get` and `completion/complete` are classified as reads. Treat every MCP `tools/call` as a write by default. Add an exact tool name to `mcp.readOnlyTools` only after verifying that the tool implementation cannot mutate external state. This allowlist bypasses duplicate-write reservations and semantic-loop detection for those exact tool calls; configured route limits, budgets and validation still apply.
- Prefer route-specific rate and cost values where workloads differ significantly.
- Semantic-loop detection is disabled by default because ordinary polling and pagination can look repetitive. Enable it explicitly only on routes where repeated similar calls are a demonstrated safety problem. Mutating routes use duplicate-write protection and rate limits by default.
- Use a trusted webhook only when route-specific external validation is needed. Its exact origin must be in `webhookAllowedOrigins`; DNS answers that include private, loopback, link-local or special-use IPs are rejected, and the validated IP is pinned for the request. Redirects are rejected and response bodies are capped at 64 KiB. A literal private IP may be used only when the operator explicitly allowlists that exact origin for a controlled private deployment.
- Keep the listener on loopback or a private interface. If binding publicly, configure a strong inspection token and block inspection paths at the edge proxy.
- The standalone proxy's request-body caps are fixed safety limits (10 MiB per body, 64 MiB aggregate buffered bodies, 32 concurrent readers). Stalled bodies are released after `requestBodyIdleTimeoutMs`; no body may occupy a reader beyond `requestBodyTimeoutMs`. Middleware users must configure equivalent host body-parser size, concurrency and timeout limits.
- Shutdown drains active requests for up to 30 seconds. If the grace period expires, upstream and client sockets are closed; any in-flight write whose outcome cannot be confirmed remains `uncertain` and must be reconciled before retrying.
- SQLite uses WAL with `synchronous=FULL` so a committed budget/write reservation is synced before AgentGuard forwards the upstream side effect. Do not weaken this durability setting for production.
- Audit events are retained for 30 days. Settled daily-spend ledger rows are retained for 90 days; rows referenced by pending or uncertain writes are retained until those writes are reconciled. These retention periods are fixed in this release and are not configurable.
- HTTP write deduplication is intentionally protective: pending and uncertain writes are not expired automatically. Use `agentguard writes` to inspect unresolved reservations. After checking the upstream system and confirming the original request is no longer in flight, use `agentguard reconcile --id <write-id> --outcome committed --confirm-upstream-checked` if the side effect occurred, or `--outcome released --confirm-upstream-checked` only if it definitely did not. Releasing a reservation also refunds its recorded budget and route-rate slot. Older reservations created before the reconciliation metadata migration may not have enough information for automatic refunds.
- Direct shell, filesystem, browser, database, stdio MCP and network traffic that bypasses the proxy/middleware is outside AgentGuard's enforcement boundary.

## Webhook egress policy

Webhook validation is fail-closed. Add only the exact trusted origin, such as `https://validator.example.com` or `http://127.0.0.1:4100`, to `webhookAllowedOrigins`. A route's `webhookUrl` must use one of those origins. The allowlist does not accept wildcards, credentials, URL paths, query strings or fragments.

For DNS hostnames, AgentGuard resolves all A/AAAA answers, rejects the hostname if any answer is non-public or special-use, and pins one of the validated addresses into the HTTP(S) connection so a second DNS lookup cannot switch the destination. TLS certificate and hostname verification remain enabled. Redirects are not followed. The validator response body is limited to 64 KiB.

An explicitly allowlisted literal private IP is an intentional operator exception for a controlled internal validator. Keep such entries narrow and static. This is not a substitute for host/container firewall egress controls.

## Why did AgentGuard allow or block this request?

Every evaluated request records a decision reason in the SQLite event log. The inspection endpoint `GET /__agentguard/events?limit=50` returns the latest events. Proxy and middleware responses also expose `x-agentguard-verdict` and `x-agentguard-reason`; blocked responses include a machine-readable `error`, human-readable `message`, and where relevant an `instruction_for_agent` and `detail`.

Common reasons include `allowed`, `default_policy_denied`, `budget_exceeded`, `rate_limit_exceeded`, `semantic_loop_detected`, `duplicate_write_blocked`, `idempotency_key_conflict`, and `validation_rejected`. `observe` mode records ordinary policy violations as `would_block`, which distinguishes a warning from an enforced block.

## Important compatibility note

Hand-written older configs that omit `defaultPolicy` retain `allow` for backward compatibility. New configs generated by `agentguard init` explicitly set `deny`. Review the `default-policy` warning from `agentguard doctor` rather than assuming the two cases behave identically.
