# Phase 16B — Web tools

**Status:** Host implementation complete; automated verification and packaging complete; live external-provider and physical-device acceptance remain open.

## Scope

Phase 16B adds agent-facing web search and public-page fetch to TermAgent's existing tool runtime. It does not introduce a second web executor, a new permission engine, a parallel result store, a provider-account subsystem, or runtime package dependencies.

## Upstream research and adaptation

The upstream research report is `docs/research/PHASE16B-OPENCLAUDE-OPENCODE-ZERO-WEB-TOOLS-ADAPTATION-2026-12-03.md`. The implementation was informed by:

- OpenCode `packages/core/src/tool/plugin/webfetch.ts`, `packages/core/src/tool/http-body.ts`, `packages/core/src/tool/plugin/websearch.ts`, `packages/core/src/websearch.ts`, `packages/schema/src/websearch.ts` and `packages/protocol/src/groups/websearch.ts`.
- OpenClaude `src/tools/WebSearchTool/WebSearchTool.ts`, `src/tools/WebSearchTool/providers/index.ts`, `src/tools/WebSearchTool/providers/types.ts`, `src/tools/WebSearchTool/providers/exa.ts`, and `src/tools/WebFetchTool/{WebFetchTool.ts,utils.ts,prompt.ts}`.
- Twigpine/Zero `internal/tools/web_search.go`, `internal/tools/web_search_aimlapi.go`, `internal/tools/web_fetch.go`, `internal/tools/web_fetch_markdown.go`, `internal/tools/registry.go`, and their search/fetch tests.

The upstream repositories' frameworks and dependencies were not copied. Their important contracts were adapted to TermAgent's existing TypeScript tool definitions, registry, PermissionGate, AbortSignal flow, and Agent `ToolOutputStore`.

## Implementation

### Built-in tools

- `web_fetch` is always registered through `src/tools/builtin.ts`.
- `web_search` is registered only when a supported backend is configured.
- Search backends: Exa, SearXNG and a generic JSON endpoint. Provider choice can be explicit; there is no hidden billed-provider fallback.
- Search output is normalized, bounded, URL-validated, allow/block-domain filtered, source-link friendly, and redacted for configured API keys.
- Fetch is public HTTP(S) only. It rejects embedded URL credentials, non-standard ports, localhost/local/internal/metadata targets, and private or special-use IPv4/IPv6 addresses. Every DNS answer is checked and the selected validated address is pinned for the request while Host/SNI retain the requested hostname.
- Redirects are manual and bounded. Each hop is revalidated; only same-origin redirects are followed.
- Fetch body size, request time, accepted MIME types and content encoding are bounded. HTML supports dependency-free Markdown/text conversion; binary downloads, cookies, ambient browser credentials and JavaScript rendering are not included.
- Large fetched output uses the existing `ToolOutputStore` and bounded context reference projection.

### Permission boundary

- Added a dedicated `network` permission action.
- Both web tools request `network` with forced approval, including in `auto` mode, despite their local read-only classification.
- Global network deny blocks the request unless an explicit saved allow rule applies.
- Child-agent tool catalogs also hide web/network tools under deny, unless an explicit operator allow rule applies.

## Configuration

Search provider configuration is environment based:

- Exa: `EXA_API_KEY`
- SearXNG: `TERMAGENT_SEARXNG_URL`; optional `TERMAGENT_WEB_SEARCH_API_KEY`
- Generic JSON: `TERMAGENT_WEB_SEARCH_URL`; optional `TERMAGENT_WEB_SEARCH_API_KEY`
- Explicit provider selection: `TERMAGENT_WEB_SEARCH_PROVIDER=exa|searxng|custom`

`web_fetch` is available without search credentials. See `docs/protocol/WEB-TOOLS.md` for endpoint behavior and examples.

## Verification

- Focused Phase 16B suite: **22/22 passing**.
- Child-policy/task compatibility plus Phase 16B final regression run: **37/37 passing**.
- Official package test inventory: **1,217/1,217 across 139 files** (136 root files and 3 MCP files), zero failures, skips or cancellations.
- Supplemental nested tests: **138/138 across 20 files**, zero failures, skips or cancellations.
- Combined final count: **1,355/1,355 across 159 files**.
- `npm run build`: passed.
- `node scripts/verify-dist.mjs`: passed.
- Web View/prototype JS syntax checks: **8/8 passed**.
- `npm pack --dry-run --json`: **383 files**, **746,310 packed bytes**, **3,307,306 unpacked bytes**; runtime, development and optional dependency lists are empty.
- Clean-extraction rebuild: **366/366 distribution files byte-identical**; build and `verify-dist` both pass in the fresh extraction.

## Release verification

Final source archive: `TermAgent-1.18.0-Phase16B-Web-Tools-2026-12-03.zip`.

The verified ZIP has **1,241 entries** (1,154 files), including **366 distribution files**. It excludes generated top-level `release/`, `.git/`, `node_modules/`, `.termagent/` and root `RESUME.md`; `src/release/targets.mjs` remains included. `unzip -t` and the separate `.sha256` sidecar both pass. The archive is approximately 4.2 MiB.

## Deliberate limitations and open acceptance

- No proxy support. A forward proxy changes which system chooses the final destination and requires a separately designed trust model and tests.
- No private/local/loopback fetch, alternate ports, cookies, auth headers, browser session reuse or ambient credentials.
- No JavaScript rendering, browser automation, binary/PDF/image downloads, or secondary-model summarization.
- No provider-selection Web View UI or daemon provider-management routes in this increment.
- Authenticated services such as GitHub, Jira, Google Workspace and Confluence should use their dedicated authenticated integration/MCP server.
- Live Exa/SearXNG/custom provider interoperability, real billing/auth behavior and physical Termux/Android acceptance remain open.

No Git commit was created because the workspace does not contain a `.git` directory.


## Deferred MCP work

The following future MCP capabilities are intentionally not part of Phase 16B and remain listed in `TODO.md`: Sampling, Elicitation, MCP Tasks, server-originated requests, typed structured content, deprecated HTTP+SSE transport, and a dedicated Web View MCP/OAuth panel. Modern Roots `InputRequiredResult` / `inputRequests` also remains a known protocol gap.
