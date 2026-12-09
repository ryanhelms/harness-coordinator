import { expect, mock, test } from 'claude-code/testing'

import type { Lease, Snapshot } from '../lib/model'
import { SNAPSHOT_SCHEMA } from '../lib/state'
import { BAND, PANE, START, STATE, TEAM } from './support/constants'
import { machine, type Agent, type MachineOptions, type On } from './support/machine'

// The hooks, run against the pretend machine of `support/machine`: `process.run` answers
// from fixtures, the file system is a map, the clock moves only when the test moves it.
// Names and folders are synthetic.

// This file's own: a slash command typed in a narrow terminal that is not full-screen.
const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } } as const

const TWO: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/lib', sessionId: 's-2', name: 'worker-b', status: 'working', startedAt: 2 },
]
// this-one in tmux session alpha, worker-b in beta, worker-c outside tmux.
const PS = '90 1 -zsh\n100 90 claude\n95 1 -zsh\n200 95 claude\n300 1 claude'
const PANES = 'alpha\t1\t%1\t90\t0\t/work/app\nbeta\t1\t%2\t95\t0\t/work/lib'

/** The pretend machine with this file's two tmux panes. */
const bench = (on: On, agents: Agent[], more: Partial<MachineOptions> = {}) => machine(on, { agents, ps: PS, panes: PANES, ...more })

test('it shows a status line and notifies once when a session starts waiting', async ($, on) => {
  const clock = mock.clock(on)
  const agents = TWO.map(agent => ({ ...agent }))
  const pc = bench(on, agents)

  await $.session.start(START)
  await clock.settle()
  expect(pc.statusLines.at(-1)).toBe('agents: 1 working, 0 waiting, 0 idle')
  expect(pc.notifications).toEqual([])

  agents[1]!.status = 'waiting'
  await clock.advance(30_000)
  expect(pc.statusLines.at(-1)).toBe('agents: 0 working, 1 waiting, 0 idle')
  expect(pc.notifications).toEqual(['claude worker-b needs you'])

  await clock.advance(30_000)
  expect(pc.notifications.length).toBe(1)

  // It sends nothing: every command it ran is a read.
  const programs = new Set(pc.calls.map(argv => `${argv[0]} ${argv[1]}`))
  expect([...programs].sort()).toEqual(['claude agents', 'ps -axo', 'tmux list-panes'])
  // It writes only its own state files, and no lease: neither scope needs a coordinator.
  expect([...pc.files.keys()].sort()).toEqual([`${STATE}/presence/claude-self-id.json`, `${STATE}/scan-lock.json`, `${STATE}/secret-v2`, `${STATE}/snapshot.json`])
  expect(pc.snapshot()?.scopes.map(scope => scope.id).sort()).toEqual(['folder:/work/app', 'folder:/work/lib'])
})

test('it does not start watching in a headless run', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, TWO)

  await $.session.start({ cwd: '/work/app', surface: null, isInteractive: false })
  await clock.advance(120_000)
  expect(pc.calls.length).toBe(0)
  expect(pc.files.size).toBe(0)
})

test('a fresh snapshot from another session is used, and this one does not scan', async ($, on) => {
  const clock = mock.clock(on)
  const theirs: Snapshot = {
    version: 1,
    schema: SNAPSHOT_SCHEMA,
    // Written just now. One from the future would not be believed: that is a clock set back.
    at: clock.now(),
    by: 'claude:s-2',
    scopes: [],
    sessions: [
      { key: 'claude:self-id', kind: 'claude', name: 'this-one', cwd: '/w', pid: 1, startedAt: 1, state: 'idle', since: 0, trail: 'i', same: 0 },
      { key: 'claude:s-2', kind: 'claude', name: 'worker-b', cwd: '/w', pid: 2, startedAt: 2, state: 'working', since: 0, trail: 'w', same: 0 },
    ],
  }
  // That session holds the scan lock: it is the one that scans.
  const lock = { by: 'claude:s-2', at: clock.now(), until: clock.now() + 45_000 }
  const pc = bench(on, TWO, { files: [[`${STATE}/snapshot.json`, JSON.stringify(theirs)], [`${STATE}/scan-lock.json`, JSON.stringify(lock)]] })

  await $.session.start(START)
  await clock.settle()
  expect(pc.statusLines.at(-1)).toBe('agents: 1 working, 0 waiting, 0 idle')
  expect(pc.calls).toEqual([])
  expect(pc.snapshot()?.by).toBe('claude:s-2')
})

test('a snapshot written by an older version of the plugin is not used: this session scans', async ($, on) => {
  const clock = mock.clock(on)
  // No `schema`: its writer did not know the fields this version reads.
  const old = { version: 1, at: 9_000_000_000_000, by: 'claude:s-2', scopes: [], sessions: [] }
  const pc = bench(on, TWO, { files: [[`${STATE}/snapshot.json`, JSON.stringify(old)]] })

  await $.session.start(START)
  await clock.settle()
  expect(pc.calls.some(argv => argv[0] === 'claude')).toBe(true)
  expect(pc.snapshot()?.by).toBe('claude:self-id')
  expect(pc.snapshot()?.schema).toBe(SNAPSHOT_SCHEMA)
})

test('with no coordinator, the best candidate is asked, and takes the role on yes', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, TEAM)

  await $.session.start(START)
  await clock.settle()
  expect(pc.leases()).toEqual([])
  const band = await $.ui.mount(BAND)
  expect((await band.find({ type: 'Text', text: /coordinates/ }))?.text).toBe('No session coordinates app. Should this one? ')

  await band.press({ key: 'take' })
  await clock.settle()
  expect(pc.leases().map(lease => `${lease.scope} ${lease.key}`)).toEqual(['folder:/work/app claude:self-id'])
  expect(pc.toasts).toEqual(['This session now coordinates app'])
  expect(pc.statusLines.at(-1)).toBe('agents: 1 working, 1 waiting, 0 idle · coordinator of app')
  // The offer is gone; the band now shows the header.
  expect(await band.find({ type: 'Button', key: 'take' })).toBeUndefined()
  expect(await band.find({ type: 'Button', key: 'header:board' })).toBeDefined()
  await band.unmount()

  // Ending the session gives the scope up.
  await $.session.end({ reason: 'other', sessionId: 'self-id', resume: { kind: 'none' } } as never)
  expect(pc.leases()).toEqual([])
})

test('"not now" is remembered for the session, and a held scope makes this session a lane', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, TEAM)

  await $.session.start(START)
  await clock.settle()
  const band = await $.ui.mount(BAND)
  await band.press({ key: 'decline' })
  await clock.advance(30_000)
  // The offer is gone; the band now shows the header.
  expect(await band.find({ type: 'Button', key: 'take' })).toBeUndefined()
  expect(await band.find({ type: 'Button', key: 'header:board' })).toBeDefined()
  expect(pc.leases()).toEqual([])
  await band.unmount()

  // Another session takes the scope: this one sees it at the next round.
  const held: Lease = { scope: 'folder:/work/app', key: 'claude:s-3', name: 'worker-c', pid: 300, startedAt: 3, heartbeat: 0 }
  pc.files.set(`${STATE}/registry/held.json`, JSON.stringify(held))
  await clock.advance(30_000)
  expect(pc.statusLines.at(-1)).toBe('agents: 1 working, 1 waiting, 0 idle · lane in app')
})

test('a claim that loses the race takes nothing', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, TEAM, { repoConfig: { coordination: { mode: 'auto' } }, losesRace: true })

  await $.session.start(START)
  await clock.settle()
  expect(pc.toasts).toEqual([])
  expect(pc.leases()).toEqual([])
})

test('in auto mode the best candidate claims the scope without asking', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, TEAM, { repoConfig: { coordination: { mode: 'auto' } } })

  await $.session.start(START)
  await clock.settle()
  expect(pc.leases().map(lease => lease.key)).toEqual(['claude:self-id'])
  expect(pc.toasts).toEqual(['This session now coordinates app'])
})

test('the board: queue, the tree of a scope, show a session live, type into it, stop', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, TEAM)

  await $.session.start(START)
  await clock.settle()
  const opened = await $.command.run({ ...RUN, command: 'agent-board', args: '' })
  expect(opened.text).toBe('Agent board opened.')

  // The top: who needs you, and one row for the scope with its counts.
  let ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /need you/ }))?.text).toContain('1 need you')
  expect((await ui.find({ type: 'Button', key: 'queue:claude:s-2' }))?.text).toContain('worker-b waiting')
  const scopeRow = await ui.find({ type: 'Button', key: 'row:scope:folder:/work/app' })
  expect(scopeRow?.text).toContain('app')
  expect(scopeRow?.text).toContain('no coordinator')
  expect(scopeRow?.text).toContain('◆1')

  // The scope is open in the tree: its four sessions are listed beneath it, with no breadcrumb.
  expect(await ui.find({ type: 'Button', key: 'crumb:' })).toBeUndefined()
  expect((await ui.findAll({ type: 'Button', text: /worker-|this-one/ })).length).toBe(4)

  // Show one session, another than this one: the mirror attaches without resizing or read-only, and paints.
  await ui.press({ key: 'row:claude:s-2' })
  await clock.settle()
  expect(pc.kids.map(kid => kid.argv).find(argv => argv[1] === '-C')).toEqual(['tmux', '-C', 'attach', '-t', '=beta', '-f', 'ignore-size'])
  expect(pc.sent[0]).toBe("capture-pane -p -e -t %2\ndisplay-message -p -t %2 '#{pane_width} #{pane_height}'\n")
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  // Opened to be used: it is typing at once, and a key pressed anywhere goes to the pane.
  expect((await ui.find({ type: 'Text', text: /TYPING/ }))?.text).toContain('returns to the board')
  expect(await ui.find({ type: 'Raster' })).toBeDefined()
  expect(pc.blits.length).toBeGreaterThan(0)
  await ui.press({ key: 'stop-typing' })
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /^live/ }))?.text).toContain('120×30')

  // The other tabs.
  await ui.press({ key: 'tab-press:details' })
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /^role/ }))?.text).toBe('role     free in app')
  await ui.press({ key: 'tab-press:live' })

  // Typing: the person's keys go to that pane, one send-keys each.
  await ui.press({ key: 'key:t' })
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /TYPING/ }))?.text).toContain('TYPING into this session')
  await ui.press({ key: 'interrupt' })
  expect(pc.sent.at(-2)).toBe('send-keys -t %2 C-c\n')
  await ui.press({ key: 'stop-typing' })
  await ui.unmount()

  // No screen text is in any state file, and nothing was sent but frames and that key.
  expect([...pc.files.values()].join('')).not.toContain('hello')
  expect(pc.sent.filter(text => text.startsWith('send-keys'))).toEqual(['send-keys -t %2 C-c\n'])

  // Hiding the session ends the child.
  ui = await $.ui.mount(PANE)
  await ui.press({ key: 'hide' })
  await clock.settle()
  expect(pc.kids.some(kid => kid.isOpen)).toBe(false)
  await ui.unmount()
})

test('with typeOnOpen off, a session opens read-only and t starts typing', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, TEAM, { ownConfig: { board: { typeOnOpen: false } } })

  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
  await clock.settle()
  let ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /TYPING/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^live/ }))?.text).toContain('t types')
  await ui.press({ key: 'key:t' })
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /TYPING/ }))?.text).toContain('TYPING into this session')
  expect(pc.sent.filter(text => text.startsWith('send-keys'))).toEqual([])
  await ui.unmount()
})

test('the session the board runs in is never mirrored or typed into: its tabs are shown, and no more', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, TEAM)

  await $.session.start(START)
  await clock.settle()
  // By name, and from the list: neither starts a child or typing.
  await $.command.run({ ...RUN, command: 'agent-board', args: 'this-one' })
  await clock.settle()
  let ui = await $.ui.mount(PANE)
  await ui.press({ key: 'row:claude:self-id' })
  await clock.advance(5000)
  await ui.unmount()

  expect(pc.kids.map(kid => kid.argv).filter(argv => argv[1] === '-C')).toEqual([])
  expect(pc.kids.some(kid => kid.isOpen)).toBe(false)
  expect(pc.sent).toEqual([])
  ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /TYPING|WRITING/ })).toBeUndefined()
  expect(await ui.find({ type: 'Raster' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'stop-typing' })).toBeUndefined()
  // Its tabs are still there.
  await ui.press({ key: 'tab-press:details' })
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /^role/ }))?.text).toBe('role     free in app')
  await ui.unmount()
})

test('/agent-sessions lists, and reads one screen for the person only', async ($, on) => {
  mock.clock(on)
  const agents = TWO.map(agent => ({ ...agent }))
  agents[1]!.status = 'waiting'
  const pc = bench(on, agents)

  const listed = await $.command.run({ ...RUN, command: 'agent-sessions', args: '' })
  expect(listed.text).toContain('2 agent sessions')
  expect(listed.text?.split('\n')[1]).toContain('worker-b')
  expect(listed.isTextDisplayOnly).toBe(true)

  const screen = await $.command.run({ ...RUN, command: 'agent-sessions', args: 'read worker-b 5' })
  expect(screen.text).toBe('line one\nline two')
  const capture = pc.calls.find(argv => argv[1] === 'capture-pane')
  expect(capture).toEqual(['tmux', 'capture-pane', '-p', '-J', '-t', '%2', '-S', '-5'])

  const none = await $.command.run({ ...RUN, command: 'agent-sessions', args: 'read nobody' })
  expect(none.text).toContain('No tmux session matches')

  const bad = await $.command.run({ ...RUN, command: 'agent-sessions', args: 'send worker-b hi' })
  expect(bad.text).toContain('Usage:')
})

test('a snapshot dated in the future is not used: a clock set back cannot freeze the board', async ($, on) => {
  const clock = mock.clock(on)
  const ahead = { version: 1, schema: SNAPSHOT_SCHEMA, at: clock.now() + 3_600_000, by: 'claude:s-2', scopes: [], sessions: [] }
  const pc = bench(on, TWO, { files: [[`${STATE}/snapshot.json`, JSON.stringify(ahead)]] })
  await $.session.start(START)
  await clock.settle()
  expect(pc.snapshot()?.by).not.toBe('claude:s-2')
  expect(pc.snapshot()?.at).toBe(clock.now())
})

test('a scan that could not list the sessions drops nobody', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, TWO)
  await $.session.start(START)
  await clock.settle()
  const known = pc.snapshot()?.sessions.map(member => member.key).sort()
  expect(known?.length).toBe(2)
  // The command fails: that says nothing about who is running.
  pc.it.scanFails = true
  await clock.advance(61_000)
  expect(pc.snapshot()?.sessions.map(member => member.key).sort()).toEqual(known)
})
