# AgentGuard v1.0.0 release checklist

This checklist is the release contract for v1. Scope is frozen: do not add product features while these gates are open. A failed gate requires a focused fix and regression evidence; it does not authorize unrelated feature work.

## Release-blocking gates

- [ ] **Cross-platform CI:** all six combinations pass: Node 22.13 and Node 24 on Ubuntu, Windows and macOS.
- [ ] **Static analysis:** CodeQL completes successfully with no unresolved high-confidence critical/high findings.
- [ ] **Dependencies:** `npm audit` and `npm audit --omit=dev` report zero known vulnerabilities at release time.
- [ ] **Functional suite:** build, full Vitest suite and official MCP SDK integration pass on the release commit.
- [ ] **Network resilience:** authenticated Toxiproxy integration passes latency, upstream timeout, reset-after-write, uncertain duplicate blocking and safe retry after proven-not-forwarded connection failure.
- [ ] **Load regression:** k6 read/write profile passes with under 1% failed requests, p95 below 500 ms and p99 below 1,000 ms on the defined GitHub-hosted runner profile. These are regression thresholds, not customer-facing capacity guarantees.
- [ ] **Longer soak:** a 10-minute concurrent soak plus 60-second idle/GC drain completes with zero request failures, health p95 below 500 ms and RSS growth no greater than 128 MiB on the recorded test machine.
- [ ] **Persistence:** SQLite transaction rollback, restart/recovery, reconciliation, retention and UTC daily-budget rollover tests pass. Actual disk-full and power-loss behaviour must be tested or explicitly documented as an unverified limitation; a simulated SQL write failure is not equivalent to a physical disk failure.
- [ ] **MCP compatibility:** tool-call protection, read-method classification, SSE streaming, OAuth bearer forwarding, `Last-Event-ID` and protocol negotiation headers pass. Any unsupported transport or protocol feature is documented.
- [ ] **Webhook security:** exact-origin allowlisting, redirect rejection, response-size limits, non-public address rejection, DNS pinning and IPv4/IPv6 edge cases have reproducible tests.
- [ ] **Transport/deployment:** verify the documented HTTP/1.1 boundary behind a real TLS edge, including HTTP/2 negotiation, inspection-path isolation and proxy-bypass restrictions.
- [ ] **Package smoke test:** create the npm tarball, install it into a clean temporary project, run the CLI version/init/doctor commands, and verify package exports.
- [ ] **Independent review:** provide an independent reviewer a fresh clone at the exact release commit. Resolve all critical/high findings and record accepted residual risks with evidence.
- [ ] **Documentation:** quick start, config defaults, security boundaries, recovery/reconciliation, supported Node versions, deployment requirements and known limitations match the release artifact.
- [ ] **Release hygiene:** clean working tree, reproducible build, changelog entry, version `1.0.0`, signed/tagged commit where available, and GitHub release artifact/checksums.

## Evidence record

See [RELEASE_EVIDENCE.md](RELEASE_EVIDENCE.md) for the current measured results, environments and known gaps. Keep this checklist as the release decision contract.

Record the commit SHA, date, environment, command, result and artifact/log location for every completed gate. A green CI badge does not substitute for the manual deployment, soak, package-install or independent-review gates.

## Release decision

Publish stable `v1.0.0` only when every release-blocking gate is either passed or has a written, explicit exception approved by the maintainer. Never describe an untested boundary as covered. The v1.0.0 release closes feature scope; subsequent work belongs in a separately scoped post-v1 roadmap.
