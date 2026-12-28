# Security Policy

## Release status

AgentGuard has not published a stable `1.0.0` release yet. The current `hardening/rc3-high-fix` branch is a release candidate for controlled review and testing, not a security certification.

## Reporting a vulnerability

Please do not disclose suspected vulnerabilities in a public issue or discussion. Use GitHub's private vulnerability reporting from the repository's **Security** tab when available. If private reporting is unavailable, contact the repository maintainer through their GitHub profile and request a private reporting channel.

Include:
- A concise impact description.
- The affected commit or release candidate.
- Node.js version and operating system.
- A minimal reproduction and expected versus actual behavior.
- Redacted configuration and logs.

Never include API keys, inspection tokens, webhook secrets, customer data or production credentials.

## Identity and authentication

`verifiedKeys` identifies configured API-key credentials. By default, unverified requests remain compatible with observe-mode and mixed human/agent deployments; their client-supplied API keys or user-agent strings are not trustworthy identities and can be rotated to create new per-principal buckets. For deployments that need principal-bound budgets and duplicate-write controls against untrusted callers, configure real secrets in `verifiedKeys` and set `requireVerifiedKeys: true`. Missing or unknown keys are then rejected with HTTP 401 even in observe mode. Protect the configuration file and rotate credentials if exposed. This is shared API-key authentication, not end-user authentication, per-user authorization, or proof that a caller is a benign agent.

## Scope

The supported enforcement boundary is HTTP traffic that traverses the AgentGuard reverse proxy or correctly installed Node.js middleware, including HTTP-based MCP routes. Direct shell/process, filesystem, browser, database, cloud and non-HTTP MCP operations, plus traffic that bypasses the proxy or middleware, are outside the product's direct enforcement boundary.

A report demonstrating a bypass around the documented HTTP enforcement path is in scope. A report involving an unprotected path that is explicitly outside that boundary should explain the deployment configuration and how the path was expected to be protected.

MCP protocol retrieval/discovery methods such as `resources/read`, `resources/templates/list`, `prompts/get` and `completion/complete` are classified as reads. Operators may also set route-level `readOnly: true` only when a specific ordinary HTTP route/method is guaranteed to have no side effects; avoid broad wildcard routes. This flag never overrides MCP `tools/call` or other MCP write protection. Operators may explicitly list side-effect-free MCP tool names in `mcp.readOnlyTools` to avoid duplicate-write false positives. This is a security-sensitive trust decision: only list tools whose implementation is verified to have no side effects. Unlisted tools remain protected as writes, and the allowlist does not disable route rate limits, budgets or validation.

## Supported versions

Until a stable release is published, test against the latest release-candidate branch. No stable-version support or response-time commitment is promised yet.

## Desktop companion boundary

The optional desktop app is an inspection/control client, not an enforcement boundary. It must connect only to a literal loopback IP, sends the inspection token only in the authenticated header, and never stores that token in its settings file. Do not expose the engine inspection API through a public ingress or reverse proxy. The engine remains the only enforcement authority; deployment egress controls are still required to prevent direct-call bypasses.
