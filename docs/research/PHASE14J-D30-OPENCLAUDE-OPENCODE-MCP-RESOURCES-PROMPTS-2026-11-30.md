# D30 upstream research — MCP resources and prompts

## OpenCode

Inspected `anomalyco/opencode`:

- `packages/core/src/mcp/client.ts`, commit `ca09576590d5fd915350900687a5710893c22746`.
- `packages/core/src/mcp/connection.ts`, commit `efeeda3f5a325eaf0c0867a25c6c8504812ff04e`.

Relevant implementation shape: a per-connection client presents explicit capability-gated operations for tools, prompts, resources, resource templates, resource reads and prompt rendering. Calls are tied to the connection's execution timeout and cancellation signal. Connection lifecycle owns catalog refresh callbacks and rejects stale notifications from replaced clients. This maps cleanly to TermAgent's existing `MCPClient`/`MCPManager` split.

## OpenClaude

Inspected `Twigpine/openclaude`:

- `src/services/mcp/client.ts`, commit `f2c7a9f4e147eebfcbdaad1f0b279355195c99a0`.
- `src/services/mcp/pagination.ts` and MCP connection/catalog call paths.
- `src/tools/ListMcpResourcesTool/ListMcpResourcesTool.ts` and `src/tools/ReadMcpResourceTool/ReadMcpResourceTool.ts`.

Relevant implementation shape: resources are surfaced through shared list/read tools; prompt definitions from an MCP server are transformed into namespaced user commands, with the prompt itself fetched through the active connection. The implementation also paginates server catalogs rather than assuming a one-page result. TermAgent adapted this into helper tools registered with the existing ToolRegistry and slash commands stored in its current CustomCommand model, with server namespacing and collision handling.

## MCP protocol and SDK

Inspected the official MCP repository and TypeScript SDK:

- `modelcontextprotocol/modelcontextprotocol/docs/specification/2026-07-28/basic/patterns/subscriptions.mdx`, commit `0349e28be419632e1498a3924a8ed0ba2b85d363`.
- `modelcontextprotocol/typescript-sdk/docs/clients/subscriptions.md` and `examples/subscriptions/client.ts`, commit `5ee54ee30ddc00a914a3d981880f87fdce0e6246`.

The current protocol requires `notifications/subscriptions/acknowledged` to be the first message for a subscription and correlates notifications by the JSON-RPC request ID stored at `io.modelcontextprotocol/subscriptionId`. A graceful server close is a completion result; an abrupt stream end is a disconnect. On modern connections a client explicitly requests list-change notification types; older connections use the prior notification mechanism. D30 implements the three list-change types it consumes (tools, resources, prompts), validates acknowledgement/correlation, refreshes catalogs, and retries within a bounded lifecycle.

## TermAgent adaptation decisions

- Reuse D28 `MCPClient`, `MCPManager`, ToolRegistry, PermissionGate, server snapshots and daemon ownership.
- Reuse D29 authenticated daemon API and credential behavior; no new identity, transport or token subsystem.
- Generate four read-only catalog/read helper tools only when the server advertises the corresponding capability. Remote MCP-defined tools stay write/edit risk under the D28 policy.
- Convert prompts to `/mcp:<server>:<prompt>` commands; do not execute server prompt text as system/developer instruction. Returned text is bounded and labeled untrusted.
- Use the manager's active connection for prompt invocation. For attached terminals, expose prompt descriptors and execution through read-scoped daemon routes so the terminal never opens its own second MCP connection.
- Fail closed on invalid cursor loops, oversized catalogs, oversized arguments, invalid resource URIs and malformed subscription acknowledgements. Suppress only `METHOD_NOT_FOUND` for the optional resource-template listing.
- Preserve the explicit feature boundary: no per-resource subscription, Roots, sampling, elicitation, Tasks, server-originated request broker, rich structured-content decoder or deprecated HTTP+SSE transport in D30.

This is an adaptation of relevant upstream behavior into existing TermAgent architecture, not a copy of either project's complete MCP subsystem.
