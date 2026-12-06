# Phase 14J-D15 — OpenCode/OpenClaude Google Vertex adaptation research

## Research boundary

This increment was designed from the supplied OpenClaude source archive and the OpenCode provider implementation at revision `d3abc6706c7fea44ec8c4c3921f685af87a6a771`. The goal was to understand their actual transport and authentication boundaries before adapting them to TermAgent's existing provider registry, adapters, daemon and profile lifecycle.

## OpenClaude findings

The supplied OpenClaude tree contains separate Vertex integrations rather than one catch-all provider transport:

- `src/integrations/gateways/vertex.ts` defines the Vertex integration/identity mode separately from the provider protocol.
- `src/services/api/vertexClient.ts` implements Claude on Vertex using the Anthropic publisher `rawPredict` and `streamRawPredict` methods. It constructs project/location publisher-model paths, adds the Vertex Anthropic version value and uses Google bearer auth.
- `src/services/api/geminiVertexClient.ts` implements Gemini on Vertex through the Google publisher `generateContent`/streaming generation API and Google bearer auth.
- The advanced setup documentation describes local ADC setup through `gcloud auth application-default login` and the Google credential environment integration.

The key adaptation is to retain distinct Gemini and Claude wire protocols. Their request envelopes, headers, stream events and token-counting APIs are not interchangeable.

## OpenCode findings

The inspected OpenCode revision contains:

- `packages/ai/src/providers/google-vertex-shared.ts`: a common Google Vertex project/location/host resolver, cloud-platform scope, ADC token source, explicit access-token option, and shared OAuth route configuration.
- `packages/ai/src/providers/google-vertex.ts`: Google Vertex's Gemini provider using the existing Gemini protocol, publisher model path selection, tuned endpoint support, and related media/embedding paths.
- `packages/ai/src/providers/google-vertex-messages.ts`: Anthropic Messages on Vertex using `streamRawPredict`, `anthropic_version: vertex-2023-10-16`, and the Anthropic version header.
- `packages/core/src/plugin/provider/google-vertex.ts`: a provider integration that resolves project and location, reads local gcloud configuration for suggestions without resolving credentials during listing, and exposes a Google ADC connection method.
- `packages/ai/test/provider/google-vertex.test.ts` and `packages/core/test/plugin/provider-google-vertex.test.ts`: coverage for project/location precedence, host routing, ADC behavior and provider settings.
- `packages/ai/src/protocols/gemini.ts`: the existing protocol lowers signed reasoning/tool-call metadata and supports replay of Gemini thought signatures; D15 extends TermAgent's canonical tool-call metadata path and replay lowering for the Vertex Gemini route, including the unsigned-first-call validator sentinel and Gemini model-family function-call ID behavior.

OpenCode uses `google-auth-library` and lazily loads `GoogleAuth`. TermAgent deliberately did not add that dependency. Its D15 identity resolver uses the installed Google Cloud CLI's fixed `gcloud auth application-default print-access-token` command, a bounded memory-only token cache, and the existing process cancellation utilities. Google documents that this CLI command prints a token for the active ADC and supports the `--scopes` argument. See <https://docs.cloud.google.com/sdk/gcloud/reference/auth/application-default/print-access-token>.

## TermAgent adaptation decisions

| Upstream concept | TermAgent implementation |
|---|---|
| Shared Google ADC identity | Descriptor-declared `google-adc` cloud identity and `createGoogleAdcTokenResolver` |
| Gemini Vertex transport | Existing Gemini adapter with Vertex publisher paths and ADC Bearer auth |
| Anthropic Vertex transport | Existing Anthropic adapter with Vertex `streamRawPredict` and rawPredict CountTokens paths |
| Project/location profile options | Safe profile metadata fields and route identity additions |
| Provider connect UI | Existing standalone/daemon `/connect` and Web View provider profile editor |
| Token refresh | Single-flight CLI token request, in-memory 45-minute cache and abort-aware waiters |
| Discovery | Explicitly unavailable; model IDs are entered by the user because this increment does not add Vertex control-plane discovery |

No upstream runtime framework, provider registry, Google SDK, or npm dependency was copied. Existing TermAgent provider adapters remain authoritative for protocol lowering/parsing/tool handling and the daemon remains authoritative for profile mutations.

## Relevant Google API references

- `gcloud auth application-default print-access-token`: <https://docs.cloud.google.com/sdk/gcloud/reference/auth/application-default/print-access-token>
- Application Default Credentials overview: <https://docs.cloud.google.com/docs/authentication/application-default-credentials>
- Vertex publisher-model REST methods (`streamGenerateContent`, `countTokens`, `rawPredict`, `streamRawPredict`): <https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1/projects.locations.publishers.models>
- Vertex REST resource reference: <https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest>

The current Google CLI reference documents that end-user ADC requests may require `X-Goog-User-Project` and `serviceusage.services.use` permission on the quota project. D15 sends the configured Vertex project as `x-goog-user-project`.

## Explicit non-goals / open items

D15 does not implement Google Vertex model catalog discovery, embeddings, image generation, arbitrary OpenAI-compatible endpoint mapping, Vertex tuned-model lifecycle, control-plane inventory, or a general Google cloud identity provider. The current CLI bridge must be present in the same environment as TermAgent; physical Termux/proot compatibility is not yet verified. Real Google IAM, billing/quota and model availability must be verified separately from deterministic mocked tests.
