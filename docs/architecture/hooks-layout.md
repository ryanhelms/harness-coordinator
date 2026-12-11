---
type: Architecture
title: Hooks Layout & Validator Report
description: Modular split of hooks/register.tsx across state, scan, bus, hands, mirror, board, and spawn with call matrix and hook order.
status: stable
tags: [architecture, hooks, validator, atoms]
generated:
  by: plugin-forge/0.4.0
  at: "2026-12-11T13:30:00Z"
stale_after: "2027-06-11T00:00:00Z"
---

# Split of `hooks/register.tsx` into parts

This note was written for the split in pre-standalone `0.10.0` and updated for `0.2.0` SPI adoption
(`hooks/spi.tsx` + `lib/spi.ts`). At HEAD, the plugin test suite covers **720 passing tests across
61 files** (`claude plugin test .`).

## Files, line counts, and what each owns

| File | Lines | Owns |
|---|---|---|
| `hooks/register.tsx` | 126 | The entry. Builds the one state object of a `register` call. Holds `session.start` and `session.end`, which touch every part. Calls each part's register function. |
| `hooks/state.ts` | 307 | The `State`, `Live` and `On` types, and each part's in-memory fields. `PANE`, `MIRROR_KEY`. The atom tags and the `bus` atom's first value. `run`, `readText`, and `problem` (notes a failure in the board's problems log; takes no `$`). Imports no part. |
| `hooks/scan.tsx` | 858 | `loadSettings`, `factsOf`, `processList`, `scan`, the scan lock (`readLock`, `takeTurn`), the shared files (`readShared`, `readStatuses`, `removeDead`), `claim`, `settleRole`, `noteLostRole`, `tick`, `playNoticeSound`, `withdrawWaits`, `showNeedLine`, `publish`, `keepPresence`, `presencePath`, the rounds (`startRounds`, `oneRound`, `glance`), `noteOwn`, `takeOffer`, `declineOffer`, `release`. The notice events, the sound, the reminder and the status line are inside `tick` and `publish`. `registerScan` registers the `session.state` and `turn.step` hooks. |
| `hooks/bus.tsx` | ~225 | `roleNow`, `findBus`, `registerDispatch`, `offerDispatch` (the tool follows the role), `checkInbox` (CloudEvents spool + optional `agent-messaging@1` `inbox`), `sendBrief`, `busView`, the `prompt.compose` and `prompt.submit` hooks that give the model its role note, and the `tool.run` hook of the `dispatch` tool with its two `ui.render` hooks. |
| `hooks/spi.tsx` | ~265 | Added in `0.2.0`. Top-level `$` adapter for Harness SPI v0.2 (`readSpiEnv`, `listSpiProviders`, `resolveSpi`, `invokeSpi`, `ensureMessagingSubscription`, `messagingSpoolPath`). Registers no hooks. |
| `hooks/hands.tsx` | 496 | The secret (`makeSecret`, `readSecret`, `writeSecret`, `loadSecret`, `rotateSecret`, `refreshSecret`), `readMode`, `readVersion`, `tell`, `isWatched`, `isWatchedBy`, `report`, `showWatchers`, `declineWatching`, `noteStranger`, `isHoldOver`, `waitHeld`, `hold`, `obey`, `stopWatching`, `startWatching`, and the `session.receive`, `state.set` (engine mode), `tool.check`, `tool.call`, `turn.start` hooks. |
| `hooks/mirror.tsx` | 913 | `askFrame`, `paint`, `paintFull`, `redrawText`, `repeatRead` (timed reads that back off), `stir`, `follow`, `stopMirror`, `startMirror`, `startTerminalMirror`, `checkBoard`, `setTyping`, `tabRefusal`, `lineKeyPressed`, `promptKeyPressed`, `bareKey`, `sendKey`, `sendText`, `textKeys`, `deliverSteps`, `queueSteps`, `opensFull`, `leaveTyping`, `canFull`, `shownName`, `enterFull`, `leaveFull`, `sendHeldKey`, `followTranscript`, and the `ui.message`, `ui.key`, `prompt.edit`, `ui.press`, `ui.close` and full-window `ui.render` hooks. |
| `hooks/board.tsx` | 654 | `boardFailed`, `boardClosed`, `openAfterUpdate`, `boardOf`, `keepKeysForHeld`, `giveKeysToBoard`, `giveKeysBack`, `pageOf`, `header`, `openBoard`, `boardKnown`, `boardNow`, `jump`, `sendMessage`, `sameNav`, `apply`, `openStart` (0.13.0), `keyPressed`, `onKey`, `answer`, `openNeeding`, the two `command.run` hooks, `ui.close`, the two `Pane` render hooks, the `ui.scroll` hook, the `BesidePrompt` render and message hooks, and the `AbovePrompt` render hook. The cursor moves through `withCursor` in `lib/nav.ts`. |
| `hooks/spawn.tsx` | 260 | Added in 0.13.0. Starting a session: `runIn` (a command in a folder, its rejection kept as its error), `hasTmux`, `repoRootOf`, `failed` (toast and problem), `prepareStart` (how, name, folder), `argvOf`, `startSession` (a background start without an id is looked for in `claude agents --json --all`), `confirmStart` (the dialog), `recordStart` (a started coordinator's record in `spawns/`), `trackStarts` (marks it seen, then ended, or failed when never seen 10 minutes after its start), `autoStart` (`coordination.spawn: auto`). Registers no hook. Declares the `problems` atom. |

`hooks/hooks.json` is unchanged: it still names `./register.tsx` alone.

A function is exported only when another file imports it.

## Where the division differs from the brief, and why

1. **The atoms are not in `state.ts`.** The engine refuses an atom imported from another file. The
   module does not load, and the message is: "the state library's read takes a source the scan can
   read: a reference whose plugin and key are string literals, or what atom, memberOf or derive
   made of one, written there or in a const of this file". So each file declares the atoms it
   uses, 29 declarations for 12 atoms. To keep the copies from drifting, the three tags
   (`SNAPSHOT_TAG`, `LEASES_TAG`, `NAV_TAG`) and the `bus` atom's first value (`BUS_FIRST`) are
   constants in `state.ts`, which the validator accepts. The other first values are `null`, `0`,
   `[]` and `startNav()`, and stay literal. `state.ts` has a table of which file declares which.
   Today there are **33 declarations for 14 atoms** (`problems` is declared in both `board.tsx` and
   `spawn.tsx`, and `watchedBy` in `hands.tsx` and `board.tsx`), and `node scripts/check-atoms.mjs`
   enforces locally and in CI that every copy of each atom matches verbatim.
2. **No `Parts` record.** The validator rejects `state.parts.boardClosed($, state)`: "$ itself is
   passed as an argument (bound, passed, spread, returned or read)". A function that takes `$` can
   only be called by its own name. The upward calls are therefore direct imports, which makes two
   import cycles (below).
3. **`registerScan` came in 0.11.0.** In the split, `scan.tsx` answered no event. It now
   registers one hook, `session.state`, which writes this session's status file. Its rounds
   still start in `session.start`, through `startRounds`: they set their own timer from the scan
   lock, so the entry no longer starts a fixed timer.
4. **`session.start` and `session.end` stay whole in the entry.** Each one touches every part in
   a fixed order. Splitting them into one hook per part would change the order of the work and
   the validator's "via" lists.
5. **The board registers in two calls**, `registerBoard` and `registerBand`, so that the hooks stay
   in the old order: the `AbovePrompt` hook came after the mirror's key hooks.
6. **`takeOffer`, `declineOffer` and `release` are in `scan.tsx`**, with the leases and roles they
   act on. The board's band only calls them.
7. **`busView` is in `bus.tsx`**: it reads the bus atom and applies the bus rule. The board calls it.
8. **`boardClosed` is in `board.tsx`**, though the mirror and the hands call it. It resets the
   board's place and ends the other parts' work, so no lower part can own it.

## Calls from one part to another

All are plain imports of a top-level function, called by name.

| From | To | Functions |
|---|---|---|
| entry | scan | `loadSettings`, `presencePath`, `registerScan`, `release`, `startRounds` |
| entry | bus | `findBus`, `checkInbox`, `registerBus` |
| scan | bus | `offerDispatch` (from `tick`: the tool follows the role in the same round) |
| entry | hands | `loadSecret`, `stopWatching`, `registerHands` |
| entry | mirror | `stopMirror`, `registerMirror` |
| entry | board | `openAfterUpdate`, `registerBoard`, `registerBand` |
| mirror | scan | `tick` (from `tabRefusal`: the board is out of date, scan now) |
| mirror | hands | `tell` (a line or prompt submitted in the watched session) |
| mirror | board | `boardClosed` (from `checkBoard`), `keyPressed` (from the `ui.message` and `ui.key` hooks) |
| hands | board | `boardClosed` (from the keep-alive beat in `startWatching`) |
| board | scan | `scan`, `tick`, `takeOffer`, `declineOffer` |
| board | bus | `sendBrief`, `busView` |
| board | hands | `startWatching`, `stopWatching`, `tell`, `declineWatching` (the `Stop being watched` button) |
| board | mirror | `askFrame`, `sendKey`, `setTyping`, `bareKey`, `startMirror`, `startTerminalMirror`, `stopMirror`, `followTranscript` |
| board | spawn | `prepareStart` (from `openStart`), `confirmStart` (the box's `start` handler) (0.13.0) |
| scan | spawn | `autoStart` (from `tick`, when this session holds the scan lock; not waited for) (0.13.0) |

`spawn.tsx` imports no other part, so it adds no cycle. `bus.tsx` imports no other part; `scan.tsx` imports only `offerDispatch` from it, so there is no
cycle between them. Two parts import from `views/`: `bus.tsx` takes two colours from
`views/look.ts`, and `board.tsx` takes `layoutBoard` from `views/board.tsx`. Parts also share fields of the state object:
the mirror and the board read `state.hands.watching`, the hands read `state.bus.presence` and
`state.nav.selected`, and `boardClosed` resets `state.transcript`, `state.nav` and `state.live`.

## Import cycles

Two. In both, the imported names are used only inside functions, never while a file loads.

1. `board.tsx` imports `hands.tsx`; `hands.tsx` imports `boardClosed` from `board.tsx`.
2. `board.tsx` imports `mirror.tsx`; `mirror.tsx` imports `boardClosed` and `keyPressed` from `board.tsx`.

Each is marked with a comment at the import.

## Hook registration order

In 0.10.0, before the split, all in `register.tsx`:

1. `session.start`
2. `tool.run` `{ tool: DISPATCH_TOOL }`
3. `session.receive`
4. `tool.check`
5. `tool.call` `{ tool: 'AskUserQuestion' }`
6. `turn.start`
7. `session.end`
8. `command.run` `{ command: 'agent-sessions' }`
9. `command.run` `{ command: 'agent-board' }`
10. `ui.close` `{ id: PANE }`
11. `ui.render` `{ component: 'Pane', requestId: PANE }`
12. `ui.render` `{ component: 'Pane', requestId: HEADER_PANE }`
13. `ui.message`
14. `ui.key`
15. `ui.render` `{ component: 'AbovePrompt' }`

The split kept that order. In 0.13.0 (as in 0.12.0) the order is this, as `hooks/register.tsx` calls the
register functions (`registerBus`, `registerHands`, `registerScan`, then `session.end`, then
`registerBoard`, `registerMirror`, `registerBand`):

| # | Hook | Registered by |
|---|---|---|
| 1 | `session.start` | `register` (entry) |
| 2 | `prompt.compose`: the role note in the system prompt, when a conversation starts or is compacted | `registerBus` |
| 3 | `prompt.submit`: a changed role note in `context`, once, with the next prompt the model reads | `registerBus` |
| 4 | `tool.run` dispatch | `registerBus` |
| 5, 6 | `ui.render` `ToolUse` and `ToolResult` for the dispatch tool: draw a call as a brief | `registerBus` |
| 7 | `session.receive` | `registerHands` |
| 8 | `state.set` `{ plugin: 'engine', key: 'mode' }`: the permission mode, for presence | `registerHands` |
| 9 to 11 | `tool.check`, `tool.call`, `turn.start` | `registerHands` |
| 12 | `session.state`: this session's own status file | `registerScan` |
| 13 | `turn.step`: the main loop's model and effort, for presence. It only reads, and skips a subagent's step | `registerScan` |
| 14 | `session.end` | `register` (entry) |
| 15 to 18 | the two `command.run`, `ui.close`, the board's `Pane` render | `registerBoard` |
| 19 | `ui.scroll` on the board's pane: moves the board's own list or tab text; passes the event on while the key list is open or the drawing is taller than the pane | `registerBoard` |
| 20 | the header's `Pane` render | `registerBoard` |
| 21 | `ui.render` `{ component: 'BesidePrompt' }`: the "N need you" mark | `registerBoard` |
| 22 | `ui.message` `{ component: 'BesidePrompt' }`: a press on that mark opens the board | `registerBoard` |
| 23, 24 | `ui.message`, `ui.key` | `registerMirror` |
| 25 | `prompt.edit`: while typing, a burst or a paste goes to the session, and the prompt box stays as it was | `registerMirror` |
| 26 | `ui.press` `{ requestId: PANE, element: 'mirror:full' }`: the board's `Full window` button | `registerMirror` |
| 27 | `ui.close` `{ id: LIVE_PANE }`: the full window closes | `registerMirror` |
| 28 | `ui.render` `{ component: 'Pane', requestId: LIVE_PANE }`: the full window | `registerMirror` |
| 29 | `ui.render` `AbovePrompt`: ask, then watched, then offer, then header; still one hook | `registerBand` |

**Who registers the dispatch tool.** The bus part, and only for a coordinator. `offerDispatch`
in `bus.tsx` registers the tool (`registerDispatch`) when the session holds the role, and
disposes of it when the role is lost. `tick` in `scan.tsx` calls it after each round, and
`checkInbox` calls it too. The entry's `session.start` no longer registers the tool. The
`tool.run` hook (row 4) is always there and still checks every call.

## The validator's report

In CI (`.github/workflows/ci.yml`), `claude plugin validate --strict` runs against a staged copy
of `vendor.json` `output[]` (which omits repo-dev files such as root `CLAUDE.md` that are not
shipped). Its contract lines for `./register.tsx` are:

```
./register.tsx hooks: session.start, prompt.compose, prompt.submit, tool.run{tool=mcp__harness-coordinator__dispatch}, ui.render{component=ToolUse, props has {tool=mcp__harness-coordinator__dispatch}}, ui.render{component=ToolResult, props has {tool=mcp__harness-coordinator__dispatch}}, session.receive, state.set{plugin=engine, key=mode}, tool.check, tool.call{tool=AskUserQuestion}, turn.start, session.state, turn.step, session.end, command.run{command=agent-sessions}, command.run{command=agent-board}, ui.close{id=?}, ui.render{component=Pane, requestId=?} (default matcher key: plugin), ui.scroll{component=Pane, requestId=?}, ui.render{component=Pane, requestId=?} (default matcher key: plugin)
./register.tsx hooks: ui.render{component=BesidePrompt} (default matcher key: plugin), ui.message{component=BesidePrompt}, ui.message, ui.key (default matcher key: plugin, component), prompt.edit, ui.press{requestId=?, element=mirror:full} (default matcher key: plugin, component), ui.close{id=?}, ui.render{component=Pane, requestId=?} (default matcher key: plugin), ui.render{component=AbovePrompt} (default matcher key: plugin)
./register.tsx calls: $.audio.play (via playNoticeSound), $.audio.speak (via playNoticeSound), $.clock.after (via askFrame, keepKeysForHeld, oneRound, paint, paintFull, queueSteps, repeatRead), $.clock.every, $.clock.now, $.clock.sleep (via waitHeld), $.command.register, $.env.get (via findBus, followTranscript, jump, loadSettings, runBus), $.fs.exists (via checkInbox), $.fs.list (via checkInbox, findBus, listFiles, sendBrief), $.fs.read (via followTranscript, readText), $.fs.remove, $.fs.stat (via autoStart, claim, factsOf, findBus, followTranscript, ownDecision, readLock, release, removeDead, tick, trackStarts)
./register.tsx calls: $.fs.write (via claim, keepPresence, noteOwn, ownDeclines, recordStart, release, sendBrief, settleRole, takeTurn, tick, trackStarts, writeSecret), $.process.close (via follow, startMirror, stopMirror, waitHeld), $.process.open (via startMirror, waitHeld), $.process.read (via follow, waitHeld), $.process.run (via makeSecret, run, runBus, runIn), $.process.send (via askFrame, sendKey, sendText, waitHeld), $.process.spawn, $.prompt.submit (via checkInbox, obey), $.session.id, $.session.send (via sendMessage, tell), $.state.get (via readMode), $.state.set, $.tool.list (via offerDispatch), $.tool.register (via registerDispatch), $.turn.abort (via obey), $.ui.ask (via confirmStart, sendBrief)
./register.tsx calls: $.ui.blit (via paint, paintFull), $.ui.cancelNotify (via withdrawWaits), $.ui.close (via apply, leaveFull, stopMirror), $.ui.copy, $.ui.focus (via sendHeldKey), $.ui.notify (via autoStart, tick), $.ui.open, $.ui.panes (via checkBoard, isBoardShown, startWatching), $.ui.resolve, $.ui.status (via publish), $.ui.toast
./register.tsx env writes: nothing
./register.tsx env reads: AGENT_BUS_CONFIG, AGENT_BUS_ROOT, HOME, PATH, TMUX, XDG_STATE_HOME
./register.tsx state writes: harness-coordinator.asked, harness-coordinator.bus, harness-coordinator.declined, harness-coordinator.frame, harness-coordinator.hands, harness-coordinator.leases, harness-coordinator.mirror, harness-coordinator.nav, harness-coordinator.offer, harness-coordinator.problems, harness-coordinator.seenVersion, harness-coordinator.snapshot, harness-coordinator.transcript, harness-coordinator.watchedBy
./register.tsx state reads: engine.mode, harness-coordinator.asked, harness-coordinator.bus, harness-coordinator.declined, harness-coordinator.frame, harness-coordinator.hands, harness-coordinator.leases, harness-coordinator.mirror, harness-coordinator.nav, harness-coordinator.offer, harness-coordinator.problems, harness-coordinator.seenVersion, harness-coordinator.snapshot, harness-coordinator.transcript, harness-coordinator.watchedBy
./register.tsx surface modules: views/mirror-client.tsx, views/need-client.tsx
```

## What was not a pure move in the split

- Imports, split per file. Two imports the old file never used are gone: `busIdOf` and the `Scope` type.
- `export` added to the functions another file imports.
- The atom declarations, copied into each file that uses them; tags and the `bus` first value now
  name the constants in `state.ts`.
- `const live = state.live` at the top of `registerBoard` and `registerMirror`, so that the hook
  bodies stay as they were.
- The header comment of `register.tsx`: one paragraph added about the entry, and "the top of the
  module" is now "the top of a file".
- New comments: a header in each part file, the atom notes, the two cycle notes.

## Architectural invariants & caveats

- **Atom copies are guarded by `scripts/check-atoms.mjs`.** Because each `hooks/*.ts*` file
  declares its own copies of shared atoms, `node scripts/check-atoms.mjs` parses every `atom(...)`
  declaration under `hooks/`, ensures at least 12 declarations are read, and fails if any key is
  declared in more than one form. It runs alongside `claude plugin test .` in `vendor.json` and CI.
- **The cycles rest on load order.** They work because nothing in a part file runs a function of
  another part while the file loads. A top-level statement that calls across a cycle would break
  loading. Keep cross-part calls inside functions.
- **Local names.** The rule that a local must not share a name with a top-level function that
  takes `$` spans all hooks files. Keep helper names distinct from local variables.
- **`session.start` stays centralized in `hooks/register.tsx`** so initialization order and the
  validator's `via` lists remain stable across parts.

## Changes in 0.11.0

| Part | New hooks | Other changes another part sees |
|---|---|---|
| scan | `session.state` (`registerScan`) | `startRounds` replaces the entry's fixed timer. `processList` reuses a `ps` list up to 2 seconds old. `tick` calls `offerDispatch`. Two compare-before-write guards (`offer`, `leases`) |
| bus | `ui.render` `ToolUse` and `ToolResult` for the dispatch tool | The tool is registered by `offerDispatch`, for coordinators only |
| hands | `state.set` on `engine.mode` | `declineWatching` is called by the band. The `watchedBy` atom and the `watched` feature. Presence carries `mode` and `version` |
| mirror | none | Ctrl+] in `ui.key`. The board's typing labels name Ctrl+] |
| board | `ui.scroll` on the board's pane | `problem()` and the `problems` atom in `state.ts`. `layoutBoard` in `views/board.tsx` sizes every region |

`SNAPSHOT_SCHEMA` was 6 in 0.11.0. The snapshot carried the leases, presence records (with `mode`
and `version`), "not now" answers, notice events and display names.

## Changes in 0.12.0

| Part | New hooks | Other changes another part sees |
|---|---|---|
| scan | `turn.step` (`registerScan`) | `playNoticeSound`, `withdrawWaits` and `showNeedLine`, called from the rounds. `ScanRounds` gains `waitTold`, `needText` and `needTimer`. Presence carries `model` and `effort`. `State.ownModel` holds this session's own model and effort |
| bus | `prompt.compose`, `prompt.submit` (`registerBus`) | `roleNow`. `BusPart` gains `roleGiven` |
| mirror | `prompt.edit`, `ui.press` on `mirror:full`, `ui.close` and `ui.render` for `LIVE_PANE` (`registerMirror`) | The `live` feature and `views/mirror-full.tsx`. `Live` gains `full`, `chain`, `taken`, `lastBatch` and `pastes`. The board's typing bar has a `Full window` button. New call: `$.ui.focus` (via `sendHeldKey`) |
| board | `ui.render` and `ui.message` on `BesidePrompt` (`registerBoard`) | The `need` feature and `views/need-client.tsx`. `BoardMemory` gains `pausedFor`. `Nav` gains `collapsed`; `Nav.at` is kept but no longer read. `withCursorOn` is gone: the hooks use `withCursor` from `lib/nav.ts` |

`SNAPSHOT_SCHEMA` is 7. Each session (`Member`) may also carry `background` and `bgId` (a session
started with `claude --bg`, and its short id), and `model` and `effort`.

## Changes in 0.13.0

| Part | New hooks | Other changes another part sees |
|---|---|---|
| spawn (new) | none | `prepareStart`, `confirmStart` and `autoStart`. `State.spawn` holds the scopes with an automatic start under way. New calls: `$.ui.ask` and `$.ui.notify` via `confirmStart` and `autoStart`, `$.process.run` via `runIn` |
| scan | none | `tick` calls `autoStart` after a round in which this session holds the scan lock |
| board | none | The `start` effect (`s`, `S`) and `openStart`. `Nav.starting` holds the box that starts a session; `boardClosed` and the entry's `session.start` clear it (`withoutStart`). Three board capability states: `startable`, `startableCoordinator`, `starting` |
| bus (lib) | none | `coordinatorNote` in `lib/bus.ts`: the coordinator's role note, which `roleNote` now calls and a started coordinator's brief ends with |

The hook order is unchanged: the new part registers no hook. The new state file folder is
`spawns/`, one file per scope where the plugin started a coordinator (`spawnPath` in `lib/state.ts`). The scan reads them into the snapshot as `spawns` (schema 8), and `decide` in `lib/roles.ts` lets the recorded session claim its scope.

## Where does new code go

- **Reads the machine, decides a role, writes a state file, raises a notice or the status line:**
  `scan.tsx`. Call `tick($, state, true)` from another part to ask for a scan now.
- **Resolves `agent-messaging@1`, checks CloudEvents spool/inbox, sends or lists a brief:** `bus.tsx` (via `spi.tsx`).
- **An instruction between a board and a watched session, or holding a request:** `hands.tsx`. A
  new instruction kind goes in `lib/hands` first, then in `obey`.
- **The live view, anything typed into a session, a timer that reads a screen or a transcript:**
  `mirror.tsx`.
- **What the pane, header or band draws, what a key or click does (`apply`), a command:**
  `board.tsx`. A new handler for a view goes in the `handlers` object of the render hook.
- **A field every part needs:** the `State` type in `state.ts`, and its first value in the entry.
  A field only one part needs: an optional field in that part's block of `State`.
- **A failure the person should see:** `problem(state, where, error, now)` from `state.ts`, then
  bump the `problems` atom so the board redraws.
- **A new hook:** in the part that owns it, inside that part's register function. If another hook
  answers the same event, place it so the order above still holds, and say so in the change.
- **A new atom:** add it to `types/index.d.ts`, declare it in each file that uses it, and add it to
  the table in `state.ts`. If it has a tag or a first value that is not a bare literal, put that in
  `state.ts`.
- **A drawing (a `ui.render` hook) writes no state.** The engine refuses it with "drawing is
  pure". A change the drawing decides on goes on `$.clock.after(0, …)`.
- **A helper that takes `$`:** a top-level `function` declaration, called by name. Not an arrow in
  an object, not passed through the state object: the validator rejects both.
- **Starting a session, or anything that decides a new session's name, folder or command:**
  `spawn.tsx`, with the pure part in `lib/spawn.ts`. Every command is an argv; always pass
  `--permission-mode default` (`PERMISSION_WORDS`) and never another mode.
- **Start-up or shut-down work:** the `session.start` or `session.end` hook in the entry, calling
  a function of your part.

After any change, run `claude plugin test .`, `node scripts/check-atoms.mjs`, and strict validation
against staged `vendor.json` output, comparing the validator's "hooks:", "calls:", "state writes:"
and "state reads:" lines with the ones above.

See also [Surface Parity & View Architecture](parity-and-views.md), [Pure Libraries](pure-libraries.md), [Hook Test Machine](test-support.md), [The Live Board & Mirroring](../guides/the-board.md), and [Scopes, Discovery & Spawning](../guides/scopes-and-spawning.md).
