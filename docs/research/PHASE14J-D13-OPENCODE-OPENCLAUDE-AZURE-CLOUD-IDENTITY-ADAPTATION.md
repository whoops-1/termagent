# Phase 14J-D13 — OpenCode/OpenClaude cloud-identity adaptation

**Date:** 2026-11-21  
**Target:** Azure OpenAI Microsoft Entra ID through Azure CLI.  
**Result:** Adapted one concrete Azure identity strategy; deliberately did not generalize AWS/GCP ADC into the same implementation.

## OpenCode source inspected

Repository: `anomalyco/opencode`  
Pinned revision: `844a6aa6feeb1a1e56f05af2436eec3ee8582653`

Exact files:

- [`packages/core/src/plugin/provider/azure.ts`](https://github.com/anomalyco/opencode/blob/844a6aa6feeb1a1e56f05af2436eec3ee8582653/packages/core/src/plugin/provider/azure.ts)
- [`packages/core/src/integration.ts`](https://github.com/anomalyco/opencode/blob/844a6aa6feeb1a1e56f05af2436eec3ee8582653/packages/core/src/integration.ts)
- [`packages/core/src/plugin/provider/google-vertex.ts`](https://github.com/anomalyco/opencode/blob/844a6aa6feeb1a1e56f05af2436eec3ee8582653/packages/core/src/plugin/provider/google-vertex.ts)
- [`packages/core/src/plugin/provider/amazon-bedrock.ts`](https://github.com/anomalyco/opencode/blob/844a6aa6feeb1a1e56f05af2436eec3ee8582653/packages/core/src/plugin/provider/amazon-bedrock.ts)
- [`packages/ai/src/providers/amazon-bedrock.ts`](https://github.com/anomalyco/opencode/blob/844a6aa6feeb1a1e56f05af2436eec3ee8582653/packages/ai/src/providers/amazon-bedrock.ts)

### Azure findings

OpenCode's Azure integration registers API-key/environment methods separately from its Microsoft Entra external method. When Azure CLI is available, the external method obtains access tokens through the fixed command `az account get-access-token --scope <scope> --output json`. Token expiry is parsed from `expires_on` or `expiresOn`, the in-memory token is refreshed when less than five minutes remain, and resource/data-plane requests use a Bearer token. API-key requests use Azure's `api-key` header. The code also validates an Azure resource-name field before incorporating it into a host or query.

The integration service treats an external credential as a reference/configuration result, separate from a key or OAuth token. Its command runner uses a process abstraction, a bounded timeout and a fixed argv array rather than a shell command string.

### AWS and Google findings

The Bedrock provider plugin discovers ambient AWS profile/credential-chain configuration and passes profile/region/auth mode to a dedicated Bedrock provider package. The native provider resolves SigV4 credentials per request; `AWS_BEARER_TOKEN_BEDROCK` is a distinct bearer mode. A generic OpenAI-compatible `Authorization: Bearer` implementation is not a replacement for SigV4.

The Vertex plugin resolves project and location from configuration/environment and the gcloud configuration. It uses Application Default Credentials and its own Vertex provider packages. Project/location metadata is not itself a bearer token. Vertex therefore needs a dedicated identity and transport slice.

## OpenClaude archive inspected

Source: user-supplied `openclaude-main.zip` (0.31.0 source archive), exact files read from the archive:

- `src/integrations/descriptors.ts`
- `src/integrations/gateways/bedrock.ts`
- `src/integrations/gateways/vertex.ts`
- `src/integrations/registry.ts`
- `src/utils/providerSecrets.ts`

`AuthMode` distinguishes `api-key`, `oauth`, `adc`, `token` and `none`. `TransportKind` separately includes `bedrock` and `vertex`. The inspected gateway descriptors declare `authMode: 'adc'` and dedicated transports; their comments explicitly say the credential/transport paths are not yet normalized into the generic descriptor model. This supports making identity mode and wire protocol separate, provider-specific contracts.

## TermAgent adaptation

TermAgent's existing architecture already supplies the required seams: trusted provider descriptors, saved provider profiles, `ProviderConfig`, the registered OpenAI-compatible adapter, process-group termination helpers, `AbortSignal` cancellation, `/connect`, and Web View profile management. D13 keeps those seams and adds only a fixed Azure CLI resolver.

- `src/providers/descriptors.ts`: typed cloud-identity configuration and safe browser-facing summary.
- `src/providers/registry.ts`: trusted `azure-openai` descriptor, exact Azure scope validation, explicit strategy-to-runtime binding, and rejection of mixed cloud-identity/API-key credentials.
- `src/providers/cloud-identity.ts`: shell-free Azure CLI invocation, strict bounded output parsing, expiry validation, per-instance memory cache, five-minute refresh margin, single-flight refresh and reference-counted caller cancellation.
- `src/providers/openai-compatible.ts`: Azure Entra uses Bearer; Azure API key uses `api-key`; other generic OpenAI-compatible providers retain their prior auth behavior.
- `src/providers/manager.ts`: strict public Azure resource endpoint validation; save/activation probes the CLI identity but persists only `authMethod: 'cloud-identity'`.
- `src/cli/provider-connect.ts`, `src/cli/ui.ts`, `src/cli/repl.ts`, `src/cli/daemon-client.ts`, and `web/app/app.js`: same descriptor-declared method across local/attached TUI and Web View.

No Azure access token is returned by the verification helper, written to config/credential storage, included in a profile projection, logged or sent to a browser. The runtime obtains a separate short-lived token resolver when it creates the provider instance. This means saving a profile and then creating its runtime can invoke the CLI separately; that is intentional to keep profile verification from becoming a token-persistence or handoff path.

## Azure endpoint choice

Microsoft's current Azure OpenAI API v1 uses the resource root `https://<resource>.openai.azure.com/openai/v1/`; the deployment name is passed in the request's `model` field. Entra requests use an OAuth bearer token scoped to `https://cognitiveservices.azure.com/.default`, whereas API-key requests use the Azure `api-key` header. References:

- [Azure AI Services endpoints and API v1](https://learn.microsoft.com/en-us/azure/ai-studio/ai-services/concepts/endpoints)
- [Azure OpenAI REST reference](https://learn.microsoft.com/en-us/azure/foundry/openai/latest)

TermAgent uses the current `/openai/v1/chat/completions` shape through its existing adapter, rather than copying OpenCode's historical resource-specific dated deployment URL. The base URL validator accepts only a single resource hostname under `.openai.azure.com`, HTTPS, no port/userinfo/query/fragment, and `/openai/v1` path.

## Security and correctness decisions

- No dynamic executable, shell, user-defined argv, arbitrary scope or custom token source is accepted.
- The access token is held only in the runtime resolver closure and is refreshed before its safety margin.
- Token stdout is capped at 16 KiB and parsed using fatal UTF-8 decoding. Expiry must be future-dated and not implausibly far away.
- Child process execution is bounded to 10 seconds. POSIX spawns a detached process group so cancellation/timeout terminates descendants as well; Windows terminates the direct child.
- A shared refresh tracks active waiters: one cancelled request does not interrupt another request's token acquisition; cancelling the final waiter tears down the process.
- Cloud identity cannot be mixed with a key, environment-variable key or stored credential reference.
- API-key mode stays distinct: `api-key` header, not generic Bearer.

## Deferred work

AWS Bedrock requires an AWS credential-chain plus SigV4 request signer and should be implemented with explicit provider support (not generic Bearer). Google Vertex requires ADC token source handling, project/location resolution and its native endpoint semantics. Azure deployment inventory requires a further resource/management-plane discovery design. These remain separate increments.
