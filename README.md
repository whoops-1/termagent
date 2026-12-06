# TermAgent

> A terminal-first coding agent for Node.js, Termux, and ARMv7 Android.

TermAgent is a lightweight coding agent that brings persistent sessions, tool use,
repository-aware context, multiple model providers, plugins, MCP, sub-agents,
and a responsive terminal UI into one Node.js CLI.

It is designed for environments where heavy native runtimes are a bad bargain,
especially Termux on older Android devices.

## Install

### npm

```sh
npm install -g @whoops-1/termagent
termagent
```

TermAgent requires **Node.js 22 or newer**.

### From a local checkout

```sh
npm install
npm run build
npm link
termagent
```

### Termux / Android

TermAgent is intentionally Node-only at runtime. It does not require an extra terminal UI runtime, `node-pty`, SQLite native addons, or architecture-specific `.node`
modules.

For a prebuilt release bundle, the release system selects a target-specific
archive first and falls back to a source build when no compatible prebuilt is
available.

After installation on the device:

```sh
termagent-device-smoke
```

This checks the Node version, platform/architecture, startup path, and the
absence of native production addons.

## Quick start

Start TermAgent in any repository:

```sh
termagent
```

Inside the terminal UI, use `/provider` to configure a model, `/theme` to select
a visual theme, and `/help` to see the full command surface.

You can also start directly with a saved session:

```sh
termagent --resume <session-id>
```

For scripting or integrations, TermAgent can expose a local HTTP/SSE service:

```sh
termagent --serve
```

## Why TermAgent

### One terminal workflow

The same session can inspect files, search the repository, edit code, run shell
commands, call MCP tools, delegate bounded tasks, verify changes, and keep the
conversation on disk.

### Model-neutral providers

TermAgent supports OpenAI-compatible endpoints plus native provider adapters for
OpenAI, Anthropic, Gemini, Google Vertex (Gemini and Claude), and Amazon Bedrock. Azure OpenAI Chat Completions can use an
API key or Microsoft Entra identity from an existing Azure CLI sign-in (`az login`).
Amazon Bedrock uses its native ConverseStream protocol and supports either a Bedrock
Bearer API key or AWS SigV4 with credentials resolved through the AWS CLI. Temporary
Entra/AWS/Google ADC credentials are used in memory and are not stored in provider profiles.
Provider profiles can be switched during a session, and routing can separate planning,
building, verification, and specialist work.

For Azure OpenAI, create a provider profile with the resource endpoint
`https://<resource>.openai.azure.com/openai/v1`, choose **Microsoft Entra ID (Azure CLI)**,
and sign in with `az login`. The Azure deployment name is the profile model ID.

For Google Vertex, install the Google Cloud CLI in the same environment that runs TermAgent and run
`gcloud auth application-default login`. Create a profile using **Google Vertex AI · Gemini** or
**Google Vertex AI · Claude**, then enter the Google Cloud project ID, Vertex location (for example,
`global` or `us-central1`) and a model enabled for that project. TermAgent obtains short-lived ADC
tokens through `gcloud auth application-default print-access-token`; tokens are cached only in
memory. The selected project is also sent as `x-goog-user-project`, so the identity may need
`serviceusage.services.use` on that project.

Vertex model discovery uses the project-scoped Model Garden publisher catalogue. Use `/models discover`
(or **Discover models** in the provider profile view) to inspect Google or Anthropic publisher models;
version, launch-stage and Model Garden action metadata are descriptive. A catalogue entry does not
guarantee that the selected project, location, billing account or IAM principal can invoke it.
The Web View's **Google Vertex tools** panel also provides text embeddings, Gemini Embedding 2
multimodal embeddings (image, PDF, video and audio), and Imagen image generation. Generated images
are saved under `.termagent/generated/vertex/` in the workspace and served back through an
authenticated image route rather than returned as base64 in the API response.

The same panel exposes Vertex platform management: endpoint inventory/create/update/delete,
model deployment/undeployment and deployed-model scaling changes; Model Registry model inventory;
tuning-job create/list/get/cancel/rebase; long-running operation polling; Model Garden publisher
model details, EULA status/acceptance and enablement; and IAM policy/permission inspection. Mutations
require `provider:manage`; inventory and inspection require `provider:read`. Request bodies are
validated and constrained to the configured project/location. Real Google Cloud IAM permissions,
model availability, regional quota and billing still determine whether an operation succeeds.

For Amazon Bedrock, use a regional Runtime endpoint such as
`https://bedrock-runtime.us-east-1.amazonaws.com` and the Bedrock model or inference-profile
ID. Choose **AWS IAM Identity Center / IAM via AWS CLI** for SigV4; AWS CLI v2 with the
`configure export-credentials` subcommand must be installed on TermAgent's `PATH` and
configured first (for IAM Identity Center, sign in with `aws sso login`). Set
`AWS_PROFILE` before starting TermAgent to select a named profile. The adapter calls
`aws configure export-credentials --format process` with fixed arguments and performs
SigV4 signing locally. Alternatively, choose environment-variable authentication with
`AWS_BEARER_TOKEN_BEDROCK`, or API-key authentication for a Bedrock API key. Bedrock
ConverseStream supports text, tools, reasoning, image and document inputs, native token
counting, and foundation-model/system/application-inference-profile discovery. The profile
must use a Bedrock Runtime regional endpoint and a model or inference-profile ID enabled for
that account and region.

### Repository-aware context

The repository map combines file structure, symbols, imports, references,
content retrieval, and bounded context budgets. Its structural cache uses
SHA-256 content identity and a persisted, incrementally invalidated dependency
graph. Dependency-free language-aware fallbacks cover TypeScript/JavaScript,
Python, Go, Rust, Java, C/C++, C#, Kotlin, PHP, Ruby and Swift, with Vue/Svelte
script extraction; these are structural heuristics, not full AST/type analysis.
Trusted LSP servers provide higher-fidelity semantic navigation when available. Retrieval ranks lexical hits, structural symbols, observed LSP results, fresh prior-session evidence and dependency neighbors together, while keeping stale/out-of-workspace evidence out and diagnostics advisory. The existing read-file cache skips unchanged covered ranges; a separate same-Agent-run preflight gate reuses completed grep/glob/repo-map pages, allows valid pagination, and invalidates after successful workspace-changing operations. It is not persisted across user turns. The cache stays outside the project and remains suitable for Termux.

### Persistent sessions

Sessions are stored as JSONL event streams with resumable conversation state.
TermAgent also supports checkpoints, restore, branching, undo/redo, durable tasks,
and prompt queues.

### Coding-agent tools

The built-in tool surface includes file read/write/edit, grep, glob, shell,
git, repository mapping, todo management, verification, tasks, questions,
background work, sub-agents, and MCP.

### Language Server Protocol

TermAgent can connect to explicitly configured language servers for diagnostics,
definitions, references, document symbols and workspace symbols. Add a server
under `lsp` in `$HOME/.termagent/config.json` or a workspace's
`.termagent/config.json`. User-level definitions are available immediately;
project definitions stay inactive until the workspace is explicitly trusted:

```sh
termagent lsp list
termagent lsp status
termagent lsp trust
termagent lsp untrust
```

Project trust is stored in the user's private TermAgent trust store. Registered
servers start lazily when a matching source file is synchronized or queried;
TermAgent does not auto-install language servers or execute project LSP
project-defined commands before trust. The built-in catalog lists 34 OpenCode-documented
server families; project-local Node binaries are only activated after trust. On Termux,
`lsp list` shows verified `pkg` package hints where available without installing them. See [`docs/protocol/LSP-MANAGER.md`](docs/protocol/LSP-MANAGER.md)
for configuration fields, trust semantics and process boundaries.

### Web tools

TermAgent includes `web_fetch` for public HTTP(S) pages and a zero-setup
`web_search` keyless chain (Exa MCP, DuckDuckGo HTML and DuckDuckGo Lite).
Search also supports dedicated Exa, Firecrawl, Parallel, Tavily, TinyFish,
Brave, Jina, Ollama, You.com, Bing, Mojeek and Linkup adapters, plus explicit-only
AnySearch/Keenable, self-hosted SearXNG and a generic JSON endpoint. Select one provider with `TERMAGENT_WEB_SEARCH_PROVIDER`, use
`auto` for an explicit configured-provider fallback chain, or set it to
`none` to disable search. Provider credentials are independent: TermAgent
never borrows a model-provider key for search, and the permission prompt
identifies the provider or chain that will receive the query.

Both tools use the dedicated `network` permission and ask before outbound
requests, including in `auto` mode. Network `deny` is a hard stop unless an
explicit allow rule applies. `web_fetch` is restricted to public standard-port
HTTP(S), pins validated DNS addresses, rechecks same-site redirects, supports
Markdown/text/raw-HTML output, compressed textual responses and bounded
paging/timeouts, and caps decoded responses at 2 MiB. It does not send cookies or browser credentials and does
not fetch private/local hosts or binary downloads. Large page results use the
existing managed tool-output storage. See
[`docs/protocol/WEB-TOOLS.md`](docs/protocol/WEB-TOOLS.md) for provider setup,
security boundaries and limits.

### Interactive TUI

The terminal interface is state-driven and keyboard-first, with:

- multiline editing, history, paste, completion, and Vim-style editing
- independent transcript scrolling and tool/reasoning inspectors
- semantic command/model/theme pickers with keyboard and mouse support
- permission and question dialogs
- responsive composer and status surfaces
- queued prompts while the agent is working
- semantic Markdown rendering with tables and code blocks
- responsive banners, themes, and banner-only ambient effects

Normal input stays available while the agent works. Only the explicit interrupt
control cancels the active turn.

## Sessions and queues

Prompt state belongs to the session runtime rather than the renderer. A prompt can
be draft, queued, executing, completed, cancelled, or failed.

Queued prompts can be inspected, edited, reordered, or removed. When the active
turn finishes, the next queued prompt is executed automatically.

Useful commands:

```text
/sessions
/resume <id>
/checkpoints
/checkpoint
/restore <id>
/queue
/queue prompt <text>
/queue clear
```

## Agent modes

Use:

```text
/build
/plan
/explore
```

Build can modify the project. Plan and Explore are read-only modes.

`/auto <task>` runs a bounded autonomous workflow that can inspect, plan,
implement, verify, recover from failures, and stop on semantic no-progress.

## Providers

The simplest setup is the interactive provider manager:

```text
/provider
```

Provider configuration can also come from the environment. For OpenAI-compatible
services, the commonly used variables are:

```sh
export OPENAI_API_KEY=...
export OPENAI_BASE_URL=https://api.openai.com/v1
export OPENAI_MODEL=...
```

Configured provider profiles, fallbacks, variants, routing, and smart routing live
in the normal TermAgent configuration rather than inside the transcript.

## Plugins, marketplaces, and skills

TermAgent supports JavaScript plugins and declarative marketplaces with integrity,
trust, dependency, update, and lifecycle controls.

Pure skill registries are separate from executable plugins and use descriptor-first
discovery with SHA-256 integrity pins and stale-cache protection.

Useful commands include:

```text
/plugins
/marketplace
/skills
/skill-registry
/doctor
```

### MCP servers

TermAgent can connect MCP servers over stdio or Streamable HTTP. Add a server from the terminal with `/mcp add <name> <json-config>`, or configure the `mcp` object in `.termagent/config.json`. For example:

```json
{
  "mcp": {
    "local-tools": {
      "type": "stdio",
      "command": "node",
      "args": ["./mcp-server.js"]
    },
    "remote-tools": {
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

Use `/mcp list`, `/mcp connect <name>`, `/mcp disconnect <name>`, `/mcp reconnect <name>`, `/mcp remove <name>`, and `/mcp auth <name>` to manage servers. MCP OAuth uses Authorization Code + PKCE S256 for remote Streamable HTTP servers. The example uses an authorization server that advertises public Dynamic Client Registration; alternatively set `oauth.clientId` for a pre-registered public client, or `oauth.clientMetadataUrl` when the authorization server advertises Client ID Metadata Document support. A complete browser redirect URL is pasted back into the terminal; TermAgent does not currently start a local callback listener. Connected MCP tools use the normal write/edit permission policy.

OAuth access and refresh tokens are stored in TermAgent's existing credential store and referenced from MCP config by an opaque `credentialRef`. Do not put client secrets or tokens in MCP configuration; the validator rejects those fields. Static `headers` remain supported when OAuth is not configured and are stored as plaintext in the owner-only config file. Token storage is also plaintext at rest under the existing owner-only credential-store permissions, not an encryption-backed vault. See `docs/protocol/MCP-OAUTH.md` for configuration options, scopes, daemon API and security behavior.

When a connected server advertises resources or prompts, TermAgent exposes read-only helper tools to list/read resources and list/render prompts. Prompt entries are also available as namespaced slash commands such as `/mcp:remote-tools:summarize`; both standalone and daemon-attached terminals execute them through the daemon-owned MCP manager. Resource and prompt content is external untrusted data, bounded and sanitized before it is shown to the model. The authenticated daemon API exposes `GET /api/v1/mcp/prompts` and `POST /api/v1/mcp/prompts/get` with `provider:read` scope. Per-resource subscriptions use the 2026-07-28 `subscriptions/listen` filter or the legacy `resources/subscribe` and `resources/unsubscribe` requests, with desired subscriptions restored on reconnect. The daemon exposes status, subscribe/unsubscribe and a bounded metadata-only update feed through `provider:read`/`provider:manage` routes and typed SDK methods. Legacy `2025-11-25` connections advertise the active workspace as an MCP root and answer `roots/list` over stdio or Streamable HTTP; set `roots: false` per server to withhold the workspace path. The 2026-07-28 roots input-request flow is not yet advertised. Only legacy `roots/list` is handled as a server-originated request; other server requests receive `-32601`. Remote MCP server tools remain write/edit-risk operations regardless of server-supplied annotations. Sampling, elicitation, MCP Tasks, modern Roots input requests, typed structured-content results, the deprecated standalone HTTP+SSE transport and a dedicated Web View MCP/OAuth panel remain future work. See `docs/protocol/MCP-RESOURCES-PROMPTS.md`, `docs/protocol/MCP-RESOURCE-SUBSCRIPTIONS.md` and `docs/protocol/MCP-ROOTS.md`.

Authoring guides and examples live under `docs/`.

## Headless API

Run the local service with:

```sh
termagent --serve
```

The default listener is loopback-only (`127.0.0.1:4096`). Local use needs no
pairing. A legacy `--token` is still supported for loopback-only integrations.

For a remote browser, prefer a TLS-terminating reverse proxy and keep TermAgent
bound to loopback:

```sh
termagent --serve \
  --host 127.0.0.1 \
  --port 4096 \
  --require-pairing \
  --public-origin https://agent.example.com
```

The proxy must terminate HTTPS, keep the upstream listener private, and preserve
the public `Host` header. TermAgent validates the configured HTTPS origin and
does not trust forwarded client-IP headers for authentication or rate limiting.

TermAgent can also terminate TLS directly:

```sh
chmod 600 ./server.key
termagent --serve \
  --host 0.0.0.0 \
  --port 4096 \
  --allow-remote \
  --tls-cert ./server.crt \
  --tls-key ./server.key \
  --public-origin https://agent.example.com
```

Remote binds require explicit `--allow-remote`, a certificate/key pair, and an
HTTPS `--public-origin`. A one-time pairing code is printed to the server
terminal. Enter it in the Web View to issue a 30-day device token. The code is
single-use and expires after five minutes. Device tokens stay in browser memory;
only token hashes are persisted in the owner-only auth store under
`~/.termagent/server-auth/` by default. Use Runtime → Revoke this device to
revoke the current browser. Revoking a different device currently requires
stopping the server and removing that device's record from the auth-state file
before restarting.

`--auth-store <file>` overrides the auth-state path. The main server settings
also support `TERMAGENT_SERVER_HOST`, `TERMAGENT_SERVER_PORT`,
`TERMAGENT_SERVER_TOKEN`, `TERMAGENT_SERVER_ALLOW_REMOTE`,
`TERMAGENT_SERVER_REQUIRE_PAIRING`, `TERMAGENT_SERVER_TLS_CERT`,
`TERMAGENT_SERVER_TLS_KEY`, `TERMAGENT_SERVER_PUBLIC_ORIGIN`, and
`TERMAGENT_SERVER_AUTH_STORE`.

Local health check:

```sh
curl http://127.0.0.1:4096/health
```

In pairing mode, API/runtime data (including health) requires a bearer token.
The service exposes sessions, prompts, messages, events, tasks, models, agents,
skills, tools, diffs, checkpoints, and streaming events. The `termagent/client`
export provides a typed JavaScript client for the API.

## Safety and reliability

TermAgent keeps runtime state and presentation state separate. Important runtime
boundaries include:

- bounded shell output and UTF-8-safe truncation
- process-group cleanup and descendant termination on POSIX
- timed managed stdin writes
- bounded task workers and recursive cancellation
- provider retry limits and stream-idle detection
- semantic repeated-tool/no-progress guards
- explicit permission gates for shell, filesystem, Git, MCP, and external paths
- asynchronous LSP diagnostic truth states
- durable task, queue, checkpoint, and verification events

## Mobile release path

Release artifacts are target-labelled for:

```text
android-armv7
android-arm64
linux-armv7
linux-arm64
linux-x64
```

Release builds produce deterministic archives, `SHA256SUMS`, and a release
manifest. The installer prefers a checksum-verified prebuilt archive and uses a
source-build fallback when necessary.

Build a local release set with:

```sh
npm run release:build
```

Run the real device check with:

```sh
npm run device:smoke
```

## Development

```sh
npm install
npm run build
npm test
npm run device:smoke
```

For focused work, run the relevant test file directly:

```sh
node --test tests/<focused-test>.test.mjs
```

Implementation history, phase reports, upstream studies and verification captures are kept under `docs/` so the repository root stays focused on the project entry points.

## Documentation

- `docs/SETUP.md` — local setup, providers and credential handling
- `ARCHITECTURE.md` — runtime ownership and architectural boundaries
- `docs/REPO-STRUCTURE.md` — repository organization and module ownership
- `TODO.md` — selected roadmap and acceptance gates
- `docs/CONFIGURATION.md` — configuration reference
- `docs/DEVICE_TEST.md` — Termux/Android verification procedure
- `docs/testing/PHASE_TEST_STANDARD.md` — focused, repository-wide and release verification standard
- `docs/AUTHORING-PLUGINS.md` and `docs/AUTHORING-SKILLS.md` — extension authoring
- `docs/protocol/` — public protocol and integration contracts
- `docs/phases/` and `docs/research/` — implementation records and upstream analysis

## Project status

The selected Phase 16 host implementation now includes LSP process/configuration
and navigation support (16A), web search/fetch and orchestration (16B), and the
Phase 16D repository-intelligence work: content-addressed analysis, incremental
graph invalidation, broader language coverage, retrieval evidence fusion and
exploration-aware duplicate-search prevention.

The next selected capability is Phase 16E (memory and project knowledge). The
remaining acceptance work includes the full repository test run, larger-repository
performance/memory testing, live external web-provider checks, and repeatable
physical Termux/Android validation. See `TODO.md` for exact gates; a host-focused
pass is not a substitute for device acceptance.

## License

MIT.
