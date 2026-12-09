import { describe, expect, mock, test } from 'claude-code/testing'

import { defaultSettings, type AgentSession } from '../lib/discover'
import { DEFAULT_POLICY, type Scope, type Snapshot } from '../lib/model'
import { advance } from '../lib/state'
import { boardOnce, buildBoard, safeBgId } from '../lib/views'
import { PANE, RUN, START } from './support/constants'
import { machine } from './support/machine'

// A session in the background (`claude --bg`): a mark on its row, and on its
// Details tab the two commands that read and open it, each with a button that
// copies it. The scan does not fill `background` and `bgId` yet, so the model
// tests build the snapshot by hand, and the board test adds them to the
// snapshot as it is stored.
// Names and folders are synthetic.

const scope: Scope = { id: 'folder:/work/app', name: 'app', root: '/work/app', via: 'folder', policy: DEFAULT_POLICY, declared: [] }
const session = (name: string): AgentSession => ({
  key: `claude:${name}`,
  kind: 'claude',
  name,
  cwd: '/work/app',
  pid: 1,
  startedAt: 1,
  state: 'idle',
  source: 'claude-agents',
})
const plain = advance(undefined, [{ session: session('worker-b'), scope }, { session: session('night-run'), scope }], 'claude:worker-b', 0)
const withBg = (bgId: string): Snapshot => ({
  ...plain,
  sessions: plain.sessions.map(member => (member.name === 'night-run' ? { ...member, background: true as const, bgId } : member)),
})
const input = { leases: [], settings: defaultSettings(), now: 60_000 }

describe('a background session in the board model', () => {
  test('its row is marked, and its id is kept only when it is safe in a command line', async () => {
    const view = buildBoard({ ...input, snapshot: withBg('bg-7f_x'), selected: 'claude:night-run' })
    expect(view.scopes[0]?.rows.find(row => row.name === 'night-run')?.isBackground).toBe(true)
    expect(view.scopes[0]?.rows.find(row => row.name === 'worker-b')?.isBackground).toBeUndefined()
    expect(view.detail?.bgId).toBe('bg-7f_x')
    expect(buildBoard({ ...input, snapshot: withBg('x; rm -rf /'), selected: 'claude:night-run' }).detail?.bgId).toBeUndefined()
    expect([safeBgId('a-b_9'), safeBgId('a b'), safeBgId(''), safeBgId(7)]).toEqual(['a-b_9', undefined, undefined, undefined])
  })

  test('a new id, or the background flag, builds the board again', async () => {
    const first = boardOnce(undefined, { ...input, snapshot: withBg('one') })
    expect(boardOnce(first, { ...input, snapshot: withBg('one') })).toBe(first)
    expect(boardOnce(first, { ...input, snapshot: withBg('two') })).not.toBe(first)
    expect(boardOnce(first, { ...input, snapshot: plain })).not.toBe(first)
  })
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the row says bg, the Details tab copies its two commands, and a new id is drawn, on ${surface}`, async ($, on) => {
    const clock = mock.clock(on)
    const pc = machine(on, {
      agents: [
        { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
        { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'night-run', status: 'idle', startedAt: 2 },
      ],
    })
    // The scan does not fill these yet: the snapshot it writes gains them here, as a scan that did would write it.
    const it = { bgId: 'bg-7f_x' }
    on('state.set', (_, e, next) => {
      // A snapshot is stored with its tag: `{ shape, value }`.
      const stored = e.key === 'snapshot' ? (e.value as { shape: string; value: Snapshot | null } | null) : null
      if (!stored?.value) return next(e)
      const sessions = stored.value.sessions.map(member => (member.name === 'night-run' ? { ...member, background: true as const, bgId: it.bgId } : member))
      return next({ ...e, value: { ...stored, value: { ...stored.value, sessions } } } as never)
    })
    await $.session.start({ ...START, surface })
    await clock.settle()
    await $.command.run({ ...RUN, command: 'agent-board', args: 'night-run' })
    await clock.settle()
    let ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Button', key: 'row:claude:s-2' }))?.text).toMatch(/night-run idle \S+ bg/)
    expect((await ui.find({ type: 'Button', key: 'row:claude:self-id' }))?.text).not.toMatch(/ bg/)
    await ui.press({ key: 'tab-press:details' })
    await ui.unmount()
    ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^claude logs / }))?.text).toBe('claude logs bg-7f_x')
    expect((await ui.find({ type: 'Text', text: /^claude attach / }))?.text).toBe('claude attach bg-7f_x')
    // It is reached with `claude attach`, so the board does not tell the person to restart it in tmux.
    expect(await ui.find({ type: 'Button', key: 'copy-tmux' })).toBeUndefined()
    await ui.press({ key: 'copy-bg-logs' })
    await ui.press({ key: 'copy-bg-attach' })
    expect(pc.copies).toEqual(['claude logs bg-7f_x', 'claude attach bg-7f_x'])
    await ui.unmount()

    // A new id, from the next scan: the board draws it.
    it.bgId = 'bg-9'
    await clock.advance(31_000)
    await clock.settle()
    ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^claude logs / }))?.text).toBe('claude logs bg-9')
    await ui.unmount()
  })
}
