import { expect, mock, test } from 'claude-code/testing'

import { PANE, RUN, START } from './support/constants'
import { displayWidth } from '../lib/layout'
import { machine, type Engine, type MachineOptions, type On } from './support/machine'

// The board's list is one tree of every scope in view: a scope row, then its
// coordinator, its sessions, and the scopes beneath it, drawn with plain
// guides. A scope row opens and folds in place when pressed; nothing zooms.
// Names and folders are synthetic.

// Two repositories, one inside the other: app, and docs beneath it.
const AGENTS = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'waiting', startedAt: 2 },
  { pid: 300, cwd: '/work/app/docs', sessionId: 's-3', name: 'docs-c', status: 'working', startedAt: 3 },
  { pid: 400, cwd: '/work/app/docs', sessionId: 's-4', name: 'docs-d', status: 'idle', startedAt: 4 },
]
const APP = 'row:scope:folder:/work/app'
const DOCS = 'row:scope:folder:/work/app/docs'

async function open($: Engine, on: On, more: Partial<MachineOptions> = {}) {
  const clock = mock.clock(on)
  const pc = machine(on, { agents: AGENTS, repos: ['/work/app', '/work/app/docs'], ...more })
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: '' })
  await clock.settle()
  return { clock, pc }
}

const rowText = async (ui: { find: (query: { type: 'Button'; key: string }) => Promise<{ text?: string } | undefined> }, key: string) =>
  (await ui.find({ type: 'Button', key }))?.text

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the list is one tree with plain guides, on ${surface}`, async ($, on) => {
    await open($, on)
    const ui = await $.ui.mount({ ...PANE, surface })
    // The top scope, open: no guide before it.
    expect(await rowText(ui, APP)).toMatch(/^▸ ▾ ▣ app/)
    // Its sessions, then the scope beneath it, last of its contents.
    expect(await rowText(ui, 'row:claude:s-2')).toMatch(/├─ ✻ ◆ worker-b/)
    expect(await rowText(ui, DOCS)).toMatch(/└─ ▾ ▣ docs/)
    // The sessions of docs, one level deeper.
    expect(await rowText(ui, 'row:claude:s-3')).toMatch(/^ {5}├─ ✻ ● docs-c/)
    expect(await rowText(ui, 'row:claude:s-4')).toMatch(/^ {5}└─ ✻ ○ docs-d/)
    // No breadcrumb.
    expect(await ui.find({ type: 'Button', key: 'crumb:' })).toBeUndefined()
    await ui.unmount()
  })

  test(`in a narrow pane every row of the tree, guides and all, fits the width, on ${surface}`, async ($, on) => {
    await open($, on)
    for (const columns of [20, 40]) {
      const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns: columns } })
      const rows = (await ui.findAll({ type: 'Button' })).filter(button => button.key?.startsWith('row:'))
      expect(rows.length).toBeGreaterThan(0)
      const tooWide = rows.filter(button => displayWidth(button.text) > columns).map(button => button.text)
      expect({ columns, tooWide }).toEqual({ columns, tooWide: [] })
      await ui.unmount()
    }
  })

  test(`pressing a scope row folds it and pressing it again opens it, on ${surface}`, async ($, on) => {
    await open($, on)
    let ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: DOCS })
    await ui.unmount()
    ui = await $.ui.mount({ ...PANE, surface })
    expect(await rowText(ui, DOCS)).toMatch(/└─ ▹ ▣ docs .*· folded/)
    expect(await ui.find({ type: 'Button', key: 'row:claude:s-3' })).toBeUndefined()
    // Still there: the rest of the tree, and no session was shown.
    expect(await ui.find({ type: 'Button', key: 'row:claude:s-2' })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'tab-press:live' })).toBeUndefined()
    await ui.press({ key: DOCS })
    await ui.unmount()
    ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Button', key: 'row:claude:s-3' })).toBeDefined()
    await ui.unmount()
  })

  test(`pressing a session row shows it, and hide stops showing it, on ${surface}`, async ($, on) => {
    const { clock } = await open($, on)
    let ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'row:claude:s-3' })
    await clock.settle()
    await ui.unmount()
    ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Button', key: 'tab-press:live' })).toBeDefined()
    // The tree is still drawn around the shown session.
    expect(await ui.find({ type: 'Button', key: APP })).toBeDefined()
    await ui.press({ key: 'hide' })
    await clock.settle()
    await ui.unmount()
    ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Button', key: 'tab-press:live' })).toBeUndefined()
    await ui.unmount()
  })
}

test('h goes from a session to its scope, then folds the scope, then goes to the scope above', async ($, on) => {
  const { clock } = await open($, on)
  let ui = await $.ui.mount(PANE)
  // Put the cursor on docs-d by showing it, then stop showing it: the cursor stays on its row.
  await ui.press({ key: 'row:claude:s-4' })
  await clock.settle()
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  await ui.press({ key: 'hide' })
  await clock.settle()
  const cursorOn = async () => {
    await ui.unmount()
    ui = await $.ui.mount(PANE)
    return (await ui.findAll({ type: 'Button' })).find(button => button.key?.startsWith('row:') && button.text?.startsWith('▸'))?.key
  }
  expect(await cursorOn()).toBe('row:claude:s-4')
  await ui.press({ key: 'key:h' })
  expect(await cursorOn()).toBe(DOCS)
  await ui.press({ key: 'key:h' })
  expect(await cursorOn()).toBe(DOCS)
  expect(await ui.find({ type: 'Button', key: 'row:claude:s-4' })).toBeUndefined()
  await ui.press({ key: 'key:h' })
  expect(await cursorOn()).toBe(APP)
  await ui.unmount()
})

test('the coordinator line names the coordinator of the scope the cursor is in, and c shows it', async ($, on) => {
  // This session takes app's coordinator role at once: app has enough sessions to want one.
  const agents = [...AGENTS, { pid: 500, cwd: '/work/app', sessionId: 's-5', name: 'worker-e', status: 'idle', startedAt: 5 }]
  const { clock } = await open($, on, { agents, repoConfig: { coordination: { mode: 'auto' } } })
  let ui = await $.ui.mount(PANE)
  // It is listed first beneath app, marked ◉, and named on the first line.
  const rows = (await ui.findAll({ type: 'Button' })).filter(button => button.key?.startsWith('row:')).map(button => button.key)
  expect(rows.slice(0, 2)).toEqual([APP, 'row:claude:self-id'])
  expect(await rowText(ui, 'row:claude:self-id')).toMatch(/├─ ✻ ◉ this-one/)
  expect(await rowText(ui, 'coordinator')).toMatch(/^✻ ◉ this-one coordinator of app/)
  await ui.press({ key: 'coordinator' })
  await clock.settle()
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Button', key: 'tab-press:details' })).toBeDefined()
  await ui.unmount()
})
