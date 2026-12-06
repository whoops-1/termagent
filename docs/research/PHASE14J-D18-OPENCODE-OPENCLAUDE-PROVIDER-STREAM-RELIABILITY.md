# Phase 14J-D18 — OpenCode/OpenClaude provider-stream reliability adaptation

**Research date:** 2026-11-24  
**Implementation target:** TermAgent 1.18.0, Phase 14J-D18  
**Scope:** safe retries across streamed provider requests and normalization of provider-native in-band stream failures

## Upstream implementation reviewed

### OpenCode

Reviewed the current `dev` implementations:

- `packages/core/src/model-retry.ts`
- `packages/ai/src/provider-error.ts`
- `packages/core/src/session/runner/retry.ts`
- `packages/core/src/session/runner/step.ts`
- `specs/v2/session.md`

The retry policy is centralized and bounded. It caps provider-directed `Retry-After` at 15 minutes, uses jittered backoff, treats no-network-path failures separately, and limits repeated timeout attempts. The one-shot path is narrower than the general request path: it retries only when evidence indicates the provider did not run the request (for example, a rate limit, explicit overload response, or connection failure known to be unsent).

The session runner makes the replay boundary explicit. It records whether provider output has started, publishes retry scheduling as a session event, and normally retries a failed logical step only before output. An interrupted read after streamed output is not silently replayed as the same answer; the runner settles the partial assistant and, where supported, continues with a fresh assistant message under the same bounded retry budget. Provider errors are classified from status, structured codes, raw payload and message text, while deterministic invalid-request, authentication, content-policy and exhausted-quota failures remain terminal.

### OpenClaude

Reviewed the current `main` implementations:

- `src/services/api/withRetry.ts`
- `src/services/api/streamControl.ts`
- `src/services/api/openaiShim/streamControl.ts`
- `src/services/api/openaiShim/providerStreamInterruptionTrace.ts`
- `src/services/api/vertexClient.ts`
- `src/services/api/geminiVertexClient.ts`
- `src/utils/geminiAuth.ts`

OpenClaude separates transient capacity throttling from exhausted account quota, refreshes or reacquires credentials for selected authentication failures, recognizes stale keep-alive sockets such as `ECONNRESET`/`EPIPE`, respects cancellation, and bounds the number/duration of attempts. Its stream reader cancels the underlying reader on timeout/abort and traces raw bytes, parsed frames and protocol termination separately. Vertex remains native to the Anthropic Messages and Gemini protocols rather than being collapsed into one generic transport.

## TermAgent inspection and gap

TermAgent already had a shared `src/util/retry.ts` policy, SSE reader idle-timeout errors with `safeToRetry`, and a provider router that avoids candidate failover after events have been emitted. Its Agent path, however, could still retry a physical provider stream after `onText` or `onReasoning` had delivered content to a terminal, Web View or SDK callback. Resetting the local transcript buffers before the next attempt could then duplicate visible output. In addition, native error frames from OpenAI-compatible, Anthropic, Gemini/Vertex and Bedrock streams were not all normalized into typed errors that the common retry classifier could interpret.

## Adaptation implemented

1. **Caller-visible output is the retry boundary.** The existing Agent tracks output for each physical attempt. Direct text and reasoning callbacks mark the attempt unsafe to replay. Deferred text remains buffered and does not block a retry until it is actually flushed to the caller. A failure after visible output is preserved and tagged `safeToRetry: false`; errors that cannot be annotated safely are wrapped with the original error as `cause`. Pre-output transport failures retain the existing bounded retry behavior.
2. **Nested transport classification.** The shared classifier inspects a bounded cause chain, detects Undici connect/header/body/socket failures and common broken-pipe/reset/abort network codes, and honors cancellation or `safeToRetry: false` anywhere in that chain. Provider transient codes such as throttling, overload, service-unavailable, resource-exhausted and deadline-exceeded are recognized. Explicit account/quota exhaustion and ordinary deterministic 4xx errors are not retried.
3. **Typed in-band provider failures.** `ProviderStreamError` preserves provider identity, provider-native error code and optional HTTP status. Existing OpenAI-compatible, Anthropic, Gemini/Vertex and Bedrock parsers now throw it for protocol-native error events/frames. The adapter retains ownership of the wire format; Agent and the shared retry classifier do not parse provider-specific payloads.
4. **No broadened transport replay.** This increment does not add an independent retry loop around prediction, embedding, image-generation or control-plane mutation requests. D17's GET-only Vertex platform retry boundary remains unchanged. Provider stream retry remains bounded by the existing Agent `retryMax`, abort signal and visible-output check.

## Verification

The D18 focused test file covers nested Undici causes, terminal quota/auth-style errors, provider-code classification, Agent text/reasoning output replay protection, pre-output retry recovery, and OpenAI-compatible/Anthropic/Gemini in-band error parsing. The Bedrock EventStream error-frame test now asserts the typed error and shared retry classification. Full Phase 14J and repository inventory results are recorded in `docs/phases/PHASE14J-D18-PROVIDER-STREAM-RELIABILITY.md` and `PROGRESS.md` after final packaging.

## Upstream source links

- OpenCode retry policy: <https://github.com/anomalyco/opencode/blob/dev/packages/core/src/model-retry.ts>
- OpenCode provider error classification: <https://github.com/anomalyco/opencode/blob/dev/packages/ai/src/provider-error.ts>
- OpenCode stream/step retry boundary: <https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/runner/step.ts>
- OpenCode session retry policy: <https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/runner/retry.ts>
- OpenCode V2 session contract: <https://github.com/anomalyco/opencode/blob/dev/specs/v2/session.md>
- OpenClaude retry policy: <https://github.com/Twigpine/openclaude/blob/main/src/services/api/withRetry.ts>
- OpenClaude stream control: <https://github.com/Twigpine/openclaude/blob/main/src/services/api/openaiShim/streamControl.ts>
- OpenClaude stream interruption trace: <https://github.com/Twigpine/openclaude/blob/main/src/services/api/openaiShim/providerStreamInterruptionTrace.ts>
- OpenClaude Vertex Anthropic transport: <https://github.com/Twigpine/openclaude/blob/main/src/services/api/vertexClient.ts>
- OpenClaude Vertex Gemini transport: <https://github.com/Twigpine/openclaude/blob/main/src/services/api/geminiVertexClient.ts>
