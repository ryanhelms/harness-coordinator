import { expect, mock, test } from 'claude-code/testing'

import { leasePath, spawnPath } from '../lib/state'
import { PANE, START, STATE } from './support/constants'
import { machine, type Agent, type MachineOptions, type On } from './support/machine'

// `coordination.spawn: auto`: a coordinator started without asking, and each guard on it.
// Synthetic names and folders only.

const T0 = 1_000_000
const LOCK = `${STATE}/scan-lock.json`
const COOLDOWN = spawnPath(STATE, 'folder:/work/app')
const AUTO = { coordination: { spawn: 'auto' } }

/** Three sessions in one repository, none waiting: the default minimum of three is reached. */
const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'working', startedAt: 2 },
  { pid: 300, cwd: '/work/app', sessionId: 's-3', name: 'worker-c', status: 'working', startedAt: 3 },
]

const bench = (on: On, clock: ReturnType<typeof mock.clock>, more: Partial<MachineOptions> = {}) => {
  const pc = machine(on, { agents: AGENTS, ownConfig: AUTO, clock, ...more })
  // Spawn-auto tests advance hours of mock clock without an open board polling `glance` every 5s.
  pc.it.uiPanes = []
  return pc
}

const starts = (pc: ReturnType<typeof bench>) => pc.runs.filter(run => run.argv[0] === 'tmux' && run.argv[1] === 'new-session')

test('auto: the scan lock holder starts a coordinator, its brief the role note alone, and says how to stop it', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = bench(on, clock)
  await $.session.start(START)
  await clock.settle()
  expect(JSON.parse(pc.files.get(LOCK) ?? '{}').by).toBe('claude:self-id')
  const [run] = starts(pc)
  expect(starts(pc)).toHaveLength(1)
  expect(run?.argv.slice(0, 12)).toEqual(['tmux', 'new-session', '-d', '-s', 'app-coord', '-c', '/work/app', 'claude', '-n', 'app-coord', '--permission-mode', 'default'])
  // The role note alone: nothing before it, nothing after it.
  expect(run?.argv).toHaveLength(13)
  expect(run?.argv[12]?.startsWith('harness-coordinator: this session coordinates the scope "app". Its lanes: this-one, worker-b, worker-c.')).toBe(true)
  expect(run?.argv.join(' ')).not.toMatch(/dangerously|bypass|--permission-mode[= ](?!default)/)
  // No dialog: nobody was asked.
  expect(pc.asks).toEqual([])
  const notice = 'Started coordinator app-coord in /work/app, as coordination.spawn is auto. To stop it: tmux kill-session -t app-coord'
  expect(pc.toasts).toContain(notice)
  expect(pc.notifications).toContain(notice)
  // The record is on file, with the name.
  expect(JSON.parse(pc.files.get(COOLDOWN) ?? '{}')).toEqual({ scope: 'folder:/work/app', at: T0, name: 'app-coord' })

  // Later rounds start nothing more.
  await clock.advance(29 * 60_000)
  expect(starts(pc)).toHaveLength(1)
})

test('auto without tmux: claude --bg in the folder, and the notice names claude stop', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = bench(on, clock)
  pc.it.hasTmux = false
  await $.session.start(START)
  await clock.settle()
  const bg = pc.runs.filter(run => run.argv[0] === 'claude' && run.argv[1] === '--bg')
  expect(bg).toHaveLength(1)
  expect(bg[0]?.argv.slice(0, 6)).toEqual(['claude', '--bg', '-n', 'app-coord', '--permission-mode', 'default'])
  expect(bg[0]?.cwd).toBe('/work/app')
  expect(pc.toasts.some(text => text.endsWith('To stop it: claude stop a1b2c3d4'))).toBe(true)
  // The id it printed is recorded with the name.
  expect(JSON.parse(pc.files.get(COOLDOWN) ?? '{}')).toEqual({ scope: 'folder:/work/app', at: T0, name: 'app-coord', bgId: 'a1b2c3d4' })
})

test('only the session that holds the scan lock starts one', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = bench(on, clock, { files: [[LOCK, JSON.stringify({ by: 'claude:s-2', at: T0, until: T0 + 45_000 })]] })
  await $.session.start(START)
  await clock.settle()
  // It scanned for itself (it had no snapshot to read), but it does not hold the lock.
  expect(JSON.parse(pc.files.get(LOCK) ?? '{}').by).toBe('claude:s-2')
  expect(starts(pc)).toEqual([])
  expect(pc.files.has(COOLDOWN)).toBe(false)
})

test('a record from before names were kept: after a reload, no start until 30 minutes after it', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  // A start ten minutes ago, by this session before it reloaded or by another holder.
  const pc = bench(on, clock, { files: [[COOLDOWN, JSON.stringify({ scope: 'folder:/work/app', at: T0 - 10 * 60_000 })]] })
  await $.session.start(START)
  await clock.settle()
  expect(starts(pc)).toEqual([])
  await clock.advance(19 * 60_000)
  expect(starts(pc)).toEqual([])
  await clock.advance(2 * 60_000)
  expect(starts(pc)).toHaveLength(1)
})

test('never while a session of the scope waits on the person', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = bench(on, clock, { agents: AGENTS.map(agent => (agent.name === 'worker-b' ? { ...agent, status: 'waiting' } : agent)) })
  await $.session.start(START)
  await clock.settle()
  expect(starts(pc)).toEqual([])
  expect(pc.files.has(COOLDOWN)).toBe(false)
  // It stops waiting: the next round starts one.
  pc.it.agents = AGENTS
  await clock.advance(30_000)
  expect(starts(pc)).toHaveLength(1)
})

test('not below the minimum; the start comes once it is reached', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = bench(on, clock, { agents: AGENTS.slice(0, 2) })
  await $.session.start(START)
  await clock.settle()
  expect(starts(pc)).toEqual([])
  pc.it.agents = AGENTS
  await clock.advance(30_000)
  expect(starts(pc)).toHaveLength(1)
})

test('ask: the default never starts one without asking', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = bench(on, clock, { ownConfig: {} })
  await $.session.start(START)
  await clock.advance(5 * 60_000)
  expect(starts(pc)).toEqual([])
  expect(pc.runs.filter(run => run.argv[0] === 'tmux' && run.argv[1] === '-V')).toEqual([])
})

test('at most one start per scope in flight: a round during a slow start does not look at the scope again', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = bench(on, clock)
  pc.it.startMs = 70_000
  await $.session.start(START)
  await clock.settle()
  // Two more rounds pass while the start is still running.
  await clock.advance(60_000)
  const looks = () => pc.runs.filter(run => run.argv[0] === 'tmux' && run.argv[1] === 'has-session')
  expect(looks()).toHaveLength(1)
  await clock.advance(20_000)
  expect(starts(pc)).toHaveLength(1)
})

test('a failed auto start: a toast with the first line, a mark on file, and no retry, after the cooldown either', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = bench(on, clock)
  pc.it.startFails = { exitCode: 1, stderr: 'no server running\nsecond line\n' }
  await $.session.start(START)
  await clock.settle()
  expect(pc.toasts).toContain('Could not start app-coord: no server running')
  expect(JSON.parse(pc.files.get(COOLDOWN) ?? '{}')).toEqual({ scope: 'folder:/work/app', at: T0, name: 'app-coord', failed: true })
  // The cause is fixed, and an hour passes: still nothing, until the person removes the file.
  pc.it.startFails = undefined
  await clock.advance(61 * 60_000)
  expect(starts(pc)).toHaveLength(1)
  pc.files.delete(COOLDOWN)
  await clock.advance(30_000)
  expect(starts(pc)).toHaveLength(2)
})

// The loop 0.13.0 had: under the default `mode: "suggest"` a started coordinator did not take the
// role, so the scope stayed without one and auto started another every 30 minutes.
const STARTED: Agent = { pid: 400, cwd: '/work/app', sessionId: 's-4', name: 'app-coord', status: 'idle', startedAt: T0 }

test('no second start while the started coordinator is alive, whatever its role; 30 minutes after it ends', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = bench(on, clock)
  await $.session.start(START)
  await clock.settle()
  expect(starts(pc)).toHaveLength(1)
  // The started session runs, but nothing here makes it coordinator: the scope stays without one.
  pc.it.agents = [...AGENTS, STARTED]
  pc.it.tmuxSessions = ['app-coord']
  await clock.advance(31 * 60_000)
  await clock.advance(3 * 60 * 60_000)
  expect(starts(pc)).toHaveLength(1)
  expect(JSON.parse(pc.files.get(COOLDOWN) ?? '{}')).toMatchObject({ name: 'app-coord', seen: true })
  // It ends: no start for 30 minutes after that, then one.
  pc.it.agents = AGENTS
  pc.it.tmuxSessions = []
  await clock.advance(60_000)
  const ended = JSON.parse(pc.files.get(COOLDOWN) ?? '{}').endedAt
  expect(typeof ended).toBe('number')
  await clock.advance(28 * 60_000)
  expect(starts(pc)).toHaveLength(1)
  await clock.advance(3 * 60_000)
  expect(starts(pc)).toHaveLength(2)
})

test('the started coordinator takes the role under suggest, and auto does not start again', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = bench(on, clock)
  await $.session.start(START)
  await clock.settle()
  expect(starts(pc)).toHaveLength(1)
  pc.it.agents = [...AGENTS, STARTED]
  pc.it.tmuxSessions = ['app-coord']
  await clock.advance(31 * 60_000)
  expect(starts(pc)).toHaveLength(1)
  // The snapshot every session reads names it, so the older sessions do not claim the scope.
  const snapshot = JSON.parse(pc.files.get(`${STATE}/snapshot.json`) ?? '{}')
  expect(snapshot.spawns).toEqual([expect.objectContaining({ scope: 'folder:/work/app', name: 'app-coord' })])
})

test('the session the plugin started takes its scope under suggest: it claims the lease, nobody is asked', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  // This session is the started one, younger than the two at the root, and its record is on file.
  const agents: Agent[] = [
    { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'app-coord', status: 'idle', startedAt: 9 },
    { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'older-a', status: 'idle', startedAt: 1 },
    { pid: 300, cwd: '/work/app', sessionId: 's-3', name: 'older-b', status: 'idle', startedAt: 2 },
  ]
  const pc = bench(on, clock, { agents, ownConfig: {}, files: [[COOLDOWN, JSON.stringify({ scope: 'folder:/work/app', at: T0 - 60_000, name: 'app-coord' })]] })
  await $.session.start(START)
  await clock.settle()
  await clock.advance(30_000)
  expect(JSON.parse(pc.files.get(leasePath(STATE, 'folder:/work/app')) ?? '{}').key).toBe('claude:self-id')
  expect(pc.asks).toEqual([])
  expect(pc.toasts).toContain('This session now coordinates app')
})

test('an automatic start that cannot even be prepared marks the record failed, and is not tried again', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = bench(on, clock)
  // Every coordinator name is taken in tmux: no name is left.
  pc.it.tmuxSessions = ['app-coord', ...'bcdefghijklmnopqrstuvwxyz'.split('').map(letter => `app-coord-${letter}`)]
  await $.session.start(START)
  await clock.settle()
  expect(JSON.parse(pc.files.get(COOLDOWN) ?? '{}')).toEqual({ scope: 'folder:/work/app', at: T0, failed: true })
  const looks = () => pc.runs.filter(run => run.argv[0] === 'tmux' && run.argv[1] === 'has-session').length
  const first = looks()
  pc.it.tmuxSessions = []
  await clock.advance(61 * 60_000)
  expect(looks()).toBe(first)
  expect(starts(pc)).toEqual([])
})

test('a start never seen 10 minutes after it began is marked failed, named on the problems line, and not retried', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = bench(on, clock)
  await $.session.start(START)
  await clock.settle()
  expect(starts(pc)).toHaveLength(1)
  // app-coord never shows up in the snapshot.
  await clock.advance(9 * 60_000)
  expect(JSON.parse(pc.files.get(COOLDOWN) ?? '{}').failed).toBeUndefined()
  await clock.advance(90_000)
  expect(JSON.parse(pc.files.get(COOLDOWN) ?? '{}')).toEqual({ scope: 'folder:/work/app', at: T0, name: 'app-coord', failed: true })
  const text = `app-coord was never seen 10 minutes after it was started for app. No automatic start goes there until you delete ${COOLDOWN}`
  expect(pc.toasts).toContain(text)
  const board = await $.ui.mount(PANE)
  await board.press({ key: 'problems:open' })
  expect(await board.find({ type: 'Text', text: /app-coord was never seen/ })).toBeDefined()
  await board.unmount()
  // Not retried, after the cooldown either; once the file is deleted, the next round starts one.
  await clock.advance(2 * 60 * 60_000)
  expect(starts(pc)).toHaveLength(1)
  pc.files.delete(COOLDOWN)
  await clock.advance(30_000)
  expect(starts(pc)).toHaveLength(2)
})

test('a failed start bumps the problems count, which draws an open board again', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = bench(on, clock)
  pc.it.startFails = { exitCode: 1, stderr: 'no server running\n' }
  // The board reads the count on every draw, so each write of it draws the board again.
  const bumps: unknown[] = []
  on('state.set', (_, e, next) => {
    if (e.key === 'problems') bumps.push(e)
    return next(e)
  })
  await $.session.start(START)
  await clock.settle()
  expect(pc.toasts).toContain('Could not start app-coord: no server running')
  expect(bumps).toHaveLength(1)
  const board = await $.ui.mount(PANE)
  expect(await board.find({ key: 'problems:open' })).toBeDefined()
  await board.unmount()
})

// Seen live: when `claude --bg` starts Claude Code's daemon, the daemon keeps the output pipe
// open, so the run times out though the session runs.
const DAEMON_STARTED: Agent = { pid: 500, cwd: '/work/app', sessionId: 's-5', name: 'app-coord', status: 'idle', startedAt: T0, kind: 'background', id: '0c7296aa' }

test('a background start that times out but is listed by claude agents succeeded: its id is recorded', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = bench(on, clock)
  pc.it.hasTmux = false
  pc.it.bgHangs = true
  pc.it.bgAgent = DAEMON_STARTED
  await $.session.start(START)
  await clock.settle()
  expect(JSON.parse(pc.files.get(COOLDOWN) ?? '{}')).toEqual({ scope: 'folder:/work/app', at: T0, name: 'app-coord', bgId: '0c7296aa' })
  expect(pc.toasts).toContain('Started coordinator app-coord in /work/app, as coordination.spawn is auto. To stop it: claude stop 0c7296aa')
  expect(pc.toasts.some(text => text.startsWith('Could not start'))).toBe(false)
})

test('a background start that times out but is listed by claude agents succeeded: its id is recorded, even when it has already finished', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = bench(on, clock)
  pc.it.hasTmux = false
  pc.it.bgHangs = true
  pc.it.bgAgent = { ...DAEMON_STARTED, state: 'done' } as Agent
  await $.session.start(START)
  await clock.settle()
  expect(JSON.parse(pc.files.get(COOLDOWN) ?? '{}')).toEqual({ scope: 'folder:/work/app', at: T0, name: 'app-coord', bgId: '0c7296aa' })
  expect(pc.toasts).toContain('Started coordinator app-coord in /work/app, as coordination.spawn is auto. To stop it: claude stop 0c7296aa')
  expect(pc.toasts.some(text => text.startsWith('Could not start'))).toBe(false)
})

test('a background start that times out and is not listed failed; a row of that name from before the start does not count', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0)
  const pc = bench(on, clock)
  pc.it.hasTmux = false
  pc.it.bgHangs = true
  pc.it.bgAgent = { ...DAEMON_STARTED, startedAt: T0 - 1 }
  await $.session.start(START)
  await clock.settle()
  expect(JSON.parse(pc.files.get(COOLDOWN) ?? '{}')).toEqual({ scope: 'folder:/work/app', at: T0, name: 'app-coord', failed: true })
  // The kit reports the rejection in its own words; the toast carries its first line.
  expect(pc.toasts.filter(text => text.startsWith('Could not start app-coord: '))).toHaveLength(1)
  expect(pc.toasts.some(text => text.startsWith('Started coordinator'))).toBe(false)
})
