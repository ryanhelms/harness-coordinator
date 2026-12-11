import { describe, expect, test } from 'claude-code/testing'

import {
  ACK_LATE_MS,
  ackNote,
  dispatchRow,
  isCoordinator,
  isLookDue,
  markAcked,
  outcomeOf,
  parseMessagingEvents,
  parseSpiAcks,
  pollEveryMs,
  staleSends,
  tooLong,
  utf8Bytes,
  type SentItem,
} from '../lib/bus'
import type { AgentSession } from '../lib/discover'
import { DEFAULT_POLICY, type Scope } from '../lib/model'
import { advance } from '../lib/state'

// The pure parts of the bus added with acknowledgements, the quiet poll, the send log's limit
// and the drawing of a dispatch call. Synthetic names only.

const brief = (over: Partial<SentItem> = {}): SentItem => ({ at: 1_000_000, to: 'lane-b', toKey: 'claude:s-2', marker: 'HANDOFF', subject: 'fix the build', toBus: 'lane-b', id: 'abcd1234', ...over })

describe('acknowledgements', () => {
  test('an acknowledgement is an ACK message that answers a brief, handled or not', async () => {
    const items = [
      { id: 'm-1', from: 'lane-b', marker: 'ACK', subject: 'fix the build', reply_to: 'abcd1234-ffff', ts: '2030-01-01T00:20:00.000Z', handled: true },
      { id: 'm-2', from: 'lane-b', marker: 'QUESTION', subject: 'which branch', reply_to: 'abcd1234-ffff' },
      { id: 'm-3', from: 'lane-c', marker: 'ACK', subject: 'no reply_to' },
      { id: 'm-4', from: 'lane-c\nx', marker: 'ACK', subject: 's', reply_to: 'zz', ts: 'not a time' },
      { id: 'm-5', from: 'lane-b', body: '[ACK] done', correlationId: 'corr-1', timestamp: '2030-01-01T00:25:00.000Z' },
    ]
    expect(parseSpiAcks(items)).toEqual([
      { from: 'lane-b', replyTo: 'abcd1234-ffff', subject: 'fix the build', at: Date.parse('2030-01-01T00:20:00.000Z') },
      { from: 'lane-c x', replyTo: 'zz', subject: 's' },
      { from: 'lane-b', replyTo: 'corr-1', subject: 'done', at: Date.parse('2030-01-01T00:25:00.000Z') },
    ])
  })

  test('it marks the brief it names, from the session the brief went to, and no other', async () => {
    const sent = [brief(), brief({ id: 'eeee5555', subject: 'second' }), brief({ toBus: 'lane-c', toKey: 'claude:s-3', id: 'abcd1234' })]
    const marked = markAcked(sent, [{ from: 'lane-b', replyTo: 'abcd1234-ffff', subject: 'fix the build', at: 1_060_000 }], 2_000_000)
    expect(marked.map(item => item.ackedAt)).toEqual([1_060_000, undefined, undefined])
    // From another session than the brief's target: nothing.
    expect(markAcked(sent, [{ from: 'lane-x', replyTo: 'abcd1234-ffff', subject: 'fix the build' }], 2_000_000)).toBe(sent)
    // Naming another message: nothing.
    expect(markAcked(sent, [{ from: 'lane-b', replyTo: 'other', subject: 'fix the build' }], 2_000_000)).toBe(sent)
    // No time in it, or one before the brief: the time it was seen.
    expect(markAcked(sent, [{ from: 'lane-b', replyTo: 'eeee5555-1' , subject: 'second', at: 5 }], 2_000_000)[1]?.ackedAt).toBe(2_000_000)
    // A second acknowledgement of the same brief changes nothing.
    expect(markAcked(marked, [{ from: 'lane-b', replyTo: 'abcd1234-ffff', subject: 'fix the build', at: 1_900_000 }], 2_000_000)).toBe(marked)
  })

  test('a brief whose id is not known is matched by target and subject, the oldest first', async () => {
    const sent = [brief({ id: undefined, at: 1 }), brief({ id: undefined, at: 2 })]
    const marked = markAcked(sent, [{ from: 'lane-b', replyTo: 'whatever', subject: 'fix the build' }], 9)
    expect(marked.map(item => item.ackedAt)).toEqual([9, undefined])
  })

  test('what the Messages tab says: acknowledged with the time, not yet with the age, none after ten minutes', async () => {
    const at = Date.parse('2030-01-01T09:00:00.000Z')
    expect(ackNote(brief({ at, ackedAt: at + 125_000 }), at + 999_999_999)).toEqual({ text: 'acknowledged 09:02', tone: 'done' })
    expect(ackNote(brief({ at }), at + 45_000)).toEqual({ text: 'not acknowledged yet (45s)', tone: 'waiting' })
    expect(ackNote(brief({ at }), at + 9 * 60_000)).toEqual({ text: 'not acknowledged yet (9m)', tone: 'waiting' })
    expect(ackNote(brief({ at }), at + ACK_LATE_MS)).toEqual({ text: 'no acknowledgement', tone: 'late' })
    // A brief an older version sent records no target: nothing is claimed about it.
    expect(ackNote(brief({ at, toBus: undefined, id: undefined }), at + ACK_LATE_MS)).toBeUndefined()
  })

  test('CloudEvents message.received spool parses complete NDJSON lines cleanly', async () => {
    const evt = {
      spi: '0.2',
      id: 'evt-1',
      contract: 'agent-messaging@1',
      type: 'message.received',
      source: 'mock-messaging',
      time: '2030-01-01T00:00:00.000Z',
      subject: 'lead',
      correlationId: null,
      data: { id: 'msg-1', from: 'lane-b', marker: 'QUESTION', subject: 'which branch' },
    }
    const parsed = parseMessagingEvents(`${JSON.stringify(evt)}\n`, 0)
    expect(parsed.events).toEqual([
      {
        id: 'msg-1',
        from: 'lane-b',
        room: null,
        body: undefined,
        marker: 'QUESTION',
        subject: 'which branch',
        reply_to: undefined,
        correlationId: null,
        ts: '2030-01-01T00:00:00.000Z',
        handled: undefined,
      },
    ])
    expect(parsed.nextOffset).toBeGreaterThan(0)
  })
})

describe('the inbox poll', () => {
  test('a minute apart only while the session is idle and the bus has been quiet for ten minutes', async () => {
    expect(pollEveryMs(15_000, true, 9 * 60_000)).toBe(15_000)
    expect(pollEveryMs(15_000, true, 10 * 60_000)).toBe(60_000)
    expect(pollEveryMs(15_000, false, 60 * 60_000)).toBe(15_000)
    // A person who set a slower rate than a minute keeps it.
    expect(pollEveryMs(120_000, true, 60 * 60_000)).toBe(120_000)
  })

  test('a look is due at the first tick, and then when the period has passed, give or take a late timer', async () => {
    expect(isLookDue(0, undefined, 15_000, 15_000)).toBe(true)
    expect(isLookDue(30_000, 15_000, 15_000, 15_000)).toBe(true)
    expect(isLookDue(29_990, 15_000, 15_000, 15_000)).toBe(true)
    expect(isLookDue(30_000, 15_000, 60_000, 15_000)).toBe(false)
    expect(isLookDue(60_000, 15_000, 60_000, 15_000)).toBe(false)
    expect(isLookDue(75_000, 15_000, 60_000, 15_000)).toBe(true)
  })
})

describe('limits', () => {
  test('a text longer than an explicit provider limit is refused with its size; without a limit, any size passes', async () => {
    expect(tooLong('a'.repeat(20000))).toBeUndefined()
    expect(tooLong('a'.repeat(16384), 16384, 'mock-provider')).toBeUndefined()
    expect(tooLong(`  ${'a'.repeat(16384)}  `, 16384, 'mock-provider')).toBeUndefined()
    expect(tooLong('a'.repeat(16385), 16384, 'mock-provider')).toContain('16385 bytes')
    expect(tooLong('a'.repeat(16385), 16384, 'mock-provider')).toContain('at most 16384')
    expect(utf8Bytes('€')).toBe(3)
    expect(utf8Bytes('aé€😀')).toBe(1 + 2 + 3 + 4)
    expect(tooLong('€'.repeat(5462), 16384, 'mock-provider')).toContain('16386 bytes')
    expect(tooLong('€'.repeat(5461), 16384, 'mock-provider')).toBeUndefined()
  })

  test('the send log keeps its newest 200 files, and only its own files are removed', async () => {
    const names = Array.from({ length: 203 }, (_, index) => `${1000 + index}-lane-b.json`)
    expect(staleSends(names)).toEqual(['1000-lane-b.json', '1001-lane-b.json', '1002-lane-b.json'])
    expect(staleSends(names.slice(0, 200))).toEqual([])
    // By time, not by the order of the listing or of the letters: 999 is older than 1000.
    expect(staleSends(['1000-a.json', '999-b.json', '1001-c.json'], 2)).toEqual(['999-b.json'])
    // A file that is no log entry is never named.
    expect(staleSends(['notes.txt', 'x-lane.json', '5-lane.json.tmp', '1-a.json', '2-a.json'], 1)).toEqual(['1-a.json'])
    // At most so many at a time, the oldest first.
    expect(staleSends(names, 0, 2)).toEqual(['1000-lane-b.json', '1001-lane-b.json'])
  })
})

describe('a dispatch call as the conversation shows it', () => {
  test('one line for whom and what, a few short lines of the text, and how it ended', async () => {
    const row = dispatchRow({ to: 'lane-b', subject: 'fix the build', text: 'one\n\ntwo\nthree\nfour' }, 'Sent to lane-b over the bus. It is asked to acknowledge.')
    expect(row).toEqual({ title: 'Brief to lane-b · fix the build', preview: ['one', 'two', 'three', '…'], outcome: { text: 'sent, asked to acknowledge', isSent: true } })
    expect(dispatchRow({ to: 'lane-b', subject: 's', text: 'short' }, undefined)).toEqual({ title: 'Brief to lane-b · s', preview: ['short'], outcome: undefined })
  })

  test('the input is the model\'s: control characters never reach the screen, and a missing part is said', async () => {
    const row = dispatchRow({ to: 'lane\u001b[31m-b', subject: 'a\nb', text: `x\u0007y\n${'z'.repeat(300)}` }, undefined)
    expect(row.title).toBe('Brief to lane [31m-b · a b')
    expect(row.preview[0]).toBe('x y')
    expect(row.preview[1]?.length).toBe(100)
    expect(dispatchRow(null, undefined).title).toBe('Brief to a session · no subject')
    expect(dispatchRow({ to: 5 }, undefined).preview).toEqual([])
  })

  test('the outcome is read from the result, whatever shape it was stored in', async () => {
    expect(outcomeOf('Not sent: the person did not confirm it.')).toEqual({ text: 'not sent: the person did not confirm it.', isSent: false })
    expect(outcomeOf({ result: 'Sent to lane-b over the bus.' })).toEqual({ text: 'sent, asked to acknowledge', isSent: true })
    expect(outcomeOf({ content: [{ type: 'text', text: 'Not sent: no.' }] })).toEqual({ text: 'not sent: no.', isSent: false })
    expect(outcomeOf([{ type: 'text', text: 'Sent to x.' }])?.isSent).toBe(true)
    expect(outcomeOf(undefined)).toBeUndefined()
    expect(outcomeOf({})).toBeUndefined()
  })
})

describe('who is offered the tool', () => {
  const policy = { ...DEFAULT_POLICY, minSessions: 3 }
  const scope = (over: Partial<Scope> = {}): Scope => ({ id: 'folder:/work/app', name: 'app', root: '/work/app', via: 'folder', policy, declared: [], ...over })
  const session = (name: string): AgentSession => ({ key: `claude:${name}`, kind: 'claude', name, cwd: '/work/app', pid: 1, startedAt: 1, state: 'idle', source: 'claude-agents' })
  const snapshotOf = (app: Scope) => advance(undefined, [{ session: session('lead'), scope: app }, { session: session('lane') , scope: app }], 'claude:lead', 0)

  test('a session that holds its scope\'s lease, or that the scope declares, and nobody else', async () => {
    const snapshot = snapshotOf(scope())
    const lease = { scope: 'folder:/work/app', key: 'claude:lead', name: 'lead', pid: 1, startedAt: 1, heartbeat: 0 }
    expect(isCoordinator(snapshot, [], 'claude:lead')).toBe(false)
    expect(isCoordinator(snapshot, [lease], 'claude:lead')).toBe(true)
    expect(isCoordinator(snapshot, [lease], 'claude:lane')).toBe(false)
    expect(isCoordinator(snapshot, [lease], undefined)).toBe(false)
    expect(isCoordinator(snapshotOf(scope({ declared: ['^lane$'] })), [], 'claude:lane')).toBe(true)
  })
})
