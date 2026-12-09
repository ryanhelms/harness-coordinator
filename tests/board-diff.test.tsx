import { expect, mock, test } from 'claude-code/testing'

import { diffOf, parseTail } from '../lib/transcript'
import { PANE, RUN, START } from './support/constants'
import { machine, transcriptOf, type Agent } from './support/machine'

// The Transcript tab shows what an Edit or Write call changes: removed lines with `-`, added
// lines with `+`, so it reads without colour. Names, folders and records are synthetic.

test('diffOf: an Edit, a MultiEdit and a Write; any other call has none', () => {
  expect(diffOf('Edit', { file_path: '/work/app/a.ts', old_string: 'one\ntwo', new_string: 'uno' })).toEqual({ removed: ['one', 'two'], added: ['uno'], more: 0 })
  expect(diffOf('MultiEdit', { file_path: 'a', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] })).toEqual({ removed: ['a', 'c'], added: ['b', 'd'], more: 0 })
  expect(diffOf('Write', { file_path: 'a', content: 'x\ny\n' })).toEqual({ removed: [], added: ['x', 'y'], more: 0 })
  expect(diffOf('Bash', { command: 'make' })).toBeUndefined()
  expect(diffOf('Edit', { file_path: 'a' })).toBeUndefined()
})

test('diffOf: at most eight lines, shared between the two sides, and the rest counted', () => {
  const many = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n')
  const big = diffOf('Edit', { old_string: many, new_string: many })
  expect(big?.removed.length).toBe(4)
  expect(big?.added.length).toBe(4)
  expect(big?.more).toBe(32)
  // A Write has nothing removed: all eight rows go to what it adds.
  const write = diffOf('Write', { content: many })
  expect(write?.added.length).toBe(8)
  expect(write?.more).toBe(12)
  // A long line is cut.
  const long = diffOf('Write', { content: 'a'.repeat(500) })
  expect(long?.added[0]?.length).toBe(200)
})

test('a transcript record of an Edit call carries its change', () => {
  const record = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: '/work/app/a.ts', old_string: 'old', new_string: 'new' } }] } })
  expect(parseTail(record, true)).toEqual([{ who: 'tool', text: 'Edit /work/app/a.ts', diff: { removed: ['old'], added: ['new'], more: 0 } }])
})

const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'editor', status: 'working', startedAt: 2 },
]

test('the Transcript tab shows the lines an Edit call removes and adds', async ($, on) => {
  const clock = mock.clock(on)
  const transcript = [
    JSON.stringify({ type: 'user', message: { content: 'rename it' } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: '/work/app/a.ts', old_string: 'const before = 1', new_string: 'const after = 1' } }] } }),
  ].join('\n')
  machine(on, { agents: AGENTS, files: [[transcriptOf('/work/app', 's-2'), transcript]] })
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'editor' })
  await clock.settle()
  let ui = await $.ui.mount(PANE)
  await ui.press({ key: 'tab-press:transcript' })
  await clock.settle()
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /Edit \/work/ }))?.text).toBe('tool  Edit /work/app/a.ts')
  expect((await ui.find({ type: 'Text', text: /before/ }))?.text).toBe('      - const before = 1')
  expect((await ui.find({ type: 'Text', text: /after/ }))?.text).toBe('      + const after = 1')
  await ui.unmount()
})
