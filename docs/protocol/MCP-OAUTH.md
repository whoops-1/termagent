# MCP OAuth authorization and credential lifecycle

TermAgent supports OAuth Authorization Code with PKCE S256 for remote MCP servers that use Streamable HTTP. OAuth is owned by the existing daemon `MCPManager` and the existing provider credential service; it is not a separate authentication store or tool-permission system.

## Supported authorization servers

A server can advertise its protected-resource metadata through RFC 9728, or the user can configure the resource-metadata URL and authorization-server issuer explicitly. TermAgent then discovers RFC 8414 authorization-server metadata (with OpenID Connect discovery fallback). The authorization server must:

- advertise `S256` in `code_challenge_methods_supported`;
- explicitly advertise the public-client `none` token endpoint authentication method;
- provide an authorization endpoint and token endpoint;
- provide either a client registration endpoint for public DCR, or the user must configure a pre-registered `clientId` or a hosted Client ID Metadata Document URL where CIMD is advertised.

TermAgent never uses a confidential client secret. DCR responses containing `client_secret` are rejected. CIMD is fetched only when the authorization server advertises `client_id_metadata_document_supported`; the document's `client_id` must exactly match its HTTPS URL, it must have a non-empty printable `client_name`, and it must register the configured redirect URI.

The authorization request uses a random state, PKCE S256 challenge, the configured redirect URI, and the RFC 8707 `resource` indicator. The resource must cover the configured MCP server's origin and path. A callback must match the redirect origin/path, state, and authorization-server issuer (`iss`) where required by metadata. Authorization-server endpoints and metadata are bounded, use HTTPS (localhost HTTP is permitted only for local MCP resource/redirect use), and redirects are not followed during metadata, registration or token requests.

## Configure a remote server

Example using dynamic client registration when the authorization server advertises a public registration endpoint:

```json
{
  "mcp": {
    "files": {
      "type": "http",
      "url": "https://mcp.example.com/mcp",
      "oauth": {
        "authorizationServer": "https://identity.example.com",
        "scopes": ["files:read"]
      }
    }
  }
}
```

For a pre-registered public client, configure `oauth.clientId`. For an authorization server that advertises CIMD, configure `oauth.clientMetadataUrl` with the HTTPS URL of a metadata document hosted by the client/operator. Optional advanced values include `resourceMetadataUrl`, `resource`, `redirectUri`, and `scopes`. A resource identifier must cover the MCP server URL.

Do not add `clientSecret`, `accessToken`, `refreshToken`, `token`, or `authorization` values to MCP configuration. The validator rejects these fields. TermAgent persists only non-secret OAuth metadata and the opaque `credentialRef` in `.termagent/config.json`; the actual access and refresh tokens are stored through the existing provider credential service in `~/.termagent/credentials.json`.

## Terminal workflow

Run:

```text
/mcp auth files
```

TermAgent prints the authorization URL. Open it in a browser and complete sign-in. The current CLI workflow uses the configured callback URI `http://127.0.0.1:1455/oauth/callback` by default, but does not start a local callback listener: copy the complete redirect URL from the browser address bar and paste it back into the CLI. An empty input cancels the attempt. The CLI allows up to three callback submissions for recoverable state/issuer/URL validation errors.

On successful code exchange, the credential is stored, the opaque reference and non-secret OAuth metadata are persisted, and the MCP server is reconnected. A temporarily unavailable MCP server does not invalidate a successful OAuth credential; its connection status remains visible for a later reconnect.

## Authenticated daemon API

| Operation | Method and route | Required scope | Body |
|---|---|---|---|
| Start authorization | `POST /api/v1/mcp/:name/oauth` | `provider:manage` | `{}` |
| Read attempt | `GET /api/v1/mcp/:name/oauth/:attemptId` | `provider:read` | none |
| Complete callback | `POST /api/v1/mcp/:name/oauth/:attemptId/complete` | `provider:manage` | `{ "redirectUrl": "<complete callback URL>" }` |
| Cancel attempt | `DELETE /api/v1/mcp/:name/oauth/:attemptId` | `provider:manage` | `{}` |

The start/status response is a metadata-only attempt projection: `id`, server name, authorization URL, redirect URI, scopes, creation/expiry timestamps, status and optional safe error. It never exposes the state value, PKCE verifier, authorization code, access token or refresh token. Completion returns the MCP server snapshot, not the token response or credential secret. The typed `TermAgentClient` methods are `startMCPOAuth`, `getMCPOAuthAttempt`, `completeMCPOAuth` and `cancelMCPOAuth`.

Attempt identifiers are random, attempts expire after ten minutes, and terminal attempt history is retained only briefly. Starting a newer authorization for the same server supersedes the previous pending attempt. Disconnect, cancellation and manager shutdown abort pending metadata/registration/token requests and fence stale results. Attempt reads are scoped to the server name.

## Refresh, scope challenges and revocation

The runtime resolves only the OAuth credential whose opaque reference, credential type, provider identity, MCP server URL and authorization-server issuer match the configured server. Tokens are resource-bound and are never sent to another server. Access-token refresh reuses the provider credential service's per-credential cross-process refresh lock and compare-and-swap update. A missing/expired credential fails closed. `invalid_grant` revokes the credential; transient refresh failure retains an access token only while it remains valid.

A `401` can trigger one serialized refresh and retry. If the server still rejects the request, the connection reports `needs-auth`. A `403` `insufficient_scope` response is returned as a tool error with the server-requested `requiredScopes`; it does not tear down other tools or silently widen a grant. Run `/mcp auth <name>` again to authorize the union of the previously configured scopes and the new server challenge scopes.

## Security and limitations

- OAuth callback material is submitted only in the authenticated completion request body. It must not be put in logs, command arguments, issue reports or telemetry.
- The protected credential file uses the existing owner-only directory/file permissions (`0700`/`0600` on POSIX), atomic writes, an audit log, and cross-process refresh locking. It is plaintext at rest, not an encryption-backed vault or Android Keystore; same-UID processes can read it.
- The implementation currently supports remote Streamable HTTP, not stdio OAuth or the deprecated standalone HTTP+SSE transport.
- There is no Web View OAuth management panel yet; daemon REST and typed SDK endpoints are available.
- Browser redirect behavior, third-party authorization-server interoperability and physical Termux/Android browser behavior still require external runtime validation. Host fixtures do not establish live provider interoperability.
