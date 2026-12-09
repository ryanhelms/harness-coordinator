import { expect, test } from 'claude-code/testing'

import { backgroundOf, formatSessions, parseClaudeAgents } from '../lib/discover'
import { SNAPSHOT_SCHEMA, advance, parseSnapshot } from '../lib/state'
import { cleanMember } from '../lib/validate'

// Sessions started with `claude --bg`: marked as running in the background, with the short id
// `claude logs <id>` and `claude attach <id>` take. `claude agents --json` reports them as
// `kind: "background"` with an `id`. Synthetic names and folders only.

const LINE = JSON.stringify([
  { pid: 10, sessionId: 'bg-1', name: 'night-run', cwd: '/work/app', status: 'busy', startedAt: 5, kind: 'background', id: 'a1b2c3d4', state: 'working' },
  { pid: 11, sessionId: 'fg-1', name: 'at-desk', cwd: '/work/app', status: 'idle', startedAt: 6, kind: 'interactive' },
  { pid: 12, sessionId: 'bg-2', name: 'other-run', cwd: '/work/app', status: 'idle', background: true, id: 'bad id; rm -rf /' },
])

test('a background session is marked, and its id kept only when it is safe on a command line', async () => {
  const [night, desk, other] = parseClaudeAgents(LINE)
  expect(night).toMatchObject({ key: 'claude:bg-1', kind: 'claude', background: true, bgId: 'a1b2c3d4' })
  expect(desk?.background).toBeUndefined()
  expect(desk?.bgId).toBeUndefined()
  expect(other?.background).toBe(true)
  expect(other?.bgId).toBeUndefined()
  // The program stays `claude`: `kind` in a row says how it runs, not what it is.
  expect([night, desk, other].map(session => session?.kind)).toEqual(['claude', 'claude', 'claude'])
})

test('other spellings, and values that are not trusted', async () => {
  expect(backgroundOf({ kind: 'background' })).toEqual({ background: true })
  expect(backgroundOf({ isBackground: true, id: 'x-1' })).toEqual({ background: true, bgId: 'x-1' })
  expect(backgroundOf({ background: 'yes', kind: 3 })).toEqual({})
  // An id only for a background session, and only letters, digits, - and _.
  expect(backgroundOf({ kind: 'interactive', id: 'x-1' })).toEqual({})
  expect(backgroundOf({ kind: 'background', id: 'a\nb' })).toEqual({ background: true })
  expect(backgroundOf({ kind: 'background', id: 'x'.repeat(65) })).toEqual({ background: true })
})

test('the marks reach the snapshot, survive a read, and show in the list', async () => {
  const sessions = parseClaudeAgents(LINE)
  const snapshot = advance(undefined, sessions.map(session => ({ session })), 'claude:fg-1', 1000)
  expect(snapshot.schema).toBe(SNAPSHOT_SCHEMA)
  // 7 added the marks; 8 (spawn part) the started coordinators.
  expect(SNAPSHOT_SCHEMA).toBe(8)
  expect(snapshot.sessions[0]).toMatchObject({ background: true, bgId: 'a1b2c3d4' })
  expect('background' in (snapshot.sessions[1] ?? {})).toBe(false)
  const read = parseSnapshot(JSON.stringify(snapshot))
  expect(read?.sessions[0]).toMatchObject({ background: true, bgId: 'a1b2c3d4' })
  // A file is checked field by field.
  expect(cleanMember({ key: 'claude:x', background: 'true', bgId: 'no pe' })).not.toHaveProperty('background')
  expect(cleanMember({ key: 'claude:x', background: 'true', bgId: 'no pe' })).not.toHaveProperty('bgId')
  expect(formatSessions(sessions)).toContain('night-run (background)')
  expect(formatSessions(sessions)).not.toContain('at-desk (background)')
})
