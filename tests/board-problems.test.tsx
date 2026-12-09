import { expect, mock, test } from 'claude-code/testing'

import { FEATURES } from '../lib/features'
import { PANE, RUN, START } from './support/constants'
import { machine, transcriptOf, type Agent, type Engine, type On } from './support/machine'

// The board's own controls beyond those tests/parity.test.tsx drives, on both
// surfaces: the "more" marks of a long list and of a long tab, and the
// "problems" line with its list. Names and folders are synthetic.

const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'working', startedAt: 2 },
]

const LONG_TRANSCRIPT = Array.from({ length: 60 }, (_, index) =>
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `step ${index} done` }] } }),
).join('\n')

const SURFACES = ['terminal', 'desktop'] as const

async function expectDrawn(ui: { find: (query: { key: string }) => Promise<unknown> }, keys: readonly string[], where: string) {
  const missing: string[] = []
  for (const key of keys) if (!(await ui.find({ key }))) missing.push(key)
  expect({ where, missing }).toEqual({ where, missing: [] })
}

const mountOn = ($: Engine, surface: (typeof SURFACES)[number], rows = 40) =>
  $.ui.mount({ ...PANE, surface, props: { ...PANE.props, scroll: { offset: 0, bodyRows: rows } } })

async function start($: Engine, on: On, agents: Agent[] = AGENTS, files: [string, string][] = []) {
  const clock = mock.clock(on)
  const pc = machine(on, { agents, files })
  await $.session.start(START)
  await clock.settle()
  return { clock, pc }
}

for (const surface of SURFACES) {
  test(`a long list draws its marks, on ${surface}`, async ($, on) => {
    const many = [...AGENTS, ...Array.from({ length: 60 }, (_, index) => ({ ...AGENTS[1], pid: 300 + index, sessionId: `s-${index + 3}`, name: `lane-${String(index).padStart(2, '0')}` }) as Agent)]
    const { clock } = await start($, on, many)
    await $.command.run({ ...RUN, command: 'agent-board', args: 'lane-30' })
    await clock.settle()
    const ui = await mountOn($, surface)
    await expectDrawn(ui, FEATURES.board.capabilities.scrolled, `board, scrolled, ${surface}`)
    await ui.unmount()
  })

  test(`a transcript longer than its rows starts at its end, with a mark for the earlier part, on ${surface}`, async ($, on) => {
    const { clock } = await start($, on, AGENTS, [[transcriptOf('/work/app', 's-2'), LONG_TRANSCRIPT]])
    await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
    await clock.settle()
    let ui = await mountOn($, surface, 24)
    await ui.press({ key: 'tab-press:transcript' })
    await clock.advance(3000)
    await ui.unmount()
    ui = await mountOn($, surface, 24)
    await expectDrawn(ui, FEATURES.board.capabilities.scrolledText, `board, scrolledText, ${surface}`)
    expect(await ui.find({ type: 'Text', text: /step 59 done/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /step 0 done/ })).toBeUndefined()
    // The mark brings the earlier part into view.
    await ui.press({ key: 'detail:up' })
    expect(await ui.find({ type: 'Button', key: 'detail:down' })).toBeDefined()
    await ui.unmount()
  })

  test(`a failure the board swallowed shows as one line, with its list and the way to forget it, on ${surface}`, async ($, on) => {
    // The clipboard refuses: the copy fails, and the board notes it.
    const { clock, pc } = await start($, on)
    pc.it.copyRefuses = 'the clipboard is not available'
    await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
    await clock.settle()
    let ui = await mountOn($, surface)
    expect(await ui.find({ type: 'Text', text: /problem/ })).toBeUndefined()
    await ui.press({ key: 'tab-press:details' })
    await ui.press({ key: 'copy-tmux' })
    await ui.unmount()

    ui = await mountOn($, surface)
    expect((await ui.find({ type: 'Text', text: /1 problem/ }))?.text).toBe('1 problem: ui.copy: the clipboard is not available')
    await expectDrawn(ui, FEATURES.board.capabilities.problems, `board, problems, ${surface}`)

    // The list stands where the session's tabs were.
    await ui.press({ key: 'problems:open' })
    await expectDrawn(ui, FEATURES.board.capabilities.problemsList, `board, problemsList, ${surface}`)
    expect(await ui.find({ type: 'Text', text: /Problems · 1/ })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'tab-press:live' })).toBeUndefined()
    await ui.press({ key: 'problems:close' })
    expect(await ui.find({ type: 'Button', key: 'tab-press:live' })).toBeDefined()

    // Forgotten: the line goes.
    await ui.press({ key: 'problems:clear' })
    expect(await ui.find({ type: 'Text', text: /1 problem/ })).toBeUndefined()
    expect(await ui.find({ type: 'Button', key: 'problems:open' })).toBeUndefined()
    await ui.unmount()
  })
}

test('the wheel over the list moves its cursor, and over a long tab it scrolls the text', async ($, on) => {
  const many = [...AGENTS, ...Array.from({ length: 60 }, (_, index) => ({ ...AGENTS[1], pid: 300 + index, sessionId: `s-${index + 3}`, name: `lane-${String(index).padStart(2, '0')}` }) as Agent)]
  const { clock } = await start($, on, many, [[transcriptOf('/work/app', 's-2'), LONG_TRANSCRIPT]])
  await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
  await clock.settle()
  let ui = await mountOn($, 'terminal', 30)
  await ui.press({ key: 'tab-press:transcript' })
  await clock.advance(3000)
  await ui.unmount()
  ui = await mountOn($, 'terminal', 30)
  const wheel = (row: number, by: number) =>
    $.ui.scroll({ component: 'Pane', requestId: PANE.requestId, offset: 0, by, bodyRows: 30, contentRows: 30, origin: { kind: 'person' }, pointer: { row, column: 4 } })
  const above = async () => Number(/\d+/.exec(String((await ui.find({ type: 'Button', key: 'list:up' }))?.props.label ?? '0'))?.[0])
  const before = await above()
  // Over the list, near its top: worker-b is its last row, so the cursor goes up, and the window with it.
  for (let tick = 0; tick < 6; tick++) await wheel(4, -1)
  await clock.settle()
  await ui.unmount()
  ui = await mountOn($, 'terminal', 30)
  expect(await above()).toBeLessThan(before)
  // Over the transcript, at the foot of the pane: it scrolls toward its start.
  expect(await ui.find({ type: 'Button', key: 'detail:down' })).toBeUndefined()
  await wheel(28, -1)
  await clock.settle()
  await ui.unmount()
  ui = await mountOn($, 'terminal', 30)
  expect(await ui.find({ type: 'Button', key: 'detail:down' })).toBeDefined()
  await ui.unmount()
})

test('with the list of keys open, the wheel is the engine\'s: the list behind it does not move', async ($, on) => {
  const many = [...AGENTS, ...Array.from({ length: 60 }, (_, index) => ({ ...AGENTS[1], pid: 300 + index, sessionId: `s-${index + 3}`, name: `lane-${String(index).padStart(2, '0')}` }) as Agent)]
  const clock = mock.clock(on)
  machine(on, { agents: many })
  // Each move of the board's own list or text is a write of its place.
  let moves = 0
  // The engine's own scrolling, beneath the plugin: counted when the board passes the wheel on.
  let engineScrolls = 0
  on('ui.scroll', () => {
    engineScrolls++
    return {}
  })
  on('state.set', (_, e, next) => {
    if (e.key === 'nav') moves++
    return next(e)
  })
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'lane-30' })
  await clock.settle()
  const ui = await mountOn($, 'terminal')
  const wheel = (by: number) =>
    $.ui.scroll({ component: 'Pane', requestId: PANE.requestId, offset: 0, by, bodyRows: 40, contentRows: 40, origin: { kind: 'person' }, pointer: { row: 4, column: 4 } })
  // The board is planned to fit: the wheel moves its list.
  moves = 0
  await wheel(1)
  await clock.settle()
  expect(moves).toBe(1)
  expect(engineScrolls).toBe(0)
  // The list of keys is taller than a short pane: the wheel goes to the engine, and the list stays.
  await ui.press({ key: 'key:?' })
  expect(await ui.find({ type: 'Text', text: /^Keys$/ })).toBeDefined()
  moves = 0
  for (const by of [3, -1, -1]) await wheel(by)
  await clock.settle()
  expect(moves).toBe(0)
  expect(engineScrolls).toBe(3)
  await ui.unmount()
})
