# AgentGuard Beta v1.0.0-beta.1

**Open-source execution-safety tool for AI-agents.**

AgentGuard Beta is an early public release for developers to evaluate a self-hosted HTTP reverse proxy and Node.js middleware protecting API and HTTP MCP traffic with deterministic controls for duplicate writes, runaway request volume, daily budgets and request validation.

## Install from source

Requires Node.js 22.13.0 or newer.

```bash
git clone --branch v1.0.0-beta.1 https://github.com/agi-guard/agentguard.git
cd agentguard
npm ci
npm run build
npm test
node dist/cli.js init --config agentguard.config.json
node dist/cli.js doctor --config agentguard.config.json
```

Start in `observe` mode. Configure test routes and non-production keys, inspect `would_block` events, and only consider enforcement after reviewing the generated policy decisions.

A runnable Streamable HTTP MCP sample is included at `examples/express-mcp-server.mjs`.

## What we want from beta testers

- Clean install and Node.js/Windows compatibility reports.
- API and HTTP MCP integration bugs.
- Reproducible false positives, false negatives and policy edge cases.
- Performance observations and resource-use reports.
- Documentation improvements and focused pull requests.

Please include environment details, exact reproduction steps, expected behavior and actual behavior in bug reports. Use the repository issue templates.

## Important beta limitations

This is **not a security-certified product** and has not completed independent production security validation. Do not rely on AgentGuard Beta as your sole security boundary or deploy it in front of critical production systems without your own threat assessment and testing. Start in observe mode, use synthetic data and non-production credentials, and keep existing application/API security controls in place. Observe mode records policy decisions; it does not block ordinary policy violations. Do not expose inspection endpoints publicly.

Report suspected vulnerabilities privately according to `SECURITY.md`, not in public issues.

## Included artifacts

- `agentguard-1.0.0-beta.1.tgz`: npm-compatible package tarball for local evaluation. The package is **not yet published to the npm registry**.
- GitHub-generated source archives for this tag.

## Feedback

- Bugs: https://github.com/agi-guard/agentguard/issues
- Discussions: https://github.com/agi-guard/agentguard/discussions
- Contributions: https://github.com/agi-guard/agentguard/blob/beta/CONTRIBUTING.md
- Security: https://github.com/agi-guard/agentguard/blob/beta/SECURITY.md

Thanks to developers who test, review, report bugs and contribute fixes. This beta is deliberately open for scrutiny.
