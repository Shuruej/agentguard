# AgentGuard 1.0.0 release gate

## Current candidate

- Branch: hardening/rc3-high-fix
- Engine/source implementation commit: 489d54ecece58828f00efde800c6c9f8349f9531
- Dashboard QA fix commit: 27ce4efea8ca93ba631551e5deae871a73e03f9a
- Engine package: 1.0.0-rc.3
- Windows desktop MSI: 1.0.0-1 (numeric MSI-compatible prerelease)
- Candidate state: locally built and live-tested; exact-commit CI and CodeQL passed; independent Gemini/Claude review and deployment-specific gates remain.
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
- [x] Dashboard buttons and interactive controls: 59/59 assertions passed, plus 1/1 conditional Retry/reconnect assertion.
- [x] Dashboard responsive QA: 36/36 assertions passed at six viewport widths.
- [x] Conditional Retry/reconnect test: Retry appeared during engine outage; after engine restoration, clicking Retry reconnected the dashboard successfully.
- [x] Quick-search focus and mobile Activity filter overflow defects fixed, MSI rebuilt and retested.
- [x] Current source committed; working tree clean.

## Completed exact-commit remote verification

- [x] Exact-commit cross-platform CI: 10/10 jobs passed; CodeQL: 2/2 analyses passed (GitHub runs 52278283103 and 52278283031).
- [x] Exact-commit authenticated Toxiproxy fault injection, TLS/HTTP/2 edge, k6 load and short soak checks passed in GitHub Actions run 52278283103.

Evidence and exact artifact hashes: RELEASE_EVIDENCE.md. Reviewer instructions: REVIEWER_BRIEF.md.

## Remaining release gates

- [ ] Gemini independent security/code review.
- [ ] Claude independent test run and adversarial review.

- [ ] Clean Windows install/uninstall test in a disposable VM.
- [ ] Deployment-specific egress controls proving agents cannot bypass the proxy.
- [ ] Configure real routes and verified agent credentials; review doctor warnings before enforce mode.
- [ ] Stable-release signing, SBOM/provenance and final version/tag review.

Do not tag or publish stable 1.0.0 until every remaining gate is closed and evidence is attached to the exact release commit.
