# Phase 16B.1 — OpenClaude/OpenCode web-tool parity research

Date: 2026-12-04  
Scope: upstream comparison and adaptation for TermAgent's existing `src/tools/web.ts` implementation.  
No new runtime dependencies or separate web execution subsystem were introduced.

## Pinned upstream snapshots examined

- OpenCode: [`anomalyco/opencode` at `d916b9a71b96bc1228586c0efe189ced59dc0bfe`](https://github.com/anomalyco/opencode/tree/d916b9a71b96bc1228586c0efe189ced59dc0bfe)
- OpenClaude: [`Twigpine/openclaude` at `7f8b3216ea48c34903fcc1629693a736ab57fd7d`](https://github.com/Twigpine/openclaude/tree/7f8b3216ea48c34903fcc1629693a736ab57fd7d)

Relevant OpenCode files inspected:

- `packages/core/src/tool/plugin/webfetch.ts`
- `packages/core/src/tool/plugin/websearch.ts`
- `packages/core/src/plugin/websearch/mcp.ts`
- `packages/core/src/plugin/websearch/provider.ts`
- `packages/core/src/plugin/websearch/exa.ts`
- `packages/core/src/plugin/websearch/firecrawl.ts`
- `packages/core/src/plugin/websearch/parallel.ts`
- `packages/core/src/plugin/websearch/tavily.ts`
- `packages/core/src/plugin/websearch/tinyfish.ts`
- `packages/core/src/plugin/websearch/index.ts`
- `packages/core/src/websearch.ts`

Relevant OpenClaude files inspected:

- `src/tools/WebSearchTool/WebSearchTool.ts`
- `src/tools/WebSearchTool/providers/index.ts`
- `src/tools/WebSearchTool/providers/types.ts`
- `src/tools/WebSearchTool/providers/exa.ts`
- `src/tools/WebSearchTool/providers/exaFree.ts`
- `src/tools/WebSearchTool/providers/ollama.ts`
- `src/tools/WebSearchTool/providers/duckduckgo.ts`
- `src/tools/WebSearchTool/providers/you.ts`
- `src/tools/WebSearchTool/providers/jina.ts`
- `src/tools/WebSearchTool/providers/brave.ts`
- `src/tools/WebSearchTool/providers/bing.ts`
- `src/tools/WebSearchTool/providers/mojeek.ts`
- `src/tools/WebSearchTool/providers/linkup.ts`
- `src/tools/WebSearchTool/providers/anysearch.ts`
- `src/tools/WebSearchTool/providers/keenable.ts`
- `src/tools/WebFetchTool/WebFetchTool.ts`
- `src/tools/WebSearchTool/README_SEARCH_PROVIDERS.md`

## Existing TermAgent boundaries retained

The replacement `web.ts` supplied by the user was installed as the implementation baseline. TermAgent's existing `ToolRegistry`, `PermissionGate`, network permission, abort propagation, `ToolOutputStore`, and dependency-free runtime remain the execution substrate.

Fetch still validates every DNS answer, rejects private/special-use destinations, pins the selected public IP, disables automatic redirect following, revalidates every allowed redirect hop, rejects nonstandard ports and credential-bearing URLs, and forces the existing network permission request. It does not borrow browser cookies, MCP credentials or model-provider credentials. Cross-site redirects stay blocked so the caller must ask permission for the target URL separately. This is intentionally stricter than OpenCode's redirect traversal and preserves TermAgent's existing user-consent boundary.

## Search provider parity added

### OpenCode MCP providers

- **Exa free MCP** — uses `https://mcp.exa.ai/mcp`, JSON-RPC `tools/call`, `query`, `objective`, `numResults`, `Accept: application/json, text/event-stream`, and the `x-exa-source` attribution header. It handles JSON/SSE framing, id-correlated replies, tool-level `isError`, Exa's `_meta["ai.exa/rateLimited"]` quota signal, 429s, publication metadata and result text blocks. Calls are spaced to avoid bursting the keyless free tier and quota failures receive a cooldown.
- **Firecrawl** — calls `firecrawl_search` at its hosted MCP endpoint and normalizes the returned web result set.
- **Parallel** — calls `web_search` using `objective` and `search_queries`, consuming structured result content, excerpts and publication dates.
- **Tavily** — posts query and bounded result count to its Search API.
- **TinyFish** — performs the MCP initialize handshake, captures `Mcp-Session-Id`, sends `notifications/initialized`, then invokes the `search` tool with the session header.

### OpenClaude provider adapters

- **Ollama** — local `OLLAMA_BASE_URL` and hosted `ollama.com` paths are separate. `OLLAMA_API_KEY` is only attached to the hosted endpoint.
- **You.com** — API-key header and nested `results.web`/`snippets[]` response normalization.
- **Jina** — query endpoint with dedicated Bearer credential and `data[]`/`results[]` normalization.
- **Brave** — query endpoint with `X-Subscription-Token` (not Bearer).
- **Bing** — `Ocp-Apim-Subscription-Key` and `webPages.value[]` parsing.
- **Mojeek** — JSON search endpoint and optional dedicated Bearer credential.
- **Linkup** — POST search contract and name/snippet result normalization.
- **AnySearch** — response envelope and business-code validation; explicit-only.
- **Keenable** — public or keyed search route, `X-Keenable-Title`, and `X-API-Key`; explicit-only.

Existing Exa Search API, SearXNG and generic JSON endpoint support remains.

### Provider selection and fallback

`TERMAGENT_WEB_SEARCH_PROVIDER` supports `auto`, `keyless`, and named providers, plus `none`/`off`/`disabled`. An unset selector retains TermAgent's earlier single-provider precedence for backward compatibility. `auto` explicitly enables the configured provider chain and its fallback behavior.

`auto` excludes generic custom endpoints, AnySearch and Keenable. This avoids silently handing queries to a generic endpoint or optional keyless services. Authentication failures (401/403) surface immediately instead of hiding incorrect credentials behind fallback. Retry-after-aware cooldowns are applied to rate-limited providers. Genuine no-result responses are terminal and are not broadcast to additional providers. The permission request shows the provider or full chain before the query leaves TermAgent.

No AI/ML API Toolbox provider was added. OpenClaude explicitly keeps that paid provider out of automatic selection because its configured model credential can be billable; TermAgent does not reuse `AIMLAPI_API_KEY`, `OPENAI_API_KEY`, or another model credential as a search credential.

## Fetch parity added

- User-supplied compressed-response decoding (gzip, deflate and Brotli) with the cap applied to decoded bytes.
- Declared charset/meta charset decoding.
- Oversized-body truncation with explicit output/metadata instead of unconditional failure.
- Scanner-based HTML to Markdown/plain-text conversion with main/article scoping, metadata extraction, lists, code, links, blockquotes, tables, hidden-content/noise removal and SPA-shell hints.
- Character paging (`max_chars`, `offset`) and bounded page cache; pages are reused across offsets.
- Transient connection retry and configurable 30–120 second timeout.
- Raw HTML source mode in addition to Markdown, plain text and raw textual body.

The implementation remains dependency-free and has no JavaScript browser runtime. It does not perform login, session/cookie reuse, CAPTCHA/Cloudflare challenge bypass, PDF extraction, binary downloads or proxy forwarding. These are deliberate scope and trust boundaries, not unreported capabilities.

## Verification boundary

The added provider adapters and MCP flows are covered with deterministic mocked protocol tests. The Exa MCP and DuckDuckGo services were not proven live in the prior sandbox report, and this phase does not claim successful live third-party API connectivity or billing acceptance. Those and physical Termux/Android network behavior remain external acceptance items.
