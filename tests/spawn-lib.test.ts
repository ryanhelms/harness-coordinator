import { describe, expect, test } from 'claude-code/testing'

import { coordinatorNote, roleNote } from '../lib/bus'
import { DEFAULT_POLICY, type Lease, type Member, type Scope, type Snapshot } from '../lib/model'
import { press, startNav } from '../lib/nav'
import { TASK_ID, decide, score } from '../lib/roles'
import type { BoardView, ScopeView } from '../lib/views'
import {
  NAME_MAX,
  NAME_TRIES,
  SPAWN_COOLDOWN_MS,
  autoStartScopes,
  baseName,
  bgIdOf,
  briefOf,
  briefProblem,
  firstLine,
  isSpawnAlive,
  parseSpawnRecord,
  sessionName,
  shownCommand,
  spawnHolds,
  startedBackgroundId,
  spawnUpdate,
  startArgv,
  stopCommand,
  takenNames,
} from '../lib/spawn'
import { cleanSnapshot } from '../lib/validate'

// The pure half of starting a session: names, argv, and which scopes an automatic start may go
// to. Synthetic names and folders only.

const member = (key: string, name: string, more: Partial<Member> = {}): Member => ({
  key,
  kind: 'claude',
  name,
  cwd: '/x/App',
  pid: 1,
  startedAt: 1,
  state: 'idle',
  since: 0,
  trail: '',
  same: 0,
  scope: 'folder:/x/App',
  ...more,
})
const scope = (more: Partial<Scope> = {}): Scope => ({ id: 'folder:/x/App', name: 'App', root: '/x/App', via: 'folder', policy: { ...DEFAULT_POLICY, minSessions: 2 }, declared: [], ...more })
const snap = (sessions: Member[], scopes: Scope[] = [scope()]): Snapshot => ({ version: 1, at: 0, by: 'claude:a', sessions, scopes })

describe('the name a new session gets', () => {
  test('the repository folder, then the path below it, normalised', () => {
    expect(sessionName('/x/App', '/x/App/services/API', [], 'session')).toBe('app-services-api')
    expect(sessionName('/x/App', '/x/App', [], 'session')).toBe('app')
    expect(sessionName('/x/App/', '/x/App/', [], 'session')).toBe('app')
    expect(baseName('/x/My App', '/x/My App/web_UI/v2.0')).toBe('my-app-web-ui-v2-0')
  })

  test('outside a repository, or outside its root: the folder alone', () => {
    expect(sessionName(undefined, '/x/Loose Folder', [], 'session')).toBe('loose-folder')
    expect(sessionName('/x/App', '/y/Elsewhere', [], 'session')).toBe('elsewhere')
    // A root that only shares a prefix with the folder is not its root.
    expect(sessionName('/x/App', '/x/AppTwo/sub', [], 'session')).toBe('sub')
  })

  test('a coordinator gets -coord; a name in use gets -b, -c, in any case', () => {
    expect(sessionName('/x/App', '/x/App', [], 'coordinator')).toBe('app-coord')
    expect(sessionName('/x/App', '/x/App', ['App'], 'session')).toBe('app-b')
    expect(sessionName('/x/App', '/x/App', ['app', 'APP-B'], 'session')).toBe('app-c')
    expect(sessionName('/x/App', '/x/App', ['app-coord'], 'coordinator')).toBe('app-coord-b')
  })

  test('no suffix reads as a task id (roles.ts TASK_ID), so a started coordinator keeps its score', () => {
    const app = scope()
    const taken: string[] = []
    for (let n = 0; n < NAME_TRIES; n++) {
      for (const role of ['session', 'coordinator'] as const) {
        const name = sessionName('/x/App', '/x/App', taken, role) ?? ''
        expect(TASK_ID.test(name)).toBe(false)
        taken.push(name)
      }
    }
    expect(taken).toContain('app-coord-z')
    expect(sessionName('/x/App', '/x/App', taken, 'coordinator')).toBeUndefined()
    expect(score(member('claude:n', 'app-coord-b'), app)).toBe(score(member('claude:n', 'app-coord'), app))
  })

  test('at most 48 characters with every suffix, and no dash left at the cut', () => {
    const long = `/x/${'a'.repeat(30)}-${'b'.repeat(40)}`
    const plain = sessionName(long, long, [], 'session') ?? ''
    expect(plain.length).toBe(NAME_MAX)
    const coord = sessionName(long, long, [plain, `${'a'.repeat(30)}-${'b'.repeat(11)}-coord`], 'coordinator') ?? ''
    expect(coord.length).toBeLessThanOrEqual(NAME_MAX)
    expect(coord.endsWith('-coord-b')).toBe(true)
    // The cut falls on the dash: it is trimmed, not kept before the suffix.
    const dashed = sessionName(`/x/${'a'.repeat(42)}-tail`, `/x/${'a'.repeat(42)}-tail`, [], 'coordinator') ?? ''
    expect(dashed).toBe(`${'a'.repeat(42)}-coord`)
  })

  test('nothing usable in the folder name: a stand-in', () => {
    expect(sessionName(undefined, '/x/___', [], 'session')).toBe('session')
  })

  test('the taken names: every name, display name and tmux session in the snapshot', () => {
    const shot = snap([member('claude:a', 'one', { display: 'one#2', pane: { session: 'pane-s', window: '1', paneId: '%1', panePid: 1, path: '/x' } })])
    expect(takenNames(shot)).toEqual(['one', 'one#2', 'pane-s'])
    expect(takenNames(null)).toEqual([])
  })
})

// The last lines `claude --bg` printed, checked live by the lead on 2026-12-08.
const BG_OUTPUT = [
  '  claude attach 74bf261b      open in this terminal',
  '  claude logs 74bf261b        show recent output',
  '  claude stop 74bf261b        stop this session',
  '',
].join('\n')

describe('the command that starts it', () => {
  test('tmux: the session options, then claude as separate words, never a shell string', () => {
    expect(startArgv('tmux', 'app', '/x/App', 'fix it; rm -rf $HOME')).toEqual([
      'tmux', 'new-session', '-d', '-s', 'app', '-c', '/x/App', 'claude', '-n', 'app', '--permission-mode', 'default', 'fix it; rm -rf $HOME',
    ])
  })

  test('background: claude --bg, the brief one word, the permission mode always default', () => {
    const argv = startArgv('background', 'app', '/x/App', 'line one\nline two')
    expect(argv).toEqual(['claude', '--bg', '-n', 'app', '--permission-mode', 'default', 'line one\nline two'])
    // The only permission words are "--permission-mode default": never bypass, auto or skip.
    expect(argv.filter(word => /permission|dangerously|bypass|auto/i.test(word))).toEqual(['--permission-mode'])
    expect(argv[argv.indexOf('--permission-mode') + 1]).toBe('default')
    expect(startArgv('tmux', 'app', '/x/App', '').slice(-2)).toEqual(['--permission-mode', 'default'])
  })

  test('no brief: no empty word', () => {
    expect(startArgv('background', 'app', '/x/App', '')).toEqual(['claude', '--bg', '-n', 'app', '--permission-mode', 'default'])
  })

  test('as shown to the person: each word quoted where a shell would need it', () => {
    expect(shownCommand(startArgv('background', 'app', '/x/App', "it's done; ok"))).toBe(`claude --bg -n app --permission-mode default 'it'\\''s done; ok'`)
  })

  test('a brief: none for a session, one that starts with a dash, the role note after it', () => {
    expect(briefProblem('  ', 'session')).toBeDefined()
    expect(briefProblem('', 'coordinator')).toBeUndefined()
    expect(briefProblem('--permission-mode=bypassPermissions', 'session')).toContain('cannot start with "-"')
    expect(briefProblem('fix it', 'session')).toBeUndefined()
    expect(briefOf(' fix it ', 'coordinator', 'NOTE')).toBe('fix it\n\nNOTE')
    expect(briefOf('', 'coordinator', 'NOTE')).toBe('NOTE')
    expect(briefOf('fix it', 'session', 'NOTE')).toBe('fix it')
  })

  test('the id claude --bg prints, the command that stops a session, the first line of an error', () => {
    expect(bgIdOf(BG_OUTPUT)).toBe('74bf261b')
    // Only the attach line names the id: no other word is taken for it.
    expect(bgIdOf('Started in the background: a1b2c3d4 (app)\n')).toBeUndefined()
    expect(bgIdOf('')).toBeUndefined()
    expect(stopCommand('tmux', 'app', undefined)).toBe('tmux kill-session -t app')
    expect(stopCommand('background', 'app', 'a1b2c3d4')).toBe('claude stop a1b2c3d4')
    expect(stopCommand('background', 'app', undefined)).toContain('claude agents')
    expect(firstLine('\n  boom  \nmore', 'x')).toBe('boom')
    expect(firstLine('', 'exit code 1')).toBe('exit code 1')
  })
})

describe('automatic starts: which scopes, and the cooldown', () => {
  const two = [member('claude:a', 'one'), member('claude:b', 'two')]

  test('a scope at its minimum with no coordinator', () => {
    expect(autoStartScopes(snap(two), [], new Set()).map(item => item.id)).toEqual(['folder:/x/App'])
  })

  test('not below the minimum, not with a coordinator, not while one waits, not under way, not off, not without a folder', () => {
    expect(autoStartScopes(snap(two.slice(0, 1)), [], new Set())).toEqual([])
    const lease: Lease = { scope: 'folder:/x/App', key: 'claude:a', name: 'one', pid: 1, startedAt: 1, heartbeat: 0 }
    expect(autoStartScopes(snap(two), [lease], new Set())).toEqual([])
    expect(autoStartScopes(snap([two[0] as Member, member('claude:b', 'two', { state: 'waiting' })]), [], new Set())).toEqual([])
    expect(autoStartScopes(snap(two), [], new Set(['folder:/x/App']))).toEqual([])
    expect(autoStartScopes(snap(two, [scope({ policy: { ...DEFAULT_POLICY, minSessions: 2, mode: 'off' } })]), [], new Set())).toEqual([])
    expect(autoStartScopes(snap(two, [scope({ root: '' })]), [], new Set())).toEqual([])
  })

  test('no start while the session started last is alive, in any role; 30 minutes after it ended', () => {
    const record = parseSpawnRecord(JSON.stringify({ scope: 's', at: 1000, name: 'app-coord' }))
    if (!record) throw new Error('record')
    const alive = snap([member('claude:c', 'app-coord')])
    const gone = snap([])
    const late = 1000 + 10 * SPAWN_COOLDOWN_MS
    expect(spawnHolds(record, alive, late)).toBe(true)
    // Not yet seen: it may still be coming up.
    expect(spawnHolds(record, gone, late)).toBe(true)
    // Seen, then gone: 30 minutes from when it was found gone.
    const seen = spawnUpdate(record, alive, 2000)
    expect(seen).toEqual({ ...record, seen: true })
    if (!seen) throw new Error('seen')
    expect(spawnUpdate(seen, alive, 3000)).toBeUndefined()
    const ended = spawnUpdate(seen, gone, late)
    expect(ended).toEqual({ ...seen, endedAt: late })
    if (!ended) throw new Error('ended')
    expect(spawnHolds(ended, gone, late + SPAWN_COOLDOWN_MS - 1)).toBe(true)
    expect(spawnHolds(ended, gone, late + SPAWN_COOLDOWN_MS)).toBe(false)
    // Back again: alive holds, and the end is forgotten.
    expect(spawnHolds(ended, alive, late + SPAWN_COOLDOWN_MS)).toBe(true)
    expect(spawnUpdate(ended, alive, late)).toEqual(seen)
    expect(SPAWN_COOLDOWN_MS).toBeGreaterThanOrEqual(30 * 60_000)
    expect(spawnHolds(parseSpawnRecord('not json'), alive, 1000)).toBe(false)
    // A failed start holds the scope until the file is removed.
    expect(spawnHolds(parseSpawnRecord(JSON.stringify({ scope: 's', at: 1000, failed: true })), gone, late)).toBe(true)
    // A record without a name (0.13.0 before this rule): 30 minutes from the start.
    const bare = parseSpawnRecord(JSON.stringify({ scope: 's', at: 1000 }))
    expect(spawnHolds(bare, alive, 1000 + SPAWN_COOLDOWN_MS - 1)).toBe(true)
    expect(spawnHolds(bare, alive, 1000 + SPAWN_COOLDOWN_MS)).toBe(false)
  })

  test('the session is found by its background id, its name or its tmux session', () => {
    const byId = { scope: 's', at: 0, name: 'app-coord', bgId: '74bf261b' }
    expect(isSpawnAlive(byId, snap([member('claude:x', 'renamed', { bgId: '74bf261b' })]))).toBe(true)
    expect(isSpawnAlive(byId, snap([member('claude:x', 'app-coord')]))).toBe(true)
    expect(isSpawnAlive(byId, snap([member('claude:x', 'x', { pane: { session: 'app-coord', window: '1', paneId: '%1', panePid: 1, path: '/x' } })]))).toBe(true)
    expect(isSpawnAlive(byId, snap([member('claude:x', 'app-coord-b', { bgId: 'other' })]))).toBe(false)
  })

  test('the snapshot carries the records, read field by field', () => {
    const raw = { ...snap([]), spawns: [{ scope: 'folder:/x/App', at: 5, name: 'app-coord', bgId: '74bf261b', seen: true }, { scope: 'x', at: 1, name: 'Bad Name; rm' }, { at: 1 }] }
    expect(cleanSnapshot(JSON.parse(JSON.stringify(raw)))?.spawns).toEqual([
      { scope: 'folder:/x/App', at: 5, name: 'app-coord', bgId: '74bf261b', seen: true },
      { scope: 'x', at: 1 },
    ])
  })
})

describe('a background start found in claude agents', () => {
  const row = { id: '0c7296aa', kind: 'background', name: 'demo-coord', startedAt: 100 }
  test('a background row of exactly that name, started at or after the start', () => {
    expect(startedBackgroundId(JSON.stringify([row]), 'demo-coord', 100)).toBe('0c7296aa')
    expect(startedBackgroundId(JSON.stringify([row]), 'demo-coord', 101)).toBeUndefined()
    expect(startedBackgroundId(JSON.stringify([row]), 'demo-coord-b', 0)).toBeUndefined()
    expect(startedBackgroundId(JSON.stringify([{ ...row, kind: 'interactive' }]), 'demo-coord', 0)).toBeUndefined()
    expect(startedBackgroundId(JSON.stringify([{ ...row, id: 'x; rm' }]), 'demo-coord', 0)).toBeUndefined()
    expect(startedBackgroundId('not json', 'demo-coord', 0)).toBeUndefined()
  })
})

describe('the role note a started coordinator is given', () => {
  test('the same note the plugin gives a coordinator, built for a session not yet there', () => {
    const shot = snap([member('claude:a', 'one'), member('claude:b', 'two')])
    const lease: Lease = { scope: 'folder:/x/App', key: 'claude:a', name: 'one', pid: 1, startedAt: 1, heartbeat: 0 }
    // Built for an existing coordinator, the two agree.
    expect(coordinatorNote(shot, 'folder:/x/App', 'claude:a')).toBe(roleNote(shot, [lease], 'claude:a'))
    // For a new session: every session of the scope is a lane.
    const fresh = coordinatorNote(shot, 'folder:/x/App', undefined)
    expect(fresh).toContain('this session coordinates the scope "App"')
    expect(fresh).toContain('Its lanes: one, two.')
    expect(coordinatorNote(shot, 'folder:/nowhere', undefined)).toBe('')
  })
})

describe('a coordinator the plugin started takes its scope', () => {
  const older = member('claude:old', 'one', { startedAt: 1 })
  const started = member('claude:new', 'app-coord', { startedAt: 9 })
  const record = { scope: 'folder:/x/App', at: 5, name: 'app-coord' }
  const withMode = (mode: 'suggest' | 'auto' | 'off', spawns = [record]): Snapshot => ({
    ...snap([older, started], [scope({ policy: { ...DEFAULT_POLICY, minSessions: 2, mode } })]),
    spawns,
  })

  test('without a record, the older session wins the tie, as before', () => {
    const shot = withMode('suggest', [])
    expect(decide('claude:new', shot, []).kind).toBe('none')
    expect(decide('claude:old', shot, []).kind).toBe('offer')
  })

  test('with its record it claims, in suggest and in auto; the older session does not', () => {
    for (const mode of ['suggest', 'auto'] as const) {
      expect(decide('claude:new', withMode(mode), []).kind).toBe('claim')
      expect(decide('claude:old', withMode(mode), []).kind).toBe('none')
    }
  })

  test('off still holds, a failed record names nobody, and a coordinator in office keeps it', () => {
    expect(decide('claude:new', withMode('off'), []).kind).toBe('none')
    expect(decide('claude:new', withMode('suggest', [{ ...record, failed: true } as typeof record]), []).kind).toBe('none')
    const lease: Lease = { scope: 'folder:/x/App', key: 'claude:old', name: 'one', pid: 1, startedAt: 1, heartbeat: 0 }
    expect(decide('claude:new', withMode('auto'), [lease]).kind).toBe('none')
    expect(decide('claude:old', withMode('auto'), [lease]).kind).toBe('hold')
  })
})

describe('the keys that start a session', () => {
  const tally = { waiting: 0, stalled: 0, working: 0, idle: 0, unknown: 0 }
  const view = (canStart?: ScopeView['canStart']): BoardView => ({
    summary: '',
    tally,
    source: '',
    queue: [],
    coordinators: [],
    scopes: [{ id: 'folder:/x/App', name: 'App', depth: 0, tally, isVacant: false, counts: '', rows: [], ...(canStart ? { canStart } : {}) }],
  })

  test('s and S open the box where the board offers it, and do nothing where it does not', () => {
    expect(press(startNav(), { key: 's' }, view('both'))?.effect).toEqual({ kind: 'start', scope: 'folder:/x/App', role: 'session' })
    expect(press(startNav(), { key: 'S' }, view('both'))?.effect).toEqual({ kind: 'start', scope: 'folder:/x/App', role: 'coordinator' })
    expect(press(startNav(), { key: 's', shift: true }, view('both'))?.effect).toEqual({ kind: 'start', scope: 'folder:/x/App', role: 'coordinator' })
    // The scope has a coordinator: no second one.
    expect(press(startNav(), { key: 'S' }, view('session'))?.effect).toBeUndefined()
    // `never`, or no folder: nothing.
    expect(press(startNav(), { key: 's' }, view())?.effect).toBeUndefined()
  })

  test('while the box is open its keys are text, and Esc closes it', () => {
    const open = { ...startNav(), starting: { scope: 'folder:/x/App', scopeName: 'App', role: 'session' as const, name: 'app', folder: '/x/App', how: 'tmux' as const } }
    expect(press(open, { key: 's' }, view('both'))).toBeUndefined()
    expect(press(open, { key: 'escape' }, view('both'))?.nav.starting).toBeUndefined()
  })
})
