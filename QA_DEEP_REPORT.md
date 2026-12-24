# AgentGuard Deep QA Report
Date: 2026-12-24
Target: D:\\agentguard-v1.0\\agentguard
Runtime: Node v24.15.0 / Windows
Scope: local product, mock upstream, shared SQLite file, and user-provided Gemini API credential (never printed or written to disk).

## Build / package
- `npm install`: PASS; up to date, 40 packages audited, 0 vulnerabilities.
- `npm run build`: PASS; `tsc -p tsconfig.json`.
- `npm test`: PASS; 1 file, 21 tests passed.
- `npm audit`: 0 vulnerabilities.
- `npm audit --omit=dev`: 0 vulnerabilities.
- `npm ls --omit=dev --depth=0`: empty runtime dependency tree.
- `npm pack --dry-run`: PASS; 18 files, 16.7 kB package, 63.1 kB unpacked.
- Node requirement: >=22.5; tested on v24.15.0.

## Gemini live calls
- Environment variable GEMINI_API_KEY was present; its value was never printed.
- Generative Language API model discovery: HTTP 200, 50 models returned.
- Direct `gemini-2.5-flash:generateContent`: HTTP 200, expected canary response.
- Same generation call through AgentGuard HTTPS proxy on :8082: HTTP 200, verdict=allowed, expected canary response.
- Small test prompts only; no user data was sent.

## Verified passing runtime checks
- Same verified key, 100 concurrent requests, 100 rotating x-agent-id values, per-route cap 2: exactly 2 HTTP 200 and 98 HTTP 429 (269 ms).
- Exactly 10 MiB request body forwarded successfully; 10 MiB + 1 byte returned HTTP 413 with exact payload_too_large JSON.
- Same-process concurrent $1 reservations against $1.50: one allowed, one blocked, stored spend=$1.
- Webhook rejection refunded its $0.70 reservation; stored spend remained $0.
- Zero-cost call was blocked after the principal had exhausted its budget.
- SQLite :memory: worked; file-backed database reported journal_mode=wal.
- Inspection endpoint handler returned 401 for a non-loopback remote address.
- Existing regression suite covers webhook secret redaction from HTTP headers and JSON payload.headers, request Connection-nominated header stripping, proxy/middleware 413, MCP disabled, and restart persistence.

## Confirmed defects
### CRITICAL - async validation race bypasses rate cap
Reproduction: route maxPerWindow=1 with a 100 ms allow webhook; send two requests concurrently. Both observed count=0 before either webhook completed. Both returned allowed. Result: 2 successful calls against cap 1.
Fix direction: reserve route slots atomically before awaiting webhook; refund reservation on validation rejection/timeout. Transaction must cover count+insert.

### CRITICAL - async validation race bypasses duplicate-write protection
Reproduction: same delayed allow webhook; submit two identical POST bodies concurrently without Idempotency-Key. Both checked write_cache before either was inserted; both returned allowed.
Impact: duplicate financial or irreversible side effects can pass the guard.
Fix direction: atomically reserve the payload hash before webhook; reject a competing reservation; release on failed validation.

### HIGH - webhook redirect permits SSRF and payload forwarding
Reproduction: configured validator returned HTTP 307 to a second local service. fetch followed the redirect, POSTed the full validation payload (including TEST_PII_CANARY) to the second service, and AgentGuard approved the request.
Fix direction: use redirect: "manual" and reject redirects by default; if redirects are required, enforce same-origin and an explicit egress allowlist. Consider private/link-local IP blocking and DNS-rebinding defenses.

### HIGH - SQLite multi-process lock errors
Reproduction: 8 Node processes, 40 reservation attempts each, shared DB, $5 cap. Exactly 5 reservations succeeded and stored spend remained $5, but 32 SQLITE_BUSY errors occurred, including database is locked during store initialization.
Impact: concurrent AgentGuard instances can return 5xx/502 under load despite no overspend.
Fix direction: set PRAGMA busy_timeout before WAL/schema work; add bounded retry/backoff for SQLITE_BUSY/LOCKED; test concurrent initialization and reservations.

### MEDIUM - upstream Connection response tokens are not stripped
Reproduction: upstream returned Connection: x-private-response and x-private-response: sensitive. AgentGuard forwarded x-private-response to the client.
Root cause: response filter uses tokens from the incoming request's Connection header, not tokens from the upstream response's Connection header.
Fix direction: parse upstream response Connection tokens and strip their nominated headers too.

### MEDIUM - floating-point budget false rejection
Reproduction: dailyBudgetUsd=0.30, three sequential route calls each cost $0.10. Only two were allowed; third was blocked because 0.2 + 0.1 evaluates above 0.3 in binary floating point.
Fix direction: store and compare integer microdollars/cents, or use a carefully defined decimal representation and rounding policy.

### LOW - non-finite webhook timeout accepted by programmatic config validation
Reproduction: validateConfig accepted timeoutMs=Infinity. JSON files cannot represent Infinity, but callers constructing config objects programmatically can.
Fix direction: require Number.isFinite(timeoutMs) and enforce a documented upper bound.

### OPERATIONAL - unbounded persistent tables
prune() deletes rate_hits, write_cache and loop_events, but never prunes events or daily_spend. Long-running installs will grow the SQLite database indefinitely unless external retention/rotation is implemented.
Fix direction: configurable audit retention and daily-spend retention/archive policy.

## Behavior requiring explicit product policy
- The proxy forwards caller x-api-key and Authorization headers to the configured upstream. This is normal transparent-proxy behavior but should be documented; optionally offer a configurable sensitive-header stripping policy. It is separate from webhook redaction, which is covered by tests.
- The first 100-request stress attempt used a changing API key because Date.now() was evaluated per request; that was an invalid test setup. Re-run with one stable key confirmed the intended 2 allowed / 98 blocked behavior.
- Two initial proxy micro-tests collided with the default port 8080; they were rerun on dedicated ports 18081/18082 and produced the findings above.

## Verdict
Build and package: PASS.
Current unit suite: PASS (21/21).
Gemini direct and proxied integration: PASS.
Hardening status: NOT RELEASE-READY. The async rate/dedup races and webhook redirect SSRF need fixes before public release; SQLite lock handling and response hop-by-hop filtering should also be addressed before production.
