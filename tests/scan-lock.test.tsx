import { expect, mock, test } from 'claude-code/testing'

import type { AgentSession } from '../lib/discover'
import { DEFAULT_POLICY, type NoticeEvent, type Scope, type Snapshot } from '../lib/model'
import { SNAPSHOT_SCHEMA, advance, usableSnapshot, withShared } from '../lib/state'
import { PANE, RUN, START, STATE } from './support/constants'
import { machine, type Agent, type Machine } from './support/machine'

// One scanner at a time: the scan lock, the rounds' own timer, and what a
// session does beside sessions on an older version. Synthetic names only.

const LOCK = `${STATE}/scan-lock.json`
const SNAPSHOT = `${STATE}/snapshot.json`
const T0 = 1_000_000

const TWO: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'working', startedAt: 2 },
]
const app: Scope = { id: 'folder:/work/app', name: 'app', root: '/work/app', via: 'folder', policy: DEFAULT_POLICY, declared: [] }

const scans = (pc: Machine) => pc.calls.filter(argv => argv[0] === 'claude').length

/** A snapshot as another session on this version writes it. */
function theirs(now: number, states: Record<string, AgentSession['state']> = {}, events: NoticeEvent[] = []): Snapshot {
  const found = TWO.map(agent => ({
    session: {
      key: `claude:${agent.sessionId}`,
      kind: 'claude',
      name: agent.name,
      cwd: agent.cwd,
      pid: agent.pid,
      startedAt: agent.startedAt ?? 0,
      state: states[agent.sessionId] ?? 'idle',
      source: 'claude-agents' as const,
    },
    scope: app,
  }))
  const presence = [
    { key: 'claude:self-id', busId: 'this-one', at: now, hands: true, voice: true },
    { key: 'claude:s-2', busId: 'worker-b', at: now, hands: true, voice: true },
  ]
  return { ...withShared(advance(undefined, found, 'claude:s-2', now), { leases: [], presence, declines: [] }), events }
}
const lockOf = (by: string, at: number) => JSON.stringify({ by, at, until: at + 45_000 })

test('alone, a session takes the lock and scans once per interval, however often it wakes', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = machine(on, { agents: TWO })
  await $.session.start(START)
  await clock.settle()
  expect(scans(pc)).toBe(1)
  expect(JSON.parse(pc.files.get(LOCK) ?? '{}')).toEqual({ by: 'claude:self-id', at: T0, until: T0 + 45_000 })

  // The board is on screen, so the session wakes every few seconds: it still scans once per interval.
  await clock.advance(29_000)
  expect(scans(pc)).toBe(1)
  await clock.advance(1000)
  expect(scans(pc)).toBe(2)
  await clock.advance(90_000)
  expect(scans(pc)).toBe(5)
  expect(JSON.parse(pc.files.get(LOCK) ?? '{}').at).toBe(T0 + 120_000)
  // One scan runs each of the three commands once: the process list is not asked twice.
  expect(pc.calls.filter(argv => argv[0] === 'ps').length).toBe(5)
  expect(pc.calls.filter(argv => argv[0] === 'tmux').length).toBe(5)
})

test('while another session holds the lock, this one never scans, and reads no lease or presence folder', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = machine(on, { agents: TWO, files: [[SNAPSHOT, JSON.stringify(theirs(T0))], [LOCK, lockOf('claude:s-2', T0)]] })
  await $.session.start(START)
  await clock.settle()
  for (let round = 1; round <= 6; round++) {
    // The holder scans and renews on time.
    pc.files.set(SNAPSHOT, JSON.stringify(theirs(T0 + round * 30_000, { 's-2': round % 2 ? 'working' : 'idle' })))
    pc.files.set(LOCK, lockOf('claude:s-2', T0 + round * 30_000))
    await clock.advance(30_000)
  }
  expect(pc.calls).toEqual([])
  expect(JSON.parse(pc.files.get(LOCK) ?? '{}').by).toBe('claude:s-2')
  // It followed the holder's snapshots.
  expect(pc.statusLines.at(-1)).toBe('agents: 0 working, 0 waiting, 1 idle')
  expect(pc.statusLines).toContain('agents: 1 working, 0 waiting, 0 idle')
  // Leases and presence come from the snapshot: neither folder is listed, and no other session's file is read.
  expect(pc.lists.filter(path => path.endsWith('/registry') || path.endsWith('/presence') || path.endsWith('/declines'))).toEqual([])
  expect(pc.reads.map(item => item.path).filter(path => path.includes('/registry/') || (path.includes('/presence/') && !path.endsWith('claude-self-id.json')))).toEqual([])
})

test('a holder that stops is replaced between one and a half and one and three quarter intervals after its last scan', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = machine(on, { agents: TWO, files: [[SNAPSHOT, JSON.stringify(theirs(T0))], [LOCK, lockOf('claude:s-2', T0)]] })
  await $.session.start(START)
  await clock.settle()
  await clock.advance(44_000)
  expect(scans(pc)).toBe(0)
  await clock.advance(9000)
  expect(scans(pc)).toBe(1)
  expect(JSON.parse(pc.files.get(LOCK) ?? '{}').by).toBe('claude:self-id')
  expect(pc.snapshot()?.by).toBe('claude:self-id')
})

test('a session on an older version wrote the snapshot while another holds the lock: this one keeps its last good one and does not scan', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = machine(on, { agents: TWO, files: [[SNAPSHOT, JSON.stringify(theirs(T0, { 's-2': 'working' }))], [LOCK, lockOf('claude:s-2', T0)]] })
  await $.session.start(START)
  await clock.settle()
  expect(pc.statusLines.at(-1)).toBe('agents: 1 working, 0 waiting, 0 idle')

  // The older version knows no lock and no schema 5 or later. Its file lacks what this version reads.
  const old = { version: 1, schema: 4, at: T0 + 29_000, by: 'claude:old', scopes: [], sessions: [] }
  pc.files.set(SNAPSHOT, JSON.stringify(old))
  pc.files.set(LOCK, lockOf('claude:s-2', T0 + 30_000))
  await clock.advance(40_000)
  expect(pc.calls).toEqual([])
  expect(pc.statusLines.at(-1)).toBe('agents: 1 working, 0 waiting, 0 idle')
  // It did not write over anything: the lock holder does that at its next scan.
  expect(pc.snapshot()?.by).toBe('claude:old')
})

test('a session that starts beside an older snapshot and a held lock scans once for itself and writes nothing', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const old = { version: 1, schema: 4, at: T0, by: 'claude:old', scopes: [], sessions: [] }
  const pc = machine(on, { agents: TWO, files: [[SNAPSHOT, JSON.stringify(old)], [LOCK, lockOf('claude:s-2', T0)]] })
  await $.session.start(START)
  await clock.settle()
  expect(scans(pc)).toBe(1)
  expect(pc.statusLines.at(-1)).toBe('agents: 1 working, 0 waiting, 0 idle')
  expect(pc.snapshot()?.by).toBe('claude:old')
  expect(JSON.parse(pc.files.get(LOCK) ?? '{}').by).toBe('claude:s-2')
  // With something to go by, it does not scan again while the lock is held.
  pc.files.set(LOCK, lockOf('claude:s-2', T0 + 30_000))
  await clock.advance(35_000)
  expect(scans(pc)).toBe(1)
})

test('as the holder, it writes over an older version\'s snapshot at its next scan', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = machine(on, { agents: TWO })
  await $.session.start(START)
  await clock.settle()
  pc.files.set(SNAPSHOT, JSON.stringify({ version: 1, schema: 4, at: T0 + 10_000, by: 'claude:old', scopes: [], sessions: [] }))
  await clock.advance(30_000)
  expect(pc.snapshot()?.by).toBe('claude:self-id')
  expect(pc.snapshot()?.schema).toBe(SNAPSHOT_SCHEMA)
  // The history is its own: worker-b is still known as working since the first scan.
  expect(pc.snapshot()?.sessions.find(member => member.key === 'claude:s-2')?.trail).toBe('ww')
})

test('"scan now" scans at once: it renews this session\'s own lock, and leaves another session\'s alone', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = machine(on, { agents: TWO })
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: '' })
  await clock.advance(10_000)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'key:r' })
  await clock.settle()
  expect(scans(pc)).toBe(2)
  expect(JSON.parse(pc.files.get(LOCK) ?? '{}')).toMatchObject({ by: 'claude:self-id', at: T0 + 10_000 })

  // Another session holds the lock now.
  pc.files.set(LOCK, lockOf('claude:s-2', T0 + 12_000))
  await clock.advance(3000)
  await ui.press({ key: 'key:r' })
  await clock.settle()
  expect(scans(pc)).toBe(3)
  expect(JSON.parse(pc.files.get(LOCK) ?? '{}')).toMatchObject({ by: 'claude:s-2', at: T0 + 12_000 })
  expect(pc.snapshot()?.at).toBe(T0 + 13_000)
  await ui.unmount()
})

test('a session whose lock write loses scans nothing: the winner does', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  // The lock has lapsed, and every conditional write of this session loses to another's.
  const pc = machine(on, { agents: TWO, files: [[SNAPSHOT, JSON.stringify(theirs(T0 - 20_000))], [LOCK, lockOf('claude:gone', T0 - 100_000)]], losesRace: true })
  await $.session.start(START)
  await clock.advance(20_000)
  expect(pc.calls).toEqual([])
  expect(JSON.parse(pc.files.get(LOCK) ?? '{}').by).toBe('claude:gone')
})

test('ending the session gives the lock up, so the next scan is not held back', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = machine(on, { agents: TWO })
  await $.session.start(START)
  await clock.settle()
  await clock.advance(5000)
  await $.session.end({ reason: 'other', sessionId: 'self-id', resume: { kind: 'none' } } as never)
  expect(JSON.parse(pc.files.get(LOCK) ?? '{}')).toEqual({ by: 'claude:self-id', at: T0, until: T0 })
  // Its timer is gone with it.
  const before = pc.calls.length
  await clock.advance(120_000)
  expect(pc.calls.length).toBe(before)
})

test('which snapshot a session that does not scan goes by', async () => {
  const fresh = theirs(T0)
  const older = theirs(T0 - 30_000)
  const old = { ...theirs(T0 + 1000), schema: 4 }
  expect(usableSnapshot(fresh, older, T0 + 5000, 30)).toBe(fresh)
  // An older version's file is not used: the last good one is, while it is young.
  expect(usableSnapshot(old, fresh, T0 + 5000, 30)).toBe(fresh)
  expect(usableSnapshot(old, undefined, T0 + 5000, 30)).toBeUndefined()
  expect(usableSnapshot(old, fresh, T0 + 121_000, 30)).toBeUndefined()
  // A newer version's file is used; one dated later than now is not.
  const newer = { ...theirs(T0), schema: SNAPSHOT_SCHEMA + 1 }
  expect(usableSnapshot(newer, undefined, T0 + 5000, 30)).toBe(newer)
  expect(usableSnapshot(theirs(T0 + 3_600_000), undefined, T0, 30)).toBeUndefined()
})

test('the session named as speaker tells a notice another session found; every other session stays silent', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = machine(on, { agents: TWO, files: [[SNAPSHOT, JSON.stringify(theirs(T0))], [LOCK, lockOf('claude:s-2', T0)]] })
  await $.session.start(START)
  await clock.settle()
  const event = (id: string, at: number, speaker: string): NoticeEvent => ({ key: `claude:${id}:waiting`, about: `claude:${id}`, text: `claude ${id} needs you`, at, n: at, speaker })
  // Two notices in the holder's next snapshot: one for this session to tell, one for another.
  const events = [event('x', T0 + 30_000, 'claude:self-id'), event('y', T0 + 30_000 + 1, 'claude:s-2')]
  pc.files.set(SNAPSHOT, JSON.stringify(theirs(T0 + 30_000, {}, events)))
  pc.files.set(LOCK, lockOf('claude:s-2', T0 + 30_000))
  await clock.advance(40_000)
  expect(pc.notifications).toEqual(['claude x needs you'])
  // It recorded what it told, for the scanning session to read.
  expect(JSON.parse(pc.files.get(`${STATE}/presence/claude-self-id.json`) ?? '{}')).toMatchObject({ voice: true, told: T0 + 30_000 })
  // Reading the same snapshot again tells nothing more.
  pc.files.set(LOCK, lockOf('claude:s-2', T0 + 60_000))
  await clock.advance(30_000)
  expect(pc.notifications.length).toBe(1)
})
