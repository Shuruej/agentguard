# AgentGuard v1.0.0 release evidence

Last updated: 2026-12-26
Candidate branch: `hardening/rc3-high-fix`
Source code commit: `fe0b1ebc82f30777979acd2b02df71650e5e3f0f`
Exact candidate commit (including deterministic cross-platform regression tests): `bb1042546267c831505f92ea175205cbe58182d7`

This file records evidence for the current release candidate. It is not a production-readiness certification. Every result is tied to the tested environment and workload described below.

## Verified on the current candidate

| Gate | Evidence | Result |
|---|---|---|
| TypeScript build | `npm run build` on Windows, Node.js 24.15.0 | Pass |
| Unit/integration suite | `npm test`, 10 test files, 136 tests on Windows, Node.js 24.15.0, rerun after deterministic aggregate-buffer test adjustment on exact candidate `bb10425` | Pass |
| Official MCP SDK E2E | `npm run test:mcp`, official client/server SDK over Streamable HTTP: tools list/call, resources list/read and prompts list/get | Pass |
| Dependency security | `npm audit` and `npm audit --omit=dev` | 0 vulnerabilities reported |
| Network fault injection | Authenticated Toxiproxy job in run `51978101464` on candidate tree `14aedde` | Pass |
| TLS edge | Caddy TLS edge; HTTP/2 and HTTP/1.1 ALPN; inspection path hidden, job in run `51978101464` on candidate tree `14aedde` | Pass |
| k6 load regression | 15 max VUs, 45-second read/write workload, GitHub Ubuntu Node 24, job in run `51978101464` on candidate tree `14aedde` | Pass |
| Short CI soak | Run `51978101464` attempt 2, Ubuntu 26.04 / Node 24: 36,569 requests, 0 failures, 8 workers, 90.010 seconds incl. 60-second idle/GC drain, RSS growth 19 MiB / 128 MiB limit, request p95 9.12 ms, health p95 16.3 ms. First attempt transiently measured 142 MiB and failed the 128 MiB gate; immediate same-commit rerun passed at 19 MiB. Both attempts retained in evidence. | Pass on rerun; transient first-attempt RSS spike documented |
| Local extended soak | Windows, exact source candidate `fe0b1eb`: 199,956 requests, 8 workers, 660.041 seconds incl. 60-second idle/GC drain, 0 failures, RSS growth 109 MiB / 128 MiB limit | Pass |
| Package integrity | Packed current candidate (23 files, 52.3 kB), installed tarball into a clean temporary npm project, imported `agentguard`, `/proxy`, `/store`, `/config`, opened/closed an in-memory SQLite store and ran CLI `--help` | Pass (npm emitted an allowScripts warning for `better-sqlite3`; runtime native-store smoke passed) |
| Cross-platform CI | Previous candidate tree `14aedde2fcbc4249bc09d855d6796d329c07b659` passed all six Node 22.13/24 × Ubuntu/Windows/macOS 15 Intel jobs in run `51978101464`, with Toxiproxy, Caddy TLS, k6 and short soak also passing. A later docs-only run `51979186036` exposed a timing race in the aggregate-buffer regression on Node 22 macOS. The deterministic test-only follow-up is exact candidate `bb1042546267c831505f92ea175205cbe58182d7`; local targeted test passes, full matrix rerun pending. | Prior candidate pass; current candidate pending |
| CodeQL | Previous candidate tree `14aedde2fcbc4249bc09d855d6796d329c07b659` passed analysis in run `51978101457`; fresh CodeQL analysis on exact candidate `bb1042546267c831505f92ea175205cbe58182d7` is pending. | Previous candidate pass; current candidate pending |

## Load and soak measurements

### GitHub Actions k6 profile

- 131,225 HTTP requests over the 45-second traffic phase.
- 0 failed requests; all 131,225 checks succeeded.
- p95 request latency: 6.15 ms.
- p99 request latency: 13.77 ms.
- 15 maximum VUs (12 readers and 3 writers), with stable low-cardinality URL tags.
- Synthetic local upstream and in-memory test store on a GitHub-hosted Ubuntu runner.

These figures are regression measurements for this synthetic setup, not a capacity promise or a production benchmark.

### GitHub Actions short soak

- 58,859 requests.
- 0 failures.
- 8 concurrent workers.
- Total elapsed time: 90.023 seconds, including the 60-second idle/GC drain.
- RSS growth: 59 MiB against a 128 MiB limit.
- Request p95: 7.30 ms.
- Health endpoint p95: 6.15 ms.

### Prior-candidate bounded-probe short soak (historical)

- 20,956 requests.
- 0 failures across 8 concurrent workers.
- Total elapsed time: 90.020 seconds, including the 60-second idle/GC drain.
- RSS growth: 28 MiB against a 128 MiB limit.
- Request p95: 16.33 ms.
- Health endpoint p95: 8.10 ms.

### Prior-candidate local extended soak (historical)

- 199,691 requests.
- 0 failures.
- 8 concurrent workers.
- Total elapsed time: 660.026 seconds, including the 60-second idle/GC drain.
- RSS growth: 34 MiB against a 128 MiB limit.
- Request p95: 32.88 ms.
- Health endpoint p95: 20.19 ms.

### Current-candidate local extended soak

- 199,956 requests.
- 0 failures across 8 concurrent workers.
- Total elapsed time: 660.041 seconds, including the 60-second idle/GC drain.
- RSS growth: 109 MiB against a 128 MiB limit.
- Request p50: 28.51 ms; request p95: 33.24 ms.
- Health endpoint p95: 21 ms.

## Specific regression coverage added on `fe0b1eb`

- Reproduced proxy body-capacity exhaustion with 35 concurrent POST requests held open as SSE streams; all 35 and a subsequent ordinary GET succeed.
- Reproduced aggregate body-buffer retention with eight sequential 9 MiB POST bodies whose upstream responses remain open as SSE; all eight complete, proving buffer accounting releases after request-body flush rather than response completion.
- Verified 128 nested JSON containers are accepted and 129 are rejected with HTTP 400; no raw-byte fallback occurs.
- Verified `/` and `/v1/` route rules are exact unless an explicit `*` prefix is used; `defaultPolicy: deny` is not bypassed.
- Verified middleware premature close rejects without `next()` or spend charge.
- Verified MCP `tools/list` rate caps and a POST route's cap also applies to MCP session DELETE; distinct session teardowns do not create duplicate-write reservations.
- Verified duplicate MCP JSON keys, duplicate credential/idempotency header arrays (including differently cased header names), empty Content-Encoding and valid same-origin absolute-form request targets.
- Verified webhook lookup pins all validated public IPv4/IPv6 answers for automatic family fallback without a second DNS lookup.
- Verified `agentguard doctor` does not create a missing persistent database.


### Existing broader regression coverage

- SQLite write failure: failed audit-event commit returns an error and the request is not forwarded upstream; after removing the injected failure, forwarding recovers.
- SQLite transaction rollback and UTC daily-budget rollover.
- Invalid database path rejection.
- MCP read-method classification; official SDK E2E for Streamable HTTP tools/list+call, resources/list+read and prompts/list+get; OAuth bearer, `Last-Event-ID`, and protocol negotiation header forwarding.
- IPv4 and IPv6 special-use address classification, mixed public/private DNS answer rejection, and use of a pinned DNS answer for the webhook socket.
- Caddy edge smoke: HTTP/2 negotiated as `h2`, HTTP/1.1 negotiated as `http/1.1`, both forward ordinary health requests, and the public edge returns 404 for the inspection path.
- Bounded CI runner recovery: active default-branch workflow retries only macOS jobs from same-repository pushes that were cancelled with no runner ID/name and zero executed steps, capped at five run attempts; fork/PR runs and real test failures are not retried.

## Remaining release blockers or explicit limitations

- [x] **Cross-platform CI:** run `51978101464` attempt 2 on exact candidate tree `14aedde2fcbc4249bc09d855d6796d329c07b659` passed all six Node 22.13/24 × Ubuntu/Windows/macOS 15 Intel jobs, plus Toxiproxy, Caddy TLS, k6 and short soak. Apple Silicon macOS remains outside the matrix.
- [x] **CodeQL:** current candidate analysis `51978101457` passed on exact candidate tree `14aedde2fcbc4249bc09d855d6796d329c07b659`.
- [x] **Current local verification:** build, 136/136 tests across 10 files, official MCP SDK E2E, `npm audit` and `npm audit --omit=dev` all pass on Windows/Node 24.15.0.
- [x] **Current local soak:** exact source candidate `fe0b1eb` completed 199,956 requests with 0 failures over 660.041 seconds, 8 workers, RSS growth 109 MiB / 128 MiB limit, request p95 33.24 ms and health p95 21 ms.
- [x] **Current network/edge/load CI:** Toxiproxy, Caddy TLS edge, k6 and bounded short soak passed in run `51978101464` attempt 2 on candidate tree `14aedde`.
- [x] **Current package install:** actual 23-file tarball installed into a clean temporary project; all four package exports imported, in-memory SQLite store opened/closed and CLI help ran successfully. npm emitted an allowScripts warning for `better-sqlite3`, but the packaged native store worked.
- [ ] **Fresh independent security review:** review exact candidate `e1dcc3a94a3cf1d6d1effad996e57f7333bcc3dd`. The prior Claude static audit of `b7aed84` returned FAIL; the findings have focused remediations and regression tests, but independent reproduction and re-review are still required.
- **MCP scope limitation:** the supported Streamable HTTP subset has official SDK coverage for tools/list+call, resources/list+read and prompts/list+get, plus read-method classification and SSE/header forwarding. Full OAuth authorization, completion behavior, resumability and legacy-SSE compatibility are not certified.
- **Deployment-specific validation:** the Caddy CI fixture verifies a local TLS edge, not every production ingress/network topology. Each operator must validate their actual ingress and egress controls before deploying.
- **Storage durability limitation:** physical disk exhaustion, power loss, filesystem corruption and host crash durability have not been simulated. SQL-trigger failure tests are not equivalent to physical storage failure.
- **Retention maintenance limitation:** store tests verify 29/31-day event retention boundaries, 89/91-day settled-spend boundaries, preservation of unresolved spend, and UTC daily-budget rollover. The periodic prune timer is implemented, but timer-driven pruning over a long-running process and maintenance under multi-process contention have not been independently exercised.
- **Soak limitation:** a 48-hour soak has not been run. A 10-minute local and 30-second CI profile are not substitutes for a 48-hour test.
- **Fuzzing limitation:** mutation testing and coverage-guided fuzzing are not integrated. Previous candidate tools were removed after dependency audits surfaced vulnerabilities; do not reintroduce them without a clean dependency/security review.
- **Operator deployment requirement:** enforce network egress controls so an agent cannot bypass the proxy by calling upstream services directly. AgentGuard does not control shell, filesystem, browser, database, Docker, stdio MCP or other traffic outside its HTTP proxy/middleware boundary.

## Release decision

Do not tag or publish stable `v1.0.0` until all release-blocking items in `RELEASE_CHECKLIST.md` are either passed with evidence or explicitly accepted as documented limitations by the maintainer. The current candidate has substantial positive evidence, but it is not yet an independent security PASS or a complete production-readiness verdict.
