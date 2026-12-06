# Phase 14J-D28 — MCP connection lifecycle and transport upgrade

**Date:** 2026-11-30  
**Baseline:** TermAgent 1.18.0, Phase 14J-D27  
**Status:** Host implementation, complete root test inventory, distribution verification, clean-extraction rebuild, and source archive checks complete. Live third-party MCP interoperability and physical Termux/Android acceptance remain external gates.

## Objective

Upgrade TermAgent's existing MCP client to a managed user-connection workflow. Preserve the existing single-daemon ownership, ToolRegistry, PermissionGate, plugin provenance, HTTP API and typed client SDK. No second agent runtime, tool registry, permission service, or runtime dependency is introduced.

## Upstream study

The implementation was informed by immutable OpenCode and OpenClaude source revisions plus the official MCP TypeScript SDK/specification. The detailed source map, design comparison, adaptations and deferred behavior are in:

- `docs/research/PHASE14J-D28-OPENCODE-OPENCLAUDE-MCP-ADAPTATION-2026-11-30.md`

OpenCode contributes explicit connection/pool management, recoverable state and server lifecycle patterns. OpenClaude contributes transport abstraction, connection-state projection, bounded reconnect behavior, catalog refresh and stale-client guards. The official MCP specification and SDK determine the modern/legacy protocol negotiation and Streamable HTTP wire behavior; the application repositories alone are not treated as the normative protocol definition.

## Implementation

### Transport and protocol

- Added stdio and Streamable HTTP transports.
- Added automatic legacy/modern negotiation. Modern `2026-07-28` connections use `server/discover` and per-request metadata; legacy connections use `initialize`/`notifications/initialized` and legacy session behavior where offered.
- Added modern HTTP routing headers and schema-driven `Mcp-Param-*` projection for safe primitive `x-mcp-header` parameters.
- Added legacy HTTP session propagation, GET notification stream and best-effort session deletion.
- Added bounded HTTP response/event buffers, request timeouts and cancellation propagation.
- Added `tools/list` pagination with cursor repetition and maximum-page protection.
- Added modern `subscriptions/listen` and legacy tool-list-change notification handling.

### Runtime lifecycle

- Added `MCPManager`, owned by the existing daemon runtime (and reused by standalone CLI).
- Added per-server pending/connecting/connected/failed/needs-auth/disabled states and status summaries without secret headers.
- Added bounded startup concurrency, explicit connect/disconnect/reconnect/remove, five bounded exponential reconnect attempts and tool-catalog refresh.
- Added cancellation/settlement of in-progress connection handshakes on disconnect and shutdown; stale connections cannot register tools after the user disables a server.
- Server-owned registration handles ensure refresh/removal closes only that server's ToolRegistry registrations. Colliding server/tool names are isolated.
- Plugin-managed MCP servers preserve provenance and cannot be removed or spoofed through the user-server management path.

### Permission and config

- Removed the unsafe universal `risk: read` mapping. Every MCP tool is exposed as `risk: write`, `readOnly: false`, `permission.action: edit`, and `concurrency: unsafe`, then passes through the normal PermissionGate.
- HTTP(S) endpoints reject embedded URL credentials. Config headers are checked for legal token names and CR/LF, and transport-owned headers cannot be overridden.
- Server config persistence uses atomic owner-only writes (`0700` directory, `0600` file). Runtime listings omit header contents.

### Management surfaces

- Added standalone `/mcp` commands: `list`, `add`, `connect`, `disconnect`, `reconnect`, `remove`.
- Added matching daemon-attached commands.
- Added authenticated `GET/POST/DELETE /api/v1/mcp` routes and per-server lifecycle routes.
- Added typed `TermAgentClient` SDK methods and public MCP server summary/draft types.
- Reused `provider:read` and owner-granted `provider:manage` scopes; no new pairing privilege is silently granted.

## Important defect corrected

D27's inherited MCP adapter labelled every MCP tool `risk: read`, regardless of the operation described by the server. This could allow a mutating external action to bypass the normal write approval path. D28 now treats all external MCP operations as write/edit risk. The server's annotations are not a local permission grant.

## Verification

- TypeScript build: passed.
- Focused MCP/plugin lifecycle/API/route-parity suite: **23/23 passed**.
- Coverage includes: PermissionGate routing; legacy Streamable HTTP sessions/headers; modern stdio and HTTP negotiation; modern request metadata and custom parameter headers; live catalog refresh; modern subscriptions/listen; pagination; header-secret omission and owner-only config file permissions; supported-version downgrade; in-flight disconnect cancellation; daemon API add/connect/disconnect/remove; plugin provenance and existing plugin hooks.
- Full root test inventory: **1,159/1,159 passed across all 133 `tests/*.test.mjs` files**. The monolithic test command exceeded the execution window in an earlier attempt; the complete inventory was therefore run in bounded batches and isolated files, with zero failed, skipped, or cancelled tests.
- TypeScript build and `node scripts/verify-dist.mjs`: passed. `npm pack --dry-run`: passed (379 package files; 709.6 kB tarball; 3.1 MB unpacked).
- Clean extraction rebuild: passed; all generated `dist/` files matched byte-for-byte. Web View JavaScript syntax and CLI version checks: passed.
- Source ZIP: 1,127 entries including 362 `dist/` files; integrity and SHA-256 verified. The archive excludes top-level `release/`, `.git/`, `node_modules/`, `.termagent/`, and root `RESUME.md`; it retains `src/release/targets.mjs`. Checksum sidecar: `TermAgent-1.18.0-Phase14J-D28-MCP-Lifecycle-Upgrade-2026-11-30.zip.sha256`.
- During full-suite validation, corrected the current skill-descriptor label in context-token accounting and honored small-but-valid provider output caps; the 13F bounded-tool-output assertion was narrowed to measure its provider-facing result rather than an unrelated whole-prompt size threshold. The 14C SDK route inventory now includes all six MCP route IDs.

## Deliberately deferred

D28 does not claim complete MCP upstream parity. The deprecated legacy HTTP+SSE transport mode, OAuth/DCR/token refresh, Web View MCP panel, resources/prompts/roots/sampling/elicitation/task APIs, server-initiated requests and typed structured-content results remain deferred. Header secrets are owner-only plaintext in the current config file. Live third-party server and physical Termux/Android tests are not represented by the host fixture suite.

## Files changed

Primary implementation: `src/mcp/client.ts`, `src/mcp/config.ts`, `src/mcp/manager.ts`, `src/config/config.ts`, `src/plugins/components.ts`, `src/server/runtime.ts`, `src/server/api.ts`, `src/server/http.ts`, `src/protocol/api.ts`, `src/client/client.ts`, `src/cli/repl.ts`, and `src/cli/daemon-client.ts`.

Generated distribution is rebuilt from TypeScript using the repository build script; no dependencies were added.
