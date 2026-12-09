import { expect, mock, test } from 'claude-code/testing'

import { displayWidth } from '../lib/layout'
import { PANE, RUN, START } from './support/constants'
import { machine, type Agent, type Engine, type On } from './support/machine'

// The board in short, narrow, tall and wide panes: every row fits the pane's
// width, the rows fit its height, the selected row is in view with a mark for
// those out of sight, and a pane too small says so in one line.
// Names and folders are synthetic.

// ---- Measuring a drawn tree as a terminal lays it out ----

type Node = { type?: string; props?: Record<string, unknown>; children?: unknown[] }

const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null && 'type' in value

/** Prose given rows of its own: a Text that wraps (the default, which the drawn tree leaves out) on at most `maxLines` rows. */
const isProse = (props: Record<string, unknown>) => props.maxLines !== undefined && (props.wrap === undefined || props.wrap === 'wrap')

const kids = (node: Node): unknown[] => (Array.isArray(node.children) ? node.children : []).filter(child => child !== null && child !== undefined && child !== false && child !== true && child !== '')

/** Columns the element takes on its widest row. A Text that wraps is measured by its widest line, which is at most the pane. */
function widthOf(value: unknown): number {
  if (typeof value === 'string' || typeof value === 'number') return displayWidth(String(value))
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + widthOf(item), 0)
  if (!isNode(value)) return 0
  const props = value.props ?? {}
  const children = kids(value)
  switch (value.type) {
    case 'Raster':
      return Number(props.columns ?? 0)
    case 'Input':
    case 'Client':
      return 0
    case 'Button': {
      const label = typeof props.label === 'string' ? props.label : undefined
      if (label === undefined) return children.reduce((sum: number, child) => sum + widthOf(child), 0)
      // `[ label ]`; a plain one reads `h: label`, or the label alone.
      return displayWidth(label) + (props.plain ? (props.hotkey ? 3 : 0) : 4)
    }
    case 'Text':
      if (isProse(props)) return 0
      return children.reduce((sum: number, child) => sum + widthOf(child), 0)
    default: {
      const isColumn = props.flexDirection === 'column'
      const widths = children.map(widthOf)
      return isColumn ? Math.max(0, ...widths) : widths.reduce((sum, width) => sum + width, 0)
    }
  }
}

/** Rows the element takes. A Text that wraps takes its `maxLines`. */
function rowsOf(value: unknown): number {
  if (typeof value === 'string' || typeof value === 'number') return 1
  if (Array.isArray(value)) return Math.max(0, ...value.map(rowsOf))
  if (!isNode(value)) return 0
  const props = value.props ?? {}
  const children = kids(value)
  switch (value.type) {
    case 'Raster':
      return Number(props.rows ?? 0)
    case 'Text':
      return isProse(props) ? Number(props.maxLines) : 1
    case 'Button':
    case 'Input':
    case 'Client':
      return 1
    default: {
      const rows = children.map(rowsOf)
      return props.flexDirection === 'column' ? rows.reduce((sum, count) => sum + count, 0) : Math.max(0, ...rows)
    }
  }
}

/** Every row of a column, as `[width, text]`, to say which row is too wide. */
function rowsDrawn(value: unknown): { width: number; text: string }[] {
  if (!isNode(value)) return []
  const props = value.props ?? {}
  if (props.flexDirection !== 'column') return [{ width: widthOf(value), text: textOf(value) }]
  return kids(value).flatMap(rowsDrawn)
}

function textOf(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(textOf).join('')
  if (!isNode(value)) return ''
  const label = value.props?.label
  return typeof label === 'string' ? `[${label}]` : kids(value).map(textOf).join('')
}

// ---- The machine ----

const agents = (count: number): Agent[] => [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  ...Array.from({ length: count - 1 }, (_, index) => ({
    pid: 1000 + index,
    cwd: '/work/app',
    sessionId: `s-${index}`,
    name: `worker-${String(index).padStart(3, '0')}`,
    status: index % 7 === 0 ? 'waiting' : index % 3 === 0 ? 'idle' : 'working',
    startedAt: 2 + index,
  })),
]

async function board($: Engine, on: On, count: number, open?: string) {
  const clock = mock.clock(on)
  machine(on, { agents: agents(count) })
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: open ?? '' })
  await clock.settle()
}

const mountAt = ($: Engine, surface: 'terminal' | 'desktop', columns: number, rows: number) =>
  $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns: columns, scroll: { offset: 0, bodyRows: rows } } })

/** The whole drawing: the first Box is the root. */
async function drawn(ui: { find: (query: { type: string }) => Promise<unknown> }) {
  return (await ui.find({ type: 'Box' })) as Node | undefined
}

const SIZES = [
  { columns: 80, rows: 10 },
  { columns: 80, rows: 6 },
  { columns: 40, rows: 24 },
  { columns: 220, rows: 56 },
]

for (const surface of ['terminal', 'desktop'] as const) {
  for (const count of [3, 30, 200]) {
    for (const open of [undefined, 'worker-001']) {
      test(`${count} sessions${open ? ', one shown' : ''}, on ${surface}: every row fits each pane`, async ($, on) => {
        await board($, on, count, open)
        for (const size of SIZES) {
          const ui = await mountAt($, surface, size.columns, size.rows)
          const root = await drawn(ui)
          expect(root).toBeDefined()
          const tooWide = rowsDrawn(root).filter(row => row.width > size.columns)
          expect({ size, tooWide }).toEqual({ size, tooWide: [] })
          expect({ size, rows: Math.min(rowsOf(root), size.rows) }).toEqual({ size, rows: rowsOf(root) })
          await ui.unmount()
        }
      })
    }
  }

  test(`200 sessions on ${surface}: the selected row is in view, with a mark for the rows above and below`, async ($, on) => {
    await board($, on, 200, 'worker-150')
    for (const size of [
      { columns: 80, rows: 10 },
      { columns: 220, rows: 56 },
    ]) {
      const ui = await mountAt($, surface, size.columns, size.rows)
      expect(await ui.find({ type: 'Button', key: 'row:claude:s-150' })).toBeDefined()
      expect(await ui.find({ type: 'Button', key: 'list:up' })).toBeDefined()
      expect(await ui.find({ type: 'Button', key: 'list:down' })).toBeDefined()
      await ui.unmount()
    }
  })

  test(`200 sessions on ${surface}: the down mark brings the next page into view`, async ($, on) => {
    await board($, on, 200, 'worker-000')
    const ui = await mountAt($, surface, 80, 30)
    expect(await ui.find({ type: 'Button', key: 'list:up' })).toBeUndefined()
    const before = String((await ui.find({ type: 'Button', key: 'list:down' }))?.props.label)
    expect(before).toMatch(/^▼ \d+ more$/)
    await ui.press({ key: 'list:down' })
    expect(String((await ui.find({ type: 'Button', key: 'list:up' }))?.props.label)).toMatch(/^▲ \d+ more$/)
    expect(String((await ui.find({ type: 'Button', key: 'list:down' }))?.props.label)).not.toBe(before)
    await ui.unmount()
  })

  test(`a pane too small for the board says so in one line, on ${surface}`, async ($, on) => {
    await board($, on, 3)
    const ui = await mountAt($, surface, 80, 4)
    const line = await ui.find({ type: 'Text', text: /Too small/ })
    expect(line?.text).toContain('at least 20 columns wide and 5 rows tall')
    expect(displayWidth(line?.text ?? '')).toBeLessThanOrEqual(80)
    expect(await ui.find({ type: 'Box' })).toBeUndefined()
    await ui.unmount()
  })
}
