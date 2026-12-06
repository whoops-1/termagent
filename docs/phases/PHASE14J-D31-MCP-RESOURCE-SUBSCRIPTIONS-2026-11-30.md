# Phase 14J-D31 — MCP per-resource subscriptions

**Status:** Host implementation complete. Automated verification and package checks are recorded below. Live third-party server and physical device acceptance remain open.

## Objective

Add per-resource MCP change notifications to the D28/D29/D30 connection and manager. Reuse the existing transport, event handling, authenticated daemon API, and typed SDK. Do not create a second MCP runtime or dependency.

## Upstream implementation study

The implementation follows the current upstream architecture rather than introducing an independent subscription service:

- OpenCode MCP client: [`packages/core/src/mcp/client.ts`](https://github.com/anomalyco/opencode/blob/ca09576590d5fd915350900687a5710893c22746/packages/core/src/mcp/client.ts), commit `ca09576590d5fd915350900687a5710893c22746`. Reviewed its typed connection surface, capability-gated SDK behavior and connection-owned notification/listener lifecycle.
- OpenClaude MCP client: [`src/services/mcp/client.ts`](https://github.com/Twigpine/openclaude/blob/f2c7a9f4e147eebfcbdaad1f0b279355195c99a0/src/services/mcp/client.ts), commit `f2c7a9f4e147eebfcbdaad1f0b279355195c99a0`. Reviewed its existing MCP SDK client/transport usage and reuse of the shared connection rather than adding another subscription transport.
- Official MCP 2026-07-28 subscription specification: [`subscriptions.mdx`](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/0349e28be419632e1498a3924a8ed0ba2b85d363/docs/specification/2026-07-28/basic/patterns/subscriptions.mdx), commit `0349e28be419632e1498a3924a8ed0ba2b85d363`.
- Official TypeScript SDK guide: [`docs/clients/subscriptions.md`](https://github.com/modelcontextprotocol/typescript-sdk/blob/e651cd2a16abf19803fa2f681bc21b02092b22fb/docs/clients/subscriptions.md), commit `e651cd2a16abf19803fa2f681bc21b02092b22fb`.

The 2026 protocol uses a long-lived `subscriptions/listen` request with a notification filter and correlates stream notifications through `io.modelcontextprotocol/subscriptionId`. The 2025-era compatibility path uses `resources/subscribe` and `resources/unsubscribe`. The SDK guide describes a connection-managed listener and a legacy per-resource fallback; TermAgent adapts those behaviors into its own transport and manager interfaces.

## Implementation

### MCP client

- On modern `2026-07-28` connections, includes selected URIs in the existing `subscriptions/listen` notification filter as `resourceSubscriptions`, alongside the existing tools/resources/prompts catalog-change filters.
- Validates the first acknowledgement, JSON-RPC request/subscription ID correlation, notification filter shape, and the server-honored URI set. The server may narrow the filter but cannot acknowledge unrequested URIs or notification types.
- Accepts `notifications/resources/updated` only for a live acknowledged subscription and a URI in that subscription's honored filter.
- Replaces the single connection-owned listener on subscribe/unsubscribe. Cancellation is awaited; a late acknowledgement is ignored only when its request ID is known to have been cancelled. Unknown and duplicate acknowledgements remain protocol errors.
- For legacy connections, calls `resources/subscribe` and `resources/unsubscribe` and accepts updates only for locally requested URIs. Legacy HTTP notifications continue to use the existing GET event stream.
- Registers legacy desired URI state before awaiting the subscribe response, avoiding a lost notification if the server sends an update immediately in the same stdio read; rolls back on operation failure.

### MCP manager

- Tracks desired resource subscriptions per server in daemon memory and restores them after a connection replacement/reconnect during that daemon lifetime.
- Registers the resource update handler against the current server client and ignores updates from stale/replaced clients or URIs that are no longer desired.
- Exposes status with protocol era and requested/active URI sets.
- Maintains a bounded 256-entry in-memory update ring with `sequence`, `server`, `uri` and `timestamp` only. Resource contents are not copied into the feed. Cursor metadata exposes `nextSequence`, `currentSequence`, `oldestSequence` and `hasMore`.
- Desired subscriptions and update history are volatile. They survive a transport reconnect while the daemon is alive, but not a daemon restart.

### Daemon API and client SDK

- `GET /api/v1/mcp/resources/subscriptions` — `provider:read`.
- `GET /api/v1/mcp/resources/updates?after=<sequence>&limit=<1..256>` — `provider:read`.
- `POST /api/v1/mcp/:name/resources/subscribe` — `provider:manage`.
- `POST /api/v1/mcp/:name/resources/unsubscribe` — `provider:manage`.
- URI validation requires a nonempty URI no longer than 4096 characters and rejects whitespace/control characters.
- Added typed SDK methods `listMCPResourceSubscriptions`, `listMCPResourceUpdates`, `subscribeMCPResource` and `unsubscribeMCPResource`.
- Advertises the `mcp-resource-subscriptions` feature flag.

## Regression coverage

`tests/mcp/phase14j-d31-resource-subscriptions.test.mjs` covers:

1. Modern stdio listener filter, acknowledgement, URI filtering and listener replacement after unsubscribe.
2. Legacy stdio subscribe/unsubscribe and notification filtering.
3. Modern Streamable HTTP SSE acknowledgement and resource update delivery.
4. Legacy Streamable HTTP notification delivery over the existing GET event stream.
5. Manager desired-state restoration after reconnect and bounded metadata-only update cursors.

The D28 MCP API regression file was extended to cover the new route projections, subscription mutation, active/requested state, update-feed metadata, URI rejection and unsubscribe.

Focused D31 protocol/API regressions: **6/6 PASS**.

## Verification

- Official package test inventory (`tests/*.test.mjs` and `tests/mcp/*.test.mjs`): **1,190/1,190 across 137 files**, zero failures, skips or cancellations.
- Supplemental nested agent/context/protocol/experimental UI suites: **140/140 across 20 files**.
- Combined automated tests: **1,330/1,330 across 157 files**.
- Tests were run serially in bounded batches because the monolithic `npm test` command exceeded the outer command window. Each package test file was verified individually; the initially flaky plugin-component test passed on isolated and grouped reruns.
- `npm run build`: pass.
- `node scripts/verify-dist.mjs`: pass.
- All 8 Web View/prototype JavaScript files pass `node --check`.
- Clean source extraction rebuild: `dist` is byte-identical, **364/364 files**.
- `npm pack --dry-run --json`: **381 package files**, **734,839 packed bytes**, **3,263,731 unpacked bytes**.
- `package.json` has no runtime, development or optional dependencies.

Final source ZIP: `TermAgent-1.18.0-Phase14J-D31-MCP-Resource-Subscriptions-2026-11-30.zip`, **1,231 entries**, with no top-level generated `release/` entries. It includes 364 distribution files and retains `src/release/targets.mjs`. The adjacent `.sha256` sidecar was checked with `sha256sum -c`. The archive excludes `.git/`, `node_modules/`, `.termagent/`, and root `RESUME.md`.

## Explicit limitations

- Subscription intent and the update ring are process-local memory, not durable state. They are not restored after daemon restart.
- The feed is a change signal and metadata cursor, not a durable event bus and not a cache of resource content.
- Roots, sampling, elicitation, MCP Tasks, server-originated request handling, typed structured content and binary/image/audio projections remain separate future work.
- The deprecated standalone HTTP+SSE transport and dedicated Web View MCP/OAuth panel remain unsupported.
- Live third-party MCP interoperability and physical Termux/Android/browser validation have not been performed.

## Related documentation

- [`docs/protocol/MCP-RESOURCE-SUBSCRIPTIONS.md`](../protocol/MCP-RESOURCE-SUBSCRIPTIONS.md)
- [`docs/research/PHASE14J-D31-OPENCLAUDE-OPENCODE-MCP-RESOURCE-SUBSCRIPTIONS-2026-11-30.md`](../research/PHASE14J-D31-OPENCLAUDE-OPENCODE-MCP-RESOURCE-SUBSCRIPTIONS-2026-11-30.md)
- [`README.md`](../../README.md)
- [`ARCHITECTURE.md`](../../ARCHITECTURE.md)
