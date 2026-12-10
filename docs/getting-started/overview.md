---
type: Overview
title: Harness Coordinator Overview
description: Live fleet board for agent sessions on this machine with scope coordinators, live terminal mirroring, and safe keyboard control.
status: stable
tags: [overview, harness-coordinator, board, claude-code]
generated:
  by: plugin-forge/0.4.0
  at: "2026-12-10T21:25:00Z"
stale_after: "2027-06-10T00:00:00Z"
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
- A brief from a coordinator session to a session it coordinates, over the agent-bus plugin. You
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
| Claude Code 2.1.337 or later | Yes | The plugin turns itself off on an older version. |
| macOS | For Terminal.app tabs | Reading, raising and writing to a Terminal.app tab use AppleScript. |
| macOS or Linux | Yes | Discovery uses `ps` and, where present, `tmux`. Windows is not supported. |
| tmux | No | The live view, typing and screen reading for sessions in tmux. |
| [agent-bus](https://github.com/ryanhelms/marketplace) | No | Briefs between sessions. Without it the board says the bus is off, and everything else works. |

## What you get

- **A status line entry**, for example `agents: 2 working, 1 waiting, 4 idle`. It
  leaves out the session you are in.
- **A notification** when a session turns to *waiting* (it asks you something), and
  when a busy agent's screen has not changed for a while (*stalled*). One session tells you
  each event, however many sessions run. It can also play a sound, and it reminds you of a
  session that still waits after 10 minutes. See "Notices, sound and reminders" under Settings.
- **"N need you".** While any other session waits for you, one line on the bar by the prompt says
  how many, such as `1 session needs you`. It changes in place and goes away when none waits.
- **A header:** in a session that coordinates a scope it starts with `◉ Coordinator of` and the
  scope's name. Then the fleet's counts, the first sessions that need you, and buttons to open the
  board or go to the next session that needs you. It is a band above the prompt on the terminal
  and a small pane on desktop.
- **A count beside the prompt**, `◆ 2 need you`, when sessions need you. Press it to open the
  board on the first one. It shows in the desktop app's Code tab and in the terminal's fullscreen
  layout. It is hidden when nothing needs you.
- **Starting a session** from the board, in a scope, after you confirm the exact command. With
  `coordination.spawn: auto`, a coordinator is also started for you where a scope needs one. See
  "Starting a session" below.
- **`/agent-board`** opens the board in a pane beside the chat. `/agent-board <name>` opens it
  on one session. See "The board" below.
- **`/agent-sessions`** lists every session found, those that need you first, with the
  tmux session and pane it runs in. Two sessions with the same name are told apart: the
  oldest keeps the name, the next is `name#2`, then `name#3`. A session started with
  `claude --bg` is marked `(background)`.
- **`/agent-sessions read <name|%pane> [lines]`** shows the last lines of one tmux
  pane. The text goes to you only; it is not sent to the model.

## Continue Reading

- [The Live Board & Mirroring](../guides/the-board.md)
- [Scopes, Discovery & Spawning](../guides/scopes-and-spawning.md)
- [State Files, Settings & Limits](../guides/configuration-and-state.md)
- [Hooks Layout & Validator Report](../architecture/hooks-layout.md)
