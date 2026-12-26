# AgentGuard v1.0.0 release checklist

This checklist is the release contract for v1. Scope is frozen: do not add product features while these gates are open. A failed gate requires a focused fix and regression evidence; it does not authorize unrelated feature work.

## Release-blocking gates

- [x] **Cross-platform CI:** all six combinations passed on candidate commit `b7aed84`: Node 22.13 and Node 24 on Ubuntu, Windows and macOS 15 Intel. Apple Silicon macOS is not covered.
- [x] **Static analysis:** CodeQL completed successfully on candidate commit `b7aed84` (run `51951105169`).
- [x] **Security alert review:** repository code-scanning alerts queried on 2026-12-26; no open alerts returned. Re-check immediately before stable publication.
- [x] **Dependencies:** `npm audit` and `npm audit --omit=dev` reported zero known vulnerabilities in the candidate CI matrix; re-run immediately before stable publication.
- [x] **Functional suite:** build, full Vitest suite (124 tests across 10 files) and official MCP SDK integration pass on candidate commit `b7aed84`.
- [x] **Network resilience:** authenticated Toxiproxy integration passed on candidate commit `b7aed84`, covering latency, upstream timeout, reset-after-write, uncertain duplicate blocking and safe retry after proven-not-forwarded connection failure.
- [x] **Load regression:** k6 read/write profile passed on candidate commit `b7aed84`, within the defined failure and latency thresholds. These are regression thresholds, not customer-facing capacity guarantees.
- [x] **Longer soak:** the 10-minute concurrent soak plus 60-second idle/GC drain completed with zero request failures, health p95 below 500 ms and RSS growth no greater than 128 MiB on the recorded Windows test machine.
- [x] **Persistence:** SQLite transaction rollback, restart/recovery, reconciliation, retention boundaries and UTC daily-budget rollover tests pass. Physical disk-full, power-loss and filesystem-corruption behaviour remain explicitly documented as unverified limitations; SQL-trigger failure is not equivalent to physical storage failure.
- [x] **MCP supported subset:** official SDK tests cover Streamable HTTP tools/list+call, resources/list+read and prompts/list+get; read-method classification, SSE response forwarding, OAuth bearer, `Last-Event-ID` and protocol negotiation header forwarding pass. Full OAuth authorization, completion, resumability and legacy-SSE compatibility remain unsupported/unverified and are documented.
- [x] **Webhook security:** exact-origin allowlisting, redirect rejection, response-size limits, non-public address rejection, DNS pinning and IPv4/IPv6 edge cases have reproducible tests.
- [x] **TLS edge integration:** the Caddy TLS fixture passed HTTP/2 and HTTP/1.1 ALPN negotiation and inspection-path isolation.
- [ ] **Deployment-specific bypass controls:** before each deployment, verify that agents cannot reach upstream APIs directly around AgentGuard. This requires operator network-egress controls; AgentGuard cannot enforce traffic outside its proxy/middleware boundary.
- [x] **Package smoke test:** the npm tarball was installed into a clean temporary project; CLI version/init/doctor commands and package exports were verified.
- [ ] **Independent review:** provide an independent reviewer a fresh clone at the exact release commit. Resolve all critical/high findings and record accepted residual risks with evidence.
- [x] **Documentation:** README, configuration reference, contribution guide, security policy, changelog, example config and Caddy example reviewed. Quick start, defaults, security boundaries, recovery/reconciliation, Node 22.13+ support, deployment requirements, verified MCP subset and known limitations match the candidate artifact.
- [ ] **Release hygiene:** clean working tree, reproducible build, changelog entry, version `1.0.0`, signed/tagged commit where available, and GitHub release artifact/checksums.

## Evidence record

See [RELEASE_EVIDENCE.md](RELEASE_EVIDENCE.md) for the current measured results, environments and known gaps. Keep this checklist as the release decision contract.

Record the commit SHA, date, environment, command, result and artifact/log location for every completed gate. A green CI badge does not substitute for the manual deployment, soak, package-install or independent-review gates.

## Release decision

Publish stable `v1.0.0` only when every release-blocking gate is either passed or has a written, explicit exception approved by the maintainer. Never describe an untested boundary as covered. The v1.0.0 release closes feature scope; subsequent work belongs in a separately scoped post-v1 roadmap.
