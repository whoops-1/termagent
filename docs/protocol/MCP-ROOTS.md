# MCP Roots in TermAgent

TermAgent exposes its active workspace as one MCP root on the legacy `2025-11-25` connection path. The root is a location hint for a connected MCP server; it is not an independent filesystem API and does not bypass TermAgent's local tool permissions.

## Configuration

Roots are enabled by default, matching the established OpenCode/OpenClaude host behavior. Disable the capability for a server by setting `roots: false` in its MCP configuration:

```json
{
  "mcp": {
    "filesystem-helper": {
      "command": "node",
      "args": ["./server.mjs"],
      "roots": false
    }
  }
}
```

The setting is validated as a boolean, preserved by owner-only configuration persistence and declarative plugin MCP parsing, returned as an effective boolean in the server snapshot, and accepted by the authenticated API's `MCPServerDraft` type. Omitted or `true` means enabled.

## Wire behavior

During legacy `initialize`, TermAgent advertises `capabilities.roots: {}` unless the server has `roots: false`. On `roots/list`, the client responds with one root:

- `uri`: the absolute active workspace path converted by Node's `pathToFileURL`, preserving correct URI escaping for spaces, `#`, Unicode and other special characters.
- `name`: the workspace directory basename.

The workspace is the daemon/runtime workspace passed to the MCP manager, not a server-specific child-process `cwd` override. TermAgent does not advertise `roots.listChanged`, because the one-root workspace is immutable for the lifetime of this connection.

Roots are not declared in the `2026-07-28` discovery capability map. That revision models roots access through `InputRequiredResult`/`inputRequests` during request processing rather than the legacy server-initiated JSON-RPC `roots/list` request. TermAgent has not implemented that newer input-request flow, so it does not claim modern Roots support yet.

Server-initiated JSON-RPC requests are routed before ordinary response-ID matching. `roots/list` is handled for legacy connections; unsupported requests receive JSON-RPC `-32601`, while malformed `roots/list` parameters receive `-32602`. Stdio responses use the existing child stdin channel. Streamable HTTP responses are POSTed over the active legacy session with the negotiated protocol and session headers, and use the existing OAuth token/refresh path.

## Security and limitations

A root advertises the workspace path to the configured MCP server. It does not grant that server direct filesystem access; actual file operations still depend on the tools the server exposes and the local host's permission policy. Set `roots: false` where a server should not learn the workspace path.

This increment exposes exactly one workspace root. Multiple roots, dynamic root changes/`notifications/roots/list_changed`, modern `InputRequiredResult` roots, and server-originated methods other than the legacy `roots/list` request are not implemented. Unknown server requests are explicitly rejected rather than silently accepted.
