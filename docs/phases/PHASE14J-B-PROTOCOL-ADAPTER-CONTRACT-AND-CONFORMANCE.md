# Phase 14J-B — Protocol adapter contract and conformance harness

**Project:** TermAgent 1.18.0  
**Status:** Host implementation and verification complete; Termux device validation pending  
**Started:** 2026-11-15  
**Prerequisite:** Phase 14J-A provider descriptor registry  
**Contract:** `docs/protocol/PROVIDER-ADAPTER-CONTRACT.md`

## Objective

Formalize one stable normalized contract for all factory-created provider adapters and add a deterministic conformance harness for the three existing protocol implementations. Preserve the current Agent/provider-router/session ownership, native request formats, and no-dependency Termux baseline. Do not add a new provider runtime or begin another protocol family in this stage.

## Upstream sources inspected and decisions

### OpenCode

Reviewed source snapshot `b659188ac8238bc1ef4f39cc41437aea0e250637`:

- `packages/ai/src/route/client.ts`: combines protocol-native body validation/serialization, endpoint/auth/transport and stream processing into a typed route.
- `packages/ai/src/protocols/openai-chat.ts` and `packages/ai/src/protocols/anthropic-messages.ts`: keep native request/stream schemas and event normalization inside each protocol module.
- `packages/ai/src/provider-error.ts`: classifies authentication, quota, rate-limit, invalid-request, overflow and transient provider failures.
- `packages/ai/test/adapter.test.ts`: exercises request preparation, normalized streaming and incomplete terminal behavior through a reusable route test.
- `packages/ai/test/recorded-runner.ts` and `recorded-test.ts`: label recorded tests by provider/protocol, require explicit opt-in for recording, and support request/response redaction.

Adapted the route/protocol boundary and deterministic conformance approach. TermAgent continues to use `fetch`, its own SSE parser, `ProviderHttpError`, and Agent-owned retry/fallback; no Effect runtime, AI SDK package graph, or second route engine was imported.

### OpenClaude 0.31.0 supplied source archive

Reviewed `src/integrations/descriptors.ts`, `src/integrations/registry.ts`, provider transport/API-format descriptors, model capability declarations, and registry tests. Adapted the principle that protocol support is an explicit adapter contract, distinct from vendor/gateway membership and model capability metadata. OpenClaude's broad transport descriptor and integration UI were not copied wholesale.

## TermAgent implementation

### Versioned adapter interface

`src/providers/types.ts` now defines `PROVIDER_ADAPTER_CONTRACT_VERSION = 1` and the `ProviderAdapter` interface. Factory-created instances must declare `contractVersion`, `adapterId`, and `protocol` in addition to the existing `Provider` methods.

The three existing adapter classes declare the same versioned identity:

- `openai-compatible` / `openai-chat-completions`;
- `anthropic` / `anthropic-messages`;
- `gemini` / `gemini-native`.

`createProvider()` validates the factory result against the registered descriptor and resolved model, then wraps the instance through `src/providers/contract.ts`.

### Runtime contract enforcement

`src/providers/contract.ts` adds:

- a deterministic `ProviderAdapterContractError` that is not classified as retryable;
- identity/version/protocol/model/factory-result validation;
- validation of every normalized `StreamEvent` before it enters Agent state;
- non-negative safe-integer validation for usage and native token counts;
- mandatory terminal `done` on successful streams;
- rejection of events after `done`;
- AbortSignal-aware stream wrapping and iterator cleanup;
- method receiver preservation through the returned adapter proxy.

The Agent and provider router remain unchanged. They continue to own retries, fallback, context budgeting, tool execution and durable usage reporting.

### Existing adapter correctness tightened

- OpenAI-compatible Chat now preserves the provider's finish reason, does not emit a second `done` after `[DONE]`, and waits for the actual protocol terminator so a usage-only final chunk is not lost. Clean EOF before `[DONE]` fails as incomplete output.
- Anthropic Messages stops immediately after the terminal `message_delta.stop_reason` rather than consuming later events as if the turn were still active.
- Gemini Native emits per-stream monotonic synthetic function-call IDs (`gemini_1`, `gemini_2`, ...) instead of timestamp-derived IDs that could collide within one millisecond.

These changes keep protocol-specific behavior inside the existing adapter classes.

### Deterministic conformance harness

Added `tests/providers/adapter-conformance-harness.mjs` and `tests/phase14j-b-provider-adapter-conformance.test.mjs`. The suite constructs adapters through the registered factory and verifies:

- all three explicit adapter IDs, protocol IDs and contract version;
- native request endpoint/header/body shape;
- highly fragmented CRLF SSE byte delivery;
- normalized text, reasoning and usage;
- incremental OpenAI tool argument reconstruction;
- Anthropic native tool-use JSON deltas and cache accounting;
- Gemini native content, modality usage and unique function-call IDs;
- exactly one terminal event and incomplete OpenAI stream rejection;
- HTTP status/body/Retry-After preservation across all three adapters;
- cancellation propagation for all three adapters;
- malformed events, invalid usage/count results, missing terminal events and events after terminal rejection.

The test suite uses deterministic synthetic provider responses; it makes no live provider API requests and stores no secrets or real conversation content.

## Acceptance results

Focused suite:

```sh
node --test --test-concurrency=1 \
  tests/phase14j-b-provider-adapter-conformance.test.mjs \
  tests/phase14j-a-provider-descriptor-registry.test.mjs \
  tests/provider.test.mjs \
  tests/providers-extended.test.mjs \
  tests/providers-native-token-count.test.mjs \
  tests/phase13n-f-provider-reliability.test.mjs
```

- New 14J-B conformance suite: **8 top-level tests**, including nested per-adapter HTTP and cancellation cases.
- 14J-A registry compatibility and provider regressions: passed.
- Combined focused group: **51/51 tests passed** (including nested subtests).
- Full repository suite: **870/870 tests passed across all 103 test files**, with four workers, 0 failures, 0 skipped and 0 cancelled; completed in 31.8 seconds.
- The first aggregate attempt timed out because several pre-existing OpenAI Chat Completions test servers ended after `finish_reason` without sending `[DONE]`. Since the protocol adapter now correctly treats EOF before `[DONE]` as incomplete, those mocks were updated to send the documented terminal frame. The subsequent complete suite passed.
- `npm run build`: PASS; strict TypeScript compilation: PASS.
- `node scripts/verify-dist.mjs`: PASS.
- `node --check` for every `web/app/*.js`: PASS.
- `node dist/index.js --version`: `1.18.0`.
- `npm pack --dry-run --json`: PASS; **337 package files**, 539,156 bytes packed and 2,336,962 bytes unpacked.
- No new npm dependencies.

Physical Termux/Android validation is still pending until this archive is installed by the user. This report records host verification only.

## Scope limits / remaining gaps

- Only the existing three protocols are covered; this stage does not add OpenAI Responses, Azure, Bedrock, Vertex or other protocols.
- Live external-provider recordings are not run in this deterministic offline suite.
- Multimodal adapter coverage remains bounded by the current canonical `ChatMessage` shape; this stage does not add a new media payload contract.
- Auth integrations, multi-account credentials, model catalog, daemon-owned provider mutation API, and terminal/Web View provider-management parity remain later Phase 14J stages.
- This archive has not been run on physical Termux/Android; device testing is pending.
- Phase 14H and remaining Phase 14I acceptance gates remain open independently.

## Upstream references

- [OpenCode route client](https://github.com/anomalyco/opencode/blob/b659188ac8238bc1ef4f39cc41437aea0e250637/packages/ai/src/route/client.ts)
- [OpenCode OpenAI Chat protocol](https://github.com/anomalyco/opencode/blob/b659188ac8238bc1ef4f39cc41437aea0e250637/packages/ai/src/protocols/openai-chat.ts)
- [OpenCode Anthropic Messages protocol](https://github.com/anomalyco/opencode/blob/b659188ac8238bc1ef4f39cc41437aea0e250637/packages/ai/src/protocols/anthropic-messages.ts)
- [OpenCode provider error classification](https://github.com/anomalyco/opencode/blob/b659188ac8238bc1ef4f39cc41437aea0e250637/packages/ai/src/provider-error.ts)
- [OpenCode adapter conformance test](https://github.com/anomalyco/opencode/blob/b659188ac8238bc1ef4f39cc41437aea0e250637/packages/ai/test/adapter.test.ts)
- [OpenCode recorded test runner](https://github.com/anomalyco/opencode/blob/b659188ac8238bc1ef4f39cc41437aea0e250637/packages/ai/test/recorded-runner.ts)

Phase 14J-B implements the shared contract and verifies the currently registered adapters. It is not acceptance of the whole Phase 14J provider platform.
