---
type: Architecture
title: Pure Libraries
description: Complete 25-module map of zero-I/O libraries in lib/ plus deep design invariants for SPI, layout, lock, notify, errors, and sign.
status: stable
tags: [architecture, libraries, signing, layout, locking, spi]
generated:
  by: plugin-forge/0.4.0
  at: "2026-12-11T13:30:00Z"
stale_after: "2027-06-11T00:00:00Z"
---

# Pure Libraries (`lib/`)

All 25 modules under `lib/` are pure and zero-I/O: they hold no engine interface, no wall clock, no
randomness, and no filesystem/process side effects. Hooks (`hooks/*.tsx`) pass timestamps, raw text,
and randomness in, and carry out the returned decisions.

## Complete module map (`lib/`)

| Domain | Modules | Responsibility |
| --- | --- | --- |
| Discovery & config | `lib/discover.ts`, `lib/config.ts`, `lib/provider.ts`, `lib/hierarchy.ts` | Parse `agent-invocation@0.1` sessions, `harness-discovery@1` harnesses, `claude agents --json`, `ps`, and `tmux list-panes`; safe regex validation and `USER_ONLY` config layering; provider glyphs and model/effort extraction; scope resolvers (`config`, `name`, `folder`) and parent graph. |
| Coordination & state | `lib/model.ts`, `lib/roles.ts`, `lib/actions.ts`, `lib/state.ts`, `lib/validate.ts`, `lib/lock.ts`, `lib/notify.ts` | Candidate scoring, lease renewal/takeover rules, dispatch authorization tiers (`mayAct`), snapshot schema 8 advancement/carry-over/pruning, field-by-field validation (`LIMITS`), timed scan lock, and single-voice notice routing with chime/speech/reminders. |
| Live mirror & transcripts | `lib/ansi.ts`, `lib/tmuxctl.ts`, `lib/terminal.ts`, `lib/transcript.ts` | ANSI-to-cell/span conversion, tmux `-C` control protocol and unified `KEYS` table / bracketed paste commands, macOS Terminal.app/iTerm2 AppleScript builders and `stillInTab` safety checks, incremental JSONL transcript tailing and Edit/Write diffs. |
| Driving, SPI, bus & spawning | `lib/sign.ts`, `lib/hands.ts`, `lib/spi.ts`, `lib/bus.ts`, `lib/spawn.ts` | Pure-JS SHA-256 & HMAC-SHA-256 signing/replay protection, signed cross-session `Instruction` codec and held request descriptors, zero-dep Harness SPI v0.2 contract types/resolution/codecs (`agent-messaging@1`, `harness-discovery@1`, `agent-invocation@0.1`), messaging judge/CloudEvents/ack/role notes, safe session naming and `--permission-mode default` argv builders. |
| Board UI & parity | `lib/views.ts`, `lib/nav.ts`, `lib/layout.ts`, `lib/errors.ts`, `lib/features.ts` | Board view-model memoization, tree navigation/scrolling/key dispatch, terminal column & region arithmetic, scrubbed in-memory error log, and the `FEATURES` terminal/desktop parity contract (see [Surface Parity & View Architecture](parity-and-views.md)). |

## Deep invariants for core utility libraries

The five foundational utility modules (`layout`, `lock`, `notify`, `errors`, `sign`) are imported
across hooks and views as follows:

| Library | Imported by | What it does there |
| --- | --- | --- |
| `lib/layout.ts` | `views/board.tsx`, `views/mirror-full.tsx` (`planBoard`, `fitColumns`, `packWidths`, `windowAt`, `clipText`, `clipMiddle`, `wrapText`, `displayWidth`) | Sizes every region of the board for the pane, cuts each row to the width, and keeps the cursor's row in the list window |
| `lib/lock.ts` | `hooks/scan.tsx` (`decideScan`, `nextDelay`, `parseLock`, `release`) | One session scans; the rest read the snapshot |
| `lib/notify.ts` | `hooks/scan.tsx` (`nextEvents`, `toTell`, `dedupe`, `isWaitKey`, `needLine`, `noticeSound`, `toWithdraw`) | One session tells the person each event, plays chime/speech, withdraws cleared waits, and maintains the standing need line |
| `lib/errors.ts` | `hooks/state.ts` (`note`, `describe`), `hooks/board.tsx` (`prune`, `summary`), `views/board.tsx` (types) | The board's problems line (written via `problem()` from both `hooks/board.tsx` and `hooks/spawn.tsx`) |
| `lib/sign.ts` | `lib/hands.ts` (`sign`, `verify`), `hooks/hands.tsx` (`fingerprint`), `hooks/state.ts` (types) | Signs and checks each instruction between two sessions |

What differs from early prototypes, and the limits that still hold, are below.

## `lib/layout.ts`

Added while adopting it: `packWidths` (footer hints in lines), `windowAt` (the window of a list or
a tab's text), a `problems` region, and a zoom mode (`isZoomed`).

- `MIN_BOARD` is 20 columns and 5 rows. Below it the board draws one line.
- `DROP_ORDER`: footer, rules, problems, queue, crumbs, coordinator, header, tabs.
- `displayWidth` uses a compact range table. It counts a joined emoji (a family, a flag) as the
  sum of its parts, so wider than most terminals draw it. Symbols that are wide only with an
  emoji selector (U+2600 to U+27BF) count as 1. Combining marks outside the common blocks count
  as 1.
- The message box and the brief box are not regions. They take rows from the detail body when
  open.
- `fitColumns` drops a part only to make the minimum widths fit. It does not drop a low-priority
  part to give a high-priority one its preferred width.
- `wrapText` leaves out a character wider than the whole line.
- The key list (`?`) is not planned. It is taller than a short pane, and the engine scrolls it.

## `lib/lock.ts`

Adopted as planned. `startRounds` in `hooks/scan.tsx` sets each round's timer from `nextDelay`,
in place of a fixed timer. `session.end` writes `release(...)`, imported as `releasedLock`.

- It needs compare-and-set on the file (`$.fs.write` with `ifVersion`).
- All sessions share one machine clock. Two machines sharing a state folder with clocks more than
  5 s apart would take each other's lock.
- Sessions on an older version of the plugin do not know the lock and keep scanning. A mixed set
  of sessions has extra scans until every session has 0.11.0.
- A scan that takes longer than half an interval past its due time loses the lock to another
  session.

## `lib/notify.ts`

Adopted differently from the plan. The plan had each session run `shouldNotify` on its own view
of the snapshot. Sessions could then disagree, or lose a notice when the chosen session missed a
snapshot. Instead, the scanning session finds each notice and writes it into the snapshot as an
event with one speaker (`nextEvents`, through `voiceFor` and `speakerFor`). Each session tells
the events that name it (`toTell`). `dedupe` keeps the repeat window.

- `shouldNotify` is still exported and tested, but nothing in the hooks calls it.
- Only a session whose presence says `voice` can be chosen. An older version is never chosen and
  notifies by itself.
- An event not told within three intervals, or whose speaker has gone, gets the next speaker. A
  speaker that told the person and ended before recording it causes one repeat.

## `lib/errors.ts`

Adopted by the board and spawn parts via `problem(state, where, error, now)` in `hooks/state.ts`.
The board prunes the log to one hour and draws `summary(...)`. `describe` drops the engine's
`HooksError: <plugin>: $.<call>: ` wrapper, replaces home directory prefixes with `~`, and scrubs
token-like runs.

- Callers of `problem()` today: `hooks/board.tsx` (`board.key`, `board.close`, `board.scroll`,
  `board.held`, `session.send`, `ui.copy`) and `hooks/spawn.tsx` (`spawn.start`, `spawn.unseen`,
  `spawn.auto`). The scan, bus, mirror and hands parts still swallow background errors with
  `.catch(() => undefined)`.
- The secret rule is a guess from the shape of the text. It keeps a run with no digit, and it
  hides a relative path of 24 or more characters that holds a digit. Secrets shorter than 24
  characters are not found.
- The log is per session and in memory only (capped at 50 entries, 10-minute recent summary window).

## `lib/sign.ts`

Adopted through `lib/hands.ts`, which signs and checks every instruction. Messages older than
`MAX_AGE_MS` (30 seconds), or more than `MAX_SKEW_MS` (5 seconds) in the future, are refused.
A message signed with another secret is reported in a toast by that secret's fingerprint, never
the secret itself. `hooks/hands.tsx` also imports `fingerprint` for `rotateSecret`, which has no
caller yet.

See also [Hooks Layout & Validator Report](hooks-layout.md), [Surface Parity & View Architecture](parity-and-views.md), [Hook Test Machine](test-support.md), and [State Files, Settings & Limits](../guides/configuration-and-state.md).
