# Phase 14J-D32 — MCP Roots and legacy server-request routing

**Status:** Host implementation complete. Automated verification, package checks and archive integrity are recorded below. Live third-party MCP and physical Termux/Android acceptance remain open.

## Objective

Expose the active TermAgent workspace through the MCP Roots capability for legacy `2025-11-25` connections, using the existing MCP client and transport. Do not claim support for modern 2026-07-28 Roots input requests before implementing the newer input-request flow.

## Upstream implementation study

- OpenCode MCP client: [`packages/core/src/mcp/client.ts`](https://github.com/anomalyco/opencode/blob/ca09576590d5fd915350900687a5710893c22746/packages/core/src/mcp/client.ts), commit `ca09576590d5fd915350900687a5710893c22746`. It uses the active workspace directory as `roots/list` result, provides an opt-out and explicitly treats roots as legacy-only under the 2026-07-28 protocol.
- OpenClaude MCP client: [`src/services/mcp/client.ts`](https://github.com/Twigpine/openclaude/blob/c8eab5abf906827fe315567d9601321f17a79f42/src/services/mcp/client.ts), commit `c8eab5abf906827fe315567d9601321f17a79f42`. It advertises roots and registers a typed roots-list request handler using the original workspace path.
- Official 2025-11-25 Roots specification: [`client/roots.mdx`](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/c01206e322dc8b24c5b83f07b89edd61d7ee4c4f/docs/specification/2025-11-25/client/roots.mdx), commit `c01206e322dc8b24c5b83f07b89edd61d7ee4c4f`.
- Official 2026-07-28 Roots specification: [`client/roots.mdx`](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/0f22031afd184da466f468ea859d9ff377952727/docs/specification/2026-07-28/client/roots.mdx), commit `0f22031afd184da466f468ea859d9ff377952727`.

The source comparison and exact adaptation constraints are recorded in `docs/research/PHASE14J-D32-OPENCLAUDE-OPENCODE-MCP-ROOTS-2026-12-01.md`.

## Implementation

### MCP client

- Legacy `initialize` advertises `capabilities.roots: {}` by default.
- A server-specific `roots: false` omits the capability and causes an unsolicited `roots/list` to receive JSON-RPC `-32601`.
- `roots/list` returns exactly one root: the active TermAgent workspace path converted with Node `pathToFileURL`, plus its directory basename. Special characters are encoded correctly.
- Server-originated requests with numeric or string IDs are dispatched before pending client-response lookup, so server request IDs cannot be swallowed as unknown response IDs.
- Unsupported server requests receive `-32601`; unexpected roots parameters receive `-32602`.
- Stdio replies use the existing managed child channel. Legacy Streamable HTTP replies are POSTed through the active session with protocol/session headers and the existing OAuth token-refresh mechanism.
- The 2026-07-28 discover capability set does not advertise roots. The modern specification represents roots through `InputRequiredResult`/`inputRequests`, which is not yet implemented.

### Config/API projection

- Added optional boolean `roots` to `MCPServer` and the typed API `MCPServerDraft`.
- Validation rejects non-boolean values; declarative plugin MCP parsing preserves valid values.
- Server snapshots expose the effective setting (`true` unless explicitly disabled).
- Advertises the `mcp-roots` daemon feature.

## Regression coverage

`tests/mcp/phase14j-d32-roots.test.mjs` covers:

1. Legacy stdio capability advertisement and string-ID `roots/list` response.
2. Correct `file://` URI escaping for spaces, `#` and Unicode path characters.
3. Default roots opt-in, explicit opt-out and `-32601` response when disabled.
4. Explicit rejection of an unsupported server-originated request.
5. Legacy Streamable HTTP server request response over the session POST, including protocol/session headers.
6. Boolean config validation and effective snapshot projection.

Focused D32 tests: **5/5 PASS**.

## Verification

- Official `npm test` inventory executed as bounded serial per-file TAP runs: **1,195/1,195 across 138 files** (135 root test files and three `tests/mcp` phase files), zero failures, skips or cancellations.
- Supplemental nested agent/context/protocol/experimental UI suites: **138/138 across 20 files**. Combined verified coverage: **1,333/1,333 across 158 files**.
- `npm run build`: PASS. `node scripts/verify-dist.mjs`: PASS. All 8 Web View/prototype JavaScript files pass `node --check`.
- Clean source extraction rebuilds successfully and produces a byte-identical `dist`: **364/364 files**.
- `npm pack --dry-run --json`: **381 files / 3,270,763 unpacked bytes**. `package.json` declares no runtime, development or optional dependencies.
- ZIP integrity and SHA-256 sidecar are verified after packaging. The source archive excludes generated top-level `release/`, `.git/`, `node_modules/`, `.termagent/` and root `RESUME.md`, while retaining `src/release/targets.mjs`.
- Tests ran in bounded serial per-file batches; one combined supplemental invocation exceeded the outer command window, so the supplemental inventory was rerun in smaller batches. No test failures were reported.

## Explicit limitations

- Only the active workspace is exposed; multiple roots and dynamic root changes are not supported.
- `notifications/roots/list_changed` is not advertised because the workspace root is static for the connection lifetime.
- Modern 2026-07-28 Roots through `InputRequiredResult`/`inputRequests` are not implemented or advertised.
- Legacy `roots/list` is the only server-originated request handled; other methods receive JSON-RPC `-32601`.
- Deprecated standalone HTTP+SSE, Sampling, Elicitation, MCP Tasks, typed structured content and Web View MCP management remain separate work.
- Live third-party MCP and physical Termux/Android/browser acceptance have not been performed.

## Related documentation

- [`docs/protocol/MCP-ROOTS.md`](../protocol/MCP-ROOTS.md)
- [`docs/research/PHASE14J-D32-OPENCLAUDE-OPENCODE-MCP-ROOTS-2026-12-01.md`](../research/PHASE14J-D32-OPENCLAUDE-OPENCODE-MCP-ROOTS-2026-12-01.md)
- [`README.md`](../../README.md)
- [`ARCHITECTURE.md`](../../ARCHITECTURE.md)
