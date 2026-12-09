import { describe, expect, test } from 'claude-code/testing'

import { defaultSettings, type AgentSession } from '../lib/discover'
import { DEFAULT_POLICY, type Lease, type Scope } from '../lib/model'
import { TREE_KEY, cursorOf, goTo, levelRows, nextNeeding, press, startNav, withCursor, type Nav } from '../lib/nav'
import { advance } from '../lib/state'
import { buildBoard, hereOnly } from '../lib/views'

// Synthetic names and folders only. Two scopes under one: work > app, lib.
const policy = { ...DEFAULT_POLICY, minSessions: 3 }
const scope = (name: string, root: string): Scope => ({ id: `folder:${root}`, name, root, via: 'folder', policy, declared: [] })
const work = scope('work', '/work')
const app = scope('app', '/work/app')
const lib = scope('lib', '/work/lib')
const session = (name: string, cwd: string, state: AgentSession['state'] = 'idle'): AgentSession => ({
  key: `claude:${name}`,
  kind: 'claude',
  name,
  cwd,
  pid: 1,
  startedAt: 1,
  state,
  source: 'claude-agents',
})
const snapshot = advance(
  undefined,
  [
    { session: session('top', '/work'), scope: work },
    { session: session('app-lead', '/work/app'), scope: app },
    { session: session('app-asks', '/work/app', 'waiting'), scope: app },
    { session: session('lib-asks', '/work/lib', 'waiting'), scope: lib },
  ],
  'claude:top',
  0,
)
const leases: Lease[] = [{ scope: app.id, key: 'claude:app-lead', name: 'app-lead', pid: 1, startedAt: 1, heartbeat: 0 }]
const view = buildBoard({ snapshot, leases, settings: defaultSettings(), now: 60_000 })
const ids = (nav: Nav) => levelRows(view, nav).map(row => row.id)
const on = (id: string, nav: Nav = startNav()): Nav => withCursor(nav, id)
const at = (nav: Nav) => levelRows(view, nav)[cursorOf(nav, levelRows(view, nav))]?.id
const key = (nav: Nav, name: string) => {
  const result = press(nav, { key: name }, view)
  if (!result) throw new Error(`the key ${name} was not taken`)
  return result
}

describe('moving around the board', () => {
  test('the list is one tree: each scope, its coordinator first, its sessions, then the scopes beneath it', async () => {
    expect(ids(startNav())).toEqual([
      'scope:folder:/work',
      'claude:top',
      'scope:folder:/work/app',
      'claude:app-lead',
      'claude:app-asks',
      'scope:folder:/work/lib',
      'claude:lib-asks',
    ])
    // app-lead coordinates app: listed first beneath it, marked as its lead.
    const lead = levelRows(view, startNav()).find(row => row.id === 'claude:app-lead')
    expect(lead?.kind === 'session' && lead.isLead).toBe(true)
    // c shows the coordinator of the scope the cursor is in; lib has none, and this view has no own scope.
    expect(key(on('claude:app-asks'), 'c')).toEqual({
      nav: { ...on('claude:app-asks'), selected: 'claude:app-lead' },
      effect: { kind: 'show', key: 'claude:app-lead' },
    })
    expect(key(on('scope:folder:/work/app'), 'c').effect).toEqual({ kind: 'show', key: 'claude:app-lead' })
    expect(key(on('claude:lib-asks'), 'c').effect).toBeUndefined()
  })

  test('a scope row carries the counts of everything beneath it', async () => {
    const [top] = levelRows(view, startNav())
    expect(top?.kind === 'scope' && top.scope.tally).toEqual({ waiting: 2, stalled: 0, working: 0, idle: 2, unknown: 0 })
    expect(top?.kind === 'scope' && top.sessions).toBe(4)
  })

  test('arrows and vim keys move; the cursor stops at the ends', async () => {
    let nav: Nav = startNav()
    nav = key(nav, 'down').nav
    nav = key(nav, 'j').nav
    expect(cursorOf(nav, levelRows(view, nav))).toBe(2)
    nav = key(key(nav, 'end').nav, 'down').nav
    expect(cursorOf(nav, levelRows(view, nav))).toBe(6)
    nav = key(key(nav, 'g').nav, 'up').nav
    expect(cursorOf(key(nav, 'k').nav, levelRows(view, nav))).toBe(0)
  })

  test('→ on a scope folds it in place and → again opens it; nothing is hidden or shown', async () => {
    const folded = key(on('scope:folder:/work/app'), 'right')
    expect(folded.effect).toBeUndefined()
    expect(folded.nav.collapsed).toEqual([app.id])
    expect(ids(folded.nav)).toEqual(['scope:folder:/work', 'claude:top', 'scope:folder:/work/app', 'scope:folder:/work/lib', 'claude:lib-asks'])
    expect(at(folded.nav)).toBe('scope:folder:/work/app')
    const opened = key(folded.nav, 'l')
    expect(opened.nav.collapsed).toEqual([])
    expect(ids(opened.nav)).toContain('claude:app-asks')
    // While a filter is set every match shows, so → does not fold.
    expect(key({ ...on('scope:folder:/work/app'), filter: 'app' }, 'right').nav.collapsed).toBeUndefined()
  })

  test('← on a session goes to its scope; on an open scope folds it; on a folded scope goes to its parent', async () => {
    let nav = key(on('claude:app-asks'), 'left').nav
    expect(at(nav)).toBe('scope:folder:/work/app')
    nav = key(nav, 'h').nav
    expect(nav.collapsed).toEqual([app.id])
    nav = key(nav, 'left').nav
    expect(at(nav)).toBe('scope:folder:/work')
    // A shown session stays shown: ← only moves in the tree.
    const shown = key({ ...on('claude:app-asks'), selected: 'claude:app-asks' }, 'left')
    expect(shown.nav.selected).toBe('claude:app-asks')
    expect(shown.effect).toBeUndefined()
  })

  test('opening a session shows it; Enter on it again starts typing; back hides it', async () => {
    const shown = key(on('claude:app-asks'), 'return')
    expect(shown.nav.selected).toBe('claude:app-asks')
    expect(shown.effect).toEqual({ kind: 'show', key: 'claude:app-asks' })
    expect(key(shown.nav, 'return').effect).toEqual({ kind: 'type' })
    const hidden = key(shown.nav, 'escape')
    expect(hidden.nav.selected).toBeNull()
    expect(hidden.effect).toEqual({ kind: 'hide' })
  })

  test('Escape undoes one thing at a time, and with nothing open it is left alone', async () => {
    let nav: Nav = { ...startNav(), selected: 'claude:app-lead', zoom: true, help: true, filter: 'app' }
    nav = key(nav, 'escape').nav
    expect(nav.help).toBe(false)
    nav = key(nav, 'escape').nav
    expect(nav.zoom).toBe(false)
    nav = key(nav, 'escape').nav
    expect(nav.selected).toBeNull()
    nav = key(nav, 'escape').nav
    expect(nav.filter).toBe('')
    expect(press(nav, { key: 'escape' }, view)).toBeUndefined()
  })

  test('n and p step through the sessions that need the person, wherever they are', async () => {
    expect(view.queue.map(row => row.name)).toEqual(['app-asks', 'lib-asks'])
    const first = key(startNav(), 'n')
    expect(at(first.nav)).toBe('claude:app-asks')
    expect(first.nav.selected).toBe('claude:app-asks')
    expect(first.effect).toEqual({ kind: 'show', key: 'claude:app-asks' })
    const second = key(first.nav, 'n')
    expect(at(second.nav)).toBe('claude:lib-asks')
    expect(key(second.nav, 'n').nav.selected).toBe('claude:app-asks')
    expect(key(first.nav, 'p').nav.selected).toBe('claude:lib-asks')
    expect(nextNeeding([], null)).toBeUndefined()
  })

  test('a filter narrows the tree by name, keeping the scopes above a match; its keys are text until Enter or Escape', async () => {
    let nav: Nav = key(startNav(), '/').nav
    expect(nav.isFiltering).toBe(true)
    for (const letter of ['l', 'i', 'x']) nav = key(nav, letter).nav
    nav = key(nav, 'backspace').nav
    expect(nav.filter).toBe('li')
    expect(ids(nav)).toEqual(['scope:folder:/work', 'scope:folder:/work/lib', 'claude:lib-asks'])
    // A match inside a folded scope still shows while the filter is set.
    expect(ids({ ...nav, filter: 'asks', collapsed: [work.id] })).toEqual([
      'scope:folder:/work',
      'scope:folder:/work/app',
      'claude:app-asks',
      'scope:folder:/work/lib',
      'claude:lib-asks',
    ])
    expect(key(nav, 'return').nav).toMatchObject({ isFiltering: false, filter: 'li' })
    expect(key(nav, 'escape').nav).toMatchObject({ isFiltering: false, filter: '' })
  })

  test('tabs, zoom, help and the keys that act on the shown session', async () => {
    const shown: Nav = { ...startNav(), at: app.id, selected: 'claude:app-lead' }
    expect(key(shown, '2').nav.tab).toBe('transcript')
    expect(key(shown, '3').nav.tab).toBe('messages')
    expect(key(shown, '4').nav.tab).toBe('details')
    expect(key(shown, '5').nav.tab).toBe('history')
    expect(key(shown, 'b')).toEqual({ nav: { ...shown, briefing: true }, effect: { kind: 'compose' } })
    expect(key({ ...shown, briefing: true }, 'escape').nav.briefing).toBe(false)
    expect(key(shown, 'tab').nav.tab).toBe('transcript')
    expect(press(shown, { key: 'tab', shift: true }, view)?.nav.tab).toBe('history')
    expect(key(shown, 'z').nav.zoom).toBe(true)
    expect(key(startNav(), 'z').nav.zoom).toBe(false)
    expect(key(shown, '?').nav.help).toBe(true)
    expect(key({ ...shown, tab: 'history' }, 't')).toEqual({ nav: { ...shown, tab: 'live' }, effect: { kind: 'type' } })
    expect(key(shown, 'o').effect).toEqual({ kind: 'jump', key: 'claude:app-lead' })
    expect(key(shown, 'r').effect).toEqual({ kind: 'refresh' })
    expect(key(shown, 'x').effect).toEqual({ kind: 'close' })
    expect(press(shown, { key: 'c', ctrl: true }, view)).toBeUndefined()
    expect(press(shown, { key: 'w' }, view)).toBeUndefined()
  })

  test('each row carries the plain guides that draw the tree', async () => {
    expect(levelRows(view, startNav()).map(row => `${row.guide}${row.id}`)).toEqual([
      'scope:folder:/work',
      '├─ claude:top',
      '├─ scope:folder:/work/app',
      '│  ├─ claude:app-lead',
      '│  └─ claude:app-asks',
      '└─ scope:folder:/work/lib',
      '   └─ claude:lib-asks',
    ])
  })

  test('a switches between this folder and every scope, from the top', async () => {
    const inside: Nav = { ...startNav(), at: app.id, selected: 'claude:app-lead' }
    const all = key(inside, 'a')
    expect(all.nav).toMatchObject({ everywhere: true, at: null, selected: null })
    expect(all.effect).toEqual({ kind: 'hide' })
    expect(key(all.nav, 'a').nav.everywhere).toBe(false)
  })

  test('the board covers the folder it is opened from: its own scope and the scopes under it', async () => {
    const names = (selfKey: string | undefined, cwd: string) => {
      const kept = hereOnly(snapshot, selfKey, cwd)
      return `${kept.scopes.map(scope => scope.name).join(',')} | ${kept.sessions.map(member => member.name).join(',')}`
    }
    // From the top folder: everything beneath it.
    expect(names('claude:top', '/work')).toBe('work,app,lib | top,app-lead,app-asks,lib-asks')
    // From one repository: that scope only, not its sibling or its parent.
    expect(names('claude:app-lead', '/work/app')).toBe('app | app-lead,app-asks')
    // From a folder below the repository (a worktree elsewhere): still the session's own scope.
    expect(names('claude:app-asks', '/trees/one')).toBe('app | app-lead,app-asks')
    // From somewhere unrelated, by a session the snapshot does not know: nothing.
    expect(names(undefined, '/else')).toBe(' | ')
  })

  test('m opens the message box; its keys are text until Escape', async () => {
    const shown: Nav = { ...startNav(), at: app.id, selected: 'claude:app-lead' }
    const open = key(shown, 'm')
    expect(open.nav.composing).toBe(true)
    expect(open.effect).toEqual({ kind: 'compose' })
    expect(press(open.nav, { key: 'n' }, view)).toBeUndefined()
    expect(press(open.nav, { key: 'return' }, view)).toBeUndefined()
    expect(key(open.nav, 'escape').nav.composing).toBe(false)
    expect(key(startNav(), 'm').nav.composing).toBe(false)
  })

  test('going to a session puts the cursor on it, opening the scopes above it', async () => {
    const nav = goTo({ ...startNav(), collapsed: [work.id, lib.id, app.id] }, 'claude:lib-asks', lib.id, view)
    expect(nav.collapsed).toEqual([app.id])
    expect(nav.cursors[TREE_KEY]).toBe('claude:lib-asks')
    expect(at(nav)).toBe('claude:lib-asks')
  })
})
