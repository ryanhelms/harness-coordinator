import { expect, mock, test } from 'claude-code/testing'

import type { Instruction } from '../lib/hands'
import { PANE, PEER, RUN, START } from './support/constants'
import { machine, presence, sealed, type Agent, type Clock, type Engine, type On } from './support/machine'

// A held request takes the keys back from typing. The board shows a session that is driven from
// inside it, and writes a prompt for it; every key joins that prompt. When the session starts to
// hold a request, `y` must answer it, not join the prompt. Names are synthetic.

const SECRET = 'test-secret'

const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'elsewhere', status: 'working', startedAt: 2 },
]

const bench = (on: On) => machine(on, { agents: AGENTS, secret: SECRET, files: [presence('s-2', 'elsewhere', true)] })

const arrive = ($: Engine, clock: Clock, from: string, instruction: Instruction) =>
  $.session.receive({ origin: PEER, text: `<cross-session-message from="uds:/x">\n${sealed(SECRET, from, instruction, clock.now())}\n</cross-session-message>` })

const HELD = { id: 'call-1', kind: 'permission' as const, title: 'Bash', detail: 'make all', options: ['allow', 'deny'] }

const DESK = { ...PANE, surface: 'desktop' } as const

test('a request held while a prompt is written stops the typing, so y answers it; typing comes back after', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'elsewhere' })
  await clock.settle()

  let desk = await $.ui.mount(DESK)
  expect(await desk.find({ type: 'Text', text: /WRITING A PROMPT/ })).toBeDefined()
  await desk.unmount()
  const opened = pc.panesOpened.length

  // The watched session holds a request.
  await arrive($, clock, 's-2', { op: 'state', status: 'waiting', waitingFor: 'permission prompt', held: HELD })
  desk = await $.ui.mount(DESK)
  await clock.settle()
  await desk.unmount()

  desk = await $.ui.mount(DESK)
  // Typing has stopped: the prompt box is no longer taking the keys.
  expect(await desk.find({ type: 'Text', text: /WRITING A PROMPT/ })).toBeUndefined()
  expect(await desk.find({ type: 'Button', key: 'hands:allow' })).toBeDefined()
  // The board asked for the keyboard again.
  expect(pc.panesOpened.length).toBe(opened + 1)
  // No live view takes keys any more: a `y` reaches the board, whose Allow once button it presses.
  expect(await desk.find({ type: 'Client', key: 'mirror' })).toBeUndefined()
  await desk.unmount()
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'hands:allow' })
  await ui.unmount()
  expect(pc.said().findLast(item => item.op === 'answer')).toMatchObject({ to: 's-2', id: 'call-1', value: 'allow' })
  expect(pc.said().filter(item => item.op === 'submit')).toEqual([])

  // The request is answered there: typing comes back, on the same session.
  await arrive($, clock, 's-2', { op: 'state', status: 'working', held: null })
  desk = await $.ui.mount(DESK)
  await clock.settle()
  await desk.unmount()
  desk = await $.ui.mount(DESK)
  expect(await desk.find({ type: 'Text', text: /WRITING A PROMPT/ })).toBeDefined()
  await desk.unmount()
})

test('a request held while the board is not typing changes nothing, and typing does not start after it', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'elsewhere' })
  await clock.settle()
  let ui = await $.ui.mount(PANE)
  await ui.press({ key: 'stop-typing' })
  await ui.unmount()
  await clock.settle()
  const opened = pc.panesOpened.length

  await arrive($, clock, 's-2', { op: 'state', status: 'waiting', held: HELD })
  ui = await $.ui.mount(PANE)
  await clock.settle()
  expect(await ui.find({ type: 'Button', key: 'hands:allow' })).toBeDefined()
  await ui.unmount()
  expect(pc.panesOpened.length).toBe(opened)

  await arrive($, clock, 's-2', { op: 'state', status: 'working', held: null })
  let desk = await $.ui.mount(DESK)
  await clock.settle()
  await desk.unmount()
  desk = await $.ui.mount(DESK)
  expect(await desk.find({ type: 'Text', text: /WRITING A PROMPT/ })).toBeUndefined()
  await desk.unmount()
})

test('a pause left by a board that was closed does not start typing when the board opens again', async ($, on) => {
  const clock = mock.clock(on)
  const pc = machine(on, { agents: AGENTS, secret: SECRET, files: [presence('s-2', 'elsewhere', true)], ownConfig: { board: { typeOnOpen: false } } })
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'elsewhere' })
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'key:t' })
  await ui.unmount()
  await clock.settle()
  let desk = await $.ui.mount(DESK)
  expect(await desk.find({ type: 'Text', text: /WRITING A PROMPT/ })).toBeDefined()
  await desk.unmount()

  // Typing pauses for a request; then the board is closed.
  await arrive($, clock, 's-2', { op: 'state', status: 'waiting', held: HELD })
  desk = await $.ui.mount(DESK)
  await clock.settle()
  await desk.unmount()
  desk = await $.ui.mount(DESK)
  expect(await desk.find({ type: 'Text', text: /WRITING A PROMPT/ })).toBeUndefined()
  await desk.unmount()
  // Closed with the engine's own mark: the board finds its pane gone, and no drawing runs meanwhile.
  const shown = pc.it.uiPanes
  pc.it.uiPanes = []
  await clock.advance(10_000)
  pc.it.uiPanes = shown

  // The board opens again on the same session, read-only.
  await $.command.run({ ...RUN, command: 'agent-board', args: 'elsewhere' })
  await clock.settle()
  await arrive($, clock, 's-2', { op: 'state', status: 'working', held: null })
  desk = await $.ui.mount(DESK)
  await clock.settle()
  await desk.unmount()
  desk = await $.ui.mount(DESK)
  expect(await desk.find({ type: 'Text', text: /WRITING A PROMPT/ })).toBeUndefined()
  await desk.unmount()
})
