import { expect, mock, test } from 'claude-code/testing'

import { FEATURES, TARGETS } from '../lib/features'
import { PLUGIN, START, TEAM } from './support/constants'
import { machine } from './support/machine'

// The "N need you" mark beside the prompt: shown when sessions wait, hidden at zero, and a press
// opens the board on the first session that needs the person. Names are synthetic.

const beside = (surface: 'terminal' | 'desktop', maxColumns = 40) =>
  ({
    plugin: PLUGIN,
    component: 'BesidePrompt',
    surface,
    props: { maxColumns, floatRows: 0, floatColumns: 0, isWorking: false, view: {} },
  }) as never

for (const surface of TARGETS) {
  test(`the count beside the prompt, on ${surface}: shown while a session waits, and pressed it opens the board there`, async ($, on) => {
    const clock = mock.clock(on)
    const pc = machine(on, { agents: TEAM })
    await $.session.start(START)
    await clock.settle()

    const ui = await $.ui.mount(beside(surface))
    // worker-b waits: one session needs the person.
    const mark = await ui.find({ type: 'Client', key: 'need:open' })
    expect(mark).toBeDefined()
    expect(JSON.stringify(mark?.props)).toContain('1 needs you')
    for (const key of FEATURES.need.capabilities.shown) expect(await ui.find({ key })).toBeDefined()

    // The mount is typed for any surface; both bound surfaces draw a Client and take a pointer.
    const pointed = ui as unknown as { pointer: (event: { type: 'down'; x: number; y: number; button: 'left' }) => Promise<void> }
    await pointed.pointer({ type: 'down', x: 0, y: 0, button: 'left' })
    await clock.settle()
    await ui.unmount()
    expect(pc.panesOpened).toContain('agent-board')
    // The board opened on the waiting session: its tabs are shown.
    const board = await $.ui.mount({ plugin: PLUGIN, component: 'Pane', requestId: 'agent-board', surface: 'terminal', props: { title: 'Agents', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } } as never)
    expect(await board.find({ key: 'tab-press:live' })).toBeDefined()
    expect((await board.findAll({ type: 'Text', text: /worker-b/ })).length).toBeGreaterThan(0)
    await board.unmount()
  })
}

test('the count is hidden when no session needs the person, and when the prompt leaves it no room', async ($, on) => {
  const clock = mock.clock(on)
  const agents = TEAM.map(agent => ({ ...agent, status: 'idle' }))
  machine(on, { agents })
  await $.session.start(START)
  await clock.settle()
  let ui = await $.ui.mount(beside('terminal'))
  expect(await ui.find({ key: 'need:open' })).toBeUndefined()
  await ui.unmount()

  // Now one waits, but the prompt leaves too few columns.
  const waiting = agents[1]
  if (waiting) waiting.status = 'waiting'
  await clock.advance(60_000)
  ui = await $.ui.mount(beside('terminal', 4))
  expect(await ui.find({ key: 'need:open' })).toBeUndefined()
  await ui.unmount()
  ui = await $.ui.mount(beside('terminal'))
  expect(await ui.find({ key: 'need:open' })).toBeDefined()
  await ui.unmount()
})
