# Phase 14J-D11 — OpenCode/OpenClaude local-runtime model discovery adaptation

**Date:** 2026-11-21  
**Scope:** Ollama, LM Studio, vLLM and llama.cpp model discovery through the existing TermAgent provider registry and model-discovery endpoint.  
**Status:** Host implementation and full host/package verification complete; physical-device and real local-runtime acceptance remain pending.

## Upstream source inspection

### OpenCode

Repository: `anomalyco/opencode`  
Pinned revision: `cfbf3f717169162a505187cc578895bda1e35a11`

Inspected the following exact source and test files:

- `packages/core/src/plugin/provider/local.ts`
- `packages/core/src/plugin/provider/ollama.ts`
- `packages/core/src/plugin/provider/lmstudio.ts`
- `packages/core/src/plugin/provider/vllm.ts`
- `packages/core/test/plugin/provider-ollama.test.ts`
- `packages/core/test/plugin/provider-lmstudio.test.ts`
- `packages/core/test/plugin/provider-vllm.test.ts`
- `services/site/src/docs/content/providers.mdx`

The reusable design is a common local-runtime discovery lifecycle with a provider-specific discovery function and a small normalized model shape. The implementation uses the profile's effective endpoint and active credential, scopes cache state to endpoint/credential identity, refreshes in the background, and preserves the last successful inventory during transient failures.

Provider-specific behavior found in the inspected source:

- **Ollama:** `GET /api/tags` produces the installed-model summaries. `POST /api/show` enriches each model with capabilities, family and context metadata. The implementation caches show responses by model digest and credential identity, limits concurrent enrichment to four requests, and only offers models with the `completion` capability. Embedding-only models are excluded.
- **LM Studio:** `GET /api/v1/models` returns richer local metadata. Language models are selected separately from embedding models. If instances are loaded, the effective context is the minimum context configured across loaded instances; otherwise the server's maximum context is used. Tool and vision capabilities are exposed only when the server reports them.
- **vLLM:** the plugin checks `/health` before reading `/v1/models`, filters model entries to the vLLM owner, and uses `max_model_len` for context. The model-list response does not prove tool-calling support, so the implementation does not infer it.
- **Endpoint behavior:** Ollama discovery paths are derived from the OpenAI-compatible `/v1` endpoint. Optional bearer authentication is sent to discovery as well as inference. Discovery is asynchronous from OpenCode's runtime plugin perspective, and endpoint changes or credentials trigger a new inventory.

OpenCode's `local.ts` also contains its own Effect-based plugin host, recurring refresh, locks, and provider/model state transform lifecycle. Those mechanics are not copied: TermAgent already has a daemon-owned profile/router, adapter lifecycle, one authenticated model-discovery route, and a bounded daemon cache from D10.

### OpenClaude

Source: user-supplied OpenClaude source archive (`openclaude-main`).

Inspected `src/utils/providerDiscovery.ts` and the descriptor/registry/route metadata files:

- `src/integrations/descriptors.ts`
- `src/integrations/registry.ts`
- `src/integrations/providerUiMetadata.ts`
- `src/integrations/routeMetadata.ts`

The supplied `providerDiscovery.ts` probes Ollama's `/api/tags`, normalizes model name, byte size, family/families, parameter size and quantization level, and has bounded request timeouts/error containment. Its OpenAI-compatible discovery reads `/models` with configured endpoint, API key and optional headers. The descriptor system distinguishes discovery source and strategy from the protocol/route identity.

The inspected OpenClaude Ollama helper primarily uses `/api/tags` summaries. OpenCode's `/api/show` enrichment is the source for the additional completion/tools/vision/context filtering used in this increment.

## TermAgent adaptation

TermAgent uses the same underlying OpenAI-compatible adapter for these runtimes. Provider identity and transport identity stay separate; only trusted provider descriptors may select a known local discovery strategy.

### Descriptor contract

`ProviderDescriptor.modelDiscovery` is an optional, validated strategy selector:

- `ollama`
- `lmstudio`
- `vllm`

The registry rejects unknown strategies and only accepts these strategies when the selected adapter is the existing OpenAI-compatible adapter with discovery capability. This is an allowlisted strategy, not an arbitrary endpoint path, parser, JavaScript callback or user-supplied code hook.

Built-in descriptors now include:

- Ollama — `http://127.0.0.1:11434/v1`
- LM Studio — `http://127.0.0.1:1234/v1`
- vLLM — `http://127.0.0.1:8000/v1`
- llama.cpp — `http://127.0.0.1:8080/v1`, using the existing generic OpenAI-compatible `/models` implementation rather than a duplicate runtime adapter.

### Request and metadata behavior

- Local-runtime strategies use the existing profile's configured base URL and API key, including the established daemon credential resolution. No secret is included in discovery output.
- Ollama derives `/api/tags` and `/api/show` from the trusted descriptor strategy. It enriches up to 2,000 entries with at most four concurrent show requests, filters to completion models, normalizes the reported family/families, format, size, parameter size, quantization, context, tools and vision metadata, and deduplicates model IDs.
- Ollama show metadata is cached only when the server supplied a non-empty digest. Cache keys include the endpoint and a SHA-256 digest of the credential; raw credentials are not retained as cache keys. Per-endpoint entries and endpoint-cache count are bounded.
- LM Studio reads `/api/v1/models`, includes only LLM entries (TermAgent's current session provider contract is chat-oriented), and uses the minimum context among loaded instances or the server-reported maximum when none are loaded. Tool/vision flags remain optional when omitted by the runtime.
- vLLM checks `/health`, then reads `/v1/models`; it includes only entries whose owner is `vllm`. It maps `max_model_len` to context and deliberately does not infer tool support.
- llama.cpp uses the existing adapter's ordinary `/models` path. No special discovery parser or transport implementation is necessary for its OpenAI-compatible endpoint.
- HTTP is allowed only for loopback endpoints; remote endpoints require HTTPS. Redirects are rejected, JSON bodies are capped at 1 MiB, each HTTP exchange has a 10-second deadline, and Ollama's multi-model enrichment has a 60-second overall deadline. Parent cancellation aborts both request and body-reading work.

The D10 authenticated daemon route, `provider:read` authorization, five-minute fresh/24-hour stale cache, and read-only behavior are reused unchanged. Discovery never mutates the selected model or profile configuration. The CLI now reports the actual discovery strategy once (not a duplicate adapter-generic summary); the Web View uses the server's `discoveryMethod` and safe metadata fields.

## Test evidence

`tests/phase14j-d11-local-model-discovery.test.mjs` covers:

- trusted built-in strategy metadata and local default endpoints;
- Ollama tags/show requests, bearer authentication, completion filtering, normalized metadata, digest cache, digest change and credential rotation;
- LM Studio filtering, loaded-context minimum and keyless operation;
- vLLM health gating, owner filtering and no inferred tool capability;
- llama.cpp using the standard OpenAI-compatible `/models` path;
- non-loopback plaintext HTTP and redirect rejection;
- cancellation while reading a response body.

The tests use deterministic mocked HTTP responses. D11 passes 8/8; D10 + D11 pass 19/19; the full Phase 14J suite passes 144/144. The complete repository inventory is 119 files / 987 assertions, with 984 passes and the three existing baseline failures (14E.1, 14F.6 and 14I). Each failure was reproduced in isolation. Build, dist verification, CLI version, Web View syntax, package dry-run and fresh-extraction checks pass. These results do not constitute a live Ollama/LM Studio/vLLM install test or physical Termux validation.

## Explicit non-goals / remaining work

- The public models.dev-style catalogue is separate from local runtime discovery and remains future work.
- Arbitrary custom discovery paths, custom headers and parsers are not accepted from descriptors. Only the three allowlisted local strategies can alter discovery paths.
- LM Studio decision-model exposure is deferred until TermAgent supports that model type in its session/route contract.
- No inference is made about vLLM tool parsing from its `/models` result.
- Persisted model capability provenance and endpoint-specific capability overrides remain open roadmap items.
- Remote local-runtime endpoints must use HTTPS; plain HTTP on private LAN addresses is intentionally not permitted by model discovery.
- No credentials or real provider endpoint calls were used in the fixture tests.
