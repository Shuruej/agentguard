# AgentGuard external developer acceptance test

## Target

Repository: https://github.com/agi-guard/agentguard

Review exact commit: `bb1042546267c831505f92ea175205cbe58182d7`

Branch: `hardening/rc3-high-fix`

Act as an independent AI-agent developer who has never used AgentGuard. Do not modify the reviewed branch. Use a clean clone and a disposable test project for all experiments.

## Objective

Determine whether a competent developer can understand, install, configure, integrate, test and troubleshoot AgentGuard without help from its author. Focus on usability and legitimate developer traffic, not on adding features.

Product boundary: AgentGuard governs HTTP/API traffic that actually passes through its HTTP reverse proxy or Node.js middleware. It does not directly control shell/process execution, filesystem access, browser control, database access, Docker, stdio MCP or traffic that bypasses the configured gateway.

## Environment and baseline

Record OS, architecture, CPU/RAM, Node.js, npm and exact commit.

Use Node.js >=22.13.0. Run:

```bash
npm ci
npm run build
npm test
npm run test:mcp
npm audit
npm audit --omit=dev
```

Do not treat a README claim or green badge as proof. Preserve full command output.

## Developer acceptance scenarios

1. **Fresh install**
   - Follow the README quick start literally from a clean directory.
   - Verify `agentguard init`, generated configuration, CLI help/version, `agentguard doctor`, start and shutdown.
   - Identify missing prerequisites, ambiguous steps, incorrect paths, confusing errors and any undocumented manual setup.

2. **Reverse-proxy integration**
   - Start a minimal local HTTP API and put AgentGuard in front of it.
   - Test GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS, JSON, form data, empty bodies, query strings, cookies, authorization headers, chunked uploads and ordinary redirects.
   - Confirm original upstream paths, queries and relevant headers are preserved.
   - Test bodyless requests and long-lived SSE responses alongside ordinary requests.
   - Verify exact routes, explicit final-`*` prefix routes, root route behavior and `defaultPolicy: deny`.

3. **Node middleware integration**
   - Follow the Express example in a fresh application.
   - Confirm the middleware order and body-parser/raw-body instructions are understandable.
   - Test normal JSON writes, malformed bodies, client disconnects, authentication, validation rejection and spend/rate accounting.
   - Confirm a normal client disconnect does not call the next handler or charge an incomplete write.

4. **MCP integration**
   - Use the official MCP SDK Streamable HTTP client/server.
   - Test initialize, tools/list, tools/call, resources/list/read, prompts/list/get, SSE, session DELETE and relevant headers.
   - Confirm configured route rate limits apply to lifecycle methods and session DELETE.
   - Identify unsupported OAuth authorization, completion, resumability or legacy SSE behaviour precisely. Do not infer full MCP conformance from a basic tool call.

5. **False-positive and compatibility review**
   - Try ordinary developer patterns: polling, pagination, repeated read requests, legitimate retries, common API headers, empty Content-Encoding, absolute-form same-origin proxy targets, large but valid JSON and dual-stack webhook hosts.
   - Identify any normal request that is unexpectedly blocked or altered.
   - For each suspected false positive, provide the smallest reproducible request and explain why a normal developer would send it.

6. **Package quality**
   - Pack the package, install the tarball into a separate temporary project and import every documented export.
   - Verify the CLI executable works after package installation.
   - Check that package contents contain no secrets, local artifacts or development-only files.

## Required report

Return a concise report with:

- Overall developer acceptance: PASS / CONDITIONAL PASS / FAIL.
- Exact commit and environment.
- Commands and scenarios actually run.
- Installation and quick-start friction, with exact steps.
- Confirmed functional defects, each with reproduction and expected/actual result.
- False positives or compatibility issues, with concrete request examples.
- Unsupported features or boundaries that documentation should state more clearly.
- Improvements that are genuinely release-blocking versus optional polish.

Do not edit the reviewed branch. Do not invent results for scenarios you could not execute. Separate confirmed defects from preferences and speculative concerns.
