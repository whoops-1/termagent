# OpenCode Four-Feature Import Reference

Reference repo: `anomalyco/opencode` at commit `a1316180`.

1. **Tool-input JSON repair** (`packages/core/src/plugin/tool-input-repair.ts` → `src/tools/input-repair.ts`, wired in `src/tools/registry.ts`):
   - Repairs stringified objects/arrays, numeric/integer/boolean strings, nullable/union narrowing, local `$defs`/`definitions` `$ref`s, positional tuples, typed dictionaries, single-item array wrapping, optional bare `null`/`{}` placeholders, and safe `cwd → workdir` renaming when the schema defines `workdir`.
   - Resolves safe harness aliases (`Bash`, `shell`, `Shell` → `bash`) only when no tool with that name exists, prepending a `<tool-repair>` note and running `PermissionGate` on the canonical tool.
   - Deliberate safety hardening: `stripUnknown` defaults to `false` inside `ToolRegistry.execute` so security-strict `additionalProperties: false` tools (such as `notify_owner` rejecting recipient arguments) keep rejecting unexpected fields.

2. **Model-family prompt tuning** (`packages/core/src/plugin/optimize.ts` → `src/agent/prompt-tuning.ts`, wired in `src/agent/agent.ts`):
   - Concise, original guidance for `claude`, `gpt`, `gemini`, `kimi`, and `meta` families (no proprietary prompt text copied).
   - Catalog `family` takes sole precedence over `id`/`name` substrings so unrelated names do not false-match.
   - Controlled via `TERMAGENT_MODEL_PROMPT_TUNING` (default enabled; set to `0`/`false`/`off` to disable).

3. **Home-directory user memory** (`packages/core/src/plugin/home-memory.ts` → `src/context/home-memory.ts`, wired in `src/runtime/state-root.ts`, `src/agent/agent.ts`, HTTP API, client, CLI, and Web View):
   - Cross-project workspace under `<stateRoot>/home-memory/` (`~/.termagent/home-memory/` by default; override via `TERMAGENT_HOME_MEMORY_ROOT` or disable via `TERMAGENT_HOME_MEMORY=0`) with `memory/`, `memory/projects/<slug>/`, `docs/`, `scripts/`, and `state.json`.
   - Injects a compact reference pointer into the system prompt instead of auto-loading note bodies.
   - Enforces path & `realpath` symlink containment, `0o600` atomic writes, 64 KB per-note cap, and daily maintenance watermark/transcript truncation.
   - Exposed via `/home-memory` (leaving existing project-scoped `/memory` untouched).

4. **Managed git worktrees** (`packages/core/src/worktree.ts`, `packages/core/src/worktree/*` → `src/runtime/worktrees.ts`, wired in `src/runtime/state-root.ts`, HTTP API, client, CLI, and Web View):
   - Stores isolated worktrees under `<stateRoot>/worktrees/<project-hash>/` (override via `TERMAGENT_WORKTREES_ROOT`) with a durable `0o600` atomic JSON manifest reconciled against `git worktree list --porcelain`.
   - Uses `execFile('git', [...])` with strict name and ref validation (zero shell interpolation), collision suffixes up to `-10`, and root worktree removal protection.
   - Exposed via `/worktree [list|create|remove|prune]`.
