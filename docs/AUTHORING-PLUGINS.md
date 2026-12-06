# TermAgent Plugin Authoring

TermAgent plugins are manifest-driven packages. Marketplace-installed packages are treated as declarative component bundles: TermAgent can load commands, agents, skills, MCP server definitions, and hooks from a validated package without importing arbitrary JavaScript from the package.

## Package layout

```text
my-plugin/
├── .claude-plugin/plugin.json
├── commands/
│   └── check.md
├── agents/
│   └── reviewer.md
└── skills/
    └── review/
        └── SKILL.md
```

`.termagent-plugin/plugin.json` is also accepted for native TermAgent packages. Do not ship both manifests: that is rejected as ambiguous.

## Manifest

A minimal package can look like:

```json
{
  "name": "my-plugin",
  "version": "1.0.0",
  "description": "Project-specific review helpers",
  "commands": "./commands",
  "agents": "./agents",
  "skills": "./skills"
}
```

Component paths must start with `./` and cannot contain `.` or `..` path segments. Names and versions must use the package validation rules.

### Commands

A Markdown command may contain frontmatter and a body. It is exposed as `<plugin>:<command>` and inherits the normal TermAgent permission model.

```markdown
---
description: Check the repository state
allowed-tools:
  - read_file
  - grep
---
Inspect the repository, summarize the relevant state, and report concrete findings.
```

Manifest command mappings can also provide `description`, `argumentHint`, `model`, `allowedTools`, or inline `content`.

### Agents

Agents are Markdown definitions exposed as `<plugin>:<agent>`. The supported metadata is the same metadata TermAgent already understands for custom agents: prompt, model, tools, disallowed tools, skills, mode, and description.

### Skills

Plugin skills are prompt-only and namespaced as:

```text
<plugin>@<marketplace>:<skill>
```

The skill body is not inserted into the base system prompt. Discovery exposes metadata; the body is loaded only through the normal skill invocation boundary.

### MCP and hooks

MCP definitions may declare stdio (`command`, `args`, `env`, `cwd`) or Streamable HTTP (`type: \"http\"`, `url`, optional `headers`) and receive plugin provenance. They use the runtime-owned MCP manager and the same PermissionGate as built-in tools. Plugin HTTP header values are stored in the owner's config as plaintext with owner-only file permissions; do not place long-lived secrets in distributable plugin manifests. The current MCP client does not provide interactive OAuth or the deprecated HTTP+SSE transport. Hooks are declarative command hooks routed through the existing permission gate. Never rely on arbitrary package startup code for marketplace behavior.

## Marketplace distribution

A marketplace entry refers to the plugin package with a relative source:

```json
{
  "name": "my-plugin",
  "source": "./plugins/my-plugin",
  "version": "1.0.0",
  "strict": true
}
```

Remote marketplace sources are integrity checked and may require explicit trust approval. Plugin content is copied into TermAgent's private installation cache before activation.

## Security requirements

Keep plugin packages deterministic and self-contained. Do not use symlinks to escape the package root. Do not rely on runtime network downloads. Keep secrets out of manifests, commands, agent prompts, and MCP configuration. Marketplace-installed arbitrary JavaScript is intentionally not imported by the declarative component loader.

Legacy `.js` and `.mjs` plugins remain available from local `.termagent/plugins` directories for compatibility. They are executable code, so treat them as trusted local code and review them before sharing a project.

## Test before publishing

At minimum:

```sh
npm run build
npm test
termagent --doctor
```

Then test install, enablement, discovery, invocation, update, disablement, and removal in a disposable project. Phase 11's end-to-end fixture in `tests/phase11-end-to-end.test.mjs` is the established lifecycle test in this repository.

## Local provider-registration plugins (Phase 14J-D6)

Legacy local `.js` and `.mjs` modules can register provider descriptors and adapters through the existing provider registry. This is separate from marketplace component bundles: marketplace-installed packages remain declarative and are not imported as arbitrary JavaScript.

Opt in to provider registration by listing the exact module path in `.termagent/config.json`:

```json
{
  "plugins": [".termagent/plugins"],
  "trustedProviderPlugins": [".termagent/plugins/my-oauth-provider.mjs"]
}
```

A local plugin can register a descriptor that selects an existing adapter:

```js
export default ({ registerProviderDescriptor }) => {
  registerProviderDescriptor({
    id: 'my-openai-compatible-service',
    label: 'My API Service',
    kind: 'custom',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['oauth'],
    oauth: {
      authorizationUrl: 'https://identity.example.com/authorize',
      tokenUrl: 'https://identity.example.com/token',
      clientId: 'public-client-id',
      redirectUri: 'http://localhost:1457/callback',
      scopes: ['models:read']
    }
  })
}
```

For a genuinely new protocol, register a validated adapter descriptor and its factory with `registerProviderAdapter`, then register provider descriptors that select that adapter. Provider descriptor and adapter validation remains owned by `src/providers/registry.ts`. Typed authoring helpers are exported from `@whoops-1/termagent/provider-plugins` for TypeScript plugin projects: `defineProviderAdapter` and `defineProviderDescriptor`.

A trusted descriptor may also provide a local command-auth method. The command is a fixed argv vector (not a shell command string): TermAgent invokes the executable directly with `shell: false`, ignores stdin and stderr, and treats trimmed stdout as the credential. The executable receives the TermAgent process environment and runs with the TermAgent workspace as its working directory. It must exit successfully and produce non-empty, valid UTF-8 credential output of at most 16 KiB; NUL and control characters are rejected. The default timeout is 30 seconds; descriptor timeouts are constrained to 1–120 seconds. Attempts can be cancelled, and daemon shutdown waits for command completion. POSIX platforms terminate a detached process group with bounded TERM/KILL escalation; Windows currently guarantees only direct-child termination.

```js
export default ({ registerProviderDescriptor }) => {
  registerProviderDescriptor({
    id: 'my-command-auth-service',
    label: 'My CLI-authenticated service',
    kind: 'custom',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['command'],
    commandAuth: {
      command: ['my-service-cli', 'auth', 'print-access-token'],
      timeoutMs: 30000,
      label: 'Sign in with my-service-cli'
    }
  })
}
```

The command and all arguments remain daemon-side and are omitted from the provider descriptor catalog returned to clients. Standard output, stderr, process arguments and environment values are not included in command-attempt status responses. Start/status/cancel require `provider:manage`; paired devices without owner-approved management scope cannot invoke the command or inspect an attempt. The generated credential is stored as a normal provider API-key account and attached to the originating profile through the existing credential/profile/router lifecycle. Attempts are process-local and end on daemon restart; credentials already stored remain available.

**Command-auth trust boundary:** registering this configuration requires an explicitly trusted local provider plugin. `shell: false` prevents TermAgent from performing shell expansion; it does not make the executable safe. A configured executable can run arbitrary code with the TermAgent user's operating-system permissions and inherited environment, including secrets available to the daemon. Its argv may also be visible to local operating-system process-inspection tools while running; never put secrets in argv. Only configure commands from reviewed plugins you fully trust. The allowlist is not a sandbox.

The exact trusted module path must be a regular `.js` or `.mjs` file discovered in one of the configured plugin directories. Relative paths are resolved from the project working directory; absolute paths are accepted. The module is loaded before the second configuration hydration in daemon and standalone terminal startup so trusted OAuth, device-code and command-auth descriptors are available while existing credential references and routes are resolved.

**Security:** `trustedProviderPlugins` gates the provider-registration callbacks only. It does not sandbox JavaScript. All legacy local JS plugins are imported in-process and run with TermAgent's process privileges. Treat every local JS plugin as fully trusted executable code, regardless of whether it is in `trustedProviderPlugins`; the allowlist is not a defense against deliberately malicious plugin code. Review plugin source before enabling it.
