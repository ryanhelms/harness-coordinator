import { expect, mock, test } from 'claude-code/testing'

import { PANE, RUN, START } from './support/constants'
import { machine, type Agent, type Clock, type Engine, type Machine, type On } from './support/machine'

// Typing into the mirrored session: the key that leaves typing and sends
// nothing, and keys typed while the pane prints without a pause.
// Names and folders are synthetic.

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

const bench = (on: On, clock: Clock) => machine(on, { agents: AGENTS, ps: PS, panes: PANES, clock })

/** The typing bar's words on a surface, or nothing when the board is not typing. */
async function bar($: Engine, surface: 'terminal' | 'desktop') {
  const ui = await $.ui.mount({ ...PANE, surface })
  const text = (await ui.find({ type: 'Text', text: /^(TYPING|WRITING)/ }))?.text
  await ui.unmount()
  return text
}

const frames = (pc: Machine) => pc.sent.filter(text => text.startsWith('capture-pane')).length

/** The text of the first row of a painted frame. */
function firstRow(cells: string | undefined, columns = 80): string {
  const { atob } = globalThis as unknown as { atob: (text: string) => string }
  const bytes = atob(cells ?? '')
  let text = ''
  for (let cell = 0; cell < columns; cell++) {
    const at = cell * 12
    text += String.fromCodePoint(bytes.charCodeAt(at) | (bytes.charCodeAt(at + 1) << 8) | (bytes.charCodeAt(at + 2) << 16))
  }
  return text.trimEnd()
}

test('Ctrl+] leaves typing into a tmux pane and sends nothing; the bar names the key on both surfaces', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  pc.it.tmuxAnswersKeys = true
  await $.session.start({ ...START, surface: 'desktop' })
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
  await clock.settle()
  expect(await bar($, 'terminal')).toContain('TYPING into this session · Ctrl+], or Stop typing, returns to the board')
  expect(await bar($, 'desktop')).toContain('TYPING into this session · Ctrl+], or Stop typing, returns to the board')

  let desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await desk.key({ key: 'a', in: 'mirror' })
  await desk.key({ key: ']', ctrl: true, in: 'mirror' })
  await clock.settle()
  await desk.unmount()
  // The key before it went to the pane; Ctrl+] itself did not, and no Escape did.
  expect(pc.keys()).toEqual(["send-keys -t %2 -l -- 'a'\n"])
  expect(await bar($, 'desktop')).toBeUndefined()

  // Typing again, and the same key as a terminal without modifier reports spells it.
  desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await desk.press({ key: 'key:t' })
  await desk.unmount()
  expect(await bar($, 'desktop')).toContain('TYPING')
  desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await desk.key({ key: '\x1d', in: 'mirror' })
  await clock.settle()
  await desk.unmount()
  expect(pc.keys()).toEqual(["send-keys -t %2 -l -- 'a'\n"])
  expect(await bar($, 'desktop')).toBeUndefined()

  // A plain ] is a character like any other.
  desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await desk.press({ key: 'key:t' })
  await desk.key({ key: ']', in: 'mirror' })
  await clock.settle()
  await desk.unmount()
  expect(pc.keys().at(-1)).toBe("send-keys -t %2 -l -- ']'\n")
  expect(await bar($, 'desktop')).toContain('TYPING')
})

test('Ctrl+] leaves a line being written for a terminal tab, and the line is not sent', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  await $.session.start({ ...START, surface: 'desktop' })
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'in-a-tab' })
  await clock.settle()
  expect(await bar($, 'terminal')).toContain('WRITING A LINE for this session · Enter sends it · Esc clears it · Ctrl+] returns to the board')
  expect(await bar($, 'desktop')).toContain('Ctrl+] returns to the board')

  const desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  for (const key of ['q', 'z']) await desk.key({ key, in: 'mirror' })
  await desk.key({ key: ']', ctrl: true, in: 'mirror' })
  await clock.settle()
  await desk.unmount()
  expect(await bar($, 'desktop')).toBeUndefined()
  // Nothing was typed into the tab: every script run only read it.
  expect(pc.calls.filter(argv => argv[0] === 'osascript' && !(argv[2] ?? '').includes('return contents of'))).toEqual([])

  // The line is gone: the next one starts empty.
  const again = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await again.press({ key: 'key:t' })
  await again.key({ key: 'return', in: 'mirror' })
  await clock.settle()
  await again.unmount()
  const typed = pc.calls.filter(argv => (argv[2] ?? '').includes('do script'))
  expect(typed.map(argv => (argv[2] ?? '').includes('qz'))).toEqual(typed.map(() => false))
})

test('keys typed while the pane prints without a pause all go out, in order, and frames keep coming', async ($, on) => {
  const clock = mock.clock(on)
  const pc = bench(on, clock)
  pc.it.tmuxAnswersKeys = true
  await $.session.start({ ...START, surface: 'desktop' })
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: 'worker-b' })
  await clock.settle()
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await clock.advance(1500)
  const asked = frames(pc)
  const painted = pc.blits.length

  // A build log: the pane prints on every tick of 5 ms, for a second. A key every fourth tick.
  const letters = 'abcdefghijklmnopqrstuvwxyz'
  const typed: string[] = []
  for (let tick = 0; tick < 200; tick++) {
    pc.it.tmuxScreen = `log line ${tick}`
    pc.print('%2', 3)
    if (tick % 4 === 0) {
      const key = letters[(tick / 4) % letters.length] as string
      typed.push(`send-keys -t %2 -l -- '${key}'\n`)
      await desk.key({ key, in: 'mirror' })
      // The key is written before anything else happens: it does not wait for a frame or for the clock.
      expect(pc.keys().at(-1)).toBe(typed.at(-1))
    }
    await clock.advance(5)
  }
  expect(pc.keys()).toEqual(typed)

  // Frames kept coming all the while: about one for each frame time from the output, and one for each key.
  const duringOutput = frames(pc) - asked
  expect(duringOutput).toBeGreaterThan(30)
  expect(duringOutput).toBeLessThanOrEqual(Math.ceil(1000 / 33) + typed.length + 4)
  expect(pc.blits.length - painted).toBeGreaterThan(30)

  // The output stops. Every reply was read, so no reply is still expected, and the mirror
  // shows the last screen: a reply taken for another's would put a size or nothing there.
  pc.it.tmuxScreen = 'the build is done'
  pc.print('%2')
  await clock.advance(100)
  const child = pc.kids.find(kid => kid.kind === 'tmux' && kid.isOpen)
  expect(child?.pieces).toEqual([])
  expect(firstRow(pc.blits.at(-1))).toBe('the build is done')
  const client = await (async () => {
    await desk.unmount()
    const next = await $.ui.mount({ ...PANE, surface: 'desktop' })
    const found = await next.find({ type: 'Client' })
    await next.unmount()
    return found
  })()
  expect(JSON.stringify(client?.props)).toContain('the build is done')

  // Quiet from here: one frame for each beat and no more, and a key still goes out at once.
  const quiet = frames(pc)
  await clock.advance(5000)
  expect(frames(pc) - quiet).toBeLessThanOrEqual(6)
  expect(firstRow(pc.blits.at(-1))).toBe('the build is done')
})
