import { expect, mock, test } from 'claude-code/testing'

import { FEATURES, LIVE_PANE, TARGETS, type Target } from '../lib/features'
import { PANE, PLUGIN, RUN, START } from './support/constants'
import { BOARD_ROW, machine, type Agent, type Clock, type Engine, type On } from './support/machine'

// The full-window live view: the way in from the board, every key sent to
// the session through the view's own key catcher, the buttons for the keys the
// window keeps, and the way back to the board. Also the burst of text the
// engine puts in the prompt box while typing. Names and folders are synthetic.

// This session in tmux session alpha, worker-b in beta, in-a-tab in a Terminal.app tab.
const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'working', startedAt: 2 },
  { pid: 400, cwd: '/work/app', sessionId: 's-4', name: 'in-a-tab', status: 'working', startedAt: 4 },
]
const PS = [
  '90 1 ttys001 -zsh',
  '100 90 ttys001 claude',
  '95 1 ttys002 -zsh',
  '200 95 ttys002 claude',
  '10 1 ?? /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal',
  '20 10 ttys004 -zsh',
  '400 20 ttys004 claude',
].join('\n')
const PANES = 'alpha\t1\t%1\t90\t0\t/work/app\nbeta\t1\t%2\t95\t0\t/work/app'

const bench = (on: On, clock: Clock) => {
  const pc = machine(on, { agents: AGENTS, ps: PS, panes: PANES, clock })
  pc.it.tmuxAnswersKeys = true
  return pc
}

/** A mounted drawing, as these tests use it: the kit types `key` only for a surface named in the literal. */
type Mount = {
  key: (event: { key: string; ctrl?: true; meta?: true; in?: string }) => Promise<void>
  press: (target: { key: string }) => Promise<unknown>
  find: (query: object) => Promise<unknown>
  findAll: (query: object) => Promise<unknown[]>
  unmount: () => Promise<void>
}
const mount = async ($: Engine, target: never): Promise<Mount> => (await $.ui.mount(target)) as unknown as Mount

/** `prompt.edit` raised as the engine raises it for an edit in the prompt box. */
const edit = ($: Engine, e: object) => ($ as unknown as { prompt: { edit: (e: object) => Promise<unknown> } }).prompt.edit(e)

/** The full-window pane as a surface draws it, seated `placement`. */
const livePane = (surface: Target, placement: 'full' | 'dock' = 'full') =>
  ({ ...PANE, plugin: PLUGIN, requestId: LIVE_PANE, surface, props: { ...PANE.props, title: 'Typing into worker-b', placement } }) as never

/** The board on a surface. */
const board = (surface: Target) => ({ ...PANE, surface }) as never

async function expectDrawn(ui: { find: (query: { key: string }) => Promise<unknown> }, keys: readonly string[], where: string) {
  const missing: string[] = []
  for (const key of keys) if ((await ui.find({ key })) === undefined) missing.push(key)
  expect(`${where}: missing ${missing.join(', ') || 'nothing'}`).toBe(`${where}: missing nothing`)
}

/** Start, and open worker-b: it is typed into at once. */
async function openWorker($: Engine, clock: Clock, surface: Target, who = 'worker-b') {
  await $.session.start({ ...START, surface })
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: who })
  await clock.settle()
}

for (const surface of TARGETS) {
  test(`the Full window button opens the full view on ${surface}, every key goes to the session, and Ctrl+] returns to the board`, async ($, on) => {
    const clock = mock.clock(on)
    const pc = bench(on, clock)
    await openWorker($, clock, surface)

    const desk = await mount($, board(surface))
    await desk.press({ key: 'mirror:full' })
    await desk.unmount()
    await clock.settle()
    // Asked for the whole window, with the keys, on the person's own press.
    expect(pc.opens.at(-1)).toEqual({ id: LIVE_PANE, placement: 'full', focus: true })

    const ui = await mount($, livePane(surface))
    await clock.settle()
    await expectDrawn(ui, FEATURES.live.capabilities.full, `live, full, ${surface}`)
    // The screen is the terminal's cell grid, or the module's text on the desktop.
    expect((await ui.findAll({ type: 'Raster' })).length).toBe(surface === 'terminal' ? 1 : 0)

    const before = pc.keys().length
    for (const key of ['h', 'i']) await ui.key({ key, in: 'live:keys' })
    await ui.key({ key: 'f5' , in: 'live:keys' })
    await ui.key({ key: 'r', ctrl: true, in: 'live:keys' })
    await ui.key({ key: 'b', meta: true, in: 'live:keys' })
    await ui.key({ key: 'pagedown', in: 'live:keys' })
    await clock.settle()
    expect(pc.keys().slice(before)).toEqual([
      "send-keys -t %2 -l -- 'h'\n",
      "send-keys -t %2 -l -- 'i'\n",
      'send-keys -t %2 F5\n',
      'send-keys -t %2 C-r\n',
      'send-keys -t %2 M-b\n',
      'send-keys -t %2 NPage\n',
    ])

    // Ctrl+]: nothing is sent, the view closes, and the board is opened with the keys.
    await ui.key({ key: ']', ctrl: true, in: 'live:keys' })
    await clock.settle()
    await ui.unmount()
    expect(pc.keys().length).toBe(before + 6)
    expect(pc.closes).toContain(LIVE_PANE)
    expect(pc.opens.at(-1)).toEqual({ id: 'agent-board', focus: true })
    // Typing has stopped: the board's bar says nothing of it.
    const after = await mount($, board(surface))
    expect(await after.find({ type: 'Text', text: /^TYPING/ })).toBeUndefined()
    await after.unmount()
  })

  test(`the buttons send the keys the window keeps, and the view can take the window again, on ${surface}`, async ($, on) => {
    const clock = mock.clock(on)
    const pc = bench(on, clock)
    await openWorker($, clock, surface)
    const desk = await mount($, board(surface))
    await desk.press({ key: 'mirror:full' })
    await desk.unmount()
    await clock.settle()

    let ui = await mount($, livePane(surface))
    const before = pc.keys().length
    for (const key of ['live:escape', 'live:interrupt', 'live:tab', 'live:backtab']) await ui.press({ key })
    await clock.settle()
    await ui.unmount()
    expect(pc.keys().slice(before)).toEqual(['send-keys -t %2 Escape\n', 'send-keys -t %2 C-c\n', 'send-keys -t %2 Tab\n', 'send-keys -t %2 BTab\n'])

    // Esc or a dialog gave the window back: the pane is drawn in its ordinary seat, with the way back in.
    ui = await mount($, livePane(surface, 'dock'))
    await expectDrawn(ui, FEATURES.live.capabilities.back, `live, back, ${surface}`)
    // The caption is plain text on the desktop; on the terminal it is the key catcher's own row.
    if (surface === 'desktop') expect(await ui.find({ type: 'Text', text: /Full window takes the window again/ })).toBeDefined()
    const opens = pc.opens.length
    await ui.press({ key: 'live:full' })
    await clock.settle()
    expect(pc.opens.slice(opens)).toEqual([{ id: LIVE_PANE, placement: 'full', focus: true }])

    // The button back to the board does what Ctrl+] does.
    await ui.press({ key: 'live:leave' })
    await clock.settle()
    await ui.unmount()
    expect(pc.closes).toContain(LIVE_PANE)
    expect(pc.opens.at(-1)).toEqual({ id: 'agent-board', focus: true })
  })
}

test('a Terminal.app tab in the full view: a line is written and sent, and a key it cannot take is refused aloud', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await openWorker($, clock, 'desktop', 'in-a-tab')
  const desk = await mount($, board('desktop'))
  await desk.press({ key: 'mirror:full' })
  await desk.unmount()
  await clock.settle()
  expect(pc.opens.at(-1)).toEqual({ id: LIVE_PANE, placement: 'full', focus: true })

  const ui = await mount($, livePane('desktop'))
  for (const key of ['o', 'k']) await ui.key({ key, in: 'live:keys' })
  await ui.key({ key: 'f5', in: 'live:keys' })
  await ui.key({ key: 'return', in: 'live:keys' })
  await clock.settle()
  await ui.unmount()
  expect(pc.toasts).toContain('Not sent: F5 cannot go to a Terminal tab from here. A Terminal tab takes a line at a time. Press o to go to the tab and press it there.')
  const typed = pc.calls.filter(argv => (argv[2] ?? '').includes('do script'))
  expect(typed.length).toBe(1)
  expect(typed[0]?.[2]).toContain('do script "ok" in tab i of w')
})

test('while typing on the board, a burst of text or a paste the engine put in the prompt box goes to the session in one send', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  // Beneath the plugin, the editor applies the edit, as core does.
  on('prompt.edit', (_, e) => ({ text: e.text.slice(0, e.start) + e.inputText + e.text.slice(e.end), cursor: e.start + e.inputText.length }))
  await openWorker($, clock, 'terminal')

  const before = pc.sent.length
  const box = await edit($, { origin: { kind: 'composer' }, text: 'draft', cursor: 5, start: 5, end: 5, inputText: 'run the tests' } )
  await clock.settle()
  // The prompt box is left as it was.
  expect(box).toMatchObject({ text: 'draft', cursor: 5 })
  expect(pc.sent.slice(before).filter(text => !text.startsWith('capture-pane'))).toEqual(["send-keys -t %2 -l -- 'run the tests'\n"])

  // A paste of two lines goes as a bracketed paste, through a buffer of its own.
  await edit($, { origin: { kind: 'composer' }, text: '', cursor: 0, start: 0, end: 0, inputText: 'one\ntwo' })
  await clock.settle()
  const paste = pc.sent.filter(text => text.startsWith('set-buffer')).at(-1) ?? ''
  expect(paste).toMatch(/^set-buffer -b (cm-paste-[0-9-]+) -- "one\\012two"\npaste-buffer -p -d -b \1 -t %2\n$/)

  // Not typing: the prompt box is the person's own again.
  const ui = await mount($, board('terminal'))
  await ui.press({ key: 'stop-typing' })
  await ui.unmount()
  await clock.settle()
  const sentBefore = pc.sent.length
  const own = await edit($, { origin: { kind: 'composer' }, text: 'a', cursor: 1, start: 1, end: 1, inputText: 'b' })
  await clock.settle()
  expect(own).toMatchObject({ text: 'ab', cursor: 2 })
  expect(pc.sent.slice(sentBefore).filter(text => !text.startsWith('capture-pane'))).toEqual([])
})

test('the full view is not offered for a session with no screen to type into', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await openWorker($, clock, 'terminal')
  // The mirror ends (the session went away): the full view cannot be opened.
  const ui = await mount($, board('terminal'))
  await ui.press({ key: 'stop-typing' })
  await ui.unmount()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'this-one' })
  await clock.settle()
  const opens = pc.opens.length
  const live = await mount($, livePane('terminal', 'dock'))
  await live.press({ key: 'live:full' })
  await live.unmount()
  await clock.settle()
  expect(pc.opens.slice(opens).filter(item => item.id === LIVE_PANE)).toEqual([])
  expect(pc.toasts.at(-1)).toBe('Full window is for a session you can type into: one in tmux, or in a Terminal tab.')
})

/** Open worker-b and press Full window on the board. */
async function intoFull($: Engine, clock: Clock, surface: Target, who = 'worker-b') {
  await openWorker($, clock, surface, who)
  const desk = await mount($, board(surface))
  await desk.press({ key: 'mirror:full' })
  await desk.unmount()
  await clock.settle()
}

test('f on the desktop live view, not typing, opens the full window', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await openWorker($, clock, 'desktop')
  const desk = await mount($, board('desktop'))
  await desk.press({ key: 'stop-typing' })
  await desk.unmount()
  await clock.settle()
  const again = await mount($, board('desktop'))
  // The way in is a button on the read-only view too.
  expect(await again.find({ key: 'mirror:full' })).toBeDefined()
  await again.key({ key: 'f', in: 'mirror' })
  await clock.settle()
  await again.unmount()
  expect(pc.opens.at(-1)).toEqual({ id: LIVE_PANE, placement: 'full', focus: true })
})

test('the full window covering the board does not end typing', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await intoFull($, clock, 'terminal')
  // The board is open but not on screen: the full window is over it.
  pc.it.uiPanes = [{ ...BOARD_ROW, isShown: false, isFocused: false }]
  await clock.advance(2500)
  const ui = await mount($, livePane('terminal'))
  const before = pc.keys().length
  await ui.key({ key: 'x', in: 'live:keys' })
  await clock.settle()
  await ui.unmount()
  expect(pc.keys().slice(before)).toEqual(["send-keys -t %2 -l -- 'x'\n"])
})

// Another hooks module that closes the full window: a close the plugin did not make, as the person's close mark is.
const CLOSER = {
  name: 'closer',
  register: (on: On) => {
    on('command.run', { command: 'close-the-full-window' }, async $ => {
      // A module closes over nothing of the test file: the pane's id is written here.
      await $.ui.close({ id: 'agent-live' })
      return { text: 'closed', isTextDisplayOnly: true as const }
    })
  },
}

test('closing the full window by its close mark stops typing and gives the board the keys', { plugins: [CLOSER] }, async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await intoFull($, clock, 'terminal')
  await $.command.run({ ...RUN, command: 'close-the-full-window', args: '' })
  await clock.settle()
  expect(pc.opens.at(-1)).toEqual({ id: 'agent-board', focus: true })
  const ui = await mount($, livePane('terminal'))
  const before = pc.keys().length
  await ui.key({ key: 'x', in: 'live:keys' })
  await clock.settle()
  await ui.unmount()
  // Not typing any more: the key is the board's, and nothing reaches the session.
  expect(pc.keys().length).toBe(before)
})

test('the full window closes with the mirror it shows', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await intoFull($, clock, 'terminal')
  expect(pc.closes).not.toContain(LIVE_PANE)
  // This session itself is shown: no mirror, so no full window either.
  await $.command.run({ ...RUN, command: 'agent-board', args: 'this-one' })
  await clock.settle()
  expect(pc.closes).toContain(LIVE_PANE)
})

test('Ctrl+] still leaves while a line for a Terminal tab hangs on its way', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await intoFull($, clock, 'desktop', 'in-a-tab')
  // A script that acts waits a minute: macOS asking whether this terminal may control Terminal.
  pc.it.osascriptMs = 60_000
  const ui = await mount($, livePane('desktop'))
  await ui.key({ key: 'a', in: 'live:keys' })
  await ui.key({ key: 'return', in: 'live:keys' })
  await ui.key({ key: ']', ctrl: true, in: 'live:keys' })
  await clock.advance(4000)
  await ui.unmount()
  expect(pc.closes).toContain(LIVE_PANE)
  expect(pc.opens.at(-1)).toEqual({ id: 'agent-board', focus: true })
  await clock.advance(60_000)
})
