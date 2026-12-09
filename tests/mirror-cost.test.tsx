import { expect, mock, test } from 'claude-code/testing'

import { MAX_FRAMES_ASKED } from '../lib/tmuxctl'
import { PANE, RUN, START } from './support/constants'
import { machine, transcriptOf, type Agent, type Clock, type Machine, type On } from './support/machine'

// What the mirror costs while nothing changes, and under a burst of output:
// frame requests, paints, reads of a terminal tab, looks at a transcript file.
// Counted against the pretend machine. Names, folders and records are synthetic.

// This session in tmux session alpha, worker-b in beta, in-a-tab in a Terminal.app tab.
const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'working', startedAt: 2 },
  { pid: 400, cwd: '/work/app', sessionId: 's-4', name: 'in-a-tab', status: 'working', startedAt: 4 },
]
const PS = [
  '90 1 ttys001 -zsh',
  '100 90 ttys001 claude',
  '95 1 ttys002 -zsh',
  '200 95 ttys002 claude',
  '10 1 ?? /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal',
  '20 10 ttys004 -zsh',
  '400 20 ttys004 claude',
].join('\n')
const PANES = 'alpha\t1\t%1\t90\t0\t/work/app\nbeta\t1\t%2\t95\t0\t/work/app'
const TRANSCRIPT = transcriptOf('/work/app', 's-4')
const record = (text: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })

const bench = (on: On, clock: Clock) =>
  machine(on, { agents: AGENTS, ps: PS, panes: PANES, clock, files: [[TRANSCRIPT, record('first answer')]] })

const frames = (pc: Machine) => pc.sent.filter(text => text.startsWith('capture-pane')).length
const tabReads = (pc: Machine) => pc.calls.filter(argv => argv[0] === 'osascript' && (argv[2] ?? '').includes('return contents of')).length
const looks = (pc: Machine) => pc.stats.filter(path => path === TRANSCRIPT).length

/** The text of the first row of a painted frame: the glyph of each cell, from its packed words. */
function firstRow(cells: string | undefined, columns = 80): string {
  const { atob } = globalThis as unknown as { atob: (text: string) => string }
  const bytes = atob(cells ?? '')
  let text = ''
  for (let cell = 0; cell < columns; cell++) {
    const at = cell * 12
    text += String.fromCodePoint(bytes.charCodeAt(at) | (bytes.charCodeAt(at + 1) << 8) | (bytes.charCodeAt(at + 2) << 16))
  }
  return text.trimEnd()
}

test('a burst of output costs one frame for each frame time, and the last change is still shown', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  await clock.settle()
  // Away from the frames asked for while the session was opened, and between two beats.
  await clock.advance(1500)
  const before = frames(pc)

  // A hundred lines printed within one frame time: fifty in one piece, fifty one by one.
  pc.print('%2', 50)
  await clock.settle()
  for (let i = 0; i < 50; i++) {
    pc.print('%2')
    await clock.settle()
  }
  // One frame at the start of the burst. Before the change this was one for each line.
  expect(frames(pc) - before).toBe(1)
  // And one when the frame time has passed, which shows what the burst ended with.
  pc.it.tmuxScreen = 'the last line'
  await clock.advance(33)
  expect(frames(pc) - before).toBe(2)
  expect(firstRow(pc.blits.at(-1))).toBe('the last line')
  // Nothing more is asked for once the pane is quiet, until the beat.
  await clock.advance(200)
  expect(frames(pc) - before).toBe(2)

  // Output of another pane of that tmux session asks for nothing.
  pc.print('%9', 20)
  await clock.advance(100)
  expect(frames(pc) - before).toBe(2)
  await ui.unmount()
})

test('a frame that shows what is already shown is not painted again', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  await clock.settle()
  expect(firstRow(pc.blits.at(-1))).toBe('hello')
  const painted = pc.blits.length
  const asked = frames(pc)

  // Ten beats and some output, the screen the same each time: frames are asked for, none is painted.
  for (let i = 0; i < 10; i++) {
    pc.print('%2')
    await clock.advance(1000)
  }
  expect(frames(pc)).toBeGreaterThan(asked + 9)
  expect(pc.blits.length).toBe(painted)

  // A changed screen is painted once.
  pc.it.tmuxScreen = 'something new'
  pc.print('%2')
  await clock.advance(1000)
  expect(pc.blits.length).toBe(painted + 1)
  expect(firstRow(pc.blits.at(-1))).toBe('something new')
  await clock.advance(5000)
  expect(pc.blits.length).toBe(painted + 1)
  await ui.unmount()
})

test('a tmux child that stops answering is not asked for ever more frames', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  await clock.settle()

  pc.it.tmuxIsSilent = true
  const before = frames(pc)
  // Five minutes of beats and output. Each ask is given up after two seconds and made again.
  for (let i = 0; i < 300; i++) {
    pc.print('%2')
    await clock.advance(1000)
  }
  expect(frames(pc) - before).toBe(MAX_FRAMES_ASKED)
  await ui.unmount()
})

test('a surface that draws text is redrawn for the last frame of a burst too', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  // Every write of the frame counter: each one redraws the pane.
  let redraws = 0
  on('state.set', (_, e, next) => {
    if (JSON.stringify(e).includes('"frame"')) redraws++
    return next(e)
  })
  await $.session.start({ ...START, surface: 'desktop' })
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
  await clock.settle()
  let desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await clock.advance(1500)
  redraws = 0

  // Two changes 40 ms apart: the second comes too soon after the first one's redraw.
  pc.it.tmuxScreen = 'first change'
  pc.print('%2')
  await clock.advance(40)
  expect(redraws).toBe(1)
  pc.it.tmuxScreen = 'second change'
  pc.print('%2')
  await clock.advance(40)
  expect(redraws).toBe(1)
  // It is drawn when its turn comes, with no further output. Before the change it never was.
  await clock.advance(60)
  expect(redraws).toBe(2)
  await desk.unmount()
  desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const client = await desk.find({ type: 'Client' })
  expect(JSON.stringify(client?.props)).toContain('second change')
  await desk.unmount()
})

test('a terminal tab is read less often while it shows the same text, and fast again on a change or a key', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await $.session.start({ ...START, surface: 'desktop' })
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'in-a-tab' })
  await clock.settle()
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await clock.settle()
  expect(tabReads(pc)).toBe(1)

  // The same text each time: after 1, 2, 4 and 8 seconds, then every 8. Before the change: every second.
  const seen: number[] = []
  for (let second = 1; second <= 31; second++) {
    await clock.advance(1000)
    if (tabReads(pc) > 1 + seen.length) seen.push(second)
  }
  expect(seen).toEqual([1, 3, 7, 15, 23, 31])

  // The tab prints something: the read that finds it puts the fast rate back.
  pc.it.tabScreen = 'a new line\n$ \n'
  await clock.advance(8000)
  const found = tabReads(pc)
  await clock.advance(1000)
  expect(tabReads(pc)).toBe(found + 1)

  // Slow again; then one key on the live view, and the next read is a second away, not eight.
  await clock.advance(2000 + 4000)
  const slow = tabReads(pc)
  await clock.advance(1000)
  expect(tabReads(pc)).toBe(slow)
  await desk.key({ key: 'x', in: 'mirror' })
  await clock.advance(1000)
  expect(tabReads(pc)).toBe(slow + 1)
  // Keys typed one after the other do not put the read off.
  for (let i = 0; i < 5; i++) {
    await desk.key({ key: 'y', in: 'mirror' })
    await clock.advance(500)
  }
  expect(tabReads(pc)).toBeGreaterThan(slow + 2)

  // The look at the board keeps its own pace: a board that leaves the screen ends the reading within a second.
  pc.it.uiPanes = []
  await clock.advance(1000)
  const ended = tabReads(pc)
  await clock.advance(60_000)
  expect(tabReads(pc)).toBe(ended)
  await desk.unmount()
})

test('a transcript is looked at less often while it does not grow, and only what it gained is read', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'in-a-tab' })
  await clock.settle()
  let ui = await $.ui.mount(PANE)
  await ui.press({ key: 'tab-press:transcript' })
  await clock.settle()
  const whole = pc.files.get(TRANSCRIPT) ?? ''
  const ranges = () => pc.reads.filter(item => item.path === TRANSCRIPT).map(item => [item.offset, item.length])
  expect(ranges()).toEqual([[0, whole.length]])
  expect(looks(pc)).toBe(1)

  // It does not grow: looked at after 2, 4, 8 and 16 seconds, then every 16. Before the change: every 2.
  const seen: number[] = []
  for (let second = 2; second <= 62; second += 2) {
    await clock.advance(2000)
    if (looks(pc) > 1 + seen.length) seen.push(second)
  }
  expect(seen).toEqual([2, 6, 14, 30, 46, 62])
  // A file of the same size is not read.
  expect(ranges().length).toBe(1)

  // It gains a record: only the added bytes are read, and the rows before are kept.
  const added = `\n${record('second answer')}\n`
  pc.files.set(TRANSCRIPT, whole + added)
  await clock.advance(16_000)
  expect(ranges().at(-1)).toEqual([whole.length, added.length])
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  expect((await ui.findAll({ type: 'Text', text: /^agent .* answer$/ })).map(item => item.text)).toEqual(['agent first answer', 'agent second answer'])
  // The fast rate is back.
  const grown = looks(pc)
  await clock.advance(2000)
  expect(looks(pc)).toBe(grown + 1)

  // Slow again; then a press on the board, and the next look is two seconds away.
  await clock.advance(4000 + 8000)
  const slow = looks(pc)
  await clock.advance(2000)
  expect(looks(pc)).toBe(slow)
  await ui.press({ key: 'tab-press:transcript' })
  await clock.advance(2000)
  expect(looks(pc)).toBe(slow + 1)

  // A record still being written is not shown in part, and is shown once when it is whole.
  const now = pc.files.get(TRANSCRIPT) ?? ''
  const third = record('third answer')
  pc.files.set(TRANSCRIPT, now + third.slice(0, 25))
  await clock.advance(2000)
  pc.files.set(TRANSCRIPT, `${now + third}\n`)
  await clock.advance(4000)
  expect(ranges().at(-1)).toEqual([now.length, third.length + 1])
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  expect((await ui.findAll({ type: 'Text', text: /^agent .* answer$/ })).map(item => item.text)).toEqual([
    'agent first answer',
    'agent second answer',
    'agent third answer',
  ])
  await ui.unmount()
})
