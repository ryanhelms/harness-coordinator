import { expect, mock, test } from 'claude-code/testing'

import { isMadeSecret, unsealed } from '../lib/hands'
import { PEER, START, STATE } from './support/constants'
import { machine, sealed, type Agent, type On } from './support/machine'

// The secret's file: how it is made, that two sessions starting at once agree on one, and that a
// replaced secret is picked up without a reload. Names are synthetic.

const AGENTS: Agent[] = [{ pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 }]
const FILE = `${STATE}/secret-v2`
const OLD_FILE = `${STATE}/secret`
const OTHER = `v2.${'ab'.repeat(32)}`

const bench = (on: On, more: Partial<Parameters<typeof machine>[1]> = {}) => machine(on, { agents: AGENTS, verdict: 'ask', ...more })

test('the secret is made from the system\'s randomness, in a file of its own', async ($, on) => {
  const clock = mock.clock(on)
  // An earlier version left its weak secret behind: it is not read, not used and not changed.
  const pc = bench(on, { files: [[OLD_FILE, 'k3j2h4g5f6d7s8a9k3j2h4g5f6d7s8a9k3j2h4g5f6']] })
  await $.session.start(START)
  await clock.settle()
  const made = pc.files.get(FILE) ?? ''
  expect(isMadeSecret(made)).toBe(true)
  expect(pc.files.get(OLD_FILE)).toBe('k3j2h4g5f6d7s8a9k3j2h4g5f6d7s8a9k3j2h4g5f6')
  // The old secret signs nothing here; the new one does.
  await $.session.receive({ origin: PEER, text: sealed('k3j2h4g5f6d7s8a9k3j2h4g5f6d7s8a9k3j2h4g5f6', 'board-1', { op: 'watch' }) })
  expect(pc.sends).toEqual([])
  await $.session.receive({ origin: PEER, text: sealed(made, 'board-1', { op: 'watch' }) })
  expect(pc.sends.map(item => unsealed(item.text, made)?.instruction.op)).toEqual(['state'])
})

test('a session that loses the race to create the file takes the winner\'s secret', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  // Another session writes the file between this one's look and its write.
  pc.it.secretRace = OTHER
  await $.session.start(START)
  await clock.settle()
  expect(pc.files.get(FILE)).toBe(OTHER)
  await $.session.receive({ origin: PEER, text: sealed(OTHER, 'board-1', { op: 'watch' }) })
  expect(pc.sends.map(item => unsealed(item.text, OTHER)?.instruction.op)).toEqual(['state'])
})

test('an existing secret is kept as it is', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, { secret: OTHER })
  await $.session.start(START)
  await clock.settle()
  expect(pc.files.get(FILE)).toBe(OTHER)
})

test('a replaced secret is picked up when a message signed with it arrives, looking at the file at most every few seconds', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, { secret: 'the-first-secret' })
  const looks = () => pc.reads.filter(item => item.path === FILE).length
  await $.session.start(START)
  await clock.settle()
  expect(looks()).toBe(1)
  // A flood signed with a secret that is in no file costs one look, not one per message.
  await clock.advance(6000)
  for (let i = 0; i < 5; i++) await $.session.receive({ origin: PEER, text: sealed('a-guess', 'board-1', { op: 'watch' }, clock.now()) })
  expect(looks()).toBe(2)
  expect(pc.sends).toEqual([])

  // The secret is replaced for every session. The board, which already has it, repeats its watch.
  pc.files.set(FILE, OTHER)
  await $.session.receive({ origin: PEER, text: sealed(OTHER, 'board-1', { op: 'watch' }, clock.now()) })
  // Too soon after the last look: refused this once.
  expect(pc.sends).toEqual([])
  await clock.advance(6000)
  await $.session.receive({ origin: PEER, text: sealed(OTHER, 'board-1', { op: 'watch' }, clock.now()) })
  // That one message was judged again with the new secret, and answered with it.
  expect(pc.sends.map(item => unsealed(item.text, OTHER)?.instruction.op)).toEqual(['state'])
  // The first secret is worth nothing from now on.
  await $.session.receive({ origin: PEER, text: sealed('the-first-secret', 'board-1', { op: 'unwatch' }, clock.now()) })
  await clock.advance(6000)
  await $.session.receive({ origin: PEER, text: sealed(OTHER, 'board-1', { op: 'watch' }, clock.now()) })
  expect(pc.sends.length).toBe(2)
})

test('a sender reads a replaced secret before it signs', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, { secret: 'the-first-secret' })
  await $.session.start(START)
  await clock.settle()
  await $.session.receive({ origin: PEER, text: sealed('the-first-secret', 'board-1', { op: 'watch' }, clock.now()) })
  expect(pc.sends.map(item => unsealed(item.text, 'the-first-secret')?.instruction.op)).toEqual(['state'])
  pc.files.set(FILE, OTHER)
  await clock.advance(6000)
  // Still watched (a watch lasts 30 seconds): its next report is signed with the new secret.
  const pending = $.tool.check({ tool: 'Bash', tool_use_id: 'call-1', input: { command: 'make' } } as never)
  await clock.advance(500)
  expect(unsealed(pc.sends.at(-1)?.text ?? '', OTHER)?.instruction).toMatchObject({ op: 'state', held: { id: 'call-1' } })
  await $.session.receive({ origin: PEER, text: sealed(OTHER, 'board-1', { op: 'answer', id: 'call-1', value: 'deny' }, clock.now()) })
  await clock.advance(500)
  expect(await pending).toMatchObject({ decision: 'deny' })
})
