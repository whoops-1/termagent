# Phase 14J-D29 — MCP OAuth 2.1 and credential lifecycle

**Status:** Host implementation and automated acceptance complete; live external authorization-server and physical-device acceptance remain open.

## Scope

D29 extends the D28 MCP connection manager with OAuth Authorization Code + PKCE S256 for remote Streamable HTTP MCP servers. It does not replace the existing provider credential service, provider OAuth helpers, MCP client, MCP manager, daemon API, client SDK, or permission gate.

## Upstream research

The implementation was informed by the current upstream behavior in:

- OpenCode `packages/core/src/mcp/oauth.ts` (MCP OAuth discovery, public-client provider, resource validation, token refresh and issuer binding).
- OpenCode `packages/core/src/mcp/client.ts` (HTTP transport auth, refresh failure classification and session handling).
- OpenClaude `src/services/mcp/auth.ts` (RFC 9728/RFC 8414 discovery, PKCE, loopback/pasted-callback authorization flow, credential persistence, scope and refresh handling).
- OpenClaude `src/services/mcp/client.ts` and `src/services/mcp/refreshLock.ts` (request auth, 401 handling and serialized refresh coordination).
- Official MCP `2026-07-28` authorization/client-registration/security specification and the MCP TypeScript SDK OAuth interfaces.

Upstream registration priority is pre-registered client information, Client ID Metadata Documents when advertised, Dynamic Client Registration fallback when advertised, then user-supplied client information. TermAgent supports pre-registered public client ID, configured CIMD URL when advertised, and public DCR fallback. It does not invent a TermAgent-hosted CIMD endpoint. The implementation requires PKCE S256 and public token endpoint auth method `none`; confidential client secrets are rejected.

Research report: `docs/research/PHASE14J-D29-OPENCLAUDE-OPENCODE-MCP-OAUTH-ADAPTATION-2026-11-30.md`.

## Implementation

1. Added `src/mcp/oauth.ts` with bounded RFC 9728 protected-resource and RFC 8414/OIDC authorization-server discovery, challenged/configured metadata URL support, issuer checks, public-client validation, CIMD verification and DCR registration.
2. Authorization requests carry random state, PKCE S256 and the RFC 8707 resource indicator. Callback origin/path/state and issuer are validated before authorization-code exchange.
3. Reused `src/providers/oauth.ts` for PKCE helpers, redirect parsing, token response handling, bounded authorization-code exchange, provider credential refresh lock/CAS and `invalid_grant` revocation.
4. Reused `src/providers/credentials.ts` for OAuth access/refresh-token storage and opaque credential references. MCP configuration stores metadata and `credentialRef`, never token or client-secret fields.
5. Extended `MCPManager` to bind a credential to the stable MCP server name, canonical URL and authorization-server issuer, add bearer tokens to remote requests, refresh/retry a 401 once and keep `403 insufficient_scope` visible as a tool error with requested scopes.
6. Added authenticated daemon routes, typed client SDK methods and standalone `/mcp auth <name>` workflow. The CLI prints the authorization URL and asks the user to paste the complete redirect URL; it does not host a callback listener.
7. Added attempt expiry/capacity limits, stale-generation fencing, per-attempt cancellation, cancellation propagation into discovery/registration/token exchange, and cleanup if cancellation races credential persistence.
8. Added tests for metadata discovery, PKCE/resource parameters, issuer and state binding, DCR/CIMD behavior, public-client constraints, token refresh, credential isolation, unauthorized and insufficient-scope handling, pair-scope enforcement, cancellation and route parity.

## Security decisions

- The MCP server is external and untrusted; all MCP tools keep D28's write-risk/edit permission classification.
- OAuth supports public clients only. If the authorization server does not explicitly advertise `none`, the flow fails closed.
- Access/refresh tokens are stored only by the existing credential service. TermAgent config/API/list projections use opaque credential references and do not return token values.
- Credential binding includes server name, canonical MCP URL and issuer. Resource identifiers must cover the server origin/path; tokens are not reused across unrelated servers.
- PKCE S256 and state are mandatory. Authorization-server `iss` is required when metadata says it is supported; a returned issuer must always match discovery.
- Metadata/registration responses are bounded and redirect following is disabled. Endpoint URLs must use HTTPS, except explicitly permitted localhost HTTP resource/redirect endpoints.
- Scope step-up keeps the previously requested set and adds the challenge scopes. Advertised `scopes_supported` is not treated as a request to consent to every scope.
- The credential file retains its existing POSIX `0700`/`0600` protection and remains plaintext at rest; D29 does not claim OS keystore encryption.

## Public API

See `docs/protocol/MCP-OAUTH.md` for routes, scope requirements, configuration, CLI steps, attempt fields and refresh semantics.

## Verification

The final focused D29/D28/D5 OAuth and 14C route/SDK parity suites passed **51/51**. The package test script's full top-level inventory passed **1,178/1,178 tests across 135 files** in bounded sequential batches. The 20 additional nested agent/context/protocol/experimental UI suites passed **138/138**. Combined automated coverage: **1,316/1,316 tests across 155 files**, zero failures.

`npm run build`, `node scripts/verify-dist.mjs`, `npm pack --dry-run` and clean-extraction build passed. Every Web View `web/app/*.js` file passed `node --check`. The clean-extraction distribution matched the working distribution byte-for-byte: **364/364 files**. The final package dry run reports 381 packaged files, 720.6 kB compressed, 3.2 MB unpacked, and zero runtime npm dependencies. The source ZIP contains 1,221 entries (including 364 distribution files), excludes generated top-level `release/`, `.git/`, `node_modules/`, `.termagent/` and root `RESUME.md`, and retains `src/release/targets.mjs`. ZIP integrity and SHA-256 verification passed.

Live external MCP interoperability, authorization-server compatibility beyond host fixtures, callback behavior on a real browser and physical Termux/Android acceptance are not claimed by host tests.
