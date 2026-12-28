# AgentGuard Release Checklist

Candidate: AgentGuard 1.0.0-rc.3
Verified source commit: f02cb844bcedf6149663464f655d584d774233d1

## Passed

- [x] GitHub Actions CI: 10/10 jobs passed, final attempt 4.
- [x] CodeQL passed; 0 open code-scanning alerts.
- [x] Node 22.13 and Node 24 matrix on Ubuntu, Windows, and macOS.
- [x] Network-fault injection, TLS/HTTP2 edge tests, k6 load, and CI soak.
- [x] Windows Node 24.15.0 build and 149/149 test suite.
- [x] MCP SDK E2E and HTTPS upstream smoke.
- [x] Full and production-only npm audit: 0 vulnerabilities.
- [x] Windows 10-minute GET/health soak.
- [x] Windows mixed-traffic soak: 21,620 requests, 0 failures, GET/POST/SSE.
- [x] Desktop dashboard QA: 96/96 assertions, including Retry/reconnect.
- [x] CycloneDX production-dependency SBOM generated (34 components).
- [x] MSI and release bundle hashes verified.

## Open release gates

- [ ] Fresh independent Gemini and Claude audits against the exact verified commit. Older audit findings have remediation commits, but fresh sign-off is still required.
- [ ] Clean Windows VM MSI install/uninstall test. Current device has no Windows Sandbox and the session is not elevated.
- [ ] Authenticode signing with a trusted code-signing certificate. Current MSI is unsigned.
- [ ] Production deployment validation with real API/MCP routes and credentials, agentguard doctor, and Enforce-mode traffic.
- [ ] Host/container/network egress controls validated for the deployment so agents cannot bypass the proxy through direct network access.
- [ ] Signed build provenance/attestation and final v1.0.0 tag/release review.

## Release decision

Keep this as RC.3. Do not tag or announce stable v1.0.0 until the open gates are completed or explicitly waived.