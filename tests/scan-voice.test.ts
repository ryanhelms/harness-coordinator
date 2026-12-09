import { describe, expect, test } from 'claude-code/testing'

import { defaultSettings, type AgentSession } from '../lib/discover'
import { DEFAULT_POLICY, type Lease, type NoticeEvent, type PresenceEntry, type Scope, type Snapshot } from '../lib/model'
import { dedupe, nextEvents, toTell, voiceFor, type Seen } from '../lib/notify'
import { advance, noticesBetween, parseSnapshot, withShared } from '../lib/state'

// One voice: several sessions read the same snapshots, each for itself, and
// the person is told each thing once. Synthetic names and folders only.

const settings = defaultSettings()
const INTERVAL = 30_000
const GRACE = 3 * INTERVAL
const app: Scope = { id: 'folder:/work/app', name: 'app', root: '/work/app', via: 'folder', policy: DEFAULT_POLICY, declared: [] }

const session = (id: string, state: AgentSession['state'] = 'idle'): AgentSession => ({
  key: `claude:${id}`,
  kind: 'claude',
  name: id,
  cwd: '/work/app',
  pid: 1,
  startedAt: 1000,
  state,
  source: 'claude-agents',
})

/** The fleet: what the scanning session would write, scan after scan. */
class Fleet {
  snapshot: Snapshot | undefined
  /** What each session keeps: the `n` it handled, its dedupe store, and what it told the person. */
  readonly minds = new Map<string, { handled: number | undefined; seen: Seen; said: string[] }>()
  /** The sessions that run this version, with notifying on. An older version writes no `voice`. */
  voices: string[]
  leases: Lease[] = []

  constructor(voices: string[]) {
    this.voices = voices
    for (const id of voices) this.minds.set(`claude:${id}`, { handled: 0, seen: [], said: [] })
  }

  /** One scan by the scanning session, with the presence files as they are now. */
  scan(now: number, sessions: AgentSession[]): Snapshot {
    const bare = advance(this.snapshot, sessions.map(item => ({ session: item, scope: app })), 'claude:scanner', now)
    const presence: PresenceEntry[] = this.voices
      .filter(id => sessions.some(item => item.key === `claude:${id}`))
      .map(id => ({ key: `claude:${id}`, busId: id, at: now, voice: true, told: this.minds.get(`claude:${id}`)?.handled || undefined }))
    const next = withShared(bare, { leases: this.leases, presence, declines: [] })
    next.events = nextEvents({
      previous: this.snapshot?.events,
      notices: noticesBetween(this.snapshot, next, settings, undefined, now),
      snapshot: next,
      now,
      graceMs: GRACE,
    })
    // As every session reads it: through the file.
    this.snapshot = parseSnapshot(JSON.stringify(next))
    return this.snapshot as Snapshot
  }

  /** The named sessions each read the snapshot on file, as `tick` does. */
  read(now: number, ids: string[] = this.voices) {
    for (const id of ids) {
      const mind = this.minds.get(`claude:${id}`)
      if (!mind || !this.snapshot) continue
      const mine = toTell(this.snapshot, `claude:${id}`, mind.handled)
      mind.handled = mine.handled
      for (const event of mine.say) {
        const told = dedupe(mind.seen, event, now, 2 * INTERVAL)
        mind.seen = told.seen
        if (told.isNew) mind.said.push(event.text)
      }
    }
  }

  /** Everything the person was told, by whom. */
  told(): string[] {
    return [...this.minds].flatMap(([key, mind]) => mind.said.map(text => `${key} said: ${text}`))
  }
}

describe('one voice: the person is told each thing once', () => {
  test('five sessions read the same snapshots: one of them speaks, and it is not the one waiting', async () => {
    const fleet = new Fleet(['a', 'b', 'c', 'd', 'e'])
    const all = (waiting?: string) => ['a', 'b', 'c', 'd', 'e'].map(id => session(id, id === waiting ? 'waiting' : 'idle'))
    fleet.scan(1000, all())
    fleet.read(1000)
    expect(fleet.told()).toEqual([])

    // `a` has the lowest key and would speak, but it is the one waiting.
    fleet.scan(31_000, all('a'))
    fleet.read(31_500)
    expect(fleet.told()).toEqual(['claude:b said: claude a needs you'])

    // Later scans and reads repeat nothing, and the speaker is not replaced: it recorded what it told.
    for (const now of [61_000, 91_000, 121_000, 151_000, 181_000]) {
      fleet.scan(now, all('a'))
      fleet.read(now + 500)
    }
    expect(fleet.told().length).toBe(1)
    expect(fleet.snapshot?.events?.map(event => event.speaker)).toEqual(['claude:b'])
  })

  test('sessions that read at different times, or miss a snapshot, still tell it once', async () => {
    const fleet = new Fleet(['a', 'b', 'c'])
    const all = (waiting?: string) => ['a', 'b', 'c'].map(id => session(id, id === waiting ? 'waiting' : 'idle'))
    fleet.scan(1000, all())
    fleet.read(1000)
    // `c` starts waiting and stops again before the speaker `a` reads anything.
    fleet.scan(31_000, all('c'))
    fleet.read(31_500, ['b', 'c'])
    fleet.scan(61_000, all())
    fleet.read(61_500, ['b', 'c'])
    expect(fleet.told()).toEqual([])
    // The event is still in the snapshot: the speaker tells it when it reads.
    fleet.read(62_000, ['a'])
    expect(fleet.told()).toEqual(['claude:a said: claude c needs you'])
    fleet.scan(91_000, all())
    fleet.read(91_500)
    expect(fleet.told().length).toBe(1)
  })

  test('a speaker that ends before telling is replaced, and the notice is told once by the next', async () => {
    const fleet = new Fleet(['a', 'b', 'c'])
    fleet.scan(1000, [session('a'), session('b'), session('c')])
    fleet.read(1000)
    fleet.scan(31_000, [session('a'), session('b'), session('c', 'waiting')])
    expect(fleet.snapshot?.events?.[0]?.speaker).toBe('claude:a')
    // `a` ends without reading. Two good scans later it is gone from the snapshot.
    fleet.read(31_500, ['b', 'c'])
    fleet.scan(61_000, [session('b'), session('c', 'waiting')])
    fleet.read(61_500, ['b', 'c'])
    fleet.scan(91_000, [session('b'), session('c', 'waiting')])
    fleet.read(91_500, ['b', 'c'])
    expect(fleet.snapshot?.events?.[0]).toMatchObject({ speaker: 'claude:b', passed: ['claude:a'] })
    expect(fleet.told()).toEqual(['claude:b said: claude c needs you'])
    fleet.scan(121_000, [session('b'), session('c', 'waiting')])
    fleet.read(121_500, ['b', 'c'])
    expect(fleet.told().length).toBe(1)
  })

  test('a speaker that runs but does not answer is replaced after the grace time, never by one already passed', async () => {
    const fleet = new Fleet(['a', 'b', 'c'])
    const all = [session('a'), session('b'), session('c', 'waiting')]
    fleet.scan(1000, [session('a'), session('b'), session('c')])
    fleet.read(1000)
    fleet.scan(31_000, all)
    // `a` is stuck: it stays listed and never reads.
    fleet.scan(61_000, all)
    fleet.scan(91_000, all)
    expect(fleet.snapshot?.events?.[0]?.speaker).toBe('claude:a')
    fleet.scan(121_000, all)
    expect(fleet.snapshot?.events?.[0]).toMatchObject({ speaker: 'claude:b', passed: ['claude:a'] })
    fleet.read(121_500, ['b', 'c'])
    expect(fleet.told()).toEqual(['claude:b said: claude c needs you'])
    // Told: no further speaker is named, however long `a` stays silent.
    for (const now of [151_000, 181_000, 211_000, 241_000, 271_000]) {
      fleet.scan(now, all)
      fleet.read(now + 500, ['b', 'c'])
    }
    expect(fleet.told().length).toBe(1)
  })

  test('a session on an older version is never the speaker; the coordinator is, when it can speak', async () => {
    // `a` runs an older version: it writes no `voice`, and tells by its old rule whatever is decided here.
    const fleet = new Fleet(['b', 'c', 'd'])
    const all = (waiting?: string) => ['a', 'b', 'c', 'd'].map(id => session(id, id === waiting ? 'waiting' : 'idle'))
    fleet.scan(1000, all())
    fleet.scan(31_000, all('d'))
    expect(fleet.snapshot?.events?.[0]?.speaker).toBe('claude:b')

    // With a coordinator on this version, it speaks for its scope.
    const led = new Fleet(['b', 'c', 'd'])
    led.leases = [{ scope: app.id, key: 'claude:c', name: 'c', pid: 1, startedAt: 1, heartbeat: 0 }]
    led.scan(1000, all())
    led.scan(31_000, all('d'))
    expect(led.snapshot?.events?.[0]?.speaker).toBe('claude:c')
    // A coordinator on an older version cannot be named: the next in line is.
    led.leases = [{ scope: app.id, key: 'claude:a', name: 'a', pid: 1, startedAt: 1, heartbeat: 0 }]
    led.scan(61_000, all())
    led.scan(91_000, all('b'))
    expect(led.snapshot?.events?.at(-1)?.speaker).toBe('claude:c')
  })

  test('the one session that can speak is silent about itself, and nobody is named again and again', async () => {
    const fleet = new Fleet(['a'])
    fleet.scan(1000, [session('a'), session('old')])
    fleet.read(1000)
    fleet.scan(31_000, [session('a', 'waiting'), session('old')])
    fleet.read(31_500)
    expect(fleet.told()).toEqual([])
    const first = fleet.snapshot?.events?.[0]
    expect(first?.speaker).toBe('claude:a')
    fleet.scan(61_000, [session('a', 'waiting'), session('old')])
    // Handled without a word: the event is not handed on.
    expect(fleet.snapshot?.events?.[0]).toEqual(first as NoticeEvent)
  })

  test('with nobody who can speak an event waits, and the first session that can is named', async () => {
    const fleet = new Fleet([])
    fleet.scan(1000, [session('old'), session('x')])
    fleet.scan(31_000, [session('old'), session('x', 'waiting')])
    expect(fleet.snapshot?.events?.[0]?.speaker).toBeUndefined()
    fleet.voices = ['new']
    fleet.minds.set('claude:new', { handled: 0, seen: [], said: [] })
    fleet.scan(61_000, [session('old'), session('x', 'waiting'), session('new')])
    fleet.read(61_500)
    expect(fleet.told()).toEqual(['claude:new said: claude x needs you'])
  })

  test('the same notice inside two intervals is told once; after that, again', async () => {
    const fleet = new Fleet(['a', 'b'])
    const all = (state: AgentSession['state']) => [session('a'), session('b', state)]
    fleet.scan(1000, all('idle'))
    fleet.read(1000)
    fleet.scan(31_000, all('waiting'))
    fleet.read(31_500)
    fleet.scan(61_000, all('working'))
    fleet.read(61_500)
    fleet.scan(76_000, all('waiting'))
    fleet.read(76_500)
    expect(fleet.told().length).toBe(1)
    fleet.scan(106_000, all('working'))
    fleet.scan(136_000, all('waiting'))
    fleet.read(136_500)
    expect(fleet.told().length).toBe(2)
  })

  test('events keep their order when the list was lost, and old ones leave after ten minutes', async () => {
    const fleet = new Fleet(['a', 'b'])
    fleet.scan(1000, [session('a'), session('b')])
    fleet.scan(31_000, [session('a'), session('b', 'waiting')])
    fleet.read(31_500)
    const handled = fleet.minds.get('claude:a')?.handled ?? 0
    // An older version wrote the file: the events are gone from it.
    if (fleet.snapshot) fleet.snapshot = { ...fleet.snapshot, events: undefined, sessions: fleet.snapshot.sessions.map(member => ({ ...member, state: 'idle' as const })) }
    fleet.scan(61_000, [session('a'), session('b', 'waiting')])
    expect((fleet.snapshot?.events?.[0]?.n ?? 0) > handled).toBe(true)
    fleet.scan(61_000 + 11 * 60_000, [session('a'), session('b', 'waiting')])
    // The old events are gone. b has now waited past the reminder time: that one is new.
    expect(fleet.snapshot?.events?.map(event => event.key)).toEqual(['claude:b:reminder'])
  })

  test('voiceFor names nobody when no session can speak, and a session that just started handles nothing older', async () => {
    const bare = advance(undefined, [{ session: session('a'), scope: app }], 'claude:a', 1000)
    expect(voiceFor(withShared(bare, { leases: [], presence: [], declines: [] }), { key: 'claude:a:waiting', about: 'claude:a' })).toBeUndefined()
    const event: NoticeEvent = { key: 'claude:b:waiting', about: 'claude:b', text: 'claude b needs you', at: 500, n: 500, speaker: 'claude:a' }
    expect(toTell({ ...bare, events: [event] }, 'claude:a', 1000)).toEqual({ say: [], handled: 1000 })
    expect(toTell({ ...bare, events: [event] }, 'claude:a', 100).say).toEqual([event])
    expect(toTell({ ...bare, events: [event] }, undefined, 0).say).toEqual([])
  })
})
