# Phase 14J-D14 — Amazon Bedrock ConverseStream and AWS cloud identity

## Status

**Host implementation complete for the D14 Bedrock capability set.** Live AWS account/IAM invocation, provider-specific regional availability and physical Termux/Android validation remain pending. Google Vertex ADC/native transport is explicitly the next independent provider increment and is not part of D14.

## Provider and authentication boundary

D14 adds Amazon Bedrock as a dedicated `amazon-bedrock` / `bedrock-converse` adapter. Bedrock is not routed through the OpenAI-compatible adapter. Supported authentication modes remain distinct:

- **Bedrock API key:** `Authorization: Bearer …`.
- **Bedrock bearer environment:** `AWS_BEARER_TOKEN_BEDROCK`.
- **AWS cloud identity:** short-lived credentials resolved through the fixed AWS CLI v2 command `aws configure export-credentials --format process`, then used to sign the exact request bytes with AWS SigV4 service `bedrock` and the endpoint region.

The AWS profile picker enumerates names using `aws configure list-profiles`. Enumeration does not resolve profiles, execute `credential_process`, refresh SSO, or contact AWS. The user selects the default credential chain or a listed named profile. The selected profile name is validated and persisted as non-secret metadata; the selected profile is supplied to the AWS CLI only when resolving credentials for a request or verifying the provider connection.

Access-key IDs, secret keys and session tokens are not persisted in provider profiles, TermAgent config, credential-account storage, logs, or browser metadata. Cloud identity cannot be combined with API-key/environment/credential-store material and never falls back to an ambient Bedrock bearer token.

## Converse request and streaming support

`src/providers/bedrock.ts` owns the protocol-specific request lowering, streaming parser, event framing, regional endpoint validation and authentication. It supports:

- System/user/assistant/tool messages and tool definitions/results.
- Converse inference configuration, tool choice, stop sequences, guardrails, request metadata, service tier and additional model request fields.
- Streamed text, reasoning, tool calls, usage and finish reasons.
- AWS EventStream frame validation, CRC checks, fragmented input, error/exception frames and incomplete-stream rejection when `messageStop` is absent.
- Bedrock Claude reasoning deltas with content-block indices, signatures and redacted payloads. The Agent persists ordered reasoning parts; the adapter replays signed/redacted blocks rather than collapsing them into one unsigned text field.
- Claude reasoning/thinking request options selected by model family: adaptive thinking and effort configuration for supported recent families; budget-based enabled thinking for earlier compatible models. Explicit caller-supplied additional request fields take precedence.

## Multimodal input

Bedrock images and documents are represented in the existing canonical `ChatMessage` contract and passed through the existing client, authenticated daemon prompt route and Agent. The Web View composer supports multiple image/document attachments and shows their names in the transcript. Media becomes durable session history so later turns can replay the same user input.

Supported image MIME types: PNG, JPEG, GIF and WebP.

Supported document MIME types: PDF, CSV, DOC, DOCX, XLS, XLSX, HTML, plain text and Markdown.

Validation runs before media is persisted: canonical base64, supported MIME type, safe filename, 3.75 MB maximum per image, five documents at up to 4.5 MB each, and an 8 MiB maximum combined decoded size. The request builder enforces Bedrock's 20-image and five-document limits and ensures document-bearing user messages also include text content. The prompt HTTP body is bounded to 12 MiB. Media attachments are accepted only by the Bedrock adapter; other providers return an explicit unsupported-provider error rather than silently dropping content. Attachments are not queueable while another run is active; the Web View keeps them in the composer and asks the user to send after the active run finishes.

**Historical boundary, superseded by D19/D20:** this statement records the D14 implementation at that time. D19 added native image/document lowering in the Anthropic, Gemini/Vertex and OpenAI Chat Completions adapters. D20 removed the Bedrock-only Agent admission guard and made admission plus immutable fallback routing depend on registered adapter capabilities and explicit model vision denial. See `docs/phases/PHASE14J-D19-PROVIDER-PARITY-AUDIT.md` and `docs/phases/PHASE14J-D20-FORMAL-ACCEPTANCE-AUDIT.md`.

The local context estimator reserves bounded media placeholders. Near the context limit, the existing Agent count path can request an authoritative Bedrock token count when AWS cloud identity is available.

## Native token counting

`AmazonBedrockProvider.countTokens()` calls the Bedrock Runtime `CountTokens` operation with a Converse-shaped request, signed by SigV4. It sends the model ID, messages, system blocks, tool configuration and supported additional model request fields. A valid `inputTokens` response is returned through TermAgent's existing provider token-count contract. For unsupported model/region responses (HTTP 404/405), the adapter returns `undefined` so the existing conservative local estimator remains authoritative. Authentication/authorization and other provider failures are not silently treated as local counts.

## Model and inference-profile discovery

The adapter uses the regional Bedrock control plane, separately from the Bedrock Runtime endpoint, to discover:

- Foundation model summaries.
- System-defined inference-profile summaries.
- Application inference-profile summaries followed by `GetInferenceProfile` detail inspection.

Requests use SigV4 and bounded JSON responses, bounded pagination, repeat-token detection, abort propagation and limited concurrency for application-profile detail calls. Results expose model/profile IDs, labels, provider/family, capabilities, status, descriptions, resource ARNs and backing model IDs through the existing typed `ProviderDiscoveredModel` projection. Discovery is available only with AWS cloud identity; a Bedrock bearer API key authorizes invocation but is not treated as a control-plane AWS identity. Discovery never changes the selected model or provider profile.

The daemon model-discovery cache identity includes the selected AWS profile name so inventory from one AWS account/profile cannot be reused for another named profile sharing the same endpoint.

## Prompt caching

Converse explicit caching is gated by an exact model-ID allowlist based on AWS's published Bedrock Converse cache matrix. The model-ID normalization handles regional prefixes but does not use broad prefix matching: this prevents unsupported model variants such as `claude-fable-5-2` from inheriting the capability of `claude-fable-5`.

The request builder observes the model-specific checkpoint locations and TTL restrictions, including the four-checkpoint request budget, Claude tool-definition caching, Nova's restriction against tool-definition caching, and Nova's five-minute-only cache lifetime. If requested TTLs conflict with AWS ordering constraints, the builder applies the shorter lifetime consistently rather than producing an invalid mixed-order request. Unsupported models receive no explicit cache points.

## Upstream research and adaptation

Reviewed the supplied OpenClaude archive:

- `src/integrations/gateways/bedrock.ts` declares a dedicated Bedrock transport and ADC auth mode.
- `src/utils/model/bedrock.ts` contains Bedrock model/inference-profile inventory and keeps API-key bearer authentication separate from ambient AWS credentials.

Reviewed OpenCode `anomalyco/opencode` at commit `889ab114b6f36762fd55435026f3effa5e21b0fe`:

- `packages/ai/src/providers/amazon-bedrock.ts`
- `packages/ai/src/protocols/bedrock-converse.ts`
- `packages/ai/src/protocols/bedrock-event-stream.ts`
- `packages/ai/src/protocols/utils/bedrock-auth.ts`
- `packages/ai/src/protocols/utils/bedrock-media.ts`
- `packages/ai/src/protocols/utils/bedrock-cache.ts`
- `packages/ai/src/protocols/utils/claude-model.ts`
- `packages/core/src/plugin/provider/amazon-bedrock.ts`

The implementation adapts those protocol, media, cache, authentication and profile-discovery boundaries to TermAgent's existing provider descriptor/adapter/route, session, daemon, typed client, TUI connect and Web View composer. It does not copy another runtime or add an AWS SDK/npm dependency. SigV4 uses Node's built-in crypto and AWS CLI v2 remains the credential-chain boundary.

AWS references used for request shape and capability gates:

- [Bedrock Converse API](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Converse.html)
- [Bedrock ConverseStream API](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_ConverseStream.html)
- [Bedrock CountTokens API](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_CountTokens.html)
- [Bedrock ListFoundationModels API](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_ListFoundationModels.html)
- [Bedrock ListInferenceProfiles API](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_ListInferenceProfiles.html)
- [Bedrock GetInferenceProfile API](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_GetInferenceProfile.html)
- [Bedrock prompt caching](https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html)

## Security and resource bounds

- AWS executable and argv are fixed; shell execution is disabled.
- AWS profile listing is a names-only operation and does not execute profile credential helpers.
- CLI profile listing has a deadline, bounded stdout, strict UTF-8 parsing, deduplication and bounded output count.
- Credential resolution has a deadline and bounded stdout; credentials are parsed/validated and held only in memory for signing.
- Control-plane response JSON is bounded; requests reject redirects and propagate cancellation.
- Prompt attachments are validated and bounded before durable session persistence.
- Provider profile metadata exposes the selected profile name but never its resolved secrets or temporary credentials.

## Verification

The D14 focused suite now covers original ConverseStream, EventStream, bearer/SigV4 and credential lifecycle behavior plus:

- Image/document validation and Converse block lowering.
- Multi-part signed/redacted reasoning history replay and actual AWS event shape.
- Exact prompt-cache model allowlisting from the current AWS matrix (including Claude Fable/Mythos 5.2), cacheable message/tool locations and valid mixed TTL ordering.
- SigV4 CountTokens request/response and unsupported-operation fallback.
- Foundation model, system inference-profile and inspected application inference-profile discovery using the Bedrock REST control-plane query parameters.
- AWS profile enumeration without credential resolution and provider-connect named-profile selection.
- Selected named profile persistence and use during credential resolution.

Deterministic mocked tests establish request construction, local credential-process behavior and adapter integration; they do not prove access to a live AWS account, region, model, IAM policy or physical Termux environment. Those remain external validation gates, as does actual browser rendering on Android.


## Capability completion and final host verification (2026-11-22)

The first D14 archive shipped the native ConverseStream and AWS identity boundary. The follow-up capability increment completes the remaining D14 scope identified in the original handover: validated image/document input, signed/redacted reasoning-history replay, native CountTokens, foundation-model and inference-profile discovery, exact model-aware prompt-caching behavior, model-family reasoning controls, and AWS named-profile enumeration/selection. These additions use the existing provider adapter, session, Agent, authenticated daemon API, typed client, TUI and Web View composer; no second provider runtime or npm dependency was introduced. Google Vertex ADC/native transport remains the next independent increment.

Final host verification after the AWS-spec corrections: focused Bedrock suite **24/24**; complete Phase 14J D1–D14 suite **195/195** across 180 top-level tests; adjacent Agent/provider/native-token-count/context-budget/session-replay/HTTP-SDK regressions **46/46**. `npm run build`, `scripts/verify-dist.mjs`, CLI version `1.18.0`, all Web View JavaScript syntax checks and `npm pack --dry-run` pass (363 package files). Fresh-extraction rebuild and ZIP checks are recorded in `PROGRESS.md` after the final source package is produced.

Live AWS account/IAM/model invocation, provider-specific region access, physical Termux/Android execution and rendered Android Web View testing remain unverified.
