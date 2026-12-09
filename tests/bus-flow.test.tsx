import { expect, mock, test } from 'claude-code/testing'

import { PANE, RUN, START, STATE } from './support/constants'
import { machine, presence, type Agent, type On } from './support/machine'

// The bus against the pretend machine: acknowledgements on the Messages tab, how often the inbox
// is looked at, the length a brief may have, and the send log's limit. Synthetic names and folders.

const TOOL = 'mcp__harness-coordinator__dispatch'

const agents = (status = 'idle'): Agent[] => [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'lead', status, startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'lane-b', status: 'idle', startedAt: 2 },
  { pid: 300, cwd: '/work/app', sessionId: 's-3', name: 'lane-c', status: 'working', startedAt: 3 },
]

const bench = (on: On, options: { status?: string; files?: [string, string][] } = {}) =>
  machine(on, {
    agents: agents(options.status),
    repoConfig: { coordination: { mode: 'auto' } },
    // Briefs go without a question: these tests are about what follows a send.
    ownConfig: { coordination: { confirmDispatch: false } },
    hasBus: true,
    files: [presence('s-2', 'lane-b'), presence('s-3', 'lane-c'), ...(options.files ?? [])],
  })

/** The inbox commands among everything agent-bus was asked. */
const looks = (pc: { busCalls: string[][] }) => pc.busCalls.filter(argv => argv[1] === 'inbox').length

const MINUTE = 60_000

test('the Messages tab says whether a brief was acknowledged: not yet, then the time; none after ten minutes', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  await $.tool.run({ tool: TOOL, to: 'lane-b', subject: 'fix the build', text: 'It fails on step two.' } as never)
  await $.tool.run({ tool: TOOL, to: 'lane-c', subject: 'update the notes', text: 'Section three.' } as never)
  expect(pc.busSends().length).toBe(2)

  const messages = async (session: string) => {
    await $.command.run({ ...RUN, command: 'agent-board', args: session })
    await clock.settle()
    let ui = await $.ui.mount(PANE)
    await ui.press({ key: 'tab-press:messages' })
    await ui.unmount()
    ui = await $.ui.mount(PANE)
    // The note alone, not the line it ends: it begins with the dot that sets it off.
    const line = await ui.find({ type: 'Text', text: /^ · (not acknowledged|acknowledged|no acknowledgement)/ })
    await ui.unmount()
    return line
  }
  expect((await messages('lane-b'))?.text).toMatch(/^ · not acknowledged yet \(\d+s\)$/)

  // lane-b acknowledges: agent-bus puts an ACK that names the brief in this session's inbox.
  // The pretend agent-bus prints `sent 1234 ...`, so the brief's id begins with 1234.
  pc.it.inboxNames = ['000000000001.json']
  pc.it.inbox = [{ id: 'ack-1', from: 'lane-b', marker: 'ACK', subject: 'fix the build', reply_to: '1234-aaaa', handled: false }]
  await clock.advance(15_000)
  const done = await messages('lane-b')
  expect(done?.text).toMatch(/^ · acknowledged \d\d:\d\d$/)
  expect(done?.props?.color).toBe('#009E73')

  // lane-c never does. After ten minutes its brief is marked, in amber.
  expect((await messages('lane-c'))?.text).toMatch(/^ · not acknowledged yet/)
  await clock.advance(10 * MINUTE)
  const late = await messages('lane-c')
  expect(late?.text).toBe(' · no acknowledgement')
  expect(late?.props?.color).toBe('#E69F00')
  // The acknowledged one stays acknowledged.
  expect((await messages('lane-b'))?.text).toMatch(/^ · acknowledged/)
})

test('an inbox folder that is there, or not there yet, is only listed: agent-bus is not run until something arrives', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  await clock.advance(5 * MINUTE)
  expect(looks(pc)).toBe(0)

  pc.it.inboxFolder = 'missing'
  await clock.advance(5 * MINUTE)
  expect(looks(pc)).toBe(0)

  pc.it.inboxFolder = 'there'
  pc.it.inboxNames = ['000000000001.json']
  pc.it.inbox = [{ id: 'aaaaaaaa-1', from: 'lane-b', marker: 'QUESTION', subject: 'which branch', handled: false }]
  await clock.advance(MINUTE)
  expect(looks(pc)).toBe(1)
  expect(pc.prompts.length).toBe(1)
})

test('an inbox folder that cannot be read: agent-bus is asked at each look, so the bell still rings', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, { status: 'working' })
  pc.it.inboxFolder = 'unreadable'
  await $.session.start(START)
  await clock.settle()
  await clock.advance(MINUTE)
  expect(looks(pc)).toBe(4)
  expect(pc.prompts).toEqual([])
  pc.it.inbox = [{ id: 'aaaaaaaa-1', from: 'lane-b', marker: 'QUESTION', subject: 'which branch', handled: false }]
  await clock.advance(MINUTE)
  expect(pc.prompts.length).toBe(1)
  expect(pc.prompts[0]?.text).toContain('- lane-b: QUESTION which branch')
})

test('an idle session with a quiet bus looks once a minute, and often again when a message arrives or it sends one', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  // An unreadable folder makes every look a command, which the machine records.
  pc.it.inboxFolder = 'unreadable'
  await $.session.start(START)
  await clock.settle()
  const during = async (ms: number) => {
    const before = looks(pc)
    await clock.advance(ms)
    return looks(pc) - before
  }
  // The first ten minutes: every 15 seconds.
  expect(await during(10 * MINUTE)).toBeGreaterThanOrEqual(39)
  // Then nothing has arrived for ten minutes and the session is idle: every minute.
  const slow = await during(10 * MINUTE)
  expect(slow).toBeGreaterThanOrEqual(9)
  expect(slow).toBeLessThanOrEqual(11)

  // A message arrives: seen at the next slow look, and the fast rate is back.
  pc.it.inbox = [{ id: 'aaaaaaaa-1', from: 'lane-b', marker: 'QUESTION', subject: 'which branch', handled: false }]
  await clock.advance(MINUTE)
  expect(pc.prompts.length).toBe(1)
  expect(await during(5 * MINUTE)).toBeGreaterThanOrEqual(19)

  // Quiet again for long enough: slow. Then this session sends a brief: fast at once.
  await clock.advance(10 * MINUTE)
  expect(await during(5 * MINUTE)).toBeLessThanOrEqual(6)
  await $.tool.run({ tool: TOOL, to: 'lane-b', subject: 's', text: 't' } as never)
  expect(await during(5 * MINUTE)).toBeGreaterThanOrEqual(19)
})

test('a session that is working keeps the fast rate however quiet the bus is', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, { status: 'working' })
  pc.it.inboxFolder = 'unreadable'
  await $.session.start(START)
  await clock.settle()
  await clock.advance(20 * MINUTE)
  const before = looks(pc)
  await clock.advance(10 * MINUTE)
  expect(looks(pc) - before).toBeGreaterThanOrEqual(39)
})

test('a brief longer than agent-bus carries is refused before agent-bus is run, with its size', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  const said = JSON.stringify(await $.tool.run({ tool: TOOL, to: 'lane-b', subject: 'long', text: 'a'.repeat(16385) } as never))
  expect(said).toContain('Not sent: the text is 16385 bytes and agent-bus carries at most 16384')
  expect(said).toContain('put the detail in a file')
  expect(pc.busSends()).toEqual([])
  expect(pc.asks).toEqual([])
  // One byte less goes.
  await $.tool.run({ tool: TOOL, to: 'lane-b', subject: 'long', text: 'a'.repeat(16384) } as never)
  expect(pc.busSends().length).toBe(1)
})

test('the send log keeps its newest 200 briefs: writing one removes the oldest beyond that', async ($, on) => {
  const clock = mock.clock(on)
  // 203 briefs logged long ago, and a file in the folder that is not a log entry.
  const old = Array.from({ length: 203 }, (_, index): [string, string] => [`${STATE}/sends/${index + 1}-lane-b.json`, '{}'])
  const pc = bench(on, { files: [...old, [`${STATE}/sends/notes.txt`, 'kept']] })
  await $.session.start(START)
  await clock.settle()
  await clock.advance(MINUTE)
  await $.tool.run({ tool: TOOL, to: 'lane-b', subject: 's', text: 't' } as never)
  const log = [...pc.files.keys()].filter(path => path.startsWith(`${STATE}/sends/`) && path.endsWith('.json'))
  expect(log.length).toBe(200)
  // The four oldest went; the new one and the stranger stayed.
  for (const index of [1, 2, 3, 4]) expect(pc.files.has(`${STATE}/sends/${index}-lane-b.json`)).toBe(false)
  expect(pc.files.has(`${STATE}/sends/5-lane-b.json`)).toBe(true)
  expect(log.some(path => !/\/\d{1,3}-lane-b\.json$/.test(path))).toBe(true)
  expect(pc.files.get(`${STATE}/sends/notes.txt`)).toBe('kept')
})
