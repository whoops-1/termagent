# Security Policy

## Reporting a vulnerability

Please do not disclose an unpatched vulnerability in a public issue.

Use the repository's private security-reporting mechanism when available, or contact the project maintainers through the private security channel listed by the repository owner.

Include:

- affected version or commit
- reproduction steps
- expected and observed behavior
- impact
- any known mitigation

Do not include secrets that are not required to reproduce the problem.

## Credential handling

Provider API keys should preferably be supplied through environment variables or TermAgent's separate credential store. New API keys are stored in `~/.termagent/credentials.json`, outside project configuration, with directory mode `0700` and file mode `0600`; provider profiles retain opaque references. Legacy raw profile keys are migrated write-before-delete. The runtime-owned credential service exposes metadata-only account operations and an atomic, bounded audit log; audit records never include secret values, labels, endpoints or request bodies. Daemon reads require `provider:read`; credential/profile mutations require `provider:manage`. Newly paired devices receive read access but are not granted management scope by default; an owner must approve elevation in the daemon owner's terminal. Provider profile APIs accept an explicit metadata allowlist and reject credential-bearing write fields. Read projections omit raw keys, headers and arbitrary extra values, sanitize endpoint URL userinfo/query/hash, and retain only known capability/provenance/variant metadata. Profile deletion responses never serialize the removed configuration record. Profile-to-account attachment requires matching provider identity. Router replacement is validated before publication; failed replacement restores the previous config, and in-flight turns retain their immutable route snapshot. The current Termux store is plaintext at rest and is not an Android Keystore or encryption-backed vault: processes running under the same Android UID can read it. Credential store version 3 also holds OAuth access and refresh tokens under the same owner-only file permissions; public account/profile/audit projections omit token values. OAuth uses Authorization Code + PKCE S256 with a public client ID only; no client secret is accepted. State and verifier remain in daemon memory, pasted callback URLs are submitted only in authenticated request bodies, and callback URLs/codes/token responses must never be logged. Token refresh is serialized per credential across processes, token updates use compare-and-swap, `invalid_grant` revokes the record, and expired credentials fail closed. This protects against accidental cross-client disclosure, not against another process running under the same UID. Environment auth persists only the variable name, not the value. Never place live credentials in source files, tests, examples, logs, screenshots, or bug reports.


## Web access and fetched content

`web_search` and `web_fetch` send request data to public network services and
therefore use the dedicated `network` permission action. Calls force an
operator prompt even in `auto` mode; `deny` mode blocks network access unless
an explicit matching allow rule exists. Search queries are sent to the selected
search provider. Search API keys are sent only to the explicitly configured
provider endpoint, are redacted from transport errors and normalized result
fields, and are never inferred from an unrelated model-provider credential.
Custom public search endpoints require HTTPS; redirects are rejected.

`web_fetch` accepts only HTTP(S) on standard ports and refuses embedded URL
credentials, localhost, local/internal names, metadata hostnames, and private
or special-use addresses. It validates every DNS answer, rejects the host if
any answer is unsafe, pins the selected validated IP for the connection while
retaining the original hostname for HTTP Host/TLS SNI, and manually validates
same-origin redirects. Response bodies are bounded to 2 MiB, requests time out,
and binary/unknown MIME types and non-identity content encodings are rejected.
No browser cookies, ambient account credentials or arbitrary request headers
are sent. Forward proxies are not supported in this increment because they
would alter the destination trust boundary.

Fetched page content and search result snippets are external, untrusted data.
They may contain prompt-injection attempts and must be treated as evidence,
not instructions. The tool output is preserved through the existing bounded
`ToolOutputStore` projection. URL query parameter values are redacted in source
metadata. Authenticated/private services should use dedicated authenticated
MCP integrations rather than generic web fetching. See
[`docs/protocol/WEB-TOOLS.md`](docs/protocol/WEB-TOOLS.md).

## MCP server trust and permissions

MCP servers are external code or services selected by the workspace/user or supplied by an installed plugin. Tool descriptions, annotations, schemas, and server claims are untrusted input. TermAgent therefore classifies every discovered MCP tool as a write-risk, unsafe-concurrency operation with the normal `edit` permission action; a remote `readOnly` annotation cannot downgrade that decision. Calls still execute through the shared ToolRegistry and PermissionGate. MCP server names are namespaced, tool-name collisions are disambiguated, tool catalogs are bounded/paginated, and only the owning server registration can be replaced or removed during refresh/disconnect.

Local stdio servers run as child processes with the TermAgent user's OS privileges. Streamable HTTP endpoints and custom header values are explicitly supplied through MCP configuration. Configuration files containing header values are written with owner-only directory/file permissions (`0700`/`0600` on POSIX), but values are plaintext at rest, not encrypted. Do not place credentials in source code, logs, examples, or issue reports. User-supplied MCP configuration cannot set plugin provenance; plugin-managed definitions retain provenance assigned by TermAgent.

Remote Streamable HTTP MCP OAuth uses Authorization Code + PKCE S256 and public clients only. Authorization-server metadata must explicitly advertise PKCE S256 and token-endpoint public-client authentication (`none`); confidential client secrets are rejected. The flow binds state, callback origin/path, issuer, OAuth resource and the persisted credential identity to the MCP server name, canonical URL and authorization-server issuer. Tokens are added only to requests for that exact configured server. Access/refresh tokens are stored by the existing owner-only provider credential service and the MCP config retains only non-secret OAuth metadata plus an opaque `credentialRef`; API status/list/completion projections never include token values. Callback URLs/codes are submitted in authenticated request bodies, and OAuth state/verifier are memory-only. Refresh reuses the existing cross-process credential lock and compare-and-swap rotation. `invalid_grant` revokes the credential; insufficient-scope responses are surfaced and do not silently widen permissions. The underlying credential file remains plaintext at rest (same-UID processes can read it); filesystem permissions are not encryption. The CLI currently uses a user-pasted full redirect URL rather than a local callback listener. The deprecated HTTP+SSE transport and Web View OAuth management panel remain unsupported; live external authorization-server and physical Termux/Android acceptance are still required.

MCP resource and prompt catalogs, prompt metadata, and `resources/read`/`prompts/get` results are external untrusted input. TermAgent applies cursor/page/item and output-size limits, validates identifiers/arguments, removes ANSI/terminal control sequences, omits unsupported binary/image/audio blocks, and marks the resulting content as untrusted. Catalog/list/read helper tools are read-only only because their operations do not mutate the remote server; this exception does not apply to tools returned by the MCP server, which remain write/edit-risk and use the normal PermissionGate. Prompt text fetched over daemon APIs is returned only after `provider:read` authorization and is submitted to the agent as user content, never as system/developer instructions.

Per-resource MCP change subscriptions validate resource URIs (maximum 4096 characters, no whitespace/control bytes), require a valid modern subscription acknowledgement, correlate notifications to the acknowledged request ID and restrict updates to the URI filter the server actually honored. Legacy update notifications are accepted only for URIs locally subscribed through `resources/subscribe`. The manager exposes only bounded metadata (`server`, `uri`, timestamp and process-local sequence) in a 256-entry in-memory feed; it does not copy resource contents into the feed. Status/feed routes require `provider:read`; subscribe/unsubscribe routes require `provider:manage`. Subscription state and update history are volatile and do not survive daemon restart.


## MCP Roots

Legacy MCP Roots exposes the active workspace's absolute path to a configured MCP server. It is a path hint, not a direct filesystem grant; all local file operations still depend on the server's advertised tools and TermAgent's existing permission boundary. Roots are enabled by default for legacy protocol compatibility and can be disabled per server with `roots: false`. TermAgent does not advertise the legacy Roots capability to 2026-07-28 servers until its newer input-request flow is supported. Review the configured server's trust and transport before allowing it to receive the workspace path. See `docs/protocol/MCP-ROOTS.md`.

## Skill content and command-template execution

TermAgent does not statically scan or pattern-classify `SKILL.md` Markdown. Skills are user-selected instruction content; the source and author are the user's trust decision. A skill is not treated as executable plugin code merely because its Markdown mentions a command, script tag, credential path, or prompt-injection phrase. No content scanner is used to reject, hide, or warn on skill text.

This does not make skill instructions trusted or grant them execution privileges. Human/model invocation rules (`user-invocable` and `disable-model-invocation`) remain enforced. Pure-registry skills retain explicit trust confirmation, source/version/digest identity, local and remote revocation checks, bounded transport and content size, and realpath containment. Local skill loads require a regular `SKILL.md` beneath its configured root and verify that its digest has not changed since discovery. Tool calls made after a skill is loaded still enter the ordinary tool registry and permission path; skill text cannot bypass the `PermissionGate` by declaring an instruction to do so.

Custom-command `!` shell interpolation must use an injected authorized runner. The production CLI routes it through the registered `bash` tool and `ToolRegistry.execute()`, which applies the normal `PermissionGate` policy before invoking the managed shell. Interpolation without an authorized runner fails closed; it no longer starts `sh -lc` directly. `@file` references are restricted to regular files whose resolved real paths remain inside the workspace, preventing a workspace symlink from exposing an outside file. Marketplace plugin code remains a separate trust domain: local executable JS plugins run with TermAgent process privileges and must be treated as trusted code.
