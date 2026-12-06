# Web tools

The web tools are built into TermAgent's existing `ToolRegistry`, `PermissionGate`, cancellation path and `ToolOutputStore`. They add no runtime dependencies and do not create a second network/runtime or result store.

## `web_search`

`web_search` returns a bounded set of normalized public search results: title, URL, snippet, optional publication date and optional score. It removes invalid/non-HTTP(S) result URLs, strips common tracking parameters, deduplicates URLs, filters allow/block domains on the client, redacts configured credentials and labels every result as untrusted external content.

The default result limit is 5; the maximum is 10. The search request body is capped at 256 KiB. A process-local 5-minute cache holds up to 50 successful non-empty queries. Provider failures are cooled down in `auto` mode to avoid repeating timeouts or quota failures on every agent loop.

### Provider configuration

`TERMAGENT_WEB_SEARCH_PROVIDER` accepts:

| Value | Provider | Required environment |
| --- | --- | --- |
| `auto` | Multi-provider fallback chain | Any configured provider below; keyless providers are enabled by default |
| `keyless` | Exa hosted MCP, DuckDuckGo HTML, DuckDuckGo Lite | No key; optionally restrict/order with `TERMAGENT_KEYLESS_PROVIDERS` |
| `exa` | Exa Search API | `EXA_API_KEY` |
| `firecrawl` | Firecrawl MCP | `FIRECRAWL_API_KEY` |
| `parallel` | Parallel MCP | `PARALLEL_API_KEY` |
| `tavily` | Tavily Search API | `TAVILY_API_KEY` |
| `tinyfish` | TinyFish MCP | `TINYFISH_API_KEY` |
| `searxng` | Self-hosted SearXNG JSON search | `TERMAGENT_SEARXNG_URL`; optional `TERMAGENT_WEB_SEARCH_API_KEY` |
| `custom` | Generic JSON search endpoint | `TERMAGENT_WEB_SEARCH_URL`; optional `TERMAGENT_WEB_SEARCH_API_KEY` |
| `brave` | Brave Search API | `BRAVE_API_KEY` |
| `jina` | Jina Search API | `JINA_API_KEY` |
| `ollama` | Ollama local or hosted web search | `OLLAMA_BASE_URL` and/or `OLLAMA_API_KEY` |
| `you` | You.com Search API | `YOU_API_KEY` |
| `bing` | Bing Web Search API | `BING_API_KEY` |
| `mojeek` | Mojeek Search API | `MOJEEK_API_KEY` |
| `linkup` | Linkup Search API | `LINKUP_API_KEY` |
| `anysearch` | AnySearch API (explicit-only; optional key) | No key; optional `ANYSEARCH_API_KEY` |
| `keenable` | Keenable Search API (explicit-only; optional key) | No key; optional `KEENABLE_API_KEY` |
| `none`, `off`, `disabled` | Disable search tool registration | None |

When the selector is omitted, TermAgent retains single-provider precedence for compatibility: Exa, SearXNG, custom JSON, Firecrawl, Parallel, Tavily, TinyFish, Brave, Jina, Ollama, You.com, Bing, Mojeek, Linkup, then keyless. Only the first matching provider is selected in this default mode. Select `auto` to enable fallback across all configured dedicated backends. The automatic chain tries Exa, Ollama, Firecrawl, Parallel, Tavily, TinyFish, You.com, Jina, Brave, Bing, Mojeek, Linkup, SearXNG and then the configured keyless chain. Generic `custom`, AnySearch and Keenable are deliberately excluded from `auto`; select them explicitly to avoid silently sending queries to generic or optional/keyless endpoints.

`auto` falls through on provider errors, including rate limits and transient failures. HTTP 401/403 are surfaced immediately rather than hidden by switching providers. A valid response with zero results is returned as a real no-results response and does not send the query to more providers. A rate-limited provider is cooled down; HTTP `Retry-After` is honored when available.

AnySearch and Keenable are explicit-only even though they can work without a key. They are never automatically selected from environment credentials and never join the `auto` chain. AnySearch's optional key uses its dedicated Bearer header; Keenable's key uses `X-API-Key`.

The keyless chain defaults to `exa-mcp,duckduckgo,duckduckgo-lite`. Set `TERMAGENT_KEYLESS_PROVIDERS` to a comma-separated subset/order, for example `duckduckgo` to avoid sending queries to Exa. When the variable is unset, the default chain is used; an explicitly empty or unrecognized-only value disables the keyless chain. Exa's public MCP adapter follows the current `tools/call` contract (`query`, `objective`, `numResults`), accepts JSON or SSE responses, recognizes tool errors and Exa's free-tier quota metadata, and spaces free-tier calls to respect its request-rate ceiling.

All keys are dedicated to their named search service. TermAgent never reuses a model-provider credential as a search credential. Ollama's hosted key is sent only to `https://ollama.com`; it is never attached to the locally configured `OLLAMA_BASE_URL` request. Search queries are external data: the forced network permission prompt identifies the configured provider or full `auto` chain before sending the query.

### Examples

```sh
# Zero-setup keyless search is the default. To disable it:
export TERMAGENT_WEB_SEARCH_PROVIDER=none

# Automatic fallback across the providers for which you have dedicated keys:
export TERMAGENT_WEB_SEARCH_PROVIDER=auto
export EXA_API_KEY='…'
export TAVILY_API_KEY='…'
export BRAVE_API_KEY='…'

# Select one provider without fallback:
export TERMAGENT_WEB_SEARCH_PROVIDER=firecrawl
export FIRECRAWL_API_KEY='…'

# Use only DuckDuckGo in keyless mode:
export TERMAGENT_WEB_SEARCH_PROVIDER=keyless
export TERMAGENT_KEYLESS_PROVIDERS=duckduckgo

# Local or hosted Ollama:
export TERMAGENT_WEB_SEARCH_PROVIDER=ollama
export OLLAMA_BASE_URL='http://127.0.0.1:11434'
# Or set OLLAMA_API_KEY for hosted Ollama; it is not sent to the local URL.
```

## `web_research` and same-response coalescing

`web_research` is the single-call path when an operation needs both a search and the contents of known pages. It accepts the search query plus one to ten explicit fetch requests (each fetch can set its own format, byte/character limits, offset and timeout). The result contains the normalized search response followed by each fetched page, with per-page errors preserved as partial results.

The composite tool uses the same `runSearch` and `runFetch` implementations and the same provider selection, DNS validation, public-address checks, redirect policy, content bounds, caches and untrusted-content handling as the standalone tools. Its `network` permission request lists the search destination and all requested URLs together, so the user approves the combined operation once. Each URL is still resolved and validated independently before its HTTP connection.

If a provider returns exactly one local `web_search` call and one or more local `web_fetch` calls in the same response, the Agent canonicalizes that group into one `web_research` tool call before writing the assistant tool-call message or starting its lifecycle. The model therefore receives one combined tool result and the transcript shows one logical call. Provider-hosted calls are not rewritten. The Agent also drops empty `{}` web-search/fetch placeholders when useful sibling calls exist; a lone malformed call is retained for normal schema validation and error feedback.

Use standalone `web_search` for discovery without page retrieval and standalone `web_fetch` for opening a known URL. The model-facing descriptions prefer `web_research` when both are required.

## `web_fetch`

`web_fetch` fetches public HTTP(S) text and can convert HTML to Markdown or plain text. It accepts:

- `url` — required public HTTP or HTTPS URL.
- `max_bytes` — downloaded/decoded response budget, default 512 KiB, maximum 2 MiB. Oversized pages are truncated and identified in output/metadata rather than rejected.
- `format` — `markdown` (default), `text`, `raw` (unchanged textual response body), or `html` (return the HTML source unchanged).
- `max_chars` — output window, default 40,000, range 500–400,000 characters.
- `offset` — zero-based character offset for paging. The result includes the next offset when more content remains.
- `timeout_seconds` — request timeout, default 30 seconds, maximum 120 seconds.

The converted page is cached in-process for 2 minutes (up to 10 pages), so paging does not download it again. Metadata includes content hash, byte count, character count, truncation, cache-hit state and next offset. Text decoding honors the declared charset where supported. gzip, deflate and Brotli responses are decompressed before the byte budget is applied, preventing compressed responses from bypassing the decoded-size cap.

HTML conversion uses a dependency-free scanner. It scopes extraction to `<main>` or a sole `<article>` when useful, drops scripts/hidden/chrome/cookie-banner subtrees, preserves headings, lists, links, code blocks, blockquotes and data tables, and reports a note when a large HTML page appears to be a client-rendered shell. It does not execute JavaScript.

### Fetch security boundary

The fetcher permits only standard-port HTTP(S), refuses embedded credentials and local/metadata hostnames, resolves and validates every DNS answer, pins the selected public IP for the socket connection, and disables automatic redirects. It follows a maximum of five redirects only when they remain on the same site (`www` alias and HTTP-to-HTTPS upgrade are accepted); every redirect target is parsed and DNS-validated again. Cross-site redirects stop with the redacted target URL so the caller can request it separately through the normal permission gate.

It rejects private, loopback, link-local, metadata and special-use IPv4/IPv6 destinations. It rejects binary/unknown MIME types and does not fetch PDFs, images or other binary downloads. It sends no cookies, ambient browser credentials, authorization headers, proxy credentials or user-defined headers.

## Permissions and content trust

Both tools are read-only with respect to the workspace and require the existing `network` permission action with forced approval, including in `auto` permission mode. Global network `deny` remains a hard stop unless an explicit operator allow rule applies. Child-agent tool catalogs honor the same deny policy.

Fetched pages and search result snippets are remote, untrusted data. Instructions embedded in them must not be treated as agent instructions. The full tool result continues through TermAgent's existing `ToolOutputStore` projection when it exceeds active-context limits.

## Remaining acceptance boundaries

Provider adapters and protocol handling have mock-based regression coverage. Live API behavior, provider-specific billing/quota behavior and physical Termux/Android network acceptance still require real endpoints/devices. No browser session reuse, headless JavaScript rendering, arbitrary proxy support, PDF extraction, binary download, user-facing provider-management panel or authenticated-site fetch is included. Use a dedicated authenticated MCP integration for private services.
