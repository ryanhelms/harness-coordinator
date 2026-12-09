import { describe, expect, test } from 'claude-code/testing'

import { parsePs } from '../lib/discover'
import { appleString, bareKeyScript, canRead, focusScript, lineBytes, lineKey, lineLabel, screenScript, runsClaude, runsProgram, shellQuote, stillInTab, terminalOf, tmuxCommand, typeScript } from '../lib/terminal'
import { parseTail, transcriptPath } from '../lib/transcript'

// Synthetic names, folders and records only.
const PS = [
  '10 1 ?? /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal',
  '20 10 ttys004 login -pf someone',
  '30 20 ttys004 -zsh',
  '40 30 ttys004 claude',
  '50 1 ?? /Applications/iTerm.app/Contents/MacOS/iTerm2',
  '60 50 ttys009 claude',
  '70 1 ?? tmux new-session',
  '80 70 ttys011 claude',
  '90 1 claude --old-format',
].join('\n')
const byPid = () => new Map(parsePs(PS).map(row => [row.pid, row]))

describe('a session outside tmux', () => {
  test('the process list gives each process its terminal device, with or without the column', async () => {
    const rows = parsePs(PS)
    expect(rows.find(row => row.pid === 40)).toEqual({ pid: 40, ppid: 30, tty: '/dev/ttys004', args: 'claude' })
    expect(rows.find(row => row.pid === 10)?.tty).toBeUndefined()
    expect(rows.find(row => row.pid === 90)).toEqual({ pid: 90, ppid: 1, tty: undefined, args: 'claude --old-format' })
  })

  test('the terminal program is the one above the session in the process tree', async () => {
    expect(terminalOf(40, byPid())).toEqual({ tty: '/dev/ttys004', terminal: 'terminal-app' })
    expect(terminalOf(60, byPid())).toEqual({ tty: '/dev/ttys009', terminal: 'iterm' })
    expect(terminalOf(80, byPid())).toEqual({ tty: '/dev/ttys011' })
    expect(terminalOf(999, byPid())).toEqual({ tty: undefined })
    expect(canRead('terminal-app', '/dev/ttys004')).toBe(true)
    expect(canRead('terminal-app', undefined)).toBe(false)
    expect(canRead('kitty', '/dev/ttys004')).toBe(false)
  })

  test('the screen script reads one tab by tty and changes nothing', async () => {
    const script = screenScript('terminal-app', '/dev/ttys004') ?? ''
    expect(script).toContain('tell application "Terminal"')
    expect(script).toContain('if tty of tab i of w is "/dev/ttys004" then')
    expect(script).toContain('return contents of tab i of w')
    // Never `contents of` a loop variable: that returns the tab itself, not its text.
    expect(script).not.toMatch(/repeat with t in/)
    expect(script).not.toMatch(/contents of t\b/)
    expect(screenScript('iterm', '/dev/ttys009')).toContain('return contents of session j of tab i of w')
    expect(script).not.toMatch(/activate|set selected|do script|keystroke/)
    expect(screenScript('iterm', '/dev/ttys009')).toContain('tell application "iTerm2"')
    // A tty that is not a device path is refused: it would be text inside a script.
    expect(screenScript('terminal-app', '/dev/ttys004" then\ndo script "x')).toBeUndefined()
    expect(focusScript('terminal-app', 'ttys004')).toBeUndefined()
  })

  test('the focus script raises the tab and types nothing', async () => {
    const script = focusScript('terminal-app', '/dev/ttys004') ?? ''
    expect(script).toContain('set selected tab of w to tab i of w')
    expect(script).toContain('activate')
    expect(script).not.toMatch(/do script|keystroke|write text/)
    expect(focusScript('iterm', '/dev/ttys009')).toContain('select session j of tab i of w')
  })

  test('the tmux command resumes the session under a safe name, with the folder quoted', async () => {
    expect(tmuxCommand({ key: 'claude:abc-123', name: 'my lead', cwd: "/work/it's here" })).toBe(
      "tmux new-session -d -s 'my-lead' -c '/work/it'\\''s here' 'claude --resume abc-123'",
    )
    expect(tmuxCommand({ key: 'claude:abc-123', name: '***', cwd: '/work' })).toContain("-s 'claude-abc-123'")
    expect(tmuxCommand({ key: 'codex:55', name: 'x', cwd: '/work' })).toBeUndefined()
    expect(tmuxCommand({ key: 'claude:abc', name: 'x', cwd: '' })).toBeUndefined()
    expect(shellQuote("a'b")).toBe("'a'\\''b'")
  })
})

describe('a transcript', () => {
  const record = (value: unknown) => JSON.stringify(value)
  const lines = [
    record({ type: 'user', message: { content: 'please build it' } }),
    record({ type: 'user', isMeta: true, message: { content: 'an engine note' } }),
    record({ type: 'user', origin: { kind: 'task-notification' }, message: { content: 'a task finished' } }),
    record({ type: 'user', origin: { kind: 'peer' }, isMeta: true, message: { content: [{ type: 'text', text: 'hello from another session' }] } }),
    record({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hidden' }] } }),
    record({ type: 'assistant', message: { content: [{ type: 'text', text: 'On   it.\nBuilding now.' }] } }),
    record({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'make all' } }] } }),
    record({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
    record({ type: 'system', subtype: 'turn_duration' }),
    record({ type: 'api-request', payload: 'x'.repeat(50) }),
  ]

  test('the file is under the folder with every other character made a dash', async () => {
    expect(transcriptPath('/home/me', '/work/my_app.v2', 'claude:abc-1')).toBe('/home/me/.claude/projects/-work-my-app-v2/abc-1.jsonl')
    expect(transcriptPath('/home/me', '/work', 'codex:5')).toBeUndefined()
  })

  test('prompts, replies, tool calls and peer messages are shown; notes, results and bookkeeping are not', async () => {
    expect(parseTail(lines.join('\n'), true)).toEqual([
      { who: 'you', text: 'please build it' },
      { who: 'peer', text: 'hello from another session' },
      { who: 'agent', text: 'On it. Building now.' },
      { who: 'tool', text: 'Bash make all' },
    ])
  })

  test('a cut first line, a cut last line and a line that is not a record are skipped', async () => {
    const text = `${lines[0]?.slice(20)}\n${lines[5]}\nnot a record\n${lines[6]?.slice(0, 30)}`
    expect(parseTail(text, false)).toEqual([{ who: 'agent', text: 'On it. Building now.' }])
    expect(parseTail('', true)).toEqual([])
  })

  test('long text is cut, and only the last rows are kept', async () => {
    const long = record({ type: 'assistant', message: { content: [{ type: 'text', text: 'y'.repeat(2000) }] } })
    expect(parseTail(long, true)[0]?.text.length).toBe(600)
    const many = Array.from({ length: 100 }, (_, n) => record({ type: 'user', message: { content: `m${n}` } })).join('\n')
    const rows = parseTail(many, true)
    expect(rows.length).toBe(60)
    expect(rows.at(-1)?.text).toBe('m99')
  })
})

describe('typing into a Terminal.app tab', () => {
  test('a key adds the bytes a full-screen program expects, or cannot be part of a line', async () => {
    expect(lineKey({ key: 'down' })).toEqual({ bytes: '\x1b[B', label: '↓' })
    expect(lineKey({ key: 'tab', shift: true })?.bytes).toBe('\x1b[Z')
    expect(lineKey({ key: 'a' })?.bytes).toBe('a')
    expect(lineKey({ key: 'é' })?.bytes).toBe('é')
    for (const key of [{ key: 'return' }, { key: 'escape' }, { key: 'backspace' }, { key: 'c', ctrl: true }, { key: 'x', meta: true }, { key: '\x07' }]) {
      expect(lineKey(key)).toBeUndefined()
    }
    const line = [{ key: 'down' }, { key: 'down' }, { key: 'h' }, { key: 'i' }, { key: 'space' }, { key: 'x' }]
    expect(lineBytes(line)).toBe('\x1b[B\x1b[Bhi x')
    expect(lineLabel(line)).toBe('↓ ↓ hi x')
  })

  test('text becomes an AppleScript string that nothing in it can end', async () => {
    expect(appleString('hello there')).toBe('"hello there"')
    expect(appleString('')).toBe('""')
    expect(appleString('\x1b[B2')).toBe('(character id 27) & "[B2"')
    expect(appleString('say "hi" \\ ok')).toBe('"say " & (character id 34) & "hi" & (character id 34) & " " & (character id 92) & " ok"')
    expect(appleString('é\n')).toBe('(character id 233) & (character id 10)')
  })

  test('the typing script addresses the tab by tty and index; only Terminal.app can be typed into', async () => {
    const script = typeScript('terminal-app', '/dev/ttys004', '\x1b[Bok') ?? ''
    expect(script).toContain('if tty of tab i of w is "/dev/ttys004" then')
    expect(script).toContain('do script (character id 27) & "[Bok" in tab i of w')
    expect(script).not.toMatch(/activate|keystroke|set index/)
    expect(typeScript('iterm', '/dev/ttys004', 'x')).toBeUndefined()
    expect(typeScript('terminal-app', 'ttys004" then', 'x')).toBeUndefined()
  })

  test('a bare key raises the tab, presses, and restores; it does nothing when Terminal is not in front', async () => {
    const script = bareKeyScript('terminal-app', '/dev/ttys004', { kind: 'escape' }) ?? ''
    const order = ['if not frontmost then return "not-front"', 'set priorWindow to id of front window', 'set index of window id goalWindow to 1', 'key code 53', 'set index of window id priorWindow to 1']
    const at = order.map(part => script.indexOf(part))
    expect(at.every(index => index >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(bareKeyScript('terminal-app', '/dev/ttys004', { kind: 'interrupt' })).toContain('keystroke "c" using control down')
    const keys = bareKeyScript('terminal-app', '/dev/ttys004', { kind: 'keys', keys: [{ key: '2' }, { key: 'down' }, { key: '"' }] }) ?? ''
    expect(keys).toContain('keystroke "2"')
    expect(keys).toContain('key code 125')
    expect(keys).toContain('keystroke (character id 34)')
    expect(bareKeyScript('terminal-app', '/dev/ttys004', { kind: 'keys', keys: [] })).toBeUndefined()
    expect(bareKeyScript('terminal-app', '/dev/ttys004', { kind: 'keys', keys: [{ key: 'c', ctrl: true }] })).toBeUndefined()
    expect(bareKeyScript('terminal-app', 'nope', { kind: 'escape' })).toBeUndefined()
    expect(bareKeyScript('iterm', '/dev/ttys004', { kind: 'escape' })).toBeUndefined()
  })
})

describe('before a line or a key is sent to a terminal tab', () => {
  const rows = (text: string) => parsePs(text)
  const NOW = [
    '10 1 ?? /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal',
    '30 20 ttys004 -zsh',
    '40 30 ttys004 claude --resume abc',
    '41 30 ttys005 node /opt/tools/lib/claude.js',
    '42 30 ttys006 /opt/tools/bin/codex --full-auto',
  ].join('\n')

  test('the session is still there: alive, on that tty, and still the agent', async () => {
    expect(stillInTab(rows(NOW), 40, '/dev/ttys004', 'claude')).toEqual({ ok: true })
    expect(stillInTab(rows(NOW), 41, '/dev/ttys005', 'claude')).toEqual({ ok: true })
    expect(stillInTab(rows(NOW), 42, '/dev/ttys006', args => /codex/.test(args))).toEqual({ ok: true })
  })

  test('the agent has ended: the tab shows a shell, and the line would run as a command', async () => {
    const after = rows('30 20 ttys004 -zsh')
    const check = stillInTab(after, 40, '/dev/ttys004', 'claude')
    expect(check.ok).toBe(false)
    expect(!check.ok && check.why).toBe('ended')
    expect(!check.ok && check.say).toMatch(/^Not sent: that session has ended/)
  })

  test('the tty now belongs to another tab, or the process number to another program', async () => {
    // The tab was closed; the session lives on elsewhere and a new tab got the device.
    const moved = stillInTab(rows('40 1 ttys009 claude\n77 76 ttys004 vim notes.txt'), 40, '/dev/ttys004', 'claude')
    expect(!moved.ok && moved.why).toBe('moved')
    const detached = stillInTab(rows('40 1 ?? claude'), 40, '/dev/ttys004', 'claude')
    expect(!detached.ok && detached.why).toBe('moved')
    // The process number was reused by a shell on the same device.
    const reused = stillInTab(rows('40 30 ttys004 -zsh'), 40, '/dev/ttys004', 'claude')
    expect(!reused.ok && reused.why).toBe('changed')
    const other = stillInTab(rows('40 30 ttys004 python3 serve.py'), 40, '/dev/ttys004', 'claude')
    expect(!other.ok && other.why).toBe('changed')
    const thrown = stillInTab(rows(NOW), 40, '/dev/ttys004', () => {
      throw new Error('bad test')
    })
    expect(!thrown.ok && thrown.why).toBe('changed')
  })

  test('with nothing to check against, nothing is sent', async () => {
    for (const check of [
      stillInTab(rows(NOW), 0, '/dev/ttys004', 'claude'),
      stillInTab(rows(NOW), 1, '/dev/ttys004', 'claude'),
      stillInTab(rows(NOW), NaN, '/dev/ttys004', 'claude'),
      stillInTab(rows(NOW), 40, undefined, 'claude'),
      stillInTab(rows(NOW), 40, 'ttys004" then', 'claude'),
      // The process list could not be read.
      stillInTab([], 40, '/dev/ttys004', 'claude'),
    ]) {
      expect(check.ok).toBe(false)
      expect(!check.ok && check.why).toBe('unknown')
      expect(!check.ok && check.say.startsWith('Not sent: ')).toBe(true)
    }
    expect(stillInTab(rows(NOW), 40, '/dev/ttys004', '').ok).toBe(false)
  })

  test('which program a command line runs', async () => {
    expect(runsProgram('claude', 'claude')).toBe(true)
    expect(runsProgram('/opt/tools/bin/claude --resume abc', 'claude')).toBe(true)
    expect(runsProgram('node --no-warnings /opt/tools/lib/claude.js -p', 'claude')).toBe(true)
    expect(runsProgram('-zsh', 'zsh')).toBe(false)
    expect(runsProgram('zsh -c claude', 'claude')).toBe(false)
    expect(runsProgram('vim claude', 'claude')).toBe(false)
    expect(runsProgram('claude-helper', 'claude')).toBe(false)
    expect(runsProgram('', 'claude')).toBe(false)
    expect(runsClaude('claude --resume abc')).toBe(true)
    expect(runsClaude('/home/test/.local/share/claude/versions/2.1.0')).toBe(true)
    expect(runsClaude('/home/test/.local/share/claude/versions/2.1.0 --resume abc')).toBe(true)
    expect(runsClaude('-zsh')).toBe(false)
    expect(runsClaude('cat /home/test/.local/share/claude/versions/2.1.0')).toBe(false)
    expect(stillInTab(parsePs('40 30 ttys004 /home/test/.local/share/claude/versions/2.1.0'), 40, '/dev/ttys004', runsClaude)).toEqual({ ok: true })
  })
})
