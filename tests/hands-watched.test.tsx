import { expect, mock, test } from 'claude-code/testing'

import type { Instruction } from '../lib/hands'
import { BAND, PANE, PEER, RUN, START, STATE } from './support/constants'
import { machine, presence, sealed, type Agent, type Clock, type Engine, type On } from './support/machine'

// What the two people see: the line in a watched session, with its way out, and what the board
// says when the session it asked does not answer. Names are synthetic.

const SECRET = 'watched-secret'

const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'elsewhere', status: 'working', startedAt: 2 },
]

const bench = (on: On, files: [string, string][] = [presence('s-2', 'elsewhere', true)]) => machine(on, { agents: AGENTS, secret: SECRET, verdict: 'ask', files })

const arrive = ($: Engine, clock: Clock, from: string, instruction: Instruction) =>
  $.session.receive({ origin: PEER, text: `<cross-session-message from="uds:/x">\n${sealed(SECRET, from, instruction, clock.now())}\n</cross-session-message>` })

/** The line a watched session shows, or undefined when it shows none. */
async function watchedLine($: Engine, surface: 'terminal' | 'desktop' = 'terminal') {
  const band = await $.ui.mount({ ...BAND, surface })
  const button = await band.find({ type: 'Button', key: 'watched:stop' })
  const line = button ? (await band.find({ type: 'Text', text: /is watching this session/ }))?.text : undefined
  await band.unmount()
  return line
}

/** This session's permission mode, as the engine publishes it. */
const inMode = (on: On, mode: string) =>
  on('state.get', (_, e, next) => ((e as { plugin: string }).plugin === 'engine' ? ({ value: { value: mode, version: 1 } } as never) : next(e)))

test('a watched session says so above its prompt, on both surfaces, for as long as it is watched', async ($, on) => {
  const clock = mock.clock(on)
  bench(on)
  await $.session.start(START)
  await clock.settle()
  expect(await watchedLine($)).toBeUndefined()

  await arrive($, clock, 's-2', { op: 'watch' })
  // The board's session by its name, as the scan knows it.
  expect(await watchedLine($)).toBe('An agent board in elsewhere is watching this session: it can send prompts here and answer its requests. ')
  expect(await watchedLine($, 'desktop')).toContain('An agent board in elsewhere')

  // A held request takes the band; the line returns when it is answered.
  const pending = $.tool.check({ tool: 'Bash', tool_use_id: 'call-1', input: { command: 'make' } } as never)
  await clock.advance(500)
  expect(await watchedLine($)).toBeUndefined()
  await arrive($, clock, 's-2', { op: 'answer', id: 'call-1', value: 'deny' })
  await clock.advance(500)
  await pending
  expect(await watchedLine($)).toBeDefined()

  await arrive($, clock, 's-2', { op: 'unwatch' })
  expect(await watchedLine($)).toBeUndefined()
})

test('the line comes down by itself when the board stops repeating its watch', async ($, on) => {
  const clock = mock.clock(on)
  bench(on)
  await $.session.start(START)
  await clock.settle()
  // A board the scan does not know is named by the start of its id.
  await arrive($, clock, 'board-0123456789', { op: 'watch' })
  expect(await watchedLine($)).toContain('An agent board in session board-01 is watching')
  await clock.advance(29_000)
  expect(await watchedLine($)).toBeDefined()
  await clock.advance(4_000)
  expect(await watchedLine($)).toBeUndefined()
})

test('`Stop being watched` ends it from this side: the board is told, and its watch is ignored for ten minutes', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  await arrive($, clock, 's-2', { op: 'watch' })
  const band = await $.ui.mount(BAND)
  await band.press({ key: 'watched:stop' })
  await band.unmount()
  await clock.settle()
  expect(await watchedLine($)).toBeUndefined()
  expect(pc.said().at(-1)).toMatchObject({ to: 's-2', op: 'state', status: 'declined', held: null, from: 'self-id' })

  // The board repeats its watch: nothing is held, nothing is typed, and it is told again.
  const told = pc.sends.length
  await clock.advance(10_000)
  await arrive($, clock, 's-2', { op: 'watch' })
  expect(pc.said().slice(told)).toMatchObject([{ to: 's-2', op: 'state', status: 'declined' }])
  expect(await watchedLine($)).toBeUndefined()
  expect(await $.tool.check({ tool: 'Bash', input: { command: 'make' } } as never)).toMatchObject({ decision: 'ask' })
  await arrive($, clock, 's-2', { op: 'submit', text: 'do something' })
  await clock.settle()
  expect(pc.prompts).toEqual([])
  // Another board is not refused for it.
  await arrive($, clock, 'board-9', { op: 'watch' })
  expect(await watchedLine($)).toBeDefined()
  await arrive($, clock, 'board-9', { op: 'unwatch' })

  // Ten minutes on, the same board may watch again.
  await clock.advance(600_000)
  await arrive($, clock, 's-2', { op: 'watch' })
  expect(await watchedLine($)).toContain('elsewhere')
})

test('a held request is let go at once when the board says unwatch', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  await arrive($, clock, 's-2', { op: 'watch' })
  let verdict: unknown
  void $.tool.check({ tool: 'Bash', tool_use_id: 'call-1', input: { command: 'make' } } as never).then(got => (verdict = got))
  await clock.advance(1000)
  expect(verdict).toBeUndefined()
  await arrive($, clock, 's-2', { op: 'unwatch' })
  // The wait looks every 250 ms: no later than that, and long before the two minutes.
  await clock.advance(250)
  expect(verdict).toMatchObject({ decision: 'ask' })
  expect(pc.kids.map(kid => kid.isOpen)).toEqual([false])
})

test('a held request is let go as soon as the watch lapses, not after two minutes', async ($, on) => {
  const clock = mock.clock(on)
  bench(on)
  await $.session.start(START)
  await clock.settle()
  await arrive($, clock, 's-2', { op: 'watch' })
  await clock.advance(20_000)
  let verdict: unknown
  void $.tool.check({ tool: 'Bash', tool_use_id: 'call-1', input: { command: 'make' } } as never).then(got => (verdict = got))
  // The watch has ten seconds left, and the board never repeats it.
  await clock.advance(9_500)
  expect(verdict).toBeUndefined()
  await clock.advance(1_000)
  expect(verdict).toMatchObject({ decision: 'ask' })
})

test('this session writes its permission mode and plugin version in its presence file', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  inMode(on, 'acceptEdits')
  await $.session.start(START)
  await clock.settle()
  const mine = JSON.parse(pc.files.get(`${STATE}/presence/claude-self-id.json`) ?? '{}') as Record<string, unknown>
  expect(mine).toMatchObject({ key: 'claude:self-id', hands: true, mode: 'acceptEdits' })
  expect(typeof mine.version).toBe('string')
})

/** What the board says under the shown session. */
async function boardSays($: Engine, pattern: RegExp) {
  const ui = await $.ui.mount(PANE)
  const text = (await ui.find({ type: 'Text', text: pattern }))?.text
  await ui.unmount()
  return text
}

test('the board says when the two sessions are in different permission modes', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, [presence('s-2', 'elsewhere', true, { mode: 'plan' })])
  inMode(on, 'default')
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'elsewhere' })
  await clock.settle()
  expect(await boardSays($, /permission modes/)).toContain(
    'This session and that one are in different permission modes (default and plan): Claude Code holds messages between them. Put both in the same mode.',
  )
  // It keeps asking: the person may change the mode. Once that session answers, the note goes.
  await clock.advance(10_000)
  expect(pc.said().filter(item => item.op === 'watch').length).toBe(2)
  await arrive($, clock, 's-2', { op: 'state', status: 'watched', held: null })
  expect(await boardSays($, /permission modes/)).toBeUndefined()
  expect(await boardSays($, /Driven from inside/)).toBeDefined()
})

test('the board says "no answer yet" when nothing explains the silence', async ($, on) => {
  const clock = mock.clock(on)
  bench(on, [presence('s-2', 'elsewhere', true, { mode: 'default' })])
  inMode(on, 'default')
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'elsewhere' })
  await clock.settle()
  expect(await boardSays($, /No answer yet/)).toContain('No answer yet.')
  expect(await boardSays($, /permission modes|older version/)).toBeUndefined()
})

test('a session on a version from before signing is not sent instructions its model would read; the board says why', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, [presence('s-2', 'elsewhere', true, { version: null })])
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'elsewhere' })
  await clock.settle()
  expect(await boardSays($, /older version/)).toContain('That session runs an older version of this plugin: reload its plugins.')
  await clock.advance(30_000)
  expect(pc.sends).toEqual([])
  // Going back takes the note down.
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'hide' })
  await ui.unmount()
  await clock.settle()
  expect(await boardSays($, /older version/)).toBeUndefined()
  expect(pc.sends).toEqual([])
})

test('the board says when that session declined to be watched, and stops asking', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'elsewhere' })
  await clock.settle()
  await arrive($, clock, 's-2', { op: 'state', status: 'watched', held: null })
  // Only the session the board watches can decline.
  await arrive($, clock, 's-9', { op: 'state', status: 'declined', held: null })
  expect(await boardSays($, /declined/)).toBeUndefined()
  await arrive($, clock, 's-2', { op: 'state', status: 'declined', held: null })
  expect(await boardSays($, /declined/)).toContain('That session declined to be watched.')
  const told = pc.sends.length
  await clock.advance(60_000)
  expect(pc.sends.length).toBe(told)
})

test('a question whose explanations do not fit the band is shown there without answers; the board shows all of it', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  await arrive($, clock, 's-2', { op: 'watch' })
  pc.it.verdict = 'allow'
  const options = [
    { label: 'main', description: `The released line. ${'Everything on it has shipped. '.repeat(4)}` },
    { label: 'develop', description: 'Where work lands first.' },
  ]
  const pending = $.tool.call({ tool: 'AskUserQuestion', tool_use_id: 'q-1', questions: [{ question: 'Which branch?', header: 'Branch', multiSelect: false, options }] } as never)
  await clock.advance(500)
  // The board is given every word.
  const held = pc.said().findLast(item => item.op === 'state')?.held as { detail: string; options: string[] }
  expect(held.options).toEqual(['main', 'develop'])
  expect(held.detail).toContain('Everything on it has shipped. Everything on it has shipped. Everything on it has shipped. Everything on it has shipped.')
  expect(held.detail).toContain('develop: Where work lands first.')
  // The band cuts it, so the band offers no answer: only the usual dialog, which shows all of it.
  const band = await $.ui.mount(BAND)
  expect(await band.find({ type: 'Button', key: 'ask:option:0' })).toBeUndefined()
  await band.press({ key: 'ask:fallback' })
  await band.unmount()
  await clock.advance(500)
  expect(await pending).toMatchObject({ result: 'asked by the usual dialog' })

  // A question with an option too long to show whole is not held at all.
  const long = [{ label: 'x'.repeat(41) }, { label: 'develop' }]
  expect(await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Which branch?', multiSelect: false, options: long }] } as never)).toMatchObject({ result: 'asked by the usual dialog' })
})
