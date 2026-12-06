# Phase 14J-D13 — Azure OpenAI Microsoft Entra cloud identity

**Date:** 2026-11-21  
**Status:** Host implementation, Phase 14J regression suite, repository inventory, source archive and fresh-extraction verification complete. Real Azure account/resource validation and physical Termux/browser testing are pending.

## Scope

D13 adds one deliberately narrow cloud-identity strategy: Microsoft Entra ID through an already signed-in Azure CLI (`az login`) for the trusted Azure OpenAI provider descriptor. It does not claim general cloud identity support for AWS or Google Cloud.

The Azure descriptor uses TermAgent's existing `openai-compatible` adapter and Chat Completions protocol. The profile's base URL must be an HTTPS Azure OpenAI resource endpoint in the current API v1 shape:

`https://<resource>.openai.azure.com/openai/v1`

The adapter appends `/chat/completions` and sends the configured Azure deployment name as the request's `model`. Microsoft documents the v1 endpoint and deployment-name behavior in the [Azure OpenAI API v1 endpoint documentation](https://learn.microsoft.com/en-us/azure/ai-studio/ai-services/concepts/endpoints) and the [Azure OpenAI REST reference](https://learn.microsoft.com/en-us/azure/foundry/openai/latest).

## Authentication lifecycle

- The profile stores `authMethod: "cloud-identity"` only. It does not store an access token, API key, credential reference, environment-variable name or serialized resolver.
- Saving or activating the profile verifies the current Azure CLI identity. The runtime obtains a token with fixed argv: `az account get-access-token --scope https://cognitiveservices.azure.com/.default --output json`.
- `spawn()` is called with `shell: false`, ignored stdin/stderr, a detached POSIX process group, a 10-second timeout and a 16 KiB stdout limit. The output is strict UTF-8 JSON; token and expiry fields are validated, and diagnostic messages never include stdout.
- Each provider instance caches the access token in memory only. A refresh starts when less than five minutes remain. Concurrent requests share one in-flight refresh.
- Each waiting request may cancel independently. Cancelling one waiter does not stop a refresh needed by another; cancelling the final waiter aborts and terminates the CLI process group (POSIX) or child process (Windows).
- Provider execution uses `Authorization: Bearer <token>`. Azure API-key mode remains separate and uses the Azure `api-key` header, not the generic bearer-key convention.
- Cloud-identity profiles cannot carry API-key values, API-key environment variables or credential-store references. No raw token appears in profile JSON, descriptor catalog projections, task state, logs or browser data.

## Interfaces

- Provider profile creation/editing exposes **Microsoft Entra ID (Azure CLI)** only because the Azure descriptor explicitly declares the strategy.
- Terminal `/connect` and `/provider connect` accept `cloud-identity`; the flow validates the existing CLI identity and does not start an OAuth/device-code attempt.
- Web View profile form exposes the same descriptor-declared method and instructs the user to run `az login` first.
- The provider adapter and provider-native `/models` discovery reuse the same runtime-only token resolver.

## Upstream adaptation

D13 adapts OpenCode's Azure identity pattern, especially its fixed `az account get-access-token` invocation, scope-specific short-lived token cache, five-minute refresh margin, separate Entra bearer/API-key behavior and resource validation. It does not import OpenCode's Effect process layer, provider/plugin lifecycle, shared cache or SDK packages. Instead it reuses TermAgent's existing provider descriptor, profile manager, adapter, `AbortSignal`, process-group helpers, TUI and Web View.

OpenClaude's descriptor model distinguishes `api-key`, `oauth`, `adc`, `token` and `none`; its inspected Bedrock and Vertex gateway descriptors use `adc` together with dedicated `bedrock` and `vertex` transports. That is evidence against treating AWS/GCP ambient identity as a generic API key or reusing Azure's bearer flow for those providers.

See `docs/research/PHASE14J-D13-OPENCODE-OPENCLAUDE-AZURE-CLOUD-IDENTITY-ADAPTATION.md` for exact files and design decisions.

## Deliberate exclusions

- AWS Bedrock SigV4/default credential chain and bearer-token mode.
- Google Vertex Application Default Credentials (ADC), project/location resolution and Vertex-native request authentication.
- Azure deployment inventory/management-plane discovery; D10/D12 catalogue and D10/D11 provider model listing remain separate.
- Generic arbitrary executable identity commands, custom auth headers, user-defined token commands or user-supplied OAuth scopes.
- Token persistence or a second cloud credential store.

These mechanisms require distinct provider-native request/auth implementations and must be delivered as separate provider-specific increments.

## Verification and limitations

D13 focused tests cover descriptor projection, fixed argv, token parsing/expiry, cache/single-flight, response/timeout bounds, caller cancellation and process cleanup, concurrent waiter cancellation, Bearer versus Azure `api-key` headers, Azure v1 routing, provider model discovery, credential/profile non-persistence, endpoint validation and CLI connect integration.

The tests use a fake `az` executable and mocked provider HTTP responses. They prove TermAgent's process, routing and persistence behavior; they do not prove the user's Azure account has the required RBAC role, that a particular resource has the selected deployment, or that live Azure networking succeeds. Real Azure and physical Termux validation remain pending.

## Final host verification

- D13 focused suite: 14/14 passed.
- Complete Phase 14J D1-D13 suite: 171/171 assertions passed across 156 top-level/nested tests.
- Full repository inventory: 1,011/1,014 passed across 121 test files. The three failures are the previously documented 14E.1 permission-shutdown timeout, 14F.6 initial live-activity fixture fetch failure and 14I multi-client SSE termination; all three were reproduced individually.
- TypeScript build, `scripts/verify-dist.mjs`, CLI version `1.18.0`, Web View JavaScript syntax checks and `npm pack --dry-run` passed (357 package files).
- The final D13 ZIP passed integrity and SHA-256 checks and was tested from a fresh extraction. The extracted tree rebuilt, verified distribution output, reported version `1.18.0`, passed the full Phase 14J suite and passed package dry-run.
- Archive contains 1,052 entries including all 340 `dist/` entries and `src/release/targets.mjs`; top-level generated `release/`, `node_modules/` and project-root `RESUME.md` are excluded.

The three repository-wide failures are treated as existing baseline failures, not as D13 regressions. Real Azure credentials/resource RBAC, live Azure requests and physical Android/Termux browser behavior were not exercised.
