# D22 upstream research — TUI input ownership, ESC and session interruption

## OpenCode: reference implementation

Inspected current source:

- `https://github.com/anomalyco/opencode/blob/dev/packages/tui/src/component/prompt/index.tsx`

The prompt component declares `session.interrupt` as a prompt command, enables it while the session status is `running`, and attaches it to a prompt keymap layer. The handler checks the prompt mode/focus, tracks repeat presses inside a five-second window, invokes the session interrupt after confirmation and clears the dialog. The lower-level helper calls `client.api.session.interrupt({ sessionID, resume: true })`; when the run was actually interrupted and the composer was empty, it can wait for the session to settle before taking the terminal back.

OpenCode source locations at the time of inspection:

- `interrupt(sessionID)` helper: around lines 2884–2895.
- `session.interrupt` command: around lines 3136–3185.
- Prompt keymap layer: around lines 3413–3443.

The current OpenCode policy is not identical to the user's requested behavior: it uses a double press. TermAgent deliberately maps a single *standalone* ESC to the active-turn abort and gives an open inspector first refusal. This gives the user the one-key stop they requested without accidentally closing an inspector and stopping the run in the same keypress.

## OpenCode failure reports used as regression guidance

- `https://github.com/anomalyco/opencode/issues/27922`: documents a keymap matcher/focus interaction in which an open dialog blocked session interruption because the dialog caused prompt input to blur. The lesson applied to TermAgent is to route input according to the active overlay and not rely on the prompt being in its normal focused state.
- `https://github.com/anomalyco/opencode/issues/65456`: documents a Windows/ConPTY case where bare ESC events were visible in PTY input but did not dismiss dialogs. The report highlights parser timeouts and coalesced `ESC ESC` being interpreted as Alt+Escape/unnamed input. TermAgent adds parser-level regression coverage for standalone, split and coalesced sequences.
- `https://github.com/anomalyco/opencode/issues/24217`: documents delayed Escape delivery through tmux/WSL/Termux-over-SSH. TermAgent uses a bounded standalone-Escape delay while distinguishing CSI and mouse reports. Device-level timing remains unverified.

These reports are failure evidence and design cautions, not claims that OpenCode's current code has the same defect.

## OpenClaude: scope of comparison

Inspected:

- `https://github.com/Twigpine/openclaude`
- `https://github.com/Twigpine/openclaude/blob/main/CHANGELOG.md`
- `https://github.com/Twigpine/openclaude/issues/3`

The changelog mentions preserving raw mode across TUI updates and input handling fixes for split UTF-8 and composed Unicode/IME sequences. Its public README describes local background sessions with explicit `kill` and terminal-outcome tracking. The inspected public material did not expose a comparable in-foreground ESC keybinding / session-interrupt contract. Therefore, the implementation does not attribute ESC semantics to OpenClaude.

Issue #3 documents a startup/input-mount failure: a skipped initialization path prevented the REPL input hook from mounting and left stdin in cooked mode. It reinforces the importance of lifecycle/input ownership being established consistently, but it is not a reference for interrupt semantics.

## TermAgent adaptation

TermAgent already has the correct primitives:

- `PromptEditor` owns raw input while the prompt is active.
- `TerminalUI` owns an AbortController for an active Agent turn and owns input while the prompt is not reading.
- daemon-attached mode has `TermAgentClient.interrupt(sessionId)`.

D22 fixes the wiring instead of adding another UI/input package:

1. `TerminalUI.syncTurnInputOwnership()` enforces one stdin data listener owner.
2. `PromptEditor` invokes an overlay key callback before handling hidden prompt editing keys.
3. standalone and daemon REPL editors both expose Ctrl+E/Ctrl+O and active-turn ESC callbacks.
4. active-turn ESC callback runs before Vim insert-mode ESC handling; callback decline preserves idle Vim behavior.
5. standalone ESC is distinguished from CSI navigation, SGR/X10 mouse and bracketed paste; coalesced ESC bytes have explicit handling.
6. daemon controller abort calls the existing authenticated session-interrupt API.

No runtime dependency, terminal framework, parallel event bus, or second cancellation protocol was introduced.

## Validation requirements still open

Automated harnesses prove callback routing and existing daemon cancellation wiring in Node. Physical terminal validation is still required for:

- Termux local keyboard and soft-keyboard ESC behavior;
- Bluetooth/external keyboard Escape delivery;
- SSH and tmux ESC latency;
- terminal emulator raw-mode restoration after inspector close and after abort;
- long-running server turn actually reaching its interrupted terminal state under live provider load.
