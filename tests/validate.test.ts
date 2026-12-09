import { describe, expect, test } from 'claude-code/testing'

import { defaultSettings, type AgentSession } from '../lib/discover'
import { DEFAULT_POLICY, type Lease, type Member, type Scope, type Snapshot } from '../lib/model'
import { assign, bestCandidate, decide, isLive, leaseOnFile, mayRemoveLease, membersOf, score } from '../lib/roles'
import {
  FAILED_SCANS_CARRIED,
  SNAPSHOT_SCHEMA,
  abandonedMs,
  advance,
  carryOver,
  emptyScanMemory,
  isCurrent,
  isFresh,
  isNewer,
  isStalled,
  mayOverwrite,
  noticesBetween,
  parseLease,
  parseSnapshot,
  sourceOf,
  type Found,
} from '../lib/state'
import { LIMITS, cleanLease, cleanMember, cleanPolicy, cleanScope, cleanSnapshot, isJsonList } from '../lib/validate'
import { buildBoard } from '../lib/views'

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

const member = (id: string, over: Partial<Member> = {}): Member => ({
  key: `claude:${id}`,
  kind: 'claude',
  name: id,
  cwd: '/work/app',
  pid: 100,
  startedAt: 1000,
  state: 'idle',
  scope: 'folder:/work/app',
  since: 5000,
  trail: 'wi',
  same: 0,
  ...over,
})

const session = (id: string, over: Partial<AgentSession> = {}): AgentSession => ({
  key: `claude:${id}`,
  kind: 'claude',
  name: id,
  cwd: '/work/app',
  pid: 100,
  startedAt: 1000,
  state: 'idle',
  source: 'claude-agents',
  ...over,
})

const snapshot = (sessions: Member[], over: Partial<Snapshot> = {}): Snapshot => ({
  version: 1,
  schema: SNAPSHOT_SCHEMA,
  at: 10_000,
  by: 'claude:lead',
  sessions,
  scopes: [scope()],
  ...over,
})

const lease = (key: string, over: Partial<Lease> = {}): Lease => ({
  scope: 'folder:/work/app',
  key,
  name: key,
  pid: 1,
  startedAt: 1,
  heartbeat: 100,
  ...over,
})

/** Values no state file should hold. Each must be survived, not understood. */
function hostile(): unknown[] {
  let deep: unknown = 'bottom'
  // One branch at each level: a value that is 2000 levels deep, not 4^2000 values.
  for (let i = 0; i < 2000; i++) deep = i % 2 ? { version: 1, sessions: [deep], scopes: [] } : { key: 'claude:d', id: 'folder:/d', policy: deep }
  const throwing = {}
  for (const name of ['version', 'sessions', 'scopes', 'key', 'id', 'policy', 'pane', 'heartbeat', 'scope', 'candidates']) {
    Object.defineProperty(throwing, name, {
      enumerable: true,
      get() {
        throw new Error(`reading ${name}`)
      },
    })
  }
  const trap = new Proxy(
    {},
    {
      get() {
        throw new Error('trapped')
      },
      has() {
        throw new Error('trapped')
      },
      ownKeys() {
        throw new Error('trapped')
      },
    },
  )
  const revoked = Proxy.revocable({}, {})
  revoked.revoke()
  const polluted = JSON.parse('{"__proto__":{"key":"claude:x","id":"folder:/x"},"constructor":{"prototype":{"key":"y"}},"version":1}') as unknown
  const huge = new Array(200_000).fill({ key: 'claude:same' }) as unknown[]
  return [
    undefined,
    null,
    true,
    0,
    -1,
    NaN,
    Infinity,
    1e308,
    '',
    'text',
    'x'.repeat(100_000),
    Symbol('s'),
    10n,
    () => 1,
    [],
    [null],
    [[[[[]]]]],
    huge,
    {},
    deep,
    throwing,
    trap,
    revoked.proxy,
    polluted,
    new Date(0),
    new Map([['key', 'claude:x']]),
    Object.create(null),
    { version: 1 },
    { version: 1, at: 1, by: 'x', scopes: [], sessions: [null] },
    { version: 1, at: 1, by: 'x', scopes: [null, 1, 'a', [], {}], sessions: [1, 'a', [], {}, { key: '' }, { key: 7 }] },
    { version: 1, at: 1, by: 'x', scopes: 'none', sessions: {} },
    { version: 1, at: 1, by: 'x', scopes: [throwing, trap, deep], sessions: [throwing, trap, deep, revoked.proxy] },
    { version: 1, at: 1, by: 'x', scopes: huge, sessions: huge },
    { version: 1, at: 1, by: 'x', scopes: [{ id: 'a', policy: trap, declared: trap, children: trap }], sessions: [{ key: 'a', pane: trap, trail: trap }] },
    { version: '1', at: 1, by: 'x', scopes: [], sessions: [] },
    { version: 1, at: '1', by: 'x', scopes: [], sessions: [] },
    { version: 1, at: 1, by: null, scopes: [], sessions: [] },
  ]
}

describe('a state file is checked field by field', () => {
  test('nothing a snapshot file can hold makes a reader throw', async () => {
    for (const value of hostile()) {
      for (const clean of [cleanSnapshot, cleanMember, cleanScope, cleanPolicy, cleanLease]) {
        expect(() => clean(value)).not.toThrow()
      }
    }
    // What a file can really hold: every value above that survives JSON.
    for (const value of hostile()) {
      let text: string | undefined
      try {
        text = JSON.stringify(value)
      } catch {
        continue
      }
      expect(() => parseSnapshot(text)).not.toThrow()
      expect(() => parseLease(text)).not.toThrow()
      expect(() => mayOverwrite(text, { now: 1 })).not.toThrow()
    }
    expect(cleanSnapshot(null)).toBeUndefined()
    expect(cleanSnapshot([])).toBeUndefined()
    expect(cleanSnapshot('{"version":1}')).toBeUndefined()
    expect(cleanSnapshot({ version: 1, at: -1, by: 'x', scopes: [], sessions: [] })).toBeUndefined()
  })

  test('a bad session or scope is dropped alone, and what is left can be advanced and drawn', async () => {
    const files = [
      '{"version":1,"at":1,"by":"x","scopes":[],"sessions":[null]}',
      '{"version":1,"at":1,"by":"x","scopes":[],"sessions":[{"name":"no-key"}]}',
      '{"version":1,"at":1,"by":"x","scopes":[null,{"name":"no-id"},{"id":"folder:/work/app"}],"sessions":[{"key":"claude:a","trail":7,"scope":"folder:/work/app","same":"many","since":null}]}',
    ]
    for (const text of files) {
      const read = parseSnapshot(text)
      expect(read).toBeDefined()
      if (!read) continue
      for (const item of read.sessions) expect(typeof item.trail).toBe('string')
      const next = advance(read, [{ session: session('a', { state: 'working' }), scope: scope() }], 'claude:lead', 2000)
      expect(next.sessions.length).toBe(1)
      expect(() => assign(read, [])).not.toThrow()
      expect(() => decide('claude:a', read, [])).not.toThrow()
      expect(() => noticesBetween(read, next, settings, 'claude:lead')).not.toThrow()
      expect(() => buildBoard({ snapshot: read, leases: [], settings, now: 2000, selfKey: 'claude:lead' })).not.toThrow()
    }
    const third = parseSnapshot(files[2])
    expect(third?.scopes.map(item => item.id)).toEqual(['folder:/work/app'])
    expect(third?.sessions[0]).toEqual({
      key: 'claude:a',
      kind: 'claude',
      name: 'claude:a',
      cwd: '',
      pid: 0,
      startedAt: 0,
      state: 'unknown',
      scope: 'folder:/work/app',
      since: 1,
      trail: '',
      same: 0,
    })
    expect(third?.scopes[0]?.policy).toEqual({ ...DEFAULT_POLICY, candidates: [] })
  })

  test('a session: identity or nothing, every other field coerced or left out', async () => {
    expect(cleanMember({ name: 'no-key' })).toBeUndefined()
    expect(cleanMember({ key: '' })).toBeUndefined()
    expect(cleanMember({ key: 'k'.repeat(LIMITS.key + 1) })).toBeUndefined()
    expect(cleanMember({ key: 42 })).toBeUndefined()

    const whole = member('a', {
      state: 'waiting',
      detail: 'Allow this?',
      pane: { session: 'main', window: '2', paneId: '%14', panePid: 77, path: '/work/app' },
      tty: '/dev/ttys004',
      terminal: 'terminal-app',
      print: '-12345',
      same: 3,
    })
    expect(cleanMember(whole)).toEqual(whole)

    const odd = cleanMember({
      key: 'codex:55',
      kind: 9,
      name: 'n'.repeat(500),
      cwd: `/${'d'.repeat(5000)}`,
      pid: -4,
      startedAt: Infinity,
      state: 'exploding',
      detail: 'x'.repeat(900),
      pane: { session: 'main', window: '2', paneId: '%1; kill-server', panePid: 77, path: '/work/app' },
      tty: '/dev/ttys004; rm',
      terminal: 'kitty',
      scope: 'folder:/elsewhere',
      since: -1,
      trail: `wq!i<u>${'x'.repeat(100)}${'w'.repeat(100)}`,
      print: 12,
      same: 2.9,
    }, { scopes: new Set(['folder:/work/app']), at: 777 })
    expect(odd?.kind).toBe('codex')
    expect(odd?.name.length).toBe(LIMITS.name)
    expect(odd?.cwd.length).toBe(LIMITS.folder)
    expect(odd?.pid).toBe(0)
    expect(odd?.startedAt).toBe(0)
    expect(odd?.state).toBe('unknown')
    expect(odd?.detail?.length).toBe(LIMITS.detail)
    expect(odd?.pane).toBeUndefined()
    expect(odd?.tty).toBeUndefined()
    expect(odd?.terminal).toBeUndefined()
    expect(odd?.scope).toBeUndefined()
    expect(odd?.since).toBe(777)
    expect(odd?.trail).toBe('w'.repeat(LIMITS.trail))
    expect(odd?.print).toBeUndefined()
    expect(odd?.same).toBe(2)
    expect(cleanMember({ key: 'a', trail: 'wq!i<u>' })?.trail).toBe('wqiu')
    // A pane is kept only whole.
    expect(cleanMember({ key: 'a', pane: { session: 'main', window: '2', paneId: '%3', panePid: '77', path: '/w' } })?.pane).toBeUndefined()
    expect(cleanMember({ key: 'a', pane: { session: 'main', window: '2', paneId: '%3', path: '/w' } })?.pane).toBeUndefined()
    expect(cleanMember({ key: 'a', tty: '/dev/tty7' })?.tty).toBe('/dev/tty7')
    expect(cleanMember({ key: 'a', terminal: 'iterm' })?.terminal).toBe('iterm')
  })

  test('a scope and its policy: bounded patterns, and only the word auto acts alone', async () => {
    expect(cleanScope({ name: 'no-id' })).toBeUndefined()
    expect(cleanScope({ id: 'x'.repeat(LIMITS.scopeId + 1) })).toBeUndefined()
    const whole = scope({ declared: ['^lead$'], children: ['^part-'], policy: { mode: 'auto', minSessions: 2, candidates: ['lead'], spawn: 'never', confirmDispatch: false } })
    expect(cleanScope(whole)).toEqual(whole)
    // No `children`: an older writer. It stays absent.
    expect('children' in (cleanScope(scope()) ?? {})).toBe(false)

    const many = Array.from({ length: 100 }, (_, i) => `p${i}`)
    const odd = cleanScope({ id: 'name:team', policy: 'auto', declared: [...many], children: ['ok', 7, null, 'x'.repeat(LIMITS.pattern + 1), ''], root: 5 })
    expect(odd?.name).toBe('name:team')
    expect(odd?.via).toBe('name')
    expect(odd?.root).toBe('')
    expect(odd?.declared.length).toBe(LIMITS.patterns)
    expect(odd?.children).toEqual(['ok'])
    expect(odd?.policy).toEqual({ ...DEFAULT_POLICY, candidates: [] })

    expect(cleanPolicy(undefined)).toEqual({ ...DEFAULT_POLICY, candidates: [] })
    expect(cleanPolicy({}).mode).toBe('suggest')
    expect(cleanPolicy({ mode: 'AUTO' }).mode).toBe('suggest')
    expect(cleanPolicy({ mode: ['auto'] }).mode).toBe('suggest')
    expect(cleanPolicy({ mode: 'auto' }).mode).toBe('auto')
    expect(cleanPolicy({ mode: 'off', minSessions: -3, spawn: 'now', candidates: 'lead', confirmDispatch: 'no' })).toEqual({
      mode: 'off',
      minSessions: DEFAULT_POLICY.minSessions,
      candidates: [],
      spawn: 'ask',
    })
    expect(cleanPolicy({ minSessions: 0 }).minSessions).toBe(1)
    expect(cleanPolicy({ minSessions: 4.7 }).minSessions).toBe(4)
    expect(cleanPolicy({ minSessions: 1e99 }).minSessions).toBe(10_000)
    expect(cleanPolicy({ candidates: many }).candidates.length).toBe(LIMITS.patterns)
  })

  test('a snapshot keeps at most 500 sessions and scopes, one per key, and a scope only when it survived', async () => {
    const sessions = Array.from({ length: 1200 }, (_, i) => member(`s${i}`))
    const scopes = Array.from({ length: 1200 }, (_, i) => scope({ id: `folder:/work/a${i}` }))
    const read = cleanSnapshot({ version: 1, at: 5, by: 'claude:lead', sessions, scopes })
    expect(read?.sessions.length).toBe(LIMITS.sessions)
    expect(read?.scopes.length).toBe(LIMITS.scopes)
    // Their scope, folder:/work/app, is not among the scopes.
    expect(read?.sessions.every(item => item.scope === undefined)).toBe(true)

    const twice = cleanSnapshot({ version: 1, at: 5, by: 'b'.repeat(999), sessions: [member('a', { name: 'first' }), member('a', { name: 'second' })], scopes: [scope(), scope({ name: 'again' })] })
    expect(twice?.sessions.map(item => item.name)).toEqual(['first'])
    expect(twice?.scopes.map(item => item.name)).toEqual(['app'])
    expect(twice?.sessions[0]?.scope).toBe('folder:/work/app')
    expect(twice?.by).toBe('')
    expect(twice?.schema).toBeUndefined()

    // A well-formed snapshot comes back as it went in.
    const good = snapshot([member('a'), member('b', { state: 'working', print: '77', same: 2 })])
    expect(parseSnapshot(JSON.stringify(good))).toEqual(good)
  })

  test('a lease needs its scope, its session and its time', async () => {
    expect(parseLease(JSON.stringify(lease('claude:a')))).toEqual(lease('claude:a'))
    expect(parseLease('{"scope":"folder:/work/app","key":"claude:a","heartbeat":5}')).toEqual({
      scope: 'folder:/work/app',
      key: 'claude:a',
      name: 'claude:a',
      pid: 0,
      startedAt: 0,
      heartbeat: 5,
    })
    expect(parseLease('{"scope":"folder:/work/app","key":"claude:a"}')).toBeUndefined()
    expect(parseLease('{"scope":"","key":"claude:a","heartbeat":5}')).toBeUndefined()
    expect(parseLease('{"scope":"folder:/work/app","key":null,"heartbeat":5}')).toBeUndefined()
    expect(parseLease('[1]')).toBeUndefined()
    expect(parseLease('null')).toBeUndefined()
    expect(parseLease('{')).toBeUndefined()
    expect(cleanLease({ scope: 's', key: 'k', heartbeat: -1 })).toBeUndefined()
    expect(isJsonList('[]')).toBe(true)
    expect(isJsonList('')).toBe(false)
    expect(isJsonList('{"error":"busy"}')).toBe(false)
    expect(isJsonList('Error: timed out')).toBe(false)
  })

  test('advance reads a previous snapshot whose sessions lack fields', async () => {
    const broken = { version: 1, at: 1000, by: 'x', scopes: [], sessions: [null, { name: 'no-key' }, { key: 'claude:a', state: 'working' }, 'text'] } as unknown as Snapshot
    const next = advance(broken, [{ session: session('a', { state: 'working' }), screen: 'one' }], 'claude:lead', 2000)
    expect(next.sessions[0]?.trail).toBe('w')
    expect(next.sessions[0]?.same).toBe(0)
    // The state did not change, and the last snapshot gave no time for it: its own time is used.
    expect(next.sessions[0]?.since).toBe(1000)
    expect(() => advance({ version: 1 } as unknown as Snapshot, [], 'claude:lead', 1)).not.toThrow()
    expect(() => advance({ version: 1, at: 1, by: 'x', scopes: [], sessions: 7 } as unknown as Snapshot, [], 'claude:lead', 1)).not.toThrow()
    // A `since` later than now (the clock was set back) is pulled back to now.
    const ahead = snapshot([member('a', { since: 99_000 })])
    expect(advance(ahead, [{ session: session('a') }], 'claude:lead', 20_000).sessions[0]?.since).toBe(20_000)
  })
})

describe('sessions on different versions share one snapshot file', () => {
  const newer = { ...snapshot([member('a'), { ...member('b'), mood: 'new field' } as Member]), schema: SNAPSHOT_SCHEMA + 1, extra: { anything: true } }

  test('an older schema: scan and write', async () => {
    const old = snapshot([member('a')], { schema: SNAPSHOT_SCHEMA - 1 })
    const text = JSON.stringify(old)
    expect(isCurrent(parseSnapshot(text) as Snapshot)).toBe(false)
    expect(isFresh(parseSnapshot(text), 10_500, 30, 'claude:self')).toBe(false)
    expect(mayOverwrite(text)).toBe(true)
    expect(mayOverwrite(JSON.stringify({ ...old, schema: undefined }))).toBe(true)
  })

  test('a newer schema: what this version knows is used, and the file is not written over', async () => {
    const text = JSON.stringify(newer)
    const read = parseSnapshot(text)
    expect(read?.schema).toBe(SNAPSHOT_SCHEMA + 1)
    expect(read?.sessions.map(item => item.key)).toEqual(['claude:a', 'claude:b'])
    expect(JSON.stringify(read)).not.toContain('new field')
    expect(JSON.stringify(read)).not.toContain('anything')
    expect(read && isCurrent(read)).toBe(true)
    expect(read && isNewer(read)).toBe(true)
    expect(isFresh(read, 10_500, 30, 'claude:self')).toBe(true)
    expect(mayOverwrite(text)).toBe(false)
    expect(mayOverwrite(text, { now: 10_500, intervalSeconds: 30 })).toBe(false)
    expect(isNewer(snapshot([]))).toBe(false)
  })

  test('another version: not used, and not written over', async () => {
    for (const version of [2, 0, 1.5, 99]) {
      const text = JSON.stringify({ ...snapshot([member('a')]), version })
      expect(parseSnapshot(text)).toBeUndefined()
      expect(mayOverwrite(text)).toBe(false)
      expect(mayOverwrite(text, { now: 10_500 })).toBe(false)
    }
  })

  test('a file that is no snapshot at all is written over, so a broken one is repaired', async () => {
    for (const text of [undefined, '', 'not json', 'null', '[]', '7', '{}', '{"version":"2"}', '{"sessions":[null]}', '{"version":1,"sessions":7}']) {
      expect(mayOverwrite(text)).toBe(true)
    }
    expect(mayOverwrite(JSON.stringify(snapshot([member('a')])))).toBe(true)
  })

  test('a newer file nobody has written for a long time may be replaced', async () => {
    const limit = abandonedMs(30)
    expect(limit).toBe(600_000)
    expect(abandonedMs(120)).toBe(2_400_000)
    const text = JSON.stringify(newer)
    expect(mayOverwrite(text, { now: 10_000 + limit - 1, intervalSeconds: 30 })).toBe(false)
    expect(mayOverwrite(text, { now: 10_000 + limit, intervalSeconds: 30 })).toBe(true)
    // The file's own date wins over the time written inside it.
    expect(mayOverwrite(text, { now: 10_000 + limit, mtimeMs: 10_000 + limit - 5, intervalSeconds: 30 })).toBe(false)
    const other = JSON.stringify({ version: 2, at: 0 })
    expect(mayOverwrite(other, { now: limit * 3, intervalSeconds: 30 })).toBe(false)
    expect(mayOverwrite(other, { now: limit * 3, mtimeMs: limit * 3 - 1000, intervalSeconds: 30 })).toBe(false)
    expect(mayOverwrite(other, { now: limit * 3, mtimeMs: limit, intervalSeconds: 30 })).toBe(true)
  })

  test('fresh: another session wrote it less than two intervals ago, and not in the future', async () => {
    const theirs = snapshot([member('a')], { at: 100_000, by: 'claude:other' })
    expect(isFresh(theirs, 100_000, 30, 'claude:self')).toBe(true)
    expect(isFresh(theirs, 159_999, 30, 'claude:self')).toBe(true)
    expect(isFresh(theirs, 160_000, 30, 'claude:self')).toBe(false)
    expect(isFresh(theirs, 100_000, 30, 'claude:other')).toBe(false)
    expect(isFresh(undefined, 100_000, 30, 'claude:self')).toBe(false)
    // Two clocks a few seconds apart still agree.
    expect(isFresh(theirs, 96_000, 30, 'claude:self')).toBe(true)
    // The clock was set back an hour: the snapshot is not "fresh" for that hour.
    expect(isFresh(theirs, 100_000 - 3_600_000, 30, 'claude:self')).toBe(false)
    expect(isFresh(theirs, 94_000, 30, 'claude:self')).toBe(false)
  })
})

describe('a scan in which a source failed', () => {
  const pane = { session: 'main', window: '1', paneId: '%5', panePid: 70, path: '/work/app' }
  const before = snapshot([
    member('a', { state: 'waiting', detail: 'Allow this?', trail: 'wwq', since: 4000 }),
    member('b', { state: 'working', pane, trail: 'ww' }),
    { ...member('x', { state: 'working', pane, print: '55', same: 4, trail: 'www', name: 'main' }), key: 'codex:300', kind: 'codex', pid: 300 },
  ])
  const codex: AgentSession = { key: 'codex:300', kind: 'codex', name: 'codex', cwd: '', pid: 300, startedAt: 0, state: 'unknown', source: 'process' }
  const keys = (found: Found[]) => found.map(item => item.session.key).sort()

  test('a failed claude scan keeps the Claude sessions as they were, and announces nothing again', async () => {
    const result = carryOver(before, [{ session: { ...codex, pane, name: 'main', state: 'working' }, screen: 'same', scope: scope() }], { claude: true })
    expect(keys(result.found)).toEqual(['claude:a', 'claude:b', 'codex:300'])
    expect(result.carried.sort()).toEqual(['claude:a', 'claude:b'])
    expect(result.memory.failures).toEqual({ claude: 1, processes: 0, tmux: 0 })
    expect(result.memory.misses).toEqual({})

    const next = advance(before, result.found, 'claude:lead', 40_000)
    const a = next.sessions.find(item => item.key === 'claude:a')
    // As they were, with the name to show (schema 5), which every session of a snapshot gets.
    expect(a).toEqual({ ...before.sessions[0], display: 'a' })
    expect(next.sessions.find(item => item.key === 'claude:b')).toEqual({ ...before.sessions[1], display: 'b' })
    expect(next.scopes.map(item => item.id)).toEqual(['folder:/work/app'])
    expect(noticesBetween(before, next, settings, 'claude:lead')).toEqual([])

    // Without it: the fleet is gone, and the next good scan announces the waiting session again.
    const wiped = advance(before, [], 'claude:lead', 40_000)
    const back = advance(wiped, [{ session: session('a', { state: 'waiting' }), scope: scope() }], 'claude:lead', 70_000)
    expect(noticesBetween(wiped, back, settings, 'claude:lead').length).toBe(1)
    const good = carryOver(next, [{ session: session('a', { state: 'waiting' }), scope: scope() }, { session: session('b', { state: 'working', pane }), scope: scope() }], {}, result.memory)
    const after = advance(next, good.found, 'claude:lead', 70_000)
    expect(noticesBetween(next, after, settings, 'claude:lead')).toEqual([])
    expect(after.sessions.find(item => item.key === 'claude:a')?.trail).toBe('wwqq')
    expect(after.sessions.find(item => item.key === 'claude:a')?.since).toBe(4000)
    expect(good.memory.failures.claude).toBe(0)
  })

  test('a session leaves only after two successful scans in a row did not find it', async () => {
    const onlyA = [{ session: session('a', { state: 'waiting' }), scope: scope() }]
    const first = carryOver(before, onlyA, {})
    expect(keys(first.found)).toEqual(['claude:a', 'claude:b', 'codex:300'])
    expect(first.memory.misses).toEqual({ 'claude:b': 1, 'codex:300': 1 })
    const one = advance(before, first.found, 'claude:lead', 40_000)

    // A failed scan in between is not a scan that missed it, and not one that found it.
    const failed = carryOver(one, [], { claude: true, processes: true }, first.memory)
    expect(keys(failed.found)).toEqual(['claude:a', 'claude:b', 'codex:300'])
    expect(failed.memory.misses).toEqual({ 'claude:b': 1, 'codex:300': 1 })
    const two = advance(one, failed.found, 'claude:lead', 70_000)

    const second = carryOver(two, onlyA, {}, failed.memory)
    expect(keys(second.found)).toEqual(['claude:a'])
    expect(second.memory.misses).toEqual({})
    expect(second.carried).toEqual([])

    // Found again after one miss: the count starts over.
    const again = carryOver(one, [...onlyA, { session: session('b', { state: 'working', pane }), scope: scope() }], {}, first.memory)
    expect(again.memory.misses).toEqual({})
    expect(keys(again.found)).toEqual(['claude:a', 'claude:b'])
    const later = carryOver(one, onlyA, { processes: true }, again.memory)
    expect(keys(later.found)).toEqual(['claude:a', 'claude:b', 'codex:300'])
    expect(later.memory.misses).toEqual({ 'claude:b': 1 })
  })

  test('a failed process list or tmux keeps where a found session runs', async () => {
    // tmux failed: Claude answered, so the state is new; the pane is the one known before.
    const noTmux = carryOver(before, [{ session: session('b', { state: 'idle', tty: '/dev/ttys020' }), scope: scope() }, { session: session('a', { state: 'idle', tty: '/dev/ttys004', terminal: 'terminal-app' }), scope: scope() }, { session: codex }], { tmux: true })
    const b = noTmux.found.find(item => item.session.key === 'claude:b')
    expect(b?.session.pane).toEqual(pane)
    expect(b?.session.tty).toBeUndefined()
    expect(b?.session.state).toBe('idle')
    expect(b?.kept).toBeUndefined()
    // It had no pane, and the process list was read: what the scan found stands.
    expect(noTmux.found.find(item => item.session.key === 'claude:a')?.session.terminal).toBe('terminal-app')
    // A process agent's state and name come from its pane: without tmux it is kept whole.
    const x = noTmux.found.find(item => item.session.key === 'codex:300')
    expect(x?.kept).toEqual(before.sessions[2])
    const next = advance(before, noTmux.found, 'claude:lead', 40_000)
    expect(next.sessions.find(item => item.key === 'codex:300')).toEqual({ ...before.sessions[2], display: 'main' })
    expect(next.sessions.find(item => item.key === 'claude:b')?.trail).toBe('wwi')

    // The process list failed: no process agent is found, and no Claude session can be placed.
    const tab = snapshot([member('t', { tty: '/dev/ttys004', terminal: 'terminal-app' }), before.sessions[2] as Member])
    const noPs = carryOver(tab, [{ session: session('t', { state: 'working' }), scope: scope() }], { processes: true })
    expect(noPs.found.find(item => item.session.key === 'claude:t')?.session.tty).toBe('/dev/ttys004')
    expect(noPs.found.find(item => item.session.key === 'claude:t')?.session.terminal).toBe('terminal-app')
    expect(noPs.carried).toEqual(['codex:300'])
  })

  test('a source that keeps failing is given up after a while, and a first scan has nothing to keep', async () => {
    expect(carryOver(undefined, [], { claude: true, processes: true, tmux: true }).found).toEqual([])
    let memory = emptyScanMemory()
    let found: Found[] = []
    for (let i = 0; i < FAILED_SCANS_CARRIED; i++) ({ found, memory } = carryOver(before, [], { claude: true, processes: true }, memory))
    expect(keys(found)).toEqual(['claude:a', 'claude:b', 'codex:300'])
    ;({ found, memory } = carryOver(before, [], { claude: true, processes: true }, memory))
    expect(memory.failures.claude).toBe(FAILED_SCANS_CARRIED + 1)
    expect(keys(found)).toEqual([])
    expect(sourceOf('claude:abc')).toBe('claude')
    expect(sourceOf('codex:12')).toBe('processes')
    // Whatever the caller kept as memory, and whatever the last snapshot holds.
    expect(() => carryOver({ version: 1, sessions: [null, 7] } as unknown as Snapshot, [], {}, {} as never)).not.toThrow()
    expect(() => carryOver(before, [], { claude: true }, { misses: null, failures: 'x' } as never)).not.toThrow()
  })
})

describe('a lease is removed only when it is still the dead one', () => {
  const dead = lease('claude:gone', { heartbeat: 100 })

  test('the same lease may be removed; a live one that replaced it may not', async () => {
    expect(mayRemoveLease(JSON.stringify(dead), dead)).toBe(true)
    expect(leaseOnFile(JSON.stringify(dead), dead)).toBe('same')
    // Another session took the scope between the decision and the removal.
    const theirs = lease('claude:quick', { heartbeat: 200 })
    expect(mayRemoveLease(JSON.stringify(theirs), dead)).toBe(false)
    expect(leaseOnFile(JSON.stringify(theirs), dead)).toBe('other')
    // The same session, for another scope.
    expect(mayRemoveLease(JSON.stringify(lease('claude:gone', { scope: 'folder:/work/other' })), dead)).toBe(false)
    // The holder came back and wrote its lease again: it is running.
    expect(leaseOnFile(JSON.stringify({ ...dead, heartbeat: 101 }), dead)).toBe('renewed')
    expect(mayRemoveLease(JSON.stringify({ ...dead, heartbeat: 101 }), dead)).toBe(false)
  })

  test('nothing to compare with, nothing removed', async () => {
    expect(mayRemoveLease(undefined, dead)).toBe(false)
    expect(leaseOnFile('', dead)).toBe('missing')
    expect(mayRemoveLease('{"scope":', dead)).toBe(false)
    expect(leaseOnFile('{"scope":', dead)).toBe('unreadable')
    expect(leaseOnFile('[]', dead)).toBe('unreadable')
    expect(mayRemoveLease(JSON.stringify(dead), undefined)).toBe(false)
  })
})

describe('roles from a snapshot that lacks fields', () => {
  test('a scope with an empty policy or no declared list stops nothing', async () => {
    const bare = [
      { id: 'folder:/work/app', name: 'app', root: '/work/app', via: 'folder', policy: {} },
      { id: 'folder:/work/app/part', root: '/work/app/part', policy: null, declared: 'lead' },
      { id: 'folder:/work/none' },
      { name: 'no-id' },
      null,
    ] as unknown as Scope[]
    const broken = snapshot([member('lead'), member('second', { startedAt: 2000 }), member('third', { startedAt: 3000 }), null as unknown as Member, { name: 'no-key' } as Member], { scopes: bare })
    const result = assign(broken, [lease('claude:gone')])
    expect(result.roles.get('claude:lead')).toBe('free')
    // The default policy applies: suggest, three sessions.
    expect(result.vacant.has('folder:/work/app')).toBe(true)
    expect(result.parents.get('folder:/work/app/part')).toBe('folder:/work/app')
    const decision = decide('claude:lead', broken, [lease('claude:gone')])
    expect(decision.kind).toBe('offer')
    expect(decide('claude:nobody', broken, []).kind).toBe('none')
    expect(membersOf(broken, 'folder:/work/app').length).toBe(3)
    expect(isLive(lease('claude:lead'), broken)).toBe(true)

    const noPolicy = { id: 'folder:/work/app', root: '/work/app' } as Scope
    expect(() => score(member('lead'), noPolicy)).not.toThrow()
    expect(bestCandidate([member('lead')], noPolicy)?.key).toBe('claude:lead')
    for (const nothing of [{}, { sessions: 7, scopes: 'x' }, { sessions: [member('lead')] }]) {
      expect(() => assign(nothing as unknown as Snapshot, [])).not.toThrow()
      expect(decide('claude:lead', nothing as unknown as Snapshot, []).kind).toBe('none')
    }
  })

  test('a well-formed scope is passed through as it is', async () => {
    const whole = scope()
    const all = snapshot([member('lead'), member('second', { startedAt: 2000 })], { scopes: [whole] })
    const decision = decide('claude:lead', all, [])
    expect(decision.kind === 'offer' && decision.scope).toBe(whole)
  })
})

describe('a stalled agent, by scans and by the clock', () => {
  const ten = { ...settings, stalledScans: 10, intervalSeconds: 30 }
  const busy = (over: Partial<Member> = {}) => member('x', { state: 'working', print: '1', same: 10, since: 1_000_000, ...over })

  test('without a time, the count decides, as before', async () => {
    expect(isStalled(busy(), ten)).toBe(true)
    expect(isStalled(busy({ same: 9 }), ten)).toBe(false)
    expect(isStalled(busy({ state: 'idle' }), ten)).toBe(false)
    expect(isStalled(busy({ print: undefined }), ten)).toBe(false)
  })

  test('with a time, it must also have been working for that many intervals', async () => {
    // Ten scans in ten seconds: the count is there, the time is not.
    expect(isStalled(busy(), ten, 1_010_000)).toBe(false)
    expect(isStalled(busy(), ten, 1_299_999)).toBe(false)
    expect(isStalled(busy(), ten, 1_300_000)).toBe(true)
    expect(isStalled(busy({ same: 9 }), ten, 9_000_000)).toBe(false)
    // The clock was set back: `since` says nothing, the count decides.
    expect(isStalled(busy(), ten, 500_000)).toBe(true)
    expect(isStalled(busy({ same: undefined as unknown as number }), ten, 9_000_000)).toBe(false)
  })

  test('scans that come too soon after the last one do not count', async () => {
    const codex = session('x', { state: 'working', source: 'process' })
    const scan = (previous: Snapshot | undefined, now: number, options?: { intervalSeconds?: number }) =>
      advance(previous, [{ session: codex, screen: 'thinking' }], 'claude:lead', now, options)
    // "Scan now" pressed twelve times, a second apart, by an agent that began an hour ago.
    let pressed = scan(scan(undefined, 0, ten), 3_600_000, ten)
    expect(pressed.sessions[0]?.same).toBe(1)
    for (let i = 1; i <= 12; i++) pressed = scan(pressed, 3_600_000 + i * 1000, ten)
    expect(pressed.sessions[0]?.same).toBe(1)
    expect(isStalled(pressed.sessions[0] as Member, ten, pressed.at)).toBe(false)
    // The same presses without the interval: every one counts, and it looks stalled.
    let old = scan(scan(undefined, 0), 3_600_000)
    for (let i = 1; i <= 12; i++) old = scan(old, 3_600_000 + i * 1000)
    expect(old.sessions[0]?.same).toBe(13)
    expect(isStalled(old.sessions[0] as Member, ten)).toBe(true)
    // Scans an interval apart count, a little early or not.
    let steady = scan(undefined, 0, ten)
    for (let i = 1; i <= 10; i++) steady = scan(steady, i * 29_000, ten)
    expect(steady.sessions[0]?.same).toBe(10)
    // A changed screen starts over, however soon.
    const changed = advance(steady, [{ session: codex, screen: 'moving' }], 'claude:lead', steady.at + 10, ten)
    expect(changed.sessions[0]?.same).toBe(0)
  })

  test('the notice comes once, when both the count and the time are there', async () => {
    const two = { ...settings, stalledScans: 2, intervalSeconds: 30 }
    const at = (same: number, now: number) => snapshot([busy({ same, since: 0 })], { at: now })
    // The count is reached at 10 s, the time at 60 s.
    expect(noticesBetween(at(1, 5000), at(2, 10_000), two, 'claude:lead', 10_000)).toEqual([])
    expect(noticesBetween(at(2, 10_000), at(3, 60_000), two, 'claude:lead', 60_000).map(item => item.key)).toEqual(['claude:x:stalled'])
    expect(noticesBetween(at(3, 60_000), at(4, 90_000), two, 'claude:lead', 90_000)).toEqual([])
    // Without a time: announced when the count is reached, as before.
    expect(noticesBetween(at(1, 5000), at(2, 10_000), two, 'claude:lead').length).toBe(1)
  })
})
