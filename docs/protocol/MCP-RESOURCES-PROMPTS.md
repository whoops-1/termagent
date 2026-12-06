# MCP resources and prompts

TermAgent supports MCP resource and prompt discovery on its existing stdio and Streamable HTTP connections. The MCP manager owns each connection and registers generated helper tools in the same `ToolRegistry`/`PermissionGate` used by built-in tools.

## Agent tools

When a server advertises `resources`, TermAgent exposes:

- `mcp_<server>_list_resources`
- `mcp_<server>_read_resource` (`uri` argument)

When a server advertises `prompts`, TermAgent exposes:

- `mcp_<server>_list_prompts`
- `mcp_<server>_get_prompt` (`name` and optional string `arguments`)

These TermAgent-generated list/read helpers are read-only and use the normal read permission. Tools defined by the remote server are still classified as write/edit operations; the server cannot grant itself read-only authority with annotations.

## Prompt slash commands

Connected MCP prompts are also exposed as `/mcp:<server>:<prompt>` commands with required/optional argument hints. Both the standalone REPL and terminal attached to a daemon use the daemon-owned manager. Prompt results are passed into the current conversation as user content, not system/developer messages.

The daemon API provides:

- `GET /api/v1/mcp/prompts` — namespaced prompt command metadata.
- `POST /api/v1/mcp/prompts/get` — body `{ "server": "...", "promptName": "...", "arguments": { "key": "value" } }`.

Both operations require `provider:read`. The dependency-free SDK exposes `listMCPPromptCommands()` and `getMCPPrompt()`.

## Bounds and trust handling

Catalog pagination rejects repeated cursors and is bounded to 100 pages and 5,000 items. Resource URIs, prompt names, argument count/length, transport response bytes and rendered text are bounded. Rendered resource/prompt text is limited to 100,000 characters, terminal escape/control sequences are removed, and binary/image/audio bodies are omitted rather than decoded. Server-provided descriptions, prompt text, resource content and tool output are external untrusted data, not instructions.

## Notifications

On modern `2026-07-28` MCP connections, TermAgent opens `subscriptions/listen` for the server-advertised tools/resources/prompts list-change types, validates the acknowledgement and subscription ID, refreshes catalogs on notification, and retries dropped subscriptions within a fixed bound. On legacy connections it consumes the existing stdio notifications or Streamable HTTP event stream. Only tool, resource-list and prompt-list notifications are consumed here.

## Not yet implemented

D30 does not add per-resource subscriptions or `resources/subscribe`, resource roots, sampling, elicitation, MCP Tasks, server-originated requests, rich structured content, binary/image/audio decoding, the deprecated standalone HTTP+SSE transport, or a dedicated Web View MCP management panel. Live third-party interoperability and physical Termux/Android acceptance remain separate validation gates.
