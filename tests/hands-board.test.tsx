import { expect, mock, test } from 'claude-code/testing'

import type { Instruction } from '../lib/hands'
import { BAND, PANE, PEER, RUN, START } from './support/constants'
import { machine, presence, sealed, type Agent, type Clock, type Engine, type On } from './support/machine'

// Driving a session from inside it, against the pretend machine. One test file
// plays both parts: the watched session, which holds requests and obeys
// instructions, and the board, which sends them. Names are synthetic.

const SECRET = 'test-secret'

const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'elsewhere', status: 'working', startedAt: 2 },
]

/** The pretend machine: the engine asks the person about every call, and the other session's plugin can be driven. */
const bench = (on: On) => machine(on, { agents: AGENTS, secret: SECRET, verdict: 'ask', files: [presence('s-2', 'elsewhere', true)] })

/** Whether this session shows a held request in its band, for the person there. */
async function isHeldHere($: Engine) {
  const band = await $.ui.mount(BAND)
  const shown = (await band.find({ type: 'Button', key: 'ask:fallback' })) !== undefined
  await band.unmount()
  return shown
}

/** A signed instruction arriving from another session now, as the engine wraps it. */
const arrive = ($: Engine, clock: Clock, from: string, instruction: Instruction, secret = SECRET) =>
  $.session.receive({ origin: PEER, text: `<cross-session-message from="uds:/x">\n${sealed(secret, from, instruction, clock.now())}\n</cross-session-message>` })

test('a session that no board watches is never held: the usual dialog asks', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  expect(await $.tool.check({ tool: 'Bash', input: { command: 'make all' } } as never)).toMatchObject({ decision: 'ask' })
  expect(await isHeldHere($)).toBe(false)
  // Nor is it typed into.
  expect(await arrive($, clock, 'board-1', { op: 'submit', text: 'do something' })).toMatchObject({ consumed: expect.any(String) })
  expect(pc.prompts).toEqual([])
})

test('an instruction signed with another secret is not obeyed, and the model never reads it', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  const got = await arrive($, clock, 'board-1', { op: 'watch' }, 'a-guess')
  // It carries this plugin's mark: it stops here, obeyed or not.
  expect(got).toEqual({ consumed: expect.any(String) })
  expect(await $.tool.check({ tool: 'Bash', input: { command: 'make all' } } as never)).toMatchObject({ decision: 'ask' })
  expect(await isHeldHere($)).toBe(false)
  expect(pc.sends).toEqual([])
})

test('a watched session holds a permission request; the board allows that one call', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  // The instruction is taken before the model can read it.
  expect(await arrive($, clock, 'board-1', { op: 'watch' })).toEqual({ consumed: expect.any(String) })

  const pending = $.tool.check({ tool: 'Bash', tool_use_id: 'call-1', input: { command: 'make all' } } as never)
  await clock.advance(500)
  expect(await isHeldHere($)).toBe(true)
  // The board was told what is held.
  const told = pc.said().findLast(item => item.op === 'state')
  expect(told).toMatchObject({ to: 'board-1', held: { id: 'call-1', kind: 'permission', title: 'Bash', detail: 'make all', options: ['allow', 'deny'] } })

  // An answer for another request, or one that is not on offer, changes nothing.
  await arrive($, clock, 'board-1', { op: 'answer', id: 'call-9', value: 'allow' })
  await arrive($, clock, 'board-1', { op: 'answer', id: 'call-1', value: 'allow-always' })
  await clock.advance(1000)
  expect(await isHeldHere($)).toBe(true)
  await arrive($, clock, 'board-1', { op: 'answer', id: 'call-1', value: 'allow' })
  await clock.advance(500)
  expect(await pending).toMatchObject({ decision: 'allow' })
  expect(await isHeldHere($)).toBe(false)
  // Once answered, the board is told nothing is held.
  expect(pc.said().findLast(item => item.op === 'state')).toMatchObject({ held: null })
})

test('the person in the watched session can answer the held request there, or send it to the usual dialog', async ($, on) => {
  const clock = mock.clock(on)
  bench(on)
  await $.session.start(START)
  await clock.settle()
  await arrive($, clock, 'board-1', { op: 'watch' })

  const allowed = $.tool.check({ tool: 'Bash', tool_use_id: 'call-1', input: { command: 'make' } } as never)
  await clock.advance(500)
  let band = await $.ui.mount(BAND)
  expect((await band.find({ type: 'Text', text: /Allow Bash/ }))?.text).toContain('make')
  await band.press({ key: 'ask:allow' })
  await band.unmount()
  await clock.advance(500)
  expect(await allowed).toMatchObject({ decision: 'allow' })

  const usual = $.tool.check({ tool: 'Bash', tool_use_id: 'call-2', input: { command: 'make' } } as never)
  await clock.advance(500)
  band = await $.ui.mount(BAND)
  await band.press({ key: 'ask:fallback' })
  await band.unmount()
  await clock.advance(500)
  expect(await usual).toMatchObject({ decision: 'ask' })
})

test('a deny from the board refuses the call; a request nobody answers goes to the usual dialog', async ($, on) => {
  const clock = mock.clock(on)
  bench(on)
  await $.session.start(START)
  await clock.settle()
  await arrive($, clock, 'board-1', { op: 'watch' })

  const refused = $.tool.check({ tool: 'Bash', tool_use_id: 'call-1', input: { command: 'rm x' } } as never)
  await clock.advance(500)
  await arrive($, clock, 'board-1', { op: 'answer', id: 'call-1', value: 'deny' })
  await clock.advance(500)
  expect(await refused).toMatchObject({ decision: 'deny' })

  // The board keeps watching but nobody answers: after two minutes the engine's verdict stands.
  const unanswered = $.tool.check({ tool: 'Bash', tool_use_id: 'call-2', input: { command: 'make' } } as never)
  await clock.advance(500)
  for (let waited = 0; waited < 130_000; waited += 10_000) {
    await arrive($, clock, 'board-1', { op: 'watch' })
    await clock.advance(10_000)
  }
  expect(await unanswered).toMatchObject({ decision: 'ask' })
})

test('when the watching ends, a held request goes to the usual dialog', async ($, on) => {
  const clock = mock.clock(on)
  bench(on)
  await $.session.start(START)
  await clock.settle()
  await arrive($, clock, 'board-1', { op: 'watch' })
  const held = $.tool.check({ tool: 'Bash', tool_use_id: 'call-1', input: { command: 'make' } } as never)
  await clock.advance(500)
  await arrive($, clock, 'board-1', { op: 'unwatch' })
  await clock.advance(500)
  expect(await held).toMatchObject({ decision: 'ask' })
  // A call the engine already allows is never held.
})

test('a call the engine already allows or denies is not held', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  await arrive($, clock, 'board-1', { op: 'watch' })
  pc.it.verdict = 'allow'
  expect(await $.tool.check({ tool: 'Read', input: { file_path: '/x' } } as never)).toMatchObject({ decision: 'allow' })
  pc.it.verdict = 'deny'
  expect(await $.tool.check({ tool: 'Bash', input: { command: 'x' } } as never)).toMatchObject({ decision: 'deny' })
  expect(await isHeldHere($)).toBe(false)
})

test('a watched session holds a single-choice question; a multi-select one goes to the usual dialog', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  await arrive($, clock, 'board-1', { op: 'watch' })
  // The engine lets the question tool run; asking is what the tool does.
  pc.it.verdict = 'allow'
  const question = { question: 'Which branch?', header: 'Branch', multiSelect: false, options: [{ label: 'main' }, { label: 'develop' }] }

  const pending = $.tool.call({ tool: 'AskUserQuestion', tool_use_id: 'q-1', questions: [question] } as never)
  await clock.advance(500)
  expect(pc.said().findLast(item => item.op === 'state')).toMatchObject({ held: { kind: 'question', title: 'Which branch?', options: ['main', 'develop'] } })
  const heldId = (pc.said().findLast(item => item.op === 'state')?.held as { id: string }).id
  await arrive($, clock, 'board-1', { op: 'answer', id: heldId, value: 'develop' })
  await clock.advance(500)
  expect(await pending).toMatchObject({ result: { answers: { 'Which branch?': 'develop' } } })

  const many = await $.tool.call({ tool: 'AskUserQuestion', questions: [{ ...question, multiSelect: true }] } as never)
  expect(many).toMatchObject({ result: 'asked by the usual dialog' })
})

test('a watching board may submit a prompt and interrupt the turn', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  await arrive($, clock, 'board-1', { op: 'watch' })
  await arrive($, clock, 'board-1', { op: 'submit', text: 'run the tests' })
  await clock.settle()
  expect(pc.prompts).toEqual([{ text: 'run the tests', asUser: true }])
  await $.turn.start({ text: 'run the tests', turnId: 'turn-7' } as never)
  await arrive($, clock, 'board-1', { op: 'abort' })
  expect(pc.aborted).toEqual(['turn-7'])
})

test('watching stops by itself once the board is no longer on screen, however it was closed', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'elsewhere' })
  await clock.settle()
  expect(pc.said().filter(item => item.op === 'watch').length).toBe(1)

  // The board is closed with its own close mark: no key of the plugin's was pressed.
  pc.it.uiPanes = []
  await clock.advance(10_000)
  expect(pc.said().filter(item => item.op === 'watch').length).toBe(1)
  expect(pc.said().findLast(item => item.op === 'unwatch')).toEqual({ to: 's-2', op: 'unwatch', from: 'self-id' })
  await clock.advance(30_000)
  expect(pc.said().filter(item => item.op === 'watch').length).toBe(1)
})

test('the board watches a Claude session outside tmux, shows what it holds, and answers it', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'elsewhere' })
  await clock.settle()
  // Watching is said at once and repeated while the session is shown.
  expect(pc.said().filter(item => item.op === 'watch')).toEqual([{ to: 's-2', op: 'watch', from: 'self-id' }])
  await clock.advance(10_000)
  expect(pc.said().filter(item => item.op === 'watch').length).toBe(2)

  // Its screen cannot be shown: a prompt is written here and submitted there.
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await desk.find({ type: 'Text', text: /WRITING A PROMPT/ }))?.text).toContain('Enter submits it there')
  await desk.unmount()

  // The watched session reports a held request.
  await arrive($, clock, 's-2', { op: 'state', status: 'waiting', waitingFor: 'permission prompt', held: { id: 'call-1', kind: 'permission', title: 'Bash', detail: 'make all', options: ['allow', 'deny'] } })
  let ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /It asks to use/ }))?.text).toContain('It asks to use Bash')
  expect((await ui.find({ type: 'Text', text: /^make all$/ }))?.text).toBe('make all')
  await ui.press({ key: 'hands:allow' })
  expect(pc.said().findLast(item => item.op === 'answer')).toEqual({ to: 's-2', op: 'answer', id: 'call-1', value: 'allow', from: 'self-id' })
  await ui.unmount()

  // A report from a session the board is not watching is not shown.
  await arrive($, clock, 's-9', { op: 'state', status: 'waiting', held: { id: 'x', kind: 'permission', title: 'Odd', detail: '', options: ['allow', 'deny'] } })
  ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /Odd/ })).toBeUndefined()

  // Going back ends the watching.
  await ui.press({ key: 'stop-typing' })
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  await ui.press({ key: 'hide' })
  await clock.settle()
  expect(pc.said().findLast(item => item.op === 'unwatch')).toEqual({ to: 's-2', op: 'unwatch', from: 'self-id' })
  await ui.unmount()
})

test('a held request waits on a child process, which the engine does not count, and closes it', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  await arrive($, clock, 'board-1', { op: 'watch' })

  const allowed = $.tool.check({ tool: 'Bash', tool_use_id: 'call-1', input: { command: 'make' } } as never)
  await clock.advance(500)
  // One child that prints nothing by itself, open for as long as the request is held.
  expect(pc.kids.map(kid => [kid.argv, kid.isOpen])).toEqual([[['cat'], true]])
  // Held well past the time a hook made of sleeps is given.
  for (let waited = 0; waited < 90_000; waited += 10_000) {
    await arrive($, clock, 'board-1', { op: 'watch' })
    await clock.advance(10_000)
  }
  expect(await isHeldHere($)).toBe(true)
  await arrive($, clock, 'board-1', { op: 'answer', id: 'call-1', value: 'allow' })
  await clock.advance(500)
  expect(await allowed).toMatchObject({ decision: 'allow' })
  expect(pc.kids.map(kid => kid.isOpen)).toEqual([false])
})

test('where no child can be started, a held request still waits and is still answered', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  pc.it.hasChild = false
  await $.session.start(START)
  await clock.settle()
  await arrive($, clock, 'board-1', { op: 'watch' })

  const refused = $.tool.check({ tool: 'Bash', tool_use_id: 'call-1', input: { command: 'rm x' } } as never)
  await clock.advance(500)
  expect(await isHeldHere($)).toBe(true)
  await arrive($, clock, 'board-1', { op: 'answer', id: 'call-1', value: 'deny' })
  await clock.advance(500)
  expect(await refused).toMatchObject({ decision: 'deny' })
  expect(pc.kids).toEqual([])
})

test('a request longer than the band shows can be refused there, and allowed only in the usual dialog', async ($, on) => {
  const clock = mock.clock(on)
  bench(on)
  await $.session.start(START)
  await clock.settle()
  await arrive($, clock, 'board-1', { op: 'watch' })

  const pending = $.tool.check({ tool: 'Bash', tool_use_id: 'call-1', input: { command: `echo ${'a'.repeat(200)} && make` } } as never)
  await clock.advance(500)
  const band = await $.ui.mount(BAND)
  expect(await band.find({ type: 'Button', key: 'ask:allow' })).toBeUndefined()
  expect(await band.find({ type: 'Button', key: 'ask:deny' })).toBeDefined()
  await band.press({ key: 'ask:fallback' })
  await band.unmount()
  await clock.advance(500)
  expect(await pending).toMatchObject({ decision: 'ask' })

  // Too long for a board as well: an allow sent anyway is not taken.
  const long = $.tool.check({ tool: 'Bash', tool_use_id: 'call-2', input: { command: `echo ${'a'.repeat(600)} && rm -rf /work` } } as never)
  await clock.advance(500)
  await arrive($, clock, 'board-1', { op: 'answer', id: 'call-2', value: 'allow' })
  await clock.advance(500)
  expect(await isHeldHere($)).toBe(true)
  await arrive($, clock, 'board-1', { op: 'answer', id: 'call-2', value: 'deny' })
  await clock.advance(500)
  expect(await long).toMatchObject({ decision: 'deny' })
})
