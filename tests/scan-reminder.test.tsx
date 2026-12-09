import { describe, expect, mock, test } from 'claude-code/testing'

import { defaultSettings } from '../lib/discover'
import { DEFAULT_POLICY, type Member, type Snapshot } from '../lib/model'
import { needLine, toWithdraw } from '../lib/notify'
import { noticesBetween } from '../lib/state'
import { START } from './support/constants'
import { machine, type Agent } from './support/machine'

// "Still waiting": a second notice for a session that has waited ten minutes, told once per wait
// and taken back when the wait ends. And the one standing line on the bar that says how many
// sessions need the person. Synthetic names and folders only.

const TWO: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'working', startedAt: 2 },
]
const MIN = 60_000

test('a session still waiting after ten minutes is told once more; both notices are taken back when the wait ends', async ($, on) => {
  const clock = mock.clock(on)
  const agents = TWO.map(agent => ({ ...agent }))
  const pc = machine(on, { agents })
  await $.session.start(START)
  await clock.settle()
  agents[1]!.status = 'waiting'
  await clock.advance(30_000)
  expect(pc.notifications).toEqual(['claude worker-b needs you'])

  await clock.advance(9 * MIN)
  expect(pc.notifications).toHaveLength(1)
  await clock.advance(MIN + 30_000)
  expect(pc.notifications).toEqual(['claude worker-b needs you', 'claude worker-b still needs you, after 10 minutes'])
  // Once per wait, however long it goes on.
  await clock.advance(20 * MIN)
  expect(pc.notifications).toHaveLength(2)
  expect(pc.cancelled).toEqual([])

  agents[1]!.status = 'working'
  await clock.advance(30_000)
  expect([...pc.cancelled].sort()).toEqual(['claude:s-2:reminder', 'claude:s-2:waiting'])
  // Taken back once.
  await clock.advance(60_000)
  expect(pc.cancelled).toHaveLength(2)
})

test('the reminder can be turned off', async ($, on) => {
  const clock = mock.clock(on)
  const agents = TWO.map(agent => ({ ...agent }))
  const pc = machine(on, { agents, ownConfig: { notify: { reminderMinutes: 0 } } })
  await $.session.start(START)
  await clock.settle()
  agents[1]!.status = 'waiting'
  await clock.advance(30 * MIN)
  expect(pc.notifications).toEqual(['claude worker-b needs you'])
})

test('one standing line on the bar says how many need you, is replaced in place, and goes at zero', async ($, on) => {
  const clock = mock.clock(on)
  const agents: Agent[] = [...TWO, { pid: 300, cwd: '/work/app', sessionId: 's-3', name: 'worker-c', status: 'working', startedAt: 3 }].map(agent => ({ ...agent }))
  const pc = machine(on, { agents })
  await $.session.start(START)
  await clock.settle()
  expect(pc.bar).toEqual([])

  agents[1]!.status = 'waiting'
  await clock.advance(30_000)
  agents[2]!.status = 'waiting'
  await clock.advance(30_000)
  // A bar line lasts a minute at most: while the count holds, it is sent again before it runs out.
  const before = pc.bar.length
  await clock.advance(3 * 60_000)
  expect(pc.bar.length - before).toBeGreaterThanOrEqual(3)
  expect(pc.bar.slice(before).every(line => line.text === '2 sessions need you')).toBe(true)
  agents[1]!.status = 'idle'
  agents[2]!.status = 'idle'
  await clock.advance(30_000)
  // The engine hands an empty text on for the one taken away: either way, nothing is drawn.
  const lines = pc.bar.map(line => ({ key: line.key, text: line.text || undefined }))
  const changes = lines.filter((line, index) => index === 0 || line.text !== lines[index - 1]?.text)
  expect(changes).toEqual([
    { key: 'need-you', text: '1 session needs you' },
    { key: 'need-you', text: '2 sessions need you' },
    { key: 'need-you', text: undefined },
  ])
  // Gone at zero, and not sent again.
  const atZero = pc.bar.length
  await clock.advance(3 * 60_000)
  expect(pc.bar.length).toBe(atZero)
  expect(pc.bar.at(-1)?.text || undefined).toBeUndefined()
  // Kept apart from the toasts other tests compare.
  expect(pc.toasts).toEqual([])
})

describe('the rules, without the engine', () => {
  const member = (key: string, state: Member['state'], since: number): Member => ({
    key,
    kind: 'claude',
    name: key,
    cwd: '/work/app',
    pid: 1,
    startedAt: 1,
    state,
    since,
    trail: '',
    same: 0,
    scope: 'folder:/work/app',
  })
  const snap = (at: number, sessions: Member[]): Snapshot => ({
    version: 1,
    at,
    by: 'claude:a',
    sessions,
    scopes: [{ id: 'folder:/work/app', name: 'app', root: '/work/app', via: 'folder', policy: DEFAULT_POLICY, declared: [] }],
  })
  const settings = defaultSettings()

  test('the reminder comes in the scan that first finds the wait ten minutes old, and in no other', async () => {
    const t0 = 1_000_000
    const at = (offset: number) => snap(t0 + offset, [member('claude:b', 'waiting', t0)])
    const keys = (before: Snapshot, after: Snapshot) => noticesBetween(before, after, settings, undefined, after.at).map(item => item.key)
    expect(keys(at(9 * MIN), at(9.5 * MIN))).toEqual([])
    expect(keys(at(9.5 * MIN), at(10 * MIN))).toEqual(['claude:b:reminder'])
    expect(keys(at(10 * MIN), at(10.5 * MIN))).toEqual([])
    // A session first seen already waiting gets its first notice, not the reminder with it.
    expect(keys(snap(t0, []), at(20 * MIN))).toEqual(['claude:b:waiting'])
    // Off at 0.
    expect(noticesBetween(at(9.5 * MIN), at(10 * MIN), { ...settings, notice: { sound: 'off', reminderMinutes: 0 } }, undefined, t0 + 10 * MIN)).toEqual([])
  })

  test('what to take back, and the count', async () => {
    const now = snap(0, [member('claude:b', 'waiting', 0), member('claude:c', 'idle', 0), member('claude:self', 'waiting', 0)])
    const told = new Map([
      ['claude:b:waiting', 'claude:b'],
      ['claude:c:reminder', 'claude:c'],
      ['claude:gone:waiting', 'claude:gone'],
    ])
    expect(toWithdraw(told, now)).toEqual(['claude:c:reminder', 'claude:gone:waiting'])
    // This session's own wait is not counted: its own window already asks.
    expect(needLine(now, 'claude:self')).toBe('1 session needs you')
    expect(needLine(now, undefined)).toBe('2 sessions need you')
    expect(needLine(snap(0, []), 'claude:self')).toBeUndefined()
  })
})
