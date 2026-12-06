# Phase 7 - Execution safety and todo visibility

## Scope

This phase addresses the execution loop reproduced in the September 2026 TermAgent session log. The observed cycle repeatedly queried background task status, reread an unchanged file, and attempted todo updates after the plan was already complete.

## 1. Active objective preservation

Automatic compaction now receives the live turn objective and current todo state from `Agent.run()`. The summary therefore preserves: <ul><li>the active user objective,</li><li>current completed/in-progress/pending todo items,</li><li>a completion count,</li><li>work-state evidence and relevant files.</li></ul>

The objective is no longer derived only from user messages that happened to be removed by the compaction pass.

## 2. Semantic no-progress detection

The original exact repeated-tool-call, write-only and semantic round guards are recorded here as the historical Phase 7 behavior. Phase 14J-D21 deliberately relaxed their defaults after long-running coding work showed that read-only or write-only activity alone is not evidence of a loop.

Current behavior: total tool rounds and autonomous steps are unlimited unless an explicit cap is configured; exact-call protection defaults to 24 identical calls; semantic no-progress defaults to 16 rounds; read-only and write-only round-count guards are disabled unless configured. Build-mode prompts no longer receive repeated broad exploration guidance merely because a read occurred. See `docs/CONFIGURATION.md` and the D21 phase report for the current settings and semantics.

## 3. Completion gate

For normal interactive turns, when an explicit todo list exists and every item is `done`, the current turn enters a completion gate. The next model request is text-only and is instructed to summarize the completed work rather than invent another tool operation.

Autonomous `/auto` turns retain their verification gate. A completed todo list does not bypass required `verify_project` validation.

## 4. Todo tool bulk updates

The `todo` and `sessionTodoTool` schemas now accept an `items` array for `action: "update"`. Each patch requires only an `id`; `task` and `status` are optional. Updates are applied as one state mutation.

## 5. Main-chat task panel

The main terminal view now renders the durable todo state above the activity/composer area:

```text
Todo 1/3
  [verified] Create demo.txt
  [>] Run verification
  [ ] Return response
```

The panel is compact and width-aware. Detailed tool output, reasoning, permissions, and diffs remain in their dedicated screens.

## 6. Input ownership

During an active agent turn, `PromptEditor` does not receive normal text input. The running-turn input handler only accepts interruption, scrolling, and inspection/navigation controls. Normal text input resumes in `endAgentTurn()` after completion or interruption.

## Verification

The regression suite covers:

- active objective/todo preservation through repeated compaction,
- semantic loop detection for no-progress multi-tool cycles,
- immediate text-only completion after all todos are done,
- bulk todo update payloads,
- todo checkbox rendering,
- prompt-input isolation during an active turn.
