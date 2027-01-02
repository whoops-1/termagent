# OpenCode Hardening & Side-Thread Import Reference (Items 1–6)

Reference repo: `anomalyco/opencode` at commit `a1316180`.

1. **Fork Notice** (`packages/core/src/plugin/fork-notice.ts` → `src/session/fork-notice.ts`, wired in `src/agent/agent.ts`):
   - Detects forked sessions via `meta.parentId` or durable `branch` events while excluding `kind === 'subagent'`.
   - Injects `<fork-notice>` into `Agent.systemPrompt` (including across smart-route switches) rather than appending a synthetic message inside `SessionStore.fork()`, preserving exact forked message counts.

2. **Adaptive Thinking-Signature Fallback** (`packages/core/src/session/thinking-signature.ts` → `src/providers/thinking-signature.ts`, wired in `src/agent/agent.ts`):
   - Detects signature-rejection errors on replayed thinking blocks, remembers the affected route key (bounded to 256 routes), strips unsigned reasoning blocks while preserving signed and redacted blocks, and retries once cleanly.

3. **Case-Insensitive Path Rule Matching** (`packages/core/src/permission/policy.ts` → `src/tools/permissions.ts`):
   - Exports `pathRuleIgnoresCase()` and `normalizePathForMatch()` for `read`, `edit`, and `external_directory` rules so Windows/UNC backslashes and macOS/Windows case-folding cannot bypass deny rules, while keeping `outsideWorkspace()` strictly backed by realpath `within()`.

4. **Model-Aware Edit Tool Policy** (`packages/core/src/tool/model-policy.ts` → `src/agent/prompt-tuning.ts`, wired in `src/agent/agent.ts`):
   - Exposes `apply_patch` (hiding `edit_file`/`write_file`) for GPT-5+/GPT-6+ models (excluding GPT-4/`oss`), hides `apply_patch` for recognized non-patch model families when `edit_file`/`write_file` exists, leaves unknown/mock models unrestricted, and respects explicit `allowedTools` and `TERMAGENT_MODEL_EDIT_POLICY=0`.

5. **Default Low Text Verbosity** (`packages/core/src/plugin/verbosity.ts` → `src/agent/prompt-tuning.ts`, `src/providers/types.ts`, `src/providers/openai-compatible.ts`):
   - Adds optional `textVerbosity` on `ProviderConfig` and defaults `verbosity: 'low'` for official OpenAI/Azure GPT-5.1–5.6, `gpt-5` (`-mini`/`-nano`), `gpt-6*`, and `openai/` / `openai.` gateway routes (excluding `-chat`/`-image`).
   - Leaves generic third-party OpenAI-compatible endpoints unset unless `textVerbosity` is explicitly configured to avoid HTTP 400 errors.

6. **Side Threads (`/btw`)** (`packages/core/src/session/side.ts` → `src/session/side-thread.ts`, wired across runtime, HTTP API, client, REPL, daemon TUI, and Web View):
   - Ephemeral read-only Q&A beside the main session (`GET`/`POST`/`DELETE /api/v1/sessions/:id/btw`).
   - Reads a snapshot of the latest session history without acquiring the main turn lock or mutating the main session transcript, keeping `/btw` usable during long active runs.
