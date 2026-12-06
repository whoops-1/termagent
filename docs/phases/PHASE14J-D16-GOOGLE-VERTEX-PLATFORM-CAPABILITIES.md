# Phase 14J-D16 — Google Vertex platform capabilities

**Host implementation status: complete for the declared D16 scope.** Live Google Cloud project/IAM invocation, billing/quota, model availability and physical Termux/Android acceptance remain external validation items.

## Scope

D16 closes the limitations left by D15. It does not replace D15's ADC flow or Gemini/Anthropic native publisher adapters. The added implementation lives in `src/providers/google-vertex-platform.ts` and is wired through the existing authenticated daemon, typed SDK, TUI model discovery and Web View.

## Model Garden publisher discovery

The Gemini and Anthropic Vertex provider descriptors now discover models from the corresponding Model Garden publisher catalogue using `v1beta1` and the `FULL` view. Discovery is bounded to ten pages of 100 items, detects pagination cursor cycles, rejects entries outside the selected publisher and de-duplicates by callable model ID. Version IDs, launch stage, version state, description and a normalized allowlist of Model Garden action names are preserved as descriptive metadata. The callable inference ID is taken from `PublisherModel.name`; it is not synthesized by appending `versionId`. Discovery never changes the profile's selected model, nor does it imply the current project/location can invoke the returned model.

The `/models discover` TUI output and Web View provider model list display the new metadata and report the `google-vertex-publisher` discovery method.

## Embeddings

The platform client supports two Vertex request families:

- Text embedding models use the publisher `:predict` API with batched text instances.
- `gemini-embedding-2` uses `:embedContent` and supports one text input plus optional inline image, PDF, video or audio content.

Inputs are validated for MIME type, canonical base64, per-file and aggregate byte limits, modality counts, text count, task type and requested output dimensions. Responses must contain the expected number of finite vectors within the supported dimension cap. Statistics are normalized when returned by the API.

## Imagen image generation

Imagen uses the Google publisher `:predict` API. TermAgent validates the prompt, model family, sample count, ratio, seed, watermark/prompt-enhancement booleans, person-generation and safety-setting enums. Response size is bounded separately from normal JSON responses. PNG/JPEG/WebP bytes must match their declared MIME signature. Generated files are saved beneath `.termagent/generated/vertex/` with owner-only directory/file permissions. JSON returns only relative path, MIME type and byte count (plus enhanced prompt when present); image bytes are fetched through an authenticated route that validates the filename, workspace path and symlink state.

The Web View includes embedding and Imagen forms, media upload, output vector metadata, generated-image previews and the enhanced prompt when supplied.

## Tuned-model and control-plane lifecycle

The project/location-scoped control client supports:

- Endpoint list/get/create/patch/delete.
- Model deployment and undeployment.
- Deployed-model mutation for documented replica/autoscaling/logging fields with a strict field mask.
- Model Registry list/get/delete, including versioned model names (`model@version`).
- Tuning-job list/get/create/cancel/rebase.
- Long-running operation polling (`v1`/`v1beta1`).
- Model Garden publisher-model get, EULA check/accept and publisher-model enablement.
- IAM `getIamPolicy` and `testIamPermissions` inspection.

Tuning-job creation validates base publisher models, dataset URIs, supervised-tuning fields, labels and booleans. Rebase validates that the tuned model/tuning-job/pipeline reference and any artifact destination belong to the configured project/location. Endpoint and deployed-model mutation accepts only documented fields. The increment does not expose IAM policy writes or arbitrary project-wide resource paths.

All operations use the existing ADC resolver, `x-goog-user-project`, a request timeout, bounded response size, redirect rejection and no-store fetch behavior. Profile metadata and route identity retain project/location, but never the ADC token. Read operations require `provider:read`; mutations and image/embedding generation require `provider:manage`.

## Architecture and security

No new Google SDK, provider runtime, cloud-auth framework or npm dependency was added. Gemini and Anthropic chat continue through the D15 adapters. The platform API is a separate domain client and is not implemented inside either message protocol. All resource names are validated against the profile's project/location, control payloads use explicit field allowlists, catalog pagination is bounded, generated file reads are workspace and symlink constrained, and image base64 is not sent back in API JSON.

## Upstream research

The implementation was adapted from the supplied OpenClaude Vertex integration and OpenCode's `google-vertex-shared.ts`, `google-vertex.ts`, `google-vertex-messages.ts`, Gemini protocol and provider plugin. Current Google API shapes were checked against the Model Garden PublisherModel, Gemini Embedding 2, Imagen, EndpointService, TuningJobs, EULA and IAM REST references. See `docs/research/PHASE14J-D16-OPENCODE-OPENCLAUDE-GOOGLE-VERTEX-PLATFORM-ADAPTATION.md`.

## Verification

The D16 focused test file is `tests/phase14j-d16-google-vertex-platform.test.mjs`. It covers publisher pagination/metadata and cursor-cycle handling, text/multimodal embeddings, vector validation, Imagen bytes/response limits, endpoint/model/tuning/operation/EULA/IAM routes, deployed-model mutation/rebase, resource validation and authenticated HTTP integration including workspace image retrieval and ADC-token non-persistence.

Verification on the working source: focused D16 tests **10/10**; D1–D16 provider/authentication tests **177/177**; complete Phase 14J family **220/220**. All 124 repository test files were exercised in bounded batches: **1,059/1,063 passed**, zero skips. The four unrelated failures are the pre-existing 14D CSS-prefix assertion, 14E.1 permission-shutdown timeout, 14F.6 external fixture fetch and 14I multi-client Undici stream termination. No D16 or Phase 14J tests failed. Build, distribution, Web View syntax, package dry-run and clean-extraction results are recorded in the final D16 progress entry.

## External validation still required

- Authenticate a real Google Cloud ADC principal and confirm `serviceusage.services.use` on the quota project.
- Verify relevant Vertex AI roles, publisher EULA acceptance, Model Garden enablement, model availability and regional endpoint support.
- Exercise embeddings, Imagen, endpoint deployment/scaling and tuning lifecycle against an actual billable project, confirming costs and long-running operation outcomes.
- Verify Google Cloud CLI installation and file access in the target Termux/proot environment.
