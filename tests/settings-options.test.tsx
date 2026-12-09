import { expect, mock, test } from 'claude-code/testing'

import { mergeSettings, rawFromOptions } from '../lib/config'
import { START } from './support/constants'
import { machine, type Agent, type Engine, type MachineOptions, type On } from './support/machine'

// The install screen's settings (the manifest's `userConfig`) are a layer of the person's own
// settings, under their config file. Synthetic names and folders only.

const TWO: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'working', startedAt: 2 },
]

async function waitOnce($: Engine, on: On, more: Partial<MachineOptions> = {}) {
  const clock = mock.clock(on)
  const agents = TWO.map(agent => ({ ...agent }))
  const pc = machine(on, { agents, ...more })
  await $.session.start(START)
  await clock.settle()
  agents[1]!.status = 'waiting'
  await clock.advance(30_000)
  return pc
}

test('the options map to settings, and a value outside the choices is ignored', () => {
  expect(rawFromOptions({ notifications: 'off', sound: 'speak', reminder: '20', scan_seconds: '60' })).toEqual({
    notify: { enabled: false, sound: 'speak', reminderMinutes: 20 },
    intervalSeconds: 60,
  })
  expect(rawFromOptions({ sound: 'siren', reminder: '7', scan_seconds: '1' })).toEqual({})
  expect(rawFromOptions(undefined)).toEqual({})
  // As the person's own layer they may set the sound.
  expect(mergeSettings([rawFromOptions({ sound: 'chime' })], ['user']).notice?.sound).toBe('chime')
})

test('sound chosen on the install screen: the notice is played', { options: { sound: 'speak' } }, async ($, on) => {
  const pc = await waitOnce($, on)
  expect(pc.notifications).toEqual(['claude worker-b needs you'])
  expect(pc.sounds).toEqual([{ kind: 'speak', text: 'claude worker-b needs you' }])
})

test('notifications off on the install screen: no notice', { options: { notifications: 'off' } }, async ($, on) => {
  const pc = await waitOnce($, on)
  expect(pc.notifications).toEqual([])
})

test('the person\'s config file wins over the install screen', { options: { sound: 'speak' } }, async ($, on) => {
  const pc = await waitOnce($, on, { ownConfig: { notify: { sound: 'off' } } })
  expect(pc.sounds).toEqual([])
})
