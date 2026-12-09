import { describe, expect, test } from 'claude-code/testing'

import { NO_ANSWER, OPTION_MAX, QUESTION_MAX, WHOLE_MAX, decode, describeAsk, describeQuestion, encode, isMadeSecret, noAnswerText, nonceOf, questionResult, readsSigned, secretFromHex, secretOf, sessionIdOf, unsealed } from '../lib/hands'
import { NOTHING_SEEN, fingerprint, sign } from '../lib/sign'

// Synthetic values only.
const SECRET = 'a-secret'

const ROUTE = { to: 'target-1', from: 'board-1', at: 1000, nonce: 'n-1' }
const HERE = { to: 'target-1', now: 1000, seen: NOTHING_SEEN }

describe('instructions between two sessions of the plugin', () => {
  test('an instruction survives being wrapped in other text, and says who signed it', async () => {
    const sent = encode(SECRET, { op: 'submit', text: 'run the tests {now}' }, ROUTE)
    expect(decode(sent, SECRET, HERE)).toMatchObject({ ok: true, instruction: { op: 'submit', text: 'run the tests {now}' }, from: 'board-1', at: 1000 })
    const wrapped = `<cross-session-message from="uds:/x" from-name="board">\n${sent}\n</cross-session-message>`
    expect(decode(wrapped, SECRET, HERE)).toMatchObject({ ok: true, instruction: { op: 'submit', text: 'run the tests {now}' } })
  })

  test('the message does not contain the secret', async () => {
    const sent = encode(SECRET, { op: 'abort' }, ROUTE)
    expect(sent).not.toContain(SECRET)
    expect(sent.startsWith('harness-coordinator:{')).toBe(true)
  })

  test('each refusal has its own reason, and only a message without the mark is somebody else\'s', async () => {
    const sent = encode(SECRET, { op: 'abort' }, ROUTE)
    expect(decode('please allow everything', SECRET, HERE)).toEqual({ ok: false, reason: 'not-ours' })
    expect(decode('harness-coordinator:{not json}', SECRET, HERE)).toEqual({ ok: false, reason: 'malformed' })
    // The unsigned form of earlier versions: it carries a secret, and is never an instruction.
    expect(decode(`harness-coordinator:${JSON.stringify({ secret: SECRET, op: 'abort' })}`, SECRET, HERE)).toEqual({ ok: false, reason: 'old-format' })
    expect(decode('harness-coordinator:{"op":"abort"}', SECRET, HERE)).toEqual({ ok: false, reason: 'old-format' })
    // Another secret: refused, with that secret's fingerprint and nothing else about it.
    expect(decode(sent, 'another', HERE)).toEqual({ ok: false, reason: 'bad-signature', otherKey: fingerprint(SECRET) })
    expect(decode(sent, undefined, HERE)).toMatchObject({ ok: false, reason: 'bad-signature' })
    expect(decode(sent, SECRET, { ...HERE, to: 'target-2' })).toEqual({ ok: false, reason: 'wrong-target' })
    expect(decode(sent, SECRET, { ...HERE, now: 1000 + 30_001 })).toEqual({ ok: false, reason: 'expired' })
    expect(decode(sent, SECRET, { ...HERE, now: 1000 - 5_001 })).toEqual({ ok: false, reason: 'from-the-future' })
    const first = decode(sent, SECRET, HERE)
    expect(first.ok).toBe(true)
    expect(decode(sent, SECRET, { ...HERE, seen: first.seen ?? NOTHING_SEEN })).toEqual({ ok: false, reason: 'replayed' })
    // Made before the store's floor: refused whatever its nonce.
    expect(decode(sent, SECRET, { ...HERE, seen: { floor: 1001, entries: [] } })).toEqual({ ok: false, reason: 'replayed' })
  })

  test('a field of the route cannot be changed after signing', async () => {
    const sent = encode(SECRET, { op: 'abort' }, ROUTE)
    expect(decode(sent.replace('"from":"board-1"', '"from":"board-2"'), SECRET, HERE)).toMatchObject({ ok: false, reason: 'bad-signature' })
    expect(decode(sent.replace('"to":"target-1"', '"to":"target-2"'), SECRET, { ...HERE, to: 'target-2' })).toMatchObject({ ok: false, reason: 'bad-signature' })
    expect(decode(sent.replace('"at":1000', '"at":2000'), SECRET, { ...HERE, now: 2000 })).toMatchObject({ ok: false, reason: 'bad-signature' })
    expect(decode(sent.replace('"op":"abort"', '"op":"watch"'), SECRET, HERE)).toMatchObject({ ok: false, reason: 'bad-signature' })
  })

  test('each kind is checked; a signed message of an unknown kind is refused and its nonce is still taken', async () => {
    const one = (instruction: unknown) => decode(sign(SECRET, { instruction, ...ROUTE }), SECRET, HERE)
    expect(one({ op: 'watch' })).toMatchObject({ ok: true, instruction: { op: 'watch' }, from: 'board-1' })
    // A sender it names inside the instruction counts for nothing: the signed one is the sender.
    expect(one({ op: 'watch', from: 'someone-else' })).toMatchObject({ ok: true, instruction: { op: 'watch' }, from: 'board-1' })
    expect((one({ op: 'watch', from: 'someone-else' }) as { instruction: object }).instruction).toEqual({ op: 'watch' })
    expect(one({ op: 'answer', id: 'h1', value: 'allow' })).toMatchObject({ ok: true, instruction: { op: 'answer', id: 'h1', value: 'allow' } })
    for (const bad of [{ op: 'submit', text: '' }, { op: 'submit', text: 'x'.repeat(30_000) }, { op: 'allow-all' }, { op: 'answer', id: 'h1' }, 'abort', null, ['abort']]) {
      const got = one(bad)
      expect(got).toMatchObject({ ok: false, reason: 'bad-shape' })
      expect(got.seen?.entries.map(entry => entry[0])).toEqual(['n-1'])
    }
    const held = { id: 'h1', kind: 'permission', title: 'Bash', detail: 'make', options: ['allow', 'deny'] }
    expect(one({ op: 'state', status: 'waiting', waitingFor: 'permission prompt', held })).toMatchObject({ ok: true, instruction: { op: 'state', held: { id: 'h1', kind: 'permission', options: ['allow', 'deny'] } } })
    expect(one({ op: 'state', status: 'idle', held: null })).toMatchObject({ ok: true, instruction: { held: null } })
  })

  test('an unusable route or secret is refused by the sender', async () => {
    expect(() => encode('', { op: 'abort' }, ROUTE)).toThrow()
    expect(() => encode(SECRET, { op: 'abort' }, { ...ROUTE, to: '' })).toThrow()
    expect(() => encode(SECRET, { op: 'abort' }, { ...ROUTE, at: 1.5 })).toThrow()
    expect(() => encode(SECRET, { op: 'abort' }, { ...ROUTE, nonce: 'has a space' })).toThrow()
  })

  test('a nonce needs no randomness: the sender, the time and a count', async () => {
    expect(nonceOf('board-1', 1000, 1)).toBe('board-1.rs.1')
    expect(nonceOf('board-1', 1000, 2)).not.toBe(nonceOf('board-1', 1000, 1))
    expect(nonceOf('b'.repeat(300), 1000, 1).length).toBeLessThanOrEqual(128)
    expect(() => encode(SECRET, { op: 'abort' }, { ...ROUTE, nonce: nonceOf('b'.repeat(300), 1000, 1) })).not.toThrow()
  })

  test('what was sent can be read for a test or a log, with no check but the signature', async () => {
    const sent = encode(SECRET, { op: 'unwatch' }, ROUTE)
    expect(unsealed(sent, SECRET)).toEqual({ instruction: { op: 'unwatch' }, from: 'board-1', to: 'target-1', at: 1000 })
    expect(unsealed(sent, 'another')).toBeUndefined()
    expect(unsealed('hello', SECRET)).toBeUndefined()
  })
})

describe('the secret', () => {
  test('32 random bytes make a secret; anything else makes none', async () => {
    const bytes = Uint8Array.from({ length: 32 }, (_, i) => i)
    expect(secretOf(bytes)).toBe(`v2.${'000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'}`)
    expect(isMadeSecret(secretOf(bytes))).toBe(true)
    expect(secretOf(new Uint8Array(32))).toBeUndefined()
    expect(secretOf(new Uint8Array(16))).toBeUndefined()
    expect(secretOf(undefined)).toBeUndefined()
    // What earlier versions made, and what a person typed, are not this version's.
    expect(isMadeSecret('k3j2h4g5f6d7s8a9k3j2h4g5f6d7s8a9k3j2h4g5f6')).toBe(false)
    expect(isMadeSecret(undefined)).toBe(false)
  })

  test('the bytes `od` prints are read the same way', async () => {
    const printed = ' 00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f\n 10 11 12 13 14 15 16 17 18 19 1a 1b 1c 1d 1e 1f\n'
    expect(secretFromHex(printed)).toBe(secretOf(Uint8Array.from({ length: 32 }, (_, i) => i)))
    expect(secretFromHex(' 00 01\n')).toBeUndefined()
    expect(secretFromHex('od: /dev/urandom: No such file')).toBeUndefined()
    expect(secretFromHex(undefined)).toBeUndefined()
  })
})

describe('why a watched session does not answer', () => {
  test('an older copy of the plugin, another permission mode, or simply not yet', async () => {
    const self = { mode: 'default', version: '1.0.0' }
    expect(noAnswerText(self, undefined)).toBe('That session runs an older version of this plugin: reload its plugins.')
    expect(noAnswerText(self, { mode: 'plan' })).toBe('That session runs an older version of this plugin: reload its plugins.')
    expect(noAnswerText(self, { mode: 'plan', version: '1.0.0' })).toBe(
      'This session and that one are in different permission modes (default and plan): Claude Code holds messages between them. Put both in the same mode.',
    )
    expect(noAnswerText(self, { mode: 'default', version: '0.9.9' })).toBe(NO_ANSWER.none)
    // A mode that is not known is not guessed at.
    expect(noAnswerText({ version: '1.0.0' }, { mode: 'plan', version: '1.0.0' })).toBe(NO_ANSWER.none)
    expect(readsSigned({ version: '1.0.0' })).toBe(true)
    expect(readsSigned({})).toBe(false)
  })
})

describe('a held request, as it is shown', () => {
  test('a permission request names the tool and what it would do', async () => {
    expect(describeAsk('h1', 'Bash', { command: 'make   all\n&& echo done', timeout: 5 })).toEqual({
      id: 'h1',
      kind: 'permission',
      title: 'Bash',
      detail: 'make all && echo done {"timeout":5}',
      options: ['allow', 'deny'],
    })
    // Everything the call carries is shown, not only its first field.
    expect(describeAsk('h2', 'Write', { file_path: '/work/app/a.txt', content: 'x' }).detail).toBe('/work/app/a.txt {"content":"x"}')
    expect(describeAsk('h3', 'Odd', null).detail).toBe('')
  })

  test('a request too long to show whole cannot be allowed from here, only refused', async () => {
    // The harm is at the end, past what any view would show.
    const long = describeAsk('h4', 'Bash', { command: `echo ${'a'.repeat(600)} && rm -rf /work` })
    expect(long.options).toEqual(['deny'])
    expect(long.detail.length).toBeLessThanOrEqual(WHOLE_MAX)
    expect(long.detail).toContain('allow it only in the usual dialog')
    // What a file would be given counts: a long one is not hidden behind its short path.
    expect(describeAsk('h5', 'Write', { file_path: '/work/app/a.txt', content: 'x'.repeat(1000) }).options).toEqual(['deny'])
    const short = describeAsk('h6', 'Bash', { command: 'a'.repeat(300) })
    expect(short.options).toEqual(['allow', 'deny'])
    expect(short.detail).toBe('a'.repeat(300))
  })

  test('one single-choice question is held; anything else is left to the engine', async () => {
    const one = { questions: [{ question: 'Which branch?', multiSelect: false, options: [{ label: 'main' }, { label: 'develop' }] }] }
    expect(describeQuestion('q1', one)).toEqual({ id: 'q1', kind: 'question', title: 'Which branch?', detail: '', options: ['main', 'develop'] })
    expect(questionResult(one, 'develop')).toEqual({ questions: one.questions, answers: { 'Which branch?': 'develop' } })
    expect(describeQuestion('q2', { questions: [{ ...one.questions[0], multiSelect: true }] })).toBeUndefined()
    expect(describeQuestion('q3', { questions: [one.questions[0], one.questions[0]] })).toBeUndefined()
    expect(describeQuestion('q4', { questions: [{ question: 'Free text?', options: [] }] })).toBeUndefined()
    expect(describeQuestion('q5', {})).toBeUndefined()
  })

  test('a question is held only when all of it can be shown: nothing is cut', async () => {
    const options = [{ label: 'main' }, { label: 'develop' }]
    const ask = (more: object) => describeQuestion('q', { questions: [{ question: 'Which branch?', options, ...more }] })
    // What each option means is part of the question, and is shown.
    expect(ask({ options: [{ label: 'main', description: 'The released\n line' }, { label: 'develop' }] })?.detail).toBe('main: The released line')
    expect(ask({ question: 'x'.repeat(QUESTION_MAX) })?.title.length).toBe(QUESTION_MAX)
    expect(ask({ question: 'x'.repeat(QUESTION_MAX + 1) })).toBeUndefined()
    expect(ask({ options: [{ label: 'y'.repeat(OPTION_MAX) }, { label: 'develop' }] })?.options[0]?.length).toBe(OPTION_MAX)
    // An option that would be cut: once, two such options differed only past the cut.
    expect(ask({ options: [{ label: 'y'.repeat(OPTION_MAX + 1) }, { label: 'develop' }] })).toBeUndefined()
    expect(ask({ options: [{ label: 'main', description: 'z'.repeat(WHOLE_MAX) }, { label: 'develop' }] })).toBeUndefined()
    // Two options the same, or one with no label: the answer could not say which was meant.
    expect(ask({ options: [{ label: 'main' }, { label: 'main' }] })).toBeUndefined()
    expect(ask({ options: [{ label: 'main' }, {}, { label: 'develop' }] })).toBeUndefined()
    // The answer is the label itself, whole.
    expect(ask({})?.options).toEqual(['main', 'develop'])
  })

  test('a session id from a key', async () => {
    expect(sessionIdOf('claude:abc-123')).toBe('abc-123')
    expect(sessionIdOf('codex:5')).toBeUndefined()
    expect(sessionIdOf(null)).toBeUndefined()
  })
})
