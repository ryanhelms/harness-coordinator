import { describe, expect, test } from 'claude-code/testing'

import {
  CLOCK_SLACK_MS,
  HOLD_INTERVALS,
  MIN_INTERVAL_MS,
  SPREAD,
  decideScan,
  nextDelay,
  parseLock,
  release,
  type Lock,
  type ScanDecision,
  type ScanInput,
} from '../lib/lock'

// Synthetic session keys only.
const I = 30_000
const HOLD = I * HOLD_INTERVALS
const input = (over: Partial<ScanInput>): ScanInput => ({ lock: undefined, selfKey: 'claude:a', now: 1_000_000, intervalMs: I, jitter: 0, ...over })
const held = (by: string, at: number): Lock => ({ by, at, until: at + HOLD })

describe('the scanner lock, one decision at a time', () => {
  test('no lock file: scan at once, and create the file', async () => {
    const decision: ScanDecision = decideScan(input({}))
    expect(decision).toEqual({ kind: 'scan', write: { by: 'claude:a', at: 1_000_000, until: 1_000_000 + HOLD }, condition: 'create' })
    expect(nextDelay(input({}))).toBe(0)
  })

  test('a malformed record is no lock, but the file is there: scan at once, and replace it', async () => {
    for (const lock of [null, 7, 'text', [], {}, { by: '', at: 1, until: 2 }, { by: 'x', at: 'now', until: 2 }, { by: 'x', at: 5, until: 4 }, { by: 'x', at: Number.NaN, until: 4 }, { by: 'x'.repeat(301), at: 1, until: 2 }]) {
      expect(parseLock(lock)).toBeUndefined()
      const decision = decideScan(input({ lock }))
      expect(decision.kind).toBe('scan')
      expect(decision.kind === 'scan' && decision.condition).toBe('replace')
    }
    expect(parseLock({ by: 'claude:b', at: 1, until: 2, more: true })).toEqual({ by: 'claude:b', at: 1, until: 2 })
  })

  test("another session's live lock: read", async () => {
    const lock = held('claude:b', 990_000)
    expect(decideScan(input({ lock }))).toEqual({ kind: 'read', by: 'claude:b', until: 990_000 + HOLD })
    // It holds up to the millisecond before it lapses.
    expect(decideScan(input({ lock, now: 990_000 + HOLD - 1 })).kind).toBe('read')
  })

  test("another session's lapsed lock: taken at the takeover moment, which the jitter moves", async () => {
    const lock = held('claude:b', 900_000)
    const lapse = 900_000 + HOLD
    expect(decideScan(input({ lock, now: lapse, jitter: 0 }))).toEqual({
      kind: 'scan',
      write: { by: 'claude:a', at: lapse, until: lapse + HOLD },
      condition: 'replace',
    })
    // Half the spread: an eighth of an interval later.
    const spread = I * SPREAD * 0.5
    expect(decideScan(input({ lock, now: lapse, jitter: 0.5 }))).toEqual({ kind: 'wait', ms: spread })
    expect(decideScan(input({ lock, now: lapse + spread - 1, jitter: 0.5 }))).toEqual({ kind: 'wait', ms: 1 })
    expect(decideScan(input({ lock, now: lapse + spread, jitter: 0.5 })).kind).toBe('scan')
    // However large the jitter, nobody waits a whole spread.
    expect(decideScan(input({ lock, now: lapse + I * SPREAD, jitter: 0.999999 })).kind).toBe('scan')
    expect(decideScan(input({ lock, now: lapse + I * SPREAD, jitter: 7 })).kind).toBe('scan')
    expect(decideScan(input({ lock, now: lapse, jitter: Number.NaN })).kind).toBe('scan')
    expect(decideScan(input({ lock, now: lapse, jitter: -3 })).kind).toBe('scan')
  })

  test('its own lock: wait for the interval, then scan and renew', async () => {
    const lock = held('claude:a', 990_000)
    expect(decideScan(input({ lock }))).toEqual({ kind: 'wait', ms: 20_000 })
    expect(nextDelay(input({ lock }))).toBe(20_000)
    expect(decideScan(input({ lock, now: 1_020_000 }))).toEqual({
      kind: 'scan',
      write: { by: 'claude:a', at: 1_020_000, until: 1_020_000 + HOLD },
      condition: 'replace',
    })
    // Its own lock that lapsed while it was busy: taken back with no spread.
    expect(decideScan(input({ lock, now: 990_000 + HOLD + 5, jitter: 0.9 })).kind).toBe('scan')
  })

  test('a clock set back: a lock dated beyond the slack is stale, one within it is not', async () => {
    const ahead = held('claude:b', 1_000_000 + CLOCK_SLACK_MS + 1)
    expect(decideScan(input({ lock: ahead })).kind).toBe('scan')
    const within = held('claude:b', 1_000_000 + CLOCK_SLACK_MS)
    expect(decideScan(input({ lock: within })).kind).toBe('read')
    // Its own lock from the future is stale too: it scans, and does not wait for hours.
    const own = held('claude:a', 1_000_000 + 3_600_000)
    expect(decideScan(input({ lock: own }))).toEqual({ kind: 'scan', write: held('claude:a', 1_000_000), condition: 'replace' })
    // Its own lock a little ahead: the wait stays near one interval.
    expect(decideScan(input({ lock: held('claude:a', 1_002_000) }))).toEqual({ kind: 'wait', ms: 32_000 })
  })

  test('a lock that claims more than four intervals is cut to four', async () => {
    const greedy: Lock = { by: 'claude:b', at: 1_000_000, until: 1_000_000 + 86_400_000 }
    expect(decideScan(input({ lock: greedy, now: 1_000_000 + 4 * I - 1 }))).toEqual({ kind: 'read', by: 'claude:b', until: 1_000_000 + 4 * I })
    expect(decideScan(input({ lock: greedy, now: 1_000_000 + 4 * I })).kind).toBe('scan')
  })

  test('release: the lock lapses at once and the next scan stays due one interval after the last', async () => {
    const lock = held('claude:a', 990_000)
    expect(release(lock, 'claude:b')).toBeUndefined()
    expect(release(undefined, 'claude:a')).toBeUndefined()
    expect(release({ by: 'claude:a' }, 'claude:a')).toBeUndefined()
    const released = release(lock, 'claude:a')
    expect(released).toEqual({ by: 'claude:a', at: 990_000, until: 990_000 })
    expect(decideScan(input({ lock: released, selfKey: 'claude:b', now: 1_000_000 }))).toEqual({ kind: 'wait', ms: 20_000 })
    expect(decideScan(input({ lock: released, selfKey: 'claude:b', now: 1_020_000 })).kind).toBe('scan')
    expect(decideScan(input({ lock: released, selfKey: 'claude:b', now: 1_020_000, jitter: 0.5 }))).toEqual({ kind: 'wait', ms: I * SPREAD * 0.5 })
  })

  test('a session with no key never scans', async () => {
    expect(decideScan(input({ selfKey: '' }))).toEqual({ kind: 'wait', ms: I })
    expect(decideScan(input({ selfKey: '', lock: held('claude:b', 990_000) })).kind).toBe('read')
    expect(decideScan(input({ selfKey: '', lock: held('claude:b', 100_000) })).kind).toBe('wait')
  })

  test('a bad interval: never shorter than the minimum, and 30 s when it is no number', async () => {
    const short = decideScan(input({ intervalMs: 1 }))
    expect(short.kind === 'scan' && short.write.until - short.write.at).toBe(MIN_INTERVAL_MS * HOLD_INTERVALS)
    const none = decideScan(input({ intervalMs: Number.NaN }))
    expect(none.kind === 'scan' && none.write.until - none.write.at).toBe(HOLD)
  })

  test("the timer: a reader wakes after the holder's next scan is due, then at its takeover moment", async () => {
    const lock = held('claude:b', 1_000_000)
    // Before the renewal is due: wake just after it, by this session's share of the spread.
    expect(nextDelay(input({ lock, now: 1_010_000, jitter: 0 }))).toBe(20_000)
    expect(nextDelay(input({ lock, now: 1_010_000, jitter: 0.5 }))).toBe(20_000 + I * SPREAD * 0.5)
    // The renewal did not come: wake when the lock can be taken.
    expect(nextDelay(input({ lock, now: 1_031_000, jitter: 0 }))).toBe(14_000)
    // With jitter the reader first wakes its share of the spread after the renewal was due, then waits for the takeover.
    expect(nextDelay(input({ lock, now: 1_031_000, jitter: 0.5 }))).toBe(I * SPREAD * 0.5 - 1000)
    expect(nextDelay(input({ lock, now: 1_034_000, jitter: 0.5 }))).toBe(11_000 + I * SPREAD * 0.5)
    expect(nextDelay(input({ lock, now: 1_000_000 + HOLD, jitter: 0 }))).toBe(0)
    // Never more than one interval, never a busy loop.
    for (let now = 990_000; now < 1_100_000; now += 777) {
      for (const jitter of [0, 0.3, 0.999]) {
        for (const selfKey of ['claude:a', 'claude:b', '']) {
          const delay = nextDelay(input({ lock, now, jitter, selfKey }))
          const isScan = decideScan(input({ lock, now, jitter, selfKey })).kind === 'scan'
          expect(isScan ? delay === 0 : delay >= 1 && delay <= I).toBe(true)
        }
      }
    }
  })
})

// ---- Many sessions, one file -------------------------------------------------

/** A seeded generator, so a failing run can be repeated. */
function generator(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = state
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

type Run = {
  /** Every scan: when, and by whom. */
  scans: { at: number; by: string }[]
  /** Writes that lost the compare-and-set. */
  lost: number
  /** Times a session took the lock while another still held it. */
  overlaps: string[]
  /** When each kill happened, and who was killed. */
  killed: { at: number; key: string }[]
}

/**
 * `sessions` sessions share one lock file for `minutes`. Each wakes when its
 * timer says, reads the file, decides, and writes with compare-and-set. All
 * sessions that wake in the same tick read before any of them writes, so
 * they race for real. `kills`: at each of these times the holder dies.
 * `releases`: at each of these times the holder leaves and gives the lock up.
 * `startWithin`: sessions start at random moments in this long; absent: all at 0.
 */
function simulate(options: {
  sessions: number
  minutes: number
  seed: number
  kills?: number[]
  releases?: number[]
  startWithin?: number
  /** Every session uses this jitter. Absent: a new random one for each call. */
  jitter?: number
}): Run {
  const random = generator(options.seed)
  const jitter = () => options.jitter ?? random()
  const TICK = 10
  const end = options.minutes * 60_000
  let file: { value: unknown; version: number } | undefined
  let versions = 0
  const keys = Array.from({ length: options.sessions }, (_, index) => `claude:session-${String(index).padStart(2, '0')}`)
  const wake = new Map<string, number>(keys.map(key => [key, Math.floor((random() * (options.startWithin ?? 0)) / TICK) * TICK]))
  const kills = [...(options.kills ?? [])].sort((a, b) => a - b)
  const releases = [...(options.releases ?? [])].sort((a, b) => a - b)
  const run: Run = { scans: [], lost: 0, overlaps: [], killed: [] }

  for (;;) {
    const now = Math.min(...wake.values())
    if (!(now <= end)) break
    // The holder dies, or leaves and gives the lock up, before this tick.
    while (kills.length > 0 && (kills[0] as number) <= now) {
      const at = kills.shift() as number
      const holder = parseLock(file?.value)?.by
      if (holder && wake.has(holder)) {
        wake.delete(holder)
        run.killed.push({ at, key: holder })
      }
    }
    while (releases.length > 0 && (releases[0] as number) <= now) {
      const at = releases.shift() as number
      const holder = parseLock(file?.value)?.by
      const released = holder ? release(file?.value, holder) : undefined
      if (holder && released && wake.has(holder)) {
        file = { value: released, version: ++versions }
        wake.delete(holder)
        run.killed.push({ at, key: holder })
      }
    }
    const awake = keys.filter(key => wake.get(key) === now)
    // Everyone reads, then everyone writes.
    const read = awake.map(key => ({ key, seen: file, decision: decideScan({ lock: file?.value, selfKey: key, now, intervalMs: I, jitter: jitter() }) }))
    for (const { key, seen, decision } of read) {
      if (decision.kind !== 'scan') continue
      const isUnchanged = decision.condition === 'create' ? file === undefined && seen === undefined : file !== undefined && seen !== undefined && file.version === seen.version
      if (!isUnchanged) {
        run.lost++
        continue
      }
      const before = parseLock(file?.value)
      if (before && before.by !== key && before.until > now && before.at <= now + CLOCK_SLACK_MS) run.overlaps.push(`${key} took the lock of ${before.by} at ${now}`)
      file = { value: decision.write, version: ++versions }
      run.scans.push({ at: now, by: key })
    }
    for (const key of awake) {
      if (!wake.has(key)) continue
      const delay = nextDelay({ lock: file?.value, selfKey: key, now, intervalMs: I, jitter: jitter() })
      wake.set(key, Math.ceil((now + Math.max(1, delay)) / TICK) * TICK)
    }
  }
  return run
}

const gaps = (run: Run) => run.scans.slice(1).map((scan, index) => scan.at - (run.scans[index] as { at: number }).at)

describe('25 sessions, one lock file, 20 minutes', () => {
  test('one scan per interval, by one session, and the others lose the first race', async () => {
    const run = simulate({ sessions: 25, minutes: 20, seed: 1 })
    // 0 s, 30 s, ... 1200 s.
    expect(run.scans.length).toBe(41)
    expect(gaps(run).every(gap => gap === I)).toBe(true)
    expect(new Set(run.scans.map(scan => scan.by)).size).toBe(1)
    // All 25 tried to create the file in the same tick: one write landed.
    expect(run.lost).toBe(24)
    expect(run.overlaps).toEqual([])
  })

  test('sessions that start at different moments still give one scan per interval', async () => {
    for (const seed of [2, 3, 4, 5, 6]) {
      const run = simulate({ sessions: 25, minutes: 20, seed, startWithin: 90_000 })
      expect(run.overlaps).toEqual([])
      expect(gaps(run).every(gap => gap === I)).toBe(true)
      expect(run.scans.length >= 38 && run.scans.length <= 41).toBe(true)
      expect(new Set(run.scans.map(scan => scan.by)).size).toBe(1)
    }
  })

  test('a scanner that dies is replaced within two intervals, and no two sessions hold the lock at once', async () => {
    let takeovers = 0
    let races = 0
    for (let seed = 10; seed < 40; seed++) {
      const run = simulate({ sessions: 25, minutes: 20, seed, kills: [200_000, 500_500, 815_000, 1_000_010] })
      expect(run.overlaps).toEqual([])
      expect(run.killed.length).toBe(4)
      // Every gap is one interval, or the wait for a dead holder's lock: never under one, never over two.
      const all = gaps(run)
      expect(all.every(gap => gap >= I && gap <= 2 * I)).toBe(true)
      expect(all.filter(gap => gap !== I).length).toBe(4)
      // Within tolerance: 40 intervals, less what four takeovers cost (under one interval each).
      expect(run.scans.length >= 37 && run.scans.length <= 41).toBe(true)
      expect(new Set(run.scans.map(scan => scan.by)).size).toBe(5)
      for (const { at, key } of run.killed) {
        // The dead session never scans again, and the next scan by anyone comes within two intervals of its death.
        expect(run.scans.some(scan => scan.by === key && scan.at >= at)).toBe(false)
        const next = run.scans.find(scan => scan.at >= at)
        expect(next !== undefined && next.at - at <= 2 * I).toBe(true)
      }
      takeovers += all.filter(gap => gap !== I).length
      races += run.lost
    }
    expect(takeovers).toBe(120)
    // The jitter spreads the takeovers: beyond the first race for the file (24 lost writes a run), next to none collide.
    expect(races >= 30 * 24 && races < 30 * 30).toBe(true)
  })

  test('with no jitter at all every session tries in the same tick, and compare-and-set still lets one win', async () => {
    const run = simulate({ sessions: 25, minutes: 20, seed: 8, jitter: 0, kills: [200_000, 500_500, 815_000, 1_000_010] })
    expect(run.overlaps).toEqual([])
    // The first race loses 24 writes; each takeover loses one fewer than the one before, as the sessions die.
    expect(run.lost).toBe(24 + 23 + 22 + 21 + 20)
    expect(new Set(run.scans.map(scan => scan.by)).size).toBe(5)
    expect(gaps(run).every(gap => gap === I || gap === I * HOLD_INTERVALS)).toBe(true)
    // No two scans in the same tick: a lost write is not a scan.
    expect(new Set(run.scans.map(scan => scan.at)).size).toBe(run.scans.length)
  })

  test('a scanner that leaves and releases the lock is replaced with no gap longer than the spread', async () => {
    for (const seed of [50, 51, 52]) {
      const run = simulate({ sessions: 25, minutes: 20, seed, releases: [200_000, 700_000] })
      expect(run.overlaps).toEqual([])
      expect(gaps(run).every(gap => gap >= I && gap <= I + I * SPREAD + 10)).toBe(true)
      expect(new Set(run.scans.map(scan => scan.by)).size).toBe(3)
      expect(run.scans.length >= 39).toBe(true)
    }
  })

  test('one session alone scans once per interval', async () => {
    const run = simulate({ sessions: 1, minutes: 20, seed: 7 })
    expect(run.scans.length).toBe(41)
    expect(run.lost).toBe(0)
  })
})
