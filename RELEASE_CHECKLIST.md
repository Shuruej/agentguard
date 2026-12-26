# AgentGuard v1.0.0 release checklist

This checklist is the release contract for v1. Scope is frozen: do not add product features while these gates are open. A failed gate requires a focused fix and regression evidence; it does not authorize unrelated feature work.

Current candidate: `bb1042546267c831505f92ea175205cbe58182d7` on `hardening/rc3-high-fix`.

## Release-blocking gates

- [x] **Cross-platform CI:** run `51980312712` on candidate tree `c7f823b` (including exact code/test commit `bb10425`) passed all six Node 22.13/24 × Ubuntu/Windows/macOS 15 Intel jobs, plus Toxiproxy, Caddy TLS, k6 and short soak. Apple Silicon macOS remains outside the matrix.
- [x] **Static analysis:** CodeQL passed on candidate tree `c7f823b` in run `51980312828`.
- [x] **Security alert review:** repository code-scanning alerts were queried after CodeQL run `51980312828` on 2026-12-26; zero open alerts returned. Re-query immediately before stable publication.
- [x] **Dependencies:** `npm audit` and `npm audit --omit=dev` both reported zero known vulnerabilities on current candidate `fe0b1eb`; re-run immediately before stable publication.
- [x] **Functional suite:** `npm run build`, `npm test` (136 tests across 10 files, rerun after the aggregate-buffer test adjustment on exact candidate `bb10425`) and official MCP SDK integration pass on Windows, Node.js 24.15.0.
- [x] **Network resilience:** authenticated Toxiproxy integration passed in current-candidate run `51980312712`; coverage includes latency, upstream timeout, reset-after-write, uncertain duplicate blocking and safe retry after proven-not-forwarded connection failure.
- [x] **Load regression:** k6 read/write profile passed in run `51980312712` on current candidate, at 15 max VUs; these are regression thresholds, not customer-facing capacity guarantees.
- [x] **Longer soak:** exact source candidate `fe0b1eb` completed a 10-minute concurrent soak plus 60-second idle/GC drain: 199,956 requests, zero failures, health p95 21 ms and RSS growth 109 MiB against the 128 MiB limit on the Windows test machine.
- [x] **Persistence:** SQLite transaction rollback, restart/recovery, reconciliation, retention boundaries and UTC daily-budget rollover tests pass. Physical disk-full, power-loss and filesystem-corruption behaviour remain explicitly documented as unverified limitations; SQL-trigger failure is not equivalent to physical storage failure.
- [x] **MCP supported subset:** current official SDK tests cover Streamable HTTP tools/list+call, resources/list+read and prompts/list+get. Read-method classification, SSE response forwarding and selected header forwarding pass. Full OAuth authorization, completion, resumability and legacy-SSE compatibility remain unsupported/unverified and are documented.
- [x] **Webhook security:** exact-origin allowlisting, redirect rejection, response-size limits, non-public address rejection, pinned validated DNS answers, dual-stack fallback and IPv4/IPv6 edge cases have reproducible tests.
- [x] **TLS edge integration:** Caddy TLS fixture passed in run `51980312712` on current candidate, including HTTP/2 and HTTP/1.1 ALPN negotiation and inspection-path isolation.
- [ ] **Deployment-specific bypass controls:** before each deployment, verify that agents cannot reach upstream APIs directly around AgentGuard. This requires operator network-egress controls; AgentGuard cannot enforce traffic outside its proxy/middleware boundary.
- [ ] **Stable release integrity:** only after security approval, bump package version to `1.0.0`, generate and verify checksums/SBOM, publish signed build provenance/attestations, use immutable GitHub release assets and npm trusted publishing/OIDC, and verify the final packed artifact contains no secrets or development files.
- [x] **Package smoke test:** 23-file, 52.3 kB tarball installed into a clean temporary npm project; all documented exports imported, in-memory SQLite opened/closed and CLI help ran. npm emitted an allowScripts warning for `better-sqlite3`, but the packaged native store passed runtime smoke.
- [ ] **Independent review:** provide a fresh independent reviewer the exact current candidate `bb1042546267c831505f92ea175205cbe58182d7`. The prior Claude review of `b7aed84` returned FAIL from static analysis; all reported issues have focused fixes and local regression tests, but a fresh independent re-review is mandatory.
- [x] **Documentation:** README, configuration reference, contribution guide, security policy, changelog, example config, Caddy example, Claude security-review brief and Gemini external-developer acceptance brief updated. Quick start, defaults, security boundaries, recovery/reconciliation, Node 22.13+ support, deployment requirements, verified MCP subset and known limitations match the current candidate.

## Evidence record

See [RELEASE_EVIDENCE.md](RELEASE_EVIDENCE.md) for measured results, environments and known gaps. Keep this checklist as the release decision contract.

Record the commit SHA, date, environment, command, result and artifact/log location for every completed gate. A green CI badge does not substitute for manual deployment, soak, package-install or independent-review gates.

## Release decision

Publish stable `v1.0.0` only when every release-blocking gate is either passed or has a written, explicit exception approved by the maintainer. Never describe an untested boundary as covered. The v1.0.0 release closes feature scope; subsequent work belongs in a separately scoped post-v1 roadmap.
