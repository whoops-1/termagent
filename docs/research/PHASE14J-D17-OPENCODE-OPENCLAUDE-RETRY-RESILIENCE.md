# Phase 14J-D17 — OpenCode/OpenClaude retry and Vertex resilience adaptation

## Research boundary

D17 continues the existing Phase 14J Google Vertex implementation. The goal is not to add a second retry framework or replace the Gemini/Anthropic adapters. The work extends the shared retry primitive and the existing `GoogleVertexPlatformClient` request boundary. The comparison used the OpenCode current `dev` sources and OpenClaude `main` sources read during this increment.

## OpenCode findings

The current OpenCode `packages/core/src/model-retry.ts` contains several useful rules:

- Provider-supplied retry delay is treated as a minimum delay and capped at 15 minutes.
- Ordinary retries use bounded exponential delay with jitter and a bounded retry count.
- Network-unreachable failures are distinguished from ordinary provider errors.
- Timeouts have their own retry ceiling.
- Stateless/one-shot operations are retried only when the failure indicates the provider did not run the request; this avoids accidentally duplicating billable work.

The OpenCode V2 session contract describes retry as a narrow, observable physical-attempt policy. It distinguishes a retry before durable output from continuation after partial output and does not promise exactly-once external side effects.

Sources:

- https://github.com/anomalyco/opencode/blob/dev/packages/core/src/model-retry.ts
- https://github.com/anomalyco/opencode/blob/dev/specs/v2/session.md

## OpenClaude findings

OpenClaude keeps the Vertex transport distinct from generic OpenAI-compatible traffic. Its `vertexClient.ts` keeps Anthropic publisher requests on `rawPredict` / `streamRawPredict`, while `geminiVertexClient.ts` implements the native Gemini Vertex request. The Gemini client passes the actual HTTP response headers into its HTTP error factory; this preserves provider response metadata rather than reducing an error to a status/message pair. `geminiAuth.ts` owns the ADC resolution path.

Sources:

- https://github.com/Twigpine/openclaude/blob/main/src/integrations/gateways/vertex.ts
- https://github.com/Twigpine/openclaude/blob/main/src/services/api/vertexClient.ts
- https://github.com/Twigpine/openclaude/blob/main/src/services/api/geminiVertexClient.ts
- https://github.com/Twigpine/openclaude/blob/main/src/utils/geminiAuth.ts

## TermAgent adaptation

TermAgent already had a shared retry policy and a `ProviderHttpError` capable of retaining response headers and parsed `Retry-After` metadata. The D17 gaps were that the retry helper's provider delay ceiling was too short for longer quota instructions, and the D16 Vertex platform client dropped response headers before constructing its HTTP error.

D17 makes the shared retry implementation reusable from provider transport code while preserving the historical `src/agent/retry.ts` import surface. `src/util/retry.ts` now owns cancellation-aware bounded retry scheduling, safe error classification, capped provider-directed delay and deterministic backoff calculation. The provider delay is a minimum, not an instruction to retry indefinitely.

The Vertex platform client applies this policy only to idempotent `GET` operations, with two retries after the initial attempt. Each physical attempt resolves the current ADC token so a long quota wait does not blindly reuse an old bearer token. HTTP response headers are retained by `ProviderHttpError`, preserving `Retry-After`, request IDs and other diagnostic metadata. Non-GET methods are not automatically replayed: embedding/image prediction may be billable, and endpoint/tuning/model lifecycle calls may have ambiguous delivery after a disconnect.

The policy is intentionally more conservative than OpenCode's general model retry schedule. This increment only wraps platform `GET` calls; it does not silently expand retry behavior for chat streams, prediction requests, image generation or state-changing operations. The D15 Gemini and Anthropic native message adapters remain separate and unchanged.

## Deliberate limits

- A retry is a repeated physical HTTP attempt, not an exactly-once guarantee.
- Only Vertex platform `GET` requests use the new transport retry wrapper.
- POST/PATCH/DELETE are never automatically replayed by this change.
- No Google SDK, provider runtime, network package or other dependency is introduced.
- Mocked HTTP/ADC tests validate host behavior; they do not establish live IAM, quota, regional availability, billing or physical Termux acceptance.
