# Phase 14J-D11 — Local and self-hosted model discovery

**Date:** 2026-11-21  
**Status:** Host implementation, full repository verification, source packaging and fresh-extraction checks complete; physical Termux/local-runtime acceptance pending.

## Implemented

Added descriptor-driven discovery for local model runtimes while preserving the existing protocol adapter and daemon profile authority.

- Ollama: `/api/tags` plus `/api/show`; completion-only models, family/families, format, size, parameter count, quantization, context window, tools and vision metadata. Uses bounded concurrent enrichment, digest-aware metadata caching, endpoint/credential cache isolation and a 60-second overall discovery deadline.
- LM Studio: `/api/v1/models`; LLM entries only, with effective context derived from loaded instance contexts or the server's maximum context. Tool/vision capabilities remain optional.
- vLLM: `/health` readiness check followed by `/v1/models`; filters to vLLM-owned models and reports `max_model_len` without inferring tool support.
- llama.cpp: registered a local descriptor that reuses the existing generic OpenAI-compatible `/models` endpoint; no second parser or adapter.

The allowlisted discovery strategy is part of `ProviderDescriptor`; the registry validates it and only allows the local strategies on the OpenAI-compatible adapter, whose model-list method is already supported. The configured profile endpoint and credential remain authoritative. Discovery is read-only and flows through the existing D10 authenticated daemon endpoint/cache, SDK, TUI and Web View.

Request controls include loopback-only HTTP, HTTPS for remote endpoints, redirect rejection, 1 MiB response bounds, 10-second per-request deadlines, 60-second Ollama total deadline, abort-aware response-body reads, bounded model counts and four-way Ollama enrichment concurrency. Raw credentials are never returned or retained in cache keys.

## Upstream adaptation

See `docs/research/PHASE14J-D11-OPENCODE-OPENCLAUDE-LOCAL-DISCOVERY-ADAPTATION.md` for exact OpenCode files/revision and the supplied OpenClaude source files. The adaptation reuses provider-specific endpoint semantics and metadata shapes, but retains TermAgent's descriptor/adapter/profile/router/daemon architecture. No dependency was added.

## Verification

- `npm run build`: PASS.
- D11 local-discovery tests: **8/8 PASS**, including the nested redirect test.
- Combined D10 + D11 model-discovery tests: **19/19 PASS**.
- All Phase 14J tests: **144/144 PASS across 18 files**.
- Full repository inventory: **119 test files / 987 assertions; 984 PASS and 3 known baseline failures**. The failures are the existing 14E.1 permission-shutdown timeout, 14F.6 first live-activity-stage fetch, and 14I two-client live Agent stream. Each reproduced in isolation and matches the previously documented baseline.
- `node scripts/verify-dist.mjs`: PASS; CLI reports `1.18.0`; all `web/app/*.js` syntax checks: PASS; `npm pack --dry-run`: PASS (353 package files).
- Final source archive passes ZIP integrity and fresh-extraction verification. The extracted copy rebuilds, passes dist verification, CLI version, Web View syntax checks, D1–D11 **144/144**, and package dry-run.

No real Ollama/LM Studio/vLLM endpoint or physical Android/Termux device was exercised. Those remain separate acceptance gates.
