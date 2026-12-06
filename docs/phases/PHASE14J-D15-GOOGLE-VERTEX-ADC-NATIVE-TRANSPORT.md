# Phase 14J-D15 — Google Vertex ADC and native publisher transports

> Historical increment report. The limitations below accurately describe D15 at the time; the publisher discovery, embeddings, Imagen, tuned-model lifecycle and control-plane capabilities were subsequently implemented in [Phase 14J-D16](PHASE14J-D16-GOOGLE-VERTEX-PLATFORM-CAPABILITIES.md).

**Host implementation status: complete for the Gemini and Anthropic publisher transport scope.** Live Google Cloud project/IAM/model invocation, regional availability, and physical Termux/Android validation remain external acceptance items. Vertex publisher model discovery is not implemented in this increment.

## Scope and architecture

D15 adds Google Vertex AI as two explicit provider descriptors while retaining TermAgent's existing executable adapters:

- `google-vertex-gemini` selects `gemini` / `gemini-native`.
- `google-vertex-anthropic` selects `anthropic` / `anthropic-messages`.

The descriptors do not create another transport/parser runtime. Gemini continues to use the existing Gemini request lowering, SSE event parser, tool-call mapping, usage normalization and cancellation path. Claude on Vertex continues to use the existing Anthropic Messages request lowering, SSE parser, tool-call handling, usage normalization and cancellation path. Only authentication, the publisher endpoint, and the Vertex-specific request envelope/headers differ.

## Google Application Default Credentials

The `google-adc` provider cloud-identity strategy obtains a short-lived access token using a fixed argument vector:

```sh
gcloud auth application-default print-access-token --scopes https://www.googleapis.com/auth/cloud-platform --quiet
```

The command is launched with `spawn` and `shell: false`; callers cannot supply an executable or arbitrary arguments. The resolver enforces a 12-second default deadline, 16 KiB stdout limit, strict UTF-8/token validation, and bounded token lifetime caching (45 minutes). Concurrent requests share one refresh; each caller can cancel its wait, and the final cancelled waiter terminates the process group where supported. The access token is held only in process memory and is never written to provider profiles, credential-account storage, daemon responses, audit metadata, route snapshots, or Web View state.

The Google Cloud CLI must be available in the same execution environment as TermAgent. Configure ADC there, for example with `gcloud auth application-default login`; the CLI's ADC token command also supports ADC sources configured through `GOOGLE_APPLICATION_CREDENTIALS`. In a proot deployment, install/configure the CLI inside that proot. No npm runtime dependency or Google SDK was added.

## Project, location and endpoint resolution

Project resolution uses the profile value first, then `GOOGLE_VERTEX_PROJECT`, `GOOGLE_CLOUD_PROJECT`, `GCP_PROJECT`, and `GCLOUD_PROJECT`. Location resolution uses the profile value first, then `GOOGLE_VERTEX_LOCATION`, `GOOGLE_CLOUD_LOCATION`, and `VERTEX_LOCATION`, defaulting to `global`.

The project ID and location are non-secret provider-profile metadata and participate in immutable route identity. Project IDs and location values are validated before persistence. Regional host selection is:

- `global` → `aiplatform.googleapis.com`
- `us` / `eu` → `aiplatform.us.rep.googleapis.com` / `aiplatform.eu.rep.googleapis.com`
- a single region such as `us-central1` → `us-central1-aiplatform.googleapis.com`

The request includes `x-goog-user-project` with the selected Vertex project. Google documents that end-user ADC requests may need this quota-project header and the principal may need `serviceusage.services.use` on the project.

## Native requests

### Gemini publisher models

- Streaming generation: `POST /v1/projects/{project}/locations/{location}/publishers/google/models/{model}:streamGenerateContent?alt=sse`
- Token counting: `POST /v1/projects/{project}/locations/{location}/publishers/google/models/{model}:countTokens`
- Tuned endpoint IDs use the `endpoints/{id}` resource path rather than a publisher model path.

The stream uses the existing Gemini SSE decoder and standard Bearer ADC authentication.

### Claude publisher models

- Streaming generation: `POST /v1/projects/{project}/locations/{location}/publishers/anthropic/models/{model}:streamRawPredict`
- Token counting: `POST /v1/projects/{project}/locations/{location}/publishers/anthropic/models/count-tokens:rawPredict`
- Requests use the Vertex Anthropic envelope `anthropic_version: vertex-2023-10-16` and `anthropic-version: 2023-06-01` header, with Bearer ADC authentication.

Both adapters retain their existing tool, streaming, usage, abort, and provider-error behavior. Native CountTokens authorization failures remain visible; unsupported/unavailable counting falls back through the Agent's existing estimation behavior.

## Connect and profile management

The existing provider manager, daemon API, typed SDK, `/connect` terminal flow and Web View provider profile form expose Google ADC. The terminal and Web View collect project and location values. Saving/activating a profile validates the selected ADC identity; it does not store the token. The descriptor only advertises cloud identity, so API-key/environment/credential-store authentication cannot be mixed into these profiles.

Project/location metadata is exposed through the existing safe profile projection and included in immutable provider route identity. Legacy route snapshots without the D15 fields retain their original identity serialization.

## Deliberate limitations

- Vertex publisher model inventory/discovery is not implemented. Enter a model ID that is enabled for the selected project and location; the API returns a clear explanation rather than attempting the public Gemini API's model-list endpoint.
- This increment does not add Vertex embeddings, image generation, OpenAI-compatible Vertex endpoints, tuned-model management, or the wider Vertex control plane.
- It does not implement a JavaScript GoogleAuth library/SDK or add any npm dependency. The supported identity bridge is the installed Google Cloud CLI's ADC token command.
- Live cloud invocation, IAM permission verification, regional model availability and physical Termux/browser acceptance have not been performed by host tests.

## Verification

The focused D15 suite (`tests/phase14j-d15-google-vertex.test.mjs`) passes **15/15**. It covers descriptor registration, project/location/host/path mapping, mocked ADC CLI invocation, token validation/cache/concurrency/cancellation, Gemini and Anthropic streaming and CountTokens requests, signed Gemini reasoning/tool-call replay, cloud-identity/API-key separation, route identity compatibility, profile persistence and terminal connect prompts. A mocked authenticated daemon API test covers profile save/list, project/location validation and token non-persistence. The complete D1–D15 provider/authentication suite passes **167/167**, and the full Phase 14J test family passes **210/210**.

The 123-file repository inventory was run in bounded batches: **1,049/1,053 tests passed**. The four failures are unrelated and pre-existing: `phase14d-webview.test.mjs` (the production CSS is not an exact prefix of the v4 prototype stylesheet; this is already true in the input D14 archive), `phase14e1-permission-resolver.test.mjs` (graceful shutdown with an in-flight permission), `phase14f6-live-activity.test.mjs` (provider-thinking fixture fetch), and `phase14i-live-agent-multiclient.test.mjs` (Undici `terminated`). Provider HTTP calls and ADC CLI interactions are mocked; these tests do not establish live Google Cloud access. The source archive includes `src/`, tests, documentation and compiled `dist/`, preserves `src/release/targets.mjs`, and excludes top-level generated `release/`, `node_modules/` and project-root `RESUME.md`. A fresh extraction rebuilds and passes the D-provider and Phase 14J suites; its 350 compiled `dist/` files are byte-identical to the packaged build.

See also `docs/research/PHASE14J-D15-OPENCODE-OPENCLAUDE-GOOGLE-VERTEX-ADAPTATION.md`.
