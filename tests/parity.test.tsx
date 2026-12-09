import { expect, mock, test } from 'claude-code/testing'

import { BOARD_PANE, FEATURES, HEADER_PANE, TARGETS, type Site, type Target } from '../lib/features'
import { BAND, PANE, PEER, PLUGIN, RUN, TEAM } from './support/constants'
import { machine, presence, type Agent, type MachineOptions, type On, sealed } from './support/machine'

// The behaviour half of the parity contract (lib/features.ts). Every feature
// is brought to each of its states on each bound surface, and every capability
// the feature declares must be drawn there. A feature that works on one
// surface and draws nothing on the other fails here.
//
// Names and folders are synthetic.

const PROPS = { Pane: PANE.props, AbovePrompt: BAND.props } as const
const SECRET = 'parity-secret'

/**
 * The pretend machine: the three sessions of `TEAM` in one repository, this one in tmux session
 * alpha, and a second tmux session, beta, for a test that puts a session in it with its own `ps`.
 */
const bench = (on: On, more: Partial<MachineOptions> = {}) =>
  machine(on, {
    agents: TEAM,
    ps: '90 1 -zsh\n100 90 claude\n200 1 claude\n300 1 claude',
    panes: 'alpha\t1\t%1\t90\t0\t/work/app\nbeta\t1\t%2\t95\t0\t/work/app',
    ...more,
  })

const target = (site: Site, surface: Target) =>
  ({ plugin: PLUGIN, surface, component: site.component, requestId: site.requestId, props: PROPS[site.component] }) as never

/** Every capability of one state must be drawn; the message names what is missing and where. */
async function expectDrawn(ui: { find: (query: { key: string }) => Promise<unknown> }, keys: readonly string[], where: string) {
  const missing: string[] = []
  for (const key of keys) if ((await ui.find({ key })) === undefined) missing.push(key)
  expect(`${where}: missing ${missing.join(', ') || 'nothing'}`).toBe(`${where}: missing nothing`)
}

for (const surface of TARGETS) {
  test(`the board draws every capability on ${surface}`, async ($, on) => {
    const clock = mock.clock(on)
    // worker-c runs in a tmux pane of its own: the session the board runs in is never mirrored.
    bench(on, { ps: '90 1 -zsh\n100 90 claude\n200 1 claude\n95 1 -zsh\n300 95 claude' })
    const { site, capabilities } = FEATURES.board
    expect(site[surface].requestId).toBe(BOARD_PANE)

    await $.session.start({ cwd: '/work/app', surface, isInteractive: true })
    await clock.settle()
    let ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.list, `board, list, ${surface}`)
    await ui.unmount()

    // Open a session: opening types into it at once.
    await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-c' })
    await clock.settle()
    ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.typing, `board, typing, ${surface}`)

    await ui.press({ key: 'stop-typing' })
    await ui.unmount()
    ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, [...capabilities.list, ...capabilities.open], `board, open, ${surface}`)
    // A session is shown: the button beside its tabs that stops showing it.
    await expectDrawn(ui, capabilities.shown, `board, shown, ${surface}`)

    // The live view is the surface's own: a cell grid on the terminal, a surface module elsewhere.
    expect((await ui.findAll({ type: 'Raster' })).length).toBe(surface === 'terminal' ? 1 : 0)
    expect((await ui.findAll({ type: 'Client' })).length).toBe(surface === 'terminal' ? 0 : 1)

    // The message box.
    await ui.press({ key: 'key:m' })
    await ui.unmount()
    ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.composing, `board, composing, ${surface}`)
    await ui.unmount()

    // A Claude session outside tmux, on its Details tab.
    await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
    await clock.settle()
    ui = await $.ui.mount(target(site[surface], surface))
    await ui.press({ key: 'tab-press:details' })
    await ui.unmount()
    ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.outside, `board, outside, ${surface}`)
    await ui.unmount()
  })

  test(`a background session's commands are drawn on ${surface}`, async ($, on) => {
    const clock = mock.clock(on)
    // worker-b runs in the background (`claude --bg`): `claude agents --json` gives its kind and short id.
    const agents = TEAM.map(agent => (agent.name === 'worker-b' ? ({ ...agent, kind: 'background', id: 'bg-1' } as Agent) : agent))
    bench(on, { agents })
    const { site, capabilities } = FEATURES.board

    await $.session.start({ cwd: '/work/app', surface, isInteractive: true })
    await clock.settle()
    await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
    await clock.settle()
    let ui = await $.ui.mount(target(site[surface], surface))
    await ui.press({ key: 'tab-press:details' })
    await ui.unmount()
    ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.background, `board, background, ${surface}`)
    await ui.unmount()
  })

  test(`a coordinator's bus controls are drawn on ${surface}`, async ($, on) => {
    const clock = mock.clock(on)
    // This session takes its scope's coordinator role at once, agent-bus is installed, and the lane is on the bus.
    bench(on, { repoConfig: { coordination: { mode: 'auto' } }, hasBus: true, files: [presence('s-3', 'worker-c')] })
    const { site, capabilities } = FEATURES.board

    await $.session.start({ cwd: '/work/app', surface, isInteractive: true })
    await clock.settle()
    await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-c' })
    await clock.settle()
    let ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.coordinating, `board, coordinating, ${surface}`)

    await ui.press({ key: 'key:b' })
    await ui.unmount()
    ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.briefing, `board, briefing, ${surface}`)
    await ui.unmount()
  })

  // spawn part: the start buttons on the cursor's scope row, and the box that starts a session.
  test(`the controls that start a session are drawn on ${surface}`, async ($, on) => {
    const clock = mock.clock(on)
    bench(on)
    const { site, capabilities } = FEATURES.board

    await $.session.start({ cwd: '/work/app', surface, isInteractive: true })
    await clock.settle()
    // The cursor is on the scope's row, which has no coordinator.
    let ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.startable, `board, startable, ${surface}`)
    await expectDrawn(ui, capabilities.startableCoordinator, `board, startableCoordinator, ${surface}`)
    await ui.press({ key: 'start:session' })
    await clock.settle()
    await ui.unmount()
    ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.starting, `board, starting, ${surface}`)
    await ui.unmount()
  })

  test(`a coordinated scope offers no second coordinator on ${surface}`, async ($, on) => {
    const clock = mock.clock(on)
    bench(on, { repoConfig: { coordination: { mode: 'auto' } } })
    const { site, capabilities } = FEATURES.board

    await $.session.start({ cwd: '/work/app', surface, isInteractive: true })
    await clock.settle()
    const ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.startable, `board, startable, ${surface}`)
    expect(await ui.find({ key: 'start:coordinator' })).toBeUndefined()
    await ui.unmount()
  })

  test(`writing a line for a Terminal.app tab draws every control on ${surface}`, async ($, on) => {
    const clock = mock.clock(on)
    // worker-b runs in a Terminal.app tab, outside tmux.
    const ps = ['10 1 ?? /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal', '200 10 ttys004 claude', '100 1 ttys001 claude', '300 1 ttys002 claude'].join('\n')
    bench(on, { ps })
    const { site, capabilities } = FEATURES.board

    await $.session.start({ cwd: '/work/app', surface, isInteractive: true })
    await clock.settle()
    await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
    await clock.settle()
    const ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.line, `board, line, ${surface}`)
    await ui.unmount()
  })

  test(`a session driven from inside it draws its controls on ${surface}`, async ($, on) => {
    const clock = mock.clock(on)
    // worker-b is outside tmux, in a terminal that cannot be read, and its copy of the plugin can be driven.
    bench(on, { secret: SECRET, files: [presence('s-2', 'worker-b', true)] })
    const { site, capabilities } = FEATURES.board

    await $.session.start({ cwd: '/work/app', surface, isInteractive: true })
    await clock.settle()
    await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
    await clock.settle()
    let ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.remote, `board, remote, ${surface}`)
    await ui.unmount()

    // The session reports a permission request it holds.
    const held = { id: 'call-1', kind: 'permission' as const, title: 'Bash', detail: 'make', options: ['allow', 'deny'] }
    await $.session.receive({ origin: PEER, text: sealed(SECRET, 's-2', { op: 'state', status: 'waiting', held }) })
    ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.held, `board, held, ${surface}`)
    await ui.unmount()
  })

  test(`a request held in a watched session is drawn there on ${surface}`, async ($, on) => {
    const clock = mock.clock(on)
    // The engine asks the person about the call: that is the request the watched session holds.
    bench(on, { secret: SECRET, verdict: 'ask' })
    const { site, capabilities } = FEATURES.ask

    await $.session.start({ cwd: '/work/app', surface, isInteractive: true })
    await clock.settle()
    await $.session.receive({ origin: PEER, text: sealed(SECRET, 'board-1', { op: 'watch' }) })
    const pending = $.tool.check({ tool: 'Bash', tool_use_id: 'call-1', input: { command: 'make' } } as never)
    await clock.advance(500)
    const ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.permission, `ask, ${surface}`)
    await ui.press({ key: 'ask:fallback' })
    await ui.unmount()
    await clock.advance(500)
    await pending
  })

  test(`a watched session's line is drawn there on ${surface}`, async ($, on) => {
    const clock = mock.clock(on)
    bench(on, { secret: SECRET })
    const { site, capabilities } = FEATURES.watched

    await $.session.start({ cwd: '/work/app', surface, isInteractive: true })
    await clock.settle()
    await $.session.receive({ origin: PEER, text: sealed(SECRET, 'board-1', { op: 'watch' }) })
    await clock.advance(500)
    const ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.shown, `watched, ${surface}`)
    await ui.unmount()
  })

  test(`the full window draws every capability on ${surface}`, async ($, on) => {
    const clock = mock.clock(on)
    bench(on, { ps: '90 1 -zsh\n100 90 claude\n200 1 claude\n95 1 -zsh\n300 95 claude' })
    const { site, capabilities } = FEATURES.live
    await $.session.start({ cwd: '/work/app', surface, isInteractive: true })
    await clock.settle()
    await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-c' })
    await clock.settle()
    const board = await $.ui.mount(target(FEATURES.board.site[surface], surface))
    await board.press({ key: 'mirror:full' })
    await board.unmount()
    for (const [state, placement] of [['full', 'full'], ['back', 'dock']] as const) {
      const ui = await $.ui.mount({ ...(target(site[surface], surface) as object), props: { ...PANE.props, placement } } as never)
      await expectDrawn(ui, capabilities[state], `live, ${state}, ${surface}`)
      await ui.unmount()
    }
  })

  test(`the count beside the prompt is drawn on ${surface}`, async ($, on) => {
    const clock = mock.clock(on)
    // worker-b waits: one session needs the person.
    bench(on)
    const { site, capabilities } = FEATURES.need

    await $.session.start({ cwd: '/work/app', surface, isInteractive: true })
    await clock.settle()
    // The site is not a `Site`: it is mounted with the props the engine gives it.
    const props = { maxColumns: 40, floatRows: 0, floatColumns: 0, isWorking: false, view: {} }
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: site[surface].component, props } as never)
    await expectDrawn(ui, capabilities.shown, `need, ${surface}`)
    await ui.unmount()
  })

  test(`the header draws every capability on ${surface}`, async ($, on) => {
    const clock = mock.clock(on)
    bench(on)
    const { site, capabilities } = FEATURES.header
    expect(site.desktop.requestId).toBe(HEADER_PANE)

    await $.session.start({ cwd: '/work/app', surface, isInteractive: true })
    await clock.settle()
    // The role offer takes the band while it is open: answer it, so the header shows.
    const band = await $.ui.mount(target(FEATURES.offer.site[surface], surface))
    await band.press({ key: 'decline' })
    await band.unmount()

    const ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.shown, `header, ${surface}`)
    await ui.unmount()
  })

  test(`the coordinator offer draws every capability on ${surface}`, async ($, on) => {
    const clock = mock.clock(on)
    bench(on)
    const { site, capabilities } = FEATURES.offer

    await $.session.start({ cwd: '/work/app', surface, isInteractive: true })
    await clock.settle()
    const ui = await $.ui.mount(target(site[surface], surface))
    await expectDrawn(ui, capabilities.shown, `offer, ${surface}`)
    await ui.unmount()
  })
}
