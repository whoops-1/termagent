# Phase 14J-D31 — upstream MCP resource subscription research

## Sources inspected

- OpenCode `packages/core/src/mcp/client.ts`, inspected at commit `ca09576590d5fd915350900687a5710893c22746`: https://github.com/anomalyco/opencode/blob/ca09576590d5fd915350900687a5710893c22746/packages/core/src/mcp/client.ts
- OpenClaude `src/services/mcp/client.ts`, inspected at commit `f2c7a9f4e147eebfcbdaad1f0b279355195c99a0`: https://github.com/Twigpine/openclaude/blob/f2c7a9f4e147eebfcbdaad1f0b279355195c99a0/src/services/mcp/client.ts
- MCP 2026-07-28 subscriptions specification, commit `0349e28be419632e1498a3924a8ed0ba2b85d363`: https://github.com/modelcontextprotocol/modelcontextprotocol/blob/0349e28be419632e1498a3924a8ed0ba2b85d363/docs/specification/2026-07-28/basic/patterns/subscriptions.mdx
- MCP TypeScript SDK client subscription guide: https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/clients/subscriptions.md
- MCP legacy resource subscription specification, commit `8f8341c1b974de227a6380cdbaef2c79b1033912`: https://github.com/modelcontextprotocol/modelcontextprotocol/blob/8f8341c1b974de227a6380cdbaef2c79b1033912/docs/specification/2025-11-25/server/resources.mdx

## Upstream implementation patterns

### OpenCode

OpenCode keeps MCP behavior behind a typed per-connection abstraction. Its MCP client creates an SDK `Client` with capability-gated client behavior and `listChanged` handlers. The connection abstraction exposes resource and catalog operations while retaining transport lifecycle, request cancellation and server identity in the existing connection owner. OpenCode's client delegates stream protocol details to the MCP SDK rather than building a separate resource-subscription manager in the application layer.

### OpenClaude

OpenClaude's MCP service similarly builds on the official MCP SDK client and existing stdio/Streamable HTTP transports. The inspected implementation uses focused resource list/read tools and shared pagination helpers alongside its prompt, tool and task integrations. It does not introduce a separate resource notification transport or a parallel registry for each feature.

### Protocol and SDK contract

The 2026-07-28 MCP specification defines one long-lived `subscriptions/listen` request with a `notifications` filter. `resourceSubscriptions` carries the selected URI array. The server must acknowledge the filter before sending updates; the acknowledgement and every subsequent stream notification use `_meta.io.modelcontextprotocol/subscriptionId` to correlate to the originating JSON-RPC request. On stdio this ID is required to demultiplex messages. On Streamable HTTP the listener is carried on an SSE response. Cancellation closes the HTTP stream or sends `notifications/cancelled` against the request ID; graceful completion is represented by a completion result.

The MCP SDK guide describes `client.listen({ resourceSubscriptions })`, the acknowledged `honoredFilter`, and `notifications/resources/updated` handlers. For the legacy 2025 protocol era it retains `subscribeResource({ uri })` / `unsubscribeResource({ uri })`. The notification handler is shared by both eras.

## TermAgent adaptation

D31 extends the existing `MCPClient` and `MCPManager` rather than introducing a new transport or subscription service:

- Modern resource URIs join the existing `subscriptions/listen` filter alongside catalog-change notifications. The existing acknowledgement and stream ID checks now validate the acknowledged URI subset and route `notifications/resources/updated` only to the exact acknowledged filter.
- Replacing the modern filter cancels and reopens the same listener. A bounded set of recently cancelled request IDs absorbs a late acknowledgement race without weakening validation for unknown/duplicate IDs.
- Legacy connections use `resources/subscribe` and `resources/unsubscribe`; notifications are matched against locally active URIs on the existing stdio stream or HTTP GET SSE stream.
- The manager records desired URIs before awaiting the remote subscribe operation so an update that follows the acknowledgement in the same transport read is not lost. It retains desired URIs across reconnection within the daemon process and reapplies them to the new client.
- Resource updates are projected as metadata-only, monotonic process-local events in a 256-entry bounded ring. Daemon APIs and the typed SDK expose subscription status, the bounded update cursor, subscribe and unsubscribe.

This preserves the existing manager as runtime owner, the current MCP transport implementation as the wire owner, and the existing `provider:read` / `provider:manage` authorization scopes. Subscription intent and update events are **LIVE**, not durable. They are deliberately not written into MCP configuration or session history, so a daemon restart begins without subscriptions. Resource contents remain fetched through the existing D30 resource-read path and remain untrusted.

## Explicit non-goals

D31 does not add resource roots, sampling, elicitation, server-originated request brokerage, MCP Tasks, structured-content projection, a durable event log, a second SSE connection, or a Web View MCP panel. The deprecated standalone HTTP+SSE transport and external live-server interoperability remain separate work.
