import { expect, mock, test } from 'claude-code/testing'

import { spawnPath } from '../lib/state'
import { PANE, START, STATE } from './support/constants'
import { machine, type Agent, type Engine, type MachineOptions, type On } from './support/machine'

// Starting a session from the board: the controls, the box, the confirmation, the exact argv
// that runs, and what a failure shows. Synthetic names and folders only.

/** Three sessions in one repository, none of them waiting, and no coordinator yet. */
const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'working', startedAt: 2 },
  { pid: 300, cwd: '/work/app', sessionId: 's-3', name: 'worker-c', status: 'working', startedAt: 3 },
]

const bench = (on: On, more: Partial<MachineOptions> = {}) => machine(on, { agents: AGENTS, answer: 'Start', ...more })

/** The starts that ran: every tmux new-session and claude --bg, with the folder each ran in. */
const starts = (pc: ReturnType<typeof bench>) =>
  pc.runs.filter(run => (run.argv[0] === 'tmux' && run.argv[1] === 'new-session') || (run.argv[0] === 'claude' && run.argv[1] === '--bg'))

async function openBox($: Engine, control: 'start:session' | 'start:coordinator') {
  let ui = await $.ui.mount(PANE)
  await ui.press({ key: control })
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  return ui
}

test('ask: the box shows the name and folder, the person confirms the exact command, and tmux starts it without a shell', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()

  const ui = await openBox($, 'start:session')
  // The name and folder come from the scope; the person cannot type them.
  expect(await ui.find({ key: 'start:brief' })).toBeDefined()
  expect(await ui.find({ key: 'start:cancel' })).toBeDefined()
  expect(await ui.findAll({ type: 'Input' })).toHaveLength(1)
  const text = JSON.stringify(await ui.findAll({ type: 'Text' }))
  expect(text).toContain('/work/app')
  expect(text).toContain('Start a session in app')

  await ui.input({ key: 'start:brief', text: 'fix the login page; then $HOME' })
  await clock.settle()
  await ui.unmount()

  // The person saw the name, the folder and the exact command before anything ran.
  expect(pc.asks).toHaveLength(1)
  expect(pc.asks[0]).toContain('Name: app')
  expect(pc.asks[0]).toContain('Folder: /work/app')
  expect(pc.asks[0]).toContain(`tmux new-session -d -s app -c /work/app claude -n app --permission-mode default 'fix the login page; then $HOME'`)
  expect(starts(pc)).toEqual([
    {
      argv: ['tmux', 'new-session', '-d', '-s', 'app', '-c', '/work/app', 'claude', '-n', 'app', '--permission-mode', 'default', 'fix the login page; then $HOME'],
      cwd: '/work/app',
    },
  ])
  // tmux was looked for before the box opened and again right before the start.
  expect(pc.calls.filter(argv => argv[0] === 'tmux' && argv[1] === '-V')).toHaveLength(2)
  expect(pc.calls.some(argv => argv[0] === 'tmux' && argv[1] === 'has-session' && argv[3] === '=app')).toBe(true)
  expect(pc.toasts.at(-1)).toBe('Started app in /work/app. To stop it: tmux kill-session -t app')
  // The box closed.
  const after = await $.ui.mount(PANE)
  expect(await after.find({ key: 'start:brief' })).toBeUndefined()
  await after.unmount()
})

test('without tmux: claude --bg in the folder, and the notice names claude stop with the id it printed', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  pc.it.hasTmux = false
  pc.it.bgSays = '  claude attach f00d1234      open in this terminal\n  claude stop f00d1234        stop this session\n'
  await $.session.start(START)
  await clock.settle()
  const ui = await openBox($, 'start:session')
  await ui.input({ key: 'start:brief', text: 'write the tests' })
  await clock.settle()
  await ui.unmount()
  expect(pc.asks[0]).toContain('Command, run in /work/app:')
  expect(pc.asks[0]).toContain(`claude --bg -n app --permission-mode default 'write the tests'`)
  expect(starts(pc)).toEqual([{ argv: ['claude', '--bg', '-n', 'app', '--permission-mode', 'default', 'write the tests'], cwd: '/work/app' }])
  expect(pc.toasts.at(-1)).toBe('Started app in /work/app. To stop it: claude stop f00d1234')
})

test('a coordinator: the name gets -coord, a taken name -b, and the brief is followed by the role note', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  pc.it.tmuxSessions = ['app-coord']
  await $.session.start(START)
  await clock.settle()
  const ui = await openBox($, 'start:coordinator')
  await ui.input({ key: 'start:brief', text: 'keep the lanes moving' })
  await clock.settle()
  await ui.unmount()
  const [run] = starts(pc)
  expect(run?.argv.slice(0, 12)).toEqual(['tmux', 'new-session', '-d', '-s', 'app-coord-b', '-c', '/work/app', 'claude', '-n', 'app-coord-b', '--permission-mode', 'default'])
  const brief = run?.argv[12] ?? ''
  expect(brief.startsWith('keep the lanes moving\n\nharness-coordinator: this session coordinates the scope "app".')).toBe(true)
  expect(brief).toContain('Its lanes: this-one, worker-b, worker-c.')
  expect(run?.argv).toHaveLength(13)
  // Recorded, so the session takes the scope's role once it runs (lib/roles.ts).
  expect(JSON.parse(pc.files.get(spawnPath(STATE, 'folder:/work/app')) ?? '{}')).toMatchObject({ scope: 'folder:/work/app', name: 'app-coord-b' })
})

test('the person says no, or writes a brief that starts with a dash: nothing runs', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, { answer: 'Do not start' })
  await $.session.start(START)
  await clock.settle()
  let ui = await openBox($, 'start:session')
  await ui.input({ key: 'start:brief', text: 'do it' })
  await clock.settle()
  await ui.unmount()
  expect(pc.asks).toHaveLength(1)
  expect(pc.toasts.at(-1)).toBe('Nothing was started.')

  pc.it.answer = 'Start'
  ui = await openBox($, 'start:session')
  await ui.input({ key: 'start:brief', text: '--permission-mode=bypassPermissions' })
  await clock.settle()
  await ui.unmount()
  expect(pc.asks).toHaveLength(1)
  expect(pc.toasts.at(-1)).toContain('cannot start with "-"')
  expect(starts(pc)).toEqual([])
})

test('a start that fails: a toast with the first line of its error, the problems line, and no retry', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  pc.it.startFails = { exitCode: 1, stderr: 'duplicate session: app\nmore detail\n' }
  await $.session.start(START)
  await clock.settle()
  const ui = await openBox($, 'start:session')
  await ui.input({ key: 'start:brief', text: 'do it' })
  await clock.settle()
  await ui.unmount()
  expect(pc.toasts.at(-1)).toBe('Could not start app: duplicate session: app')
  await clock.advance(120_000)
  expect(starts(pc)).toHaveLength(1)
  const board = await $.ui.mount(PANE)
  expect(await board.find({ key: 'problems:open' })).toBeDefined()
  await board.unmount()
})

test('tmux gone at the moment of the start: nothing runs, and the toast says why', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  const ui = await openBox($, 'start:session')
  pc.it.hasTmux = false
  await ui.input({ key: 'start:brief', text: 'do it' })
  await clock.settle()
  await ui.unmount()
  expect(starts(pc)).toEqual([])
  expect(pc.toasts.at(-1)).toBe('Did not start app: tmux is not installed now.')
})

test('a scope rooted outside git: the name comes from git rev-parse, and a folder below the root adds its path', async ($, on) => {
  const clock = mock.clock(on)
  // The repository's config names the scope, and roots it at the config's folder.
  const pc = bench(on, {
    agents: AGENTS.map(agent => ({ ...agent, cwd: '/work/mono/services/API' })),
    repos: [],
    files: [['/work/mono/services/API/.harness-coordinator.json', JSON.stringify({ scope: 'api' })]],
  })
  pc.it.gitTop = { '/work/mono/services/API': '/work/Mono' }
  await $.session.start({ ...START, cwd: '/work/mono/services/API' })
  await clock.settle()
  const ui = await openBox($, 'start:session')
  await ui.input({ key: 'start:brief', text: 'do it' })
  await clock.settle()
  await ui.unmount()
  expect(pc.runs.find(run => run.argv[0] === 'git')).toEqual({ argv: ['git', 'rev-parse', '--show-toplevel'], cwd: '/work/mono/services/API' })
  // `/work/Mono` is not above `/work/mono/...` (case): the folder's own name.
  expect(starts(pc)[0]?.argv.slice(4, 7)).toEqual(['api', '-c', '/work/mono/services/API'])

  pc.it.gitTop = { '/work/mono/services/API': '/work/mono' }
  const again = await openBox($, 'start:session')
  await again.input({ key: 'start:brief', text: 'do it' })
  await clock.settle()
  await again.unmount()
  expect(starts(pc)[1]?.argv.slice(4, 5)).toEqual(['mono-services-api'])
})

test('never: no start control on either surface', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, { ownConfig: { coordination: { spawn: 'never' } } })
  await $.session.start(START)
  await clock.settle()
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface } as never)
    expect(await ui.find({ key: 'start:session' })).toBeUndefined()
    expect(await ui.find({ key: 'start:coordinator' })).toBeUndefined()
    await ui.unmount()
  }
  expect(pc.calls.filter(argv => argv[0] === 'tmux' && argv[1] === '-V')).toEqual([])
})

test('a repository config cannot turn starting on', async ($, on) => {
  const clock = mock.clock(on)
  bench(on, { ownConfig: { coordination: { spawn: 'never' } }, repoConfig: { coordination: { spawn: 'auto' } } })
  await $.session.start(START)
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ key: 'start:session' })).toBeUndefined()
  await ui.unmount()
})
