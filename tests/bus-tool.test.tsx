import { expect, mock, test } from 'claude-code/testing'

import { PLUGIN, START, STATE } from './support/constants'
import { machine, presence, type Agent, type On } from './support/machine'

// The dispatch tool: only a session that coordinates a scope is offered it, and a call of it is
// drawn as a brief. Names and folders are synthetic.

const TOOL = 'mcp__harness-coordinator__dispatch'

const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'lead', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'lane-b', status: 'idle', startedAt: 2 },
  { pid: 300, cwd: '/work/app', sessionId: 's-3', name: 'lane-c', status: 'working', startedAt: 3 },
]

// No scope elects a coordinator by itself: a session coordinates only while a lease says so.
const bench = (on: On) => machine(on, { agents: AGENTS, repoConfig: { coordination: { mode: 'off' } }, hasBus: true, files: [presence('s-2', 'lane-b')] })

const MINE = `${STATE}/registry/mine.json`
const leases = (files: Map<string, string>) => [...files.keys()].filter(path => path.startsWith(`${STATE}/registry/`))

test('the tool is registered when the session becomes a coordinator, and again only after it stopped being one', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  // What the session's start registered, if anything: only what comes after is counted.
  const before = pc.tools.length

  // Not a coordinator: rounds and looks at the inbox pass, and nothing is registered.
  await clock.advance(120_000)
  expect(pc.tools.length).toBe(before)

  // It takes its scope's lease. The next round offers its model the tool, once.
  const scope = pc.snapshot()?.sessions.find(member => member.key === 'claude:self-id')?.scope
  expect(scope).toBeDefined()
  const lease = JSON.stringify({ scope, key: 'claude:self-id', name: 'lead', pid: 100, startedAt: 1, heartbeat: 0 })
  pc.files.set(MINE, lease)
  await clock.advance(60_000)
  expect(pc.tools.slice(before)).toEqual(['dispatch'])
  await clock.advance(120_000)
  expect(pc.tools.slice(before)).toEqual(['dispatch'])

  // The lease goes: the tool is taken away. Taking the role back registers it anew, which
  // happens only when the first registration was given up.
  for (const path of leases(pc.files)) pc.files.delete(path)
  await clock.advance(60_000)
  expect(pc.tools.slice(before)).toEqual(['dispatch'])
  pc.files.set(MINE, lease)
  await clock.advance(60_000)
  expect(pc.tools.slice(before)).toEqual(['dispatch', 'dispatch'])
})

test('a tool left on a session that is no coordinator is taken off, once', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  // The session's tool list holds the tool from an earlier registration.
  pc.it.toolList = [TOOL]
  await $.session.start(START)
  // What the start itself registered, if anything, before the first round has run.
  const before = pc.tools.length
  await clock.settle()
  await clock.advance(120_000)
  // Registered under the same name once more, to get the handle that removes it; then left alone.
  expect(pc.tools.slice(before)).toEqual(['dispatch'])
  const after = pc.tools.length
  await clock.advance(300_000)
  expect(pc.tools.length).toBe(after)
})

test('a call that is not from a coordinator is still refused by the tool itself', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  const said = await $.tool.run({ tool: TOOL, to: 'lane-b', subject: 's', text: 't' } as never)
  expect(JSON.stringify(said)).toContain('Only the coordinator of a scope may send a brief')
  expect(pc.busSends()).toEqual([])
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`a call of the tool is drawn as a brief on ${surface}: target and subject, the first lines dimmed, the outcome coloured`, async ($, on) => {
    const clock = mock.clock(on)
    bench(on)
    await $.session.start({ ...START, surface })
    await clock.settle()
    const input = { to: 'lane-b', subject: 'fix the build', text: 'It fails on step two.\n\nLook at the log.\nThen run it again.\nThen tell me.\nLast line.' }
    const row = { plugin: PLUGIN, component: 'ToolUse', requestId: 'call-1', surface, props: { tool_use_id: 'call-1', tool: TOOL, input, isRunning: false, isErrored: false, isInterrupted: false } } as const

    let ui = await $.ui.mount(row as never)
    expect((await ui.find({ type: 'Text', text: /Brief to/ }))?.text).toBe('Brief to lane-b · fix the build')
    const first = await ui.find({ type: 'Text', text: /step two/ })
    expect(first?.props?.dimColor).toBe(true)
    // Three lines of the text, then a mark that there is more.
    expect(await ui.find({ type: 'Text', text: /Then run it again/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Then tell me/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^…$/ })).toBeDefined()
    await ui.unmount()

    const result = (output: string) => ({ plugin: PLUGIN, component: 'ToolResult', requestId: 'call-1', surface, props: { tool_use_id: 'call-1', tool: TOOL, output, isErrored: false } }) as never
    ui = await $.ui.mount(result('Sent to lane-b over the bus. It is asked to acknowledge.'))
    const sent = await ui.find({ type: 'Text', text: /sent/ })
    expect(sent?.text).toBe('sent, asked to acknowledge')
    expect(sent?.props?.color).toBe('#009E73')
    await ui.unmount()

    ui = await $.ui.mount(result('Not sent: lane-b is not on the bus: it does not run this plugin, or runs an older version.'))
    const refused = await ui.find({ type: 'Text', text: /not sent/ })
    expect(refused?.text).toBe('not sent: lane-b is not on the bus: it does not run this plugin, or runs an older version.')
    expect(refused?.props?.color).toBe('#E69F00')
    await ui.unmount()
  })
}
