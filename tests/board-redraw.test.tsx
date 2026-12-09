import { expect, mock, test } from 'claude-code/testing'

import { PANE, RUN, START } from './support/constants'
import { machine, type Agent, type Engine, type On } from './support/machine'

// The board is drawn again only when something it shows has changed. Counted
// over a minute of the test's clock, with the live view closed and open.
// Names and folders are synthetic.

const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'working', startedAt: 2 },
  { pid: 300, cwd: '/work/app', sessionId: 's-3', name: 'worker-c', status: 'working', startedAt: 3 },
]
// worker-c runs in a tmux pane of its own.
const PS = '90 1 -zsh\n100 90 claude\n200 1 claude\n95 1 -zsh\n300 95 claude'
const PANES = 'alpha\t1\t%1\t90\t0\t/work/app\nbeta\t1\t%2\t95\t0\t/work/app'

/** Draws of the board, and writes of each atom, over 60 seconds of the clock. Each draw reads `nav` first. */
async function minute($: Engine, on: On, surface: 'terminal' | 'desktop', open: string, screens: 'still' | 'moving') {
  const clock = mock.clock(on)
  const pc = machine(on, { agents: AGENTS.map(agent => ({ ...agent })), ps: PS, panes: PANES })
  if (screens === 'moving') pc.it.screenOf = count => `screen ${count}`
  let draws = 0
  const writes: Record<string, number> = {}
  on('state.get', (_, e, next) => {
    if (e.key === 'nav') draws++
    return next(e)
  })
  on('state.set', (_, e, next) => {
    writes[e.key] = (writes[e.key] ?? 0) + 1
    return next(e)
  })
  await $.session.start({ ...START, surface })
  await clock.settle()
  await $.command.run({ ...RUN, command: 'agent-board', args: open })
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface })
  await clock.settle()
  draws = 0
  for (const key of Object.keys(writes)) delete writes[key]
  for (let step = 0; step < 300; step++) await clock.advance(200)
  await ui.unmount()
  return { draws, writes }
}

for (const surface of ['terminal', 'desktop'] as const) {
  for (const open of ['', 'worker-c']) {
    test(`a quiet minute${open ? ' with the live view open on a still screen' : ''}: the board is drawn once per scan and no more, on ${surface}`, async ($, on) => {
      const { draws, writes } = await minute($, on, surface, open, 'still')
      // Measured: 2 scans in the minute and 2 draws, on both surfaces, open or closed;
      // desktop draws once more for the live view's first frame.
      expect(writes.snapshot).toBe(2)
      expect(draws).toBeLessThanOrEqual((writes.snapshot ?? 0) + (writes.frame ?? 0))
      // Nothing that did not change is written: not the place on the board, not the leases, not the offer.
      expect({ nav: writes.nav ?? 0, leases: writes.leases ?? 0, offer: writes.offer ?? 0 }).toEqual({ nav: 0, leases: 0, offer: 0 })
    })
  }
}

test('a changing screen in the live view is repainted in place on the terminal: the board is not drawn for it', async ($, on) => {
  const { draws, writes } = await minute($, on, 'terminal', 'worker-c', 'moving')
  expect(writes.frame ?? 0).toBe(0)
  expect(draws).toBeLessThanOrEqual(writes.snapshot ?? 0)
})

test('desktop draws the board once for each new frame of a changing screen, and no more', async ($, on) => {
  const { draws, writes } = await minute($, on, 'desktop', 'worker-c', 'moving')
  // Measured: 61 frames and 2 scans gave 63 draws.
  expect(writes.frame ?? 0).toBeGreaterThan(0)
  expect(draws).toBeLessThanOrEqual((writes.frame ?? 0) + (writes.snapshot ?? 0))
})
