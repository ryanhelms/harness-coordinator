import { describe, expect, test } from 'claude-code/testing'

import { DEFAULT_COLOR, color256, encodeCells, screenGrid, screenRows } from '../lib/ansi'
import {
  ASK_TIMEOUT_MS,
  FRAME_REPLIES,
  KEY_REPLIES,
  controlState,
  expectReplies,
  feed,
  forgetReplies,
  frameCommands,
  isOverdue,
  keyCommand,
  quote,
  settle,
  type ControlEvent,
  type Expected,
  type Pending,
} from '../lib/tmuxctl'

const cell = (grid: { columns: number; words: Uint32Array }, row: number, column: number) => {
  const at = (row * grid.columns + column) * 3
  return [String.fromCodePoint(grid.words[at] as number), grid.words[at + 1], grid.words[at + 2]]
}
const ESC = '\x1b'

describe('a captured screen as cells', () => {
  test('16, 256 and true colours, and a reset', async () => {
    const grid = screenGrid(`${ESC}[31mR${ESC}[38;5;196mX${ESC}[38;2;1;2;3mT${ESC}[48;5;21mB${ESC}[0mP`, 6, 1)
    expect(cell(grid, 0, 0)).toEqual(['R', 0xcd3131, DEFAULT_COLOR])
    expect(cell(grid, 0, 1)).toEqual(['X', 0xff0000, DEFAULT_COLOR])
    expect(cell(grid, 0, 2)).toEqual(['T', 0x010203, DEFAULT_COLOR])
    expect(cell(grid, 0, 3)).toEqual(['B', 0x010203, 0x0000ff])
    expect(cell(grid, 0, 4)).toEqual(['P', DEFAULT_COLOR, DEFAULT_COLOR])
    expect(cell(grid, 0, 5)).toEqual([' ', DEFAULT_COLOR, DEFAULT_COLOR])
    expect(color256(244)).toBe(0x808080)
    expect(color256(16)).toBe(0x000000)
  })

  test('a style runs on across lines until it is reset', async () => {
    const grid = screenGrid(`${ESC}[32mone\ntwo${ESC}[39m\nthree`, 5, 3)
    expect(cell(grid, 1, 0)).toEqual(['t', 0x0dbc79, DEFAULT_COLOR])
    expect(cell(grid, 2, 0)).toEqual(['t', DEFAULT_COLOR, DEFAULT_COLOR])
  })

  test('inverse swaps the colours, and combined codes and a hyperlink are read through', async () => {
    const grid = screenGrid(`${ESC}[0;1;4:3;7;33mI${ESC}[27m${ESC}]8;;http://x${ESC}\\L${ESC}]8;;${ESC}\\`, 2, 1)
    expect(cell(grid, 0, 0)).toEqual(['I', 0x101010, 0xe5e510])
    expect(cell(grid, 0, 1)).toEqual(['L', 0xe5e510, DEFAULT_COLOR])
  })

  test('a wide character keeps the columns after it aligned', async () => {
    const grid = screenGrid('a\u{1F600}b\u4e2dc', 7, 1)
    expect([0, 1, 2, 3, 4, 5, 6].map(column => cell(grid, 0, column)[0]).join('')).toBe('a□ b□ c')
  })

  test('a screen larger than the grid shows its last rows and its left edge', async () => {
    const grid = screenGrid('first\nsecond\nthird-is-long\n\n\n', 5, 2)
    expect([0, 1, 2, 3, 4].map(column => cell(grid, 0, column)[0]).join('')).toBe('secon')
    expect([0, 1, 2, 3, 4].map(column => cell(grid, 1, column)[0]).join('')).toBe('third')
    const panned = screenGrid('third-is-long', 4, 1, 9)
    expect([0, 1, 2, 3].map(column => cell(panned, 0, column)[0]).join('')).toBe('long')
  })

  test('cells are packed as little-endian words in padded base64', async () => {
    expect(encodeCells(Uint32Array.of(0x2588, 0xff8800, 0x01000000))).toBe('iCUAAACI/wAAAAAB')
    expect(encodeCells(new Uint32Array(0))).toBe('')
  })
})

describe('tmux control mode', () => {
  test('replies arrive whole, in order, across pieces; pane output is only a signal', async () => {
    const state = controlState()
    expect(feed(state, '%begin 1 1 0\n%end 1 1 0\n%output %3 hel')).toEqual([
      { kind: 'reply', lines: [], isError: false, number: 1, flags: 0 },
    ])
    expect(feed(state, 'lo\\015\\012\n%begin 2 2 1\nline one\n%not a notice\n')).toEqual([{ kind: 'output', pane: '%3' }])
    expect(feed(state, '%end 2 2 1\n%begin 3 3 1\nbad\n%error 3 3 1\n%exit\n')).toEqual([
      { kind: 'reply', lines: ['line one', '%not a notice'], isError: false, number: 2, flags: 1 },
      { kind: 'reply', lines: ['bad'], isError: true, number: 3, flags: 1 },
      { kind: 'exit' },
    ])
  })

  test('a block closes only on the end line that carries its own command number', async () => {
    const state = controlState()
    // The pane shows text that looks like the end of a block, and like notices.
    const events = feed(
      state,
      '%begin 5 41 1\n%end of the story\n%end 5 40 1\n%error 5 7 1\n%exit\n%begin 5 99 1\n%end 5 41 1\n%output %3 x\n',
    )
    expect(events).toEqual([
      {
        kind: 'reply',
        lines: ['%end of the story', '%end 5 40 1', '%error 5 7 1', '%exit', '%begin 5 99 1'],
        isError: false,
        number: 41,
        flags: 1,
      },
      { kind: 'output', pane: '%3' },
    ])
    expect(state.block).toBeUndefined()
    // An error block reports its number and flags too, across pieces and with CRLF.
    expect(feed(state, '%begin 6 42 1\r\nno such pane\r\n%err')).toEqual([])
    expect(feed(state, 'or 6 42 1\r\n')).toEqual([
      { kind: 'reply', lines: ['no such pane'], isError: true, number: 42, flags: 1 },
    ])
  })

  test('each reply is matched to the command it answers; a key no longer shifts the frame', async () => {
    const replies = (text: string) =>
      feed(controlState(), text).filter(
        (event): event is Extract<ControlEvent, { kind: 'reply' }> => event.kind === 'reply',
      )
    // Attach, then a key, then a frame. The first block is the server's own.
    let pending: Pending = []
    pending = expectReplies(pending, KEY_REPLIES)
    pending = expectReplies(pending, FRAME_REPLIES)
    expect(pending.map(entry => entry.kind)).toEqual(['key', 'screen', 'size'])
    const answered: [Expected | undefined, string[]][] = []
    for (const reply of replies(
      '%begin 9 10 0\n%end 9 10 0\n' +
        '%begin 9 11 1\n%end 9 11 1\n' +
        '%begin 9 12 1\nthe screen\n%end 9 12 1\n' +
        '%begin 9 13 0\nunasked\n%end 9 13 0\n' +
        '%begin 9 14 1\n80 24\n%end 9 14 1\n' +
        '%begin 9 15 1\n%end 9 15 1\n',
    )) {
      const settled = settle(pending, reply)
      pending = settled.rest
      answered.push([settled.kind, reply.lines])
    }
    expect(answered).toEqual([
      [undefined, []],
      ['key', []],
      ['screen', ['the screen']],
      [undefined, ['unasked']],
      ['size', ['80 24']],
      [undefined, []],
    ])
    expect(pending).toEqual([])
  })

  test('an error reply still takes its entry, and a failed write gives its entries back', async () => {
    const first = expectReplies([], FRAME_REPLIES)
    const second = expectReplies(first, KEY_REPLIES)
    const third = expectReplies(second, FRAME_REPLIES)
    // The key was never written: only its entry goes, and the order of the rest holds.
    const kept = forgetReplies(third, second.slice(first.length))
    expect(kept.map(entry => entry.kind)).toEqual(['screen', 'size', 'screen', 'size'])
    expect(first.length).toBe(2)
    const [error] = feed(controlState(), "%begin 1 7 1\ncan't find pane\n%error 1 7 1\n")
    expect(error).toEqual({ kind: 'reply', lines: ["can't find pane"], isError: true, number: 7, flags: 1 })
    const settled = settle(kept, error as { flags: number })
    expect(settled.kind).toBe('screen')
    expect(settled.rest.map(entry => entry.kind)).toEqual(['size', 'screen', 'size'])
    expect(kept.length).toBe(4)
  })

  test('an ask that has waited two seconds is overdue, so it cannot stick', async () => {
    expect(ASK_TIMEOUT_MS).toBe(2000)
    expect(isOverdue(undefined, 5000)).toBe(false)
    expect(isOverdue(1000, 1000)).toBe(false)
    expect(isOverdue(1000, 2999)).toBe(false)
    expect(isOverdue(1000, 3000)).toBe(true)
    expect(isOverdue(1000, 60000)).toBe(true)
    expect(isOverdue(1000, 999)).toBe(true)
    expect(isOverdue(1000, 1500, 500)).toBe(true)
    expect(isOverdue(1000, 1499, 500)).toBe(false)
  })

  test('a frame asks for the screen and the size, for a pane id only', async () => {
    expect(frameCommands('%12')).toBe("capture-pane -p -e -t %12\ndisplay-message -p -t %12 '#{pane_width} #{pane_height}'\n")
    expect(frameCommands('main; kill-server')).toBeUndefined()
    for (const pane of ['%1\n', '%1\nkill-server', '%1\r', '%1;kill-server', '%1 ; kill-server', '%1\\', ' %1', '%', '']) {
      expect(frameCommands(pane)).toBeUndefined()
      expect(keyCommand(pane, { key: 'a' })).toBeUndefined()
    }
    // One expected reply per command line.
    expect((frameCommands('%12') ?? '').split('\n').length - 1).toBe(FRAME_REPLIES.length)
    expect((keyCommand('%12', { key: 'a' }) ?? '').split('\n').length - 1).toBe(KEY_REPLIES.length)
  })

  test('a modified key cannot join its line to the next command', async () => {
    // Bare, `C-\` then a newline is a continued line in tmux: the next command is swallowed.
    expect(keyCommand('%1', { key: '\\', ctrl: true })).toBe("send-keys -t %1 'C-\\'\n")
    expect(keyCommand('%1', { key: '\\', meta: true })).toBe("send-keys -t %1 'M-\\'\n")
    expect(keyCommand('%1', { key: '\\', ctrl: true, meta: true })).toBe("send-keys -t %1 'C-M-\\'\n")
    expect(keyCommand('%1', { key: '[', ctrl: true })).toBe("send-keys -t %1 'C-['\n")
    expect(keyCommand('%1', { key: ']', ctrl: true })).toBe("send-keys -t %1 'C-]'\n")
    expect(keyCommand('%1', { key: '^', ctrl: true })).toBe("send-keys -t %1 'C-^'\n")
    expect(keyCommand('%1', { key: '_', ctrl: true })).toBe("send-keys -t %1 'C-_'\n")
    expect(keyCommand('%1', { key: '@', ctrl: true })).toBe("send-keys -t %1 'C-@'\n")
    expect(keyCommand('%1', { key: '/', ctrl: true })).toBe("send-keys -t %1 'C-/'\n")
    expect(keyCommand('%1', { key: '-', meta: true })).toBe("send-keys -t %1 'M--'\n")
    expect(keyCommand('%1', { key: 'B', meta: true })).toBe('send-keys -t %1 M-b\n')
    expect(keyCommand('%1', { key: '7', meta: true })).toBe('send-keys -t %1 M-7\n')
    expect(keyCommand('%1', { key: ';', ctrl: true })).toBeUndefined()
    expect(keyCommand('%1', { key: "'", ctrl: true })).toBeUndefined()
    expect(keyCommand('%1', { key: '\n', ctrl: true })).toBeUndefined()
    // Whatever the key, the command is one line that does not end in a backslash.
    const keys = ['\\', ';', "'", '"', '#', '{', '}', '$', '~', '%', ' ', '\t', '\r', '\n', '\x7f', 'a', 'return', 'x\ny']
    for (const key of keys) {
      for (const mods of [{}, { ctrl: true }, { meta: true }, { shift: true }, { ctrl: true, meta: true }]) {
        const command = keyCommand('%1', { key, ...mods })
        if (command === undefined) continue
        expect(command.endsWith('\n')).toBe(true)
        expect(command.slice(0, -1).includes('\n')).toBe(false)
        expect(command.includes('\r')).toBe(false)
        expect(command.endsWith('\\\n')).toBe(false)
      }
    }
  })

  test('a key becomes one send-keys command', async () => {
    expect(keyCommand('%1', { key: 'a' })).toBe("send-keys -t %1 -l -- 'a'\n")
    expect(keyCommand('%1', { key: "'" })).toBe("send-keys -t %1 -l -- ''\\'''\n")
    expect(keyCommand('%1', { key: ';' })).toBe("send-keys -t %1 -l -- ';'\n")
    expect(keyCommand('%1', { key: '\\' })).toBe("send-keys -t %1 -l -- '\\'\n")
    expect(keyCommand('%1', { key: 'return' })).toBe('send-keys -t %1 Enter\n')
    expect(keyCommand('%1', { key: 'tab', shift: true })).toBe('send-keys -t %1 BTab\n')
    expect(keyCommand('%1', { key: 'up', ctrl: true })).toBe('send-keys -t %1 C-Up\n')
    expect(keyCommand('%1', { key: 'c', ctrl: true })).toBe('send-keys -t %1 C-c\n')
    expect(keyCommand('%1', { key: 'escape' })).toBe('send-keys -t %1 Escape\n')
    expect(keyCommand('%1', { key: '\n' })).toBeUndefined()
    expect(keyCommand('%1', { key: 'ctrl+x c' })).toBeUndefined()
    expect(keyCommand('nope', { key: 'a' })).toBeUndefined()
    expect(quote("it's")).toBe("'it'\\''s'")
  })
})

describe('a captured screen as rows of coloured text', () => {
  test('runs of one colour are joined, and the crop matches the cell grid', async () => {
    const rows = screenRows(`plain${ESC}[31mred${ESC}[48;5;21mboth${ESC}[0m\nsecond line`, 9, 2)
    expect(rows).toEqual([[{ t: 'plain' }, { t: 'red', f: '#cd3131' }, { t: 'b', f: '#cd3131', b: '#0000ff' }], [{ t: 'second li' }]])
    expect(screenRows('one\ntwo\nthree\n\n', 5, 2).map(row => row.map(span => span.t).join(''))).toEqual(['two', 'three'])
    expect(screenRows('', 5, 2)).toEqual([])
  })
})
