# Phase 14J-D14 — OpenCode/OpenClaude Amazon Bedrock adaptation research

**Research date:** 2026-11-21  
**Target:** TermAgent 1.18.0 / Phase 14J-D14  
**Decision:** implement Bedrock as a distinct native ConverseStream adapter with provider-specific AWS CLI credential resolution and SigV4. Do not reuse the OpenAI-compatible adapter.

## OpenClaude source review

Source archive: supplied `openclaude-main.zip`.

### `src/integrations/gateways/bedrock.ts`

OpenClaude's gateway descriptor declares:

- `id: 'bedrock'` and AWS Bedrock label;
- setup requiring auth with `authMode: 'adc'`;
- `transportConfig.kind: 'bedrock'` rather than an OpenAI shim;
- model-routing metadata and a dedicated static model catalog.

Its source comment explicitly warns that Bedrock relies on ambient AWS credentials and a separate runtime path, and should not be collapsed into generic OpenAI-compatible routing. This confirms the protocol boundary used in TermAgent.

### `src/utils/model/bedrock.ts`

OpenClaude creates separate Bedrock control-plane and runtime clients, obtains region from AWS environment/default configuration, optionally honors a Bedrock endpoint override and proxy settings, and only resolves AWS credentials when the bearer API-key environment variable is absent. It copies access key, secret key and session token into the AWS client credential object. The surrounding module also performs inference-profile/model inventory and ARN normalization, which are outside D14's first native transport increment.

## OpenCode source review

Repository: `anomalyco/opencode`, current `dev` branch at research time.

### `packages/core/src/plugin/provider/amazon-bedrock.ts`

The provider plugin exposes three distinct methods: Bedrock bearer environment auth (`AWS_BEARER_TOKEN_BEDROCK`), explicit Bedrock API-key auth, and an AWS profile external auth method. It discovers profile names from shared config/credentials files without resolving each profile during setup. The source comment explains that resolving profiles could execute credential helpers or contact AWS. It also uses ambient AWS chain indicators to enable the provider and provides a default region.

**TermAgent adaptation:** use a provider descriptor with distinct `api-key`, `environment` and `cloud-identity` choices. Do not eagerly resolve credentials while listing descriptors. TermAgent doesn't currently have a reusable profile-picker UI for AWS config; the CLI inherits `AWS_PROFILE`, and the provider runtime accepts a trusted `extra.awsProfile` override.

### `packages/ai/src/providers/amazon-bedrock.ts`

The OpenCode provider facade separates `auth: 'bearer' | 'sigv4'`, endpoint/region/profile and credentials. Bearer auth takes precedence only when configured; explicitly selected SigV4 suppresses bearer fallback. It delegates the request protocol to Bedrock Converse rather than treating the model as a Chat Completions endpoint.

**TermAgent adaptation:** cloud-identity mode always resolves AWS credentials and SigV4-signs. It does not fall back to `AWS_BEARER_TOKEN_BEDROCK`; bearer auth is available only through API-key or environment profile modes.

### `packages/ai/src/protocols/bedrock-converse.ts`

The protocol lowers system, user, assistant and tool messages into the Bedrock Converse data model; encodes tool specifications and tool results; maps text/reasoning/tool-use deltas, finish reasons and usage metadata; and retains provider-specific reasoning/cache options. This is a proper provider protocol layer, not an endpoint suffix change.

**TermAgent adaptation:** lower existing `ChatMessage` and `ToolRegistry` schemas to the Converse body, collect incremental tool-use input per content-block index, and emit TermAgent's existing `text`, `reasoning`, `tool_call`, `usage` and `done` events. At the first transport-only D14 checkpoint, model-specific reasoning controls and cache semantics were deferred; the 2026-11-22 capability-completion continuation below implements the supported model-family options and exact cache capability/TTL rules.

### `packages/ai/src/protocols/bedrock-event-stream.ts`

The upstream decoder consumes AWS EventStream's binary message format, validates CRC-framed records, decodes header metadata, and reconstructs the event payload for schema parsing. It handles event-type and exception-type headers instead of assuming newline-delimited SSE.

**TermAgent adaptation:** implement the small required EventStream framing/header subset with Node built-ins, strict UTF-8 payload parsing and both CRC checks. The adapter rejects incomplete frames and missing `messageStop`; AWS error/exception headers become thrown provider errors. It intentionally avoids an AWS Smithy dependency.

### `packages/ai/src/protocols/utils/bedrock-auth.ts`

OpenCode's Bedrock auth is a dedicated SigV4 implementation. It signs the request using Bedrock's service name and endpoint region; its default credential chain can resolve static/environment credentials, shared config and SSO, process credentials, web identity and container/instance metadata. The provider facade has separate static-credential and bearer modes.

**TermAgent adaptation:** delegate the AWS credential provider chain to the AWS CLI's fixed `aws configure export-credentials --format process` operation rather than adding `@aws-sdk/credential-providers` or `aws4fetch`. This is consistent with the upstream goal of using the AWS chain without placing secrets in the provider profile. TermAgent signs the resulting exact JSON request using Node's built-in `crypto`.

## Design decision and scope

A first D14 slice that implemented only an OpenAI-compatible endpoint or Bearer token would not constitute AWS IAM support and would reproduce neither upstream transport. The implementation therefore includes native ConverseStream, a constrained EventStream decoder, SigV4 and the API-key bearer option in one bounded increment.

The implementation requires AWS CLI v2 with `configure export-credentials` support. AWS documents this structured `process` output in the v2 command reference; the AWS CLI v1 command reference does not list the subcommand. The implementation avoids bringing in the OpenCode Effect runtime, AI protocol package, Smithy event codec, AWS SDK, `aws4fetch`, or OpenClaude's optional runtime modules. It reuses TermAgent's current adapter registry, provider descriptor contract, profile manager, `ProviderConfig`, abort signal, stream contract and process-group helper. Runtime credential data is transient and is never represented in public descriptor metadata or persisted profile records.

## Initial transport-slice deferrals and current status

The first D14 transport-only archive deliberately deferred the following capabilities. The 2026-11-22 continuation below completed the first four through TermAgent's existing adapter, Agent/session, daemon, client, TUI and Web View paths:

- AWS CLI profile enumeration and named-profile selection: implemented.
- Foundation-model and system/application inference-profile inventory: implemented, including application-profile detail inspection.
- Image/document input with validation and native Converse lowering: implemented.
- Native CountTokens and model-specific reasoning/prompt-cache support: implemented for the documented model capabilities.

Still outside D14: region-prefix inference-profile discovery beyond the implemented regional control-plane listing, model availability/entitlement validation, Google Vertex ADC and its separate native transport, live AWS network/role/IAM acceptance, and physical Android/Termux validation. Google Vertex is the next independent provider increment.

## Primary references

- OpenClaude: supplied `openclaude-main.zip`, `src/integrations/gateways/bedrock.ts` and `src/utils/model/bedrock.ts`.
- OpenCode: `https://github.com/anomalyco/opencode/blob/dev/packages/core/src/plugin/provider/amazon-bedrock.ts`.
- OpenCode: `https://github.com/anomalyco/opencode/blob/dev/packages/ai/src/providers/amazon-bedrock.ts`.
- OpenCode: `https://github.com/anomalyco/opencode/blob/dev/packages/ai/src/protocols/bedrock-converse.ts`.
- OpenCode: `https://github.com/anomalyco/opencode/blob/dev/packages/ai/src/protocols/bedrock-event-stream.ts`.
- OpenCode: `https://github.com/anomalyco/opencode/blob/dev/packages/ai/src/protocols/utils/bedrock-auth.ts`.
- AWS CLI behavior: `aws configure export-credentials --format process` is used as the source of structured temporary credentials; the AWS CLI owns profile/SSO/credential-source resolution.
- AWS CLI v2 reference: https://docs.aws.amazon.com/cli/latest/reference/configure/export-credentials.html.
- AWS CLI v1 reference for config/credentials commands (does not list `export-credentials`): https://docs.aws.amazon.com/cli/v1/userguide/cli-configure-files.html.

## D14 capability-completion continuation (2026-11-22)

The first D14 package intentionally shipped the native transport/auth boundary, but left several protocol capabilities deferred. This follow-up re-opened the supplied OpenClaude archive and inspected OpenCode at pinned commit `889ab114b6f36762fd55435026f3effa5e21b0fe` rather than designing these features from scratch.

Additional OpenCode source read:

- `packages/ai/src/protocols/utils/bedrock-media.ts`: typed Converse image/document blocks, MIME mapping, inline base64 media, unique document labels and explicit failure for unsupported media types.
- `packages/ai/src/protocols/utils/bedrock-cache.ts`: positional cache points, request-wide four-breakpoint budget, model-specific cache availability and TTL constraints.
- `packages/ai/src/protocols/utils/claude-model.ts`: Claude version parsing and model-dependent thinking support.
- The full `bedrock-converse.ts` request-lowering and streaming decoder: signed reasoning blocks, redacted reasoning, cache positions and provider-native event shapes.
- The provider plugin's profile handling: discover profile names without running helpers, then pass the chosen profile into the real credential chain only when the user connects/executes.

Additional OpenClaude source reviewed:

- `src/utils/model/bedrock.ts`: distinct control-plane and runtime clients; foundation-model and inference-profile inventory; inference-profile ARN/model-ID handling.
- `src/integrations/gateways/bedrock.ts`: separate Bedrock transport/auth descriptor contract.

### Adaptation decisions

1. **Media uses the canonical TermAgent session contract.** `ChatMessage` now carries typed image/document attachments and ordered reasoning parts. The authenticated prompt API passes those parts to Agent, where MIME/base64/filename/size checks run before the new user message is durably appended. The Web View uses its existing composer/client/daemon route; it does not upload directly to AWS. The Bedrock adapter lowers the validated attachment data to Converse image/document content blocks.
2. **Reasoning is indexed by Bedrock content block.** Event parsing retains the real `delta.reasoningContent.reasoningText` shape, signature and block index. Agent stores ordered signed/redacted parts, and the adapter rebuilds the exact supported Bedrock reasoning blocks for subsequent turns. This avoids losing provider signatures when multiple reasoning blocks appear.
3. **CountTokens is a native signed operation.** It is a distinct Bedrock Runtime route, not a generic tokenizer. The request lowers the current Converse-shaped input and signs it with the same AWS identity. Unsupported operations return no native count so the existing context estimator continues to work.
4. **Model discovery uses the regional control plane.** Foundation models and both inference-profile types are listed separately; application summaries are enriched by `GetInferenceProfile`. The existing model-discovery cache key includes the named AWS profile because different profiles can resolve to different accounts/entitlements.
5. **Cache support is an exact capability set.** AWS's current Converse prompt-cache table controls the list and model-specific locations/TTLs. Exact matching deliberately rejects prefix lookalikes. Tool-definition cache points apply only where the model family supports that location; tool-result/message cache hints are emitted as message content checkpoints.
6. **AWS profile selection does not eagerly resolve identities.** CLI profile enumeration is a fixed `aws configure list-profiles` invocation, names only. The selected name is validated and persisted as non-secret profile metadata. Credential helpers, SSO and role chains are invoked only when AWS CLI actually resolves credentials for identity verification or request signing.

### AWS reference cross-check

Current AWS references consulted for the implementation:

- Converse / ConverseStream request and response shape.
- CountTokens `input.converse` request shape and `inputTokens` result.
- ListFoundationModels, ListInferenceProfiles and GetInferenceProfile control-plane operations.
- Prompt-caching model allowlist, checkpoint locations, maximum checkpoint count and TTL-order constraints.
- Claude reasoning/thinking request fields and supported model family differences.

The resulting code remains within TermAgent's existing TypeScript provider, session, daemon, SDK, CLI connect and Web View paths. It adds no AWS SDK package and no new provider runtime.

### Follow-up defects discovered and fixed

- The original D14 event test used a simplified reasoning payload and did not expect the provider content-block index. It now exercises the documented `reasoningText` form with a signature and asserts the index is emitted.
- A prefix-based model cache check could opt an unsupported version into caching. Model cache eligibility is now exact after regional-prefix normalization, with a negative regression for `claude-fable-5-2`.
- Tool-result cache hints previously influenced TTL selection but were not emitted. They are now lowered after the `toolResult` block, preserving Bedrock's positional checkpoint semantics.
- The daemon's provider-native model-discovery cache identity now includes `awsProfile`, preventing one selected AWS account's model/profile inventory from being reused for another.

The focused D14 tests include mocked protocol/control-plane fixtures and local fake AWS executables. They prove request/adapter construction, not real account authorization or live regional/model availability.
