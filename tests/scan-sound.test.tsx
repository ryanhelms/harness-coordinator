import { describe, expect, mock, test } from 'claude-code/testing'

import { mergeSettings } from '../lib/config'
import { defaultSettings } from '../lib/discover'
import { SPOKEN_MAX, noticeSound } from '../lib/notify'
import { START } from './support/constants'
import { machine, type Agent, type Engine, type MachineOptions, type On } from './support/machine'

// A sound when a session needs the person: off unless the person's own config turns it on, and
// played by the one session that tells the notice, through the engine's own audio. No program is
// named and no shell runs, so what is checked is the exact `audio.play` and `audio.speak` the
// engine is handed. Synthetic names and folders only.

const TWO: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'working', startedAt: 2 },
]

/** worker-b starts waiting after the first round; this session is the one that tells it. */
async function waitOnce($: Engine, on: On, more: Partial<MachineOptions>) {
  const clock = mock.clock(on)
  const agents = TWO.map(agent => ({ ...agent }))
  const pc = machine(on, { agents, ...more })
  await $.session.start(START)
  await clock.settle()
  agents[1]!.status = 'waiting'
  await clock.advance(30_000)
  expect(pc.notifications).toEqual(['claude worker-b needs you'])
  return pc
}

test('no sound by default', async ($, on) => {
  const pc = await waitOnce($, on, {})
  expect(pc.sounds).toEqual([])
})

test('a chime, from the person\'s own config: one WAV clip, handed to the engine as bytes', async ($, on) => {
  const pc = await waitOnce($, on, { ownConfig: { notify: { sound: 'chime' } } })
  expect(pc.sounds).toHaveLength(1)
  const sound = pc.sounds[0] as { kind: string; clip: { base64: string; mime: string; asset?: string; url?: string } }
  expect(sound.kind).toBe('play')
  expect(sound.clip.mime).toBe('audio/wav')
  // "RIFF....WAVE": a WAV file, carried whole; no file path and no URL.
  expect(sound.clip.base64.startsWith('UklGR')).toBe(true)
  expect(sound.clip.base64.slice(8, 16)).toBe('AABXQVZF')
  expect(sound.clip.asset).toBeUndefined()
  expect(sound.clip.url).toBeUndefined()
})

test('speech, from the person\'s own config: one short line, as an argument, with no voice named', async ($, on) => {
  const pc = await waitOnce($, on, { ownConfig: { notify: { sound: 'speak' } } })
  expect(pc.sounds).toEqual([{ kind: 'speak', text: 'claude worker-b needs you' }])
})

test('a repo file cannot turn a sound on', async ($, on) => {
  const pc = await waitOnce($, on, { repoConfig: { notify: { sound: 'speak' } } })
  expect(pc.sounds).toEqual([])
})

test('notifying turned off: no notice and no sound', async ($, on) => {
  const clock = mock.clock(on)
  const agents = TWO.map(agent => ({ ...agent }))
  const pc = machine(on, { agents, ownConfig: { notify: { enabled: false, sound: 'chime' } } })
  await $.session.start(START)
  await clock.settle()
  agents[1]!.status = 'waiting'
  await clock.advance(30_000)
  expect(pc.notifications).toEqual([])
  expect(pc.sounds).toEqual([])
})

describe('the settings and the line spoken', () => {
  test('`notify` as a boolean still works, and as an object sets the sound and the reminder', async () => {
    expect(mergeSettings([{ notify: false }], ['user']).notify).toBe(false)
    const own = mergeSettings([{ notify: { sound: 'chime', reminderMinutes: 5 } }], ['user'])
    expect(own.notify).toBe(true)
    expect(own.notice).toEqual({ sound: 'chime', reminderMinutes: 5 })
    expect(defaultSettings().notice).toEqual({ sound: 'off', reminderMinutes: 10 })
    // A repo may set the reminder (it is data) but not the sound; nonsense is ignored.
    const repo = mergeSettings([{ notify: { sound: 'speak', reminderMinutes: 0 } }], ['repo'])
    expect(repo.notice).toEqual({ sound: 'off', reminderMinutes: 0 })
    expect(mergeSettings([{ notify: { sound: 'loud', reminderMinutes: -3 } }], ['user']).notice).toEqual({ sound: 'off', reminderMinutes: 0 })
    // The person's own choice stays when a repo file tries another.
    expect(mergeSettings([{ notify: { sound: 'chime' } }, { notify: { sound: 'off' } }], ['user', 'repo']).notice.sound).toBe('chime')
  })

  test('the line spoken is who needs you, without the detail, control characters or more than its limit', async () => {
    expect(noticeSound('speak', { text: 'claude worker-b needs you: permission prompt' })).toEqual({ kind: 'speak', text: 'claude worker-b needs you' })
    expect(noticeSound('speak', { text: 'claude a\u0007b\nc needs you' })).toEqual({ kind: 'speak', text: 'claude a b c needs you' })
    const long = noticeSound('speak', { text: `claude ${'x'.repeat(200)} needs you` })
    expect(long?.kind === 'speak' && long.text.length).toBe(SPOKEN_MAX)
    expect(noticeSound('off', { text: 'claude a needs you' })).toBeUndefined()
    expect(noticeSound('speak', { text: '' })).toBeUndefined()
  })
})
