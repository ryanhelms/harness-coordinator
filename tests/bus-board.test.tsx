import { expect, mock, test } from 'claude-code/testing'

import { PANE, RUN, SPI_HOME, START, STATE } from './support/constants'
import { machine, presence, type Agent, type On } from './support/machine'

// Briefs over the bus, end to end against the pretend machine and its pretend
// agent-bus: the bell, the dispatch tool with its rule and its confirmation,
// and the brief box on the board. Names and folders are synthetic.

const TOOL = 'mcp__harness-coordinator__dispatch'

const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'lead', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'lane-b', status: 'idle', startedAt: 2 },
  { pid: 300, cwd: '/work/app', sessionId: 's-3', name: 'lane-c', status: 'working', startedAt: 3 },
  { pid: 400, cwd: '/work/other', sessionId: 's-4', name: 'elsewhere', status: 'idle', startedAt: 4 },
]

/**
 * `config`: the repo file. `hasBus`: whether agent-bus is installed. `own`: the person's own config,
 * the only file that may name the bus command or turn a confirmation off.
 */
const bench = (on: On, config: Record<string, unknown>, hasBus = true, own: Record<string, unknown> = {}) =>
  machine(on, {
    agents: AGENTS,
    repoConfig: config,
    ownConfig: own,
    hasBus,
    // The person says yes to a confirmation, until a test says otherwise.
    answer: 'Send',
    // The two lanes run the plugin, so they are on the bus; the session elsewhere too.
    files: [presence('s-2', 'lane-b'), presence('s-3', 'lane-c'), presence('s-4', 'elsewhere')],
  })

const AUTO = { coordination: { mode: 'auto' } }

test('the bell: a new message via CloudEvents or inbox wakes the session once, without its text', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, AUTO)
  await $.session.start(START)
  await clock.settle()
  // This session took a bus name, recorded it, and registered its message.received subscription.
  expect(JSON.parse(pc.files.get(`${STATE}/presence/claude-self-id.json`) ?? '{}').busId).toBe('lead')
  expect(pc.files.has(`${SPI_HOME}/contracts/agent-messaging@1/subscriptions/harness-coordinator.json`)).toBe(true)

  await clock.advance(15_000)
  expect(pc.prompts).toEqual([])

  pc.it.inbox = [{ id: 'aaaaaaaa-1', from: 'lane-b', marker: 'QUESTION', subject: 'which branch', body: 'PRIVATE TEXT', handled: false }]
  await clock.advance(15_000)
  expect(pc.prompts.length).toBe(1)
  expect(pc.prompts[0]?.text).toContain('messaging (mock-messaging): 1 new message for lead.')
  expect(pc.prompts[0]?.text).toContain('- lane-b: QUESTION which branch (id aaaaaaaa)')
  expect(pc.prompts[0]?.text).toContain('via agent-messaging@1 (mock-messaging)')
  expect(pc.prompts[0]?.text).not.toContain('PRIVATE TEXT')
  expect(pc.busCalls.at(-1)?.[1]).toBe('inbox')

  // Still unhandled at the next look: no second wake.
  await clock.advance(15_000)
  expect(pc.prompts.length).toBe(1)
})

test('the dispatch tool: the rule, the confirmation, the send and its log', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, AUTO)
  await $.session.start(START)
  await clock.settle()
  // A coordinator is offered the tool, once.
  expect(pc.tools).toEqual(['dispatch'])
  const call = (to: string) => $.tool.run({ tool: TOOL, to, subject: 'fix the build', text: 'It fails on step two.' } as never)

  // To its own lane: the person is asked, then it goes over agent-messaging@1 SPI.
  const sent = await call('lane-b')
  expect(pc.asks.length).toBe(1)
  expect(pc.asks[0]).toContain('Send this brief to lane-b?')
  expect(pc.busSends().length).toBe(1)
  expect(pc.busSends()[0]?.params).toMatchObject({ to: 'lane-b', body: '[HANDOFF] fix the build\n\nIt fails on step two.' })
  expect(JSON.stringify(sent)).toContain('Sent to lane-b via mock-messaging')
  const log = [...pc.files].filter(([path]) => path.startsWith(`${STATE}/sends/`))
  expect(log.length).toBe(1)
  expect(JSON.parse(log[0]?.[1] ?? '{}')).toMatchObject({ from: 'lead', to: 'lane-b', toKey: 'claude:s-2', marker: 'HANDOFF', subject: 'fix the build' })

  // The person says no: nothing is sent.
  pc.it.answer = 'Do not send'
  expect(JSON.stringify(await call('lane-c'))).toContain('the person did not confirm')
  expect(pc.busSends().length).toBe(1)

  // A session of another scope: refused before the person is asked.
  pc.it.answer = 'Send'
  expect(JSON.stringify(await call('elsewhere'))).toContain('not a lane of this session')
  expect(pc.asks.length).toBe(2)
  expect(pc.busSends().length).toBe(1)
})

test('a person whose own config turns the confirmation off sends without asking', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, { coordination: { mode: 'auto' } }, true, { coordination: { confirmDispatch: false } })
  await $.session.start(START)
  await clock.settle()
  await $.tool.run({ tool: TOOL, to: 'lane-b', subject: 's', text: 't' } as never)
  expect(pc.asks).toEqual([])
  expect(pc.busSends().length).toBe(1)
})

test('a session that is not a coordinator cannot send a brief', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, { coordination: { mode: 'off' } })
  await $.session.start(START)
  await clock.settle()
  const said = await $.tool.run({ tool: TOOL, to: 'lane-b', subject: 's', text: 't' } as never)
  expect(JSON.stringify(said)).toContain('Only the coordinator of a scope may send a brief')
  expect(pc.asks).toEqual([])
  expect(pc.busSends()).toEqual([])
})

test('the board: a coordinator briefs a lane from the brief box, and the Messages tab lists it', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, AUTO)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'lane-b' })
  await clock.settle()
  let ui = await $.ui.mount(PANE)
  // The scope's coordinator is the panel's first line.
  expect((await ui.find({ type: 'Button', key: 'coordinator' }))?.text).toContain('◉ lead coordinator of app')
  await ui.press({ key: 'key:b' })
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  await ui.input({ key: 'brief', text: 'fix the build\nIt fails on step two.' })
  await clock.settle()
  // The person wrote it and pressed Send: that is the confirmation.
  expect(pc.asks).toEqual([])
  expect(pc.busSends().length).toBe(1)
  expect(pc.busSends()[0]?.params).toMatchObject({ to: 'lane-b', body: '[HANDOFF] fix the build\n\nfix the build\nIt fails on step two.' })
  expect(pc.toasts.at(-1)).toContain('Sent to lane-b')
  await ui.unmount()

  ui = await $.ui.mount(PANE)
  await ui.press({ key: 'tab-press:messages' })
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /On the bus/ }))?.text).toBe('On the bus as lane-b.')
  expect((await ui.find({ type: 'Text', text: /HANDOFF/ }))?.text).toContain('HANDOFF fix the build')
  await ui.unmount()
})

test('without an agent-messaging@1 provider the bus is off (fail-open): no tool, no bell, and the board says so', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, AUTO, false)
  await $.session.start(START)
  await clock.settle()
  await clock.advance(60_000)
  expect(pc.tools).toEqual([])
  expect(pc.busCalls).toEqual([])
  expect(pc.prompts).toEqual([])
  await $.command.run({ ...RUN, command: 'agent-board', args: 'lane-b' })
  await clock.settle()
  let ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Button', key: 'key:b' })).toBeUndefined()
  await ui.press({ key: 'tab-press:messages' })
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /No agent-messaging@1 provider/ }))?.text).toContain('cannot send each other')
  expect(await ui.find({ type: 'Text', text: /briefs\./ })).toBeDefined()
  await ui.unmount()
})

test('a repo file can neither name the bus command nor turn the confirmation off', async ($, on) => {
  const clock = mock.clock(on)
  // No config of the person's own: everything below comes from the repository.
  const pc = bench(on, { coordination: { mode: 'auto', confirmDispatch: false }, bus: { command: ['evil'] } }, false)
  await $.session.start(START)
  await clock.settle()
  expect(pc.calls.length).toBeGreaterThan(0)
  expect(pc.calls.some(argv => argv[0] === 'evil')).toBe(false)
  // The repo file's `confirmDispatch: false` is not believed either: the scope still asks.
  const written = JSON.parse(pc.files.get(`${STATE}/snapshot.json`) ?? '{}') as { scopes?: { policy: { confirmDispatch?: boolean } }[] }
  expect(written.scopes?.length).toBeGreaterThan(0)
  expect(written.scopes?.every(scope => scope.policy.confirmDispatch !== false)).toBe(true)
})
