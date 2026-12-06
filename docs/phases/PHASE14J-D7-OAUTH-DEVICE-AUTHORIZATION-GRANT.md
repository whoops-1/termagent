# Phase 14J-D7 — OAuth Device Authorization Grant

## Status and boundary

D7 adds provider-declared OAuth Device Authorization Grant (RFC 8628) support to TermAgent's existing provider authentication lifecycle. This is a host implementation increment. Build, focused device-flow and HTTP tests, packaging, and fresh-extraction checks are required for completion; physical Termux/Android and rendered-browser validation remain separate gates. D7 does not close Phase 14J-D or Phase 14 overall.

The implementation extends the existing provider descriptor registry, `ProviderOAuthManager`, D1 credential store, D4 profile activation/live-router replacement, authenticated daemon API, typed SDK and Web View profile panel. It does not add a second OAuth manager or credential store.

## Upstream adaptation

The implementation was studied against the supplied OpenClaude source snapshot and the pinned OpenCode source:

- OpenClaude `src/services/github/deviceFlow.ts` implements the device authorization request, user-facing code and verification URI, token polling, `authorization_pending`, `slow_down`, denial and expiry handling.
- OpenClaude `src/services/api/xaiOAuth.ts` provides a second device-code implementation with bounded response handling, a verification-URI trust policy, polling interval adjustment and refresh-token-aware token records. Provider-specific IDs/endpoints were not copied.
- OpenCode `packages/core/src/integration.ts` separates authorization methods and owns attempt lifecycle, cancellation, expiry and credential persistence.
- OpenCode `packages/core/src/credential.ts` keeps credentials separate from integration metadata and serializes token refresh under a cross-process lock with a reread/CAS-style update check.

TermAgent translates those patterns into its existing Node.js manager, descriptor registry, credential service and daemon. OpenCode's Effect runtime, database layer and connection schemas were not copied.

References:

- OpenCode integration service, pinned commit: https://github.com/anomalyco/opencode/blob/b659188ac8238bc1ef4f39cc41437aea0e250637/packages/core/src/integration.ts
- OpenCode credential service, pinned commit: https://github.com/anomalyco/opencode/blob/b659188ac8238bc1ef4f39cc41437aea0e250637/packages/core/src/credential.ts
- OpenCode integration schema, pinned commit: https://github.com/anomalyco/opencode/blob/b659188ac8238bc1ef4f39cc41437aea0e250637/packages/schema/src/integration.ts

## Descriptor contract

`ProviderDescriptor.deviceCode` carries public-client metadata:

- `deviceAuthorizationUrl`
- `tokenUrl`
- `clientId`
- requested `scopes`
- optional non-reserved `deviceAuthorizationParams`
- optional exact `verificationUriHosts` allowlist

The descriptor must declare `device-code` in `authMethods`, and the configuration is rejected if the auth method/configuration pair is inconsistent. Device and token endpoints must use HTTPS and must not contain embedded credentials or fragments. Public-client configuration accepts no client secret. Verification URLs must use HTTPS, match an allowlisted hostname, have no userinfo or fragment, and use the default HTTPS port. The descriptor's device authorization endpoint host is included in the default verification host allowlist.

Built-in OpenAI-compatible, Anthropic and Gemini descriptors do not declare device-code support. A trusted startup provider plugin must register a descriptor with complete device authorization configuration before profile hydration. Catalog membership by itself does not imply support.

## Authorization and polling lifecycle

1. An authenticated `provider:manage` caller starts device authorization for a saved profile whose descriptor declares `device-code`.
2. TermAgent requests the RFC 8628 device authorization response and validates the private `device_code`, display `user_code`, verification URI, expiry and polling interval.
3. The daemon stores the attempt in memory and begins polling the descriptor's token endpoint using `urn:ietf:params:oauth:grant-type:device_code`.
4. `authorization_pending` continues polling. `slow_down` increases the interval by at least five seconds and applies the configured upper bound. `access_denied`/`authorization_denied` fails the attempt. `expired_token` or elapsed expiry marks it expired.
5. A successful token response is validated using the existing OAuth token parser. The profile's provider identity, descriptor and auth method are revalidated before an OAuth credential is created.
6. The account is attached to the original profile through the existing profile manager. The credential account is audited/activated and the runtime provider router is reloaded using the existing replacement path.
7. Closing the Web View sheet, or explicit cancellation, aborts the in-flight poll and clears the in-memory device code.

Device attempts are process-local and are not persisted. A daemon restart ends any pending device authorization; users must start a new attempt. Access/refresh tokens are stored only by the existing D1 credential service and use the existing D5 refresh lock, rotation, compare/update and `invalid_grant` revocation behavior.

## Secret and authorization boundaries

- The private `device_code` is never included in the public attempt view, protocol response, browser markup, profile configuration or credential metadata.
- The user code and verification URI are returned only to callers with `provider:manage`. Status retrieval also requires `provider:manage`, because it reveals the short-lived user code. Read-only paired devices cannot start, inspect or cancel a device authorization.
- Tokens stay inside the daemon credential store; profile and browser catalog projections remain metadata-only.
- No client secret, password grant, implicit grant or browser-side token exchange is introduced.
- The device authorization and token endpoints are descriptor-declared HTTPS URLs, redirects are rejected, requests are bounded by timeout, and response JSON is size-limited after reading.
- Credential storage remains owner-only plaintext at rest on Termux, not encrypted or Android Keystore-backed.

## Client integration

The daemon exposes:

- `POST /api/v1/providers/device-code`
- `GET /api/v1/providers/device-code/:attemptId`
- `DELETE /api/v1/providers/device-code/:attemptId`

Typed SDK methods provide start/status/cancel operations, and `CLIENT_ROUTE_IDS` includes all three routes. The Web View profile editor offers device-code only when the selected descriptor declares valid device configuration. Connect/Reconnect opens the provider verification page, displays the user code, polls daemon status, and refreshes the profile/account view on completion. The UI can use `verification_uri_complete` when the provider supplies an allowlisted URL; otherwise it opens `verification_uri` and displays the user code separately.

## Tests and verification

`tests/phase14j-d7-device-code.test.mjs` covers descriptor validation, disconnected profile behavior, device request and token polling, private device-code redaction, token persistence, `slow_down`, cancellation, untrusted verification URLs, late token responses after expiry, `authorization_pending`, denial, and reuse of the existing OAuth credential hydration path.

`tests/phase14j-d7-device-code-http.test.mjs` covers the authenticated daemon route, account attachment, router hot reload, token/device-code secrecy, and paired-device `provider:manage` enforcement for start, status and cancel.

The focused D7 suite passes **13/13** (11 unit/lifecycle tests and 2 daemon HTTP tests). The complete Phase 14J A–D7 suite passes **99/99 including nested adapter subtests**. The full repository inventory covers **114 test files / 942 tests: 939 passed and 3 failed**. The three failures are the already documented D6 baseline issues in 14E.1 permission shutdown, 14F6 immediate live-stage delivery and 14I multi-client SSE termination. One transient `EPIPE` in the plugin-component suite passed on isolated and whole-batch retry. Build, dist verification, Web View syntax, CLI version, release target tests, package dry-run and fresh-extraction checks pass. Full evidence is in `PROGRESS.md`.

## Deferred

- Provider-command authentication, which remains a distinct method and process lifecycle.
- Cloud identity/default credentials for AWS, Azure and GCP.
- Persistent device attempts and recovery after daemon restart.
- TUI-native `/connect device` interaction (D7's initiating workflow is currently the authenticated Web View/daemon API; the typed SDK supports other clients).
- OS keychain/Android Keystore encryption.
- Built-in provider declarations for device authorization; only trusted descriptors with explicit support are offered.
- Physical Termux/Android, browser and provider-backed end-to-end sign-in tests.
