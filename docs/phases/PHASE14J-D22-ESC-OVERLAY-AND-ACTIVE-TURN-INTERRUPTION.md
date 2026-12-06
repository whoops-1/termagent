# Phase 14J-D22 — ESC overlay dismissal and active-turn interruption

Status: **host implementation complete; automated repository regression passed; physical Termux/Android keyboard validation remains open**

## Problem statement

The terminal UI had two related keyboard-routing defects:

1. The Ctrl+E reasoning inspector and Ctrl+O tool-details inspector could be opened, but ESC was not reliably routed to the active inspector when the prompt editor owned stdin. In daemon-attached mode the shortcuts were also missing from the `PromptEditor` wiring.
2. During an active Agent turn the prompt/editor or UI input handler could own stdin without a working ESC callback to the current turn's `AbortController`. In Vim insert mode, the editor could consume ESC for its normal-mode transition before the active turn saw it.

The problem was not a missing second terminal UI. TermAgent already had the `PromptEditor`, `TerminalUI`, and daemon `client.interrupt(sessionId)` paths. The defects were split input ownership, incomplete shortcut wiring and ordering of the ESC callback.

## Upstream behavior studied

### OpenCode

OpenCode's TUI prompt registers a `session.interrupt` command in its prompt keymap and enables it while the session is running. Its current implementation tracks an interrupt press window, calls the session interrupt API on the confirming press, and clears the dialog stack. Its lower-level `interrupt(sessionID)` helper calls `client.api.session.interrupt({ sessionID, resume: true })` and optionally waits for the server-owned session to settle.

Relevant source: `https://github.com/anomalyco/opencode/blob/dev/packages/tui/src/component/prompt/index.tsx` (see `session.interrupt`, `interrupt()`, and the prompt keymap layer).

The upstream issue history also shows why key routing must be tested at the parser and focus boundaries, not only at the view callback:

- `https://github.com/anomalyco/opencode/issues/27922` documents interrupt keybinding being blocked while a dialog was open because the dialog matcher and blurred prompt focus prevented the key handler from running.
- `https://github.com/anomalyco/opencode/issues/65456` records bare ESC and coalesced ESC input being lost in the terminal parser path even when other CSI navigation keys continued working.
- `https://github.com/anomalyco/opencode/issues/24217` documents delayed ESC delivery on Termux/tmux/SSH terminals and the practical value of an alternate interrupt keybinding.

TermAgent adopts the separation between a prompt keybinding, overlay state and the session interrupt API. It intentionally uses a single standalone ESC to interrupt because that is the behavior requested for TermAgent. When an inspector is open, ESC belongs to the topmost inspector and dismisses it; a subsequent ESC reaches the active-turn interrupt. This avoids a dialog consuming or shadowing the run-level action.

### OpenClaude

OpenClaude's public terminal-first usage and changelog were inspected. The changelog documents raw-terminal-mode preservation and input-parser fixes (including split UTF-8/IME input), while the public README documents process-level background-session lifecycle/kill operations. The inspected public documentation/source search did not reveal a directly equivalent TUI ESC-to-session-interrupt contract. No unverified OpenClaude keybinding implementation was copied or inferred.

References: `https://github.com/Twigpine/openclaude`, `https://github.com/Twigpine/openclaude/blob/main/CHANGELOG.md`, and `https://github.com/Twigpine/openclaude/issues/3` (the latter records a REPL initialization defect where the input hook never mounted and stdin remained in cooked mode).

## Implementation

### 1. One stdin owner at a time

`TerminalUI.syncTurnInputOwnership()` now removes its own turn/inspector listeners before selecting exactly one owner. If `PromptEditor` is reading, it owns stdin and the UI does not attach a competing `data` listener. Otherwise, the UI attaches one listener selected from the current state: inspector input while an inspector is open, or active-turn input while a turn is running.

`setEditorReading()` updates this ownership state. Opening and closing inspectors re-run the same synchronization function, so the UI does not leave a stale listener installed or lose the active-turn handler after dismissal.

### 2. Inspector shortcut and overlay routing

Both standalone REPL and daemon-attached `PromptEditor` instances now register Ctrl+E (`thinking`) and Ctrl+O (`details`). While an inspector is active, `PromptEditor` routes Escape, arrow and Page Up/Page Down keys to `TerminalUI.handleInputOverlayKey()` instead of mutating the hidden prompt draft.

The modal-input guard allows the editor to continue reading while the inspector overlay is the active modal. This keeps the editor as the one input owner while allowing the overlay to consume its navigation/dismissal keys.

### 3. ESC priority and Vim compatibility

A bare ESC is offered to the active-turn callback before Vim insert-mode handling. If the turn callback accepts it, the turn is interrupted and Vim does not merely switch modes. If no turn is active and the callback declines, the existing Vim ESC-to-normal-mode behavior is preserved.

When an overlay is active, the overlay gets the first ESC and closes. It does not also cancel the Agent. The next bare ESC is delivered to the active-turn callback.

The parser distinguishes a standalone ESC from CSI navigation, SGR/X10 mouse reports and bracketed-paste sequences. It handles ESC bursts delivered in one stdin read instead of leaving an `ESC ESC` buffer that swallows the key. The raw-TTY integration regression sends real control-byte chunks through `PromptEditor.read()` rather than only calling its private sequence handler.

### 4. Local and daemon cancellation

In standalone mode, the prompt callback calls `TerminalUI.interruptActiveTurn()`, which aborts the existing turn `AbortController`. The signal is already passed through the Agent/provider/tool execution path, so this cancels the actual work rather than just suppressing terminal rendering.

In daemon-attached mode, `startTurn()` creates the active turn controller and registers a one-shot abort listener that invokes the existing authenticated `client.interrupt(session.id)` endpoint. The same `TerminalUI` callback therefore cancels the server-owned turn. The change does not create a second cancellation protocol or change daemon ownership.

### 5. Inspector-only behavior during a turn

- First ESC with reasoning/tool/diff inspector open: dismisses the inspector.
- ESC after the inspector closes while the Agent is still active: interrupts the active turn.
- Bare ESC with no inspector and an active turn: interrupts the turn.
- ESC while idle: retains prompt/Vim behavior.
- Terminal mouse, wheel, arrow and Page keys are not interpreted as interrupts.

## Regression coverage

Focused coverage includes:

- active-turn inspector closes before interruption;
- prompt editor retains exclusive stdin ownership while reading;
- Ctrl+E and Ctrl+O open their inspectors in the editor-owned path;
- overlay navigation/dismissal is routed before active-turn cancellation;
- a coalesced double-ESC read is not lost;
- active-turn ESC takes priority over Vim insert-mode ESC;
- idle ESC still exits Vim insert mode when the interrupt callback declines;
- a raw TTY harness sends Ctrl+E, ESC, Ctrl+O, ESC, ESC and Ctrl+C through `PromptEditor.read()`;
- mouse and navigation control sequences do not interrupt the run;
- daemon client aborts call the existing server interrupt endpoint.

## Verification

- Latest combined D22 input/UI/inspector/TTY/daemon-client suite: **65/65 PASS**.
- Latest adjacent CLI, production PTY, permission resolver, daemon owner, live-activity and multi-client suites: **43/43 PASS**.
- Full root inventory across **128 test files**: **1,109/1,109 PASS** in nine bounded groups. The first 16 files were split into two groups (71/71 and 55/55) after the combined 16-file invocation exceeded its command window; the remaining seven groups were already independently green (181, 131, 107, 166, 118, 180 and 100 tests). Zero failures, skips or cancellations.
- TypeScript build, `scripts/verify-dist.mjs`, all `web/app/*.js` syntax checks, CLI `1.18.0` and `npm pack --dry-run` (371 files) pass. Fresh-extraction checks are recorded after packaging in `PROGRESS.md`.

## Deliberate boundaries

- D21 long-run execution budgets, loop guards, Build-mode exploration guidance and file-edit semantics are unchanged.
- Physical Termux/Android keyboards, terminal-emulator ESC delay, SSH/tmux and Bluetooth keyboard behavior have not been exercised on a physical device. The parser has automated split/coalesced byte and control-sequence coverage, but the device gate remains open.
- This increment does not change Ctrl+C semantics, permission/question Escape behavior or the configurable shortcut map beyond ensuring the existing Ctrl+E/Ctrl+O shortcuts are available in daemon-attached mode.
