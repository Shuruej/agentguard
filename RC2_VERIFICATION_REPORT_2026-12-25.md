# AgentGuard v1.0.0-rc.2 verification report

Date: 2026-12-25  
Repository: `D:\agentguard-v1.0\agentguard`  
Baseline: `f64595d2bf8e1d12f4c82a7be6a27164a7b82aa3`  
Node.js: `v24.15.0`

## 1. Before-fix reproduction

A local HTTP proxy harness was run against the RC1 build, with a local upstream and a controllable validation webhook.

| Case | Exact observed RC1 result |
|---|---|
| One-element MCP JSON-RPC batch containing `tools/call` | HTTP `200`; forwarded to upstream; webhook's object-only check saw no top-level `method` and allowed it |
| `/api/danger/` against exact `/api/danger` block route | HTTP `200`; upstream reached |
| `/api//danger` | HTTP `200`; upstream reached |
| `/API/danger` | HTTP `200`; upstream reached |
| `/api%2fdanger` | HTTP `200`; upstream reached in this bare Node upstream harness |
| `/api%5cdanger` | HTTP `200`; upstream reached in this bare Node upstream harness |
| `/api%00danger` | HTTP `200`; upstream reached in this bare Node upstream harness |
| `/api/./danger` | HTTP `403`; this particular variant did **not** bypass in this environment because URL parsing normalized the dot segment |
| Identical POST after upstream HTTP `400` | First request `400`; retry incorrectly blocked by AgentGuard with `409 duplicate_write_blocked` |
| Identical POST after upstream HTTP `500` | First request `500`; retry blocked with `409 duplicate_write_blocked`, with no outcome state |
| Same write payload with two random Idempotency-Keys | Both requests HTTP `200`; duplicate protection bypassed |

The encoded path results are specific to this raw Node upstream harness. Claude's Express observation that some encoded variants returned 404 is framework-dependent; it does not make policy bypass safe.

## 2. After-fix reproduction

The after-fix harness and permanent regression suite confirm:

| Case | Exact observed RC2 result |
|---|---|
| MCP JSON-RPC batch array | HTTP `400`, `mcp_batch_not_supported`; exact instruction: `Send one JSON-RPC request at a time; batch arrays are disabled.`; no webhook or upstream execution |
| `/api/danger`, `/api/danger/`, `/api//danger`, `/api/./danger`, `/API/danger` | All HTTP `403` on the configured block route |
| `/api%2fdanger`, `/api%5cdanger`, `/api%00danger` | All HTTP `400 invalid_path`; not forwarded |
| Upstream HTTP `400` | First request `400`; identical retry reached upstream and returned `400` again; reservation released |
| Upstream HTTP `500` | First request `500`; retry HTTP `409` with top-level `state: "uncertain"`; upstream hit once |
| Upstream timeout | First request HTTP `502`; retry HTTP `409` with top-level `state: "uncertain"`; upstream hit once |
| Same payload with two random Idempotency-Keys | First request HTTP `200`; second HTTP `409` with `state: "committed"` |
| Same Idempotency-Key with a different payload | HTTP `422 idempotency_key_conflict` |
| Same Idempotency-Key after a released 4xx, different payload | HTTP `422 idempotency_key_conflict`; released reservation no longer blocks same-payload retry, but key-to-payload binding is retained for the dedup window |
| Canonical path forwarded upstream | `/API//SAFE/./ITEM/` evaluated and forwarded as `/api/safe/item` |

A separate regression verifies that MCP batch arrays remain hard-rejected in `observe` mode, even if the observe-mode budget check would otherwise report a violation.

Raw result summaries: `RC2_AFTER_REPRO.json` and `RC2_DOCTOR.json`.

## 3. Implemented changes

- MCP JSON-RPC batch arrays are rejected on enabled `/mcp` routes before validation or upstream execution.
- Shared `canonicalizePath()` is used for route matching and forwarding. It safely decodes/re-encodes URI paths, lowercases paths, collapses duplicate slashes, resolves POSIX dot segments, strips trailing slashes except root, and rejects encoded separators, null bytes, ambiguous query/fragment delimiters and malformed encoding.
- Write reservations now transition from `pending` to `committed`, `released`, or `uncertain`. Upstream 2xx commits, 4xx releases, and 5xx/timeout/socket errors become uncertain. Retries against uncertain writes return 409 and expose `state: "uncertain"`.
- Idempotency keys are stored with principal, route and payload hash. A new key cannot bypass payload deduplication; reusing a key with another payload returns 422.
- Write fingerprints include method, canonical path, query and canonical payload hash.
- Added `defaultPolicy: "allow" | "deny"`; default is allow for compatibility. Doctor warns when allow is active.
- Unknown top-level, route, validation and MCP config keys are rejected.
- RC1 SQLite `write_cache` databases are migrated before RC2 indexes are created; a migration regression test covers the old schema.
- README and CLI/package version metadata updated to `1.0.0-rc.2`.

**Compatibility note:** canonical paths are lowercased before upstream forwarding. This deliberately makes route matching case-insensitive and can change behavior for case-sensitive upstream applications. Configure lowercase route paths and test compatibility before deployment.

## 4. Verification

| Check | Result |
|---|---|
| `npm ci --no-audit --no-fund` | Passed; 134 packages installed |
| `npm run build` | Passed |
| `npm test` | **44/44 passed** across 2 test files |
| Existing suite | All 32 existing test cases pass, including 8-process / 320-reservation SQLite contention test |
| New RC2 regression suite | 12/12 passed |
| `npm run test:mcp` | Passed with official MCP SDK client/server; duplicate write blocked, distinct arguments allowed, restricted operation denied |
| `npm audit` | 0 vulnerabilities |
| `npm audit --omit=dev` | 0 vulnerabilities |
| `agentguard version` | `agentguard 1.0.0-rc.2` |
| `agentguard doctor --config agentguard.config.example.json --json` | 7 passed, 0 failed, 2 warnings; includes expected `defaultPolicy=allow` and enforcement-boundary warnings |
| RC1 database migration regression | Passed |
| `git diff --check` | Passed; only normal Windows LF/CRLF conversion warning was emitted |

## 5. Scope and limitations

This is a local regression and integration verification, not a penetration test or security certification. The harness used local HTTP upstreams and a local webhook. TLS/HTTP2, long-lived SSE, soak testing, memory-leak testing and independent third-party review were not performed in this pass. The proxy still only protects traffic that traverses it or correctly installed middleware.
