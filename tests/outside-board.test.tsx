import { expect, mock, test } from 'claude-code/testing'

import { unsealed } from '../lib/hands'
import { PANE, PEER, RUN, START } from './support/constants'
import { machine, presence, transcriptOf, type Agent, type On, sealed } from './support/machine'

// A session outside tmux, on the board: its terminal tab read as the live
// view, its transcript, go there, a message, and the way into tmux.
// Names, folders and records are synthetic.

const SECRET = 'outside-secret'

const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'in-a-tab', status: 'working', startedAt: 2 },
  { pid: 300, cwd: '/work/app', sessionId: 's-3', name: 'unreadable', status: 'idle', startedAt: 3 },
]
// in-a-tab runs under Terminal.app on ttys004; unreadable under a terminal the plugin does not know.
const PS = [
  '10 1 ?? /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal',
  '20 10 ttys004 -zsh',
  '200 20 ttys004 claude',
  '100 1 ttys001 claude',
  '30 1 ?? /Applications/Other.app/Contents/MacOS/other',
  '300 30 ttys007 claude',
].join('\n')
const TRANSCRIPT = [
  JSON.stringify({ type: 'user', message: { content: 'ship the fix' } }),
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Shipping it now.' }] } }),
].join('\n')

/** The pretend machine with nobody in tmux. `osascriptSays`: what a script that acts on a tab answers. */
const bench = (on: On, osascriptSays = 'ok\n', seed: [string, string][] = []) =>
  machine(on, {
    agents: AGENTS,
    ps: PS,
    secret: SECRET,
    terminal: { says: osascriptSays, screen: 'the tab says hello\n$ \n' },
    files: [[transcriptOf('/work/app', 's-2'), TRANSCRIPT], ...seed],
  })

test('a session in a Terminal.app tab: its screen read-only, its transcript, a message, go there, and the way into tmux', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()

  // Live: the tab's screen, read by tty. No tmux child, no typing.
  await $.command.run({ ...RUN, command: 'agent-board', args: 'in-a-tab' })
  await clock.settle()
  const reads = pc.calls.filter(argv => argv[0] === 'osascript')
  expect(reads.length).toBeGreaterThan(0)
  expect(reads[0]?.[2]).toContain('if tty of tab i of w is "/dev/ttys004" then')
  expect(reads[0]?.[2]).toContain('return contents of tab i of w')
  // A Terminal.app tab is typed into a line at a time: opening it starts a line.
  let ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /WRITING A LINE/ }))?.text).toContain('Enter sends it')
  expect(await ui.find({ type: 'Raster' })).toBeDefined()
  await ui.unmount()

  // Keys join the line; Backspace takes one back; nothing is sent yet. Typed on the
  // desktop surface, where the live view's own module hands the keys to the plugin.
  let desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  for (const key of ['down', 'h', 'i', 'x', 'backspace']) await desk.key({ key, in: 'mirror' })
  await clock.settle()
  await desk.unmount()
  const before = pc.calls.filter(argv => (argv[2] ?? '').includes('do script')).length
  expect(before).toBe(0)
  desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await desk.find({ type: 'Text', text: /↓ hi/ }))?.text).toContain('› ↓ hi')

  // Enter sends the line into that tab in one piece; Terminal adds the return.
  await desk.key({ key: 'return', in: 'mirror' })
  await clock.settle()
  await desk.unmount()
  const typed = pc.calls.filter(argv => (argv[2] ?? '').includes('do script'))
  expect(typed.length).toBe(1)
  expect(typed[0]?.[2]).toContain('if tty of tab i of w is "/dev/ttys004" then')
  expect(typed[0]?.[2]).toContain('do script (character id 27) & "[Bhi" in tab i of w')

  // A key with no Enter after it: the tab is raised, the key pressed, the front window restored.
  ui = await $.ui.mount(PANE)
  await ui.press({ key: 'bare:escape' })
  const bare = pc.calls.filter(argv => argv[0] === 'osascript').at(-1)?.[2] ?? ''
  expect(bare).toContain('if not frontmost then return "not-front"')
  expect(bare).toContain('key code 53')
  expect(bare).toContain('set index of window id priorWindow to 1')
  await ui.press({ key: 'stop-typing' })
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /t writes a line/ }))?.text).toContain('its terminal tab')
  expect(await ui.find({ type: 'Text', text: /WRITING/ })).toBeUndefined()

  // Transcript: the end of its file, read by range.
  await ui.press({ key: 'tab-press:transcript' })
  await clock.settle()
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /ship the fix/ }))?.text).toBe('you   ship the fix')
  expect((await ui.find({ type: 'Text', text: /Shipping/ }))?.text).toBe('agent Shipping it now.')

  // Details: the command that would move it into tmux, and a copy button.
  await ui.press({ key: 'tab-press:details' })
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  await ui.press({ key: 'copy-tmux' })
  expect(pc.copies).toEqual(["tmux new-session -d -s 'in-a-tab' -c '/work/app' 'claude --resume s-2'"])

  // A message goes through the engine's channel between sessions, to that session only.
  await ui.press({ key: 'key:m' })
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  await ui.input({ key: 'message', text: '  are you done?  ' })
  await clock.settle()
  expect(pc.sends).toEqual([{ to: "s-2", text: "are you done?" }])
  expect(pc.toasts).toContain('Message sent.')

  // Go there: raise its tab. The script selects and activates; it types nothing.
  await ui.unmount()
  ui = await $.ui.mount(PANE)
  await ui.press({ key: 'key:o' })
  const raise = pc.calls.filter(argv => argv[0] === 'osascript').at(-1)?.[2] ?? ''
  expect(raise).toContain('set selected tab of w to tab i of w')
  expect(raise).not.toMatch(/do script|keystroke|write text/)
  await ui.unmount()

  // Nothing read from the tab or the transcript is in a state file.
  const state = [...pc.files].filter(([path]) => path.includes('harness-coordinator')).map(([, text]) => text).join('')
  expect(state).not.toContain('the tab says hello')
  expect(state).not.toContain('ship the fix')
})

test('a long line of plain text is a prompt: a session that listens submits it itself; a short one goes as keys', async ($, on) => {
  const clock = mock.clock(on)
  // The session in the tab runs a version of the plugin that can be driven.
  const pc = bench(on, 'ok\n', [presence('s-2', 'in-a-tab', true)])
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'in-a-tab' })
  await clock.settle()
  // It answers the board's watch.
  await $.session.receive({ origin: PEER, text: sealed(SECRET, 's-2', { op: 'state', status: 'watched', held: null }) })

  const desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const long = 'please run the whole test suite and report what fails'
  for (const char of long) {
    await desk.key({ key: char === ' ' ? 'space' : char, in: 'mirror' })
    await clock.settle()
  }
  await desk.key({ key: 'return', in: 'mirror' })
  await clock.settle()
  const submitted = pc.sends.map(item => unsealed(item.text, SECRET)?.instruction).filter(item => item?.op === 'submit')
  expect(submitted).toEqual([{ op: 'submit', text: long }])
  expect(pc.calls.filter(argv => (argv[2] ?? '').includes('do script')).length).toBe(0)

  // A short answer is keys for whatever is on that screen.
  await desk.key({ key: '2', in: 'mirror' })
  await desk.key({ key: 'return', in: 'mirror' })
  await clock.settle()
  expect(pc.calls.filter(argv => (argv[2] ?? '').includes('do script "2"')).length).toBe(1)
  await desk.unmount()
})

test('a bare key is not sent when Terminal is not the app in front, and the board says why', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, 'not-front\n')
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'in-a-tab' })
  await clock.settle()
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'bare:interrupt' })
  expect(pc.toasts.at(-1)).toContain('Terminal is not the app in front')
  await ui.unmount()
})

test('a session in a terminal the plugin cannot read says so, and go there is refused', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'unreadable' })
  await clock.settle()
  expect(pc.calls.filter(argv => argv[0] === 'osascript')).toEqual([])
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /cannot read/ }))?.text).toContain('The Transcript tab shows its conversation.')
  await ui.press({ key: 'key:o' })
  expect(pc.toasts).toContain('That session is in a terminal this plugin cannot bring forward.')
  expect(pc.calls.filter(argv => argv[0] === 'osascript')).toEqual([])
  await ui.unmount()
})

test('nothing is typed into a tab whose session has ended since the board was drawn', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on)
  await $.session.start(START)
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'in-a-tab' })
  await clock.settle()
  // The agent exits: its tab now shows the shell it was started from.
  pc.it.ps = PS.replace('200 20 ttys004 claude\n', '')
  const typed = () => pc.calls.filter(argv => argv[0] === 'osascript' && !(argv[2] ?? '').includes('return contents of'))
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'bare:interrupt' })
  expect(pc.toasts.at(-1)).toContain('Not sent: that session has ended')
  expect(typed()).toEqual([])
  await ui.unmount()

  // The pid is reused by another program in the same tab: still not the session.
  pc.it.ps = PS.replace('200 20 ttys004 claude', '200 20 ttys004 vim notes.txt')
  const again = await $.ui.mount(PANE)
  await again.press({ key: 'bare:escape' })
  expect(pc.toasts.at(-1)).toContain('Not sent')
  expect(typed()).toEqual([])
  await again.unmount()
})
