# Phase 14J-D32 upstream study — MCP Roots

## Sources inspected

- OpenCode MCP client, [`packages/core/src/mcp/client.ts`](https://github.com/anomalyco/opencode/blob/ca09576590d5fd915350900687a5710893c22746/packages/core/src/mcp/client.ts), commit `ca09576590d5fd915350900687a5710893c22746`. Its connection options carry the active directory and a `roots` opt-out; it advertises `roots: {}` in client capabilities and registers `roots/list` to return the directory as a `file://` URI. Its comment explicitly notes that roots are legacy-era only and that 2026-07-28 servers cannot request them through the old mechanism.
- OpenClaude MCP client, [`src/services/mcp/client.ts`](https://github.com/Twigpine/openclaude/blob/c8eab5abf906827fe315567d9601321f17a79f42/src/services/mcp/client.ts), commit `c8eab5abf906827fe315567d9601321f17a79f42`. Its MCP SDK client advertises the roots capability and installs a typed `ListRootsRequestSchema` handler which returns the original workspace path as the root URI.
- Official 2025-11-25 Roots specification, [`client/roots.mdx`](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/c01206e322dc8b24c5b83f07b89edd61d7ee4c4f/docs/specification/2025-11-25/client/roots.mdx), commit `c01206e322dc8b24c5b83f07b89edd61d7ee4c4f`. It defines the legacy `roots/list` server request, the `capabilities.roots` declaration, `file://` root URIs and the optional list-change notification capability.
- Official 2026-07-28 Roots specification, [`client/roots.mdx`](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/0f22031afd184da466f468ea859d9ff377952727/docs/specification/2026-07-28/client/roots.mdx), commit `0f22031afd184da466f468ea859d9ff377952727`. Roots requests are represented through `InputRequiredResult`/`inputRequests` during request processing, not the legacy server-initiated `roots/list` exchange.

## Adaptation choices

TermAgent retains its custom MCP transport/client rather than importing a second SDK runtime. The D32 adaptation follows the upstream host boundary:

1. Advertise roots during legacy initialize by default, with a per-server boolean opt-out.
2. Return the active manager workspace, not the MCP child process's optional `cwd` override.
3. Convert the absolute path with Node's `pathToFileURL` so URI escaping is correct.
4. Route server requests before ordinary response correlation, preserving request IDs including string IDs.
5. Reuse stdio and Streamable HTTP transports; HTTP response messages carry the existing session/protocol headers and use the established OAuth token-refresh callback.
6. Reject unsupported server requests with JSON-RPC `-32601` and malformed roots parameters with `-32602`.
7. Do not advertise Roots to 2026-07-28 servers until the corresponding input-request flow exists.

The optional roots flag is validated in MCP config, survives declarative plugin parsing, is exposed in the server snapshot and SDK draft type, and defaults to enabled to match upstream. Dynamic roots/list_changed, multiple roots, modern `InputRequiredResult` roots and arbitrary server-initiated methods remain out of scope.
