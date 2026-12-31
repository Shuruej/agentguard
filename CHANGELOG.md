## [1.0.0-beta.2] - 2026-12-31

- Fixed MCP duplicate-write bypasses caused by SDK-generated `params._meta.progressToken` values. Fingerprints ignore only that transport token (and the JSON-RPC request ID); other MCP metadata and tool arguments remain part of the fingerprint.
- Reject unverified requests from headers before reading request bodies when `requireVerifiedKeys: true`, preventing unauthenticated slow clients from occupying the bounded body-reader slots.
- Added a real official MCP SDK regression: five identical `tools/call` requests with an `onprogress` handler execute the transfer once and block the remaining four. Added a 40-connection stalled unauthenticated request regression.

## [1.0.0-beta.1] - 2026-12-30

- First public beta for developer evaluation. Includes the RC3 execution-safety hardening pass, self-hosted HTTP proxy, Node.js middleware, API/HTTP MCP example, optional desktop dashboard, and structured developer feedback routes.
- Beta testers should start in observe mode, use synthetic data and non-production credentials, and report reproducible defects through GitHub Issues. This release is not security-certified and is not a production security guarantee.

## [1.0.0-rc.3] - 2026-12-28

### Added
- Optional Windows Tauri desktop companion integrated into the repository, with authenticated local engine inspection, policy/mode controls, activity filtering/details and CSV export.
- Global loopDetectionEnabled and writeDedupEnabled configuration switches, defaulting to enabled.
- Regression coverage for disabling each guard independently, strict inspection payload validation and spreadsheet-safe CSV export.

### Security and correctness
- Desktop Rust bridge rejects DNS/remote engine URLs and only sends inspection tokens to literal loopback IPs.
- Desktop settings persist non-secret values only; the inspection token remains in memory and candidate settings are verified against AgentGuard health before saving.
- Inspection configuration writes use unique temporary files; CSV export neutralizes spreadsheet formula prefixes.
- Dashboard metrics explicitly label unsupported historical, discovery and attribution data instead of displaying fabricated values.

# Changelog

All notable AgentGuard changes are recorded here. This project is currently in public beta; no stable `1.0.0` release has been published.

## 1.0.0-rc.3 - unreleased
- Fixed proxy-wide request-body capacity exhaustion: body-reader slots are scoped per proxy instance, bodyless requests do not consume slots, and slots are released immediately after body receipt rather than after long-lived upstream/SSE responses. Aggregate buffered-byte accounting remains active until the body buffer is released.
- Bounded lossless JSON canonicalization to 128 nested containers and fail-closed with HTTP 400 rather than falling back to raw-byte hashing when the limit is exceeded.
- Made route matching exact unless an explicit final `*` prefix wildcard is configured; `/` no longer matches every path. Trailing slash route configuration canonicalizes to an exact path.
- Middleware now rejects request streams that close before `end`, preventing truncated payload evaluation, accounting or forwarding.
- Applied configured route rate limits to MCP lifecycle methods and session teardown while retaining only duplicate-write and semantic-loop exemptions; a configured `POST` MCP route also supplies the cap for session `DELETE` at the same path; wildcard-method routes can cap all methods.
- Rejected duplicate JSON object keys on MCP routes and duplicate credential/idempotency header arrays; compared verified API-key digests using constant-time equality.
- Improved webhook dual-stack reliability by pinning every validated public DNS answer and allowing Node's automatic IPv4/IPv6 connection fallback without a second DNS lookup.
- Treated empty Content-Encoding as identity, accepted valid same-origin absolute-form HTTP request targets, validated loopback IPv4 addresses with IP parsing, and made `agentguard doctor` avoid creating a missing operational database.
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
- Added regression and official MCP SDK verification; expanded SDK E2E coverage to resources and prompts, bounded soak probes, Caddy TLS edge checks and bounded recovery for macOS CI jobs that never acquire a runner.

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