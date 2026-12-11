---
type: Guide
title: Scopes, Discovery & Spawning
description: How Harness Coordinator discovers running agent sessions, elects scope coordinators, and spawns new sessions safely.
status: stable
tags: [scopes, discovery, spawning, coordinators]
generated:
  by: plugin-forge/0.4.0
  at: "2026-12-11T13:30:00Z"
stale_after: "2027-06-11T00:00:00Z"
---

# Scopes, Discovery & Spawning

## How it finds sessions

| Source | Gives |
| ------ | ----- |
| `agent-invocation@0.1` SPI (`list-sessions`), falling back to `claude agents --json` | Every Claude Code or SPI-registered session: name, folder, pid, start time, and its own state (`idle`, `working`, `waiting`), plus a background session's kind and short `id` |
| `harness-discovery@1` SPI (`detect`) + `ps -axo pid=,ppid=,tty=,args=` | Discovered harness binaries and built-in agent programs (`codex`, `aider`, `gemini`, `opencode`, plus any custom `extraAgents`, matched directly or behind `node`, `bun`, `deno`, `python`, `python3`, `npx`), and the model/effort each was started with (`--model`, `-m` for codex/gemini/opencode, Codex `model_reasoning_effort`) |
| `tmux list-panes`, `tmux capture-pane` | Which pane a session runs in, and the last 30 lines (`-S -30`, up to 12 non-Claude panes per scan) for agents that do not report a state |

All of them are read-only commands. One session scans for all: a lock file in the state folder
says which. That session runs about three short commands every 30 seconds and writes the
snapshot. The other sessions read the snapshot and run none of them. When the scanning session
ends or stops, another takes over within about two intervals. "Scan now" (`r`) still scans at
once, from any session.

Each Claude session also writes a small status file when its own state changes, and its own
board and status line show the change at once. An open board reads the other sessions' status
files every 5 seconds (`BOARD_MS`), so a session that starts waiting shows within seconds, not at
the next scan.

A session shown as `no tmux` runs in a plain terminal: its state is known, its screen
cannot be read.

One session tells you each thing. The scanning session picks it: the coordinator of the scope
when it can, never the session that is waiting. If that session ends or does not tell you within
three intervals, another one is picked. A session on an older version of the plugin is never
picked; it still notifies by itself until it is updated.

## Scopes and coordinators

A **scope** is a group of sessions that work on the same thing. Each session gets one role:

| Role | Meaning |
| ---- | ------- |
| coordinator | The one session that coordinates its scope |
| lane | A session in a scope that has a coordinator |
| free | A session in no scope, or in a scope without a coordinator |

**How a session is placed in a scope.** Resolvers are tried in the order `hierarchy.order` gives.
The first one that answers wins.

| Resolver | The scope is |
| -------- | ------------ |
| `config` | The `scope` named in the nearest `.harness-coordinator.json` at or above the session's folder |
| `name` | The part of the session's name that `hierarchy.nameScope` captures |
| `folder` | The repository the session's folder is in (a worktree counts as its repository), or the folder itself |

**How a scope gets a coordinator.**

1. A session whose name matches the repo file's `coordinator` patterns is the coordinator. No
   other session is chosen.
2. Otherwise the session that holds the scope's lease is the coordinator, while it still runs.
3. Otherwise a coordinator the plugin started for the scope (see [Starting a session](#starting-a-session)) takes the
   role at once, under `mode: "suggest"` too: you, or `auto`, which you chose, asked for that
   session. It wins over an older session. `mode: "off"` still means no coordinator.
4. Otherwise, if the scope has at least `coordination.minSessions` sessions, its best candidate
   is asked above the prompt (`mode: "suggest"`) or takes the role at once (`mode: "auto"`).

Candidate scoring (`score` in `lib/roles.ts`) requires at least `2` points, breaking ties by oldest
start time and then key: `+3` for matching `coordination.candidates`, `+1` for `claude`, `+2` when
running at the scope's root folder, `-1` when below the root, and `-2` when the name contains a
task id (`[A-Za-z][A-Za-z0-9]+-\d+`). A session in a folder below the root or with a task id in
its name is doing task work and is not asked.

"Not now" on the offer is shared by every session and holds for 30 minutes. Meanwhile the next
best session in the scope is asked.

**Scopes inside scopes.** A scope's parent is the scope whose repo file lists it under
`children`. Without such a list, it is the nearest scope whose root folder contains this one's.

- A scope with two or more coordinated scopes beneath it needs a coordinator of its own, even
  with few sessions.
- A coordinator reports to the coordinator of the nearest scope above that has one, or to you.
- A session belongs to one scope, so no session coordinates both a scope and its parent.

Only one session can win a scope: the lease file is created in one step, and the session that
creates it holds it. The lease is given up when the coordinator's session ends, and can be taken
once its holder no longer runs. When another session takes over the scope a session
coordinates, that session says so once and stops acting as coordinator; its `dispatch` tool goes.

**What the model is told.** A session that coordinates a scope tells its model:

- the scope's name and its lanes;
- to brief a lane with the `dispatch` tool, one subject per brief;
- whether you confirm each brief.

A lane tells its model which session coordinates it. The note (capped at 1,200 characters) goes
into the system prompt via `prompt.compose` when a conversation starts or is compacted (skipping
`teammate`, `bare`, and `analysis` prompts). If the role or the lanes change later, the new note
(or a role-ended notice) goes in via `prompt.submit` `context` with your next prompt, where you do
not see it. A slash command does not carry it. No screen text or transcript is ever included.

## Starting a session

The board can start a new Claude session in a scope. `coordination.spawn` in your own config
decides how. A repository's file cannot set it.

| `coordination.spawn` | What you get |
| -------------------- | ------------ |
| `never` | No start control at all |
| `ask` (default) | The start controls below. Nothing starts until you confirm |
| `auto` | The same controls, and a coordinator is started for you where a scope needs one (below) |

**From the board.** Put the cursor in a scope. Its row shows `start session`, and also
`start coordinator` when the scope has no coordinator. Without a mouse, press `s` or `S`.

1. A box opens. It shows the new session's name, its folder, and how it will run. You cannot
   change the name or the folder.
2. Write the brief: what the new session should do. A coordinator's brief may be empty. A brief
   cannot start with `-`, because `claude` would read it as an option.
3. A dialog shows the name, the folder and the exact command. Choose **Start** to run it.
4. A message says how to stop the session.

A scope the `name` resolver made has no folder, so it shows no start control.

**How it runs.** The plugin checks for tmux before it opens the box and again right before the
start. It never passes a shell string. It always passes `--permission-mode default`, so the new
session starts in the default permission mode even when your settings' `defaultMode` is
`bypassPermissions` or another mode.

| tmux | Command | To stop it |
| ---- | ------- | ---------- |
| installed | `tmux new-session -d -s <name> -c <folder> claude -n <name> --permission-mode default <brief>` | `tmux kill-session -t <name>` |
| not installed | `claude --bg -n <name> --permission-mode default <brief>`, run in `<folder>` | `claude stop <id>`, with the id `claude --bg` printed |

If tmux appears or goes away between the box and the start, nothing runs. Start again.

When `claude --bg` has to start Claude Code's daemon, the daemon can keep the command's output
open, so the command times out after 30 seconds although the session runs. So when a background
start fails, times out or prints no id, the plugin asks `claude agents --json --all` for a
background session with exactly that name, started at or after the start. If it finds one, the
start succeeded and its id is used. Only when it finds none is the start failed.

**How the name is made.**

1. Take the repository root's folder name, then the folder's path below that root. The root
   comes from the scope when the `folder` resolver made it. Otherwise the plugin runs
   `git rev-parse --show-toplevel` in the folder. Outside a repository, it uses the folder's own
   name.
2. Make it lower case. Each run of characters other than `a` to `z` and `0` to `9` becomes one
   `-`. A `-` at either end goes.
3. A coordinator gets `-coord`.
4. If a session in the snapshot or a tmux session already has the name, add `-b`, then `-c`, and
   so on to `-z`. A letter, not a number: `app-2` would read as a task id, and a session with a
   task id in its name is never chosen as coordinator.
5. The whole name is at most 48 characters.

For example, the folder `/x/App/services/API` in the repository `/x/App` gives
`app-services-api`. The repository root itself gives `app`, and its coordinator `app-coord`.

**A coordinator's brief.** Your brief is followed by the same role note the plugin gives a
coordinator's model: the scope, its lanes, and how to brief them.

**A started coordinator takes the role.** The plugin records each coordinator it starts, from the
board or by `auto`, in the scope's file in the `spawns/` folder: its name, and the id
`claude --bg` printed. Once that session runs, it takes the scope's role, as described in
[Scopes and coordinators](#scopes-and-coordinators) above.

**What `auto` does.** The session that holds the scan lock starts a coordinator, without asking,
for a scope that:

- has at least `coordination.minSessions` live sessions;
- has no coordinator;
- does not have `coordination.mode` set to `off`;
- has no session waiting on you.

The new coordinator's brief is the role note alone. You get a message and a notification with
its name, its folder and the command that stops it.

The plugin writes the record, with the name, before it starts anything. The write succeeds for
one session only, so one start goes to the scope. Then it never starts a second one there while
the first runs:

- While the session it started last is alive on the board, whatever its role, no automatic
  start goes to that scope.
- Once that session has ended, the scope waits 30 minutes before the next automatic start.
- A session that is still not seen on the board 10 minutes after its start is marked failed,
  as if the start had failed. A message and the problems line name it and give its file's path.
  It is not retried.
- The record is kept on file, so a reload changes none of this. At most one automatic start per
  scope runs at a time.

**When a start fails.** A start that exits with an error, or that finds tmux gone, shows a
message with the first line of its error. The board's problems line records it. Nothing retries
on its own. A failed automatic start marks its scope's file in the `spawns/` folder, and no
automatic start goes to that scope again until you delete the file. A start never seen on the
board is marked the same way. To clear either, delete the file the problems line names:

```bash
ls ~/.local/state/harness-coordinator/spawns/
rm ~/.local/state/harness-coordinator/spawns/<the scope's file>.json
```

**Limits.**

- The plugin does not check that the new session started well. Look at it on the board.

See also [Harness Coordinator Overview](../getting-started/overview.md), [The Live Board & Mirroring](the-board.md), [State Files, Settings & Limits](configuration-and-state.md), and [Hooks Layout & Validator Report](../architecture/hooks-layout.md).
