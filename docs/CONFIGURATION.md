# Configuration

TermAgent reads project configuration from `.termagent/config.json` and supports environment-variable overrides for provider/runtime values.

Common settings include:

- provider and model selection
- provider profiles
- role-based routing
- approval policy
- shell and output limits
- context token limits
- compaction thresholds
- repository-map limits
- fallback providers
- plugins and MCP servers

Keep secrets in environment variables or local files excluded from version control.

## Phase 5 controls

### Keybindings

`keybinds` overrides prompt shortcuts without replacing the rest of the built-in map. Example:

```json
{
  "keybinds": {
    "agents": "alt+a",
    "variants": "ctrl+t",
    "commands": "ctrl+p",
    "history": "ctrl+r",
    "editor": "ctrl+g",
    "stash": "ctrl+s",
    "sessions": "ctrl+l"
  }
}
```

### Permission rules

`permissionRules` can allow, deny, or force an interactive prompt for individual tools. An optional `pattern` is matched against serialized arguments.

```json
{
  "approvals": "auto",
  "permissionRules": [
    { "tool": "read_*", "decision": "allow" },
    { "tool": "bash", "decision": "ask", "pattern": "*rm -rf*" },
    { "tool": "write_*", "decision": "allow" }
  ]
}
```

### Model variants

Provider profiles may define named variants with reasoning effort, temperature, output limits, and provider-specific extra request fields.

```json
{
  "providers": {
    "main": {
      "provider": "openai-compatible",
      "model": "example-model",
      "baseUrl": "https://example.invalid/v1",
      "apiKeyEnv": "TERMAGENT_API_KEY",
      "variants": {
        "fast": { "reasoningEffort": "low", "maxTokens": 2048 },
        "deep": { "reasoningEffort": "high", "maxTokens": 8192 }
      }
    }
  }
}
```

Use `/variants` to inspect configured variants and the configured variant shortcut to cycle them.

### Smart routing

Routing is opt-in and makes one simple-versus-strong model choice for the full turn.

```json
{
  "smartRouting": {
    "enabled": true,
    "simpleModel": "fast",
    "strongModel": "main",
    "simpleMaxChars": 160,
    "simpleMaxWords": 28
  }
}
```

The default is conservative: disabled routing uses the strong model. Code, non-text input, planning/reasoning keywords, long prompts, multi-paragraph prompts, and the first session turn stay on the strong path.

## Context capacity and memory continuity (Phase 14H)

TermAgent resolves the active request context window and output-token limit separately. The context window is the provider/model input capacity; `maxOutputTokens` and the adapter's legacy `maxTokens` are output limits. An output cap must never be interpreted as an input context window.

The context-window resolution order is:

1. `maxContextTokens` in the effective TermAgent configuration (including `TERMAGENT_CONTEXT_WINDOW` when no project/global config overrides it).
2. `contextWindow` on the selected provider profile.
3. `contextWindow` in the selected provider/model metadata (`providers.<name>.extra.contextWindow`).
4. A clearly labelled conservative 128,000-token fallback when the active route has no verified context metadata.

For example, a custom profile can provide verified route metadata explicitly:

```json
{
  "providers": {
    "my-model": {
      "provider": "openai-compatible",
      "model": "my-model-id",
      "baseUrl": "https://api.example.invalid/v1",
      "apiKeyEnv": "MY_MODEL_API_KEY",
      "contextWindow": 200000,
      "maxOutputTokens": 16000
    }
  }
}
```

The `extra.contextWindow` and `extra.maxOutputTokens` metadata fields are also accepted for catalog/provider metadata. These values must describe the selected model/route, not a generic vendor maximum. TermAgent does not assume that an unknown endpoint supports a one-million-token context. Use `/context` to inspect the active provider/model, sanitized endpoint, context-window source, output-limit source, estimated request footprint, usable budget, compaction threshold, recent-turn target, and repository-map/retrieval allocations.

`maxContextTokens` is an intentional hard override. If a previous local `.termagent/config.json` still contains `"maxContextTokens": 12000`, that value continues to cap the selected route until it is removed or changed. The current `docs/examples/termagent-example.json` no longer imposes a fixed 12,000-token limit. Environment defaults are merged first; a project/global config file overrides them.

`contextRecentTokens`, `repoMapTokens`, and `maxContextBytes` set explicit allocations when positive; `0` or omission selects automatic, model-aware allocation. Repository indexing/map/retrieval still has independent hard caps on paths, files, bytes, and prompt tokens to protect long-lived Termux/mobile processes. Those resource-safety bounds are not a cap on the model's total input context. `maxContextMessages` is deprecated and ignored; history retention and compaction are token-budget driven rather than silently truncated by message count.

The context estimator is conservative and is not a provider tokenizer. Where providers report input usage, TermAgent compares the estimate with measured usage; Anthropic cache-read/cache-write token counts are included in input occupancy. Provider-specific framing and non-text payloads can still create estimation drift, so `/context` is a diagnostic estimate rather than a billing figure.

### Memory and instruction continuity

TermAgent keeps the durable session transcript separate from the bounded active provider projection. Context checkpoints retain machine-readable state such as exploration state, evidence, task/workflow state, read coverage, loaded-skill references, and instruction paths. Read coverage is restored only after workspace/scope containment, file metadata, content hash, line count, and resource limits are revalidated. Restored file ranges are rehydrated into the prompt only within a small evidence budget.

Instruction files are loaded from global roots and the root-to-workspace ancestor chain. When tools touch deeper paths, the relevant nested instruction scope is discovered and loaded before the corresponding operation proceeds. Persisted instruction paths are restored only from the workspace or approved global roots. Skills use progressive disclosure: descriptors are cheap to keep in the base prompt, full skill text is loaded only when relevant/invoked, and previously loaded skills are restored by stable ID and content digest after a new turn or compaction. Changed or unsafe content is not blindly restored.

## Long-running execution and loop protection (Phase 14J-D21)

Interactive, autonomous and specialist runs have no implicit total tool-round/step ceiling. `maxToolRounds` defaults to `0` (unlimited), and built-in specialist roles likewise have no hidden round count. A custom agent may still declare a positive `steps`/`maxRounds` limit intentionally. Autonomous work is unlimited by default unless `TERMAGENT_AUTONOMOUS_MAX_STEPS` is set to a positive integer.

The main execution limits are opt-in or deliberately more tolerant defaults:

| Setting | Default | Behavior |
| --- | ---: | --- |
| `maxToolRounds` / `TERMAGENT_MAX_TOOL_ROUNDS` | `0` | Positive values cap total provider/tool rounds; `0` means unlimited. A project/global `.termagent/config.json` value overrides the environment-derived default. |
| `TERMAGENT_AUTONOMOUS_MAX_STEPS` | unset / `0` | Positive value caps autonomous workflow steps; otherwise unlimited. |
| `TERMAGENT_REPEAT_TOOL_THRESHOLD` | `32` | Stops a sustained sequence of identical canonical tool calls. |
| `TERMAGENT_SEMANTIC_LOOP_THRESHOLD` | `32` | Stops repeated semantic no-progress exploration rounds; accepted range 2–32. |
| `TERMAGENT_SEMANTIC_NUDGE_THRESHOLD` | `8` | Sends a strategy nudge after this many no-progress exploration rounds. |
| `TERMAGENT_SEMANTIC_CONSTRAIN_THRESHOLD` | `16` | Constrains a redundant semantic exploration action after this many rounds. |
| `TERMAGENT_READ_LOOP_ROUNDS` | disabled | Optional positive threshold (minimum 2) for consecutive read-only rounds. |
| `TERMAGENT_WRITE_LOOP_ROUNDS` | disabled | Optional positive threshold (minimum 2) for consecutive write-only rounds. |
| `TERMAGENT_WORKFLOW_NO_PROGRESS_ROUNDS` | disabled | Optional positive threshold (minimum 2) for autonomous workflow no-progress rounds. |
| `TERMAGENT_WORKFLOW_EMPTY_ROUNDS` | `3` | Maximum consecutive text-only autonomous rounds without tool calls before blocking; accepted range 1–20. |
| `TERMAGENT_WORKFLOW_REPEAT_TOOL_CALLS` | `32` | Autonomous workflow exact-call protection; accepted range 2–64. |
| `TERMAGENT_VERIFY_MAX_ITERATIONS` | `3` | Maximum failed verification attempts before autonomous workflow blocks; accepted range 1–20. |
| `TERMAGENT_GOAL_MAX_ROUNDS` | `50` | Maximum `/goal` continuation rounds before pausing automatically; accepted range 1–100. |
| `TERMAGENT_MODEL_PROMPT_TUNING` | enabled | Set to `0`, `false`, `off`, or `disabled` to suppress model-family prompt guidance. |
| `TERMAGENT_HOME_MEMORY` | enabled | Set to `0`, `false`, `off`, or `disabled` to omit the personal home-memory reference from the system prompt. |
| `TERMAGENT_HOME_MEMORY_ROOT` | `<stateRoot>/home-memory` | Override the directory backing `/home-memory` personal notes, docs, and scripts. |
| `TERMAGENT_WORKTREES_ROOT` | `<stateRoot>/worktrees` | Override the directory storing managed `/worktree` checkouts and manifests. |
| `TERMAGENT_MODEL_EDIT_POLICY` | enabled | Set to `0`, `false`, `off`, or `disabled` to expose all registered edit tools regardless of model family. |
| `TERMAGENT_DEFAULT_VERBOSITY` | enabled | Set to `0`, `false`, `off`, or `disabled` to omit default `low` verbosity for OpenAI/Azure GPT-5+/6+ models. |

Set an optional limit only when a particular environment or agent needs bounded execution. A round/step cap causes a text-only finalization request when reached; the normal default does not inject that ceiling. Semantic and exact-call protection remains active to catch clearly repetitive behavior, but read-only or write-only activity by itself is not treated as proof of a loop.

Build-mode prompts do not repeatedly receive whole-repository exploration guidance merely because exploration tracking has observed a read. Broad repository mapping is reserved for Explore mode, autonomous planning, or a concrete exploration intervention. When an exploration intervention occurs during Build mode, it explicitly tells the agent to continue implementation from current evidence and inspect only uncertainty blocking the next concrete step; it does not request a repository-wide map. The Agent is instructed to continue from current conversation, shell output, retrieved snippets and prior tool results.

## Phase 13F: tool-output storage

Oversized textual tool results are persisted outside the provider context and replaced with a bounded preview containing a stable retrieval reference. This keeps the complete result available without forcing the next model request to carry the entire output.

Configuration is stored alongside the other runtime limits:

```json
{
  "toolOutputMaxLines": 2000,
  "toolOutputMaxBytes": 51200,
  "toolOutputRetentionDays": 7
}
```

`toolOutputMaxLines` and `toolOutputMaxBytes` are the default persistence thresholds. The retention setting controls how long managed `tool_*` result files are kept. The default managed directory is `~/.termagent/tool-output`; `TERMAGENT_TOOL_OUTPUT_ROOT` can override it for tests or isolated deployments.

When a result is persisted, the model receives a reference such as `tool-output://<sha256-key>`. The normal `read_file` tool accepts that reference and can retrieve a bounded line range from the complete stored result. This is deliberate retrieval, rather than automatically injecting the full output back into context.

## Phase 13H: staged compaction and context checkpoints

Context reduction is staged. TermAgent first applies the Phase 13F tool-output bound, then micro-prunes older tool-result payloads, preserves recent complete turns, and performs full summary compaction only when the request still exceeds its usable context budget.

The active provider projection is persisted as a `context.checkpoint` event. The checkpoint stores an epoch, projection hash, summary revision, machine-owned context state, and the reduced active messages. The full session transcript remains durable and is not replaced by the checkpoint.

Machine-owned state records read coverage, managed tool-output references, active task IDs, workflow state, todo state, file mutation evidence, and continuation metadata. Read coverage is revalidated against current file identity before selected line ranges are rehydrated into the next provider context.

`/compact` remains an explicit full-compaction request. Automatic context pressure follows the staged reduction path.
## Phase 13N-D: automatic post-edit verification

Post-edit verification is an opt-in declarative hook. When enabled, a successful `write_file`, `edit_file`, or `apply_patch` batch is followed by one bounded verification run through the existing durable TaskManager. The default is disabled.

```json
{
  "postEditVerification": {
    "enabled": true,
    "command": "npm run check",
    "timeoutMs": 120000,
    "maxOutputBytes": 20000,
    "tools": ["write_file", "edit_file", "apply_patch"]
  }
}
```

Omit `command` to use the same safe project-command detection used by `verify_project`. Timeouts are capped at five minutes and persisted task output remains bounded. An automatic pass is recorded as durable verification evidence for the current mutation batch, so the agent does not repeat the same verification unless explicitly requested with `force: true`.


### Provider-reported usage and estimator diagnostics

The provider adapters normalize their native usage fields into one `ProviderUsage` contract. The normalized input fields have provider-specific semantics, so TermAgent keeps cache subsets and final-request occupancy explicit instead of assuming every provider reports the same shape:

- OpenAI-compatible routes treat `prompt_tokens` / `input_tokens` and `completion_tokens` / `output_tokens` as inclusive totals. Cache and reasoning counters are detail subsets. Common cache aliases and usage attached to `choices[0].usage` are accepted.
- Anthropic's `input_tokens` is non-cached input. Cache-read and cache-creation input are separate and are added once when TermAgent calculates inclusive input occupancy. When the stream reports `message_start` followed by `message_delta`, the final snapshot updates the initial snapshot without double counting. Beta per-iteration usage is summed for billing, while `contextTokens` reports the final iteration's context occupancy. `output_tokens_details.thinking_tokens` is a subset of output tokens.
- Gemini's input-side usage includes `promptTokenCount` plus `toolUsePromptTokenCount`; output includes `candidatesTokenCount` plus `thoughtsTokenCount`. Cached prompt tokens are a subset of prompt input. `totalTokenCount` is preferred when supplied. Available prompt/cache/candidate/tool-use modality breakdowns are retained for `/context`.

`/context` displays only the latest completed provider report in the current process. It includes the local prompt estimate and a drift percentage, but this is a diagnostic comparison, not a billing guarantee or a provider-native tokenizer. For Anthropic multi-iteration requests the drift comparison uses final-request context occupancy rather than summing all internal iteration inputs. Usage from an attempt that fails and is retried is discarded. Durable cross-session usage history, native provider tokenizers, and complete multimodal/framing accounting are not implemented yet.

## Provider identity and protocol adapters (Phase 14J-A)

Provider profiles now distinguish the service a profile represents from the wire adapter that sends requests. This is a compatibility-preserving first step: existing `provider` values such as `openai-compatible`, `anthropic`, and `gemini` continue to work, while new profiles may use the explicit `adapterId` and `protocol` fields.

- `provider` is retained as the legacy adapter selector. The provider manager continues writing it for older TermAgent versions.
- `adapterId` selects an implementation registered in `src/providers/registry.ts`. It is the authoritative transport selection when present.
- `protocol` is the adapter's declared wire protocol. A mismatch between it and the registered adapter is rejected.
- `descriptorId` identifies a registered user-facing provider descriptor. A descriptor is not itself an adapter or a claim that all models of that vendor work.
- `providerId`, `vendorId`, and `gatewayId` retain provider/service identity independently of the adapter. For example, DeepSeek can use the OpenAI Chat Completions adapter without being identified as OpenAI.
- `baseUrl` is the selected endpoint and `model` is the exact model ID sent to that endpoint.
- `authMethod`, `accountId`, and `credentialRef` separate authentication choice, account identity, and opaque credential identity. Phase 14J-D.1 supports API-key, environment-variable, and no-auth profiles. Phase 14J-D.5 adds descriptor-declared OAuth Authorization Code + PKCE S256 for registered public-client descriptors; the built-in OpenAI-compatible, Anthropic and Gemini descriptors do not currently provide OAuth client registrations. Device-code, command login, cloud identity and confidential-client flows remain unimplemented.
- `headers` and `extra` preserve provider-specific request metadata. `headers` is retained as profile data; current adapters do not apply arbitrary profile headers. Do not put secrets in `headers`: credential-bearing header names are rejected at the child-task boundary. Use the provider manager's API-key field or `apiKeyEnv` for supported authentication.
- `capabilities` and the `*Provenance` fields can carry per-model facts and where/when those facts were obtained. Omission means unknown; it does not mean unsupported. Phase 14J-A does not yet populate a dynamic model catalog from these fields.

Example: a DeepSeek endpoint explicitly using the OpenAI Chat Completions adapter:

```json
{
  "providers": {
    "deepseek": {
      "provider": "openai-compatible",
      "adapterId": "openai-compatible",
      "protocol": "openai-chat-completions",
      "descriptorId": "openai-compatible",
      "providerId": "deepseek",
      "vendorId": "deepseek",
      "model": "deepseek-chat",
      "baseUrl": "https://api.deepseek.com/v1",
      "apiKeyEnv": "DEEPSEEK_API_KEY",
      "contextWindow": 64000,
      "maxOutputTokens": 8192
    }
  }
}
```

The built-in descriptor registry currently contains only the generic OpenAI-compatible endpoint, Anthropic Messages, and Gemini native descriptors. A custom gateway/vendor identity can be recorded on a profile while explicitly selecting one of those adapters; it does not automatically register a new vendor descriptor. A future custom descriptor must be registered against an existing adapter, and a new protocol requires an actual adapter implementation.

Unknown adapter IDs now fail with `ERR_UNSUPPORTED_PROVIDER_ADAPTER`; they are no longer treated as OpenAI-compatible by default. Profiles that omit both `provider` and `adapterId` retain the historical default of `openai-compatible`. Existing profiles should continue using their current adapter IDs while a new protocol is being introduced and validated.


### Provider credential storage (Phase 14J-D.1)

New API keys are stored separately from project/global provider profiles in `~/.termagent/credentials.json`. Profiles persist only an opaque `credentialRef` and an `accountId`; the runtime resolves the key into memory when loading the profile. The credential file is written atomically with mode `0600`, and its parent directory is mode `0700`. Store mutations use a cross-process lock and reject symlinked credential files/directories.

**Storage assurance:** the current Termux implementation is owner-only plaintext storage, not encryption at rest and not Android Keystore-backed storage. Anyone or any process running as the same Android/Termux UID can read it. Environment authentication persists only the environment-variable name; the variable's value is never copied into config or the credential store. Legacy profile `apiKey` values migrate automatically on config load using write-before-delete; if migration fails, the original config remains unchanged and startup reports the failure.

The credential account API supports multiple accounts per provider identity, safe metadata listing, activation against a profile, label changes, expiry, revocation, and removal. Raw values are not returned by account-list/get metadata functions. Detached workers may resolve the persistent credential reference in the parent route and still receive the secret only through the existing one-shot FD 3 handoff. Explicit credential removal/revocation makes later resolution fail closed.

### OAuth public-client authentication (Phase 14J-D.5)

A registered provider descriptor may declare a validated `oauth` object containing HTTPS authorization/token URLs, a public client ID, a registered redirect URI, scopes and optional non-secret authorization parameters. The registry requires `authMethods` to include `oauth`; the runtime always uses Authorization Code + PKCE S256 and never accepts or sends a client secret. A profile can be saved in OAuth mode while disconnected, but it cannot become the active route until an OAuth account is connected. The Web View Connect/Reconnect action opens the provider authorization URL and then accepts the complete callback URL in a transient field. State and verifier are held only in daemon memory, attempts expire after 10 minutes and are lost if the daemon restarts. A wrong-state callback does not settle the attempt.

The credential store version 3 keeps OAuth access/refresh tokens alongside API-key accounts; metadata APIs and audit records do not expose them. The runtime refreshes a token within 60 seconds of expiry under a per-credential cross-process lock, handles refresh-token rotation, revokes on `invalid_grant`, and uses a still-valid access token on transient refresh failure. The store is still owner-only plaintext on Termux, not encrypted or Android Keystore-backed. The built-in provider descriptors do not enable OAuth by default; a descriptor registered by trusted startup/plugin code must supply its own validated public-client registration. There is no self-service provider-descriptor registration editor in this increment. Device-code, command/cloud identity, implicit grant and native automatic callback handling are not implemented.
