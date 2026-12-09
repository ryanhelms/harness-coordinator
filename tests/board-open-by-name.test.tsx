import { expect, mock, test } from 'claude-code/testing'

import { PANE, RUN, START } from './support/constants'
import { machine, type Agent } from './support/machine'

// `/agent-board <name>` shows the session of that name. A name that is also the start of another
// (`worker-b`, `worker-bg`) still finds its own session. Synthetic names and folders only.

const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'idle', startedAt: 2 },
  { pid: 300, cwd: '/work/app', sessionId: 's-3', name: 'worker-bg', status: 'idle', startedAt: 3 },
]

test('the exact name wins over a longer name that starts with it', async ($, on) => {
  const clock = mock.clock(on)
  machine(on, { agents: AGENTS })
  await $.session.start(START)
  await clock.settle()
  const result = await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
  await clock.settle()
  expect((result as { text: string }).text).toBe('Agent board opened.')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // The shown session's tabs line ends with its name, and offers to hide it.
  expect(await ui.find({ type: 'Button', key: 'hide' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /worker-b$/ })).toBeDefined()
  await ui.unmount()
})

test('a part of several names opens the board and says to pick one; an unknown name says so', async ($, on) => {
  const clock = mock.clock(on)
  machine(on, { agents: AGENTS })
  await $.session.start(START)
  await clock.settle()
  const several = await $.command.run({ ...RUN, command: 'agent-board', args: 'worker' })
  expect((several as { text: string }).text).toBe('Agent board opened. 2 sessions match "worker": pick one on the board.')
  const none = await $.command.run({ ...RUN, command: 'agent-board', args: 'nobody' })
  expect((none as { text: string }).text).toBe('Agent board opened. No session is named "nobody".')
})
