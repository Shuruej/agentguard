# AgentGuard 1.0.0 release gate

## Current candidate

- Branch: hardening/rc3-high-fix
- Source implementation commit: 489d54ecece58828f00efde800c6c9f8349f9531
- Release evidence commit: d94294699c9361d05499c403d5e074dc1c5c1e16
- Engine package: 1.0.0-rc.3
- Windows desktop MSI: 1.0.0-1 (numeric MSI-compatible prerelease)
- Candidate state: locally built and live-tested; ready for independent Gemini/Claude verification.
- This is not a stable 1.0.0 release.

## Completed locally

- [x] Engine build and 149/149 tests across 13 files.
- [x] Engine npm audit: 0 vulnerabilities.
- [x] Desktop npm audit: 0 vulnerabilities.
- [x] npm package installed in a clean smoke project; CLI and SQLite runtime smoke passed.
- [x] Doctor: 9 passed, 0 failed, 5 configuration/deployment warnings.
- [x] Frontend production build; Rust fmt and clippy with warnings denied; Rust tests 3/3.
- [x] Windows x64 MSI built and administrative extraction verified.
- [x] Live Tauri IPC and engine integration tested: settings, mode, guard toggles, activity search/details, filtered CSV, diagnostics and token non-persistence.
- [x] Local launcher tested from an idle engine state; it started the engine and opened the MSI-extracted desktop app.
- [x] Current source committed; working tree clean.

Evidence and exact artifact hashes: RELEASE_EVIDENCE.md. Reviewer instructions: REVIEWER_BRIEF.md.

## Remaining release gates

- [ ] Gemini independent security/code review.
- [ ] Claude independent test run and adversarial review.
- [ ] Cross-platform CI and CodeQL for this exact commit.
- [ ] Network-fault, TLS/HTTP2, load and soak verification for this exact commit.
- [ ] Clean Windows install/uninstall test in a disposable VM.
- [ ] Deployment-specific egress controls proving agents cannot bypass the proxy.
- [ ] Configure real routes and verified agent credentials; review doctor warnings before enforce mode.
- [ ] Stable-release signing, SBOM/provenance and final version/tag review.

Do not tag or publish stable 1.0.0 until every remaining gate is closed and evidence is attached to the exact release commit.
