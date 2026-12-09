import { describe, expect, test } from 'claude-code/testing'

import { DEFAULT_POLICY, type Lease, type Member, type Scope, type Snapshot } from '../lib/model'
import { SNAPSHOT_SCHEMA } from '../lib/state'
import { SEEN_LIMIT, dedupe, shouldNotify, speakerFor, type NoticeAbout, type NotifyInput, type Seen } from '../lib/notify'

// Synthetic names and folders only. The scopes: work > app > deep, work > lib, and side on its own.
const scope = (name: string, root: string): Scope => ({ id: `folder:${root}`, name, root, via: 'folder', policy: DEFAULT_POLICY, declared: [] })
const work = scope('work', '/work')
const app = scope('app', '/work/app')
const deep = scope('deep', '/work/app/deep')
const lib = scope('lib', '/work/lib')
const side = scope('side', '/side')

const member = (name: string, in_?: Scope): Member => ({
  key: `claude:${name}`,
  kind: 'claude',
  name,
  cwd: in_?.root ?? '/elsewhere',
  pid: 1,
  startedAt: 1,
  state: 'idle',
  scope: in_?.id,
  since: 0,
  trail: '',
  same: 0,
})
const snapshotOf = (sessions: Member[], scopes: Scope[] = [work, app, deep, lib, side]): Snapshot => ({
  version: 1,
  schema: SNAPSHOT_SCHEMA,
  at: 0,
  by: sessions[0]?.key ?? '',
  sessions,
  scopes,
})
const lease = (in_: Scope, name: string): Lease => ({ scope: in_.id, key: `claude:${name}`, name, pid: 1, startedAt: 1, heartbeat: 0 })
const about = (name: string, kind = 'waiting'): NoticeAbout => ({ key: `claude:${name}:${kind}`, about: `claude:${name}` })

/** The sessions that say yes: there must be exactly one. */
function speakers(snapshot: Snapshot, leases: Lease[], notice: NoticeAbout): string[] {
  return snapshot.sessions
    .filter(self => {
      const input: NotifyInput = { snapshot, leases, selfKey: self.key, notice }
      return shouldNotify(input)
    })
    .map(self => self.key)
}

const everyone = [
  member('work-lead', work),
  member('work-b', work),
  member('app-lead', app),
  member('app-a', app),
  member('app-b', app),
  member('deep-a', deep),
  member('deep-b', deep),
  member('lib-b', lib),
  member('lib-a', lib),
  member('side-a', side),
  member('loose'),
]
const all = snapshotOf(everyone)

describe('which session tells the person', () => {
  test('the coordinator of the scope, when it is running', async () => {
    const leases = [lease(app, 'app-lead'), lease(work, 'work-lead')]
    expect(speakerFor(all, leases, about('app-b'))).toBe('claude:app-lead')
    expect(speakers(all, leases, about('app-b'))).toEqual(['claude:app-lead'])
  })

  test('a scope with no coordinator: the coordinator of the nearest scope above', async () => {
    expect(speakerFor(all, [lease(work, 'work-lead')], about('app-b'))).toBe('claude:work-lead')
    // Nested: deep has none, app has one, work has one. The nearest wins.
    const leases = [lease(app, 'app-lead'), lease(work, 'work-lead')]
    expect(speakerFor(all, leases, about('deep-a'))).toBe('claude:app-lead')
    expect(speakerFor(all, [lease(work, 'work-lead')], about('deep-a'))).toBe('claude:work-lead')
  })

  test('no coordinator anywhere above: the lowest key in the scope, never the session the notice is about', async () => {
    expect(speakerFor(all, [], about('app-b'))).toBe('claude:app-a')
    expect(speakerFor(all, [], about('app-a'))).toBe('claude:app-b')
    expect(speakerFor(all, [], about('lib-a'))).toBe('claude:lib-b')
    // A coordinator in a scope that is not above this one does not count.
    expect(speakerFor(all, [lease(app, 'app-lead')], about('lib-a'))).toBe('claude:lib-b')
  })

  test('a dead coordinator is passed over', async () => {
    // The lease names a session that is not in the snapshot.
    expect(speakerFor(all, [lease(app, 'app-gone')], about('app-b'))).toBe('claude:app-a')
    expect(speakerFor(all, [lease(app, 'app-gone'), lease(work, 'work-lead')], about('app-b'))).toBe('claude:work-lead')
    expect(speakers(all, [lease(app, 'app-gone')], about('app-b'))).toEqual(['claude:app-a'])
  })

  test('a notice about the coordinator itself goes to the next candidate', async () => {
    const leases = [lease(app, 'app-lead'), lease(work, 'work-lead')]
    expect(speakerFor(all, leases, about('app-lead'))).toBe('claude:work-lead')
    expect(speakerFor(all, [lease(app, 'app-lead')], about('app-lead'))).toBe('claude:app-a')
    expect(speakerFor(all, leases, about('work-lead'))).toBe('claude:work-b')
  })

  test('alone in its scope: the lowest key of all the others', async () => {
    expect(speakerFor(all, [], about('side-a'))).toBe('claude:app-a')
    // A session in no scope, and a session the snapshot does not know.
    expect(speakerFor(all, [], about('loose'))).toBe('claude:app-a')
    expect(speakerFor(all, [], about('unknown'))).toBe('claude:app-a')
    expect(speakerFor(all, [], about('app-a'))).toBe('claude:app-b')
  })

  test('a single session speaks for itself; no sessions, nobody', async () => {
    const one = snapshotOf([member('only', work)])
    expect(speakerFor(one, [], about('only'))).toBe('claude:only')
    expect(speakers(one, [], about('only'))).toEqual(['claude:only'])
    expect(speakerFor(snapshotOf([]), [], about('only'))).toBeUndefined()
    expect(shouldNotify({ snapshot: snapshotOf([]), leases: [], selfKey: 'claude:only', notice: about('only') })).toBe(false)
  })

  test('a session with no key never speaks', async () => {
    expect(shouldNotify({ snapshot: all, leases: [], selfKey: undefined, notice: about('app-b') })).toBe(false)
    expect(shouldNotify({ snapshot: all, leases: [], selfKey: '', notice: about('app-b') })).toBe(false)
  })

  test('the scope a notice names wins over the scope in the snapshot', async () => {
    const notice: NoticeAbout = { key: 'k', about: 'claude:app-b', scope: lib.id }
    expect(speakerFor(all, [lease(app, 'app-lead')], notice)).toBe('claude:lib-a')
  })

  test('the order of the sessions and of the leases does not change the answer', async () => {
    const leases = [lease(app, 'app-gone'), lease(work, 'work-lead')]
    const turned = snapshotOf([...everyone].reverse(), [side, lib, deep, app, work])
    for (const subject of everyone) {
      const notice = about(subject.name)
      expect(speakerFor(turned, [...leases].reverse(), notice)).toBe(speakerFor(all, leases, notice))
      expect(speakerFor(turned, [], notice)).toBe(speakerFor(all, [], notice))
    }
  })

  test('a malformed snapshot or lease list stops nothing', async () => {
    const broken = { version: 1, at: 0, by: '', sessions: [null, 7, { key: 3 }, member('ok', work)], scopes: [null, { id: 4 }] } as unknown as Snapshot
    expect(speakerFor(broken, null as unknown as Lease[], about('other'))).toBe('claude:ok')
    expect(speakerFor({} as Snapshot, [], about('other'))).toBeUndefined()
    expect(speakerFor(all, [], null as unknown as NoticeAbout)).toBe('claude:app-a')
  })

  test('by brute force: for every set of leases and every session a notice can be about, exactly one session says yes', async () => {
    const leaseSets: Lease[][] = [
      [],
      [lease(work, 'work-lead')],
      [lease(app, 'app-lead')],
      [lease(app, 'app-lead'), lease(work, 'work-lead')],
      [lease(app, 'app-gone')],
      [lease(deep, 'deep-b'), lease(lib, 'lib-a'), lease(side, 'side-a')],
      [lease(app, 'app-lead'), lease(app, 'app-a'), lease(work, 'work-gone')],
    ]
    // Every snapshot made by leaving sessions out, down to one session.
    const snapshots: Snapshot[] = []
    for (let size = everyone.length; size >= 1; size--) {
      snapshots.push(snapshotOf(everyone.slice(0, size)))
      snapshots.push(snapshotOf(everyone.slice(everyone.length - size)))
    }
    const wrong: string[] = []
    let checked = 0
    for (const snapshot of snapshots) {
      for (const leases of leaseSets) {
        for (const subject of [...snapshot.sessions.map(item => item.name), 'unknown']) {
          for (const kind of ['waiting', 'stalled']) {
            const notice = about(subject, kind)
            const yes = speakers(snapshot, leases, notice)
            checked++
            const where = `${snapshot.sessions.length} sessions, ${leases.map(item => item.name).join('+') || 'no leases'}, about ${subject}`
            if (yes.length !== 1) wrong.push(`${yes.length} speakers: ${where}`)
            if (yes[0] === notice.about && snapshot.sessions.length > 1) wrong.push(`the session it is about speaks: ${where}`)
            if (yes[0] !== speakerFor(snapshot, leases, notice)) wrong.push(`the two functions disagree: ${where}`)
          }
        }
      }
    }
    expect(wrong).toEqual([])
    expect(checked > 1000).toBe(true)
  })
})

describe('not saying the same thing twice', () => {
  const notice = { key: 'claude:app-b:waiting' }

  test('a key is new once per window', async () => {
    const first = dedupe([], notice, 1000, 60_000)
    expect(first).toEqual({ seen: [{ key: notice.key, at: 1000 }], isNew: true })
    const again = dedupe(first.seen, notice, 30_000, 60_000)
    expect(again).toEqual({ seen: [{ key: notice.key, at: 1000 }], isNew: false })
    // The window runs from the first telling: it is not pushed back by a repeat.
    expect(dedupe(again.seen, notice, 60_999, 60_000).isNew).toBe(false)
    const later = dedupe(again.seen, notice, 61_000, 60_000)
    expect(later).toEqual({ seen: [{ key: notice.key, at: 61_000 }], isNew: true })
  })

  test('another key is new, and both are kept', async () => {
    const one = dedupe([], notice, 1000, 60_000)
    const two = dedupe(one.seen, { key: 'claude:app-a:stalled' }, 2000, 60_000)
    expect(two.isNew).toBe(true)
    expect(two.seen.map(item => item.key)).toEqual([notice.key, 'claude:app-a:stalled'])
  })

  test('the input store is not changed', async () => {
    const store: Seen = [{ key: 'old', at: 0 }]
    dedupe(store, notice, 100_000, 60_000)
    expect(store).toEqual([{ key: 'old', at: 0 }])
  })

  test('a clock set back: an entry dated later than now is forgotten', async () => {
    const first = dedupe([], notice, 500_000, 60_000)
    expect(dedupe(first.seen, notice, 100_000, 60_000)).toEqual({ seen: [{ key: notice.key, at: 100_000 }], isNew: true })
  })

  test('the store is bounded, and the oldest keys go first', async () => {
    let seen: Seen = []
    for (let index = 0; index < SEEN_LIMIT + 100; index++) seen = dedupe(seen, { key: `key-${index}` }, index, 1_000_000).seen
    expect(seen.length).toBe(SEEN_LIMIT)
    expect(seen[0]?.key).toBe('key-100')
    expect(seen[seen.length - 1]?.key).toBe(`key-${SEEN_LIMIT + 99}`)
  })

  test('a store that is no store, a zero window and a bad window', async () => {
    expect(dedupe(null as unknown as Seen, notice, 5, 1000)).toEqual({ seen: [{ key: notice.key, at: 5 }], isNew: true })
    const junk = [null, 4, { key: 7, at: 1 }, { key: 'x', at: 'soon' }, { key: 'kept', at: 4 }] as unknown as Seen
    expect(dedupe(junk, notice, 5, 1000).seen.map(item => item.key)).toEqual(['kept', notice.key])
    // No window: everything is new every time.
    expect(dedupe([{ key: notice.key, at: 5 }], notice, 5, 0).isNew).toBe(true)
    expect(dedupe([{ key: notice.key, at: 5 }], notice, 5, Number.NaN).isNew).toBe(true)
  })
})
