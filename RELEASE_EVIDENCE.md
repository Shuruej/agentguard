# AgentGuard v1.0.0 release evidence

Last updated: 2026-12-26
Candidate branch: `hardening/rc3-high-fix`
Candidate code commit: `8789ff3703ffe6043a8275dd9c7aa20f0e5037c9`

This file records evidence for the current release candidate. It is not a production-readiness certification. Every result is tied to the tested environment and workload described below.

## Verified on the current candidate

| Gate | Evidence | Result |
|---|---|---|
| TypeScript build | `npm run build` on Windows, Node.js 24.15.0 | Pass |
| Unit/integration suite | `npm test`, 10 test files, 124 tests | Pass |
| Official MCP SDK E2E | `npm run test:mcp`, official client and server SDK | Pass |
| Dependency security | `npm audit` and `npm audit --omit=dev` | 0 vulnerabilities reported |
| Network fault injection | Authenticated Toxiproxy CI job | Pass |
| TLS edge | Caddy TLS edge; HTTP/2 and HTTP/1.1 ALPN; inspection path hidden | Pass |
| k6 load regression | 15 max VUs, 45-second read/write workload, GitHub Ubuntu Node 24 | Pass |
| Short CI soak | 30-second traffic phase plus 60-second idle/GC drain, 8 workers | Pass |
| Local extended soak | Windows development machine, 10-minute traffic phase plus 60-second idle/GC drain, 8 workers | Pass |
| Package smoke test | Packed tarball installed into a separate temporary npm project; CLI init/version/doctor and package export checked | Pass |
| Cross-platform CI | Run `51949467360`, commit `8789ff3703ffe6043a8275dd9c7aa20f0e5037c9`: Node 22.13 and Node 24 on Ubuntu, Windows and macOS 15 Intel; all six jobs passed, plus Toxiproxy, Caddy edge, k6 and short soak | Pass |
| CodeQL | JavaScript/TypeScript and GitHub Actions analyses, run `51949467309` on candidate code commit `8789ff3703ffe6043a8275dd9c7aa20f0e5037c9` | Pass |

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

### Local extended soak

- 199,691 requests.
- 0 failures.
- 8 concurrent workers.
- Total elapsed time: 660.026 seconds, including the 60-second idle/GC drain.
- RSS growth: 34 MiB against a 128 MiB limit.
- Request p95: 32.88 ms.
- Health endpoint p95: 20.19 ms.

## Specific regression coverage added

- SQLite write failure: failed audit-event commit returns an error and the request is not forwarded upstream; after removing the injected failure, forwarding recovers.
- SQLite transaction rollback and UTC daily-budget rollover.
- Invalid database path rejection.
- MCP read-method classification and OAuth bearer, `Last-Event-ID`, and protocol negotiation header forwarding.
- IPv4 and IPv6 special-use address classification, mixed public/private DNS answer rejection, and use of a pinned DNS answer for the webhook socket.
- Caddy edge smoke: HTTP/2 negotiated as `h2`, HTTP/1.1 negotiated as `http/1.1`, both forward ordinary health requests, and the public edge returns 404 for the inspection path.

## Remaining release blockers or explicit limitations

- [x] Cross-platform CI run `51949467360` on candidate code commit `8789ff3703ffe6043a8275dd9c7aa20f0e5037c9`: all six Node 22.13/24 × Ubuntu/Windows/macOS 15 Intel jobs passed; Toxiproxy, Caddy TLS edge/HTTP2, k6 and short soak also passed. The macOS ARM64 runner pool was unavailable during prior attempts, so Apple Silicon macOS is not covered by this run; macOS Intel is covered.
- [ ] Fresh independent security review against exact candidate code commit `8789ff3703ffe6043a8275dd9c7aa20f0e5037c9`. The earlier Claude review was conditional, not a final pass. Resolve all new critical/high findings before release.
- [ ] Full MCP compatibility review remains incomplete: a focused header-forwarding test is not a complete OAuth authorization flow or full resources/prompts/completion/resumability/legacy-SSE compatibility certification. Document unsupported features and test the supported subset against real clients.
- [ ] Real public-edge deployment verification is still required for the actual customer deployment. The Caddy CI fixture verifies a local TLS edge, not every production ingress/network topology.
- [ ] Physical disk exhaustion, power loss, filesystem corruption and host crash durability have not been simulated. SQL-trigger failure tests are not equivalent to physical storage failure.
- [ ] Store tests verify 29/31-day event retention boundaries, 89/91-day settled-spend boundaries, preservation of unresolved spend, and UTC daily-budget rollover. The periodic prune timer is implemented, but timer-driven pruning over a long-running process and maintenance under multi-process contention have not been independently exercised.
- [ ] A 48-hour soak has not been run. The defined 10-minute local and 30-second CI traffic profiles are shorter tests.
- [ ] Mutation testing and coverage-guided fuzzing are not integrated. Previous candidate tools were removed after dependency audits surfaced vulnerabilities; do not reintroduce them without a clean dependency/security review.
- [ ] Production deployment must enforce network egress controls so an agent cannot bypass the proxy by calling upstream services directly. AgentGuard does not control shell, filesystem, browser, database, Docker, stdio MCP or other traffic outside its HTTP proxy/middleware boundary.

## Release decision

Do not tag or publish stable `v1.0.0` until all release-blocking items in `RELEASE_CHECKLIST.md` are either passed with evidence or explicitly accepted as documented limitations by the maintainer. The current candidate has substantial positive evidence, but it is not yet an independent security PASS or a complete production-readiness verdict.
