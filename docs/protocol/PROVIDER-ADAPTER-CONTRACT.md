# TermAgent Provider Adapter Contract v1

**Status:** Active runtime contract, introduced in Phase 14J-B  
**Contract version:** `1` (`PROVIDER_ADAPTER_CONTRACT_VERSION`)  
**Owner:** `src/providers/registry.ts` + `src/providers/contract.ts`

## 1. Responsibility boundary

A provider adapter is an executable implementation of one wire protocol. It is not the provider catalog, credential/account manager, route resolver, retry policy, or model capability database.

- **Provider/vendor/gateway identity** describes the service selected by the user. It is carried in `ProviderConfig` metadata.
- **Adapter identity** names one registered executable implementation (`adapterId`).
- **Protocol identity** names the request/response wire contract implemented by that adapter (`protocol`).
- **Model identity** is the exact model ID sent through that protocol.
- **The Agent and provider router** own retries, fallback policy, durable usage reporting, context budgeting and tool execution.
- **The adapter** owns protocol-native request serialization, endpoint/header semantics, stream parsing, normalization and optional provider-native token counting.

The existing `Provider` interface remains the common runtime abstraction for router test doubles and non-registry implementations. Objects returned by `createProvider()` must satisfy `ProviderAdapter` and are wrapped by the contract enforcer.

## 2. Required adapter identity

Every registered factory result must provide:

```ts
interface ProviderAdapter extends Provider {
  readonly contractVersion: 1
  readonly adapterId: string
  readonly protocol: ProviderProtocol
}
```

Runtime validation requires:

- `id === adapterId === registered descriptor.id`;
- `contractVersion === 1`;
- `protocol === registered descriptor.protocol`;
- `model === resolved ProviderConfig.model`;
- `stream(messages, tools, signal)` exists;
- optional `countTokens` is a function when present;
- optional `config.model` matches the resolved model.

A vendor or gateway name is never inferred to be a protocol. Unknown explicit adapter IDs fail with `UnsupportedProviderAdapterError`; malformed adapter instances fail with `ProviderAdapterContractError` (`PROVIDER_ADAPTER_CONTRACT`). Neither failure is a transient network error.

## 3. Normalized stream event contract

Adapters may parse different native payloads but emit the existing TermAgent `StreamEvent` union only:

| Event | Required normalized fields | Meaning |
|---|---|---|
| `text` | `delta: string` | User-visible model text |
| `reasoning` | `delta: string` | Explicit provider-supplied reasoning only |
| `usage` | `usage.inputTokens` and `usage.outputTokens` | Normalized provider usage |
| `tool_call` | function call with non-empty ID/name and string arguments | Model tool request |
| `tool_result` | normalized function call and string output | Provider-executed tool result, where applicable |
| `done` | optional string `finishReason` | Successful terminal completion |

Usage token values must be non-negative safe integers. Optional token detail fields and modality counts follow the same numeric requirement. Adapter-specific unknown metadata can remain under the existing `providerMetadata` field; it must not change the normalized event discriminant or required fields.

### Terminal invariant

A successful stream must emit exactly one `done` event, and that event must be the final event. The adapter's iterator must complete immediately after yielding `done`.

A clean transport EOF without `done` is an incomplete provider response, not a successful answer. Events after `done`, malformed events, invalid usage, or missing terminal events raise `ProviderAdapterContractError`. OpenAI Chat Completions must observe its native `[DONE]` frame; Anthropic Messages must observe a terminal `message_delta.stop_reason`; Gemini Native must observe a candidate `finishReason`.

This prevents an incomplete stream from being treated as a completed Agent turn. It also prevents duplicate terminal delivery when a provider sends both a finish-reason chunk and a later protocol terminator.

## 4. Token-counting contract

`countTokens(messages, tools, signal)` is optional:

- Return `{ inputTokens, source }` only for a successful provider-native count.
- Return `undefined` when the endpoint or selected provider route does not support native counting, or when the implementation deliberately falls back to local estimation for a non-auth availability condition.
- Propagate authentication/authorization failures (notably HTTP 401/403); do not convert them into `undefined`.
- `inputTokens` must be a non-negative safe integer and `source` a non-empty string.
- Honor the supplied `AbortSignal`.

Native counting is preflight metadata, not a substitute for the Agent's canonical request accounting or provider usage emitted from the completed generation.

## 5. Cancellation and transport failure

Every request receives the caller's `AbortSignal`. Adapters must pass it to `fetch` and their stream reader, stop consuming when aborted, and release/cancel the response body reader. Cancellation is not retried by the Agent retry policy.

HTTP failures should preserve the existing `ProviderHttpError` surface: HTTP status, response headers, response body and parsed `Retry-After` duration. The adapter does not implement general retry/fallback policy. The existing OpenAI-compatible adapter may make its narrowly scoped one-time retry when a gateway explicitly rejects the optional `stream_options.include_usage` extension; the common Agent/provider retry policy still governs general retries and fallback.

An adapter must not include API keys, bearer tokens, credential references, or full request headers in its error message or normalized events. Do not serialize credential material into provider metadata or usage records.

## 6. Protocol implementation rules

Protocol-specific behavior stays in the selected adapter:

- request URL and method;
- auth header/query convention;
- request body and model-specific wire fields;
- SSE framing and fragmented byte handling;
- native text/reasoning/tool-call/tool-result parsing;
- tool-call ID stability and partial-argument accumulation;
- native usage/cache/reasoning/modality normalization;
- terminal marker recognition;
- optional native token-count endpoint.

Do not add a protocol-specific exception to `Agent`, `ProviderRouter`, `SessionStore`, or Web View. When a new wire format is needed, register a new adapter and give it its own conformance fixtures.

## 7. Conformance harness expectations

Every factory-created adapter should be tested through `createProvider()` so tests cover registry selection and runtime contract wrapping, not only its class constructor. The deterministic harness should verify:

1. identity, protocol and contract version;
2. request URL, method, headers and provider-native body;
3. fragmented UTF-8/SSE frames and normal event ordering;
4. text and reasoning separation;
5. tool-call IDs and incremental argument assembly;
6. usage/cache/reasoning/modality mapping;
7. one terminal event and incomplete-stream rejection;
8. cancellation and reader cleanup;
9. HTTP 401/403 fail-fast and preservation of retry metadata;
10. optional native count behavior and invalid result rejection;
11. malformed event, missing terminal event and event-after-terminal rejection;
12. compatibility with Agent retry and fallback ownership.

Live provider recordings may supplement these tests, but deterministic fixtures must remain runnable offline. Recorded requests must redact authorization headers, query credentials and secret-bearing body fields. Never record real user prompts or credentials in a repository fixture.

## 8. Current v1 adapters

| Adapter ID | Protocol ID | Wire implementation |
|---|---|---|
| `openai-compatible` | `openai-chat-completions` | OpenAI Chat Completions-compatible SSE |
| `anthropic` | `anthropic-messages` | Anthropic Messages SSE |
| `gemini` | `gemini-native` | Gemini `streamGenerateContent` SSE |

These three implementations now declare `contractVersion: 1` and are covered by the Phase 14J-B conformance suite. This does not imply support for OpenAI Responses, Azure OpenAI, Bedrock, Vertex, or any other protocol family.
