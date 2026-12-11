---
type: Reference
title: Hook Test Machine
description: Shared pretend machine in tests/support/ used across hook test suites to simulate agents, tmux, Terminal.app, fs, and clocks.
status: stable
tags: [testing, support, hooks, fixtures]
generated:
  by: plugin-forge/0.4.0
  at: "2026-12-11T13:30:00Z"
stale_after: "2027-06-11T00:00:00Z"
---

# One pretend machine for the hook tests

Six original hook test files each built their own pretend machine; they were unified into
`tests/support/` (259 tests at the time of unification). Today the shared machine (`tests/support/machine.ts`)
powers the hook suites across **720 passing tests in 61 test files** (`claude plugin test .`).

Nothing under `hooks/`, `lib/`, `views/` or `types/` changed. The tests still
reach the hooks module only through the plugin as the kit loads it.

## The files

| File | What it holds |
|---|---|
| `tests/support/machine.ts` | `machine(on, options)`, its types, and the fixture helpers `presence()`, `sealed()` and `transcriptOf()` |
| `tests/support/constants.ts` | `START`, `RUN`, `PANE`, `BAND`, `PEER`, `STATE`, `HOME`, `OWN_CONFIG`, `SPI_HOME`, `REPO_CONFIG`, `PLUGIN`, `TEAM` |

Neither name contains `.test.`, so `claude plugin test` does not run them.
`claude plugin validate --strict` type-checks both: a wrong type in
`machine.ts` fails validation (checked with a string put where `scanMs` wants
a number: `error TS2322`).

## How to write a new test with it

```tsx
import { expect, mock, test } from 'claude-code/testing'

import { PANE, RUN, START, TEAM } from './support/constants'
import { machine } from './support/machine'

test('opening a session by name mirrors its tmux pane', async ($, on) => {
  const clock = mock.clock(on)
  const pc = machine(on, {
    agents: TEAM,
    // worker-c runs in tmux session beta.
    ps: '90 1 -zsh\n100 90 claude\n200 1 claude\n95 1 -zsh\n300 95 claude',
    panes: 'alpha\t1\t%1\t90\t0\t/work/app\nbeta\t1\t%2\t95\t0\t/work/app',
  })

  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-c' })
  await clock.settle()

  expect(pc.open()).toEqual(['=beta'])
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Raster' })).toBeDefined()
  await ui.unmount()
})
```

Only `agents` is required. Call `machine` once per test, after `mock.clock(on)`.
A hook the test adds afterwards with `on(...)` still works as before (the
`state.get` and `state.set` hooks in safety-hooks do this).

## Options: the machine at the start

| Option | Default | What it does |
|---|---|---|
| `agents` | required | What `claude agents` lists. Kept by reference, so a test may change a row mid-test |
| `files` | none | Seeds the disk with `[path, text]` pairs |
| `secret` | none | Seeds the plugin's shared secret in `secret-v2`; `said()` checks signatures with it |
| `repoConfig` | none | Writes the repository's config at `REPO_CONFIG` |
| `ownConfig` | none | Writes the person's config at `OWN_CONFIG` |
| `hasBus` | `false` | Registers a mock `agent-messaging@1` SPI provider descriptor in `SPI_HOME` and handles `spi-messaging` NDJSON wire calls |
| `ps` | each agent as `<pid> 1 claude` | What `ps` prints |
| `panes` | `''` (nobody in tmux) | What `tmux list-panes` prints |
| `repos` | each agent's folder | The folders that have a `.git` |
| `clock` | none | The test's clock; needed only for `it.scanMs` and `it.openMs` |
| `terminal` | `says: 'ok\n'`, `screen: 'a screen\n$ \n'` | What `osascript` answers to a script that acts, and to one that reads a tab |
| `answer` | none | What the person answers an `AskUserQuestion`; without it the answer is `USUAL_DIALOG` |
| `hasChild` | `true` | Whether a held request may start its `cat` child |
| `verdict` | `'allow'` | What the engine decides on a `tool.check` |
| `losesRace` | `false` | Every conditional write loses to another session |

## Knobs: what a test turns while it runs (`pc.it`)

`agents`, `scanFails`, `scanMs`, `openMs`, `ps`, `panes`, `isPlaced`
(whether `ui.open` can place a pane), `uiPanes` (what `ui.panes` lists),
`verdict`, `answer`, `hasChild`, `losesRace`, `inbox`, `busMaxBodyBytes`, `env`, `spiExec` (swapped SPI `exec` mock handlers), `osascriptSays`, `tabScreen`.

Added in 0.11.0:

| Knob | Default | What it does |
|---|---|---|
| `mtimes` | empty: every file at time 0 | When a file was last written, by path, for `fs.stat` and `fs.list` |
| `screenOf` | none: the one fixed screen | `(count) => text`: the screen of the nth `capture-pane`, counted from 1 |
| `copyRefuses` | none: `ui.copy` copies | `ui.copy` fails with this message |
| `tmuxScreen` | `undefined`: the usual red `hello` | The screen a tmux child answers a frame request with |
| `tmuxAnswersKeys` | `false` | A tmux child answers each `send-keys` with an empty reply block, as real tmux does |
| `tmuxIsSilent` | `false` | A tmux child answers nothing: a server that has hung |
| `inboxFolder` | `'there'` | This session's agent-bus inbox folder: `'there'`, `'missing'` (nothing arrived yet) or `'unreadable'` (cannot be listed) |
| `toolList` | `[]` | The tools `tool.list` lists, by full name |
| `secretRace` | none | Once: another session creates `secret-v2` with this text just before this session's own write |

The default of `tmuxAnswersKeys` is not what real tmux does. With `false`, the replies after a
key can be taken for the wrong commands. Existing tests pass either way; a test of typing should
set it to `true`.

## What it records

| Name | What |
|---|---|
| `calls` | every `process.run`, as its argv |
| `busCalls`, `spiCalls`, `busSends()`, `emitMessageReceived` | `agent-messaging@1` calls, structured SPI `exec` wire calls, `send` requests, and CloudEvents `message.received` spool injector |
| `kids` | every child opened: `argv`, `kind` (`tmux` or `cat`), `session`, `isOpen` |
| `open()` | the tmux sessions whose child is still open |
| `sent`, `keys()` | every text written to a tmux child; the `send-keys` among them |
| `blits` | every frame painted |
| `sends`, `said()` | every `session.send` as `{ to, text }`; the same, read with `secret`: the instruction, plus the signed sender as `from` |
| `toasts`, `notifications`, `statusLines`, `copies` | `ui.toast`, `ui.notify`, `ui.status`, `ui.copy` |
| `panesOpened` | every `ui.open`, by id |
| `prompts` | every prompt submitted, as `{ text, asUser }` |
| `asks` | every question asked through `AskUserQuestion` |
| `aborted` | every turn interrupted |
| `tools` | every tool registered |
| `stats` | every path looked at with `fs.stat` |
| `lists` | every folder listed with `fs.list` (0.11.0) |
| `reads` | every `fs.read`, as `{ path, offset, length }` (0.11.0) |
| `print(pane, times)` | not a record: makes every open tmux child report `%output` for `pane` (default `%2`), `times` times in one piece (0.11.0) |
| `files`, `leases()`, `snapshot()` | the disk, and the two state files tests read most |

## What the machine answers, added in 0.11.0

- `tool.list`, from `it.toolList`.
- `fs.exists`: a file or folder on the pretend disk; an inbox answers as `it.inboxFolder` says.
- `fs.list` refuses an inbox that is not `'there'`.
- `session.state` is echoed, so the scan part's own-status hook runs.
- `fs.read` honours `length` as well as `offset`. Before, it ignored `length`.
- `ui.copy` refuses when `it.copyRefuses` is set.

## Helpers and changed defaults in 0.11.0

- `sealed(secret, from, instruction, at = 0, to = 'self-id')`: a signed instruction, as another
  session's copy of the plugin would send it to this one.
- `presence(sessionId, busId, hands, more)`: a drivable session now also writes
  `version: '0.0.0-test'`. Pass `{ version: null }` for a copy from before signing, and
  `{ mode }` for a permission mode.
- A file a test removes straight from `pc.files` now has no version left, as on a real disk. It
  is created anew at version 1. Before, its old version stayed, and a later `ifVersion: 0` write
  lost.
- The `secret` option seeds `secret-v2`, not `secret`.

## Added in 0.12.0

No option was added, and no default changed.

One knob:

| Knob | Default | What it does |
|---|---|---|
| `osascriptMs` | absent: at once | A script that acts on a Terminal tab takes this many ms, as if it waited on a macOS dialog. A script that reads a tab is not slowed |

New records:

| Name | What |
|---|---|
| `opens` | every `ui.open` as `{ id, placement, focus }`: the seat it asked for, and whether it asked for the keys |
| `closes` | every `ui.close`, by id |
| `bar` | every line on the bar by the prompt (`ui.toast` with `place: 'bar'`) as `{ key, text }`. A line with no text takes it away |
| `cancelled` | every `ui.cancelNotify`, by key |
| `sounds` | every `audio.play` as `{ kind: 'play', clip }` and every `audio.speak` as `{ kind: 'speak', text, voice }` |
| `contexts` | the `context` of every prompt submitted that carried one, in order |

New and changed answers:

- `ui.cancelNotify`, `audio.play` and `audio.speak` are answered, and recorded as above.
- A `ui.toast` with `place: 'bar'` goes to `bar`, not to `toasts`.
- With `tmuxAnswersKeys`, a `set-buffer` write (a paste) is answered with two reply blocks: one
  for `set-buffer` and one for `paste-buffer`.

A row of `agents` may carry more fields than the `Agent` type names, such as
`kind: 'background'` and `id`. The machine prints the rows as JSON, so the scan reads them as
`claude agents --json` would give them. Cast the row: `{ ...agent, kind: 'background', id: 'bg-1' } as Agent`.

## Added in 0.13.0

No option was added, and no default changed for an existing command.

Knobs, for starting a session:

| Knob | Default | What it does |
|---|---|---|
| `hasTmux` | `true` | `false`: every `tmux` command rejects, as `$.process.run` does for a program that cannot start |
| `tmuxSessions` | `[]` | The names `tmux has-session -t =<name>` finds |
| `gitTop` | `{}` | What `git rev-parse --show-toplevel` prints, by the folder it runs in. A folder not listed is not in a repository |
| `startFails` | absent | `tmux new-session` and `claude --bg` exit with this `exitCode` and `stderr` |
| `bgSays` | the three `claude attach`/`logs`/`stop a1b2c3d4` lines, as the lead saw them live | What `claude --bg` prints. The id is read from the `claude attach <id>` line |
| `startMs` | absent: at once | A start takes this many ms. Needs the `clock` option |
| `bgHangs` | `false` | `claude --bg` never returns (rejects like a timed-out `$.process.run`, simulating the daemon keeping the output pipe open) |
| `bgAgent` | absent | Row `claude --bg` adds to `agents` when it runs, so `claude agents --json --all` fallback lookup finds the started session |

New record:

| Name | What |
|---|---|
| `runs` | every `process.run` as `{ argv, cwd }`, so a test can check the folder a command ran in |

New and changed answers:

- `tmux -V` answers `tmux 3.8`. Before, it exited 1, and nothing asked it.
- `claude --bg` is answered as a start. Before, every `claude` command was answered with the
  agents list, so a start would have passed unseen.
- `ran(stdout, exitCode, stderr)` takes an error text.

## Child processes and tokens

There is one fake child type, `Kid`, in two kinds. A `tmux` child answers each
`capture-pane` with a screen and a size. A `cat` child prints back what is
written to it.

The kit replaces the token `process.open` answers, so the machine cannot parse
it. The first time a token is seen it names the oldest child that no token
names yet. When the event says which argv the child was started with, the
machine picks among the children with that argv. This is the `byToken` rule
from safety-hooks, widened from "same tmux session" to "same argv".

## Quirks kept as explicit options

| Quirk | Where | How it is kept |
|---|---|---|
| The engine asks about every call | hands-board, safety-hooks, one parity test | `verdict: 'ask'`. This is the only quirk a test failed without: with `ask` as the default, bus-board's dispatch test never reached the person, because the kit refuses an `AskUserQuestion` call whose check answers `ask` |
| The person confirms a brief | bus-board | `answer: 'Send'` |
| A narrow terminal, not full-screen | register | its own `RUN` constant; the other five share `RUN` |
| `tmux` panes, `ps` rows, agents, secrets, transcripts | each file | the file's own `bench(...)` wrapper passes them as options |

Each file keeps a small `bench` function that names its fixtures and calls
`machine`. No file answers an engine event itself any more, except the
`state.get` and `state.set` hooks three safety tests add on purpose.

## What the copies did differently, and now do the same

These differences needed no option: every test passes with the shared answer.
They are listed because the machine a file runs against is not byte-for-byte
the one it had.

| Before | Now, everywhere |
|---|---|
| `fs.stat` did not see files in hands-board and parity; reported `size: 1` in register and bus-board; reported no version in outside-board and safety-hooks | a file is seen, with its real length and a version |
| `fs.write` with `ifVersion` always succeeded in hands-board, outside-board and safety-hooks | it succeeds only on the current version |
| `fs.list` returned nested paths in register and parity | direct children only |
| `ui.panes` had no answer in register and bus-board | the board's row, unless the test changes `it.uiPanes` |
| `ui.open` with `wait` answered at once everywhere but hands-board | it answers when the dialog is closed |
| the `cat` child was refused in safety-hooks and parity | it is allowed unless `hasChild` is false |
| `tool.check` had no answer in register, bus-board, outside-board and most of parity | `allow`, which is what the kit gives a test with no hook |
| any `tmux` command exited 0 in bus-board and hands-board | only `list-panes` and `capture-pane` do |
| the `bus` program was answered without being installed in parity, with other texts | it is answered only with `hasBus`, with bus-board's texts |
| three frame texts (coloured in register and parity, plain in safety-hooks) | the coloured one |
| register put `process.open` argv into `calls` | children are in `kids`; the two register assertions read `kids.map(kid => kid.argv)` |
| bus-board recorded prompts as strings | `{ text, asUser }`; its three assertions read `.text` |

## Assertions proved to still bite

Each was broken, the named test was seen to fail, and the change was undone.

Expectation or fixture broken in the test file:

| File | What was broken | Test that failed |
|---|---|---|
| register | notification text `worker-b` changed to `worker-x` | it shows a status line and notifies once when a session starts waiting |
| bus-board | marker `HANDOFF` changed in the expected send | the dispatch tool: the rule, the confirmation, the send and its log |
| hands-board | expected the `cat` child to be left open | a held request waits on a child process, which the engine does not count, and closes it |
| outside-board | expected copy text names another session | a session in a Terminal.app tab: its screen read-only, ... |
| safety-hooks | expected two children, not three | two sessions opened one right after the other leave one child, not two |
| parity | `hasBus` removed, so the bus controls cannot be drawn | a coordinator's bus controls are drawn on terminal, and on desktop |

The shared machine broken, tests untouched:

| What was broken | Tests that failed |
|---|---|
| toasts not recorded | 7, in register, bus-board and outside-board |
| a closed child stays open | 6, in register, hands-board and safety-hooks |
| a lost race still writes | 1: a claim that loses the race takes nothing |
| sends between sessions not recorded | 6, in hands-board and outside-board |
| token mapping takes the newest child instead of the one the event names | 1: two sessions opened one right after the other leave one child, not two |
| `ui.panes` always lists the board | 3, in hands-board and safety-hooks |
| the bus inbox is always empty | 1: the bell: a new message wakes the session once, without its text |

## Line counts (initial unification vs current support files)

The table below preserves the baseline from the initial six-file unification; `tests/support/machine.ts`
has since grown to **668 lines** with the 0.11.0–0.13.0 knobs and records, while `tests/support/constants.ts`
remains **43 lines**.

| File | Before | After |
|---|---|---|
| `register.test.tsx` | 477 | 327 |
| `bus-board.test.tsx` | 268 | 177 |
| `hands-board.test.tsx` | 462 | 321 |
| `outside-board.test.tsx` | 284 | 216 |
| `safety-hooks.test.tsx` | 441 | 313 |
| `parity.test.tsx` | 281 | 193 |
| `support/machine.ts` | | 437 |
| `support/constants.ts` | | 43 |
| Total | 2213 | 2027 |

## Not unified, and not done

- **Agent lists, `ps` rows and tmux panes stay per file.** Each file's set
  tells its own story (lanes on a bus, a Terminal.app tab, three tmux
  sessions). Only `TEAM` was shared, by register and parity.
- **`RUN` has two values.** Register runs its commands in a narrow terminal
  that is not full-screen; changing that would change what it checks.
- **No dedicated unit tests for `tests/support/` itself.** Support behaviour is verified indirectly
  across the 707 tests in 59 files (e.g., token mapping via `tests/safety-hooks.test.tsx`).

See also [Hooks Layout & Validator Report](hooks-layout.md), [Surface Parity & View Architecture](parity-and-views.md), [Pure Libraries](pure-libraries.md), and [State Files, Settings & Limits](../guides/configuration-and-state.md).
