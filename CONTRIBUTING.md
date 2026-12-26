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

Optional integration checks (PowerShell):

```powershell
$env:AGENTGUARD_HTTPS_UPSTREAM_URL = "https://example.com/"
npm run test:https-upstream

$env:AGENTGUARD_SOAK_MS = "60000"
$env:AGENTGUARD_SOAK_CONCURRENCY = "8"
npm run test:soak

$env:AGENTGUARD_EDGE_URL = "https://your-public-edge.example"
npm run test:edge
```

On macOS/Linux, prefix each command with the equivalent `AGENTGUARD_...=value` environment assignments. The soak command also performs a 60-second idle/GC drain after the traffic phase. The edge test requires a real HTTPS edge that negotiates HTTP/2 and HTTP/1.1 and blocks the AgentGuard inspection path.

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
