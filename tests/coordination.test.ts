import { describe, expect, test } from 'claude-code/testing'

import { mergeSettings, parseRaw } from '../lib/config'
import { mayAct } from '../lib/actions'
import { defaultSettings, type AgentSession } from '../lib/discover'
import { parentsOf, repoRootOf, resolveScope } from '../lib/hierarchy'
import { DEFAULT_POLICY, type Lease, type Scope, type Snapshot } from '../lib/model'
import { assign, decide, score } from '../lib/roles'
import { advance, leasePath, noticesBetween, parseSnapshot, stateDir } from '../lib/state'
import { buildBoard, statusLine } from '../lib/views'

// Synthetic names and folders only: nothing here is taken from a real project.
const settings = defaultSettings()

const scope = (over: Partial<Scope> = {}): Scope => ({
  id: 'folder:/work/app',
  name: 'app',
  root: '/work/app',
  via: 'folder',
  policy: { ...DEFAULT_POLICY, minSessions: 2 },
  declared: [],
  ...over,
})

const session = (id: string, over: Partial<AgentSession> = {}): AgentSession => ({
  key: `claude:${id}`,
  kind: 'claude',
  name: id,
  cwd: '/work/app',
  pid: 1,
  startedAt: 1000,
  state: 'idle',
  source: 'claude-agents',
  ...over,
})

function snap(sessions: AgentSession[], in_: Scope = scope(), previous?: Snapshot, now = 10_000): Snapshot {
  return advance(previous, sessions.map(item => ({ session: item, scope: in_ })), 'claude:lead', now)
}

const lease = (key: string, scopeId = 'folder:/work/app'): Lease => ({
  scope: scopeId,
  key,
  name: key,
  pid: 1,
  startedAt: 1,
  heartbeat: 1,
})

describe('which scope a session belongs to', () => {
  const placed = { name: 'app-worker-1', cwd: '/work/app/tree/one' }

  test('the folder resolver uses the repository, for a worktree too', async () => {
    expect(repoRootOf('/work/app', 'dir')).toBe('/work/app')
    expect(repoRootOf('/work/trees/one', 'file', 'gitdir: /work/app/.git/worktrees/one\n')).toBe('/work/app')
    expect(repoRootOf('/work/sub', 'file', 'gitdir: ../.git/modules/sub')).toBeUndefined()
    const hit = resolveScope(placed, { repoRoot: '/work/app' }, settings)
    expect(hit?.id).toBe('folder:/work/app')
    expect(hit?.name).toBe('app')
    expect(resolveScope({ name: 'x', cwd: '/work/loose' }, {}, settings)?.id).toBe('folder:/work/loose')
  })

  test('a repo file that names a scope wins, and carries its policy and coordinator', async () => {
    const raw = parseRaw('{"scope":"storefront","coordinator":["^lead$"],"coordination":{"mode":"auto","minSessions":2}}')
    const hit = resolveScope(placed, { repoRoot: '/work/app', config: { dir: '/work', raw } }, settings)
    expect(hit?.id).toBe('config:storefront')
    expect(hit?.root).toBe('/work')
    expect(hit?.declared).toEqual(['^lead$'])
    expect(hit?.policy.mode).toBe('auto')
    expect(hit?.policy.minSessions).toBe(2)
  })

  test('the name resolver reads the scope from the session name, in the configured order', async () => {
    const named = mergeSettings([{ hierarchy: { order: ['name', 'folder'], nameScope: '^(?<scope>[a-z]+)-' } }])
    expect(resolveScope(placed, { repoRoot: '/work/app' }, named)?.id).toBe('name:app')
    expect(resolveScope({ name: 'Solo', cwd: '/work/app' }, { repoRoot: '/work/app' }, named)?.id).toBe('folder:/work/app')
    const unknown = mergeSettings([{ hierarchy: { order: ['nonsense'] } }])
    expect(resolveScope(placed, {}, unknown)).toBeUndefined()
  })
})

describe('who coordinates a scope', () => {
  const lead = session('lead', { startedAt: 500 })
  const second = session('second', { startedAt: 900 })
  const task = session('fix-ABC-12', { cwd: '/work/app/tree/one' })

  test('a session at the root suits the role; one doing task work does not', async () => {
    const all = snap([lead, task])
    expect(score(all.sessions[0]!, scope())).toBe(3)
    expect(score(all.sessions[1]!, scope())).toBe(-2)
  })

  test('a scope under minSessions gets no coordinator and nobody is asked', async () => {
    const small = snap([lead], scope({ policy: { ...DEFAULT_POLICY, minSessions: 3 } }))
    expect(assign(small, []).vacant.size).toBe(0)
    expect(decide('claude:lead', small, []).kind).toBe('none')
    expect(assign(small, []).roles.get('claude:lead')).toBe('free')
  })

  test('with no coordinator, only the best candidate is offered the role', async () => {
    const all = snap([lead, second, task])
    expect(assign(all, []).vacant.has('folder:/work/app')).toBe(true)
    expect(decide('claude:lead', all, []).kind).toBe('offer')
    expect(decide('claude:second', all, []).kind).toBe('none')
    expect(decide('claude:fix-ABC-12', all, []).kind).toBe('none')
  })

  test('in auto mode the best candidate claims, and mode off never does', async () => {
    const auto = snap([lead, second], scope({ policy: { ...DEFAULT_POLICY, mode: 'auto', minSessions: 2 } }))
    expect(decide('claude:lead', auto, []).kind).toBe('claim')
    const off = snap([lead, second], scope({ policy: { ...DEFAULT_POLICY, mode: 'off', minSessions: 2 } }))
    expect(decide('claude:lead', off, []).kind).toBe('none')
  })

  test('a live lease makes its holder the coordinator and the rest lanes', async () => {
    const all = snap([lead, second, task])
    const held = assign(all, [lease('claude:second')])
    expect(held.roles.get('claude:second')).toBe('coordinator')
    expect(held.roles.get('claude:lead')).toBe('lane')
    expect(decide('claude:second', all, [lease('claude:second')]).kind).toBe('hold')
    expect(decide('claude:lead', all, [lease('claude:second')]).kind).toBe('none')
  })

  test('a lease whose holder is gone is vacant, and the claim replaces it', async () => {
    const all = snap([lead, second])
    const dead = lease('claude:gone')
    expect(assign(all, [dead]).vacant.size).toBe(1)
    const decision = decide('claude:lead', all, [dead])
    expect(decision.kind).toBe('offer')
    expect(decision.kind === 'offer' && decision.replaces).toEqual(dead)
  })

  test('a coordinator the config declares is adopted, and no rival is elected', async () => {
    const declared = scope({ declared: ['^second$'], policy: { ...DEFAULT_POLICY, mode: 'auto', minSessions: 2 } })
    const all = snap([lead, second], declared)
    const result = assign(all, [])
    expect(result.coordinators.get(declared.id)).toEqual({ key: 'claude:second', name: 'second', how: 'declared' })
    expect(decide('claude:lead', all, []).kind).toBe('none')
    expect(decide('claude:second', all, []).kind).toBe('hold')
  })

  test('only a coordinator may dispatch, and only to a lane of its own scope', async () => {
    const coordinator = { role: 'coordinator' as const, scope: 'a' }
    expect(mayAct('dispatch', coordinator, { role: 'lane', scope: 'a' })).toBe(true)
    expect(mayAct('dispatch', coordinator, { role: 'lane', scope: 'b' })).toBe(false)
    expect(mayAct('dispatch', { role: 'lane', scope: 'a' }, { role: 'lane', scope: 'a' })).toBe(false)
    expect(mayAct('jump', { role: 'free' }, { role: 'lane', scope: 'a' })).toBe(true)
    // A session in an uncoordinated scope answers to the nearest coordinator above it.
    expect(mayAct('dispatch', coordinator, { role: 'free', scope: 'c', reportsTo: 'a' })).toBe(true)
    expect(mayAct('dispatch', coordinator, { role: 'free', scope: 'c', reportsTo: 'b' })).toBe(false)
    expect(mayAct('dispatch', coordinator, { role: 'free', scope: 'c' })).toBe(false)
  })
})

describe('the state files', () => {
  test('paths: the state folder, and one lease file per scope', async () => {
    expect(stateDir('/home/test', undefined)).toBe('/home/test/.local/state/harness-coordinator')
    expect(stateDir('/home/test', '/var/state/')).toBe('/var/state/harness-coordinator')
    const a = leasePath('/s', 'folder:/work/app')
    expect(a).toMatch(/^\/s\/registry\/folder-work-app-n?\d+\.json$/)
    expect(leasePath('/s', 'folder:/work/app2')).not.toBe(a)
  })

  test('a snapshot carries history on and keeps no screen text', async () => {
    const busy = session('codex-1', { kind: 'codex', state: 'working', source: 'process' })
    const first = advance(undefined, [{ session: busy, screen: 'secret text', scope: scope() }], 'claude:lead', 1000)
    const second = advance(first, [{ session: busy, screen: 'secret text', scope: scope() }], 'claude:lead', 2000)
    const third = advance(second, [{ session: { ...busy, state: 'waiting' }, screen: 'other' }], 'claude:lead', 3000)
    expect(second.sessions[0]?.since).toBe(1000)
    expect(second.sessions[0]?.same).toBe(1)
    expect(third.sessions[0]?.since).toBe(3000)
    expect(third.sessions[0]?.trail).toBe('wwq')
    expect(JSON.stringify(third)).not.toContain('secret')
    expect(parseSnapshot(JSON.stringify(third))?.sessions.length).toBe(1)
    expect(parseSnapshot('{"version":2}')).toBeUndefined()
    expect(parseSnapshot('not json')).toBeUndefined()
  })

  test('notices: waiting once, stalled once, never for this session or on the first snapshot', async () => {
    const two = { ...settings, stalledScans: 2 }
    const worker = session('worker', { state: 'working' })
    const first = snap([worker])
    expect(noticesBetween(undefined, first, two)).toEqual([])
    const waiting = snap([{ ...worker, state: 'waiting' }], scope(), first)
    expect(noticesBetween(first, waiting, two).map(notice => notice.text)).toEqual(['claude worker needs you'])
    expect(noticesBetween(waiting, snap([{ ...worker, state: 'waiting' }], scope(), waiting), two)).toEqual([])
    expect(noticesBetween(first, waiting, two, 'claude:worker')).toEqual([])

    const busy = session('codex-1', { kind: 'codex', state: 'working', source: 'process' })
    let last = advance(undefined, [{ session: busy, screen: 'same' }], 'x', 0)
    const said: string[] = []
    for (let scan = 1; scan <= 4; scan++) {
      const next = advance(last, [{ session: busy, screen: 'same' }], 'x', scan)
      said.push(...noticesBetween(last, next, two).map(notice => notice.text))
      last = next
    }
    expect(said).toEqual(['codex codex-1 shows no change for 2 scans'])
  })
})

describe('the board', () => {
  const lead = session('lead')
  const asks = session('asks', { state: 'waiting', detail: 'input needed' })
  const works = session('works', { state: 'working' })
  const loose = session('loose', { cwd: '' })

  test('it lists who needs you, groups by scope, and marks roles', async () => {
    const first = snap([lead, asks, works], scope(), undefined, 0)
    const all = advance(
      first,
      [...[lead, asks, works].map(item => ({ session: item, scope: scope() })), { session: loose }],
      'claude:lead',
      120_000,
    )
    const view = buildBoard({
      snapshot: all,
      leases: [lease('claude:lead')],
      settings,
      now: 180_000,
      selfKey: 'claude:lead',
      selected: 'claude:asks',
    })
    expect(view.summary).toBe('1 working, 1 waiting, 1 idle')
    expect(view.source).toBe('scanned 1m ago by this session')
    expect(view.queue.map(row => `${row.name} ${row.reason} ${row.age}`)).toEqual(['asks waiting 3m'])
    expect(view.scopes.map(item => item.name)).toEqual(['app', 'no scope'])
    expect(view.scopes[0]?.coordinator).toBe('lead')
    // The coordinator first, then by name: a row never moves when a state changes.
    expect(view.scopes[0]?.rows.map(row => `${row.name}:${row.role}`)).toEqual(['lead:coordinator', 'asks:lane', 'works:lane'])
    expect(view.scopes[0]?.tally).toEqual({ waiting: 1, stalled: 0, working: 1, idle: 1, unknown: 0 })
    expect(view.detail?.name).toBe('asks')
    expect(view.detail?.facts.find(fact => fact.label === 'role')?.value).toBe('lane in app')
    expect(view.detail?.trail).toBe('▇▇')
  })

  test('the status line adds this session\'s role', async () => {
    const all = snap([lead, asks, works])
    expect(statusLine(all, [], 'claude:lead')).toBe('agents: 1 working, 1 waiting, 0 idle')
    expect(statusLine(all, [lease('claude:lead')], 'claude:lead')).toBe('agents: 1 working, 1 waiting, 0 idle · coordinator of app')
    expect(statusLine(all, [lease('claude:lead')], 'claude:asks')).toBe('agents: 1 working, 0 waiting, 1 idle · lane in app')
  })
})

describe('scopes inside scopes', () => {
  const policy = { ...DEFAULT_POLICY, minSessions: 3 }
  const shop = scope({ id: 'folder:/work', name: 'work', root: '/work', policy })
  const app = scope({ policy })
  const lib = scope({ id: 'folder:/work/lib', name: 'lib', root: '/work/lib', policy })
  const far = scope({ id: 'name:docs', name: 'docs', root: '', via: 'name', policy })

  const top = session('top', { cwd: '/work', startedAt: 1 })
  const appLead = session('app-lead', { startedAt: 2 })
  const appLane = session('app-lane', { state: 'waiting', startedAt: 3 })
  const libLead = session('lib-lead', { cwd: '/work/lib', startedAt: 4 })
  const docsLead = session('docs-lead', { cwd: '/else', startedAt: 5 })

  const all = (scopes: { work?: Scope } = {}) =>
    advance(
      undefined,
      [
        { session: top, scope: scopes.work ?? shop },
        { session: appLead, scope: app },
        { session: appLane, scope: app },
        { session: libLead, scope: lib },
        { session: docsLead, scope: far },
      ],
      'claude:top',
      0,
    )
  const leases = [lease('claude:app-lead'), lease('claude:lib-lead', lib.id)]

  test('a parent is the scope that lists the child, or the nearest folder around it', async () => {
    expect([...parentsOf([shop, app, lib, far])]).toEqual([
      [app.id, shop.id],
      [lib.id, shop.id],
    ])
    const lists = { ...shop, children: ['^docs$'] }
    expect(parentsOf([lists, far]).get(far.id)).toBe(shop.id)
    // Two scopes that list each other: the loop is cut, not followed.
    const a = { ...far, id: 'name:a', name: 'a', children: ['^b$'] }
    const b = { ...far, id: 'name:b', name: 'b', children: ['^a$'] }
    expect(parentsOf([a, b]).size).toBeLessThan(2)
  })

  test('a repo file speaks for the scope at its folder, not for the scopes beneath', async () => {
    const raw = parseRaw('{"coordinator":["^top$"],"children":["^docs$"],"coordination":{"mode":"auto"}}')
    const config = { dir: '/work', raw }
    const own = resolveScope({ name: 'top', cwd: '/work' }, { config }, settings)
    const beneath = resolveScope({ name: 'app-lead', cwd: '/work/app' }, { repoRoot: '/work/app', config }, settings)
    expect(own?.declared).toEqual(['^top$'])
    expect(own?.children).toEqual(['^docs$'])
    expect(beneath?.declared).toEqual([])
    expect(beneath?.children).toEqual([])
    expect(beneath?.policy.mode).toBe('auto')
  })

  test('two coordinated scopes beneath make the parent need a coordinator', async () => {
    const snapshot = all()
    expect(assign(snapshot, []).vacant.has(shop.id)).toBe(false)
    expect(assign(snapshot, [leases[0]!]).vacant.has(shop.id)).toBe(false)
    const result = assign(snapshot, leases)
    expect(result.vacant.has(shop.id)).toBe(true)
    expect(decide('claude:top', snapshot, leases).kind).toBe('offer')
    expect(result.reportsTo.get(app.id)).toBeUndefined()
  })

  test('a child coordinator reports to the parent coordinator, who may reach it but not its lanes', async () => {
    const snapshot = all()
    const held = [...leases, lease('claude:top', shop.id)]
    const result = assign(snapshot, held)
    expect(result.roles.get('claude:top')).toBe('coordinator')
    expect(result.reportsTo.get(app.id)?.name).toBe('top')
    expect(result.reportsTo.get(far.id)).toBeUndefined()

    const parent = { role: 'coordinator' as const, scope: shop.id }
    expect(mayAct('dispatch', parent, { role: 'coordinator', scope: app.id, parent: shop.id })).toBe(true)
    expect(mayAct('dispatch', parent, { role: 'lane', scope: app.id, parent: shop.id })).toBe(false)
    expect(mayAct('dispatch', { role: 'coordinator', scope: app.id, parent: shop.id }, parent)).toBe(false)
  })

  test('the board draws the tree, rolls counts up, and lists each coordinator', async () => {
    const snapshot = all()
    const held = [...leases, lease('claude:top', shop.id)]
    const view = buildBoard({ snapshot, leases: held, settings, now: 120_000, selfKey: 'claude:top' })
    expect(view.scopes.map(item => `${'  '.repeat(item.depth)}${item.name}`)).toEqual(['work', '  app', '  lib', 'docs'])
    expect(view.scopes[0]?.counts).toBe('1 waiting, 3 idle')
    expect(view.coordinators.map(row => `${row.scope}: ${row.coordinator?.name} -> ${row.isMine ? 'this session' : row.reportsTo}`)).toEqual([
      'work: top -> you',
      'app: app-lead -> this session',
      'lib: lib-lead -> this session',
    ])
    const appRow = view.coordinators[1]
    expect(appRow?.needsYou).toBe(1)
    expect(appRow?.oldest).toBe('2m')
    expect(appRow?.sessions).toBe(2)
    expect(view.coordinators[0]?.needsYou).toBe(1)
    const picked = buildBoard({ snapshot, leases: held, settings, now: 0, selected: 'claude:app-lead' })
    expect(picked.detail?.facts.find(fact => fact.label === 'reports')?.value).toBe('to top')
  })

  test('narrowing to a scope shows its subtree and its queue only', async () => {
    const snapshot = all()
    const view = buildBoard({ snapshot, leases, settings, now: 0, focus: lib.id })
    expect(view.focus?.name).toBe('lib')
    expect(view.scopes.map(item => item.name)).toEqual(['lib'])
    expect(view.queue).toEqual([])
    expect(view.summary).toBe('1 waiting, 4 idle')
    const whole = buildBoard({ snapshot, leases, settings, now: 0, focus: shop.id })
    expect(whole.scopes.map(item => item.name)).toEqual(['work', 'app', 'lib'])
    expect(whole.queue.map(row => row.name)).toEqual(['app-lane'])
    expect(buildBoard({ snapshot, leases, settings, now: 0, focus: 'gone' }).focus).toBeUndefined()
  })
})
