# Phase 14J-D28 — OpenCode/OpenClaude MCP architecture research

**Date:** 2026-11-30  
**Target:** TermAgent 1.18.0, existing `src/mcp/client.ts`, `src/tools/registry.ts`, `src/tools/permissions.ts`, daemon runtime, API and terminal clients.

## Scope and source revisions

This increment upgrades TermAgent's existing MCP integration. It does not introduce another agent runtime, tool registry, permission engine, or package dependency.

The research inspected these upstream implementations and immutable repository revisions:

- **OpenCode** (`anomalyco/opencode`, revision `797fa27bc5227867fc32273fc0547d7d268a3136`): `packages/core/src/mcp/client.ts`, `packages/core/src/mcp/index.ts`, `packages/core/src/mcp/pool.ts`, `packages/core/src/mcp/connection.ts`, and `packages/core/src/config/mcp.ts`.
- **OpenClaude** (`Twigpine/openclaude`, revision `7a179103ac5ac4483550b7b2b1c64c1f0738635`): `src/services/mcp/client.ts`, `src/services/mcp/types.ts`, `src/services/mcp/useManageMCPConnections.ts`, `src/services/mcp/refreshLock.ts`, and `src/entrypoints/mcp.ts`.
- **Official MCP TypeScript SDK**: `packages/client/src/client/streamableHttp.ts`, `packages/client/src/client/stdio.ts`, and `docs/protocol-versions.md`.
- **Official MCP specification**: `server/discover`, lifecycle/version negotiation, stdio, and Streamable HTTP.

Upstream source links:

- [OpenCode MCP client](https://github.com/anomalyco/opencode/blob/797fa27bc5227867fc32273fc0547d7d268a3136/packages/core/src/mcp/client.ts)
- [OpenCode MCP connection lifecycle](https://github.com/anomalyco/opencode/blob/797fa27bc5227867fc32273fc0547d7d268a3136/packages/core/src/mcp/connection.ts)
- [OpenCode MCP pool](https://github.com/anomalyco/opencode/blob/797fa27bc5227867fc32273fc0547d7d268a3136/packages/core/src/mcp/pool.ts)
- [OpenClaude MCP client](https://github.com/Twigpine/openclaude/blob/7a179103ac5ac4483550b7b2b1c64c1f0738635/src/services/mcp/client.ts)
- [OpenClaude MCP types](https://github.com/Twigpine/openclaude/blob/7a179103ac5ac4483550b7b2b1c64c1f0738635/src/services/mcp/types.ts)
- [OpenClaude connection manager](https://github.com/Twigpine/openclaude/blob/7a179103ac5ac4483550b7b2b1c64c1f0738635/src/services/mcp/useManageMCPConnections.ts)
- [MCP protocol-version negotiation](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/protocol-versions.md)
- [MCP Streamable HTTP specification](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/basic/transports/streamable-http.mdx)

The official protocol and SDK research is necessary because the current MCP protocol revision is not equivalent to the older initialize/session flow. The protocol-version guide distinguishes the legacy revisions through `2025-11-25` from the modern `2026-07-28` era. Modern connections advertise capabilities through `server/discover`; modern Streamable HTTP is stateless and uses per-request metadata rather than the legacy session lifecycle.

## Upstream behavior that informed the design

### Connection lifecycle

OpenCode and OpenClaude both model a server as a managed connection rather than a one-shot process spawn. Their implementations maintain per-server state, expose connection failures, isolate lifecycle ownership, refresh server-provided capabilities/tools, handle shutdown/reconnect, and avoid stale asynchronous connection results replacing newer state.

OpenClaude's connection manager also uses bounded exponential reconnect delays and guards refreshes against stale clients. OpenCode's connection manager/pool separates connection state from consumers and supports explicit connection/recovery handling.

### Transport behavior

The inspected implementations distinguish stdio from remote HTTP transports. The official SDK and specification define two protocol eras:

- Legacy era: `initialize`, `notifications/initialized`, negotiated protocol version, and optional HTTP session ID / legacy GET notification stream.
- Modern era: `server/discover`, no initialize handshake or protocol session, and the `2026-07-28` request envelope. Streamable HTTP POSTs carry `MCP-Protocol-Version` and `Mcp-Method`, plus `Mcp-Name` for tool/resource/prompt operations. `x-mcp-header` schema annotations map designated primitive tool arguments to `Mcp-Param-*` request headers.

The SDK's automatic negotiation probes the modern discovery method and uses the interoperable legacy initialize path when the endpoint does not support the modern revision. A discovery timeout on HTTP is a transport outage, not evidence that a legacy server is present. A silent stdio server can be a legacy server, so stdio probing is bounded and followed by initialize negotiation.

### Tool catalog and permission boundary

Upstream code refreshes tool definitions when the server advertises catalog changes and keeps server-specific tool metadata connected to the corresponding connection. TermAgent adapts this into the existing ToolRegistry registration handles: each server owns only its registrations, and a refresh atomically installs the replacement set before retiring the previous handles.

The MCP server is not an authority for TermAgent's permissions. Tool annotations such as `readOnlyHint` are descriptive metadata from the external server and must not automatically grant local read-only privileges. D28 therefore classifies every MCP tool as a potentially mutating external operation (`risk: write`, `readOnly: false`, `permission.action: edit`, `concurrency: unsafe`) and routes calls through the existing PermissionGate.

## TermAgent adaptation

### Components reused

- `MCPClient` remains the protocol endpoint client.
- `MCPManager` owns the configured server lifecycle.
- `ToolRegistry` remains the only tool registry and supplies registration ownership handles.
- `PermissionGate` remains the only tool authorization system.
- Daemon `Runtime` remains the owner when the daemon is active; standalone CLI uses the same manager with its own existing runtime.
- Existing plugin provenance is retained and cannot be supplied by the user-server add path.
- Existing authenticated HTTP API and typed `TermAgentClient` are extended instead of introducing another control plane.

### Implemented in D28

1. **Transports:** stdio and Streamable HTTP (`http`, `remote`, `streamable-http` configuration aliases).
2. **Protocol negotiation:** modern `2026-07-28` discovery, plus fallback to legacy initialize/session mode when discovery is unsupported or the server advertises no revision TermAgent implements. HTTP timeouts and network failures are not downgraded into legacy mode.
3. **Modern Streamable HTTP:** per-request protocol metadata; required protocol/method/name headers; `x-mcp-header` parameter projection with primitive-type validation and safe header value encoding; no legacy session header.
4. **Legacy HTTP:** initialize/session handling, session header propagation, optional GET SSE notifications, and best-effort session DELETE on disconnect.
5. **Catalog lifecycle:** paginated `tools/list`, repeated-cursor detection, a 100-page ceiling, modern `subscriptions/listen`, and legacy `notifications/tools/list_changed` handling.
6. **Connection management:** connecting/connected/failed/needs-auth/disabled states, per-server ownership, bounded four-server startup concurrency, five bounded exponential reconnect attempts, live catalog refresh, stale-client guards, explicit connect/disconnect/reconnect/remove, and cancellation of in-flight handshakes during disconnect/shutdown.
7. **Permission correctness:** all MCP tools use the ordinary write/edit permission path; server-provided annotations do not lower TermAgent's risk classification.
8. **Tool outputs:** text content remains compatible with the existing ToolDefinition result; `isError` is retained in result metadata.
9. **Config handling:** stdio command/args/env/cwd and remote URL/header/timeout validation; HTTP(S)-only URLs without embedded userinfo; header token/CRLF validation and rejection of transport-owned header overrides; atomic config writes with `0700` parent and `0600` file permissions.
10. **Management surfaces:** standalone and daemon-attached `/mcp` list/add/connect/disconnect/reconnect/remove commands; authenticated daemon REST endpoints; corresponding typed client SDK methods. Listing never returns configured header values. Mutations require existing owner-granted `provider:manage`; listing requires `provider:read`.
11. **Plugin integration:** plugin-defined stdio and HTTP MCP endpoints use the same manager and permission boundary, while preserving plugin ID/name/marketplace/server provenance. User management cannot remove plugin-owned servers or spoof plugin provenance.
12. **Bounded transport data:** stdio partial-message buffer and HTTP JSON/SSE event buffers are bounded to 8 MiB; request, startup and tool timeouts are configurable and bounded.

## Explicit limitations (not claimed as upstream parity)

D28 deliberately completes the core connection/tool lifecycle, not every MCP feature offered by the upstream applications or official SDK.

- The deprecated legacy **HTTP+SSE transport as a distinct connection mode** is not implemented. Remote HTTP currently means Streamable HTTP. Legacy protocol sessions over Streamable HTTP are supported.
- Interactive MCP OAuth authorization, dynamic client registration, token refresh, scope elevation and OAuth credential persistence are not implemented. A user can configure explicit HTTP headers; `401`/`403` changes connection state to `needs-auth` rather than starting an OAuth flow.
- The management UI is terminal/CLI plus authenticated REST/SDK. A dedicated Web View MCP management panel is not included in D28.
- Only the tools surface is registered as Agent tools. Resources, prompts, roots, sampling, elicitation, task APIs, and other protocol capabilities are not projected into TermAgent features.
- Server-originated JSON-RPC requests (sampling/elicitation/roots and other reverse calls) are not serviced; unsupported stdio requests receive a method-not-found response.
- Structured content and non-text content blocks are not yet exposed as a typed, first-class Agent attachment result. Current ToolDefinition output retains the text-compatible behavior and error metadata.
- Tool annotations are not used to infer read-only status. This is an intentional conservative policy until TermAgent has a separate explicit trusted-server/tool policy.
- Configured header values are stored in the existing config JSON file with owner-only filesystem permissions. They are not encrypted at rest, consistent with the existing Termux credential-store limitation.
- No live external MCP server interoperability, OAuth, real authentication or physical Termux/Android validation is claimed by mocked host tests.

These items are future increments; they must be researched against current upstream sources before implementation. Do not reintroduce a second registry or permission subsystem to fill them.
