import { expect, mock, test } from 'claude-code/testing'

import { parsePs } from '../lib/discover'
import { terminalOf } from '../lib/terminal'
import { START } from './support/constants'
import { machine, type Agent } from './support/machine'

// A background session (`claude --bg`) runs on a pseudo-terminal Claude Code hosts itself. Its
// process tree can still reach Terminal.app, through the shell that started Claude Code's daemon,
// but no tab shows it: the board must not offer to type into, read or raise a tab for it.
// Synthetic names and folders only.

const PS = [
  '10 1 ?? /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal',
  '20 10 ttys004 login -pf someone',
  '30 20 ttys004 -zsh',
  '100 30 ttys004 claude daemon run --origin transient',
  '110 100 ?? claude bg-pty-host --bg-pty-host /tmp/host.sock 200 50',
  '120 110 ttys087 claude bg-spare --bg-spare /tmp/spare.sock',
  '40 30 ttys004 claude',
].join('\n')

test('a process under Claude Code\'s own terminal host has no terminal program, whatever is above the host', () => {
  const byPid = new Map(parsePs(PS).map(row => [row.pid, row]))
  expect(terminalOf(120, byPid)).toEqual({})
  // A session typed in a Terminal.app tab is still found.
  expect(terminalOf(40, byPid)).toEqual({ tty: '/dev/ttys004', terminal: 'terminal-app' })
})

test('a background session gets no terminal tab, even when its process sits under Terminal.app', async ($, on) => {
  const clock = mock.clock(on)
  const agents = [
    { pid: 40, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
    // Its process sits straight under the Terminal.app shell here: only the background mark tells.
    { pid: 50, cwd: '/work/app', sessionId: 'bg-1', name: 'night-run', status: 'idle', startedAt: 2, kind: 'background', id: 'a1b2c3d4' } as Agent,
  ]
  const pc = machine(on, { agents, ps: `${PS}\n50 30 ttys004 claude` })
  await $.session.start(START)
  await clock.settle()
  const night = pc.snapshot()?.sessions.find(member => member.key === 'claude:bg-1')
  expect(night).toMatchObject({ background: true, bgId: 'a1b2c3d4' })
  expect(night?.terminal).toBeUndefined()
  expect(night?.tty).toBeUndefined()
})
