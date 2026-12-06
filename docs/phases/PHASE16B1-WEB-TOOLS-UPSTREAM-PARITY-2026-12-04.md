# Phase 16B.1 — Web tool upstream parity

Date: 2026-12-04  
Status: host implementation complete; live provider/device acceptance open.

## Objective

Continue from Phase 16B by replacing `src/tools/web.ts` with the user's attached expanded version, then compare and extend the implementation against the current OpenCode and OpenClaude web-tool designs. Preserve TermAgent's dependency-free runtime and integrate with its existing tools, permission and managed-output systems.

## Implementation

The user-supplied fetcher was installed as the new source baseline. Its richer dependency-free HTML parser, content/charset handling, gzip/deflate/Brotli support, decoded-byte limits, output truncation, caching, character paging, same-site redirect handling and retry logic were retained and integrated with TermAgent's local TypeScript shims.

Search now supports:

- Exa Search API and Exa hosted MCP free tier.
- Firecrawl MCP, Parallel MCP and TinyFish MCP (including TinyFish session initialization).
- Tavily Search API.
- Ollama local/hosted search.
- You.com, Jina, Brave, Bing, Mojeek and Linkup.
- AnySearch and Keenable as explicit-only providers.
- Existing SearXNG and generic JSON adapters.
- DuckDuckGo HTML and Lite as configurable keyless fallback adapters.

The shared normalization pipeline filters URLs/domains, strips tracking parameters, deduplicates, extracts publication metadata, redacts credentials from result data and marks snippets untrusted. API auth headers are provider-specific. Search keys are dedicated per-provider environment variables; model keys are never forwarded to search endpoints.

`TERMAGENT_WEB_SEARCH_PROVIDER=auto` enables a configurable provider chain. The permission resource describes the provider/chain. 401/403 authentication failures are surfaced without silent fallback; rate limits and transient provider errors use cooldowns; retry-after hints are honored; valid empty results are not fanned out. The selector being unset preserves the earlier single-provider precedence for compatibility. AnySearch and Keenable are explicit-only; paid AIMLAPI search was deliberately not wired to model credentials or the automatic chain.

`web_fetch` adds configurable timeouts and raw HTML mode. All existing TermAgent SSRF/DNS pinning/special-address defenses, forced network permission and ToolOutputStore integration are preserved.

## Upstream study

The implementation was compared against OpenCode's provider service and the Exa/Firecrawl/Parallel/Tavily/TinyFish adapters, and OpenClaude's provider registry, Exa free adapter, Ollama/You/Jina/Brave/Bing/Mojeek/Linkup/AnySearch/Keenable adapters and fetch tool. Pinned sources and a file-by-file adaptation summary are in:

`docs/research/PHASE16B1-OPENCLAUDE-OPENCODE-WEB-PROVIDER-PARITY-2026-12-04.md`.

## Focused verification

`tests/phase16b-web-tools.test.mjs` now covers the upstream MCP flows, keyless Exa request/response/quota details, provider-specific API contracts and auth headers, explicit-only routing, auto fallback behavior, result normalization, compression, raw HTML, page paging/cache, fetch timeouts, SSRF controls and TermAgent permission/ToolOutputStore wiring.

Focused Phase 16B/16B.1 web suite at this checkpoint: **47/47 PASS**. Full package test, build, distribution and package verification are recorded in `PROGRESS.md` after the final verification pass.

## Remaining acceptance

- [ ] Live API interoperability and billing/quota behavior for each external provider.
- [ ] Physical Termux/Android DNS, IPv4/IPv6 and network acceptance.
- [ ] Optional future browser rendering, PDF extraction, authenticated-site fetching and provider-management UI. These are not claimed by this phase.
