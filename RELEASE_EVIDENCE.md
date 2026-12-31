# AgentGuard Release Evidence

> Current verification snapshot: 2026-12-28. This snapshot supersedes older gate statuses retained below for history.

## Historical candidate metadata

- Candidate: AgentGuard 1.0.0-rc.3
- Branch: hardening/rc3-high-fix
- Verified source commit: f02cb844bcedf6149663464f655d584d774233d1
- Repository: https://github.com/agi-guard/agentguard
- Working tree: clean; branch synchronized with origin.

## Verification passed

- GitHub Actions CI: 10/10 jobs passed, final attempt 4, on the verified source commit. This includes Node 22.13 and Node 24 on Ubuntu, Windows, and macOS, plus network-fault injection, TLS/HTTP2 edge testing, k6 load testing, and CI soak.
  - Run: https://github.com/agi-guard/agentguard/actions/runs/52278283103
- CodeQL: passed on the same source commit. Open code-scanning alerts: 0.
  - Run: https://github.com/agi-guard/agentguard/actions/runs/52278283031
- Windows Node 24.15.0 local verification: production build passed; 149/149 tests passed; MCP SDK E2E passed; HTTPS upstream smoke passed against https://example.com; full and production-only npm audit checks reported 0 vulnerabilities.
- Windows 10-minute GET/health soak: completed successfully with 12 workers.
- Windows mixed-traffic soak: 21,620 requests, 0 failures across 10,308 GET, 6,872 POST, and 4,440 SSE requests over 121.2 seconds. Latency: p50 74 ms, p95 234 ms, p99 264 ms, max 352 ms. RSS: approximately 247-248 MiB.
- Desktop dashboard: 96/96 assertions passed, including interaction, dialogs, settings, export, diagnostics, responsive layouts, and the engine-unavailable Retry/reconnect path. The dashboard was restored to a connected state after testing.
- CycloneDX SBOM generated for the npm production dependency graph: 34 components.

## Artifact integrity

- MSI: AgentGuard_1.0.0-1_x64_en-US.msi
- MSI SHA-256: 59599820F273510BBF0AEF2D47AE73FCF8D385D6CCF14B234C98B18AA062883B
- MSI Authenticode status: NotSigned.
- CycloneDX SBOM SHA-256: 8E8B609E9BE6E43324B92E9B76D93F80C062D378A3D8912ABC436AA26A5A29DA
- Mixed-traffic soak report SHA-256: 8743469359E58BC8CC926D0D84703397E5E1A05978DB33CFAA1F5DE4FA9200CD
- Internal package hashes are recorded in SHA256SUMS.txt; the outer release ZIP hash is recorded in SHA256SUMS-OUTER.txt.

## Remaining release blockers

1. Fresh independent Gemini and Claude audits against commit f02cb844bcedf6149663464f655d584d774233d1 have not been submitted. Earlier reviews were against older commits (b7aed84 and 9fc3462); their reported code paths have subsequent remediation commits, but that is not a substitute for a fresh independent sign-off.
2. A clean Windows VM install/uninstall test was not possible on the connected device: Windows Sandbox is unavailable and the session is not elevated.
3. The MSI is unsigned. No trusted code-signing certificate is available on the device. Do not distribute it as a signed installer.
4. Production deployment validation remains environment-specific: configure real API/MCP routes and credentials, run agentguard doctor, validate Enforce mode against real traffic, and apply host/container/network egress controls to prevent direct-network bypass.
5. A signed build provenance/attestation has not been produced. The SBOM is generated and included, but it does not replace provenance.

## Prior review remediation trail

The older Claude/Gemini findings were followed by targeted hardening commits in the current branch, including trailing-slash preservation, MCP session teardown exemptions, incomplete upstream stream aborts, read-only MCP exemptions, encoded-path preservation, verified identity requirements for protected deployments, pre-delivery write refusal, large-body compatibility, and JSON fingerprint performance fixes. Relevant commits include 975ed21, 146ed14, edfa71, 5f441e1, 1fd1540, b0c09b6, 46b93ac, 1c1d18a, and a93d1bf.

## Release decision

The RC.3 candidate has passed the available automated, desktop, and local stress verification. Do not label or tag it as stable v1.0.0 yet until the remaining release blockers are completed or explicitly waived.
# Current release-candidate evidence Ã¢â‚¬â€ 2026-12-28

## Source identity

- Branch: hardening/rc3-high-fix
- Engine/source implementation commit: 489d54ecece58828f00efde800c6c9f8349f9531
- Dashboard QA fix commit: 27ce4efea8ca93ba631551e5deae871a73e03f9a
- Working tree after each commit: clean
- Host: Windows 10 Pro, build 19045, x64
- Node.js: v24.15.0
- npm: 11.19.0
- Rust: 1.101.0
- Engine package version: 1.0.0-rc.3
- Desktop Tauri/MSI version: 1.0.0-1. Windows Installer requires a numeric prerelease identifier; this remains a release candidate, not stable 1.0.0.

## Historical automated verification

| Check | Result |
|---|---|
| Engine TypeScript production build | PASS |
| Engine test suite | 149 passed, 0 failed, 13 test files |
| Engine npm audit | 0 vulnerabilities |
| Desktop npm audit | 0 vulnerabilities |
| npm pack dry-run | PASS, 24 files, 58.5 kB tarball, 219.8 kB unpacked |
| Clean package install smoke | PASS |
| better-sqlite3 in-memory create/write/read | PASS |
| Packaged CLI help | PASS |
| AgentGuard doctor with a temporary local HTTP upstream | 9 passed, 0 failed, 5 warnings |
| Vite production build | PASS, JS 46.36 kB / 14.80 kB gzip; CSS 27.01 kB / 6.19 kB gzip |
| Rust formatting check | PASS |
| Rust clippy, all targets, warnings denied | PASS |
| Rust tests | 3 passed, 0 failed |
| Tauri optimized release build | PASS |
| Windows x64 MSI administrative extraction | PASS |

npm 11.19.0 emitted an install-script approval notice for better-sqlite3/esbuild during clean installs. The package smoke verified that the SQLite native runtime was available and functional in this environment. Reviewers should account for npm's install-script approval policy when reproducing.

## Doctor warnings

The doctor run used the repository's private local runtime config and a temporary local upstream. It reported 9 passes, 0 failures and these 5 warnings:

1. No validation webhook configured.
2. Observe mode is active; ordinary policy violations are recorded as would-block.
3. No explicit routes are configured and defaultPolicy is deny. In enforce mode, requests remain blocked until the real application routes are configured.
4. No verified API keys are configured, so agent identity is not verified by configured keys.
5. Doctor cannot prove that OS/container/network controls prevent direct-network, shell, filesystem, browser, database or non-HTTP MCP bypasses.

These are real configuration/deployment limitations, not warnings to suppress. Do not enable enforce mode for a real integration until its routes and verified identities have been configured and reviewed.

## Desktop MSI artifact

- File: dashboard/src-tauri/target/release/bundle/msi/AgentGuard_1.0.0-1_x64_en-US.msi
- Size: 4,198,400 bytes
- SHA256: 59599820F273510BBF0AEF2D47AE73FCF8D385D6CCF14B234C98B18AA062883B
- Packaged in: D:\AGENTGUARD\release-candidate-2026-12-28\AgentGuard_1.0.0-1_x64_en-US.msi
- Extracted executable size: 11,892,224 bytes
- Extracted executable SHA256: D4DEAECA70D98F867CD2E9556C2096179DEEB493FA297DE94F54790738B8FD93

The MSI was administratively extracted and its executable launched through Run-AgentGuard.ps1. A full install/uninstall cycle on a clean Windows VM has not been performed.

## npm engine package

- File: agentguard-1.0.0-rc.3.tgz
- npm pack: 24 files, 58.5 kB compressed, 219.8 kB unpacked.
- Includes IF YOU ARE A AI AGENT.md.
- SHA256: 3EAE309E00798CAE42A6E4B29350E43E07E87687D134C56E2424E1D2443D4CD1
- Installed in a clean temporary project.
- CLI help executed successfully.
- better-sqlite3 in-memory query returned the expected value.
- Doctor completed with 9 pass, 0 fail and 5 warnings.

## Live integration checks

The packaged Tauri app was launched against the local Node engine through the repository launcher. The following were exercised against the live engine:

- Authenticated health, stats, policy, activity and connections endpoints.
- Unauthenticated inspection request rejected with HTTP 401.
- Invalid mode and policy mutation payloads rejected.
- Observe/enforce mode changed and restored; config persistence verified.
- Loop-detection and write-dedup switches changed independently and restored to enabled.
- Frontend-to-Rust Tauri IPC confirmed active; dashboard displayed live engine state.
- Activity server-side search for MCP events returned 5 matching rows.
- Event detail drawer fetched the event and displayed decision evidence.
- Filtered CSV export produced a header plus 5 matching rows; no nonmatching routes leaked.
- Settings test and save succeeded; persisted settings did not contain the inspection token.
- Diagnostics returned Ã¢â‚¬Å“All diagnostics passedÃ¢â‚¬Â with a temporary local upstream, and correctly reported one failing check when that upstream was stopped.
- Diagnostics log view reported that the engine does not retain a diagnostics log stream instead of fabricating entries.
- Usage and overview views explicitly labelled historical time-series and per-agent attribution as unavailable.
- MCP tab explicitly labelled automatic tool discovery as unavailable.

## Dashboard interactive QA

The rebuilt MSI was administratively extracted and the extracted Windows x64 application was launched with the production launcher. Its live Tauri WebView was exercised through browser automation.

- Main interactive QA: 44/44 assertions passed.
- Additional button, dialog and keyboard QA: 15/15 assertions passed.
- Responsive layout: 36/36 assertions passed across all six screens at 1440, 1120, 860, 560, 390 and 320 CSS pixels.
- Conditional Retry/reconnect: 1/1 passed. The engine-unreachable state displayed Retry; after the local engine restarted and authenticated health passed, clicking Retry returned the dashboard to Engine connected. The UI was then verified in Settings and Policies, with Observe mode active and both loop detection and write deduplication enabled.
- Total: 96/96 assertions passed, 0 failed.
- Covered navigation, top-bar actions, quick search, Ctrl+K, activity search/filters, event details, CSV export, policy reload, observe/enforce confirmation, both guard toggles, settings save/test/logs, diagnostics, modal/drawer close paths, backdrop dismissal and Escape.
- Fixed and retested two UI defects: async Quick Search focus loss and narrow-screen Activity filter overflow.
- Detailed evidence: dashboard/QA-REPORT.md.

The conditional Retry/reconnect test is complete. The app and engine were left running; authenticated health returned ok=true.

The temporary upstream was a local test server, not a production service. No real customer API or production MCP server was connected.

## Release bundle

- Directory: D:\AGENTGUARD\release-candidate-2026-12-28
- Archive: D:\AGENTGUARD\AgentGuard-1.0.0-rc.3-Windows-x64.zip
- Outer archive checksum: see D:\AGENTGUARD\SHA256SUMS-OUTER.txt alongside the archive.
- Internal SHA256SUMS.txt covers the engine tarball and Windows MSI.

## Known scope boundaries

- Automatic API/OpenAPI and MCP tool discovery is not implemented in this desktop build. Discovery remains an optional beta capability and is not enabled by default.
- Desktop policy authoring is limited to observe/enforce mode and the two global guard switches. Route policies are displayed read-only.
- Historical analytics, per-agent cost attribution and retained diagnostics logs are not available.
- The MSI installs the desktop companion only; the Node.js engine is separately installed and operated.
- AgentGuard only protects calls routed through its proxy. Host/container/network egress controls are needed to prevent direct-call bypass.

## Still pending

Independent Gemini and Claude review, clean Windows VM install/uninstall, deployment-specific egress enforcement, real route and verified-agent configuration review, and stable-release signing/SBOM/provenance remain open. Exact-commit cross-platform CI, CodeQL, network-fault injection, TLS/HTTP2, load and soak gates passed in GitHub Actions runs 52278283103 and 52278283031. This candidate remains a release candidate, not stable 1.0.0.

---

## Historical previous-candidate evidence

The records below were produced for earlier engine-only candidates. They are retained for traceability and do not replace the current-candidate checks above.

---

## Historical previous-candidate evidence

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
| Network fault injection | Authenticated Toxiproxy job in run `51980312712` on candidate tree `c7f823b` | Pass |
| TLS edge | Caddy TLS edge; HTTP/2 and HTTP/1.1 ALPN; inspection path hidden, job in run `51980312712` on candidate tree `c7f823b` | Pass |
| k6 load regression | 15 max VUs, 45-second read/write workload, GitHub Ubuntu Node 24, job in run `51980312712` on candidate tree `c7f823b` | Pass |
| Short CI soak | Run `51980312712`, Ubuntu 26.04 / Node 24: 63,606 requests, 0 failures, 8 workers, 90.008 seconds incl. 60-second idle/GC drain, RSS growth 8 MiB / 128 MiB limit, request p95 4.59 ms, health p95 9.46 ms. | Pass |
| Local extended soak | Windows, exact source candidate `fe0b1eb`: 199,956 requests, 8 workers, 660.041 seconds incl. 60-second idle/GC drain, 0 failures, RSS growth 109 MiB / 128 MiB limit | Pass |
| Package integrity | Packed current candidate (23 files, 52.3 kB), installed tarball into a clean temporary npm project, imported `agentguard`, `/proxy`, `/store`, `/config`, opened/closed an in-memory SQLite store and ran CLI `--help` | Pass (npm emitted an allowScripts warning for `better-sqlite3`; runtime native-store smoke passed) |
| Cross-platform CI | Run `51980312712` on branch head `c7f823b32f0e54f98507ea4a9c5d811d05f0224e`, including exact candidate code/test commit `bb1042546267c831505f92ea175205cbe58182d7`: all six Node 22.13/24 Ãƒâ€” Ubuntu/Windows/macOS 15 Intel jobs passed. Toxiproxy, Caddy TLS edge, k6 and short soak also passed. The prior docs-only run `51979186036` exposed a timing race in the aggregate-buffer test on Node 22 macOS; deterministic follow-up `bb10425` resolved it. | Pass, 6/6 matrix + supporting jobs |
| CodeQL | JavaScript/TypeScript and GitHub Actions analysis, run `51980312828` on branch head `c7f823b32f0e54f98507ea4a9c5d811d05f0224e`, including exact candidate `bb1042546267c831505f92ea175205cbe58182d7` | Pass |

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

- [x] **Cross-platform CI:** run `51980312712` on candidate tree `c7f823b` (including exact code/test commit `bb10425`) passed all six Node 22.13/24 Ãƒâ€” Ubuntu/Windows/macOS 15 Intel jobs, plus Toxiproxy, Caddy TLS, k6 and short soak. Apple Silicon macOS remains outside the matrix.
- [x] **CodeQL:** current candidate analysis `51980312828` passed on candidate tree `c7f823b`.
- [x] **Security alerts:** code-scanning alerts queried after run `51980312828`; zero open alerts returned.
- [x] **Current local verification:** build, 136/136 tests across 10 files, official MCP SDK E2E, `npm audit` and `npm audit --omit=dev` all pass on Windows/Node 24.15.0. The full suite was rerun after the final deterministic test-only change in `bb10425`.
- [x] **Current local soak:** exact source candidate `fe0b1eb` completed 199,956 requests with 0 failures over 660.041 seconds, 8 workers, RSS growth 109 MiB / 128 MiB limit, request p95 33.24 ms and health p95 21 ms.
- [x] **Current network/edge/load CI:** Toxiproxy, Caddy TLS edge, k6 and bounded short soak passed in run `51980312712` on candidate tree `c7f823b`.
- [x] **Current package install:** actual 23-file tarball installed into a clean temporary project; all four package exports imported, in-memory SQLite store opened/closed and CLI help ran successfully. npm emitted an allowScripts warning for `better-sqlite3`, but the packaged native store worked.
- [ ] **Fresh independent security review:** review exact candidate `bb1042546267c831505f92ea175205cbe58182d7`. The prior Claude static audit of `b7aed84` returned FAIL; the findings have focused remediations and regression tests, but independent reproduction and re-review are still required.
- **MCP scope limitation:** the supported Streamable HTTP subset has official SDK coverage for tools/list+call, resources/list+read and prompts/list+get, plus read-method classification and SSE/header forwarding. Full OAuth authorization, completion behavior, resumability and legacy-SSE compatibility are not certified.
- **Deployment-specific validation:** the Caddy CI fixture verifies a local TLS edge, not every production ingress/network topology. Each operator must validate their actual ingress and egress controls before deploying.
- **Storage durability limitation:** physical disk exhaustion, power loss, filesystem corruption and host crash durability have not been simulated. SQL-trigger failure tests are not equivalent to physical storage failure.
- **Retention maintenance limitation:** store tests verify 29/31-day event retention boundaries, 89/91-day settled-spend boundaries, preservation of unresolved spend, and UTC daily-budget rollover. The periodic prune timer is implemented, but timer-driven pruning over a long-running process and maintenance under multi-process contention have not been independently exercised.
- **Soak limitation:** a 48-hour soak has not been run. A 10-minute local and 30-second CI profile are not substitutes for a 48-hour test.
- **Fuzzing limitation:** mutation testing and coverage-guided fuzzing are not integrated. Previous candidate tools were removed after dependency audits surfaced vulnerabilities; do not reintroduce them without a clean dependency/security review.
- **Operator deployment requirement:** enforce network egress controls so an agent cannot bypass the proxy by calling upstream services directly. AgentGuard does not control shell, filesystem, browser, database, Docker, stdio MCP or other traffic outside its HTTP proxy/middleware boundary.

## Release decision

Do not tag or publish stable `v1.0.0` until all release-blocking items in `RELEASE_CHECKLIST.md` are either passed with evidence or explicitly accepted as documented limitations by the maintainer. The current candidate has substantial positive evidence, but it is not yet an independent security PASS or a complete production-readiness verdict.


## Exact-commit CI and CodeQL verification â€” 2026-12-28

Tested source commit: `f02cb844bcedf6149663464f655d584d774233d1` on `hardening/rc3-high-fix`.

- GitHub Actions AgentGuard CI run `52278283103`: completed successfully, 10/10 jobs.
- Cross-platform matrix: Node 22.13.0 and 24.x on Ubuntu, Windows and macOS Intel; all six jobs passed build, automated tests, official MCP SDK integration, HTTPS upstream TLS and dependency audits.
- TLS edge job: Caddy TLS edge, HTTP/2 and HTTP/1.1 ALPN, inspection-path isolation; passed.
- Network fault injection: authenticated Toxiproxy integration; passed.
- k6 read/write load profile; passed.
- Short concurrent soak; passed.
- GitHub CodeQL run `52278283031`: completed successfully, 2/2 analyses (JavaScript/TypeScript and GitHub Actions).
- Run links: https://github.com/agi-guard/agentguard/actions/runs/52278283103 and https://github.com/agi-guard/agentguard/actions/runs/52278283031.

Additional local rerun on Windows, Node.js v24.15.0: engine test suite 149/149 across 13 files; TypeScript build; engine and dashboard npm audits (0 vulnerabilities each); dashboard production build; Rust fmt check; Rust clippy with warnings denied; Rust tests 3/3; official MCP SDK E2E; HTTPS upstream smoke against https://example.com/ (HTTP 200, TLS verified). The local standalone edge/Toxiproxy commands were not run because this workstation has no configured public edge URL or authenticated Toxiproxy endpoint; the isolated equivalent checks passed in the exact-commit GitHub CI run above.
