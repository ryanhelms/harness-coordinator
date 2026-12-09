import { describe, expect, test } from 'claude-code/testing'

import { bareKeyScript, tabKey } from '../lib/terminal'
import { KEYS, PASTE_LIMIT, TEXT_CHUNK, keyCommand, keyLabel, keySteps, takeBatch, textCommands, tmuxString } from '../lib/tmuxctl'

// The one key table: each engine key's tmux name, its Terminal.app key code,
// and what a Terminal tab does with it. Every row is written out here by
// hand, so a wrong row in the table fails. Names are synthetic.

/** Each row: engine name, tmux send-keys line, System Events key code (or none), what a Terminal tab line does. */
const ROWS: [string, string, number | undefined, string][] = [
  ['up', 'Up', 126, 'line \x1b[A'],
  ['down', 'Down', 125, 'line \x1b[B'],
  ['left', 'Left', 123, 'line \x1b[D'],
  ['right', 'Right', 124, 'line \x1b[C'],
  ['home', 'Home', 115, 'line \x1b[H'],
  ['end', 'End', 119, 'line \x1b[F'],
  ['pageup', 'PPage', 116, 'line \x1b[5~'],
  ['pagedown', 'NPage', 121, 'line \x1b[6~'],
  ['return', 'Enter', 36, 'send'],
  ['enter', 'Enter', 36, 'send'],
  ['tab', 'Tab', 48, 'line \t'],
  ['space', 'Space', 49, 'line  '],
  ['backspace', 'BSpace', 51, 'erase'],
  ['delete', 'DC', 117, 'line \x1b[3~'],
  ['insert', 'IC', undefined, 'refuse'],
  ['escape', 'Escape', 53, 'clear'],
  ['f1', 'F1', 122, 'refuse'],
  ['f2', 'F2', 120, 'refuse'],
  ['f3', 'F3', 99, 'refuse'],
  ['f4', 'F4', 118, 'refuse'],
  ['f5', 'F5', 96, 'refuse'],
  ['f6', 'F6', 97, 'refuse'],
  ['f7', 'F7', 98, 'refuse'],
  ['f8', 'F8', 100, 'refuse'],
  ['f9', 'F9', 101, 'refuse'],
  ['f10', 'F10', 109, 'refuse'],
  ['f11', 'F11', 103, 'refuse'],
  ['f12', 'F12', 111, 'refuse'],
]

function tabDoes(key: { key: string; ctrl?: boolean; shift?: boolean; meta?: boolean }): string {
  const does = tabKey(key)
  return does.kind === 'line' ? `line ${does.bytes}` : does.kind
}

describe('the key table', () => {
  test('the table has exactly the rows written here', async () => {
    expect(Object.keys(KEYS).sort()).toEqual(ROWS.map(row => row[0]).sort())
  })

  for (const [name, tmux, code, tab] of ROWS) {
    test(`${name}: tmux ${tmux}, key code ${code ?? 'none'}, a Terminal tab: ${tab.split(' ')[0]}`, async () => {
      expect(keyCommand('%3', { key: name })).toBe(`send-keys -t %3 ${tmux}\n`)
      expect(keyCommand('%3', { key: name.toUpperCase() })).toBe(`send-keys -t %3 ${tmux}\n`)
      expect(tabDoes({ key: name })).toBe(tab)
      // A bare key pressed in a tab: by its key code, or not at all.
      const script = bareKeyScript('terminal-app', '/dev/ttys009', { kind: 'keys', keys: [{ key: name }] })
      if (code === undefined) expect(script).toBeUndefined()
      else expect(script).toContain(`key code ${code}\n`)
    })
  }

  test('modifiers go in front of the tmux name; Shift+Tab is BTab', async () => {
    expect(keyCommand('%3', { key: 'tab', shift: true })).toBe('send-keys -t %3 BTab\n')
    expect(keyCommand('%3', { key: 'left', ctrl: true })).toBe('send-keys -t %3 C-Left\n')
    expect(keyCommand('%3', { key: 'right', meta: true })).toBe('send-keys -t %3 M-Right\n')
    expect(keyCommand('%3', { key: 'up', shift: true })).toBe('send-keys -t %3 S-Up\n')
    expect(keyCommand('%3', { key: 'f5', ctrl: true, shift: true })).toBe('send-keys -t %3 C-S-F5\n')
    expect(keyCommand('%3', { key: 'home', ctrl: true, meta: true })).toBe('send-keys -t %3 C-M-Home\n')
  })

  test('Ctrl and Alt chords with characters', async () => {
    expect(keyCommand('%3', { key: 'a', ctrl: true })).toBe('send-keys -t %3 C-a\n')
    expect(keyCommand('%3', { key: ' ', ctrl: true })).toBe('send-keys -t %3 C-Space\n')
    expect(keyCommand('%3', { key: 'f', meta: true })).toBe('send-keys -t %3 M-f\n')
    // Alt goes with any printable ASCII character, quoted when it is not a letter or a digit.
    expect(keyCommand('%3', { key: '.', meta: true })).toBe("send-keys -t %3 'M-.'\n")
    expect(keyCommand('%3', { key: ';', meta: true })).toBe("send-keys -t %3 'M-;'\n")
    expect(keyCommand('%3', { key: "'", meta: true })).toBe("send-keys -t %3 'M-'\\'''\n")
    expect(keyCommand('%3', { key: ' ', meta: true })).toBe('send-keys -t %3 M-Space\n')
    // Ctrl has no code for these: refused, as before.
    expect(keyCommand('%3', { key: ';', ctrl: true })).toBeUndefined()
    expect(keyCommand('%3', { key: 'é', meta: true })).toBeUndefined()
  })

  test('a Terminal tab refuses a key it cannot take, and says why and what to do', async () => {
    const f5 = tabKey({ key: 'f5' })
    expect(f5.kind === 'refuse' && f5.say).toBe('Not sent: F5 cannot go to a Terminal tab from here. A Terminal tab takes a line at a time. Press o to go to the tab and press it there.')
    const ctrl = tabKey({ key: 'r', ctrl: true })
    expect(ctrl.kind === 'refuse' && ctrl.say).toBe('Not sent: Ctrl+r cannot go to a Terminal tab from here. A Terminal tab takes a line at a time. Use the Ctrl+C button, or press o to go to the tab.')
    const alt = tabKey({ key: 'b', meta: true })
    expect(alt.kind === 'refuse' && alt.say).toContain('Alt+b cannot go to a Terminal tab')
    expect(alt.kind === 'refuse' && alt.say).toContain('Use Option as Meta key')
    const up = tabKey({ key: 'up', ctrl: true })
    expect(up.kind === 'refuse' && up.say).toContain('Ctrl+Up cannot go')
    expect(tabDoes({ key: 'tab', shift: true })).toBe('line \x1b[Z')
    expect(tabDoes({ key: 'a' })).toBe('line a')
    expect(tabDoes({ key: 'é' })).toBe('line é')
  })

  test('keys are named to a person the usual way', async () => {
    expect(keyLabel({ key: 'up' })).toBe('Up')
    expect(keyLabel({ key: 'tab', shift: true })).toBe('Shift+Tab')
    expect(keyLabel({ key: 'pageup' })).toBe('PgUp')
    expect(keyLabel({ key: 'f12', ctrl: true, meta: true })).toBe('Ctrl+Alt+F12')
    expect(keyLabel({ key: 'A' })).toBe('A')
    expect(keyLabel({ key: 'space', ctrl: true })).toBe('Ctrl+Space')
  })
})

describe('text and pastes', () => {
  test('plain text is one literal send', async () => {
    expect(textCommands('%3', 'hello there', 'b1')).toEqual({ text: "send-keys -t %3 -l -- 'hello there'\n", replies: ['key'] })
    expect(textCommands('%3', "it's $HOME; x", 'b1')?.text).toBe("send-keys -t %3 -l -- 'it'\\''s $HOME; x'\n")
  })

  test('long plain text goes in pieces, each answered', async () => {
    const text = 'x'.repeat(TEXT_CHUNK * 2 + 5)
    const built = textCommands('%3', text, 'b1')
    expect(built?.replies).toEqual(['key', 'key', 'key'])
    expect(built?.text.split('\n').filter(Boolean).map(line => line.length)).toEqual([TEXT_CHUNK + 24, TEXT_CHUNK + 24, 29])
  })

  test('text with a newline is a bracketed paste through a buffer of its own, in one line each', async () => {
    const built = textCommands('%3', 'line one\nline "two" $X \\', 'cm-paste-1')
    expect(built?.replies).toEqual(['key', 'key'])
    expect(built?.text).toBe('set-buffer -b cm-paste-1 -- "line one\\012line \\"two\\" \\$X \\\\"\npaste-buffer -p -d -b cm-paste-1 -t %3\n')
    expect(built?.text.split('\n').length).toBe(3)
  })

  test('tmux strings escape what tmux would read', async () => {
    expect(tmuxString('a\tb\x1bc\x7f')).toBe('"a\\011b\\033c\\177"')
    expect(tmuxString('é ✓')).toBe('"é ✓"')
  })

  test('nothing is built for no text, a paste too long, or a bad pane or buffer', async () => {
    expect(textCommands('%3', '', 'b1')).toBeUndefined()
    expect(textCommands('%3', 'x'.repeat(PASTE_LIMIT + 1), 'b1')).toBeUndefined()
    expect(textCommands('nope', 'x', 'b1')).toBeUndefined()
    expect(textCommands('%3', 'x\ny', 'b 1; kill-server')).toBeUndefined()
  })
})

describe('batches of keys from a surface module', () => {
  const batch = (id: string, ...numbers: number[]) => ({ id, keys: numbers.map(n => ({ n, key: String.fromCharCode(96 + n) })) })

  test('a post that replaced one never delivered still carries its keys, and a key is taken once', async () => {
    // Posts 1 and 2 were replaced in their frame; post 3 carries keys 1 to 3.
    let got = takeBatch(0, batch('m1', 1, 2, 3))
    expect(got).toEqual({ keys: [{ key: 'a' }, { key: 'b' }, { key: 'c' }], n: 3 })
    // The next post still carries the keys not yet acknowledged: only key 4 is new.
    got = takeBatch(got.n, batch('m1', 2, 3, 4))
    expect(got).toEqual({ keys: [{ key: 'd' }], n: 4 })
    // The same post again takes nothing.
    expect(takeBatch(got.n, batch('m1', 2, 3, 4))).toEqual({ keys: [], n: 4 })
  })

  test('modifiers are kept, and an entry with no number or key is dropped', async () => {
    const got = takeBatch(0, { id: 'm2', keys: [{ n: 1, key: 'c', ctrl: true }, { n: 1.5, key: 'x' }, { n: 2, key: 'up', shift: true, meta: true }] as never })
    expect(got.keys).toEqual([{ key: 'c', ctrl: true }, { key: 'up', shift: true, meta: true }])
  })

  test('typed characters join into one text step; named keys and chords stay apart; Ctrl+] ends the run', async () => {
    const steps = keySteps([{ key: 'h' }, { key: 'i' }, { key: 'space' }, { key: 'return' }, { key: 'x' }, { key: 'c', ctrl: true }, { key: 'y' }, { key: ']', ctrl: true }, { key: 'z' }])
    expect(steps).toEqual([
      { kind: 'text', text: 'hi ' },
      { kind: 'key', key: { key: 'return' } },
      { kind: 'text', text: 'x' },
      { kind: 'key', key: { key: 'c', ctrl: true } },
      { kind: 'text', text: 'y' },
      { kind: 'leave' },
    ])
  })

  test('a paste handed over as one key is text; an unbound chord spelled whole is not', async () => {
    expect(keySteps([{ key: 'one\ntwo' }])).toEqual([{ kind: 'text', text: 'one\ntwo' }])
    expect(keySteps([{ key: 'ctrl+x c' }])).toEqual([{ kind: 'key', key: { key: 'ctrl+x c' } }])
  })
})
