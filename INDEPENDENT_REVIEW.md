# Independent AgentGuard v1.0.0 review brief

## Objective

Perform a fresh, adversarial, evidence-based review of AgentGuard as a self-hosted HTTP reverse proxy and Node.js middleware for AI-agent API traffic and HTTP-based MCP.

Review exact candidate commit `b7aed84c9ebca2410ca3087f67d5ea1ad37e9eac` on branch `hardening/rc3-high-fix`. Do not rely on prior review summaries, existing CI badges or developer claims as proof. Clone the repository into a clean environment and reproduce important claims independently.

Do not modify the reviewed branch. Use an external harness or a disposable review branch for experiments. Return findings and evidence; do not silently patch the product.

## Product boundary

AgentGuard governs HTTP/API requests that actually pass through its proxy or middleware. It does not directly mediate shell/process execution, filesystem access, browser control, database access, Docker, stdio MCP or traffic that bypasses the configured gateway. Treat network egress restrictions and loopback binding as deployment requirements, not capabilities AgentGuard can enforce by itself.

The product principle is: **block dangerous behaviour, not unfamiliar behaviour.** A security control that blocks ordinary, legitimate developer workflows without a demonstrated threat is a compatibility defect.

## Reproduction baseline

Record the exact commit SHA, operating system, architecture, CPU/RAM, Node.js/npm versions and dependency versions.

Run at minimum:

```bash
npm ci
npm run build
npm test
npm run test:mcp
npm audit
npm audit --omit=dev
```

For the network and deployment integrations, follow the exact setup documented in `CONTRIBUTING.md`. Capture the full output and preserve any failing seed/counterexample from property-based tests.

## Review areas

1. **Authentication and policy enforcement**
   - Verified and unverified identities, observe/enforce modes, default routes, unmatched routes and identity header handling.
   - Attempts to bypass policy through path encoding, normalization, Unicode, duplicate headers, alternate methods, query strings and malformed request targets.
   - Confirm that security failures fail closed and legitimate traffic is not silently changed.

2. **HTTP compatibility**
   - HTTP/1.1 methods, status codes, redirects, cookies, compression, chunked bodies, Expect/Continue, HEAD, trailers and connection lifecycle.
   - Streaming responses, SSE, client disconnects, partial upstream responses, timeout and reset behaviour.
   - Large payloads, concurrent readers and event-loop responsiveness.

3. **MCP compatibility**
   - Tool listing/calls, read-only method classification, lifecycle methods, JSON-RPC batches and malformed protocol messages.
   - Resources, prompts, completion, Streamable HTTP, SSE, Last-Event-ID/resumability and Authorization/OAuth header passthrough.
   - Identify unsupported protocol features precisely; do not assume a generic HTTP pass-through test proves full MCP compatibility.

4. **Write safety and reconciliation**
   - Concurrent duplicate writes, idempotency keys, pending/uncertain reservations, timeouts, upstream resets, proven-not-forwarded connection failures, retries and shutdown races.
   - Verify no duplicate side effect is forwarded when the prior outcome is uncertain.
   - Verify only a provably undelivered request is eligible for safe retry.

5. **Webhook and SSRF controls**
   - Exact-origin allowlists, redirects, credentials/fragments, DNS A/AAAA results, mixed public/private answers, DNS rebinding, IPv4/IPv6 special-use ranges, TLS verification, timeouts and response-size limits.
   - Check whether validated DNS results are pinned to the actual socket connection.
   - Report any path to loopback, link-local, private or special-use destinations.

6. **Persistence and accounting**
   - SQLite transactions, WAL behaviour, crash/restart recovery, audit event retention, daily budget rollover, reconciliation and concurrent processes.
   - Distinguish simulated SQL write failures from real disk-full, filesystem failure, power-loss and corruption tests.
   - Verify that storage errors cannot cause an allowed request to be forwarded without a committed decision record.

7. **Performance and resource limits**
   - Repeat the documented k6 profile and longer soak on recorded hardware.
   - Inspect p95/p99 latency, request failures, memory growth, event-loop stalls and resource exhaustion.
   - Avoid extrapolating a small CI runner result into a general capacity guarantee.

8. **Deployment and package integrity**
   - Clean npm tarball installation, CLI commands, package exports, TLS edge HTTP/2 and HTTP/1.1, inspection-path isolation and direct-proxy bypass risk.
   - State which network controls must be configured by the operator.

## Finding format

For every finding provide:

- Severity: Critical / High / Medium / Low / Informational.
- Exact affected commit and file/line references.
- Preconditions and a minimal reproducible sequence or harness.
- Expected versus actual behaviour.
- Security or compatibility impact.
- Whether the finding is exploitable in the documented deployment.
- A regression test recommendation.

Separate confirmed defects from hardening suggestions, theoretical concerns and unsupported assumptions. Do not inflate severity for style issues.

## Required final verdict

Return one of:

- **PASS:** no unresolved release-blocking defects found within the reviewed scope.
- **CONDITIONAL PASS:** no critical/high defect found, but explicit medium-risk gaps or untested boundaries remain.
- **FAIL:** at least one reproducible critical/high defect or a fundamental mismatch between advertised and actual behaviour.

List all untested areas and residual risks. A PASS is not a claim that software is bug-free or safe outside the stated product boundary.
