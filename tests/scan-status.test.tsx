import { describe, expect, mock, test } from 'claude-code/testing'

import type { AgentSession } from '../lib/discover'
import { displayNames, findByDisplay, formatSessions, stateOfOwn } from '../lib/discover'
import { DEFAULT_POLICY, matches, type Scope, type Snapshot } from '../lib/model'
import { advance, foldStatus, overlayStatus, withShared, type Found } from '../lib/state'
import { LIMITS, cleanStatus, type OwnStatus } from '../lib/validate'
import { PANE, RUN, START, STATE } from './support/constants'
import { machine, type Agent } from './support/machine'

// Each session says what it is doing when that changes, in a small file of its
// own; the scanning session folds the files in, and an open board reads them
// between scans. Also here: names told apart, and the smaller bounds.
// Synthetic names and folders only.

const T0 = 1_000_000
const OWN = `${STATE}/status/claude-self-id.json`
const TWO: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'working', startedAt: 2 },
]
const app: Scope = { id: 'folder:/work/app', name: 'app', root: '/work/app', via: 'folder', policy: DEFAULT_POLICY, declared: [] }
const session = (id: string, over: Partial<AgentSession> = {}): AgentSession => ({
  key: `claude:${id}`,
  kind: 'claude',
  name: id,
  cwd: '/work/app',
  pid: 1,
  startedAt: 1000,
  state: 'idle',
  source: 'claude-agents',
  ...over,
})

test('a session writes its own state when it changes, once per change, and removes the file when it ends', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = machine(on, { agents: TWO })
  await $.session.start(START)
  await clock.settle()
  expect(pc.files.has(OWN)).toBe(false)

  await clock.advance(2000)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.settle()
  expect(JSON.parse(pc.files.get(OWN) ?? '{}')).toEqual({ key: 'claude:self-id', state: 'waiting', detail: 'permission prompt', at: T0 + 2000 })

  // The same state again writes nothing: the time of the change stays.
  await clock.advance(1000)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.settle()
  expect(JSON.parse(pc.files.get(OWN) ?? '{}').at).toBe(T0 + 2000)

  await $.session.state({ status: 'busy' })
  await clock.settle()
  expect(JSON.parse(pc.files.get(OWN) ?? '{}')).toEqual({ key: 'claude:self-id', state: 'working', at: T0 + 3000 })
  // It never rewrites the shared snapshot for this.
  expect(pc.snapshot()?.at).toBe(T0)

  await $.session.end({ reason: 'other', sessionId: 'self-id', resume: { kind: 'none' } } as never)
  expect(pc.files.has(OWN)).toBe(false)
})

test('an open board shows a session that started waiting within seconds, with no scan in between', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = machine(on, { agents: TWO })
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: '' })
  await clock.settle()
  const scansBefore = pc.calls.filter(argv => argv[0] === 'claude').length
  let ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Button', key: 'queue:claude:s-2' })).toBeUndefined()
  await ui.unmount()

  // worker-b's own copy of the plugin writes its status file two seconds after the scan.
  const own: OwnStatus = { key: 'claude:s-2', state: 'waiting', detail: 'permission prompt', at: T0 + 2000 }
  pc.files.set(`${STATE}/status/claude-s-2.json`, JSON.stringify(own))
  await clock.advance(6000)
  ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Button', key: 'queue:claude:s-2' }))?.text).toContain('worker-b waiting')
  await ui.unmount()
  expect(pc.statusLines.at(-1)).toBe('agents: 0 working, 1 waiting, 0 idle')
  expect(pc.calls.filter(argv => argv[0] === 'claude').length).toBe(scansBefore)
  // Shown only: the snapshot on file is the scanning session's to write, and no notice came from this.
  expect(pc.snapshot()?.sessions.find(member => member.key === 'claude:s-2')?.state).toBe('working')
  expect(pc.notifications).toEqual([])

  // The next scan agrees, takes the time of the change from the file, and the notice is told once.
  pc.it.agents = TWO.map(agent => (agent.sessionId === 's-2' ? { ...agent, status: 'waiting' } : agent))
  await clock.advance(30_000)
  const member = pc.snapshot()?.sessions.find(item => item.key === 'claude:s-2')
  expect(member).toMatchObject({ state: 'waiting', detail: 'permission prompt', since: T0 + 2000 })
  expect(pc.notifications).toEqual(['claude worker-b needs you: permission prompt'])
})

describe('a session\'s own word and the scan', () => {
  const found = (state: AgentSession['state'], detail?: string): Found[] => [{ session: session('a', { state, detail }), scope: app }]
  const own = (state: OwnStatus['state'], at: number, detail?: string) => new Map([['claude:a', { key: 'claude:a', state, at, detail } as OwnStatus]])

  test('the scan is the later word and decides the state; the file adds what it waits for and since when', async () => {
    const agree = foldStatus(found('waiting'), own('waiting', 900, 'input needed'), 1000)[0]
    expect(agree?.session).toMatchObject({ state: 'waiting', detail: 'input needed' })
    expect(agree?.changedAt).toBe(900)
    // The file says waiting, the scan (asked later) says working: the session went on, and the file is behind.
    const behind = foldStatus(found('working'), own('waiting', 900), 1000)[0]
    expect(behind?.session.state).toBe('working')
    expect(behind?.changedAt).toBeUndefined()
    // A file written after the scan began is the later word.
    const after = foldStatus(found('working'), own('waiting', 1001, 'permission prompt'), 1000)[0]
    expect(after?.session).toMatchObject({ state: 'waiting', detail: 'permission prompt' })
    // A session carried over from the last snapshot was not looked at: it is left as it was.
    const kept = advance(undefined, found('idle'), 'claude:a', 500).sessions[0]
    expect(foldStatus([{ session: session('a'), kept }], own('waiting', 1001), 1000)[0]?.changedAt).toBeUndefined()
  })

  test('`since` is the session\'s own time for the change when it fits between the two scans', async () => {
    const first = advance(undefined, found('working'), 'claude:a', 1000)
    const next = advance(first, foldStatus(found('waiting'), own('waiting', 1400), 2000), 'claude:a', 2000)
    expect(next.sessions[0]?.since).toBe(1400)
    // A time from before the last scan, or after this one, is not believed.
    expect(advance(first, [{ ...found('waiting')[0]!, changedAt: 500 }], 'claude:a', 2000).sessions[0]?.since).toBe(2000)
    expect(advance(first, [{ ...found('waiting')[0]!, changedAt: 9000 }], 'claude:a', 2000).sessions[0]?.since).toBe(2000)
  })

  test('laid over a snapshot for the board: only a later word changes anything, and the snapshot itself is untouched', async () => {
    const snapshot = advance(undefined, found('working'), 'claude:a', 1000)
    expect(overlayStatus(snapshot, own('waiting', 900))).toBe(snapshot)
    expect(overlayStatus(snapshot, new Map())).toBe(snapshot)
    const shown = overlayStatus(snapshot, own('waiting', 1500, 'input needed'))
    expect(shown.sessions[0]).toMatchObject({ state: 'waiting', detail: 'input needed', since: 1500 })
    expect(snapshot.sessions[0]?.state).toBe('working')
  })

  test('a status file is read field by field, and the engine\'s words become the board\'s', async () => {
    expect(cleanStatus({ key: 'claude:a', state: 'waiting', at: 5, detail: 'x'.repeat(500), extra: 1 })).toEqual({ key: 'claude:a', state: 'waiting', at: 5, detail: 'x'.repeat(LIMITS.detail) })
    expect(cleanStatus({ key: 'claude:a', state: 'busy', at: 5 })).toBeUndefined()
    expect(cleanStatus({ state: 'idle', at: 5 })).toBeUndefined()
    expect(cleanStatus('idle')).toBeUndefined()
    expect([stateOfOwn('busy'), stateOfOwn('waiting'), stateOfOwn('idle'), stateOfOwn('other')]).toEqual(['working', 'waiting', 'idle', 'unknown'])
  })
})

describe('sessions with the same name', () => {
  const twins = [session('x1', { name: 'worker', startedAt: 3000 }), session('x2', { name: 'Worker', startedAt: 2000 }), session('x3', { name: 'worker', startedAt: 0 }), session('y', { name: 'other' })]

  test('the oldest keeps the name, the others are numbered by start time, the same from any order of the list', async () => {
    const names = displayNames(twins)
    expect([...names].sort()).toEqual([['claude:x1', 'worker#2'], ['claude:x2', 'Worker'], ['claude:x3', 'worker#3'], ['claude:y', 'other']])
    expect([...displayNames([...twins].reverse())].sort()).toEqual([...names].sort())
    // A number a session already carries in its own name is not given twice.
    const taken = displayNames([session('a', { name: 'w', startedAt: 1 }), session('b', { name: 'w', startedAt: 2 }), session('c', { name: 'w#2', startedAt: 3 })])
    expect([...taken.values()]).toEqual(['w', 'w#3', 'w#2'])
  })

  test('the snapshot carries the name to show, the list and a lookup use it, and an older reader keeps it', async () => {
    const snapshot = advance(undefined, twins.map(item => ({ session: item, scope: app })), 'claude:y', 1000)
    expect(snapshot.sessions.map(member => member.display)).toEqual(['worker#2', 'Worker', 'worker#3', 'other'])
    const listed = formatSessions(twins)
    expect(listed).toContain(' worker#2 ')
    expect(listed).toContain(' Worker ')
    expect(listed).toContain(' worker#3 ')
    expect(findByDisplay(snapshot.sessions, 'WORKER#3').map(member => member.key)).toEqual(['claude:x3'])
    expect(findByDisplay(snapshot.sessions, 'worker').map(member => member.key)).toEqual(['claude:x2'])
    expect(findByDisplay(snapshot.sessions, 'nobody')).toEqual([])
  })
})

describe('smaller bounds', () => {
  test('a pattern that could stall is refused where patterns are matched, not only where they are read', async () => {
    expect(matches(['^lead'], 'lead-1')).toBe(true)
    expect(matches(['(a+)+$'], 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!')).toBe(false)
    expect(matches(['(a+)+$', '^a'], 'aaaa')).toBe(true)
    expect(matches(['x'.repeat(300)], 'x'.repeat(300))).toBe(false)
  })

  test('a scan that found more sessions than a snapshot may hold is cut to that limit', async () => {
    const many: Found[] = Array.from({ length: LIMITS.sessions + 50 }, (_, i) => ({ session: session(`s${i}`), scope: app }))
    const snapshot: Snapshot = advance(undefined, many, 'claude:s0', 1000)
    expect(snapshot.sessions.length).toBe(LIMITS.sessions)
    expect(withShared(snapshot, { leases: [], presence: many.map(item => ({ key: item.session.key, busId: 'x', at: 0 })), declines: [] }).presence?.length).toBe(LIMITS.presence)
  })
})
