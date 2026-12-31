# AgentGuard Beta: launch and distribution

**Public positioning:** Open-source execution-safety tool for AI-agents.

**Release:** `v1.0.0-beta.1` (pre-release). This is an early public beta for developer evaluation, not a security-certified product and not a production security guarantee.

## What the beta is for

- Try the self-hosted HTTP reverse proxy and Node.js middleware against a test API or HTTP MCP server.
- Start in `observe` mode and inspect `would_block` decisions before considering enforcement.
- Report reproducible bugs, integration gaps, false positives/negatives, performance issues and documentation problems.
- Contribute fixes and tests through GitHub pull requests.

Do not point the beta at critical production systems or rely on it as the only security control. Do not expose the inspection endpoints publicly. Use synthetic data and non-production credentials in the demo.

## Feedback routes

- Bugs and reproducible defects: https://github.com/agi-guard/agentguard/issues/new/choose
- General feedback and design discussion: enable and use GitHub Discussions on the repository.
- Security vulnerabilities: follow `SECURITY.md`; do not publish exploit details in public issues.
- Contributions: follow `CONTRIBUTING.md`.

## Zero-budget distribution plan

### First wave: high-signal developer channels

1. GitHub repository: add accurate topics (`ai-agents`, `mcp`, `security`, `open-source`, `nodejs`, `typescript`, `api-gateway`), keep Issues open, enable Discussions, pin the beta release and a good-first-issue list.
2. Hacker News Show HN: post only when a no-signup local demo can be tried from the README. Lead with the actual technical problem and limitations; stay in the thread and answer questions. Do not solicit votes.
3. Dev.to: publish an engineering write-up with a runnable example, test methodology, threat model and lessons learned. Use `#showdev` and relevant AI/MCP tags; do not post a link-only ad.
4. Reddit: participate in relevant communities (for example r/LocalLLaMA, r/opensource, r/node, r/programming, r/MachineLearning and MCP/agent communities) only where rules permit. Prefer a technical case study or request for code review over repeated promotional links. Respect weekly project threads and self-promotion limits.
5. Product Hunt: free submission is available; schedule only after the install path, screenshots and try-it flow are clean. Use a personal maker account and never buy or coordinate artificial votes.
6. DevHunt: free permanent listing is available; its featured launch week is paid. Start with the free listing, skip the paid boost.
7. Awesome lists and directories: submit to relevant curated GitHub lists and open-source directories only when the project genuinely meets their inclusion criteria. Avoid mass low-quality directory spam.

### Creative developer acquisition

- Publish a reproducible “agent attempted the same write twice” lab: show the raw request, AgentGuard decision, and upstream side-effect counter. Keep the demo synthetic and deterministic.
- Make a 60-90 second screen recording: start a sample API + MCP server, run the agent through duplicate-write and rate-limit scenarios, inspect the event log. No exaggerated security claims.
- Publish a “break AgentGuard” challenge with a small set of safe, synthetic test cases. Ask developers to submit bypasses privately via SECURITY.md and ordinary bugs publicly.
- Create a weekly public changelog: bug, reproduction, fix, regression test. Credit external contributors.
- Offer narrowly scoped “integration recipes” for popular agent frameworks and MCP clients, each as a small PR with an executable test.
- Label a few bounded issues `good first issue`; provide exact setup commands and expected output.
- Ask maintainers of adjacent open-source agent/MCP tools for one concrete integration review, not a generic promotion swap.

## Zero-cost infrastructure options

- Source, issues, PRs and release artifacts: public GitHub repository and GitHub Releases. GitHub Free includes unlimited public repositories; GitHub Actions minutes and package quotas are plan-limited, so check current account usage before relying on CI.
- Static docs/landing page: Cloudflare Pages Free or GitHub Pages. Keep the landing page static; do not host a public enforcement proxy that accepts arbitrary third-party traffic.
- Interactive backend demo: prefer a local Docker/Node sample developers run themselves. If using a free hosted service such as Render, treat it as disposable: free services spin down after inactivity, can cold-start, and local filesystem changes are not persistent. Never store user credentials or real API payloads there.
- Package distribution: GitHub Release source archives initially. Publish to npm only after package contents, provenance, maintainer auth and install tests are verified. The `agentguard` npm package name was not found at the time of this plan; registry availability and account permissions must be rechecked at publish time.
- Feedback: GitHub Issues and Discussions; no paid feedback platform is needed for beta.
- CI: GitHub Actions on the public repository; monitor included minutes and avoid expensive soak/fuzz runs on every push.

## 30-day beta loop

### Days 1-7: establish trust

- Publish the beta release, threat-model/known-limitations notes and reproducible local sample.
- Enable Discussions, add issue templates and add 3-5 well-scoped good-first-issue tickets.
- Post one Show HN submission only after the sample is runnable without sign-up; publish one technical Dev.to article.
- KPI: 5 external install attempts, 3 actionable feedback items, 1 external reproducible bug report. These are targets, not forecasts.

### Days 8-14: integration proof

- Add one community-requested integration recipe and test.
- Ask 5 maintainers/builders for targeted technical review.
- Publish a short “what broke / what we fixed” note.
- KPI: 2 external integration tests, 2 independent code reviews, all reported bugs triaged within 72 hours.

### Days 15-21: distribution expansion

- Submit the free DevHunt listing and Product Hunt page if the demo and screenshots are ready.
- Submit to 3-5 genuinely relevant Awesome lists/directories; do not bulk-submit.
- Publish a short reproducible benchmark or fault-injection walkthrough.
- KPI: 10 unique external testers cumulative, 5 actionable issues, 2 outside contributors or reviewers.

### Days 22-30: evidence-led beta update

- Fix the highest-severity reproducible defects; add regression tests.
- Publish beta.2 only if fixes justify a new release.
- Summarize adoption evidence, known gaps and next release gates.
- KPI: 15 unique external testers cumulative, 5 reproducible bug reports or integration reviews, 3 merged external contributions (or explicitly report the actual lower count).

## Launch copy

**Short description:** AgentGuard Beta is an open-source execution-safety tool for AI-agents. A self-hosted HTTP proxy and Node.js middleware that adds deterministic controls for duplicate writes, runaway request volume, daily budgets and request validation across APIs and HTTP MCP servers.

**Beta disclaimer:** AgentGuard is in public beta. It has not completed independent production security validation. Start in observe mode, test with synthetic data and non-production credentials, review all policy decisions, and keep existing application/API security controls in place. Do not rely on AgentGuard Beta as your sole security boundary or expose its inspection endpoints publicly.

## Do not claim yet

- “Production-ready”, “security-certified”, “unbreakable”, “prevents all prompt injection”, or “stops all agent attacks”.
- Universal compatibility with every agent framework, MCP transport or API gateway.
- Proven production-scale throughput, availability or latency guarantees.
- That observe mode blocks traffic. It records decisions; it does not enforce ordinary policy violations.
- That a public hosted demo is a safe substitute for self-hosting.

## Measurement

Track unique external testers, successful clean installs, completed sample runs, issue quality/severity, time-to-triage, external PRs merged, supported integration recipes, and beta-to-beta regression rate. Stars and upvotes are vanity metrics unless they produce actual testing or contributions.
