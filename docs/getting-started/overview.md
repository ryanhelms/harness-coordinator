---
type: Overview
title: Harness Coordinator Overview
description: Live fleet board for agent sessions on this machine with scope coordinators, live terminal mirroring, and safe keyboard control.
status: stable
tags: [overview, harness-coordinator, board, claude-code]
generated:
  by: plugin-forge/0.4.0
  at: "2026-12-11T13:30:00Z"
stale_after: "2027-06-11T00:00:00Z"
---

# harness-coordinator

A live board of the agent sessions running on this machine. It shows which sessions need you,
groups sessions into scopes with a coordinator each, mirrors a session's terminal as it changes,
and lets you type into it. It works for any set of sessions. It knows nothing about any project,
programme, ticket system or repository.

What it sends:

- The keys you press while typing into a session from the board.
- To a session's own copy of the plugin: a prompt you write, an interrupt, and your answer to a
  request it holds.
- A message, when you write one in the message box.
- A brief from a coordinator session to a session it coordinates, over the active `agent-messaging@1` SPI provider. You
  confirm each one unless the scope's config says otherwise.

It types nothing into a session on an agent's behalf. It writes only its own state files;
nothing read from a screen or a transcript is stored.

## Install

```bash
claude plugin marketplace add ryanhelms/marketplace
claude plugin install harness-coordinator@ryanhelms
```

Or inside Claude Code: `/plugin install harness-coordinator@ryanhelms`.

### What it needs

| Need | Required | What it gives |
|---|---|---|
| Claude Code 2.1.337 or later | Yes | The plugin turns itself off on an older version (`engines.claude-code >= 2.1.337`). |
| macOS | For Terminal.app / iTerm2 tabs | Reading and raising Terminal.app and iTerm2 tabs use AppleScript; line-at-a-time typing works for Terminal.app. |
| macOS or Linux | Yes | Discovery consults `agent-invocation@0.1` and `harness-discovery@1` SPI providers, failing open to `claude agents --json`, `ps`, and `tmux`. Windows is not supported. |
| tmux | No | The live color view, key-by-key typing, full-window view, and screen reading for non-Claude sessions in tmux. |
| [`agent-messaging@1`](https://harness-spi.helms.ai/docs) SPI provider | No | Briefs between coordinators and worker sessions (for example `agent-bus`). Without one the board says messaging is unavailable, and everything else works. |

## What you get

- **Cross-harness session discovery** via `agent-invocation@0.1` and `harness-discovery@1` SPI (failing open cleanly to `claude agents --json` and built-in process patterns `codex`, `aider`, `gemini`, `opencode`, plus any custom `extraAgents`).
- **A status line entry**, for example `agents: 2 working, 1 waiting, 4 idle`. It
  leaves out the session you are in.
- **Single-voice notices** when a session turns to *waiting* (it asks you something), and
  when a busy agent's screen has not changed for a while (*stalled*). One session tells you
  each event, however many sessions run. It can also play a chime or speak the notice aloud,
  and it reminds you of a session that still waits after 10 minutes. See [Notices, sound and reminders](../guides/configuration-and-state.md#notices-sound-and-reminders).
- **"N need you".** While any other session waits for you, one line on the bar by the prompt says
  how many, such as `1 session needs you`. It changes in place and goes away when none waits.
- **A header:** in a session that coordinates a scope it starts with `◉ Coordinator of` and the
  scope's name. Then the fleet's counts, the first sessions that need you, and buttons to open the
  board or go to the next session that needs you. It is a band above the prompt on the terminal
  and a small pane on desktop (`agent-header`).
- **A count beside the prompt**, `◆ 2 need you`, when sessions need you. Press it to open the
  board on the first one. It shows in the desktop app's Code tab and in the terminal's fullscreen
  layout. It is hidden when nothing needs you.
- **Signed cross-session driving** for Claude sessions outside tmux: while the board watches a
  session, you can submit prompts, interrupt running turns, and answer held permission prompts or
  single-choice questions over HMAC-SHA-256 signed messages. See [Driving a session from inside it](../guides/the-board.md#driving-a-session-from-inside-it).
- **Scoped briefs (`dispatch` tool)** over `agent-messaging@1` SPI: automatically registered for scope
  coordinators and removed when the role is lost, with operator confirmation by default. See
  [Briefs between sessions](../guides/the-board.md#briefs-between-sessions).
- **Starting a session** from the board, in a scope, after you confirm the exact command (always
  passing `--permission-mode default`). With `coordination.spawn: "auto"`, a coordinator is also
  started for you where a scope needs one. See [Starting a session](../guides/scopes-and-spawning.md#starting-a-session).
- **`/agent-board [session name]`** opens the board in a pane beside the chat, or focuses directly
  on one matching session. See [The Live Board & Mirroring](../guides/the-board.md).
- **`/agent-sessions [list]`** lists every session found, those that need you first, with the
  tmux session and pane it runs in. Two sessions with the same name are told apart: the
  oldest keeps the name, the next is `name#2`, then `name#3`. A session started with
  `claude --bg` is marked `(background)`.
- **`/agent-sessions read <name|%pane> [lines]`** shows the last lines of one tmux
  pane (default `40`, clamped to `1–200`). The text goes to you only; it is not sent to the model.

## Continue Reading

- [The Live Board & Mirroring](../guides/the-board.md)
- [Scopes, Discovery & Spawning](../guides/scopes-and-spawning.md)
- [State Files, Settings & Limits](../guides/configuration-and-state.md)
- [Hooks Layout & Validator Report](../architecture/hooks-layout.md)
- [Surface Parity & View Architecture](../architecture/parity-and-views.md)
- [Pure Libraries](../architecture/pure-libraries.md)
