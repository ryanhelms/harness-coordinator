import { expect, mock, test } from 'claude-code/testing'

import { PANE, RUN, START } from './support/constants'
import { machine, type Agent } from './support/machine'

// What a waiting session waits for, in the queue and in the list, and the
// order of the queue: what can be answered from the board first, then the
// longest wait. Names and folders are synthetic.

// `waitingFor` is what `claude agents` says a waiting session waits for.
const AGENTS = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'far-away', status: 'idle', startedAt: 2 },
  { pid: 300, cwd: '/work/app', sessionId: 's-3', name: 'in-tmux', status: 'idle', startedAt: 3 },
] as (Agent & { waitingFor?: string })[]
// in-tmux runs in a tmux pane, which the board can type into; far-away runs where it cannot.
const PS = '100 1 claude\n200 1 claude\n95 1 -zsh\n300 95 claude'
const PANES = 'beta\t1\t%2\t95\t0\t/work/app'

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the queue puts what can be answered here first, and says what each waits for, on ${surface}`, async ($, on) => {
    const clock = mock.clock(on)
    const pc = machine(on, { agents: AGENTS.map(agent => ({ ...agent })), ps: PS, panes: PANES })
    await $.session.start(START)
    await clock.settle()

    // far-away has waited longer, but cannot be answered from the board.
    Object.assign(pc.it.agents[1] as object, { status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(3 * 60_000)
    Object.assign(pc.it.agents[2] as object, { status: 'waiting', waitingFor: 'a question' })
    await clock.advance(60_000)
    await $.command.run({ ...RUN, command: 'agent-board', args: '' })
    await clock.settle()

    const ui = await $.ui.mount({ ...PANE, surface })
    const queue = (await ui.findAll({ type: 'Button' })).filter(button => button.key?.startsWith('queue:'))
    expect(queue.map(button => button.key)).toEqual(['queue:claude:s-3', 'queue:claude:s-2'])
    expect(queue[0]?.text).toMatch(/in-tmux waiting (<1m|1m) · a question$/)
    expect(queue[1]?.text).toMatch(/far-away waiting [34]m · permission prompt$/)

    // The list says it too, on the session's own row: the tree shows it without opening anything.
    expect((await ui.find({ type: 'Button', key: 'row:claude:s-2' }))?.text).toMatch(/far-away waiting [34]m · permission prompt /)
    expect((await ui.find({ type: 'Button', key: 'row:claude:s-3' }))?.text).toMatch(/in-tmux waiting (<1m|1m) · a question /)
    await ui.unmount()
  })
}
