# AgentGuard RC3 Reproduction and Remediation Report

- **Date:** 2026-12-25
- **Branch:** `hardening/rc3`
- **Baseline commit:** `5d22ba8` (`fix: address remaining AgentGuard RC3 review findings`)
Status: local changes uncommitted; no push or release tag created.

## Confirmed findings reproduced on the current baseline

### 1. MCP lifecycle exemption on ordinary REST routes

A POST request to a rate-limited REST route carrying a JSON-RPC `initialize` payload bypassed the route limit. Two requests were allowed against a one-request window. The lifecycle and tools-call exemptions were incorrectly keyed to payload shape without requiring an MCP route.

**Remediation:** MCP lifecycle exemptions now require both MCP to be enabled and the request path to match a configured MCP route. A regression test proves a second lifecycle-shaped request on a REST route receives HTTP 429 and is not forwarded.

### 2. Slow request-body reader exhaustion

Thirty-two incomplete request bodies occupied all body-reader slots. A subsequent legitimate GET received HTTP 503. The concurrency cap had no idle or absolute receive deadline.

**Remediation:** Added configurable `requestBodyIdleTimeoutMs` (default 15,000 ms) and `requestBodyTimeoutMs` (default 120,000 ms). Idle timers reset on data; the absolute timer does not. Timed-out bodies receive HTTP 408 and release their memory/concurrency reservation. Configuration validates effective defaults and timeout ordering.

**Regression coverage:** 32 stalled bodies time out and a legitimate GET succeeds; a slow-drip client that sends data inside the idle interval is still terminated by the absolute deadline.

### 3. In-flight write reservation during shutdown

The proxy immediately force-closed inbound connections during shutdown. This could stop an active request before its upstream result was recorded.

**Remediation:** Shutdown now stops accepting new connections, drains active handlers and upstream requests, and has a 30-second grace period. On expiry, active upstream requests are destroyed and remaining inbound sockets are closed. Writes without a confirmed upstream outcome remain `uncertain`, not silently released. Downstream disconnects abort tracked upstream requests and settle the reservation as uncertain. Requests still awaiting webhook validation when shutdown begins are not forwarded afterward; they receive HTTP 503 and any pre-upstream write reservation is released with its recorded budget/rate reservation refunded.

**Regression coverage:** Successful in-flight writes commit before graceful shutdown returns; a client disconnect during an in-flight write leaves an `uncertain` reservation; a delayed webhook that completes after shutdown begins cannot cause an upstream write and leaves no unresolved reservation or spent budget/rate slot.

## Developer false-positive correction

A legitimate bulk-update scenario using different customer IDs but otherwise similar JSON payloads was reproduced. With the previous defaults, requests four through six were blocked as `semantic_loop_detected`.

**Remediation:** Semantic-loop detection defaults on for non-mutating/read methods and off for mutating methods. Mutating routes can explicitly opt in with `semanticLoopDetection: true`. Exact duplicate writes, rate limits and budgets remain active for mutating routes.

## Operational recovery and usability changes

- Added `agentguard writes` to list pending and uncertain write reservations.
- Added `agentguard reconcile --id <id> --outcome committed|released --confirm-upstream-checked` for deliberate operator reconciliation.
- Releasing a reservation refunds recorded daily-budget spend and route-rate slots when the migrated record contains that metadata. Older records may not have refund metadata.
- Settled daily-spend rows are retained for 90 days; rows referenced by pending or uncertain writes are retained until reconciliation.
- `agentguard doctor` now warns about unresolved write reservations and surfaces observe mode, empty route coverage and missing verified keys.
- Generated starter config uses observe mode, deny-by-default, no sample routes and no placeholder API keys; it generates a unique inspection token.
- Added request-body timeout defaults and route-level semantic-loop configuration documentation.
- Added `SECURITY.md` for private vulnerability reporting, `CONTRIBUTING.md` for reproducible developer testing, and `CHANGELOG.md` for release history.
- Express 5 middleware integration now preserves original request bytes supplied by the body-parser `verify` hook; a real Express 5 regression confirms the webhook sees original form bytes while application routes receive the parsed body.
- SQLite schema creation and legacy migrations now run inside a serialized immediate transaction with bounded busy retries. The fresh-database eight-process contention test passed 20 consecutive repetitions on Node.js 22.13.0 (320 reservations per repetition).
- Config loader accepts UTF-8 JSON files with a Windows BOM.

## Verification results

- TypeScript build: passed on Node.js 22.13.0 and 24.15.0.
- Fresh `npm ci` install: passed on Node.js 22.13.0 and 24.15.0. SQLite uses pinned `better-sqlite3` 12.6.2 rather than Node's experimental `node:sqlite` API; no experimental SQLite runtime warning remains. WAL commits use `synchronous=FULL` so write reservations are synced before upstream side effects.
- Automated test suite: **75/75 passed** across 4 test files on Node.js 22.13.0 and Node.js 24.15.0.
- `npm audit`: 0 vulnerabilities.
- `npm audit --omit=dev`: 0 vulnerabilities.
- Official MCP SDK Streamable HTTP E2E: passed. Tool discovery, allowed call, duplicate-write block, distinct arguments and webhook permission rejection behaved as expected.
- HTTPS upstream smoke (`https://example.com/`): HTTP 200 with TLS certificate verification enabled, including on Node.js 22.13.0.
- Caddy 2.11.9 local TLS edge integration: passed against the actual Caddy process and AgentGuard proxy on Node.js 22.13.0. HTTP/2 negotiated via ALPN (`h2`), HTTP/1.1 negotiated via ALPN (`http/1.1`), API returned HTTP 200 on both, and `/__agentguard/health` was blocked at the edge with HTTP 404. Caddy's local CA was trusted via `NODE_EXTRA_CA_CERTS`; TLS verification remained enabled.
- Package dry run: passed; 23 package files listed, including README, changelog, license, configuration/contribution/security guides, Caddy example, example config and compiled `dist`.
- Packed-package consumer smoke: passed in a clean temporary project. The tarball installed its pinned SQLite runtime dependency, imported `createAgentGuard`, `loadConfig` and `createSqliteStore`, opened an in-memory database and ran the CLI version command.
- Local package CLI invocation (`npm exec -- agentguard version`): passed; reports `1.0.0-rc.3`.
- CLI smoke: `init`, `writes`, `reconcile` and `doctor` exercised. Reconciliation without `--confirm-upstream-checked` exits with an error; confirmed release succeeds and removes the unresolved reservation.
- Healthy local upstream Doctor smoke on Node.js 22.13.0: 11 checks passed, 0 failed, 3 expected warnings (no webhook, no verified keys, documented enforcement boundary).
- 10-minute concurrent soak plus 60-second idle drain on Node.js 24.15.0 with `better-sqlite3` 12.6.2 and SQLite `synchronous=FULL`, concurrency 8: 52,457 requests, 0 failures, RSS start 145 MiB, peak 241 MiB, end 224 MiB, growth 79 MiB (under 128 MiB limit), request p50 92.52 ms, p95 126.84 ms, health p95 76.04 ms.
- `git diff --check`: passed; Git reports only line-ending normalization warnings.

- Added `.github/workflows/ci.yml` with a Node 22.13 / Node 24 matrix across Ubuntu, Windows and macOS, plus HTTPS-upstream checks, full dependency audits and a short Ubuntu soak job. The workflow has not run on GitHub yet because the branch has not been pushed.

## Remaining release gates not verifiable in this local environment

1. Run the edge smoke test against the actual public deployment hostname and production Caddy configuration. Local Caddy 2.11.9 TLS/HTTP2 integration passed; public DNS, certificates, firewall and deployment routing have not been tested.
2. Obtain and review Claude's final independent investigation. The repository contains the full historical Gemini deep-QA report (`QA_DEEP_REPORT.md`); its reported async reservation races, redirect handling, SQLite contention, response hop-by-hop filtering, microdollar arithmetic, finite webhook timeout validation and audit-event retention now have corresponding fixes and regression tests in the current suite.
3. Run controlled testing with at least one external AI-agent developer and their real routes, retries, bulk operations and webhook behavior.
4. Perform a production-like multi-day soak and operational recovery exercise on the intended deployment host. The current soak is a short local test, not evidence of multi-day production stability.

## Release decision

The reproduced local defects above have regression coverage, the declared minimum runtime is verified, and the local Caddy TLS/HTTP2 edge integration passes. This is a substantially stronger RC3 candidate, but it is **not yet justified to call it a fully production-ready v1.0.0** until the public edge, independent review, external developer validation and production-like soak/recovery checks are complete.

No commits, pushes, tags, npm publish or public release were performed.

---

## RC3 follow-up addendum — 2026-12-26

The earlier report above records the previous RC3 baseline. The following fixes and verification were completed locally after that snapshot.

### Additional remediations

- **Case-sensitive upstream compatibility:** Split path handling into a lowercase canonical representation for policy matching and a separate traversal-safe upstream representation that preserves original path casing. Encoded separators, control/delimiter bytes, malformed encodings and nested/double-encoded reserved delimiters remain rejected. Added unit and end-to-end regressions proving /API/CUSTOMERS/ABC123 matches a case-insensitive route while the upstream receives the exact caller case.
- **Webhook origin and egress policy:** Added global webhookAllowedOrigins, requiring exact HTTP(S) origins with no wildcard/path/credentials/query/fragment. Webhook routes cannot use an origin not explicitly listed. DNS names are resolved before each request; if any resolved address is private, loopback, link-local or special-use, the webhook is rejected. A validated DNS address is pinned into the socket connection to avoid a second DNS lookup switching the destination. TLS certificate and hostname checks remain enabled. Redirects remain rejected, and the response body is capped at 64 KiB. A literal IP, including a private literal IP, can be used only when the operator explicitly allowlists that exact origin for a controlled private deployment; host/container egress filtering remains a second layer.
- **SSE streaming:** Added an end-to-end Server-Sent Events regression proving the first event arrives before the upstream completes, response headers are preserved, and later events are streamed without buffering.
- **Developer onboarding:** Added a runnable Express + official Streamable HTTP MCP server example on localhost, a prominent repository quick-start, and updated path/webhook/security documentation.
- **Repository hygiene:** Moved historical QA and RC2 verification artifacts into docs/reports/ and added a report index. Root-level project files are now intended for developer onboarding and active docs.

### Follow-up verification on local Windows workstation

- TypeScript build: passed on Node.js 22.13.0 and 24.15.0.
- Automated suite: **80/80 passed** on Node.js 22.13.0 and **80/80 passed** on Node.js 24.15.0 (4 test files).
- Official MCP SDK Streamable HTTP end-to-end: passed on both runtimes. Tool discovery and permitted calls succeeded, duplicate writes were blocked, distinct arguments remained allowed, and the restricted operation was denied by the validator.
- HTTPS upstream smoke: https://example.com/ returned HTTP 200 with TLS certificate verification enabled on both runtimes.
- npm audit and npm audit --omit=dev: zero vulnerabilities on both runtimes.
- npm pack --dry-run: passed; 23 npm package files listed.
- git diff --check: passed. Git printed only expected LF/CRLF working-copy normalization warnings.

### Current state and remaining release gates

The follow-up work is **local and uncommitted** on hardening/rc3; it has not yet been pushed. The prior successful GitHub CI run validates the previous pushed commit, not this follow-up change set. A fresh CI run must pass after the follow-up commit is published.

The local egress regression covers a loopback DNS name and origin allowlisting; actual resolver behavior, TLS pinning and edge-firewall behavior should still be tested in the target deployment environment. The runnable MCP example has source and syntax/build checks; external developer experience has not yet been independently evaluated.

The repository currently has RC1 and RC2 git tags but gh release list returns no GitHub Releases. No RC3 release, stable v1.0.0 tag or npm publication has been created.

Still required before describing v1.0.0 as production-ready:

1. Push this follow-up set and obtain a green GitHub Actions run on the new commit.
2. Complete an independent security review (Claude's final review remains outstanding).
3. Validate the configured public Caddy hostname, TLS, HTTP/2, DNS, firewall and inspection-path blocking in the actual deployment.
4. Obtain feedback from at least one external AI-agent developer, including route matching, retries, bulk writes, SSE and webhook configuration/false-positive behavior.
5. Perform a multi-day production-like soak and operational write-reconciliation exercise on the intended host.

**Release decision:** the local RC3 candidate is materially stronger and its expanded local runtime test matrix is green. It is not yet a verified public release or production-ready v1.0.0. No stable release should be cut before the remaining gates above are closed.

## RC3 follow-up addendum - 2026-12-26 (MCP read-only tool semantics)

### False positive reproduced

The official MCP SDK example defined `safe_echo` as side-effect-free, but AgentGuard classified every HTTP-based MCP `tools/call` as a mutating operation. An identical repeated `safe_echo` invocation was blocked by duplicate-write protection even though the tool did not mutate state. This violated the product principle of blocking dangerous behaviour without blocking harmless developer workloads. A second workload-level false positive was ordinary HTTP `POST` read endpoints (search/query/preview APIs), which were treated as writes solely because of the HTTP method.

### Remediation

- Added `mcp.readOnlyTools`, an exact, case-sensitive allowlist of MCP tool names that the operator has verified are side-effect-free. The list defaults to empty.
- Protocol-defined retrieval/discovery operations (`resources/read`, `resources/templates/list`, `prompts/get`, `completion/complete` and `server/discover`) are classified as reads. Resource-template listing remains subject to configured route rate limits; only the pre-existing lifecycle/list methods retain their lifecycle exemption.
- A `tools/call` is exempt from duplicate-write reservation only when its parsed JSON-RPC method and tool name match an exact allowlisted entry on a recognized MCP route. Missing, malformed, non-string, or unlisted tool names remain write-protected by default.
- Added route-level `readOnly: true` for explicitly side-effect-free ordinary HTTP routes. It skips duplicate-write reservations only; route rate limits, budgets, validation and the normal read-route semantic-loop policy remain active. It never overrides MCP method or tool-call protection, even when the MCP route itself has `readOnly: true`.
- The exemption does not disable route rate limits, daily budget accounting, validation hooks, or semantic-loop detection. It only avoids a duplicate-write reservation for the declared read-only tool.
- Updated the runnable Express MCP example to allowlist `safe_echo`; write tools remain unlisted.

### Verification on Node.js 24.15.0

- TypeScript build: passed.
- Automated test suite: **94/94 passed** across four test files.
- Official MCP SDK Streamable HTTP E2E: passed. Repeating the same `safe_echo` call succeeded; the restricted tool was still denied by its validation webhook; the expected safe-tool execution count was three.
- Dedicated unit regressions: allowlisted read-only tool repeats are allowed; an unlisted `create_demo_record` tool remains blocked as a duplicate write; protocol-defined retrieval requests are not write-deduped; route rate limits, daily spend limits and route validation still apply; malformed and duplicate allowlist configuration is rejected. Explicit `readOnly: true` HTTP POST routes allow identical reads while retaining rate, budget and validation controls; it does not make MCP writes read-only.
- `npm audit` and `npm audit --omit=dev`: zero vulnerabilities.
- `npm pack --dry-run`, JavaScript syntax checks and `git diff --check`: passed.

The pushed commit for this correction is recorded in the Git history. A fresh GitHub Actions and CodeQL run is required for this exact commit before treating the automated release gate as closed.

### Independent review status

A bounded read-only Gemini static review examined the briefing, prior remediation report, package manifest, and the main configuration, guard, proxy, detector, validator, store and CLI modules. It reported no new confirmed security exploit in the inspected areas and treated unresolved-write reconciliation as an intentional fail-closed availability trade-off. However, that review was quota/service-limited and did not run reproduction tests or the project test suite; it is not a formal external security sign-off. The Claude/OpenCode review attempt did not reach a model session. Independent third-party review remains an open release gate.

### Remaining release gates

1. Green CI and CodeQL for the latest pushed commit.
2. Public Caddy deployment hostname verification, including DNS, TLS, HTTP/2, firewall rules and inspection-path blocking.
3. Hands-on validation by an external AI-agent developer using real tools, retries, bulk operations and webhook routes.
4. Multi-day production-like soak and an operational write-reconciliation/recovery exercise on the intended host.

**Release decision remains conditional.** AgentGuard is still an unreleased RC3 candidate; this addendum does not certify it as production-ready v1.0.0.
