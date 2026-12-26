# Verification Evidence

This directory stores reviewable evidence for AgentGuard releases. Evidence is tied to an immutable Git commit and records the environment, command, result, and artifact provenance. It is not a substitute for running the checks.

## Rules

1. Never edit a captured raw log to make it look cleaner. Redact secrets only in a separately identified sanitized copy; preserve the original securely outside Git when it contains sensitive data.
2. Every record must identify the exact commit SHA, UTC timestamp, OS, architecture, runtime/tool versions, command, exit code, and PASS/FAIL/NOT RUN status.
3. A passing result applies only to the tested commit, environment, configuration, and workload. Do not transfer a result to a later commit without rerunning the gate or proving the change is documentation-only and explicitly recording that scope.
4. Keep CI run URLs and artifact IDs alongside local evidence. Prefer machine-generated reports and raw logs over screenshots.
5. Never commit credentials, tokens, private keys, customer data, production traffic, or unredacted environment dumps.
6. Independent reviews must identify reviewer/model, review date, exact commit, scope, method, findings, and verdict. AI review is not a substitute for human security sign-off.
7. Preserve failed runs and supersede them with new records. Do not silently overwrite history.
8. Do not claim a gate passed when it was skipped, unavailable, or only partially exercised.

## Layout

- `ci/`: workflow run metadata and downloaded CI artifacts.
- `security/`: CodeQL, dependency audit, threat-model and security test reports.
- `integration/`: MCP, proxy, middleware, package-install and edge integration results.
- `performance/`: load and benchmark results with workload definitions.
- `soak/`: bounded and extended soak results, including drain period and memory measurements.
- `independent-reviews/`: external review briefs, findings, responses and retest verdicts.
- `releases/`: release manifests, checksums, SBOMs, provenance references and final package verification.

Each subdirectory contains only evidence relevant to that category. See `templates/verification-record.md` for the minimum record format.
