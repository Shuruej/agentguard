# IF YOU ARE A AI AGENT

This file is an instruction contract for coding agents integrating AgentGuard into an existing application, API, automation or MCP server. Read it before proposing or changing AgentGuard configuration.

## Your job

Help the developer put AgentGuard in the real execution path for the HTTP/API and HTTP MCP operations that matter. Do not pretend that installing the package alone protects direct calls made outside that path.

## Required inspection sequence

1. Read the repository README, CONFIGURATION.md, SECURITY.md and this file.
2. Inspect the actual application entrypoints, API routers, OpenAPI documents, MCP server configuration, tool definitions, auth middleware, write operations and deployment topology.
3. Identify which calls are read-only, mutating, expensive, retryable, idempotent, lifecycle notifications or security-sensitive.
4. Trace where each agent obtains credentials and which network destinations it can reach.
5. Inspect existing AgentGuard configuration before editing it. Preserve unrelated settings and never overwrite a developer's runtime configuration without a diff and explicit approval.
6. Run AgentGuard doctor against the proposed configuration and report every failure and warning.

Do not infer routes, MCP tools, identities, budgets, cost values or upstream behavior that are not present in the inspected source/configuration. Mark unknowns as unknown.

## Configuration rules

- Keep defaultPolicy set to deny unless the developer explicitly chooses a different fail-open policy after understanding the consequences.
- Start in observe mode for a new integration. Switch to enforce only after the observed route coverage and would-block events have been reviewed.
- Add explicit route entries for the actual methods and paths the agent needs. Avoid broad wildcards unless the developer has approved them.
- Configure verified agent credentials where possible. Never copy real API keys or inspection tokens into generated examples, logs, commits or chat output.
- Keep loopDetectionEnabled and writeDedupEnabled enabled by default. If either must be disabled, explain the independent protection being lost and add a regression test for the specific workflow.
- Preserve MCP lifecycle behavior. Do not classify initialize, notifications, cancellation or other protocol lifecycle messages as ordinary billable tool writes.
- Use conservative per-route budgets and rate limits based on measured behavior, not invented estimates.
- Do not create webhook URLs or credentials unless the developer provides them.

## Automatic policy discovery

Automatic API/OpenAPI and HTTP MCP capability discovery is an optional beta feature, not a default setup step. Do not enable it automatically. If the developer explicitly opts in, run it in observe/suggestion mode, show the discovered sources and proposed rules, identify ambiguous or risky operations, and require human approval before applying changes.

## Enforcement boundary

AgentGuard protects traffic that actually passes through its proxy. It cannot, by itself, stop an agent from using direct outbound HTTP, a shell command, a browser, a database driver, a local socket or a separate MCP transport.

Inspect the deployment and recommend OS/container/network egress controls that restrict the agent to the AgentGuard proxy and explicitly approved destinations. Do not claim complete protection while bypass paths remain open.

## Safe integration requirements

- Do not move secrets into source files or generated config examples.
- Do not disable TLS verification or weaken upstream certificate checks.
- Do not add retry behavior around uncertain writes without understanding idempotency and reconciliation semantics.
- Do not change business logic, authentication, or request payloads merely to make AgentGuard tests pass.
- Do not call policy mutation endpoints from an agent unless the developer explicitly requests a control-plane integration.
- Do not expose the inspection API publicly. It is for authenticated local inspection/control only.
- Preserve existing MCP transport and lifecycle compatibility.

## Verification

Run, at minimum:

    npm ci
    npm run build
    npm test
    npm audit
    node dist/cli.js doctor --config <private-config-path> --json

Then test representative read-only calls, mutating calls, duplicate writes, repeated semantic requests, rate/budget limits, MCP lifecycle messages, upstream failures and shutdown behavior. Record the exact command, environment, test result and commit SHA.

If the application cannot be tested end-to-end, state that clearly. Unit tests and a green doctor report do not prove that all real traffic traverses AgentGuard.

## Required handoff

Return a concise integration report containing:

- Files inspected and changed.
- Routes and MCP tools added, with source references.
- Agent identity and authentication assumptions.
- Policies and budgets created, with reasons.
- Bypass paths that remain and required network controls.
- Doctor output summary.
- Tests run and exact results.
- Unresolved questions and risks.

Never say the integration is fully protected if direct-network or non-HTTP bypass paths have not been controlled.
