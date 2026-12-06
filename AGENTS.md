# TermAgent Agent Rules

Read this file, `docs/REPO-STRUCTURE.md`, `ARCHITECTURE.md`, and the relevant
sections of `TODO.md` before changing the project.

## Project principles

- TermAgent is a general-purpose coding-agent platform. Termux, Android and
  ARMv7 compatibility are first-class portability constraints, not reasons to
  omit useful capabilities.
- Preserve the dependency-free production runtime where practical. Prefer Node
  built-ins; never add a native dependency without a clear capability need,
  platform review, and documented fallback.
- Runtime services own execution and durable truth. Terminal, Web View and
  other clients own presentation only.
- Use one authoritative implementation per capability. Do not add parallel
  agent loops, session stores, permission systems, tool registries, read caches,
  provider routers or state owners.

## Mandatory research-before-implementation workflow

Do not build an existing capability from scratch.

1. Inspect the current TermAgent source, owning module, tests, contracts and
   relevant architecture/TODO records.
2. Find the closest implementation in OpenCode and/or OpenClaude on GitHub.
   Read the actual source and tests, record the inspected commit, and understand
   its state, concurrency, error, persistence and recovery semantics.
3. Compare upstream behavior with the existing TermAgent owner. Record what to
   adopt, adapt, replace or defer; do not copy a design without mapping its
   responsibilities to TermAgent's architecture.
4. Extend the existing authoritative module and add focused regression tests.
5. Update `TODO.md`, `ARCHITECTURE.md`, protocol docs and/or phase/research
   records when the change affects their contracts.

A mobile-friendly implementation must still preserve correctness, security,
recovery and useful upstream behavior. Simplification alone is not a rationale.

## Architecture and state boundaries

- The runtime owns Agent execution, tools, permissions, sessions, providers,
  tasks, context, MCP/LSP services, durable events and interaction requests.
- Clients render canonical runtime state. Never put session truth, permission
  authority, agent execution or filesystem mutation logic in a renderer.
- Classify state as `DURABLE` (persisted/replayable), `DERIVED` (rebuildable
  cache/index), `LIVE` (streamed/reconnectable from durable state), or `LOCAL`
  (presentation-only). Do not serialize live or local state as durable truth.
- Keep protocol schemas transport-neutral. HTTP/SSE and client SDKs are
  adapters around canonical commands, events and runtime services.
- Keep repository indexes and LSP observations derived and freshness-checked;
  they must not replace current file reads or independently launch servers.

## Mutation, permissions and safety

Before changing an existing file, establish fresh read evidence and validate
path containment and write preconditions. The normal order is:

`resolve → contain → validate → authorize → conditional mutation → record → invalidate`

Use the existing `PermissionGate` and mutation path. Never silently overwrite
external edits. Preflight complete batches before changing any file. Keep shell,
filesystem, Git, network and MCP risk/permission semantics explicit. Validate
external data at the boundary, bound output/time/concurrency, redact secrets,
and treat fetched or tool-produced text as untrusted input.

For duplicate/no-progress protection, extend the existing exploration state,
read-state cache and loop guard instead of creating a competing detector.

## TypeScript and portability

- Runtime source is strict TypeScript ESM; use two spaces, single quotes and no
  semicolons in new or substantially changed code.
- Prefer explicit domain types, narrow input validation and small modules. Avoid
  new `any` at public or persistence boundaries.
- Avoid assumptions about GNU-only commands, filesystem case behavior, process
  trees or native binaries. Verify POSIX/Termux behavior when touching process,
  path, signal, network or release code.
- Do not manually edit `dist/`; rebuild it from `src/`.

## Tests and completion

Add tests beside the subsystem that owns the behavior. Cover the happy path and
relevant denial, malformed input, duplicate/concurrent, stale state, cancellation,
restart/recovery and replay/reconnect cases. Multi-client changes must verify
that terminal and Web View decisions converge on the same runtime state.

For a completed change, run focused tests, `npm run build`,
`node scripts/verify-dist.mjs`, and `npm pack --dry-run`. Run the broader suite
when practical. A timeout or interrupted test process is inconclusive; never
report it as a pass. Test clean extraction and device behavior when the change
or release gate requires them. State exactly what was and was not verified.

## Repository hygiene

- Keep only canonical project docs and essential build/package metadata in the
  root. Put phase reports in `docs/phases/`, upstream studies in
  `docs/research/`, public contracts in `docs/protocol/`, examples and captures
  under `docs/examples/` and `docs/assets/`, and temporary developer tools in
  `tools/`.
- Keep historical handoffs, obsolete plans and administrative reports under
  `docs/archive/`; do not let them override current source, architecture or
  TODO decisions.
- Do not commit credentials, tokens, session logs, local caches, `.termagent/`
  runtime state, generated release bundles or unrelated test captures.
- Do not leave duplicate `final`, `fixed`, `new` or backup source files.

A phase is complete only when its code, focused tests, required regression
suite, build/package checks, documentation and phase-specific acceptance gates
are all accounted for. Stop at the defined gate; do not silently start the next
phase.
