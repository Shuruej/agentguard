# Changelog

All notable AgentGuard changes are recorded here. This project is currently in release-candidate development; no stable `1.0.0` release has been published.

## 1.0.0-rc.3 - unreleased
- Improved doctor guidance for deny-by-default configurations with no routes, and documented fixed 30-day audit-event and 90-day settled-spend retention.
- Made semantic-loop detection opt-in by default to avoid blocking ordinary polling/pagination; MCP classification now matches only configured paths, and the default upstream timeout is 120 seconds.
- Reduced large-request CPU overhead by skipping unnecessary JSON object materialization and semantic tokenization, and using a linear-time scanner for lossless JSON number canonicalization while preserving strict UTF-8 handling. Tightened config validation for wildcard origins/tool names, wildcard read-only routes and target URL credentials.
- Further reduced large JSON write-fingerprint CPU by eliminating duplicate UTF-8 decoding, fast-pathing unescaped strings and hashing already-canonical JSON directly from the original bytes; canonical key order, BOM handling, escaped-string normalization, malformed UTF-8 fallback and MCP request-ID semantics remain regression-tested.
- Release a write reservation after a fresh upstream connection is explicitly refused (`ECONNREFUSED`), and return a `not_forwarded` signal so clients can safely retry; ambiguous upstream failures remain uncertain.
- Added optional strict verified-key enforcement to prevent client-controlled identities from creating arbitrary per-principal buckets; missing or unknown keys receive HTTP 401, including in observe mode.

- Preserve original encoded request paths upstream while canonical policy matching accounts for encoded slashes, servlet matrix parameters and trailing dot/space variants.
- Exempt exact allowlisted read-only MCP tool calls from semantic-loop detection while retaining route rate limits, budgets and validation.

- Abort downstream responses when upstream streams fail or time out after headers are sent, preserving uncertain write outcomes; added per-route upstream idle-timeout overrides for long-running MCP/LLM calls.

- Preserved trailing slashes in upstream paths and exempted MCP `DELETE` session teardown requests carrying `Mcp-Session-Id` from duplicate-write reservations; ordinary `DELETE` requests remain protected.

- Preserved path casing on upstream forwarding while keeping case-insensitive canonical policy matching.
- Classified MCP retrieval/discovery methods as reads and added an exact-name `mcp.readOnlyTools` allowlist for side-effect-free `tools/call` operations; unlisted tools remain protected as writes.
- Added explicit route-level `readOnly: true` for side-effect-free ordinary HTTP endpoints; MCP method and tool-call protection is unchanged.
- Added explicit route-level `readOnly: true` for side-effect-free ordinary HTTP endpoints; MCP tool calls and other MCP mutations remain protected.
- Added exact-origin webhook allowlisting, public-DNS validation with pinned addresses, redirect rejection and a 64 KiB response cap. The IPv6 benchmarking range is rejected as non-globally-reachable.
- Added Server-Sent Events streaming regression coverage and a runnable Streamable HTTP MCP server example.
- Moved historical QA snapshots into `docs/reports/` with an index.
- Added configurable request-body idle and absolute deadlines, plus bounded aggregate body buffering and concurrent body readers.
- Restricted MCP lifecycle exemptions to recognized MCP routes and hardened JSON-RPC parsing, batch handling and duplicate fingerprints.
- Added strict configuration validation, safer generated starter defaults, Windows BOM support and route-level semantic-loop overrides.
- Made write reservations atomic across budget, route-rate and duplicate-write checks before asynchronous webhook validation.
- Added write reservation inspection and guarded reconciliation for pending or uncertain operations.
- Hardened inspection-token verification with constant-time comparison and rejected malformed UTF-8 JSON before MCP forwarding.
- Kept case-preserved upstream resource paths in duplicate-write fingerprints while retaining case-insensitive policy matching.
- Made non-2xx write outcomes conservative by default; route-level `releaseWriteOn4xx` is an explicit opt-in for APIs that guarantee pre-side-effect 4xx responses.
- Added bounded graceful shutdown, uncertain outcomes for interrupted upstream writes, and safe cancellation of writes that have not yet reached the upstream.
- Rejected webhook redirects, tightened timeout validation and expanded webhook request representations.
- Switched SQLite persistence to pinned `better-sqlite3` 12.6.2, WAL mode and `synchronous=FULL` for durable write reservations.
- Added 30-day audit-event retention and 90-day settled daily-spend retention, while preserving spend rows needed by unresolved writes.
- Reduced legitimate bulk-write false positives by disabling semantic-loop detection on mutating routes by default; routes may opt in explicitly.
- Added configuration, contribution and security documentation plus a cross-platform Node 22/24 GitHub Actions workflow.
- Preserved exact request bytes in Node middleware when the host body parser provides `rawBody` through its `verify` hook; added an Express 5 integration example and regression.
- Added regression, official MCP SDK, HTTPS, Caddy edge and soak verification.

## 1.0.0-rc.2

- Rejected MCP JSON-RPC batch arrays.
- Canonicalized request paths consistently for policy evaluation and upstream forwarding.
- Added pending, committed, released and uncertain write reservation states.
- Bound idempotency keys to principal, route and payload hash.
- Added explicit allow/deny default policy and strict configuration-key validation.
- Added RC1 SQLite schema migration and official MCP SDK regression coverage.

## 1.0.0-rc.1

- Initial release-candidate implementation of the HTTP execution-safety proxy and Node.js middleware.
- Added identity tagging, request budgets, route rate limits, duplicate-write protection, semantic-loop detection, webhook validation and SQLite audit events.