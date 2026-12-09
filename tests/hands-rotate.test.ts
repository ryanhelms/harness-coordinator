import { expect, test } from 'claude-code/testing'

import { rotateSecret } from '../hooks/hands'
import { isMadeSecret } from '../lib/hands'
import { fingerprint } from '../lib/sign'

// Replacing the secret. Nothing a person can press calls this yet, so it is run here against a
// small stand-in for the engine: a disk whose conditional writes count versions. Synthetic paths.

const FILE = '/state/secret-v2'

function disk(text: string | undefined) {
  const it = { text, version: text === undefined ? 0 : 1, race: undefined as string | undefined }
  const $ = {
    clock: { now: async () => 1000 },
    process: { run: async () => ({ exitCode: 1, stdout: '' }) },
    fs: {
      read: async (path: string) => {
        if (path !== FILE || it.text === undefined) throw new Error('missing')
        return it.text
      },
      stat: async (path: string) => {
        if (path !== FILE || it.text === undefined) throw new Error('missing')
        return { version: it.version }
      },
      write: async (path: string, made: string, options: { ifVersion: number }) => {
        // Another session replaces it between this one's look and its write.
        if (it.race !== undefined) {
          it.text = it.race
          it.version++
          it.race = undefined
        }
        if (path !== FILE || options.ifVersion !== it.version) return { isSet: false, version: it.version }
        it.text = made
        it.version++
        return { isSet: true, version: it.version }
      },
    },
  }
  return { it, $: $ as never }
}

const stateWith = (secret: string | undefined) => ({ dir: '/state', hands: { secret, watchers: new Map() } })

test('rotating writes a new secret in place of the old one, and this session holds it at once', async () => {
  const { it, $ } = disk('the-first-secret')
  const state = stateWith('the-first-secret')
  const print = await rotateSecret($, state as never)
  expect(isMadeSecret(it.text)).toBe(true)
  expect(state.hands.secret).toBe(it.text)
  expect(print).toBe(fingerprint(it.text ?? ''))
  // Again: another new one.
  const before = it.text
  expect(await rotateSecret($, state as never)).toBe(fingerprint(it.text ?? ''))
  expect(it.text).not.toBe(before)
})

test('two sessions rotating at once end with one secret: the loser takes the winner\'s', async () => {
  const { it, $ } = disk('the-first-secret')
  const winner = `v2.${'cd'.repeat(32)}`
  it.race = winner
  const state = stateWith('the-first-secret')
  expect(await rotateSecret($, state as never)).toBe(fingerprint(winner))
  expect(it.text).toBe(winner)
  expect(state.hands.secret).toBe(winner)
})

test('rotating with no secret file yet makes one; with no state folder it does nothing', async () => {
  const { it, $ } = disk(undefined)
  const state = stateWith(undefined)
  expect(await rotateSecret($, state as never)).toBeDefined()
  expect(isMadeSecret(it.text)).toBe(true)
  expect(await rotateSecret($, { hands: { watchers: new Map() } } as never)).toBeUndefined()
})
