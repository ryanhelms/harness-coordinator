import { describe, expect, mock, test } from 'claude-code/testing'

import { DEFAULT_POLICY, type Member, type Scope, type Snapshot } from '../lib/model'
import { DECLINE_MS, decide } from '../lib/roles'
import { BAD_LEASE_MS, DEAD_FILE_MS, leasePath, prunable, type StateFile } from '../lib/state'
import { cleanPresence, cleanSnapshot } from '../lib/validate'
import { BAND, PANE, START, STATE, TEAM } from './support/constants'
import { machine, presence, type Agent } from './support/machine'

// The scanning session removes files whose session is gone; a coordinator that
// loses its lease says so and stops; a "not now" reaches the next candidate;
// a process list is asked once for a look and the scan right after it.
// Synthetic names and folders only.

const T0 = 10_000_000
const TWO: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'working', startedAt: 2 },
]
const APP = 'folder:/work/app'

const member = (id: string): Member => ({
  key: `claude:${id}`,
  kind: 'claude',
  name: id,
  cwd: '/work/app',
  pid: 1,
  startedAt: 1,
  state: 'idle',
  since: 0,
  trail: '',
  same: 0,
})
const snapshotOf = (ids: string[], at = T0): Snapshot => ({ version: 1, at, by: 'claude:a', sessions: ids.map(member), scopes: [] })
const file = (kind: StateFile['kind'], key: string | undefined, at: number, until?: number): StateFile => ({
  path: `/s/${kind}/${key ?? 'bad'}.json`,
  kind,
  key,
  at,
  until,
})

describe('which files the scanning session removes', () => {
  const failed = { claude: false, processes: false, tmux: false }

  test('a file whose session is gone goes after two good scans, once it is ten minutes old', async () => {
    const old = T0 - DEAD_FILE_MS - 1
    const files = [file('presence', 'claude:gone', old), file('status', 'claude:gone', old), file('lease', 'claude:gone', old), file('presence', 'claude:a', old)]
    const first = prunable({ files, snapshot: snapshotOf(['a']), failed, absent: {}, now: T0 })
    expect(first.remove).toEqual([])
    const second = prunable({ files, snapshot: snapshotOf(['a']), failed, absent: first.absent, now: T0 + 30_000 })
    expect(second.remove.map(item => `${item.kind} ${item.key}`)).toEqual(['presence claude:gone', 'status claude:gone', 'lease claude:gone'])
  })

  test('a young file stays, however many scans missed its session; a running session\'s file always stays', async () => {
    const young = [file('presence', 'claude:gone', T0 - 60_000), file('presence', 'claude:a', 1)]
    let absent: Record<string, number> = {}
    for (let round = 0; round < 5; round++) {
      const step = prunable({ files: young, snapshot: snapshotOf(['a']), failed, absent, now: T0 + round * 30_000 })
      expect(step.remove).toEqual([])
      absent = step.absent
    }
  })

  test('a scan whose source for that session failed counts nothing', async () => {
    const files = [file('presence', 'claude:gone', 1)]
    const bad = { ...failed, claude: true }
    let absent: Record<string, number> = {}
    for (let round = 0; round < 4; round++) {
      const step = prunable({ files, snapshot: snapshotOf(['a']), failed: bad, absent, now: T0 + round })
      expect(step.remove).toEqual([])
      absent = step.absent
    }
    // The first good scan counts one: still not enough.
    expect(prunable({ files, snapshot: snapshotOf(['a']), failed, absent, now: T0 }).remove).toEqual([])
  })

  test('an unreadable lease goes once it is a minute old; an ended "not now" goes', async () => {
    const bad = file('lease', undefined, T0 - BAD_LEASE_MS)
    const fresh = file('lease', undefined, T0 - 1000)
    expect(prunable({ files: [bad, fresh], snapshot: snapshotOf([]), failed, absent: {}, now: T0 }).remove).toEqual([bad])
    const ended = file('decline', 'claude:a', T0, T0 - 1)
    const holds = file('decline', 'claude:b', T0, T0 + 1)
    expect(prunable({ files: [ended, holds], snapshot: snapshotOf(['a', 'b']), failed, absent: {}, now: T0 }).remove).toEqual([ended])
  })
})

test('on the machine: the dead session\'s presence, status and lease files go; an unreadable lease goes; live files stay', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const gone = { scope: APP, key: 'claude:gone', name: 'gone', pid: 900, startedAt: 9, heartbeat: T0 - DEAD_FILE_MS - 60_000 }
  const paths = {
    presence: `${STATE}/presence/claude-gone.json`,
    status: `${STATE}/status/claude-gone.json`,
    lease: leasePath(STATE, APP),
    bad: `${STATE}/registry/broken.json`,
    live: `${STATE}/presence/claude-s-2.json`,
  }
  const pc = machine(on, {
    agents: TWO,
    files: [
      presence('gone', 'gone', true),
      presence('s-2', 'worker-b', true),
      [paths.status, JSON.stringify({ key: 'claude:gone', state: 'idle', at: 1 })],
      [paths.lease, JSON.stringify(gone)],
      [paths.bad, 'not a lease'],
    ],
  })
  const old = T0 - DEAD_FILE_MS - 60_000
  for (const path of Object.values(paths)) pc.it.mtimes.set(path, old)

  await $.session.start(START)
  await clock.settle()
  // One scan: the unreadable lease is gone already; the dead session's files wait for a second scan.
  expect(pc.files.has(paths.bad)).toBe(false)
  expect(pc.files.has(paths.presence)).toBe(true)
  expect(pc.files.has(paths.lease)).toBe(true)

  await clock.advance(30_000)
  expect(pc.files.has(paths.presence)).toBe(false)
  expect(pc.files.has(paths.status)).toBe(false)
  expect(pc.files.has(paths.lease)).toBe(false)
  // The running session's file stays, old as it is: it is in the snapshot.
  expect(pc.files.has(paths.live)).toBe(true)
  expect(pc.snapshot()?.presence?.map(item => item.key).sort()).toEqual(['claude:s-2', 'claude:self-id'])
})

test('a coordinator whose lease another session took says so once, stops, and does not write over it', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const path = leasePath(STATE, APP)
  const mine = { scope: APP, key: 'claude:self-id', name: 'this-one', pid: 100, startedAt: 1, heartbeat: T0 }
  const pc = machine(on, { agents: TWO, repoConfig: { coordination: { mode: 'off' } }, files: [[path, JSON.stringify(mine)]] })
  await $.session.start(START)
  await clock.settle()
  expect(JSON.parse(pc.files.get(path) ?? '{}').key).toBe('claude:self-id')
  expect(pc.statusLines.at(-1)).toContain('coordinator of app')

  const theirs = { scope: APP, key: 'claude:s-2', name: 'worker-b', pid: 200, startedAt: 2, heartbeat: T0 + 10_000 }
  pc.files.set(path, JSON.stringify(theirs))
  await clock.advance(30_000)
  expect(pc.toasts.filter(text => text.includes('no longer'))).toEqual(['worker-b now coordinates app. This session no longer does.'])
  expect(JSON.parse(pc.files.get(path) ?? '{}')).toEqual(theirs)
  expect(pc.statusLines.at(-1)).toContain('lane in app')

  // Said once.
  await clock.advance(60_000)
  expect(pc.toasts.filter(text => text.includes('no longer')).length).toBe(1)
})

test('"not now" is shared: the next best session is offered the scope, until the answer ends after thirty minutes', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = machine(on, { agents: TEAM as Agent[] })
  await $.session.start(START)
  await clock.settle()
  const offered = (snapshot: Snapshot, now: number) =>
    snapshot.sessions.filter(item => decide(item.key, snapshot, snapshot.leases ?? [], { now }).kind === 'offer').map(item => item.key)
  const first = pc.snapshot()
  expect(first && offered(first, T0)).toEqual(['claude:self-id'])

  const band = await $.ui.mount(BAND)
  await band.press({ key: 'decline' })
  await band.unmount()
  await clock.advance(30_000)
  const declines = [...pc.files.keys()].filter(path => path.startsWith(`${STATE}/declines/`))
  expect(declines.length).toBe(1)
  expect(JSON.parse(pc.files.get(declines[0] ?? '') ?? '{}')).toMatchObject({ scope: APP, key: 'claude:self-id' })

  // Every session reads the answer from the snapshot, from the next scan on: the offer goes to the next best.
  await clock.advance(30_000)
  const after = pc.snapshot()
  const now = clock.now()
  expect(after?.declines?.map(item => item.key)).toEqual(['claude:self-id'])
  expect(after && offered(after, now)).toEqual(['claude:s-2'])
  // Thirty minutes on, the answer has ended.
  expect(after && offered(after, now + DECLINE_MS)).toEqual(['claude:self-id'])
})

test('a look at the process list and the scan right after it ask ps once', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = machine(on, { agents: TWO })
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 }, command: 'agent-board', args: '' } as never)
  await clock.advance(10_000)
  const ui = await $.ui.mount(PANE)
  const ps = () => pc.calls.filter(argv => argv[0] === 'ps').length
  const before = ps()
  await ui.press({ key: 'key:r' })
  await clock.settle()
  await clock.advance(1000)
  await ui.press({ key: 'key:r' })
  await clock.settle()
  // Two scans, one process list.
  expect(pc.calls.filter(argv => argv[0] === 'claude').length).toBeGreaterThanOrEqual(3)
  expect(ps() - before).toBe(1)
  // A while later it is asked again.
  await clock.advance(5000)
  await ui.press({ key: 'key:r' })
  await clock.settle()
  expect(ps() - before).toBe(2)
  await ui.unmount()
})

test('a presence record keeps its permission mode and plugin version through the snapshot', async () => {
  const record = { key: 'claude:a', busId: 'a', at: 5, hands: true, mode: 'plan', version: '0.11.0' }
  expect(cleanPresence(record)).toEqual(record)
  expect(cleanPresence({ ...record, mode: 'two words', version: 'x'.repeat(41) })).toEqual({ key: 'claude:a', busId: 'a', at: 5, hands: true })
  const scope: Scope = { id: APP, name: 'app', root: '/work/app', via: 'folder', policy: DEFAULT_POLICY, declared: [] }
  const read = cleanSnapshot({ ...snapshotOf(['a']), scopes: [scope], presence: [record] })
  expect(read?.presence).toEqual([record])
})
