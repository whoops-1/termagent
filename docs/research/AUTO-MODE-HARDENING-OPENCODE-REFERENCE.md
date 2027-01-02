# Auto Mode Hardening — OpenCode Reference Study

- **Inspected OpenCode commit:** `a1316180` (`anomalyco/opencode`)
- **TermAgent owning modules:**
  - `src/agent/workflow.ts` (`ExecutionWorkflow`, `restoreWorkflow`, `classifyVerificationOutcome`)
  - `src/agent/agent.ts` (`Agent.run` autonomous loop, continuation notice, `workflow_phase` schema exposure)
  - `src/tools/verify.ts` (`verify_project`)
  - `src/server/runtime.ts` (`auto-start` checkpoint & `build`-mode enforcement)
  - `src/cli/daemon-client.ts`, `src/cli/repl.ts`, `web/app/app.js` (`/auto <task>` parity)

## OpenCode Source Compared

- `packages/core/src/session/runner/llm.ts` (`MAX_STEPS_PROMPT`, `CONTINUE_AFTER_EMPTY_RESPONSE`): explicit transient prompts keep multi-step execution progressing when a model emits empty or premature responses without corrupting durable history.
- `packages/core/src/session/runner/step.ts`: strict finish classification, cooperative start snapshots before local tools execute, and clean interruption settlement.
- `packages/core/src/permission/policy.ts`: ordered layer evaluation where explicit high-risk actions are not silently swallowed by blanket allow rules.

## What We Adopted / Fixed in TermAgent

1. **Structured verification verdicts over regex guessing (`workflow.ts`, `verify.ts`):** `metadata.verification.ok`/`status` and `metadata.ok`/`status` now take strict precedence; passing test output containing `"0 failed"` or `"error handling"` is no longer falsely classified as a verification failure. Unstructured output still fails closed. `verify_project` now sets `ok: status === 'passed'` so timeouts can never report `ok: true`.
2. **Actionable `no_command` handling (`workflow.ts`):** when no verification command is auto-detected, `lastVerificationStatus` records `'no_command'`, `reminder()` instructs the model to pass an explicit safe command, and the failure cap still prevents loops.
3. **Canonical duplicate-call signatures & write invalidation (`workflow.ts`):** replaced `JSON.stringify` with `canonicalJson` (parity with `ToolLoopGuard`) and ensured successful writes immediately invalidate `verificationPassed` while failed writes (`ok: false`) do not mark `dirty`.
4. **Phase tool-boundary precision & multi-file escape hatch (`workflow.ts`, `agent.ts`):** stopped blocking read/diagnostic tools (`lsp_*`, `list_dir`, `knowledge_search`, `question`, etc.) in `building`/`iterating`; kept `verifying` strictly read/verify-only while exposing `todo`, `workflow_phase`, and diagnostics so multi-file tasks can transition `verifying -> iterating` without burning a failed test run.
5. **Transient prose-only continuation & stall guard (`agent.ts`, `workflow.ts`):** injected a non-persisted `AUTONOMOUS CONTINUATION:` system message when the model stops with prose before verification passes, and bounded consecutive text-only rounds via `TERMAGENT_WORKFLOW_EMPTY_ROUNDS` (default `3`). Removed the dead duplicate completion branch and prevented late errors from overwriting a verified `'complete'` state with `'blocked'`.
6. **Guard `todo` errors & `blocked` transitions (`agent.ts`):** prevented failed `todo` tool calls from calling `workflow.applyTodo()`, and prevented `verificationNudge` from attempting `blocked -> verifying`.
7. **Daemon, CLI & Web View `/auto` parity (`runtime.ts`, `daemon-client.ts`, `repl.ts`, `web/app/app.js`):** added `auto-start` checkpoint creation in `runtime.ts` (matching `repl.ts`), enforced `build` mode for `/auto` without `customAgent`, rejected bare `/auto` with usage guidance, listed `/auto <task>` in daemon `/help`, and wired `/auto <task>` into Web View `SLASH_COMMANDS` without altering `PermissionGate('auto')` forced-approval guarantees for `network` and `external_directory`.

## Preserved / Deferred

- **Preserved:** `PermissionGate('auto')` forced prompts for `network`/`external_directory`, destructive `git` blocking, unlimited default tool rounds (`maxToolRounds=0`), and single-authority runtime ownership.
- **Deferred:** full Web View visual redesign stays isolated on draft branch `draft/web-ui-redesign` (PR #3).
