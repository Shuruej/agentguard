# AgentGuard v1.0.0 release checklist

This checklist is the release contract for v1. Scope is frozen: do not add product features while these gates are open. A failed gate requires a focused fix and regression evidence; it does not authorize unrelated feature work.

Current candidate: `e1dcc3a94a3cf1d6d1effad996e57f7333bcc3dd` on `hardening/rc3-high-fix`.

## Release-blocking gates

- [ ] **Cross-platform CI:** first run `51976138739` on source commit `fe0b1eb` passed five of six Node 22.13/24 × Ubuntu/Windows/macOS 15 Intel jobs. Node 24 macOS failed only the health-latency assertion; the stress workload and threshold were adjusted in test-only commit `e1dcc3a`. Rerun the full matrix on exact candidate `e1dcc3a`; Apple Silicon macOS remains outside the matrix.
- [x] **Static analysis:** CodeQL passed on source commit `fe0b1eb` in run `51976138673`; the exact candidate `e1dcc3a` adds only tests and review/release documentation on top of that source.
- [x] **Security alert review:** repository code-scanning alerts were queried on 2026-12-26; no open alerts returned. Re-check immediately before stable publication and after current CodeQL run.
- [x] **Dependencies:** `npm audit` and `npm audit --omit=dev` both reported zero known vulnerabilities on current candidate `fe0b1eb`; re-run immediately before stable publication.
- [x] **Functional suite:** `npm run build`, `npm test` (136 tests across 10 files) and official MCP SDK integration pass on Windows, Node.js 24.15.0.
- [x] **Network resilience:** authenticated Toxiproxy integration passed in current-candidate run `51976138739`; coverage includes latency, upstream timeout, reset-after-write, uncertain duplicate blocking and safe retry after proven-not-forwarded connection failure.
- [x] **Load regression:** k6 read/write profile passed in run `51976138739` on current source candidate, at 15 max VUs; these are regression thresholds, not customer-facing capacity guarantees.
- [x] **Longer soak:** exact source candidate `fe0b1eb` completed a 10-minute concurrent soak plus 60-second idle/GC drain: 199,956 requests, zero failures, health p95 21 ms and RSS growth 109 MiB against the 128 MiB limit on the Windows test machine.
- [x] **Persistence:** SQLite transaction rollback, restart/recovery, reconciliation, retention boundaries and UTC daily-budget rollover tests pass. Physical disk-full, power-loss and filesystem-corruption behaviour remain explicitly documented as unverified limitations; SQL-trigger failure is not equivalent to physical storage failure.
- [x] **MCP supported subset:** current official SDK tests cover Streamable HTTP tools/list+call, resources/list+read and prompts/list+get. Read-method classification, SSE response forwarding and selected header forwarding pass. Full OAuth authorization, completion, resumability and legacy-SSE compatibility remain unsupported/unverified and are documented.
- [x] **Webhook security:** exact-origin allowlisting, redirect rejection, response-size limits, non-public address rejection, pinned validated DNS answers, dual-stack fallback and IPv4/IPv6 edge cases have reproducible tests.
- [x] **TLS edge integration:** Caddy TLS fixture passed in run `51976138739` on current source candidate, including HTTP/2 and HTTP/1.1 ALPN negotiation and inspection-path isolation.
- [ ] **Deployment-specific bypass controls:** before each deployment, verify that agents cannot reach upstream APIs directly around AgentGuard. This requires operator network-egress controls; AgentGuard cannot enforce traffic outside its proxy/middleware boundary.
- [x] **Package smoke test:** 23-file, 52.3 kB tarball installed into a clean temporary npm project; all documented exports imported, in-memory SQLite opened/closed and CLI help ran. npm emitted an allowScripts warning for `better-sqlite3`, but the packaged native store passed runtime smoke.
- [ ] **Independent review:** provide a fresh independent reviewer the exact current candidate `e1dcc3a94a3cf1d6d1effad996e57f7333bcc3dd`. The prior Claude review of `b7aed84` returned FAIL from static analysis; all reported issues have focused fixes and local regression tests, but a fresh independent re-review is mandatory.
- [x] **Documentation:** README, configuration reference, contribution guide, security policy, changelog, example config, Caddy example, Claude security-review brief and Gemini external-developer acceptance brief updated. Quick start, defaults, security boundaries, recovery/reconciliation, Node 22.13+ support, deployment requirements, verified MCP subset and known limitations match the current candidate.

## Evidence record

See [RELEASE_EVIDENCE.md](RELEASE_EVIDENCE.md) for measured results, environments and known gaps. Keep this checklist as the release decision contract.

Record the commit SHA, date, environment, command, result and artifact/log location for every completed gate. A green CI badge does not substitute for manual deployment, soak, package-install or independent-review gates.

## Release decision

Publish stable `v1.0.0` only when every release-blocking gate is either passed or has a written, explicit exception approved by the maintainer. Never describe an untested boundary as covered. The v1.0.0 release closes feature scope; subsequent work belongs in a separately scoped post-v1 roadmap.
