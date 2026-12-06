# TermAgent Official Repository Structure

**Status:** Canonical project rule
**Updated:** 2026-12-06 / Phase 16D.4

This document is the authoritative repository-organization contract for TermAgent. New code, new tests, new documentation, and future extensions follow this structure. Existing legacy files may remain where moving them would create unnecessary churn, but new work must not create a second organizational convention.

## 1. Repository shape

The root is reserved for canonical project documentation and the files required
for source control, npm publishing and TypeScript builds. Phase notes, handoffs,
research drafts, screenshots and sample configs belong under `docs/`.

```text
TermAgent/
├── AGENTS.md                         # Concise coding-agent instructions.
├── ARCHITECTURE.md                   # Authoritative architecture and ownership boundaries.
├── CHANGELOG.md                      # Published release history.
├── CODE_OF_CONDUCT.md
├── CONTRIBUTING.md
├── LICENSE
├── PROGRESS.md                       # Dated implementation and verification ledger.
├── README.md                         # User-facing overview and quick start.
├── SECURITY.md                       # Security model and disclosure policy.
├── TODO.md                           # Active roadmap and acceptance gates.
├── package.json                      # npm manifest and build/test/package commands.
├── tsconfig.json                     # Strict TypeScript build configuration.
├── .gitignore
│
├── src/                              # Node/TermAgent runtime source.
│   ├── agent/                         # Agent orchestration and execution policy.
│   ├── cli/                           # Terminal-only input and presentation integration.
│   ├── client/                        # Public dependency-free programmatic client/SDK.
│   ├── config/                        # Configuration loading, normalization and defaults.
│   ├── context/                       # Repository intelligence, retrieval and context budgets.
│   ├── design-system/                 # Terminal visual primitives, not runtime business state.
│   ├── diff/                          # Canonical diff generation and render model.
│   ├── interaction/                   # Client-neutral commands, requests and event projection.
│   ├── lsp/                           # Language-server transport, process lifecycle and manager.
│   ├── mcp/                           # MCP transport and integration.
│   ├── plugins/                       # Plugin manifests, marketplaces, trust and lifecycle.
│   ├── providers/                     # Provider adapters, routing and streaming.
│   ├── protocol/                      # Stable transport-neutral schemas.
│   ├── server/                        # HTTP/SSE transport and route adapters.
│   ├── session/                       # Durable session log, replay and checkpoints.
│   ├── skills/                        # Skill discovery, loading and invocation policy.
│   ├── tasks/                         # Durable task/worker lifecycle and recovery.
│   ├── tools/                         # Built-in tool contracts and execution.
│   ├── util/                          # Small cross-domain utilities.
│   └── version.ts
│
├── tests/                             # Runtime regression and integration tests.
│   ├── agent/ context/ interaction/ lsp/ plugins/ providers/
│   ├── protocol/ server/ session/ skills/ tasks/ tools/ ui/
│   └── *.test.mjs                     # Legacy flat tests retained until migrated.
├── tools/                             # Developer-only utilities and visual/test harnesses.
├── scripts/                           # Build, release, installation and verification helpers.
├── web/                               # Browser Web View client; no runtime authority.
├── .github/                           # CI and release workflows.
├── examples/                          # Local mock providers used by device/integration tests.
├── experimental/                      # Explicitly isolated, non-production experiments.
├── docs/
│   ├── REPO-STRUCTURE.md               # This canonical repository map.
│   ├── SETUP.md                        # Local setup and provider configuration.
│   ├── phases/                         # Phase reports and completion records.
│   ├── research/                       # Upstream studies and architecture investigations.
│   ├── protocol/                       # Public protocol and integration contracts.
│   ├── plans/                          # Active design and implementation plans.
│   ├── testing/                        # Shared test standards and verification procedures.
│   ├── examples/                       # Example configuration and authoring examples, including termagent-example.json.
│   ├── archive/                        # Historical handoffs, snapshots, retired UI designs and superseded reports.
│   └── assets/                         # Screenshots, deterministic UI fixtures and diagrams, grouped by phase.
└── dist/                               # Generated build output; never edit manually.
```

## 2. Domain ownership

### `src/agent/`
Owns Agent orchestration, model/tool turns, execution policy, loop guards and the integration of context, providers, sessions, tasks and tools. It must not contain terminal rendering or browser UI code.

### `src/session/`
Owns durable session truth: event sequencing, persistence, message projection, compaction checkpoints, snapshots, branches, undo/redo and replay. Session state must remain usable without any UI.

### `src/interaction/`
Owns client-neutral interaction semantics: permission requests, questions, commands, command idempotency, request resolution, event projection and client attachment state. This is the shared seam for Terminal and Web View clients.

### `src/protocol/`
Owns stable, transport-neutral schemas and versioned wire contracts. Protocol types must not import a UI framework, HTTP request/response type, ANSI renderer, DOM API or VS Code API.

### `src/server/`
Owns daemon transport and route adapters. HTTP/SSE handlers translate wire requests into canonical commands and canonical events into transport frames. They must not implement business rules owned by `agent`, `interaction`, `session`, `tasks` or `tools`.

### `src/client/`
Owns the dependency-free public programmatic client and typed daemon API. It may know transport details but must not contain CLI or browser presentation logic.

### `src/cli/`
Owns terminal-specific input and presentation integration. It consumes runtime/client semantics and maps them to ANSI/VT UI; it is never the authority for session state.

### `web/`
Owns browser presentation. Web View state is a projection of runtime state. Browser code may be visually rich and use frontend dependencies, but it must not duplicate Agent execution or privileged filesystem mutation logic.

### `src/context/`
Owns repository intelligence and context management: file inventory, symbols, references, structural indexing, lexical search, retrieval, evidence freshness, context budgets and compaction support. Derived indexes must remain distinguishable from durable session truth.

### `src/tasks/`
Owns durable task execution and worker recovery. Tasks expose explicit lifecycle states and output references; completion notifications identify state, while large output is retrieved deliberately.

### `src/tools/`
Owns tool definitions and execution contracts. Each tool declares its schema, permission/risk class, output contract, read/mutation semantics, concurrency behavior and provenance where applicable.

### Other runtime domains
`src/providers/` owns model/provider adapters and routing; `src/mcp/` and `src/lsp/` own their respective protocol clients, lifecycle and integration; `src/plugins/` and `src/skills/` own extension discovery, trust and invocation; `src/config/` owns configuration loading and normalization; `src/cli/` and `web/` remain presentation adapters.

There is no `extensions/vscode/` implementation in this repository snapshot. A future editor extension must attach through the canonical runtime protocol rather than introduce a second Agent implementation or become a source of session truth.

## 3. Dependency direction

The default dependency direction is:

```text
protocol
  ↓
interaction ← session ← context
  ↓             ↓
server       tasks/tools/providers/plugins/skills
  ↓
client
  ↓
cli / web / future editor clients
```

This is conceptual rather than a rigid import DAG, but the ownership rule is strict: presentation code must depend on runtime contracts, never the reverse.

### Forbidden dependency directions

- protocol/domain modules importing `web/` or a future editor extension.
- `src/agent/`, `src/session/`, `src/context/` or `src/tools/` importing terminal renderer or DOM code.
- runtime domain modules importing HTTP/SSE handlers, React, Ink or VS Code APIs.
- transport or presentation modules independently implementing file mutation, tool authorization or Agent reasoning.
- `web/` importing Node-only source modules merely to reuse business logic.
- VS Code Webview code receiving provider credentials or performing privileged filesystem operations directly.

## 4. Source-file rules

1. Use TypeScript ESM for runtime source.
2. Keep `strict` type checking enabled.
3. Use two-space indentation, single-quoted strings, and no semicolons for new or substantially modified source.
4. Keep one responsibility per module. A large module may be split when it develops multiple independently changing responsibilities.
5. Do not create `index2`, `new-*`, `*-final`, `*-fixed`, or duplicate “replacement” modules. Extend or replace the authoritative module.
6. Do not hide business logic inside HTTP route functions, CLI renderers, or web components.
7. Do not manually edit `dist/` or other generated output.
8. Prefer explicit types at public boundaries and avoid introducing new `any` at domain boundaries.
9. Normalize and validate external input at the boundary.
10. Use stable identifiers for durable resources and explicit sequence/revision values for concurrency-sensitive state.

## 5. Runtime-state rules

TermAgent distinguishes four classes of state:

```text
Durable truth       → session/task/config state persisted by the runtime.
Derived state       → repository indexes, caches, search indexes, projections.
Live state          → streaming deltas, heartbeats, connection status.
Presentation state  → scroll position, panel expansion, cursor, viewport geometry.
```

Only durable truth may be used to reconstruct a session after reconnect. Derived/live/presentation state must never be mistaken for durable history.

## 6. Event and command rules

All cross-client state-changing actions use canonical commands.

```text
CommandEnvelope
  version
  commandId
  clientId
  sessionId
  expectedSequence / expectedRevision (where relevant)
  kind
  payload
```

All cross-client observable state changes use canonical events.

```text
EventEnvelope
  version
  eventId
  sessionId
  sequence (for durable events)
  timestamp
  kind
  durable
  payload
```

A UI must never invent a state transition locally and hope the runtime eventually agrees.

## 7. Web View rules

The Web View is a first-class runtime client.

- Never convert ANSI output into HTML.
- Never make the browser the owner of session state.
- Never make the terminal the owner of session state.
- Terminal, browser, and VS Code must converge on the same durable session state.
- Durable session events require replay/reconnect semantics.
- Live-only streaming events must be explicitly marked non-durable.
- Permission/question decisions are first-writer-wins authoritative runtime commands.
- Browser state-changing requests must be authenticated and protected from cross-site request forgery.
- Remote browser access must be explicitly enabled; local access is the default deployment mode.

## 8. architecture research rules

Before implementing a feature that exists in the implementation or another mature TermAgent:

1. Locate the implementation.
2. Pin the inspected revision/commit.
3. Read the actual source, not only summaries or issue comments.
4. Identify the state model, error model, concurrency model, persistence model, and public behavior.
5. Map those responsibilities onto existing TermAgent primitives.
6. Decide: adopt, adapt, replace, or explicitly defer.
7. Record the decision in the relevant phase/research document.
8. Preserve license/attribution obligations when reusing implementation code.

“Implement a simplified version because this is mobile” is not an acceptable architecture decision by itself.

## 9. Test organization

New tests should mirror source ownership:

```text
src/interaction/foo.ts   → tests/interaction/foo.test.mjs
src/lsp/foo.ts           → tests/lsp/foo.test.mjs
src/server/foo.ts        → tests/server/foo.test.mjs
src/tools/foo.ts         → tests/tools/foo.test.mjs
```

Cross-cutting integration scenarios belong in the most specific subsystem that owns the contract. End-to-end multi-client scenarios belong in `tests/server` or a future `tests/e2e` tree.

The existing flat `tests/*.test.mjs` collection is legacy and may remain until a dedicated test-tree migration is justified. New test files should use the official domain tree.

## 10. Documentation rules

- `ARCHITECTURE.md` defines long-lived architecture.
- `TODO.md` defines implementation order and acceptance gates.
- `docs/REPO-STRUCTURE.md` defines repository ownership and organization.
- `AGENTS.md` defines how coding agents work in the repository.
- `docs/research/` records architecture findings and design decisions.
- `docs/phases/` records completed phase results.
- Keep the repository root limited to canonical project docs and essential package/build metadata.
- Put all phase reports in `docs/phases/`; do not add phase reports or screenshots to the root.
- Keep historical handoffs and obsolete planning material under `docs/archive/`.

A design change that materially alters a public contract must update the relevant architecture/protocol documentation in the same phase.

## 11. Generated and temporary data

- `dist/` is generated.
- Test captures and temporary logs belong under ignored directories or `docs/assets/` only when intentionally preserved as fixtures.
- Do not commit credentials, API keys, session secrets, personal session logs, generated local caches, or ` .termagent-state` runtime state.
- Runtime caches must have an explicit owner and invalidation rule.

## 12. Rewrite policy

A rewrite is justified when:

- multiple patches are compensating for a wrong ownership boundary;
- the implementation cannot express a required invariant without exceptions;
- protocol/state semantics are incompatible with future clients;
- repeated regressions demonstrate duplicated or contradictory logic;
- correctness cannot be established with focused tests.

A rewrite must first preserve behavior with characterization tests, then replace the authoritative implementation in one ownership boundary. Do not maintain two production implementations indefinitely.

## 13. Completion standard

A feature is not “done” when the happy path works. It must have:

```text
contract
→ implementation
→ failure semantics
→ concurrency semantics
→ persistence/replay semantics where relevant
→ tests
→ documentation
→ package/runtime verification
```

For multi-client features, add:

```text
reconnect
→ duplicate command
→ stale command
→ concurrent command
→ client disconnect during pending request
→ runtime restart behavior
```

## 14. Source of truth precedence

When documents disagree, use this order:

```text
actual current source behavior
    ↓
ARCHITECTURE.md
    ↓
docs/REPO-STRUCTURE.md / AGENTS.md
    ↓
TODO.md phase decisions
    ↓
historical roadmap/report documents
```

A phase report may describe historical behavior without changing current architecture. Update the authoritative document when a new decision is made.
