import { expect, mock, test } from 'claude-code/testing'

import { BAND, OWN_CONFIG, PANE, PEER, RUN, START } from './support/constants'
import { BOARD_ROW, machine, transcriptOf, type Agent, type Clock, type Engine, type On, sealed } from './support/machine'

// What must never happen, against the pretend machine: a session mirrored or typed into when the
// board is not on screen, a child or a timer left running, a held request that is never let go,
// a key that waits on slow work, a key lost from a line. Names and folders are synthetic.

const SECRET = 'safety-secret'
const TRANSCRIPT = transcriptOf('/work/app', 's-2')

// This session in tmux session alpha, worker-b in beta, worker-c in gamma, in-a-tab in a Terminal.app tab.
const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'working', startedAt: 2 },
  { pid: 300, cwd: '/work/app', sessionId: 's-3', name: 'worker-c', status: 'working', startedAt: 3 },
  { pid: 400, cwd: '/work/app', sessionId: 's-4', name: 'in-a-tab', status: 'working', startedAt: 4 },
]
const PS = [
  '90 1 ttys001 -zsh',
  '100 90 ttys001 claude',
  '95 1 ttys002 -zsh',
  '200 95 ttys002 claude',
  '96 1 ttys003 -zsh',
  '300 96 ttys003 claude',
  '10 1 ?? /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal',
  '20 10 ttys004 -zsh',
  '400 20 ttys004 claude',
].join('\n')
const PANES = 'alpha\t1\t%1\t90\t0\t/work/app\nbeta\t1\t%2\t95\t0\t/work/app\ngamma\t1\t%3\t96\t0\t/work/app'

/**
 * The pretend machine. Every tmux control-mode child is its own: `open()` says which are open.
 * `it` is what the test turns: whether the pane is placed, what `ui.panes` lists, how slow things are.
 */
const bench = (on: On, clock: Clock, seed: [string, string][] = []) =>
  machine(on, {
    agents: AGENTS,
    ps: PS,
    panes: PANES,
    clock,
    secret: SECRET,
    verdict: 'ask',
    files: [[TRANSCRIPT, JSON.stringify({ type: 'user', message: { content: 'hello there' } })], ...seed],
  })

/** What the board's pane shows about typing: the header's words, or nothing. */
async function typingShown($: Engine) {
  const ui = await $.ui.mount(PANE)
  const text = (await ui.find({ type: 'Text', text: /TYPING|WRITING/ }))?.text
  await ui.unmount()
  return text
}

test('a session opened by name while the board could not be placed is shown, and not typed into', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  pc.it.isPlaced = false
  await $.session.start(START)
  await clock.settle()
  const opened = await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
  await clock.settle()
  expect(opened.text).toContain('could not open')
  // The mirror is there for when the pane is placed; typing is not.
  expect(pc.open()).toEqual(['=beta'])
  expect(await typingShown($)).toBeUndefined()
})

test('when the board is gone from the screen by any means, the mirror, typing and the transcript poll stop', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
  await clock.settle()
  let ui = await $.ui.mount(PANE)
  await ui.press({ key: 'tab-press:transcript' })
  await clock.settle()
  await ui.press({ key: 'tab-press:live' })
  await ui.unmount()
  expect(pc.open()).toEqual(['=beta'])
  expect(await typingShown($)).toContain('TYPING into this session')

  // The pane's own close mark: no key of the plugin's was pressed, and its close effect did not run.
  pc.it.uiPanes = []
  await clock.advance(1000)
  expect(pc.open()).toEqual([])
  expect(await typingShown($)).toBeUndefined()
  // Nothing is asked of the child, and no file is looked at, from then on.
  const asked = pc.sent.length
  const looked = pc.stats.length
  await clock.advance(20_000)
  expect(pc.sent.length).toBe(asked)
  expect(pc.stats.length).toBe(looked)
  // The board, opened again, shows the list and no session.
  ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Raster' })).toBeUndefined()
  await ui.unmount()
})

// Another hooks module that closes the board's pane: a close this plugin's own close effect did not make.
const CLOSER = {
  name: 'closer',
  register: (on: On) => {
    on('command.run', { command: 'close-the-board' }, async $ => {
      await $.ui.close({ id: 'agent-board' })
      return { text: 'closed', isTextDisplayOnly: true as const }
    })
  },
}

test('a close of the pane that the plugin did not make is heard at once: nothing waits for the next beat', { plugins: [CLOSER] }, async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
  await clock.settle()
  expect(pc.open()).toEqual(['=beta'])
  expect(await typingShown($)).toContain('TYPING into this session')

  // `ui.panes` still lists the pane, so only the close itself can have stopped things.
  await $.command.run({ ...RUN, command: 'close-the-board', args: '' })
  await clock.settle()
  expect(pc.open()).toEqual([])
  expect(await typingShown($)).toBeUndefined()
})

test('while the board is open but behind another pane, typing stops and the mirror stays', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
  await clock.settle()
  expect(await typingShown($)).toContain('TYPING into this session')
  pc.it.uiPanes = [{ ...BOARD_ROW, isShown: false, isFocused: false }]
  await clock.advance(1000)
  expect(await typingShown($)).toBeUndefined()
  expect(pc.open()).toEqual(['=beta'])
})

test('closing the board with its own key ends the transcript poll with the mirror', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
  await clock.settle()
  let ui = await $.ui.mount(PANE)
  await ui.press({ key: 'stop-typing' })
  await ui.press({ key: 'tab-press:transcript' })
  await clock.settle()
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /hello there/ }))?.text).toBe('you   hello there')
  // The poll runs while the tab is shown.
  const before = pc.stats.filter(path => path === TRANSCRIPT).length
  await clock.advance(4000)
  expect(pc.stats.filter(path => path === TRANSCRIPT).length).toBeGreaterThan(before)

  await ui.press({ key: 'key:x' })
  await clock.settle()
  await ui.unmount()
  expect(pc.open()).toEqual([])
  const after = pc.stats.filter(path => path === TRANSCRIPT).length
  await clock.advance(20_000)
  expect(pc.stats.filter(path => path === TRANSCRIPT).length).toBe(after)
})

test('a request whose holding fails is let go: the next request is held as usual', async ($, on) => {
  const clock = mock.clock(on)
  bench(on, clock)
  const it = { fails: false }
  // The store refuses to keep the held request, once.
  on('state.set', (_, e, next) => {
    if (it.fails && e.key === 'asked' && e.value) return { deny: 'the store is full' }
    return next(e)
  })
  await $.session.start(START)
  await clock.settle()
  const watch = () => $.session.receive({ origin: PEER, text: sealed(SECRET, 'board-1', { op: 'watch' }) })
  const isHeldHere = async () => {
    const band = await $.ui.mount(BAND)
    const isShown = (await band.find({ type: 'Button', key: 'ask:fallback' })) !== undefined
    await band.unmount()
    return isShown
  }
  await watch()

  it.fails = true
  const first = $.tool.check({ tool: 'Bash', tool_use_id: 'call-1', input: { command: 'make' } } as never)
  await clock.advance(500)
  // It falls back to the usual dialog; nothing is left held.
  expect(await first).toMatchObject({ decision: 'ask' })
  expect(await isHeldHere()).toBe(false)

  it.fails = false
  await watch()
  const second = $.tool.check({ tool: 'Bash', tool_use_id: 'call-2', input: { command: 'make' } } as never)
  await clock.advance(500)
  expect(await isHeldHere()).toBe(true)
  await $.session.receive({ origin: PEER, text: sealed(SECRET, 'board-1', { op: 'answer', id: 'call-2', value: 'allow' }) })
  await clock.advance(500)
  expect(await second).toMatchObject({ decision: 'allow' })
})

test('a key is judged at once and what it does is not waited for', async ($, on) => {
  const clock = mock.clock(on)
  const readOnly: [string, string] = [OWN_CONFIG, '{"board":{"typeOnOpen":false}}']
  const pc = bench(on, clock, [readOnly])
  let reads = 0
  on('state.get', (_, e, next) => {
    reads++
    return next(e)
  })
  await $.session.start({ ...START, surface: 'desktop' })
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
  await clock.settle()
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await clock.settle()

  // A key that means nothing on the board is known as such with no call to the engine.
  const before = reads
  await desk.key({ key: 'w', in: 'mirror' })
  expect(reads).toBe(before)

  // `r` scans, and the scan is slow: the key is taken without waiting for it.
  pc.it.scanMs = 60_000
  const scans = pc.calls.filter(argv => argv[0] === 'claude').length
  // Half a second of real time: the pretend clock stands still, so a key that waits for the scan never returns.
  const { setTimeout: later } = globalThis as unknown as { setTimeout: (work: () => void, ms: number) => unknown }
  const late = new Promise<string>(resolve => later(() => resolve('the key waited for the scan'), 500))
  expect(await Promise.race([desk.key({ key: 'r', in: 'mirror' }).then(() => 'the key was taken'), late])).toBe('the key was taken')
  expect(pc.calls.filter(argv => argv[0] === 'claude').length).toBe(scans + 1)
  await clock.advance(60_000)
  await desk.unmount()
})

test('two sessions opened one right after the other leave one child, not two', async ($, on) => {
  const clock = mock.clock(on)
  const readOnly: [string, string] = [OWN_CONFIG, '{"board":{"typeOnOpen":false}}']
  const pc = bench(on, clock, [readOnly])
  await $.session.start({ ...START, surface: 'desktop' })
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
  await clock.settle()
  expect(pc.open()).toEqual(['=beta'])
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await clock.settle()

  // tmux is slow to attach, and two sessions are opened from the list before the first has attached.
  pc.it.openMs = 1000
  const ui = await $.ui.mount(PANE)
  const one = ui.press({ key: 'row:claude:s-3' })
  await clock.settle()
  const two = ui.press({ key: 'row:claude:s-2' })
  await clock.settle()
  await clock.advance(1000)
  await one
  await two
  await clock.settle()
  // The child of the session shown last is the only one open; the one overtaken was closed.
  expect(pc.open()).toEqual(['=beta'])
  expect(pc.kids.map(kid => kid.session)).toEqual(['=beta', '=gamma', '=beta'])
  await ui.unmount()
  await desk.unmount()
})

test('a key pressed while a line is being sent starts the next line', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  const it = { isSlow: false }
  // Reading what the watched session said takes a moment: the time in which the next key arrives.
  on('state.get', async (_, e, next) => {
    if (it.isSlow && e.key === 'hands') {
      // Once: the pane's own drawing reads it too, and must not wait.
      it.isSlow = false
      await clock.sleep(100)
    }
    return next(e)
  })
  await $.session.start({ ...START, surface: 'desktop' })
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'in-a-tab' })
  await clock.settle()
  let desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await desk.key({ key: 'h', in: 'mirror' })
  await desk.key({ key: 'i', in: 'mirror' })
  await clock.settle()

  it.isSlow = true
  const enter = desk.key({ key: 'return', in: 'mirror' })
  await clock.settle()
  const next = desk.key({ key: 'x', in: 'mirror' })
  await clock.settle()
  await clock.advance(200)
  await enter
  await next
  await clock.settle()
  await desk.unmount()

  // The line went as it stood at Enter, and the key after it is the start of the next.
  const typed = pc.calls.filter(argv => (argv[2] ?? '').includes('do script'))
  expect(typed.length).toBe(1)
  expect(typed[0]?.[2]).toContain('do script "hi" in tab i of w')
  desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await desk.find({ type: 'Text', text: /› x/ }))?.text).toContain('› x')
  await desk.unmount()
})
