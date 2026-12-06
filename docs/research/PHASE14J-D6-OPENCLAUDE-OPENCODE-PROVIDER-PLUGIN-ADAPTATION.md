# Phase 14J-D6 research — OpenClaude/OpenCode provider and auth extensibility

## Sources inspected

### OpenClaude 0.31.0 supplied source

Inspected the supplied source snapshot's integration-definition and registry modules, including `src/integrations/define.ts`, `src/integrations/registry.ts`, and `src/integrations/descriptors.ts`. The relevant pattern is a typed, declarative authoring surface backed by a registry that owns identity, registration and duplicate/shape validation. Definition helpers improve authoring ergonomics; they do not replace runtime validation.

### OpenCode pinned source

Repository: `anomalyco/opencode`

Commit: `b659188ac8238bc1ef4f39cc41437aea0e250637`

Inspected:

- `packages/core/src/integration.ts`
- `packages/core/src/integration/connection.ts`
- `packages/core/src/credential.ts`
- `packages/core/src/oauth/redirect.ts`
- `packages/schema/src/integration.ts`

Relevant behavior:

- Integration metadata, method definitions, method implementations, connections and credential values are separate concepts.
- OAuth authorization is represented as a stateful attempt with a bounded lifetime, status, completion, cancellation, cleanup and credential persistence after successful authorization.
- Credential refresh is owned by the credential subsystem, not by provider selection. It serializes concurrent refreshes, rereads the stored credential after acquiring a cross-process lock, detects a refresh performed by another caller and avoids overwriting credentials that changed while a refresh was in flight.
- Pasted redirects are bound to the active state and checked before the authorization code is accepted.

These are architectural behaviors, not a recommendation to import OpenCode's Effect/SQLite implementation into TermAgent.

## Existing TermAgent surfaces reused

- `src/providers/descriptors.ts` — provider identity, protocol/auth metadata and OAuth public-client configuration.
- `src/providers/registry.ts` — validated process-local adapter and descriptor registrations.
- `src/providers/credentials.ts` — owner-only credential account persistence, versioning, locking, rotation and audit.
- `src/providers/oauth.ts` — D5 PKCE attempt and token lifecycle.
- `src/plugins/loader.ts` — existing local JavaScript plugin discovery and context callbacks.
- `src/config/config.ts` — project configuration loading and provider profile hydration.
- `src/server/runtime.ts` and `src/cli/repl.ts` — daemon and standalone startup ordering.

D6 deliberately keeps provider descriptors and adapter implementations in the existing provider registry, leaves secrets in the credential subsystem, and uses the existing plugin loader as the local extension entry point.

## Adaptation decisions

1. Add exact-path `trustedProviderPlugins` configuration instead of a second plugin manifest/registry. This grants the existing plugin context permission to call the provider registration callbacks.
2. Load plugins before the second config hydration in both supported startup paths. OAuth profile hydration needs the registered descriptor to resolve access tokens and token endpoints.
3. Validate provider descriptors/adapters with the existing registry functions. A typed helper module is exposed as `@whoops-1/termagent/provider-plugins`, but it is authoring sugar only.
4. Keep built-in OpenAI-compatible, Anthropic and Gemini descriptors unchanged. D6 does not invent OAuth support for providers that have not supplied a valid public-client configuration and been tested against their issuer.
5. Harden the existing OAuth path for callback URL userinfo, OAuth error payloads returned with HTTP 200, and refresh responses that omit scope.
6. Retain the existing provider profile, credential account, immutable route and daemon/SDK contracts. No new runtime dependency is required.

## Security qualification

The path allowlist protects the provider-registration callback interface from accidental use by modules that are not explicitly selected. It does not sandbox arbitrary JavaScript. The existing plugin loader imports local modules in-process; those modules execute with TermAgent's process privileges and must be treated as trusted executable code. The `providerRegistrationTrusted` flag and callback denial are not a protection against malicious same-process code that imports internal modules. D6 does not introduce marketplace JavaScript execution. A stronger isolation model would require a separate worker/process boundary, IPC contract and threat-model review.

## D6 verification artifacts

- `tests/phase14j-d6-provider-plugins.test.mjs`
- Updated `tests/phase14j-d5-oauth-pkce.test.mjs`
- Updated OAuth route inventory in `src/client/client.ts`
- Phase implementation record: `docs/phases/PHASE14J-D6-TRUSTED-PROVIDER-PLUGINS-AND-AUTH-EXTENSIBILITY.md`
