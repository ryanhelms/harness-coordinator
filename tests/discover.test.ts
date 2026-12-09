import { describe, expect, test } from 'claude-code/testing'

import { mergeSettings, parseRaw, repoConfigPaths } from '../lib/config'
import {
  agentKindOf,
  classifyTail,
  defaultSettings,
  findProcessAgents,
  formatSessions,
  paneOf,
  parseClaudeAgents,
  parsePs,
  parseTmuxPanes,
  summaryLine,
} from '../lib/discover'

// Synthetic names and folders only: nothing here is taken from a real project.
const CLAUDE_JSON = JSON.stringify([
  { pid: 100, cwd: '/work/app', kind: 'interactive', sessionId: 's-1', name: 'worker-a', status: 'idle' },
  { pid: 200, cwd: '/work/lib', kind: 'interactive', sessionId: 's-2', name: 'worker-b', status: 'waiting', waitingFor: 'input needed' },
  { pid: 300, cwd: '/work/web', kind: 'interactive', sessionId: 's-3', name: 'worker-c', status: 'working' },
])
const TMUX = ['alpha\t1\t%1\t90\t0\t/work/app', 'beta\t1\t%2\t95\t0\t/work/lib', 'gone\t1\t%3\t99\t1\t/tmp'].join('\n')
const PS = [
  '90 1 -zsh',
  '100 90 claude',
  '95 1 -zsh',
  '96 95 node /usr/local/bin/codex --model x',
  '97 96 /vendor/bin/codex --model x',
  '200 1 claude',
].join('\n')

describe('discovery', () => {
  test('reads the state Claude reports for each session', async () => {
    const list = parseClaudeAgents(CLAUDE_JSON)
    expect(list.map(item => item.state)).toEqual(['idle', 'waiting', 'working'])
    expect(list[1]?.detail).toBe('input needed')
    expect(list[0]?.key).toBe('claude:s-1')
    expect(parseClaudeAgents('not json')).toEqual([])
    expect(parseClaudeAgents('{"a":1}')).toEqual([])
  })

  test('skips a dead tmux pane', async () => {
    const panes = parseTmuxPanes(TMUX)
    expect(panes.map(pane => pane.paneId)).toEqual(['%1', '%2'])
  })

  test('finds the tmux pane a process runs in, through its parents', async () => {
    const rows = parsePs(PS)
    const byPid = new Map(rows.map(row => [row.pid, row]))
    expect(paneOf(100, byPid, parseTmuxPanes(TMUX))?.session).toBe('alpha')
    expect(paneOf(97, byPid, parseTmuxPanes(TMUX))?.session).toBe('beta')
    expect(paneOf(200, byPid, parseTmuxPanes(TMUX))).toBeUndefined()
  })

  test('finds one codex process, not its helper, and not Claude', async () => {
    const found = findProcessAgents(parsePs(PS), defaultSettings())
    expect(found.map(item => `${item.kind}:${item.pid}`)).toEqual(['codex:96'])
  })

  test('finds an agent a user config names', async () => {
    const settings = mergeSettings([{ extraAgents: [{ kind: 'helper', pattern: '^my-agent$' }] }])
    expect(agentKindOf('/opt/bin/my-agent --run', settings)).toBe('helper')
    expect(agentKindOf('python3 /opt/bin/my-agent.py', settings)).toBe('helper')
    expect(agentKindOf('vim notes.txt', settings)).toBeUndefined()
  })
})

describe('reading a screen', () => {
  const settings = defaultSettings()
  test('a permission question is waiting', async () => {
    const screen = 'Run this command?\n Do you want to proceed?\n ❯ 1. Yes\n   2. No'
    expect(classifyTail(screen, settings).state).toBe('waiting')
  })
  test('an interrupt hint is working', async () => {
    expect(classifyTail('thinking...\n(esc to interrupt)', settings).state).toBe('working')
  })
  test('a plain prompt is idle, an empty screen unknown', async () => {
    expect(classifyTail('done\n> ', settings).state).toBe('idle')
    expect(classifyTail('\n\n', settings).state).toBe('unknown')
  })
  test('a screen pattern from config counts', async () => {
    const custom = mergeSettings([{ waiting: ['approve\\?'] }])
    expect(classifyTail('please approve?', custom).state).toBe('waiting')
  })
})

describe('what to tell the person', () => {
  test('the status line counts states and leaves out this session', async () => {
    const list = parseClaudeAgents(CLAUDE_JSON)
    expect(summaryLine(list, 'claude:s-1')).toBe('agents: 1 working, 1 waiting, 0 idle')
    expect(summaryLine([], undefined)).toBeUndefined()
  })

  test('the list puts sessions that need you first', async () => {
    const text = formatSessions(parseClaudeAgents(CLAUDE_JSON), 'claude:s-1')
    const lines = text.split('\n')
    expect(lines[0]).toBe('3 agent sessions')
    expect(lines[1]).toContain('waiting')
    expect(lines[3]).toContain('(this session)')
  })
})

describe('settings', () => {
  test('layers merge, numbers are clamped, a bad pattern is skipped', async () => {
    const merged = mergeSettings([
      parseRaw('{"intervalSeconds": 1, "notify": false, "ignore": ["(", "scratch"]}'),
      parseRaw('{"stalledScans": 5}'),
    ])
    expect(merged.intervalSeconds).toBe(5)
    expect(merged.notify).toBe(false)
    expect(merged.stalledScans).toBe(5)
    expect(merged.ignore.length).toBe(1)
    expect(parseRaw('[1]')).toEqual({})
  })

  test('opening a session types into it unless the setting says not to', async () => {
    expect(mergeSettings([]).board.typeOnOpen).toBe(true)
    expect(mergeSettings([{ board: { typeOnOpen: false } }]).board.typeOnOpen).toBe(false)
    expect(mergeSettings([{ board: { typeOnOpen: 'no' } }]).board.typeOnOpen).toBe(true)
    expect(mergeSettings([]).board).toEqual({ typeOnOpen: true, header: true, input: 'auto' })
    expect(mergeSettings([{ board: { header: false, input: 'keys' } }]).board).toEqual({ typeOnOpen: true, header: false, input: 'keys' })
    expect(mergeSettings([{ board: { input: 'touch' } }]).board.input).toBe('auto')
  })

  test('the repo file is looked for in the folder and its parents', async () => {
    expect(repoConfigPaths('/a/b/c')).toEqual([
      '/a/b/c/.harness-coordinator.json',
      '/a/b/.harness-coordinator.json',
      '/a/.harness-coordinator.json',
      '/.harness-coordinator.json',
    ])
  })
})
