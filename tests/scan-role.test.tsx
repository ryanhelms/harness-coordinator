import { describe, expect, mock, test } from 'claude-code/testing'

import { ROLE_NOTE_MAX, roleNote } from '../lib/bus'
import { DEFAULT_POLICY, type Lease, type Member, type Snapshot } from '../lib/model'
import { START, STATE, TEAM } from './support/constants'
import { machine } from './support/machine'

// What the model is told of its role: a coordinator learns its scope, its lanes and how to brief
// them; a lane learns who coordinates it. In the system prompt at the start of a thread, and beside
// the next prompt when the role changes. Synthetic names and folders only.

const SECTIONS = { sections: [{ id: 'intro', text: 'the engine\'s own', scope: 'shared' as const }] }
/** A prompt the person typed at the prompt box. */
const typed = (text: string) => ({ text, wait: false, origin: { kind: 'composer' as const } })
const ASKED = { model: 'test-model', promptModel: 'test-model', surfaces: ['terminal' as const], tools: [], outputStyle: null, traits: [] }

test('a coordinator\'s system prompt names its scope and lanes; a change rides beside the next prompt', async ($, on) => {
  const clock = mock.clock(on)
  const agents = TEAM.map(agent => ({ ...agent }))
  const pc = machine(on, { agents, repoConfig: { coordinator: ['^this-one$'] } })
  on('prompt.compose', () => SECTIONS)
  await $.session.start(START)
  await clock.settle()

  const composed = await $.prompt.compose(ASKED)
  expect(composed.sections.map(section => section.id)).toEqual(['intro', 'harness-coordinator:role'])
  const note = composed.sections[1]
  expect(note?.scope).toBe('session')
  expect(note?.text).toBe(
    'harness-coordinator: this session coordinates the scope "app". Its lanes: worker-b, worker-c. To brief a lane, use the dispatch tool. Put one subject in each brief. The person confirms each brief before it is sent.',
  )

  // Nothing changed: the prompt goes as typed.
  await $.prompt.submit(typed('hello'))
  expect(pc.contexts).toEqual([])

  // A new lane joins: the next prompt carries the new note, once.
  agents.push({ pid: 400, cwd: '/work/app', sessionId: 's-4', name: 'worker-d', status: 'idle', startedAt: 4 })
  await clock.advance(30_000)
  // A slash command is not a prompt the model reads: the note waits for one that is.
  await $.prompt.submit({ ...typed('/agent-board'), command: { name: 'agent-board', args: '' } })
  expect(pc.contexts).toEqual([])
  await $.prompt.submit(typed('next'))
  await $.prompt.submit(typed('and again'))
  expect(pc.contexts).toHaveLength(1)
  expect(pc.contexts[0]?.[0]).toContain('Its lanes: worker-b, worker-c, worker-d.')
  // The prompt itself is untouched.
  expect(pc.prompts.map(prompt => prompt.text)).toEqual(['hello', '/agent-board', 'next', 'and again'])
})

test('a session with no role adds nothing; when it becomes a lane, the next prompt says who coordinates it', async ($, on) => {
  const clock = mock.clock(on)
  const pc = machine(on, { agents: TEAM, repoConfig: { coordination: { mode: 'off' } } })
  on('prompt.compose', () => SECTIONS)
  await $.session.start(START)
  await clock.settle()
  expect((await $.prompt.compose(ASKED)).sections.map(section => section.id)).toEqual(['intro'])

  const held: Lease = { scope: 'folder:/work/app', key: 'claude:s-3', name: 'worker-c', pid: 300, startedAt: 3, heartbeat: 0 }
  pc.files.set(`${STATE}/registry/held.json`, JSON.stringify(held))
  await clock.advance(30_000)
  await $.prompt.submit(typed('hello'))
  expect(pc.contexts).toEqual([['harness-coordinator: this session is a lane in the scope "app". worker-c coordinates it.']])

  // The lease goes: the model is told the role has ended.
  pc.files.delete(`${STATE}/registry/held.json`)
  await clock.advance(30_000)
  await $.prompt.submit(typed('later'))
  expect(pc.contexts[1]?.[0]).toContain('no longer coordinates a scope')
})

test('a teammate\'s or a measuring render of the prompt gets no note', async ($, on) => {
  const clock = mock.clock(on)
  machine(on, { agents: TEAM, repoConfig: { coordinator: ['^this-one$'] } })
  on('prompt.compose', () => SECTIONS)
  await $.session.start(START)
  await clock.settle()
  for (const trait of ['teammate', 'analysis', 'bare'] as const) {
    expect((await $.prompt.compose({ ...ASKED, traits: [trait] })).sections.map(section => section.id)).toEqual(['intro'])
  }
})

describe('the note itself', () => {
  const scope = { id: 'folder:/work/app', name: 'app', root: '/work/app', via: 'folder', policy: DEFAULT_POLICY, declared: ['^lead$'] }
  const member = (key: string, name: string, more: Partial<Member> = {}): Member => ({
    key,
    kind: 'claude',
    name,
    cwd: '/work/app',
    pid: 1,
    startedAt: 1,
    state: 'idle',
    since: 0,
    trail: '',
    same: 0,
    scope: scope.id,
    ...more,
  })
  const snap = (sessions: Member[], policy = DEFAULT_POLICY): Snapshot => ({ version: 1, at: 0, by: 'claude:lead', sessions, scopes: [{ ...scope, policy }] })

  test('a scope that sends without asking says so; no lanes yet says so', async () => {
    const lone = roleNote(snap([member('claude:lead', 'lead')]), [], 'claude:lead')
    expect(lone).toContain('It has no lanes yet.')
    const relaxed = roleNote(snap([member('claude:lead', 'lead'), member('claude:b', 'b')], { ...DEFAULT_POLICY, confirmDispatch: false }), [], 'claude:lead')
    expect(relaxed).toContain('Briefs to this scope are sent without asking the person.')
    expect(relaxed).not.toContain('confirms')
  })

  test('display names are used; a session\'s detail and odd characters never are; the note stays under its limit', async () => {
    const sessions = [
      member('claude:lead', 'lead'),
      member('claude:b', 'worker', { display: 'worker#2', detail: 'secret screen words' }),
      member('claude:c', 'odd\u0007"name"\nhere'),
      ...Array.from({ length: 300 }, (_, index) => member(`claude:x${index}`, `lane-with-a-long-name-${index}`)),
    ]
    const note = roleNote(snap(sessions), [], 'claude:lead')
    expect(note.length).toBeLessThanOrEqual(ROLE_NOTE_MAX)
    expect(note).toContain('worker#2')
    expect(note).not.toContain('secret screen words')
    expect(note).toContain('odd name here')
    expect(note).toMatch(/, and \d+ more\. To brief a lane, use the dispatch tool\./)
    expect(note.endsWith('The person confirms each brief before it is sent.')).toBe(true)
  })

  test('a free session, an unknown one and no snapshot give nothing', async () => {
    const free: Snapshot = { ...snap([member('claude:a', 'a')]), scopes: [{ ...scope, declared: [] }] }
    expect(roleNote(free, [], 'claude:a')).toBe('')
    expect(roleNote(free, [], undefined)).toBe('')
    expect(roleNote({} as Snapshot, [], 'claude:a')).toBe('')
  })
})
