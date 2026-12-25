# AgentGuard RC3 external security review brief

**Review target:** current HEAD of `hardening/rc3`; record and verify the exact SHA before beginning the review.
**Release status:** `1.0.0-rc.3`, unreleased. This is a review candidate, not a security certification.  
**Product:** TypeScript HTTP reverse proxy and Node.js middleware for AI-agent API and HTTP-based MCP traffic.

## Assignment

Perform an independent, adversarial security and correctness review of the current branch. Do not assume prior QA reports are complete or correct. Reproduce material findings against the current commit wherever practical. Prioritize exploitable boundary failures, unsafe write outcomes, bypasses, resource exhaustion, concurrency defects and false positives against normal developer workloads.

Do not return a generic checklist or a score without evidence. Do not report an issue solely because a feature is outside the explicitly documented enforcement boundary. Distinguish confirmed findings from hypotheses and design trade-offs.

## Product contract and boundaries

AgentGuard applies deterministic controls to HTTP requests that traverse its reverse proxy or correctly mounted Node.js middleware. It is intended for independent AI-agent developers and small automation teams.

It aims to prevent repeated or duplicate writes, runaway request volume, uncontrolled configured API spend, malformed HTTP-based MCP requests, and configured validation failures. Enforcement is deterministic; no LLM is in the enforcement path.

It does **not** directly protect shell/process execution, filesystem access, browser automation, database connections, Docker, stdio MCP, or network traffic that bypasses the proxy/middleware. Operators must route protected traffic through AgentGuard.

The design principle is: block dangerous behaviour, not unfamiliar behaviour. False positives against legitimate bulk operations, case-sensitive resource identifiers, distinct query strings, retries after confirmed rejection, and ordinary MCP lifecycle traffic are in scope for review.

## Threat model assumptions

Treat the following as attacker-controlled or unreliable:

- Request method, path, query, headers, body bytes, encoding and request timing.
- Concurrent requests, duplicate requests, client disconnects and shutdown timing.
- Upstream status codes, response timing, connection resets and incomplete streams.
- DNS answers for webhook hostnames, including mixed A/AAAA answers and DNS changes.

Treat local configuration, the configured upstream target and the exact webhook origin allowlist as operator-controlled trust decisions. Challenge whether the implementation enforces those decisions safely; do not assume a hostname allowlist alone makes DNS resolution safe.

Assume a deployment may sit behind a TLS edge proxy. Check the documented trust boundaries and whether any forwarded header is trusted without explicit proxy configuration.

## Highest-priority review areas

1. **Webhook egress / SSRF:** exact-origin validation, URL parsing, DNS A/AAAA handling, public/special-use address classification, DNS-rebinding resistance, socket IP pinning, TLS certificate and hostname verification, SNI, redirects, timeouts, response-size caps, IPv4-mapped IPv6 and cloud metadata destinations.
2. **Write safety:** payload fingerprints, path/query identity, `Idempotency-Key` binding, concurrent reservations, pending/committed/released/uncertain transitions, upstream 2xx/non-2xx semantics, explicit `releaseWriteOn4xx`, webhook delay, client disconnect, proxy shutdown, crash recovery and reconciliation.
3. **Identity and policy:** credential precedence, conflicting auth headers, verified key binding, principal/agent identifiers, client isolation behind reverse proxies, default-policy behavior, route matching, wildcard/shadowed routes and MCP lifecycle exemptions.
4. **MCP handling:** JSON-RPC batch arrays, malformed UTF-8, compressed bodies, lifecycle methods, `tools/call` duplicate detection, protocol-defined retrieval methods, explicit `mcp.readOnlyTools` classification and false-positive risk, Streamable HTTP compatibility, SSE streaming, and whether non-MCP REST routes can gain protocol exemptions.
5. **Resource limits and transport:** body size, aggregate buffered memory, concurrent readers, slow/stalled clients, total/idle deadlines, backpressure, upstream timeouts, hop-by-hop headers, response streaming, shutdown drain and retained memory.
6. **SQLite durability and concurrency:** transaction boundaries, WAL and synchronous settings, busy retry behavior, multi-process writers, schema migrations, reservation atomicity, event retention and spend accounting.
7. **Node middleware:** body-parser integration, exact `rawBody` handling, request stream consumption, `next()`/error behavior, response finish/close listeners and differences from standalone proxy enforcement.
8. **Inspection endpoints and secrets:** authentication, constant-time token comparison, path normalization, accidental token forwarding, public bind configuration and edge-proxy exposure.
9. **Developer false positives:** bulk updates with changing IDs, case-sensitive upstream paths, stable versus reordered query strings, legitimate retry patterns, similar-but-distinct tools and shared caller identity behind a proxy.

## Required test commands

Run from a clean checkout of the review target:

    npm ci
    npm run build
    npm test
    npm run test:mcp
    npm run test:soak
    npm run test:https-upstream
    npm audit
    npm audit --omit=dev

Use Node 22.13.0 and Node 24 on Linux, Windows and macOS where available. Report platform/version coverage separately. The built-in soak runs for ten minutes by default, then observes a sixty-second idle/GC drain.

## Required finding format

For each confirmed finding provide:

- Severity and confidence.
- Exact affected file, function and line range at the reviewed commit.
- Preconditions and attacker capabilities required.
- A minimal reproducible request, test or script.
- Observed result versus expected result.
- Concrete security or reliability impact.
- A minimal fix and regression test.

For each suspected issue that cannot be reproduced, state what evidence is missing. Explicitly list areas tested with no finding. Separate security vulnerabilities from correctness defects, compatibility problems and documentation gaps.

## Release recommendation

Conclude with one of: **block release**, **conditional after named fixes**, or **no blocking findings in the reviewed scope**. This is an independent review conclusion only if the reviewer actually inspected and tested the current commit. A green CI run or CodeQL result is supporting evidence, not a replacement for this review.
