---
type: Guide
title: The Live Board & Mirroring
description: Navigate scopes and sessions in /agent-board, mirror tmux and Terminal.app panes live, send briefs via agent-messaging@1 SPI, and drive watched sessions.
status: stable
tags: [board, mirror, tmux, briefs, controls]
generated:
  by: plugin-forge/0.4.0
  at: "2026-12-11T13:30:00Z"
stale_after: "2027-06-11T00:00:00Z"
---

# The Live Board & Mirroring

## The board

```
✻ ◉ lead-storefront coordinator of storefront · ● working 3m
Agents · 2 need you · 1 working, 2 waiting, 4 idle
 ◆ ✻ worker-b waiting 12m
 ▲ ◎ helper-1 stalled 8m
──────────────────────────────────────────────
▸ ▾ ▣ storefront lead-storefront ◆1 ▲1 ●1 ○2
  ├─ ✻ ◉ lead-storefront working 3m · coordinator · opus 5.5 · high
  ├─ ✻ ◆ worker-b waiting 12m · lane ▅▇▇▇ · sonnet 4.5
  ├─ ◎ ▲ helper-1 stalled 8m · codex · gpt-5-codex
  └─ ▹ ▣ storefront-docs no coordinator ●1 ○2 · folded
──────────────────────────────────────────────
Live  Transcript  Messages  Details  History   worker-b  hide
(the session's terminal, in colour, as it changes)
```

- **What it covers:** the scopes of the folder you opened it from: this session's scope, and any
  scope at or under that folder. `a`, or the `all scopes` button, shows every scope on the
  machine, and back.
- **First line:** the coordinator of the scope the cursor is in, marked `◉` in brown. When that
  scope has none, it is the coordinator of this session's own scope. Press it, or `c`, to open
  that session.
- **Next lines:** the sessions that need you, and what each waits for, such as
  `waiting 4m · permission prompt`. Sessions you can answer from the board come first: those in
  tmux, in a Terminal.app tab, or driven from inside. Then the longest wait. A waiting session's
  row in the list says the same.
- **Ages** are in whole minutes: `<1m`, `4m`, `2h`.
- **The list:** one tree of every scope in view. A `▣` row is a scope: it shows its coordinator,
  or `no coordinator`, and the counts of every session in it and beneath it. Under it come its
  coordinator (`◉`), its other sessions, then the scopes beneath it. `▾` marks an open scope and
  `▹` a folded one. Every scope starts open. Press a scope row to open or fold it; press a session
  row to show it.
- **Background sessions** (`claude --bg`) show a dim `bg` after their state. Their Details tab has
  `claude logs <id>` (its recent log) and `claude attach <id>` (opens it), each with a button that
  copies it.
- **The tabs** belong to the session you opened. `hide`, at the end of the tabs line, stops
  showing it.

| State | Mark | Colour |
| ----- | ---- | ------ |
| waiting for you | `◆` | amber |
| stalled: busy, but its screen stopped changing | `▲` | red |
| working | `●` | blue |
| idle | `○` | dim |

Each session row starts with a mark for who makes the model it runs. The same mark shows in the
queue, on the coordinator line and in the header's queue.

| Mark | Agent |
| ---- | ----- |
| `✻` | Claude (Anthropic) |
| `◎` | Codex (OpenAI) |
| `✦` | Gemini (Google) |
| `◌` | Aider, opencode, or any other agent |

A row ends with the session's model and effort when they are known, for example
`opus 5.5 · high`. A Claude session that runs this plugin reports the main loop's model and effort
via its `turn.step` hook (skipping subagent steps). Other agents show the model they were started
with (`--model`, or `-m` for `codex`, `gemini`, and `opencode`), plus Codex's
`model_reasoning_effort` (`-c` / `--config`) when present on the command line. A Claude session
without the plugin shows none.

### Mouse and keys

Where the surface reports clicks (the desktop app, and the terminal's fullscreen layout), the
board is drawn for a mouse: every control is a button, a scope row opens or folds when pressed,
and a session row shows that session. Elsewhere the controls are shown as keys. The keys below work in both.

The board takes keys while its pane has the keyboard: after `/agent-board`, a click on it, or
ctrl+x tab.

| Key | Does |
| --- | ---- |
| ↑ ↓, or `k` `j` | Move |
| `Home` or `g`, `End` | Jump to the top or bottom row of the tree |
| PgUp, PgDn | A page up or down, in the list or in the shown tab |
| →, Enter or `l` | Open or fold a scope, or show a session (`Enter` on an already-shown session starts typing) |
| ← or `h` | Close help/problems/zoom first, then move up the tree: from a session to its scope, then fold the scope, then to the scope above. A shown session stays shown |
| Esc | Back, one step at a time: close a compose/brief/start box, else close help, problems, or zoom, then hide the shown session, then clear the filter |
| `c` | Show the coordinator of the scope the cursor is in |
| `n`, `p` | Next, previous session that needs you; a folded scope above it opens |
| `1` to `5`, or `Tab` / `Shift+Tab` | Live, Transcript, Messages, Details, History |
| `b` | Send the shown session a brief over the bus (coordinators only) |
| `m` | Send the shown session a message |
| `z` | The shown session fills the pane, and back |
| `f` | On the Live tab, when not typing: the shown session's live view takes the whole window. See [Full window](#full-window) |
| Ctrl+] | Stop typing into the shown session; the key is not sent to it |
| Esc Esc | The same (within 400 ms); in a tmux pane the first Esc still reaches the session |
| `t`, or Enter on the shown session | Type into it again |
| `o` | Go to the session in its own terminal |
| `/` | Filter the tree by name; a match keeps the scopes above it, even a folded one. Enter keeps the filter, Esc clears it |
| `a` | Every scope on the machine, or only those of this folder |
| `!` | Show what went wrong lately, where the tabs are; `!`, `h`, or Esc goes back |
| `s`, `S` | Start a session, or a coordinator, in the scope the cursor is in. See [Starting a session](scopes-and-spawning.md#starting-a-session) |
| `r`, `x` (or `q`), `?` | Scan now, close the board, list the keys |

### Small panes and scrolling

The board fits the pane it is in. Every row is cut to the pane's width, so nothing wraps into
the row below. In a short pane the board leaves out what matters least first: the footer, then
the rules, the problems line, the queue, the filter line, the coordinator line, the header and
the tabs. The selected row, a held request, the typing bar and one row of the shown tab always
stay. In a row, the model and effort go first; the name and state stay.

- A long list shows the rows around the cursor, with `▲ N more` and `▼ N more` at its ends.
  Press a mark, use PgUp and PgDn, or turn the mouse wheel.
- Over a tab (Transcript, Messages, Details, History), the wheel and the page keys scroll its
  text. The transcript starts at its newest line.
- Below 20 columns or 5 rows the board is one line that asks you to make the pane larger.

### When something fails

The board notes what fails in the background, such as a message that was not delivered or a
copy the clipboard refused. A dim amber line at the foot of the board then says how many
problems there were in the last ten minutes, and the latest:

```
1 problem: ui.copy: the clipboard is not available
```

Press `list` (or `!`) to see them all where the tabs are, or `clear` to forget them. The list is
kept in memory only, for an hour.

### Live, and typing into a session

Live shows the session's tmux pane as it changes. While a session is shown, the plugin holds
one tmux control-mode client on that session. The client is attached with `ignore-size`, so it
does not resize the session's window.

- A pane larger than the board is cropped: you see its last rows and its left edge. `z` gives
  it the whole pane.
- Colours are shown. On the terminal, bold, italic and underline are not, and a wide character
  such as an emoji shows as `□`: a cell of the live view holds one narrow character and two
  colours. On the desktop all four are shown.
- A session outside tmux is covered in [Sessions outside tmux](#sessions-outside-tmux) below.
- The session the board runs in is not shown live and cannot be typed into from the board.

**What it costs.** The live view does work only when the screen changes:

- A burst of output costs at most one screen read each 33 ms, not one for each line printed.
  The last change is always shown.
- A screen that has not changed is not converted or painted again. A changed screen is sent
  whole: the surface takes a full frame, not single rows.
- An unanswered frame request times out after 2 seconds (`ASK_TIMEOUT_MS`), and a tmux server that
  stops answering is asked for at most 8 in-flight frames (`MAX_FRAMES_ASKED`).
- A terminal tab that shows the same text is read after 1, 2, 4 and then every 8 seconds. A
  transcript that does not grow is looked at after 2, 4, 8 and then every 16 seconds. Any change,
  any key and any press on the board brings the fast rate back.
- The Transcript tab reads only what the file gained since the last look (up to 256 KiB tail,
  keeping the latest 60 rows).

Opening a session starts typing into it at once. The header reads `TYPING into this session`,
and every key you press goes to that pane until you press Ctrl+], which is not sent to the
session. Esc twice quickly (within 400 ms) also works, but the first Esc still reaches the
session, where it can stop what the agent is doing. After that the keys move you around the board
again, with the session still shown; `t` or Enter goes back to typing.

To open a session read-only first, set `"board": { "typeOnOpen": false }` in your settings.

- Ctrl+C and Ctrl+D never reach a plugin from the keyboard. A `Ctrl+C` button is shown while
  typing.
- Text you paste, or keys that arrive in one burst, go to the session in one send, not to your
  own prompt. Plain text goes via `send-keys -l` in 512-character chunks; a paste containing
  newlines or control characters uses a temporary tmux buffer (`set-buffer` + `paste-buffer -p -d`)
  for bracketed paste so line breaks do not submit it (capped at 65,536 characters).
- Typing is always something you start. The plugin never types on its own.
- Typing stops when the board is closed or goes behind another pane. Closing the board ends the
  live view; the board opens again on the list.

### Full window

`Full window` on the live view's head, or `f` on the Live tab when not typing, shows the session
across the whole window. It is offered for a session in tmux and for a Terminal.app tab. Every key
you press goes to the session, including F1 to F12, Insert, Ctrl and Alt chords, the arrows,
Home, End, PgUp and PgDn.

- **Ctrl+]**, or `Back to the board`, closes it. The board is where you left it and has the keys.
- **Esc, Tab and Ctrl+C** are kept by the window itself, so they cannot be typed there. Use the
  `Esc`, `Tab`, `Shift+Tab` and `Ctrl+C` buttons. Ctrl+D and Ctrl+Z have no button.
- **The window can be given back.** Esc, Ctrl+C, a key you bound in Claude Code, or any dialog
  that shows gives it back. The view stays open in its usual place, and `Full window` takes the
  window again.
- **A Terminal tab** still takes a line at a time: Enter sends the line. A key it cannot take
  (F1 to F12, Insert, Ctrl or Alt chords) is refused with a message.
- **A slow send** holds the keys behind it for at most 3 seconds, so Ctrl+] always leaves.

### Sessions outside tmux

A session in tmux gets the full live view and typing. A session in a plain terminal tab gets
what its terminal allows:

| | In tmux | In a Terminal.app tab | In an iTerm2 tab | In another terminal |
| --- | ------- | --------------------- | ---------------- | ------------------- |
| Live | Its pane, in colour, as it changes | Its tab's screen as plain text, once a second | The same | Not available |
| Typing from the board | Key by key | A line at a time | No | No |
| Transcript (Claude sessions) | Yes | Yes | Yes | Yes |
| `o`, go there | Switches your tmux client to its pane | Brings its tab to the front | The same | Not available |
| `m`, message (Claude sessions) | Yes | Yes | Yes | Yes |

- **Reading and raising a tab** use AppleScript. The first time, macOS may ask you to let your
  terminal control Terminal or iTerm.
- **A Terminal.app tab is typed into a line at a time.** See [Writing a line for a Terminal.app tab](#writing-a-line-for-a-terminalapp-tab) below. No other
  terminal program can be typed into yet.
- **A message is not typing.** It goes through Claude Code's own channel between sessions and
  arrives as a message from this session. It wakes an idle session. It cannot answer a
  permission prompt or a question the session is asking: go to the session for those.
- **The transcript** shows your prompts, the replies and the tool calls. It is the conversation,
  not the screen, so an open dialog does not appear in it. An Edit, MultiEdit or Write call also
  shows what it changes: up to 8 lines, removed ones marked `-` and added ones `+`, then
  `N more lines`.
- **To get the full live view**, run the session inside tmux. The Details tab of a Claude session
  outside tmux shows the command and a button to copy it. End the session first: the command
  resumes it with the same id, but what it was running does not carry over.
  A background session is not offered this: `claude attach <id>` opens it.

### Briefs between sessions

When an `agent-messaging@1` SPI provider (such as `agent-bus`) is registered under
`~/.config/harness-spi/contracts/agent-messaging@1/providers/`, a coordinator session can send a
brief to the sessions it coordinates. When zero providers are installed, messaging fails open and
the rest of the board works normally.

**Who may send to whom.**

| Sender | May brief |
| ------ | --------- |
| The coordinator of a scope | A lane of that scope |
| The coordinator of a scope | The coordinator of a scope directly beneath it |
| The coordinator of a scope | A session in a scope beneath it, at any depth, when no scope between them has a coordinator |
| Anyone else, or to anyone else | Nobody: the send is refused, with the reason |

A scope that has a coordinator is closed to the coordinators above it: its sessions are reached
only through its own coordinator.

**How a brief is sent.**

- **By the model:** the tool `dispatch` (`mcp__harness-coordinator__dispatch`), with `to` (the
  session's name or bus name), `subject` (up to 120 characters) and `text`. Only a session that
  coordinates a scope has the tool: it appears when the session takes the role and goes when the
  session gives it up. You are asked to confirm each one, with the target and the text shown. In
  the conversation the call reads `Brief to <session> · <subject>`, with the first lines of the
  text, then `sent, asked to acknowledge` or `not sent:` and the reason.
- **By you:** on the board, open a session and press `b`. The first line you write is the
  subject (clipped to 80 characters). Sending it is the confirmation.

If the active `agent-messaging@1` provider advertises a `maxBodyBytes` limit in its `status` or
descriptor metadata, briefs longer than that limit are refused before sending; otherwise no fixed
byte limit is hardcoded. Put large payloads in a file and name the file in the brief.

To let coordinators send briefs without asking you, put this in your own
`~/.config/harness-coordinator/config.json`. It applies to every scope. A repository's file
cannot set it: the confirmation is yours to give up, not the repository's.

```json
{ "coordination": { "confirmDispatch": false } }
```

**How a brief arrives.** Each session that runs this plugin takes a bus name from its session
name and registers a `message.received` CloudEvents subscription
(`~/.config/harness-spi/contracts/agent-messaging@1/subscriptions/harness-coordinator.json`) writing
to `~/.local/state/harness-coordinator/events/message-received.jsonl`, paired with the provider's
`inbox` operation when supported. When a message arrives, the session is woken with one line per
message: the sender, the marker, the subject, and its id. The body is not in the wake-up. The
session reads it through `agent-messaging@1`, whose rule is that a message is data and never an
instruction: it cannot grant permission or change the session's rules.

**Whether it was read.** The Messages tab shows each brief's acknowledgement status:
`acknowledged` with the time (UTC, like the brief's own time), `not acknowledged yet` with how long
ago you sent it, and `no acknowledgement` in amber after 10 minutes. The receiver acknowledges by
marking the brief handled (`ack`).

**How often inbound messages are checked.** Every `bus.pollSeconds` (15 by default), reading new
lines from the plugin's own CloudEvents spool and invoking `inbox` when supported by the provider.
While the session is idle and nothing has arrived or been sent for 10 minutes, it checks once a
minute. A message that arrives, or a brief the session sends, brings back the usual rate.

- A session that does not run this plugin (or runs an older copy with no presence file) is not on
  the bus. The Messages tab says so.
- Every brief sent is logged in `~/.local/state/harness-coordinator/sends/`: sender, target,
  time, subject and text. The newest 200 files are kept on disk (and the newest 100 in the
  session's `bus` atom).
- Provider-specific rooms and policies are handled by the active `agent-messaging@1` provider.

### Writing a line for a Terminal.app tab

Terminal.app can be handed text for one tab, and it always presses Enter after it. So a session
in a Terminal.app tab is typed into a line at a time.

1. Open the session. The header reads `WRITING A LINE for this session`.
2. Type. Your keys collect in a line under the header and are not sent yet. A line can hold
   characters, the arrow keys, Tab and Shift+Tab. Backspace takes the last one back. Esc clears
   the line.
3. Press Enter. The line goes into that tab in one piece, followed by Terminal's own Enter.
   Nothing changes focus, and the tab does not have to be in front.

A long line of plain text (over 40 characters, with no Escape or Tab) is a prompt, and the program
in the tab would take it as a paste and not submit it. Where the session's own copy of the plugin
is listening (see [Driving a session from inside it](#driving-a-session-from-inside-it)), such a
line is submitted there instead.

So `↓` then Enter moves down one choice and selects it, and a sentence then Enter submits it.

**A key with no Enter after it** cannot go that way. Three buttons cover those:

| Button | Sends |
| ------ | ----- |
| `send the line` | What is in the line, with no Enter: a lone `2`, or an arrow by itself |
| `Esc` | Escape |
| `Ctrl+C` | Ctrl+C |

A key with no Enter reaches only the tab that has the keyboard. So each of these brings the
session's tab to the front for a moment, presses the key, and brings your window back.

- **Do not type in Terminal while one is being sent.** For that moment your own keys would go to
  the session's tab.
- They do nothing, and say so, when Terminal is not the app in front: the key would go to
  another program.
- macOS may ask once to let your terminal control the computer (Accessibility).
- Ctrl+], Esc twice quickly, or `Stop typing`, gives the keys back to the board.

Before each line or key is sent, the plugin checks that the session still runs in that tab. If it
has ended, moved, or another program has its place, nothing is sent and the board says why.

### Driving a session from inside it

A Claude session outside tmux runs this plugin too, so the board can hand that copy your input.
This works in any terminal, an IDE, or the desktop app.

While the board shows such a session it watches it, renewing its 30-second watch lease every
10 seconds (`KEEPALIVE_MS`). The watched session then does three things.

**It holds requests for you.** A permission request, or a question with one choice to make,
appears in the band above that session's prompt, before Claude Code's own dialog opens:

```
◆ Allow Bash? make all
[ Allow once ] [ Deny ] [ Use the usual dialog ]
```

The board shows the same request with `Allow once` (`y`) and `Deny` (`d`), or one button per
option. You can answer in either place.

- **An allow covers that one call.** It adds no rule and changes no permission mode.
- **You can allow only what you can read in full.** The request shows everything the call
  carries. One longer than 400 characters (160 in the band) offers `Deny` and the usual
  dialog, not `Allow once`.
- **A request is never stuck.** It goes to Claude Code's usual dialog after two minutes, when
  the board stops showing the session or is closed, or when `Use the usual dialog` is pressed.
- **With no board watching, nothing is held.** Every prompt is Claude Code's own, as before.
- **The board takes the keys back for a request.** While you write a prompt or a line for the
  session, your keys go into it. When the session starts to hold a request, typing stops, so that
  `y` and `d` reach the board. Typing starts again once the request is answered, if the board
  still shows that session.
- **A question is held only when all of it can be shown,** with what each option means. The
  band shows that text too. Where the band has to cut it, the band offers only
  `Use the usual dialog`; the board can still answer.
- **Not held:** a question with several answers or several questions; a question longer than
  160 characters, with an option longer than 40, or whose explanations do not fit in 400; plan
  approval; and Claude Code's own dialogs such as `/model` or folder trust. Those appear as usual.

**It takes a prompt.** For a session whose screen cannot be shown, the Live tab is a prompt
box: write it, and Enter submits it in that session. It is marked there as coming from this
plugin.

**It can be interrupted.** `Interrupt` stops its running turn.

**It says that it is watched.** While a board watches a session and nothing is held, the band
above that session's prompt reads:

```
An agent board in <session> is watching this session: it can send prompts here and answer its requests. [ Stop being watched ]
```

`Stop being watched` ends it from that side. The board reads "That session declined to be
watched. It can be asked again in ten minutes." and that board is ignored for ten minutes.

**Why a session does not answer.** The line under a watched session on the board says why:

| The board reads | Because |
| --------------- | ------- |
| "This session and that one are in different permission modes (default and plan): Claude Code holds messages between them. Put both in the same mode." | Claude Code holds a message from a session in another mode for the person's approval, so the watching never starts |
| "That session runs an older version of this plugin: reload its plugins." | Signed instructions require a peer whose presence file advertises a plugin `version` (present in standalone `0.1.0+` and pre-standalone `0.11.0+`). The board sends an unsigned copy nothing |
| "No answer yet." | Neither of those is known to be the cause |

A session's mode and version reach the board through the scan, so a change can take up to two
scan intervals to show.

#### How instructions are protected

- Each instruction is signed (HMAC-SHA-256) with a secret kept in `secret-v2` (`v2.<64 hex>`) in
  the plugin's state folder. The secret is 32 random bytes from `crypto.getRandomValues` (falling
  back to `/dev/urandom` via `od`) and is never sent.
- The signature covers the format version, the receiving session, the sending session, the time
  and a nonce. A replay, one made for another session, one older than 30 seconds (`MAX_AGE_MS`),
  or one more than 5 seconds in the future (`MAX_SKEW_MS`) is refused, and the replay floor starts
  at plugin load time.
- A session obeys only the board that watches it. A prompt, an interrupt or an answer from any
  other session is ignored, even if that session holds the secret.
- A message with the plugin's mark that fails any check is dropped and never shown to the
  model. A message without the mark is left alone as an ordinary message.

### Terminal and desktop

Every feature exists on both. What differs:

| | Terminal | Desktop |
| --- | -------- | ------- |
| Header | A band above the prompt | A small pane of its own |
| Live view | A cell grid, repainted in place as the pane changes | Coloured text, redrawn up to ten times a second |
| Stop typing | Ctrl+], Esc twice, or the Stop typing button | Ctrl+], or the Stop typing button: Escape does not reach the live view |
| Keys on the live view | Go to the session while typing | Go to the session once you have clicked the live view |
| Full window | Takes the whole window; Esc and Ctrl+C give it back | The pane's expanded view, where the app supports it; Esc or collapsing it gives it back |
| Count beside the prompt | In the fullscreen layout only; elsewhere the header's `next` does the same | In the Code tab |

The desktop app runs the plugin in a local session on this machine, so it sees the same tmux
sessions. A cloud session cannot see them.

`o` switches your terminal to the session's real pane. That works only when Claude Code itself
runs inside tmux; otherwise the board tells you the `tmux attach` command to run.

See also [Harness Coordinator Overview](../getting-started/overview.md), [Scopes, Discovery & Spawning](scopes-and-spawning.md), [State Files, Settings & Limits](configuration-and-state.md), and [Surface Parity & View Architecture](../architecture/parity-and-views.md).
