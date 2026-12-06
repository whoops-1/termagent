# Phase 16B upstream research: web search and fetch

**Research date:** 2026-12-03  
**Target:** TermAgent 1.18.0, Phase 16B  
**Upstreams inspected:** `anomalyco/opencode`, `Twigpine/openclaude`, and `Twigpine/zero`  
**Scope:** agent-facing web search and public-page fetch, including provider selection, network permission, SSRF resistance, response bounds, context projection, and user-facing configuration.

## Executive conclusion

Phase 16B should add two narrow, agent-facing tools to TermAgent's existing tool registry:

- `web_search`: discover relevant URLs through an explicitly configured search provider and return ranked, bounded results with source links.
- `web_fetch`: retrieve and extract a known public HTTP(S) page, returning bounded textual/Markdown content.

Both tools must remain behind the existing `ToolRegistry` and `PermissionGate`. Network access is not an ordinary local read: a search query or URL is sent outside the workspace, so `network` needs an explicit permission action and a forced approval request even in the normal `auto` mode. Existing `ToolOutputStore` is the correct place to retain and page large fetched output; a second web-result database would duplicate existing runtime ownership.

The most useful source for the fetch security boundary is **Twigpine/zero**. OpenCode provides the cleanest split between a webfetch tool, a websearch tool and provider service; OpenClaude provides strong shared provider/result normalization and practical multi-provider patterns. Their implementations are references, not code to copy wholesale. TermAgent's Node-only, zero-runtime-dependency and Termux-conscious architecture calls for a smaller adapter set and direct use of existing abstractions.

## Upstream source inventory

The files below were opened and read through the GitHub connector during this research. Blob SHAs are recorded so the inspected source can be distinguished from future branch changes.

| Upstream | Inspected source | Main relevance |
| --- | --- | --- |
| OpenCode | [`packages/core/src/tool/plugin/webfetch.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/tool/plugin/webfetch.ts), `056c78e297366f3a4f01821be48c7ca67b1b0d48` | URL permission, redirect re-check, MIME filtering, byte limits, timeout, HTML conversion |
| OpenCode | [`packages/core/src/tool/plugin/websearch.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/tool/plugin/websearch.ts) | search permission, provider selection, structured search output, provider errors/progress |
| OpenCode | [`packages/core/src/websearch.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/websearch.ts), `dfe051aad2a38233819e3ff21bb43348fd7f4f6f` | provider registry, selection persistence, session affinity and cooldown/failover |
| OpenCode | [`packages/schema/src/websearch.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/schema/src/websearch.ts), `35c447b26fd5e21a0db4ab6a7a902b4bcbc8972e` | typed provider, input, result and response records |
| OpenCode | [`packages/protocol/src/groups/websearch.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/protocol/src/groups/websearch.ts), `7218d67364d8de5da9d376cc910827a9890e8083` | provider-list and query API boundary |
| OpenCode | [`packages/core/src/tool/http-body.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/tool/http-body.ts), `beaad3851d664577d9b19428ec9dbd785e49eec9` | bounded streaming response-body collector |
| OpenCode | [`services/site/src/docs/content/websearch.mdx`](https://github.com/anomalyco/opencode/blob/dev/services/site/src/docs/content/websearch.mdx) and [`tools.mdx`](https://github.com/anomalyco/opencode/blob/dev/services/site/src/docs/content/tools.mdx) | user-facing provider, permission and tool behavior |
| OpenClaude | [`src/tools/WebSearchTool/WebSearchTool.ts`](https://github.com/Twigpine/openclaude/blob/main/src/tools/WebSearchTool/WebSearchTool.ts), `65b989661716c3274b8e65011eb3524d99f82bf9` | normalized search outputs, domain filtering, native provider paths and source rendering |
| OpenClaude | [`src/tools/WebSearchTool/providers/index.ts`](https://github.com/Twigpine/openclaude/blob/main/src/tools/WebSearchTool/providers/index.ts), `6679aee39cab109cbf5e9a93ae124b6fd223da92` | provider registry, explicit modes and controlled auto fallback |
| OpenClaude | [`src/tools/WebSearchTool/providers/types.ts`](https://github.com/Twigpine/openclaude/blob/main/src/tools/WebSearchTool/providers/types.ts), `f9de61a399a93dccc15f5843f2ee2da69f237619` | common `SearchHit`/provider contracts and exact/subdomain filters |
| OpenClaude | [`src/tools/WebSearchTool/providers/exa.ts`](https://github.com/Twigpine/openclaude/blob/main/src/tools/WebSearchTool/providers/exa.ts), `175beb1dab66640bc8b5b7b84825cb8c3bbb4ce9` | Exa highlights optimized for agent context and provider-side domain filters |
| OpenClaude | [`src/tools/WebFetchTool/WebFetchTool.ts`](https://github.com/Twigpine/openclaude/blob/main/src/tools/WebFetchTool/WebFetchTool.ts), `48854466a32784f19bbfdc0417c62fe21710169f` | fetch tool contract, permission rules, HTML extraction and optional scraper backends |
| OpenClaude | [`src/tools/WebFetchTool/utils.ts`](https://github.com/Twigpine/openclaude/blob/main/src/tools/WebFetchTool/utils.ts), `e9dc8bcceda2eee29195c8c66f2c1f61b8013782` | URL validation, redirect checking, DNS guard, limits and conversion |
| OpenClaude | [`src/tools/WebFetchTool/prompt.ts`](https://github.com/Twigpine/openclaude/blob/main/src/tools/WebFetchTool/prompt.ts), `23bd231798d2f82f9998f5b8cd2751ed26786ebe` | remote page content instructions and preference for authenticated MCP tools |
| Zero | [`internal/tools/web_search.go`](https://github.com/Twigpine/zero/blob/main/internal/tools/web_search.go), `ffff1c1903b3742475f47f8c0bad05d3520d5a33` | backend interface, SearXNG/generic JSON, permission prompting, query/result limits, strict domain filtering, redaction |
| Zero | [`internal/tools/web_search_aimlapi.go`](https://github.com/Twigpine/zero/blob/main/internal/tools/web_search_aimlapi.go), `e936e9802e0005dea005aa8a91b4bf2b309eaad9` | explicitly billable provider selection, fixed destination, no redirect, idempotency/spend cap |
| Zero | [`internal/tools/web_fetch.go`](https://github.com/Twigpine/zero/blob/main/internal/tools/web_fetch.go), `23d84bee4d06908a391ef48791fc042bea8c4397` | strongest public-only fetch/SSRF model: IP classification, DNS checks, pinned dial, redirects, response caps |
| Zero | [`internal/tools/web_fetch_markdown.go`](https://github.com/Twigpine/zero/blob/main/internal/tools/web_fetch_markdown.go) | dependency-light HTML-to-Markdown conversion |
| Zero | [`internal/tools/registry.go`](https://github.com/Twigpine/zero/blob/main/internal/tools/registry.go), `b4f640f11d3055e706f22cc0bc6e3b8c8ad58353` | conditional search registration and reuse of common tool-safety metadata |
| Zero | [`internal/tools/web_search_test.go`](https://github.com/Twigpine/zero/blob/main/internal/tools/web_search_test.go), `c23bf53261651b35e52ee4c6085cae2bfe95c4f7` | domain, provider, result and permission regressions |
| Zero | [`internal/tools/web_fetch_test.go`](https://github.com/Twigpine/zero/blob/main/internal/tools/web_fetch_test.go), `69f42f557aa4d940c7d5a08eb12fd3c3e4c4d8ee` | private address, DNS and fetch safety regressions |
| Zero | [`README.md`](https://github.com/Twigpine/zero/blob/main/README.md), `31dedf52131a4d86541c0f16004fa9b82e81150e` | explicit backend configuration, billing and proxy trust documentation |

## Findings by upstream

### OpenCode

OpenCode deliberately separates `webfetch` and `websearch`. The fetch tool performs a single URL retrieval and treats permission as a resource-specific decision against the URL; redirects are handled manually, each new destination is checked against permission policy, and the result is restricted to supported textual MIME types. A shared streaming body collector checks declared `Content-Length` and enforces the actual streamed byte count. HTML conversion is a separate utility, not a reason to accept arbitrary binary data.

Search is a higher-level service: the model-facing tool asks for consent to search, obtains the active provider, can prompt the user to choose/disable a provider, and returns structured source information. The service owns provider registration and selection. Random selection has a session affinity and a cooldown policy for provider rate limits, quotas and retryable provider errors. Provider identity is included in the result. Search result schemas and HTTP API endpoints are typed separately from the tool itself.

**Adapt:** two separate tools; network/search permission; provider isolation; structured result/source metadata; bounded body reads; manual redirect policy; MIME filtering; abort/timeouts; no credentials returned in metadata.

**Do not copy wholesale:** the Effect runtime, full integration framework, websearch provider UI/API group, Claude Agent native bridge, broad provider catalog, app-specific session dock, or managed blob service. TermAgent already has a runtime, SDK, tool store and terminal permission prompts. Those upstream subsystems would duplicate existing capabilities.

### OpenClaude

OpenClaude's strongest contribution is the provider abstraction. All adapters normalize to one `SearchHit` and `ProviderOutput` contract, while common code owns domain filtering, result formatting, progress and source references. Explicit provider modes fail loudly; only `auto` may fall through. Paid providers are omitted from the automatic chain when their presence would silently spend the user's balance. Exa asks for highlights because focused excerpts give coding agents more relevant context at less token cost than full page text.

Its fetch tool also has a clear read-only permission contract and optional hosted scrapers. The URL helper validates redirects, uses DNS-aware safeguards and bounded fetch; page content can be converted to Markdown and summarized by a secondary model. It explicitly advises using authenticated MCP integrations for services that require user login.

**Adapt:** common normalized hit shape; exact/subdomain-safe allow/block filtering; Exa highlight retrieval; provider selection is explicit and billable integrations are never auto-enabled; external page content is untrusted; use MCP for authenticated/private sites.

**Do not copy wholesale:** Anthropic/Codex native web search branches, secondary-model summarization call, 15-provider fallback chain, telemetry, image/binary persistence, first-party domain blocklist, or runtime dependencies. These do not match TermAgent's model-neutral, dependency-free footprint and require separate cost/credential/product contracts.

### Twigpine/zero

Zero is the closest implementation-level analogue for TermAgent's small built-in tool surface. Search uses an interface-backed provider so a backend can be replaced in tests. The default generic endpoint is POST JSON with bounded response parsing; SearXNG has a dedicated GET `/search?q=…&format=json` parser. Search results support title, URL, snippet and optional score. Search has default/capped result count, request timeout, result-body cap, backend error redaction and same-host/same-scheme redirect policy. If a domain allowlist was provided but normalizes to empty, Zero fails closed rather than silently turning the query into unrestricted search. It also ensures result URLs outside the allowlist are removed before they reach the model. Search is a network side effect and still requires permission, even though it is read-only.

Zero's fetch implementation makes the network boundary explicit. It rejects local, loopback, private, metadata, special-use, non-global, documentation, benchmark, multicast and translated IPv4/IPv6 destinations; looks up every DNS answer and rejects a hostname if any answer is not public; pins the actual dial to a validated address; and repeats URL/address checks for redirects. It bounds body size and timeout, accepts text rather than binary, strips unsafe output/control data, and redacts secrets in URLs/errors. Its newer proxy support is deliberate and documented as a trust trade-off because the forward proxy, not the local dialer, chooses the final target. Its paid AI/ML Toolbox search/fetch backends are explicit opt-ins, use fixed destinations and reject redirects; an API key used for model inference never silently enables billed web tools.

**Adapt:** backend interface, SearXNG and generic JSON, conditional search registration, no hidden paid-provider activation, forced network permission, strict allowlist semantics, DNS all-answer validation, IP pinning, conservative redirects, bounded body/time and secret redaction.

**Do not copy wholesale:** Go-specific transport internals, proxy-aware custom dial wrappers, sandbox interfaces and broad IPv4/IPv6 tables as source code. Implement the same security properties using Node's `dns`, `net.BlockList`, `http` and `https` without adding runtime dependencies. Do not enable Zero's paid AIMLAPI service by reusing a model provider key.

## TermAgent architecture mapping

| Capability | Existing TermAgent owner | Phase 16B integration |
| --- | --- | --- |
| Tool discovery/execution | `src/tools/builtin.ts`, `ToolRegistry` | Add `web_fetch`; add `web_search` only if a provider is configured |
| Permission prompts | `src/tools/permissions.ts`, `PermissionGate` | Add a dedicated `network` action; network calls force an approval even for `risk: read` in auto mode; global deny blocks network unless an explicit saved allow rule applies |
| Tool cancellation | existing tool execution context `context.abort` | Pass AbortSignal through provider/fetch, timeout and DNS wait |
| Large output retention | existing `ToolOutputStore` and Agent context projection | Return full fetched page within the 2 MiB cap; Agent automatically stores oversized output and supplies bounded `tool-output://` references |
| Metadata | `ToolResult.metadata` | Preserve provider/query/source and fetch URL/status/content type/byte count |
| Runtime configuration | process environment, existing TermAgent invocation | Configure Exa, SearXNG or generic JSON endpoint without a second config store |
| Packaging | native Node built-ins and existing TypeScript build | No runtime package dependency added |

The earlier `network` permission gap was material: `PermissionGate` intentionally permits read-risk operations in auto mode. A network tool marked simply `risk: read` could therefore send user query text or URL content to an external host without an explicit prompt. The final tool definition must include `permission.requests` with `action: network` and `force: true`, and the gate must treat network as a forced prompt and honor hard-deny semantics.

## Phase 16B design decisions

### Search providers

1. **Exa** when `EXA_API_KEY` is present (default selection when no provider selector is set). Use `https://api.exa.ai/search`, `x-api-key`, request `contents.highlights`, and forward supported include/exclude domain filters.
2. **SearXNG** when `TERMAGENT_SEARXNG_URL` is set. Support the SearXNG JSON search endpoint without requiring an API key; an explicitly supplied optional `TERMAGENT_WEB_SEARCH_API_KEY` may authorize a reverse proxy.
3. **Generic custom JSON** when `TERMAGENT_WEB_SEARCH_URL` is set. POST `{query, limit, provider, allowed_domains?, blocked_domains?}`; accept common wrapped or bare result shapes, then normalize and filter locally.

`TERMAGENT_WEB_SEARCH_PROVIDER` can force `exa`, `searxng`, or `custom`. Invalid provider selections do not silently fall through. Without a configured search backend, `web_search` is not registered. `web_fetch` remains available. There is no automatic paid fallback and the API key for a model provider is never treated as consent to pay for search.

### Fetch destination policy

- Only HTTP/HTTPS. No embedded URL credentials. Only standard 80/443 ports. Reject localhost, `.localhost`, `.local`, `.internal`, metadata hostnames and all non-public/special-use address ranges.
- Resolve all A/AAAA answers and reject the host if **any** answer is unsafe. Pin the chosen validated IP in the HTTP(S) connection's `lookup` callback while retaining the original hostname for Host/SNI and TLS validation.
- Disable automatic redirects. Re-parse, re-resolve and revalidate every redirect; only same-origin redirects are followed. Cross-origin redirects stop and require the caller to request the new URL separately, which passes through the normal permission prompt.
- 20-second fetch timeout; default response budget 512 KiB, maximum 2 MiB; reject unsupported content encodings and binary/unknown MIME types. HTML can be converted to Markdown or plain text without an external parser dependency.
- URL query parameter values are redacted in returned source metadata. Remote page content and search results are explicitly labeled untrusted. No cookies, ambient browser credentials, arbitrary headers, or private-network fetch option are added.

### Result/context behavior

Search returns a small ranked result set, normalized title/URL/snippet/optional score, with a citation-friendly source URL per hit. Fetched content is returned as the complete body up to the bounded size. TermAgent's Agent/ToolOutputStore persists oversized result bodies out of band and projects a bounded reference into the active context. No web cache or second persistence subsystem is added in this increment.

## Deliberate limits for the first increment

- No private/local/loopback fetch, cloud metadata access, alternate port, HTTP auth, cookies, browser session reuse, or user-defined headers.
- No proxy support in this first implementation. A configured forward proxy would become part of the SSRF trust boundary; it needs an explicit design and tests before being enabled.
- No JavaScript rendering/headless browser, PDF/image/binary downloader, automatic login, or secondary-model summarizer.
- No broad auto-fallback catalog. Exa, SearXNG and generic custom JSON cover an API-backed and self-hosted path without silently spending from unrelated credentials.
- No new search provider-selection UI or daemon endpoint in this increment. Environment configuration keeps the first integration small; later provider UX can build on this tool contract.
- Authenticated GitHub/Jira/Google/Confluence or other private services should use a specialized authenticated MCP integration rather than browser cookies or an unsafe generic fetch mode.

## Acceptance criteria

- [x] `web_fetch` available through existing built-in registration; `web_search` only when configured.
- [x] Search backends: Exa, SearXNG and generic JSON; provider selection does not silently enable a billed provider.
- [x] Search allow/block domain filters and strict result URL normalization.
- [x] Dedicated network permission action with forced approval in auto mode and deny-mode hard stop.
- [x] DNS all-answer validation, pinned-IP requests, private/special-use rejection, and per-hop redirect validation.
- [x] Bounded body/time, supported content types, abort propagation, output metadata, and secret redaction.
- [x] Full web-fetch output flows through the existing `ToolOutputStore` and bounded context projection.
- [x] Full official and supplemental test suites, clean build/dist/package dry-run and source-archive integrity/checksum checks (release gate).
- [ ] Live external-provider interoperability and physical Termux/Android runtime acceptance.

## Adaptation summary

Phase 16B follows upstream design boundaries and safety properties without importing upstream application frameworks. Zero supplies the DNS/pinning and permission details; OpenCode supplies the clean tool/service/output contract; OpenClaude supplies common result normalization, domain policy and the explicit-vs-auto provider distinction. TermAgent owns the integration through its existing registry, permission gate, cancellation context and `ToolOutputStore`.


## Final verification record (2026-12-03)

- Official `npm test` inventory: **1,217/1,217 across 139 files** (136 root files and 3 MCP files), zero failures, skips or cancellations.
- Supplemental nested agent/context/protocol/experimental-UI inventory: **138/138 across 20 files**, zero failures, skips or cancellations.
- Combined: **1,355/1,355 across 159 files**. The final extra regression verifies child-agent tool catalogs hide network tools under global deny unless an explicit operator allow rule applies. The shared child-policy/task compatibility tests were rerun after that hardening.
- `npm run build` and `node scripts/verify-dist.mjs` pass. All 8 Web View/prototype JavaScript files pass `node --check`.
- `npm pack --dry-run --json`: **383 files**, **746,310 packed bytes**, **3,307,306 unpacked bytes**; no runtime, development or optional dependencies are declared.
- Fresh-extraction rebuild: **366/366 distribution files byte-identical**. The source ZIP contains **1,241 entries / 1,154 files / 366 distribution files**; `unzip -t` and its SHA-256 sidecar pass. See `docs/phases/PHASE16B-WEB-TOOLS-2026-12-03.md`.
- External provider calls, billing/auth interoperability and physical Termux/Android acceptance remain unverified and are not represented as passed.
