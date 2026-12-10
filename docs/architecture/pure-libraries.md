---
type: Architecture
title: Pure Libraries
description: Pure zero-I/O modules (layout, lock, notify, errors, sign) imported by hooks and views with design invariants and limits.
status: stable
tags: [architecture, libraries, signing, layout, locking]
generated:
  by: plugin-forge/0.4.0
  at: "2026-12-10T21:25:00Z"
stale_after: "2027-06-10T00:00:00Z"
---

# Pure libraries: all adopted in 0.11.0

No library is left unadopted. 0.10.0 added `lib/layout.ts`, `lib/notify.ts`, `lib/lock.ts` and
`lib/errors.ts` with tests and no callers. 0.9.1 added `lib/sign.ts` the same way, and this file
did not list it. In 0.11.0 the code imports all five:

| Library | Imported by | What it does there |
| --- | --- | --- |
| `lib/layout.ts` | `views/board.tsx` (`planBoard`, `fitColumns`, `packWidths`, `windowAt`, `clipText`, `clipMiddle`, `wrapText`, `displayWidth`) | Sizes every region of the board for the pane, cuts each row to the width, and keeps the cursor's row in the list window |
| `lib/lock.ts` | `hooks/scan.tsx` (`decideScan`, `nextDelay`, `parseLock`, `release`) | One session scans; the rest read the snapshot |
| `lib/notify.ts` | `hooks/scan.tsx` (`nextEvents`, `toTell`, `dedupe`) | One session tells the person each event |
| `lib/errors.ts` | `hooks/state.ts` (`note`, `describe`), `hooks/board.tsx` (`prune`, `summary`), `views/board.tsx` (types) | The board's problems line |
| `lib/sign.ts` | `lib/hands.ts` (`sign`, `verify`), `hooks/hands.tsx` (`fingerprint`), `hooks/state.ts` (types) | Signs and checks each instruction between two sessions |

All five stay pure: no engine interface, no clock, no random numbers, no I/O. The caller passes
the time and any random number in. Each has a test file under `tests/`.

The "How to adopt it" plans that this file held are gone: the code is the record now. What
differs from those plans, and the limits that still hold, are below.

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

Adopted by the board only. `problem(state, where, error, now)` in `hooks/state.ts` notes a
failure; the board prunes the log to one hour and draws `summary(...)`. `describe` now also drops
the engine's `HooksError: <plugin>: $.<call>: ` wrapper.

- Only `hooks/board.tsx` calls `problem` today, for its own failures (`board.key`,
  `board.close`, `board.scroll`, `session.send`, `ui.copy`). The scan, bus, mirror and hands
  parts still drop their failures with `.catch(() => undefined)`.
- The secret rule is a guess from the shape of the text. It keeps a run with no digit, and it
  hides a relative path of 24 or more characters that holds a digit. Secrets shorter than 24
  characters are not found.
- The log is per session and in memory only.

## `lib/sign.ts`

Adopted through `lib/hands.ts`, which signs and checks every instruction. Messages older than
`MAX_AGE_MS` (30 seconds), or more than `MAX_SKEW_MS` (5 seconds) in the future, are refused.
A message signed with another secret is reported in a toast by that secret's fingerprint, never
the secret itself. `hooks/hands.tsx` also imports `fingerprint` for `rotateSecret`, which has no
caller yet.

See also [Hooks Layout & Validator Report](hooks-layout.md) and [Hook Test Machine](test-support.md).
