import { expect, mock, test } from 'claude-code/testing'

import { displayWidth } from '../lib/layout'
import { PROVIDER_LOOK } from '../lib/provider'
import { HEADER_PANE } from '../lib/features'
import { BAND, PANE, RUN, START, STATE } from './support/constants'
import { machine, type Agent, type Engine, type On } from './support/machine'

// The provider's mark at the left of each session row, and the model and
// effort at its right, on both surfaces. Names and folders are synthetic.

const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'waiting', startedAt: 2 },
  { pid: 300, cwd: '/work/app', sessionId: 's-3', name: 'worker-c', status: 'working', startedAt: 3 },
]
// worker-b runs this plugin and says which model its turns use; worker-c says nothing.
const PRESENCE: [string, string][] = [
  [`${STATE}/presence/claude-s-2.json`, JSON.stringify({ key: 'claude:s-2', busId: 'worker-b', at: 0, hands: true, model: 'opus 5.5', effort: 'high' })],
  [`${STATE}/presence/claude-s-3.json`, JSON.stringify({ key: 'claude:s-3', busId: 'worker-c', at: 0, hands: true })],
]
// A codex agent and an aider agent in tmux, next to the Claude sessions.
const PS = '100 1 claude\n200 1 claude\n300 1 claude\n90 1 -zsh\n400 90 codex --model gpt-5-codex\n91 1 -zsh\n500 91 aider'
const PANES = 'gamma\t1\t%3\t90\t0\t/work/app\ndelta\t1\t%4\t91\t0\t/work/app'

async function board($: Engine, on: On, files: [string, string][] = PRESENCE) {
  const clock = mock.clock(on)
  const pc = machine(on, { agents: AGENTS.map(agent => ({ ...agent })), files, ps: PS, panes: PANES })
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-c' })
  await clock.settle()
  return { clock, pc }
}

/** A row's text after the cursor and the tree's guide. */
const afterGuide = (text: string) => text.slice(2).replace(/^[│├└─ ]+/, '')

const mountAt = ($: Engine, surface: 'terminal' | 'desktop', columns = 120) =>
  $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns: columns, scroll: { offset: 0, bodyRows: 40 } } })

for (const surface of ['terminal', 'desktop'] as const) {
  test(`each session row starts with its provider's mark, and ends with its model and effort when known, on ${surface}`, async ($, on) => {
    await board($, on)
    const ui = await mountAt($, surface)
    // A row reads: the cursor, a space, the tree's guide, the provider's mark, a space, the state's mark.
    const mark = async (key: string) => [...afterGuide((await ui.find({ type: 'Button', key: `row:${key}` }))?.text ?? '')].slice(0, 2).join('')
    expect(await mark('claude:s-2')).toBe(`${PROVIDER_LOOK.anthropic.glyph} `)
    expect(await mark('claude:s-3')).toBe(`${PROVIDER_LOOK.anthropic.glyph} `)
    expect(await mark('codex:400')).toBe(`${PROVIDER_LOOK.openai.glyph} `)
    expect(await mark('aider:500')).toBe(`${PROVIDER_LOOK.other.glyph} `)

    const row = async (key: string) => (await ui.find({ type: 'Button', key: `row:${key}` }))?.text ?? ''
    expect(await row('claude:s-2')).toMatch(/ · opus 5\.5 · high$/)
    // Nothing known, nothing drawn.
    expect(await row('claude:s-3')).not.toMatch(/·\s*$/)
    expect(await row('claude:s-3')).not.toMatch(/opus|high|undefined/)
    expect(await row('aider:500')).not.toMatch(/undefined/)
    // The board's own queue marks the waiting session too.
    expect((await ui.find({ type: 'Button', key: 'queue:claude:s-2' }))?.text).toContain(` ◆ ${PROVIDER_LOOK.anthropic.glyph} worker-b`)
    await ui.unmount()
  })

  test(`a narrow row drops the model and effort first, and keeps the name and state, on ${surface}`, async ($, on) => {
    await board($, on)
    const wide = await mountAt($, surface, 120)
    const full = (await wide.find({ type: 'Button', key: 'row:claude:s-2' }))?.text ?? ''
    await wide.unmount()
    expect(full).toContain('opus 5.5 · high')

    const narrow = await mountAt($, surface, 40)
    const cut = (await narrow.find({ type: 'Button', key: 'row:claude:s-2' }))?.text ?? ''
    expect(cut).toContain('worker-b')
    expect(cut).toMatch(/waiting/)
    expect(cut).not.toContain('opus')
    expect(cut).not.toContain('high')
    expect([...afterGuide(cut)][0]).toBe(PROVIDER_LOOK.anthropic.glyph)
    expect(displayWidth(cut)).toBeLessThanOrEqual(40)
    await narrow.unmount()
  })

  test(`a model with bad characters in a presence file is not drawn, on ${surface}`, async ($, on) => {
    await board($, on, [
      [`${STATE}/presence/claude-s-2.json`, JSON.stringify({ key: 'claude:s-2', busId: 'worker-b', at: 0, hands: true, model: 'opus\u001b]0;x', effort: 'high' })],
    ])
    const ui = await mountAt($, surface)
    const text = (await ui.find({ type: 'Button', key: 'row:claude:s-2' }))?.text ?? ''
    expect(text).not.toContain('opus')
    expect(text).toMatch(/ · high$/)
    await ui.unmount()
  })
}

test('the header queue marks each session with its provider, on the terminal band and the desktop pane', async ($, on) => {
  const { clock } = await board($, on)
  // The queue's button reads: the state's mark, a space, the provider's mark, a space, the name.
  const band = await $.ui.mount(BAND)
  // The band first offers the vacant coordinator role: "not now" brings the header.
  if (await band.find({ type: 'Button', key: 'decline' })) {
    await band.press({ key: 'decline' })
    await clock.advance(30_000)
  }
  expect((await band.find({ type: 'Button', key: 'header:queue:claude:s-2' }))?.text).toMatch(new RegExp(`^◆ ${PROVIDER_LOOK.anthropic.glyph} worker-b`))
  await band.unmount()
  const desk = await $.ui.mount({ ...PANE, requestId: HEADER_PANE, surface: 'desktop' })
  expect((await desk.find({ type: 'Button', key: 'header:queue:claude:s-2' }))?.text).toMatch(new RegExp(`^◆ ${PROVIDER_LOOK.anthropic.glyph} worker-b`))
  await desk.unmount()
})

test('a session publishes the model and effort of its own main-loop requests in its presence file, and not a subagent’s', async ($, on) => {
  // The engine's model, beneath the plugin: it answers every request with nothing.
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null }
  })
  const { clock, pc } = await board($, on, [])
  const drain = async (stream: AsyncIterable<unknown>) => {
    for await (const _chunk of stream) void _chunk
  }
  await drain($.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5[1m]', effort: 'high', messageCount: 1 }))
  await drain($.turn.step({ turnId: 't1', index: 1, model: 'claude-haiku-4-5', effort: 'low', messageCount: 2, agentId: 'sub-1' }))
  await clock.advance(60_000)
  const mine = JSON.parse(pc.files.get(`${STATE}/presence/claude-self-id.json`) ?? '{}') as Record<string, unknown>
  expect(mine.model).toBe('opus 5.5')
  expect(mine.effort).toBe('high')
})

test('the coordinator line starts with its provider mark', async ($, on) => {
  const { clock } = await board($, on)
  const band = await $.ui.mount(BAND)
  await band.press({ key: 'take' })
  await clock.settle()
  await band.unmount()
  const ui = await mountAt($, 'terminal')
  expect((await ui.find({ type: 'Button', key: 'coordinator' }))?.text).toMatch(new RegExp(`^${PROVIDER_LOOK.anthropic.glyph} ◉ this-one`))
  await ui.unmount()
})
