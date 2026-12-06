# Phase 14J-D.5 — OAuth authorization code + PKCE and token lifecycle

**Status:** D5 host implementation, targeted regression verification, source archive packaging and fresh-extraction verification are complete. Physical Termux/Android validation and the full repository test inventory remain pending. Phase 14J-D as a whole remains in progress.

## Upstream basis

This increment adapts existing upstream lifecycle patterns rather than introducing another auth framework:

- OpenCode snapshot `b659188ac8238bc1ef4f39cc41437aea0e250637`, `packages/core/src/integration.ts`: descriptor-bound OAuth implementations, scoped authorization attempts, separate `auto`/code completion, cancellation, expiry, terminal retention, and persistence only after a successful callback.
- OpenCode `packages/core/src/credential.ts`: credentials are separate from integration definitions; refresh is serialized per credential, re-reads stored state under the lock, compares current token state before committing, and keeps refresh ownership in the credential service.
- OpenCode `packages/core/src/oauth/redirect.ts`: a pasted redirect URL must contain the expected OAuth state; a malformed or wrong-state paste does not settle the attempt.
- OpenClaude 0.31.0 `src/services/oauth/client.ts`, `auth-code-listener.ts`, `crypto.ts`, and `src/services/mcp/refreshLock.ts`: PKCE S256, state validation, code exchange with the verifier, rotating refresh-token handling, and cross-process refresh serialization.

TermAgent adapts these patterns to its existing provider descriptors, credential file, provider manager, canonical daemon API, typed client SDK and plain Web View. No upstream framework or runtime dependency was added.

## OAuth contract and availability

`ProviderDescriptor.oauth` is explicit public-client metadata: HTTPS authorization and token endpoints, a public `clientId`, a registered redirect URI, scopes, and optional non-secret authorization parameters. The registry validates these values and requires the descriptor to declare `oauth` in `authMethods`. Authorization Code + PKCE S256 is mandatory. No `client_secret` field is accepted or sent.

A descriptor that merely lists `oauth` without a complete PKCE configuration is rejected. The built-in OpenAI-compatible, Anthropic and Gemini descriptors do **not** currently declare OAuth public-client contracts, so those built-in profiles do not expose OAuth sign-in by default. OAuth becomes available only to a provider descriptor registered by trusted startup/plugin code with a valid public-client configuration. The current Web View does not provide a self-service descriptor-registration editor, and the built-in registry contains no OAuth client registrations. This is not a claim that every provider or proprietary login protocol is supported.

Only Authorization Code + PKCE is implemented in D5. Implicit grants, device-code flow, command-based auth, cloud identity, confidential clients/client secrets, provider-specific non-Bearer token types and native automatic callback listeners are not implemented. The Web View currently completes sign-in by asking the user to paste the complete redirect URL.

## Authorization attempt lifecycle

`src/providers/oauth.ts` owns OAuth attempts inside the canonical runtime:

1. `start(profileName)` requires an existing profile saved with `authMethod: oauth` and a matching registered descriptor.
2. It creates an unguessable state and PKCE verifier using cryptographically secure random bytes. The challenge is SHA-256 and base64url encoded (`S256`).
3. The daemon returns a safe attempt projection and an authorization URL. The verifier is never returned or persisted; state is only included in the authorization URL and held in daemon memory for validation.
4. The user authorizes in the provider's browser page and pastes the complete redirect URL into the Web View.
5. The daemon checks exact callback origin/path, rejects fragments and ambiguous duplicate result parameters, and compares the returned state using a timing-safe comparison. A bad paste leaves the attempt pending so the correct URL can still be submitted.
6. The code is exchanged at the descriptor token endpoint using `client_id`, `redirect_uri`, and the in-memory `code_verifier`. Redirects are forbidden, the request has a 15-second timeout, and response bodies are bounded to 64 KiB.
7. Before storing tokens, the daemon verifies that the profile still exists and retains the same provider/descriptor identity and OAuth auth mode. Successful credentials are stored in the credential service and then attached to the profile through the normal serialized profile/router mutation path.

Attempts expire after 10 minutes. Terminal attempts are retained for 60 seconds for status polling; the map is bounded to 128 attempts. State and verifier strings are cleared on expiry, cancellation, denial and terminal completion/failure. Attempts live in process memory and are lost on daemon restart. Callback URLs and one-time authorization codes are accepted only in authenticated request bodies and must not be logged.

## Credential storage version 3

`~/.termagent/credentials.json` now stores OAuth records as well as API-key records. OAuth storage includes the access token, optional refresh token, expiry, granted scopes and the supported `Bearer` token type. Public account projections omit both tokens. The metadata-only audit log records `created`, `refreshed` and `revoked` lifecycle changes without storing token values, callback URLs, authorization codes or token endpoint responses.

Store versions 1 and 2 remain readable. A successful mutation rewrites the normalized store as version 3 while preserving existing credentials and audit metadata. The existing atomic file replacement, cross-process store lock, owner check, symlink rejection, directory mode `0700` and file mode `0600` remain in effect.

**Storage assurance is unchanged:** the Termux credential file is owner-only plaintext at rest. It is not encrypted and is not backed by Android Keystore. Any process running under the same Android/Termux UID can read it. D5 does not introduce an OS keychain or claim hardware-backed secret protection.

## Refresh lifecycle

Before a configured OAuth credential is hydrated into a provider route, the runtime checks whether its access token expires within 60 seconds. If a refresh token exists, `resolveProviderOAuthAccessToken()` acquires a per-credential lock that coordinates concurrent callers and separate TermAgent processes, re-reads the current token record, and then performs the refresh grant.

- Rotated refresh tokens replace the old token. If the provider omits `refresh_token`, the existing refresh token is retained.
- Token updates use a timestamp-based compare-and-swap so a concurrent revoke or replacement is not overwritten by a stale refresh response.
- `invalid_grant` revokes the credential account and makes subsequent resolution fail closed.
- A transient refresh failure preserves a still-valid access token. If the access token is already expired, resolution fails instead of returning an expired token.
- Expiry and token response values are validated and bounded; token endpoint errors are reduced to safe messages/codes.

## Daemon and client surface

The canonical daemon API exposes:

- `POST /api/v1/providers/oauth` — begin an attempt (`provider:manage`).
- `GET /api/v1/providers/oauth/:attemptId` — read attempt status (`provider:read`).
- `POST /api/v1/providers/oauth/:attemptId/complete` — submit a pasted callback (`provider:manage`).
- `DELETE /api/v1/providers/oauth/:attemptId` — cancel an attempt (`provider:manage`).

Typed client SDK methods wrap these routes. The Runtime Web View shows Connect/Reconnect OAuth only when the selected descriptor has validated OAuth metadata. The complete callback URL is held in a transient textarea, submitted in the authenticated request body, then cleared on success or failure. It is not placed in local storage, the browser URL, or an API query string. Paired devices need `provider:manage` to start, complete or cancel sign-in; read-only clients can inspect attempt status only when they know its attempt ID.

The terminal provider manager and `/provider accounts` remain available for profile/account metadata management, but D5 does not yet add a dedicated terminal OAuth paste interaction.

## Verification

Targeted host regression invocation covers D1 through D5 and selected provider/route resilience tests:

- **117/117 passed across 15 test files**, including the OAuth PKCE manager, daemon OAuth routes, profile lifecycle, refresh rotation, `invalid_grant`, paired-device scope checks, Web View SDK interaction and existing D1-D4 regressions.
- `npm run build` — pass.
- `node scripts/verify-dist.mjs` — pass.
- Physical Termux/Android validation — not performed.
- Full repository-wide test inventory — not claimed.

## Packaging rule

The complete top-level `release/` directory must be excluded from the source ZIP; `dist/` remains included. Release bundles, if generated, are independently verified. The project-root archive must not contain `RESUME.md`; the one-line checkpoint stays at `~/RESUME.md` outside the repository.

## Deferred from D5

Device-code and command/cloud identity methods, native callback listener/automatic callback, built-in provider OAuth configurations, dedicated terminal OAuth UI, OS keychain/Android Keystore integration, further provider auth methods, full repository inventory and physical Termux/Android acceptance remain open work. Phase 14J-D is not complete at D5.
