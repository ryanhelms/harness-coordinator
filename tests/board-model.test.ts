import { describe, expect, test } from 'claude-code/testing'

import { defaultSettings, type AgentSession } from '../lib/discover'
import { DEFAULT_POLICY, type Scope } from '../lib/model'
import { TREE_KEY, anchorOf, press, scrollBy, startNav, wheel, withCursor, type Nav } from '../lib/nav'
import { advance } from '../lib/state'
import { age, boardOnce, buildBoard } from '../lib/views'

// The board's model: built once for the same inputs, its times by the minute,
// and the keys and marks that scroll it. Synthetic names and folders only.

const scope: Scope = { id: 'folder:/work/app', name: 'app', root: '/work/app', via: 'folder', policy: DEFAULT_POLICY, declared: [] }
const session = (name: string, state: AgentSession['state'] = 'idle'): AgentSession => ({
  key: `claude:${name}`,
  kind: 'claude',
  name,
  cwd: '/work/app',
  pid: 1,
  startedAt: 1,
  state,
  source: 'claude-agents',
})
const many = Array.from({ length: 40 }, (_, index) => session(`lane-${String(index).padStart(2, '0')}`))
const snapshot = advance(
  undefined,
  many.map(item => ({ session: item, scope })),
  'claude:lane-00',
  0,
)
const settings = defaultSettings()
const input = { snapshot, leases: [], settings, now: 125_000 }

describe('the board is built once for the same inputs', () => {
  test('a redraw seconds later finds the same board; a new minute, a new selection or a new scan builds again', async () => {
    const first = boardOnce(undefined, input)
    expect(boardOnce(first, { ...input, now: 179_999 })).toBe(first)
    expect(boardOnce(first, { ...input, now: 180_000 })).not.toBe(first)
    expect(boardOnce(first, { ...input, selected: 'claude:lane-03' })).not.toBe(first)
    expect(boardOnce(first, { ...input, snapshot: { ...snapshot, at: snapshot.at + 1 } })).not.toBe(first)
    // Other settings are another board, even with the same text.
    expect(boardOnce(first, { ...input, settings: defaultSettings() })).not.toBe(first)
    // The same board as one built without the memo, at the minute.
    expect(first.view).toEqual(buildBoard({ ...input, now: 120_000 }))
  })

  test('a time is said in whole minutes, so its text changes once a minute at most', async () => {
    expect([0, 59_999, 60_000, 3_599_999, 3_600_000, 86_400_000, -5, Number.NaN].map(age)).toEqual(['<1m', '<1m', '1m', '59m', '1h', '1d', '<1m', '<1m'])
  })
})

describe('scrolling', () => {
  const view = buildBoard(input)
  const inside: Nav = { ...startNav(), at: scope.id }
  const page = { list: 10, detail: 8, detailMax: 30 }

  test('a page key moves the list a page less one row; on a tab that scrolls it moves the text', async () => {
    // The tree's first row is the scope; its sessions follow.
    expect(press(inside, { key: 'pagedown' }, view, page)?.nav.cursors).toEqual({ [TREE_KEY]: 'claude:lane-08' })
    const open: Nav = { ...inside, selected: 'claude:lane-01', tab: 'transcript' }
    // A transcript starts at its end: a page up moves away from it, a page down back, never past either edge.
    const up = press(open, { key: 'pageup' }, view, page)?.nav
    expect(up?.scroll).toBe(7)
    expect(press({ ...open, scroll: 3 }, { key: 'pagedown' }, view, page)?.nav.scroll).toBe(0)
    expect(scrollBy(open, 100, page).scroll).toBe(30)
    // With the list of keys open, a page key is the engine's, which scrolls that list.
    expect(press({ ...inside, help: true }, { key: 'pagedown' }, view, page)).toBeUndefined()
    // Another tab starts unscrolled.
    expect(press({ ...open, scroll: 5 }, { key: '1' }, view, page)?.nav.scroll ?? 0).toBe(0)
  })

  test('the wheel over the list moves its cursor; over a tab that scrolls it moves the text', async () => {
    expect(wheel(inside, view, 3, false, page).cursors).toEqual({ [TREE_KEY]: 'claude:lane-02' })
    const open: Nav = { ...inside, selected: 'claude:lane-01', tab: 'details' }
    expect(anchorOf(open)).toBe('top')
    expect(wheel(open, view, 3, true, page).scroll).toBe(3)
    // The Live tab has no text to scroll: the wheel moves the list.
    expect(anchorOf({ ...open, tab: 'live' })).toBeUndefined()
  })

  test('! shows the list of problems where the tabs are, and Esc or ! again takes it away', async () => {
    const shown = press(inside, { key: '!' }, view, page)
    expect(shown?.nav.problems).toBe(true)
    // The person's keys leave a session they were typing into.
    expect(shown?.effect).toEqual({ kind: 'compose' })
    expect(anchorOf(shown?.nav ?? inside)).toBe('end')
    expect(press(shown?.nav ?? inside, { key: 'escape' }, view, page)?.nav.problems).toBe(false)
    expect(press(shown?.nav ?? inside, { key: '!' }, view, page)?.nav.problems).toBe(false)
    // Opening a session closes it; a place where it never was gains no field.
    const onLane = withCursor(inside, 'claude:lane-00')
    expect(press({ ...onLane, problems: true }, { key: 'right' }, view, page)?.nav.problems).toBe(false)
    expect('problems' in (press(onLane, { key: 'right' }, view, page)?.nav ?? {})).toBe(false)
  })
})
