# Upstream Research & Gap Analysis: OpenCode vs TermAgent (Phase 14, Cloudflare AI, Phase 16E & Phase 16F)

- **Upstream repository inspected:** `https://github.com/anomalyco/opencode`
- **Inspected commit:** `c7a2d9181997052aef8c5dfd0aedd42fed728f37` (2026-12-29)
- **Date:** 2026-12-30
- **Scope:** Audit of prior TermAgent Phase 14 / Cloudflare AI / Phase 16E implementations against OpenCode, gap closure, and Phase 16F advanced provider protocol maturity design.

## 1. Inspected Upstream Files

| Area | OpenCode Source Files (`c7a2d918`) | TermAgent Authoritative Owner |
| --- | --- | --- |
| Cloudflare AI | `packages/core/src/plugin/provider/cloudflare-workers-ai.ts`, `packages/core/src/plugin/provider/cloudflare-ai-gateway.ts` | `src/providers/registry.ts`, `src/providers/openai-compatible.ts` |
| Error & Retry Classification | `packages/core/src/model-retry.ts` | `src/providers/errors.ts`, `src/providers/router.ts` |
| Memory & Project Knowledge | `packages/core/src/plugin/home-memory.ts` | `src/context/knowledge.ts`, `src/tools/knowledge.ts` |
| Prompt Caching Policy | `packages/ai/src/cache-policy.ts`, `packages/core/src/plugin/provider/prompt-cache-key.ts` | `src/providers/cache-policy.ts`, `src/providers/{openai-compatible,anthropic,gemini,bedrock}.ts` |
| Structured Output & Reasoning | `packages/ai/src/protocols/{openai-chat,anthropic-messages,gemini,bedrock-converse}.ts`, `packages/ai/src/effort-updates.ts` | `src/providers/types.ts`, `src/providers/cache-policy.ts`, all 4 protocol adapters |
| Deterministic HTTP Recorder/Replay | `packages/http-recorder/src/{cassette/model,http/matching,redaction/redactor}.ts` | `src/providers/recorder.ts`, `tests/providers/phase16f-advanced-protocol-conformance.test.mjs` |

## 2. Gaps Identified & Closed

1. **Cloudflare AI Gateway & Environment Auto-Resolution (Closed)**
   - **Upstream:** OpenCode ships both `cloudflare-workers-ai` and `cloudflare-ai-gateway`, resolves `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_GATEWAY_ID` automatically when `baseURL` is not explicitly overridden, and checks `CLOUDFLARE_API_KEY`, `CLOUDFLARE_WORKERS_AI_TOKEN`, and `CLOUDFLARE_API_TOKEN`.
   - **Gap in TermAgent:** Only `cloudflare-workers-ai` was registered; `YOUR_ACCOUNT_ID` remained unresolved even when `CLOUDFLARE_ACCOUNT_ID` was set, and only a single explicit key/env was checked.
   - **Resolution:** Added `cloudflare-ai-gateway` (29 built-in descriptors), `resolveCloudflareEndpoint()` with strict ID validation (`^[a-zA-Z0-9_-]{1,64}$`), and `resolveCloudflareApiKey()` in `src/providers/registry.ts`, wired into `src/providers/openai-compatible.ts`.

2. **TLS Certificate Failures, `x-should-retry`, and Content Filter Classification (Closed)**
   - **Upstream:** OpenCode `model-retry.ts` explicitly classifies TLS/certificate errors as permanent (non-retryable), honors HTTP `x-should-retry: true|false`, and excludes `ContentFilter` from retries.
   - **Gap in TermAgent:** A `fetch failed` wrapping a `SELF_SIGNED_CERT_IN_CHAIN` or `ERR_CERT_*` cause fell through to retryable `'network'`, and `x-should-retry` / `content_filter` were not explicitly classified.
   - **Resolution:** Added `isCertificateFailure()`, `'certificate'` and `'content_filter'` categories, and `x-should-retry` header handling in `src/providers/errors.ts`.

3. **Custom Headers Consistency Across Adapters (Closed)**
   - **Gap in TermAgent:** `applySafeCustomHeaders()` was applied only in `openai-compatible.ts`, not in `anthropic.ts` or `gemini.ts`.
   - **Resolution:** Expanded `RESERVED_CUSTOM_HEADERS` (`x-api-key`, `x-goog-api-key`, `x-goog-user-project`, `anthropic-version`) and applied `applySafeCustomHeaders()` consistently in `anthropic.ts` and `gemini.ts`.

4. **Thinking Budget Overflow Bug in Anthropic & Missing `includeThoughts` in Gemini (Closed)**
   - **Upstream:** OpenCode `fitThinkingBudget(budget, maxTokens, minBudget)` clamps `budget_tokens < max_tokens` (`minBudget = 1024` for Anthropic/Bedrock, `512` for Gemini) and sets `includeThoughts: true` on Gemini `thinkingConfig`.
   - **Gap in TermAgent:** `anthropic.ts` emitted `budget_tokens: 8192` or `16384` even when `max_tokens` defaulted to `4096`, which Anthropic rejects; `gemini.ts` omitted `includeThoughts: true` and did not clamp against `maxOutputTokens`.
   - **Resolution:** Implemented `fitThinkingBudget()` in `src/providers/cache-policy.ts` and wired it across `anthropic.ts`, `gemini.ts`, and `bedrock.ts`.

5. **Knowledge Deduplication & Bounded Context Projection (Closed)**
   - **Upstream:** OpenCode `home-memory.ts` enforces head+tail truncation (`cut()`) and duplicate merging.
   - **Resolution:** Added `dedupeByTitle` upsert support to `ProjectKnowledgeStore.save()` plus `truncateKnowledgeText()` and `formatKnowledgeContext()` in `src/context/knowledge.ts`.

## 3. Adopt / Adapt / Replace / Defer Decisions (Phase 16F)

| Capability | Decision | Rationale |
| --- | --- | --- |
| Canonical `responseFormat` (`text`, `json_object`, `json_schema`) | **Adapt** | Lowered into OpenAI `response_format`, Anthropic `output_config.format`, Gemini `generationConfig.responseJsonSchema`, and Bedrock `outputConfig.textFormat` without adding external schema libraries. |
| Canonical 4-breakpoint `cache` policy & gateway capability (`anthropic/*`, `qwen/*`) | **Adapt** | Implemented zero-dependency `planCacheBreakpoints()` + `resolveGatewayExplicitCache()` in `src/providers/cache-policy.ts`, preserving Bedrock's allowlist and Gemini's validated `cachedContent`. |
| Thinking budget fitting & adaptive/disabled thinking modes | **Adopt** | Prevents protocol rejections when effort budget exceeds `max_tokens`, and unifies `thinkingMode: 'enabled' | 'adaptive' | 'disabled'` across adapters. |
| Deterministic HTTP cassette recorder/replay with secret redaction & diffs | **Adapt** | Zero-dependency `src/providers/recorder.ts` (`termagent-http-cassette-v1`) adapted from OpenCode `packages/http-recorder` (no Effect dependency). |
| Realtime WebSocket / audio transcription / image & video generation protocols | **Defer** | Separate from coding-agent text/tool loop; no supported TermAgent workflow requires them yet. |
| Separate OpenAI Responses API transport adapter | **Defer** | All 29 built-in descriptors are covered by the 4 existing adapters (`openai-compatible`, `anthropic`, `gemini`, `bedrock`); add a new transport adapter only when a real provider requires a wire protocol not covered by Phase 14. |
