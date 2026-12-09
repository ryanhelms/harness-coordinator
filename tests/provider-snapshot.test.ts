import { expect, test } from 'claude-code/testing'

import type { AgentSession } from '../lib/discover'
import { advance, carryOver, emptyScanMemory } from '../lib/state'

// The model read from a process's arguments reaches the snapshot, and a session carried over a
// failed scan keeps its model and its background mark. Synthetic names and folders only.

const CODEX: AgentSession = {
  key: 'codex:300', kind: 'codex', name: 'codex', cwd: '/work/app', pid: 300, startedAt: 1, state: 'working',
  source: 'process', model: 'gpt-5-codex', effort: 'high',
}
const NIGHT: AgentSession = {
  key: 'claude:bg-1', kind: 'claude', name: 'night-run', cwd: '/work/app', pid: 10, startedAt: 2, state: 'idle',
  source: 'claude-agents', background: true, bgId: 'a1b2c3d4',
}

test('the model and effort of a process agent reach the snapshot', () => {
  const snapshot = advance(undefined, [{ session: CODEX }], 'claude:self', 1000)
  expect(snapshot.sessions[0]).toMatchObject({ model: 'gpt-5-codex', effort: 'high' })
})

test('a session carried over a failed scan keeps its model and its background mark', () => {
  const previous = advance(undefined, [{ session: CODEX }, { session: NIGHT }], 'claude:self', 1000)
  const kept = carryOver(previous, [], { claude: true, processes: true, tmux: true }, emptyScanMemory())
  const again = advance(previous, kept.found, 'claude:self', 2000)
  expect(again.sessions.find(member => member.key === 'codex:300')).toMatchObject({ model: 'gpt-5-codex', effort: 'high' })
  expect(again.sessions.find(member => member.key === 'claude:bg-1')).toMatchObject({ background: true, bgId: 'a1b2c3d4' })
})
