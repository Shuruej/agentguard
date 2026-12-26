# Contributing to AgentGuard

AgentGuard is a lightweight execution-safety gateway for independent AI-agent developers and small automation teams. Contributions should preserve its narrow scope and avoid blocking legitimate developer traffic without a clear reason.

## Development setup

Requires Node.js 22.13.0 or newer and npm.

```bash
npm ci
npm run build
npm test
npm run test:mcp
```

The test suite includes route-policy, write-reservation, webhook, path-normalization, SQLite migration/contention, request-body limits, shutdown and false-positive regressions. Property-based invariants use fast-check to generate varied path and JSON inputs; a failing run reports a reproducible seed and counterexample that should be preserved as a regression test when it exposes a defect.

## Optional integration checks

HTTPS upstream verification:

```powershell
$env:AGENTGUARD_HTTPS_UPSTREAM_URL = "https://example.com/"
npm run test:https-upstream
```

Concurrent soak:

```powershell
$env:AGENTGUARD_SOAK_MS = "60000"
$env:AGENTGUARD_SOAK_CONCURRENCY = "8"
npm run test:soak
```

Network fault injection requires a separately running Toxiproxy instance. The test creates and removes its own ephemeral proxy and exercises bidirectional latency, a blackholed upstream response, a TCP reset after a write reaches the upstream, duplicate blocking for uncertain writes, and safe retry after a connection is proven not to have forwarded the request:

```powershell
$env:AGENTGUARD_TOXIPROXY_URL = "http://127.0.0.1:8474"
$env:TOXIPROXY_AUTH_TOKEN = "<your-local-test-token>"
npm run test:toxiproxy
```

The Toxiproxy HTTP API can create proxies to arbitrary upstreams. Keep its API bound to loopback or an isolated test network and require token authentication; never expose an unauthenticated Toxiproxy API to an untrusted network. The integration is intentionally separate from the default test suite and runs in a dedicated authenticated GitHub Actions job.

The CI performance profile uses Grafana k6 to generate concurrent authenticated reads and unique writes against a disposable in-process upstream. It applies thresholds to request failures and p95/p99 latency. To run the same profile locally, install k6 separately, build the project, start the target in one terminal, and run the k6 script in another:

```powershell
npm run build
node tests/performance-target.mjs
# Copy the baseUrl printed by the target, then in another terminal:
$env:AGENTGUARD_BASE_URL = "http://127.0.0.1:<printed-port>"
k6 run tests/performance.k6.js
```

The CI profile is a short regression detector, not a capacity guarantee. Repeat tests on representative hardware and with realistic upstream latency, payload sizes, routes and storage before publishing deployment-specific performance claims.

CI also runs a Caddy TLS-edge integration with a short-lived local certificate. It verifies HTTP/2 and HTTP/1.1 ALPN negotiation and confirms the inspection endpoint is hidden at the edge; this validates the documented fixture, not every possible production Caddy deployment.

Edge verification against a deployed HTTPS edge still requires a real public endpoint:

```powershell
$env:AGENTGUARD_EDGE_URL = "https://your-public-edge.example"
npm run test:edge
```

On macOS/Linux, use the equivalent environment-variable assignment syntax. The soak command also performs a 60-second idle/GC drain after the traffic phase.

## Pull requests

- Keep changes focused on the documented v1 scope.
- Add regression tests for security defects, lifecycle changes and false positives.
- Prefer tests that exercise real sockets and SQLite transactions when the behavior crosses process or network boundaries.
- Run the build and full test suite before submitting.
- Explain behavior changes, compatibility impact and configuration defaults.
- Never commit secrets, local databases, customer data or unredacted logs.

## Bug reports and false positives

Include the operating system, Node.js version, minimal redacted configuration, route/method, reproduction steps, expected result, actual result and relevant decision reason. For false positives, include the legitimate workflow being blocked and explain why its repeated or similar requests are expected.

For suspected security vulnerabilities, follow [SECURITY.md](SECURITY.md) and do not publish exploit details in a public issue.

## Verification evidence

For a reproducible local evidence bundle on Windows PowerShell, run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/capture-verification.ps1
```

The script captures the exact commit, branch, working-tree state, OS/architecture, tool versions, build, full test suite, both dependency audits, exit codes, raw command logs and a JSON manifest under `evidence/runs/`. Use `-SkipTests` or `-SkipAudit` only when necessary; skipped gates are explicitly recorded as `NOT RUN`. Review the generated files before sharing them. Run integration, network, deployment, soak and independent-review gates separately and record them using the template in `evidence/templates/verification-record.md`.

Read [`evidence/README.md`](evidence/README.md) for evidence integrity, redaction and retention rules. Never commit secrets or unredacted operational data. CI run URLs and immutable workflow artifacts should be preserved for cross-platform and hosted checks.
