# Phase 14J-D16 — OpenCode/OpenClaude and Google Vertex platform adaptation research

## Research boundary

D16 was implemented after D15's Vertex ADC/native publisher transports. The goal was to close the remaining host-side capabilities without replacing the existing TermAgent provider registry, Google ADC identity source, Gemini/Anthropic protocol adapters, daemon API or Web View. Source-level comparison used the supplied OpenClaude archive and OpenCode's Vertex provider implementation; API request shapes and resource operations were checked against current Google Cloud REST/RPC documentation.

## OpenClaude findings

The supplied OpenClaude tree keeps Vertex identity and transport roles distinct:

- `src/integrations/gateways/vertex.ts` describes the Vertex connection and selected project/location.
- `src/services/api/vertexClient.ts` uses Anthropic publisher `rawPredict` / `streamRawPredict` endpoints.
- `src/services/api/geminiVertexClient.ts` uses the Google publisher Gemini API.
- `src/utils/geminiAuth.ts` supplies the ADC credential path.

The useful architectural lesson is that a shared Google identity does not make Gemini and Anthropic request bodies interchangeable. D16 keeps both D15 provider adapters and adds a separate project-control client for platform operations.

## OpenCode findings

The upstream OpenCode tree (provider implementation revision `d3abc6706c7fea44ec8c4c3921f685af87a6a771`, with Gemini thought-signature behavior also inspected at `571619bc1570d417d5a1ba52021cec2445d6dc01`) contains:

- `packages/ai/src/providers/google-vertex-shared.ts`: ADC, Cloud Platform scope, project/location resolution and Vertex host selection.
- `packages/ai/src/providers/google-vertex.ts`: Gemini publisher transport, Vertex endpoint paths and related embedding/image paths.
- `packages/ai/src/providers/google-vertex-messages.ts`: Anthropic Messages on Vertex through `streamRawPredict`.
- `packages/core/src/plugin/provider/google-vertex.ts`: profile integration and project/location configuration.
- `packages/ai/src/protocols/gemini.ts`: `thoughtSignature` preservation and replay for Gemini thinking/function-call responses.

OpenCode uses a Google authentication SDK. TermAgent retains its D15 fixed, shell-free `gcloud auth application-default print-access-token` resolver and uses it for the new domain client. No Google SDK dependency or second provider runtime was introduced. Model catalog, endpoint/tuning lifecycle and IAM calls are kept in a separate `GoogleVertexPlatformClient`, not placed inside the Gemini or Anthropic message parser.

## Google API contracts used

### Model Garden discovery

`GET /v1beta1/publishers/{publisher}/models` supports bounded paging and the `FULL` view. A publisher model has a resource `name`, a descriptive `versionId`, launch-stage/version-state metadata and a structured `supportedActions` object. The resource name's final model ID is used for inference; the version ID is not appended to the callable ID. Supported actions describe Model Garden experiences (for example deployment or tuning flows), not guaranteed chat/image capabilities. See:

- https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1beta1/publishers.models/list
- https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1beta1/publishers.models

TermAgent limits the catalogue scan to ten pages of 100, detects repeated cursors, filters entries to the selected publisher and caps normalized results. The UI explicitly warns that catalogue presence does not prove project, location, billing, EULA or IAM access.

### Embeddings

Classic text embedding models use `:predict` with text `instances`. Gemini Embedding 2 uses `:embedContent` with a single user content object containing text and optional `inlineData` parts. Google's current documentation describes image, PDF, video and audio input; the platform validates MIME type, item counts, total payload size, output vector finiteness and requested dimensions. The TermAgent input cap is intentionally stricter than the service's modality limits to bound request memory and JSON body size.

- https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/embeddings/get-multimodal-embeddings
- https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/embedding-2

### Imagen generation

Imagen uses the publisher prediction method:

`POST /v1/projects/{project}/locations/{location}/publishers/google/models/{imagen-model}:predict`

TermAgent validates the request controls, sample count and response size; validates that returned binary signatures match PNG/JPEG/WebP MIME declarations; writes image files beneath `.termagent/generated/vertex/` with owner-only file permissions; and exposes only metadata through JSON. The actual image bytes are read through a separately authenticated, bounded route.

- https://docs.cloud.google.com/vertex-ai/generative-ai/docs/samples/generativeaionvertexai-imagen-generate-image

### Model Registry, endpoints and tuned models

The platform client implements scoped endpoint list/get/create/patch/delete, model deployment and undeployment, and `mutateDeployedModel` for allowed replica/autoscaling/logging fields with a strict update mask. Model Registry list/get/delete supports versioned names (`model@version`). Tuning jobs support create/list/get/cancel and `rebaseTunedModel`; returned long-running operations can be polled separately. Rebase references and artifact destinations are constrained to the active project/location and safe `gs://` paths.

- https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1/projects.locations.endpoints
- https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1/projects.locations.tuningJobs
- https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1beta1/projects.locations.tuningJobs/rebaseTunedModel

### Model Garden and IAM

The control client reads publisher-model metadata, checks and accepts project EULA status, enables publisher models, reads IAM policies and tests the caller's permissions. It deliberately does not implement `setIamPolicy`; IAM policy mutation is outside this increment. Read operations require `provider:read`; all state-changing operations require `provider:manage`.

- https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1beta1/projects.modelGardenEula/check
- https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest

## TermAgent adaptation

- The existing D15 ADC token resolver remains authoritative. Temporary access tokens are cached in memory only and are never returned by profile/API projections.
- The new `src/providers/google-vertex-platform.ts` domain client owns control-plane request construction, strict resource scoping, timeouts, response limits, payload allowlists and output validation.
- The existing `GeminiProvider` and `AnthropicProvider` supply the runtime profile configuration and publisher identity; the new client does not replace chat generation adapters.
- Authenticated daemon routes expose embeddings, Imagen and control operations through the typed client SDK. Reads require `provider:read`; mutations and generation require `provider:manage`.
- The Web View exposes embeddings, image generation/preview and a control-plane operation form. The TUI model discovery command reports `google-vertex-publisher` as the discovery strategy.
- Generated images are workspace-local files with a restricted authenticated read route; raw base64 image data is not returned to browser JSON.

No new npm runtime dependency is required. The Google Cloud CLI must be installed in the same execution environment as TermAgent (including inside proot when applicable).

## Acceptance boundary

D16 closes the previously deferred host-side feature set: publisher model discovery, text/multimodal embeddings, Imagen generation, tuned-model lifecycle and broader control-plane management. Mocked HTTP/ADC tests verify request construction, validation, scope enforcement, persistence boundaries and file handling. They do not verify live Google IAM roles, accepted EULAs, billing/quota, regional model availability, actual tuning cost, Imagen safety outcome or physical Termux execution. Those remain external acceptance checks.
