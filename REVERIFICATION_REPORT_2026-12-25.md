# AgentGuard V1.0 Re-verification Report

Date: 2026-12-25
Environment: Windows / PowerShell
Project: D:\\agentguard-v1.0\\agentguard
Node.js: v24.15.0
npm: 11.19.0

## Summary

The existing TypeScript V1 build passed a fresh dependency install, dependency audits, TypeScript build, all 31 automated tests, a reproduced 8-process SQLite budget stress test, and an HTTP JSON-RPC MCP proxy integration test.

This is a local re-verification of the listed scenarios. It is not a third-party penetration test, formal security certification, or production-scale test.

## Fresh build and package checks

| Check | Result |
| --- | --- |
| `npm ci --no-audit --no-fund` | PASS; 39 packages installed |
| `npm audit` | PASS; 0 vulnerabilities |
| `npm audit --omit=dev` | PASS; 0 vulnerabilities |
| `npm run build` | PASS; TypeScript compilation |
| `npm test` | PASS; 31/31 tests |
| `npm pack --dry-run` | PASS; 18 files, 18.9 kB package |
| CLI `version` | PASS; reports agentguard 1.0.0 |
| CLI `init` | PASS; generated valid default enforce-mode JSON config |

Targeted regression run:
- Webhook redirect rejection: PASS.
- Integer microdollar $0.30 budget boundary: PASS.
- Upstream Connection-nominated response header stripping: PASS.
- Result: 3 passed, 28 skipped by test-name filter.

## Multi-process SQLite stress

Used a new temporary SQLite database, not the retained QA database.

- 8 independent Node.js processes.
- 40 reservations per process; 320 total attempts.
- Budget cap: $0.05.
- Reservation cost: $0.01.

Observed:
- Accepted: 5.
- Rejected: 315.
- SQLite errors: 0.
- Stored spend: $0.05.

Result: PASS. Temporary database and test script were cleaned up.

## MCP HTTP JSON-RPC integration

Ran a live local HTTP proxy, mock MCP-compatible JSON-RPC backend, and validation webhook. All requests passed through the built AgentGuard proxy.

Observed:
- `initialize`: HTTP 200.
- `notifications/initialized`: HTTP 200.
- `tools/list`: HTTP 200.
- First `tools/call`: HTTP 200.
- Identical repeated `tools/call`: HTTP 409, `duplicate_write_blocked`.
- Disallowed tool name evaluated by the configured validation webhook: HTTP 403, `validation_rejected`.
- Backend received 4 requests; duplicate and denied tool calls did not reach it.

Result: PASS for the tested HTTP JSON-RPC flow.

Scope qualification: this used a mock MCP-compatible backend, not a third-party MCP SDK/server implementation. Tool-specific permission logic was performed by the configured validation webhook. AgentGuard V1 does not currently ship a native per-tool permission policy engine.

## Documentation update

README now explains:
- Protection applies only to requests routed through the reverse proxy or installed middleware.
- Direct shell, process, filesystem, browser, database, cloud and non-HTTP MCP operations are outside V1 interception unless separately constrained.
- Direct network bypass must be prevented with network egress controls and backend authorization.
- Validation hooks are route-level; custom webhook logic can inspect MCP tool calls.
- Redirect rejection alone is not complete SSRF/egress protection.
- AgentGuard V1 is not yet a global identity, reputation or settlement network.

The README's unsupported "production-ready" claim was removed.

## Remaining release gaps

1. The project directory has no `.git` metadata. A clean working tree, commit identity and reproducible source diff could not be verified.
2. There is no dedicated `self-test`, `doctor` or `verify` command in the current CLI/package scripts. The `init` command was smoke-tested, but this is not an automated environment self-test.
3. MCP integration was tested against a mock JSON-RPC backend, not a real external MCP server/SDK.
4. No built-in per-tool permission engine exists; fine-grained decisions currently require a custom validation webhook.
5. Webhook destinations still require operator-managed trust and outbound network restrictions. Redirect blocking does not by itself prevent requests to private, loopback or link-local destinations.
6. Direct shell/filesystem/browser/database actions and network paths that bypass AgentGuard remain outside its enforcement boundary.
7. No independent third-party penetration test or production-scale soak test has been performed.

## Verdict

**Technical re-verification: PASS for the scenarios listed above.**

**Release candidate status: CONDITIONAL.** The build, automated suite, package dry-run, SQLite stress reproduction and tested MCP HTTP flow passed. Before calling this a public release candidate, restore/establish Git source control, add a proper self-test/doctor workflow, test against a real MCP server, and decide whether the current webhook-based permission model is sufficient for V1.


## Addendum: Doctor and real MCP SDK verification

Date: 2026-12-25

### AgentGuard Doctor

Added `agentguard doctor` and `npm run doctor`, with optional machine-readable `--json` output.

Healthy local fixture:
- 7 checks passed.
- 0 failed.
- 1 expected warning documenting enforcement boundary.
- Exit code 0.

Unreachable upstream fixture:
- Upstream connectivity correctly reported failed (`ECONNREFUSED`).
- Overall `ok=false`.
- Exit code 1.

Doctor uses a temporary SQLite database for schema/write/read verification and removes it after the check. It checks webhook TCP/TLS reachability only; it does not send test tool calls to production webhooks or prove custom webhook policy correctness.

### Official MCP SDK end-to-end

Added development-only test dependencies and reproducible script:
`npm run test:mcp`

The test uses:
- Official `@modelcontextprotocol/sdk` `McpServer`.
- Official `StreamableHTTPServerTransport`.
- Official SDK `Client` and `StreamableHTTPClientTransport`.
- A real local HTTP MCP server using the SDK's Express integration.
- AgentGuard reverse proxy between the SDK client and server.
- A local validation webhook.

Observed:
- Client initialized a session through AgentGuard.
- Listed both registered tools.
- First `safe_echo` tool call succeeded.
- Identical repeat tool call with a new JSON-RPC ID was blocked with HTTP 409.
- Same tool with different arguments succeeded.
- A `restricted_operation` call was rejected by the configured validation webhook.
- Safe tool handler executed exactly twice.
- Restricted tool handler executed zero times.

This surfaced and fixed a duplicate-detection bug: JSON-RPC request IDs are now excluded from the fingerprint for MCP `tools/call` messages, while tool names and arguments remain fingerprinted.

Important scope: fine-grained tool permission in this test is supplied by the configured webhook. AgentGuard V1 still does not contain a native per-tool permission policy language.

### Final fresh verification after changes

- Unit tests: 32/32 passed.
- TypeScript build: passed.
- Real MCP SDK end-to-end: passed.
- Full npm audit: 0 vulnerabilities.
- Production npm audit: 0 vulnerabilities.

### Release status

The local build now has a reproducible real-SDK MCP integration test. It is still a locally verified candidate, not an independent security certification or third-party penetration test.


## RC1 lock

The verified codebase has been versioned as `1.0.0-rc.1`. CLI version output, package metadata, lockfile and README identify the same release candidate. RC1 is a locally verified pre-release candidate; it is not a claim of independent security certification.
