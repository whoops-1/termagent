# D29 upstream research — MCP OAuth and credential lifecycle

**Research date:** 2026-11-30

D29 is an adaptation of existing OpenCode/OpenClaude and official MCP OAuth behavior into TermAgent's established provider credential, MCP manager and daemon architecture. It is not a verbatim port and does not add a second credential store.

## Sources inspected

### OpenCode

- `packages/core/src/mcp/oauth.ts`, blob `f29070150813cc3177e25bce00cb5f1e8e50ba2a`:
  https://github.com/anomalyco/opencode/blob/f29070150813cc3177e25bce00cb5f1e8e50ba2a/packages/core/src/mcp/oauth.ts
- `packages/core/src/mcp/client.ts`, blob `ca09576590d5fd915350900687a5710893c22746`:
  https://github.com/anomalyco/opencode/blob/ca09576590d5fd915350900687a5710893c22746/packages/core/src/mcp/client.ts

OpenCode's OAuth adapter separates metadata discovery from login, persists discovered issuer/resource/client metadata with credentials, validates resource coverage, uses the MCP client SDK's OAuth provider contract, supports a public client metadata document, serializes token refresh through the credential system, and maps authorization failures into connection-level outcomes. Its MCP client uses the selected credential for a particular remote target and classifies invalid credentials separately from transport outages.

### OpenClaude

- `src/services/mcp/auth.ts`, blob `55566dc255e9b584514bf9b2f3ced3b62841fd6e`:
  https://github.com/Twigpine/openclaude/blob/55566dc255e9b584514bf9b2f3ced3b62841fd6e/src/services/mcp/auth.ts
- `src/services/mcp/client.ts`, blob `f2c7a9f4e147eebfcbdaad1f0b279355195c99a0`:
  https://github.com/Twigpine/openclaude/blob/f2c7a9f4e147eebfcbdaad1f0b279355195c99a0/src/services/mcp/client.ts
- `src/services/mcp/refreshLock.ts`, blob `7ce49b2b1cd123dc40babb7be222a7d0c24008a9`:
  https://github.com/Twigpine/openclaude/blob/7ce49b2b1cd123dc40babb7be222a7d0c24008a9/src/services/mcp/refreshLock.ts

OpenClaude's OAuth implementation explicitly bounds metadata/token calls, does RFC 9728 then RFC 8414/OIDC discovery, validates PKCE S256, issuer and callback state, maintains public OAuth client metadata, persists OAuth client/discovery/token metadata with secure-storage discipline, and distinguishes reauthorization from transient refresh failures. The connection manager and refresh lock avoid stale results and concurrent refresh-token rotation. Its CLI workflow demonstrates the user-mediated callback path and credential storage rather than requiring a browser UI for every integration.

### Official MCP protocol

- MCP `2026-07-28` client registration:
  https://github.com/modelcontextprotocol/modelcontextprotocol/blob/add1320e9744dc08800db5d5b7947a012fc28fdd/docs/specification/2026-07-28/basic/authorization/client-registration.mdx
- MCP `2026-07-28` authorization security considerations:
  https://github.com/modelcontextprotocol/modelcontextprotocol/blob/b45830c74d4801c04605943b50a86eb17de52025/docs/specification/2026-07-28/basic/authorization/security-considerations.mdx
- Official MCP authorization guide:
  https://github.com/modelcontextprotocol/modelcontextprotocol/blob/1f91d4918d3ac1bcba1ecfa06832c2ef1429994c/docs/specification/2026-07-28/basic/authorization/index.mdx

The 2026-07-28 registration priority is pre-registered client data, CIMD when advertised, DCR fallback when advertised, then user-entered client information. PKCE S256 is required; clients include the resource indicator in authorization/token requests; authorization-server issuer binding and callback `iss` validation mitigate mix-up attacks. Public-client metadata must not be treated as a client secret.

## TermAgent adaptations

| Upstream concept | TermAgent integration |
|---|---|
| MCP OAuth client/provider | `MCPOAuthManager` owned by existing `MCPManager` |
| PKCE, callback parser and token exchange | existing `src/providers/oauth.ts` |
| token/account persistence and refresh lock/CAS | existing `src/providers/credentials.ts` |
| per-server token selection | opaque `credentialRef` plus stable server/url/issuer provider ID |
| MCP bearer injection | existing `MCPClient` Streamable HTTP request path |
| permission and tool execution | existing `ToolRegistry` and `PermissionGate`; no OAuth bypass |
| user authorization workflow | standalone `/mcp auth <name>` and authenticated daemon API/SDK |

TermAgent uses a pasted complete callback URL with a configured loopback redirect URI; it does not create an additional local callback HTTP listener. This preserves a simple Termux-friendly CLI workflow. OAuth state and verifier remain in memory and are hidden from API projections. Access and refresh tokens use the existing `~/.termagent/credentials.json` store.

## Deliberate boundaries

TermAgent does not invent its own public CIMD hosting URL. CIMD must be explicitly configured by the operator and is used only when the authorization server advertises support. DCR is a fallback for servers that advertise it, despite DCR's deprecation in the 2026 protocol. The current implementation supports public clients only and rejects any confidential client response.

A scope challenge is surfaced rather than silently granting access. The next authorization attempt unions the previously configured scopes with the specific scopes requested by the server; `scopes_supported` metadata alone does not trigger broad consent. A transient HTTP 5xx does not invalidate credentials; `invalid_grant` revokes the affected account. Credential-to-server binding prevents a credential issued for one MCP server/issuer from being reused with another.

Host tests can validate the protocol contract and failure handling but cannot establish live compatibility across arbitrary identity providers, real browser callback behavior, or Android/Termux OS integration. These remain external acceptance tasks.
