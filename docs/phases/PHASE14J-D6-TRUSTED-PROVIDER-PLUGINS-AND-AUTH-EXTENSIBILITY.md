# Phase 14J-D.6 — Trusted provider plugins and authentication extensibility

## Status and boundary

D6 adds an opt-in provider-registration path for existing local JavaScript plugins and closes three OAuth edge cases found while reviewing the D5 implementation. It extends the current provider descriptor/adapter registry, plugin loader, config hydration and OAuth manager. It does not introduce a second provider registry, plugin runtime, credential store, or OAuth implementation.

This is a host implementation increment. The full repository test inventory and source-archive packaging have been completed; physical Termux/Android validation remains a separate acceptance gate. D6 does not close Phase 14J-D or Phase 14 overall.

## Upstream-derived design

The implementation was informed by the supplied OpenClaude 0.31.0 source, especially its typed integration-definition helpers and registry validation, and by OpenCode commit `b659188ac8238bc1ef4f39cc41437aea0e250637`:

- `packages/core/src/integration.ts` separates auth-method metadata and implementation callbacks, owns the authorization-attempt lifecycle, validates form/attempt state, expires and cancels attempts, and persists credentials only after successful completion.
- `packages/core/src/credential.ts` owns credential lifecycle separately from integration/provider metadata. Refresh is serialized, rereads the stored credential under a cross-process lock, skips refresh if another process already refreshed it, and refuses to overwrite newer credential material.
- `packages/core/src/oauth/redirect.ts` treats a pasted redirect as belonging to one authorization attempt and compares its state before using the code.

TermAgent already has equivalent ownership boundaries in its provider descriptor/adapter registry, `ProviderCredentialService`, OAuth manager, daemon runtime and SDK. D6 reuses them rather than copying OpenCode's Effect runtime or introducing its database layer.

## Provider plugin registration

`Config.trustedProviderPlugins` is an optional array of exact local plugin module paths. Relative entries resolve from the project working directory; absolute paths are also accepted. A trusted path must resolve to a discovered regular `.js` or `.mjs` plugin file and may not be a symlink or directory.

The existing plugin context now exposes:

- `registerProviderAdapter(descriptor, factory)` — registers an executable adapter through `src/providers/registry.ts` and its existing validation.
- `registerProviderDescriptor(descriptor)` — registers a provider descriptor through the same registry and validation.
- `providerRegistrationTrusted` — reports whether the current module path is explicitly listed.

Provider plugin modules are loaded deterministically before the second `loadConfig()` hydration in both the daemon runtime and standalone REPL. This ordering matters because OAuth profile hydration resolves stored OAuth credentials through the descriptor's token endpoint. Registering descriptors before rehydration makes trusted plugin descriptors available before route/provider construction.

Typed authoring helpers are available through the package subpath `@whoops-1/termagent/provider-plugins`:

- `defineProviderAdapter(descriptor)`
- `defineProviderDescriptor(descriptor)`

The helpers preserve inferred descriptor types; authoritative validation still occurs in the existing registration functions.

### Trust boundary — important

`trustedProviderPlugins` is an opt-in capability gate for the provider-registration callbacks. It is **not a JavaScript sandbox** and does not isolate local plugin code. Existing local `.js`/`.mjs` plugins are imported and execute in the TermAgent process with that process's privileges whether or not they are listed in `trustedProviderPlugins`. A module that is not listed is denied the provider-registration callbacks supplied in its plugin context, but same-process code must still be treated as privileged code; the callback gate is not a defense against deliberately malicious modules that import internal modules or otherwise access process capabilities.

Only install and load local executable plugins whose code you trust. Marketplace-installed static components remain on their existing declarative loader path; D6 does not add automatic execution of remotely sourced JavaScript plugins. A future sandbox/isolation design would require a separate threat model and process boundary.

## OAuth lifecycle hardening

D6 closes three edge cases in the existing D5 flow:

1. **Callback URL userinfo rejection.** Callback URL validation now rejects embedded username/password information in addition to checking the expected origin, path, fragment and parameters. URL origin comparison alone does not include userinfo.
2. **OAuth error bodies with HTTP 200.** Token responses containing an OAuth `error` field are treated as failures even if the server returned a successful HTTP status. This ensures `invalid_grant` follows the existing credential-revocation path rather than being treated as a token response.
3. **Refresh scope retention.** When a refresh response omits `scope`, the previously granted scopes are retained. The client does not silently replace the original grant with all configured/requested scopes. If the issuer returns a scope value, that returned value remains authoritative.

No client secret or confidential-client flow is added. Authorization Code + PKCE S256 remains the only OAuth grant implemented in this phase.

## Tests and verification

`tests/phase14j-d6-provider-plugins.test.mjs` covers:

- explicitly trusted plugin registration of a custom adapter and OAuth descriptor;
- provider registration rejection through the context API for a module not on the allowlist;
- failure for a configured trusted path that is missing or not discovered;
- daemon startup loading a trusted OAuth descriptor before credential/config hydration and provider route construction.

D5 OAuth tests additionally cover callback URL userinfo rejection, HTTP-200 OAuth error payloads and preservation of granted refresh scopes. The client route inventory test covers all four OAuth endpoints in `CLIENT_ROUTE_IDS`. The D6 plugin test file passes **6/6**. The combined D6/D5 OAuth/client-route/release acceptance set passes **34/34**, including the 10 release-target tests.

The restored `src/release/targets.mjs` is part of the source tree because `scripts/release.mjs` imports it. Its SHA-256 matches the supplied file (`62eaebe78914323eda30be484f078a095da19024e163dca0adbb023cc6d89ae4`). It is not a generated release bundle and is included in the source archive.

### Full repository test inventory

All **112 test files** were executed in bounded groups because the serial `npm test` process exceeded the command time limit when run as one process. The inventory totals **931 tests: 928 passed and 3 failed**. The three failures are:

- `tests/phase14e1-permission-resolver.test.mjs` — graceful shutdown of an in-flight permission request.
- `tests/phase14f6-live-activity.test.mjs` — immediate preparation/provider-thinking events before the first token.
- `tests/phase14i-live-agent-multiclient.test.mjs` — permission-request SSE delivery to a second client.

Each failure was reproduced on a clean extraction of the original Phase 14J-D5 archive after restoring the supplied release-target module. They are pre-existing baseline failures, not D6 regressions. The focused D6/D5 OAuth, SDK route-parity and release set passes **34/34**. `npm run build`, `node scripts/verify-dist.mjs`, Web View JavaScript syntax checks, and fresh-extraction verification pass.

## Explicitly deferred

- Device Authorization Grant/device-code authentication.
- Command authentication, cloud identity and confidential clients/client secrets.
- Native loopback callback listener and terminal callback-paste UX.
- Persistent authorization-attempt recovery across daemon restarts.
- OS keychain/Android Keystore encryption; credentials remain owner-only plaintext at rest.
- Self-service descriptor registration UI and remote executable plugin installation.
- A real JavaScript plugin sandbox or process isolation.
- Physical Termux/Android validation.

## Packaging rule

The source ZIP retains `src/` (including the required `src/release/targets.mjs` source module), `tests/`, documentation, scripts, configuration and compiled `dist/`. It excludes the entire top-level `release/` directory, generated release archives/manifests and the external `~/RESUME.md` checkpoint. Release bundles are separate outputs and are not required to rebuild or test the source project.
