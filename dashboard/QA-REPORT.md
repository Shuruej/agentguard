# AgentGuard Desktop — Interactive QA Report

## Final verification addendum (2026-12-28)

- Verified source commit: f02cb844bcedf6149663464f655d584d774233d1.
- Final dashboard result: 96/96 assertions passed, including Retry/reconnect after the engine was unavailable.
- GitHub Actions CI on the same source commit: 10/10 jobs passed, final attempt 4.
- CodeQL: passed; 0 open code-scanning alerts.
- Windows Node 24.15.0: 149/149 tests, MCP E2E, HTTPS upstream smoke, and npm audit passed.
- Windows mixed-traffic soak: 21,620 GET/POST/SSE requests, 0 failures, p95 234 ms.
- The extracted MSI was relaunched and the dashboard returned to its connected state after the outage/reconnect test.

Date: 2026-12-28
Target: Windows x64 Tauri desktop application, installed MSI extracted into a clean directory and launched with the production launcher.
Engine: AgentGuard 1.0.0-rc.3, Node.js v24.15.0.
Desktop bundle: AgentGuard_1.0.0-1_x64_en-US.msi.

## Results

| Test group | Assertions | Result |
|---|---:|---|
| Main interactive QA | 44 | 44 passed, 0 failed |
| Additional button / dialog QA | 15 | 15 passed, 0 failed |
| Responsive viewport QA | 36 | 36 passed, 0 failed |
| Retry / reconnect | 1 | 1 passed, 0 failed |
| Total | 96 | 96 passed, 0 failed |

The 36 responsive checks cover all six dashboard screens at 1440, 1120, 860, 560, 390 and 320 CSS pixels. The Activity table is intentionally horizontally scrollable inside its table container. The Activity filter group is horizontally scrollable inside its own container on narrow viewports; the document itself has no horizontal overflow.

## Interactive controls exercised

- Brand button and all six primary navigation buttons.
- Top-bar quick search, refresh and Ctrl+K shortcut.
- Overview Diagnostics, Activity, Policies, Usage and recent-event search shortcuts.
- Activity search input and All / Allowed / Blocked / Would block filters.
- Activity event rows, event-detail drawer, drawer close, backdrop dismissal and Escape.
- CSV export action and filtered export path.
- Policy reload, Observe / Enforce confirmation and persistence.
- Route permissions, MCP tools and Loop & Dedup tabs.
- Loop detection and write-dedup toggles, including cancel, disable, engine-state verification and re-enable.
- Connections diagnostics success path with a temporary local upstream, and failure path with the upstream stopped.
- Settings connection test, Save confirmation, Cancel, save/persistence, View log availability and drawer close.
- Modal close icon, Cancel, confirmation, backdrop dismissal and Escape.
- Disabled All-time range controls are verified disabled because the engine does not collect historical time slices.

## Defects found and fixed during QA

1. Quick Search / Ctrl+K could lose input focus when the asynchronous activity refresh completed after navigation. Navigation now restores focus after the refresh promise settles.
2. At narrow mobile widths, the Activity decision-filter group extended beyond its toolbar. The filter group now has a bounded width and internal horizontal scrolling.

Both fixes were included in the rebuilt production MSI and retested against the extracted MSI application.

## Current desktop MSI artifact

- SHA256: 59599820F273510BBF0AEF2D47AE73FCF8D385D6CCF14B234C98B18AA062883B
- Extracted executable SHA256: D4DEAECA70D98F867CD2E9556C2096179DEEB493FA297DE94F54790738B8FD93

## Conditional / unavailable controls

- The engine was deliberately stopped to expose the unreachable state. The Retry button appeared, was clicked after the same local engine was restored, and the dashboard returned to its connected Overview state. Authenticated engine health was independently confirmed after restart.
- Preview-only dismiss-banner is not present in the live Tauri desktop app.
- Automatic API/OpenAPI and MCP discovery is not implemented in this build.
- Historical time-series analytics and arbitrary route-policy authoring are not implemented. Their controls are correctly shown as unavailable/read-only rather than fabricated.

## Scope

This is a Windows x64 desktop interaction and responsive-layout pass. It does not replace Gemini/Claude independent security review, cross-platform CI, CodeQL, clean-VM install/uninstall, TLS/HTTP2/load/soak testing or deployment egress validation.
