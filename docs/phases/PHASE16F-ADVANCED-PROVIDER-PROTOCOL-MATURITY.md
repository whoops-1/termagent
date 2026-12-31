# Phase 16F Completion Report: Advanced Provider Protocol Maturity & OpenCode Gap Closure

- **Status:** Host implementation and deterministic differential conformance verified (live external provider and physical Termux/Android checks remain open).
- **Upstream reference:** `docs/research/PHASE16F-OPENCODE-GAP-ANALYSIS-AND-PROTOCOL-MATURITY.md` (OpenCode `c7a2d9181997052aef8c5dfd0aedd42fed728f37`).
- **Dependencies added:** Zero production dependencies (Node 22+ built-ins only).

## Summary of Changes

1. **Canonical Phase 16F Contracts (`src/providers/types.ts`, `src/providers/cache-policy.ts`)**
   - Added transport-neutral `ProviderResponseFormat` (`text`, `json_object`, `json_schema`), `ProviderCachePolicy` (`enabled`, `mode`, `ttl`, `promptCacheKey`, `cachedContent`, `maxBreakpoints`, `targets`), and `ProviderThinkingMode` (`enabled`, `adaptive`, `disabled`) + `thinkingBudgetTokens` to `ProviderConfig`.
   - Added `planCacheBreakpoints()` (strict 4-breakpoint budget), `resolveGatewayExplicitCache()` (`anthropic/*`, `qwen/*`, `alibaba/qwen*`), `fitThinkingBudget()`, `validateResponseFormat()`, and `validateGeminiCachedContent()`.

2. **Cross-Adapter Protocol Lowering**
   - **OpenAI-compatible (`src/providers/openai-compatible.ts`):** `buildOpenAICompatibleRequest()` lowers `response_format`, `prompt_cache_key`, gateway inline `cache_control` breakpoints, and `thinkingMode: 'disabled'`; auto-resolves Cloudflare endpoints and env tokens.
   - **Anthropic Messages (`src/providers/anthropic.ts`):** `buildAnthropicRequest()` lowers `output_config.format` (merging with `output_config.effort`), `cache_control` across tools/system/messages within 4 breakpoints, `thinking: { type: 'adaptive' }`, and `fitThinkingBudget(..., maxTokens, 1024)`; applies `applySafeCustomHeaders()`.
   - **Gemini Native / Vertex (`src/providers/gemini.ts`):** `buildGeminiRequest()` lowers `generationConfig.responseMimeType` + `responseJsonSchema`, validated `cachedContent`, and `thinkingConfig` with `includeThoughts: true` + `fitThinkingBudget(..., maxOutputTokens, 512)` (or `thinkingBudget: 0` when disabled); applies `applySafeCustomHeaders()`.
   - **AWS Bedrock Converse (`src/providers/bedrock.ts`):** `buildBedrockConverseRequest()` lowers `responseFormat` into `outputConfig.textFormat.structure.jsonSchema`, wires canonical `cfg.cache` into the allowlisted `cachePoint` planner, and applies `fitThinkingBudget()` + `thinkingMode`.

3. **Deterministic HTTP Recorder / Replay (`src/providers/recorder.ts`)**
   - Zero-dependency `termagent-http-cassette-v1` recorder and replay `fetch` wrappers with secret redaction (auth headers, query secrets, recursive JSON secret fields), canonical JSON matching, and field-level `requestDiff()` diagnostics.

4. **OpenCode Gap Closure**
   - Added `cloudflare-ai-gateway` descriptor (29 built-in descriptors), `resolveCloudflareEndpoint()`, and `resolveCloudflareApiKey()` in `src/providers/registry.ts`.
   - Added `isCertificateFailure()`, `'certificate'` / `'content_filter'` categories, and `x-should-retry` header handling in `src/providers/errors.ts`.
   - Added `dedupeByTitle`, `truncateKnowledgeText()`, and `formatKnowledgeContext()` in `src/context/knowledge.ts`.

## Verification

- `npm run build` (`tsc -p tsconfig.json`): **PASS**
- `node scripts/verify-dist.mjs`: **PASS**
- `node --check web/app/app.js`: **PASS**
- Focused 9-file Phase 14 + 16E + 16F provider/knowledge conformance suite: **93/93 PASS** (0 failures, 0 skipped).
- **Not verified in this container:** Live external provider API calls and physical Termux/Android device runs.
