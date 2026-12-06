# Phase 14J-D30 — MCP resources and prompts

**Status:** completed — implementation, regression, clean-extraction build and release packaging verified.

D30 extends the D28 transport/connection manager and D29 authentication layer with MCP resource and prompt catalogs. It adapts the upstream implementation shape rather than introducing a new protocol runtime: OpenCode supplies typed per-connection operations and capability checks; OpenClaude supplies the shared resource list/read tools and server-namespaced prompt-to-command projection; the MCP 2026-07-28 specification/TypeScript SDK define `subscriptions/listen` acknowledgement, notification correlation and graceful-close semantics.

## Implemented

- Discover `resources/list`, optional `resources/templates/list`, and `prompts/list` from connected servers that advertise the relevant capabilities.
- Read resources using `resources/read`; render prompt templates using `prompts/get`.
- Paginate all catalogs with cursor-loop detection, 100-page and 5,000-item hard bounds. Only an explicit JSON-RPC `METHOD_NOT_FOUND` for the optional resource-template listing is treated as an empty template catalog; other failures remain visible.
- Add generated read-only agent tools per server: `mcp_<server>_list_resources`, `mcp_<server>_read_resource`, `mcp_<server>_list_prompts`, and `mcp_<server>_get_prompt`. These use the existing `ToolRegistry` and `PermissionGate`; they do not create a second execution or permission path.
- Expose connected MCP prompts as namespaced commands, `/mcp:<server>:<prompt>`, with required/optional argument hints. The manager resolves the current connected client at execution time. Name collisions with native, custom or skill commands receive a deterministic hash suffix rather than being dropped.
- Keep standalone REPL commands and daemon-owned prompt catalogs aligned. The authenticated daemon exposes a read-scoped prompt-command catalog and prompt execution API; the attached terminal SDK consumes these operations and invokes prompts through the daemon's manager, never by creating another MCP connection.
- Refresh resource and prompt counts/commands on list-change notifications. The manager installs notification handlers before connect and repeats initial catalog discovery when a startup notification races the first list requests.
- Modern 2026-07-28 connections use `subscriptions/listen`. The client validates the first acknowledgement and subscription ID, correlates stdio notifications, treats the completion result as graceful close, refreshes catalogs and retries a dropped subscription with a bounded attempt count. Legacy connections use their existing unsolicited notification path (stdio or HTTP SSE).
- Bound resource and prompt text to 100,000 characters, remove terminal escape/control sequences, omit unsupported binary/image/audio bodies, and clearly label server-originated content and metadata as untrusted. Prompt metadata and external tool descriptions are sanitized before exposure.

## Daemon API

- `GET /api/v1/mcp/prompts` returns the connected servers' prompt slash-command metadata. Requires `provider:read`.
- `POST /api/v1/mcp/prompts/get` accepts `{ server, promptName, arguments }`, returns the bounded untrusted prompt text, and requires `provider:read`.
- Typed `TermAgentClient.listMCPPromptCommands()` and `getMCPPrompt()` methods use the shared route table.

## Security and ownership

Remote MCP server tools remain write/edit-risk operations regardless of server-provided annotations. TermAgent-generated catalog/read helpers are read-only because they only list or read exposed metadata/content. Every generated helper still passes through `PermissionGate`. Resource and prompt content is external untrusted input, never system/developer instruction. Catalog pagination, request sizes, response buffers and rendered text are bounded. No token, credential or plugin-provenance behavior from D28/D29 was loosened.

## Explicit limitations

D30 does not implement per-resource subscriptions (`resourceSubscriptions` / legacy `resources/subscribe`), resource roots, sampling, elicitation, server-initiated request capabilities, MCP Tasks, binary/image/audio content decoding, or typed `structuredContent` projection. It does not add the deprecated standalone HTTP+SSE transport. There is no dedicated Web View MCP management panel; prompt catalog and invocation are available through the authenticated daemon API and attached terminal. Third-party live server interoperability and physical Termux/Android acceptance remain external validation items.

## Verification

- D30 protocol/catalog tests: **7/7 PASS**, including modern stdio and Streamable HTTP, legacy Streamable HTTP, cursor limits, notification refresh, acknowledgement/correlation checks, graceful close and resource-template fallback.
- The official package test inventory (`tests/*.test.mjs` plus `tests/mcp/*.test.mjs`) passed **1,185/1,185 across 136 files**, zero failures, skips or cancellations. It was run in bounded sequential batches to avoid the outer command timeout.
- The additional nested agent/context/protocol/experimental UI inventory passed **140/140 across 20 files**. Combined automated coverage is **1,325/1,325 across 156 files**.
- `npm run build` and `node scripts/verify-dist.mjs` passed. All **8** Web View/prototype JavaScript files passed `node --check`.
- The removed D27 Markdown skill scanner has no remaining source or generated-distribution references. The only `risk: read` assignments in the MCP client are TermAgent-generated list/read helpers; remote MCP tools remain `risk: write` and `readOnly: false`.
- A clean extraction rebuilt `dist` byte-for-byte: **364/364 files matched**, no missing/extra/changed files.
- `npm pack --dry-run` passed with **381 package files**. The package declares no runtime, optional or development dependencies.
- The source ZIP contains **1,226 entries** and **364 distribution files**, passes `unzip -t` and SHA-256 verification, and excludes the top-level generated `release/`, `.git/`, `node_modules/`, `.termagent/` and root `RESUME.md`. It retains `src/release/targets.mjs`. The checksum is in the adjacent `.zip.sha256` sidecar.
- Live third-party MCP interoperability, physical Termux/Android acceptance, and host browser behavior remain external validation gates; they are not claimed as passed.

## Upstream references inspected

- OpenCode `packages/core/src/mcp/client.ts` (`ca09576590d5fd915350900687a5710893c22746`) and `packages/core/src/mcp/connection.ts` (`efeeda3f5a325eaf0c0867a25c6c8504812ff04e`).
- OpenClaude `src/services/mcp/client.ts` (`f2c7a9f4e147eebfcbdaad1f0b279355195c99a0`), its MCP pagination and the existing List/Read MCP Resource tools.
- MCP specification `2026-07-28/basic/patterns/subscriptions.mdx` (`0349e28be419632e1498a3924a8ed0ba2b85d363`) and TypeScript SDK subscription client docs/examples (`5ee54ee30ddc00a914a3d981880f87fdce0e6246`).

See `docs/research/PHASE14J-D30-OPENCLAUDE-OPENCODE-MCP-RESOURCES-PROMPTS-2026-11-30.md` and `docs/protocol/MCP-RESOURCES-PROMPTS.md`.
