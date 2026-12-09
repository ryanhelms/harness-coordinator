import { describe, expect, test } from 'claude-code/testing'

import {
  MARK,
  MAX_AGE_MS,
  MAX_BODY,
  MAX_SKEW_MS,
  NOTHING_SEEN,
  SEEN_CAP,
  VERSION,
  canonical,
  deriveKey,
  fingerprint,
  hmacSha256,
  remember,
  sameText,
  sha256,
  sign,
  toHex,
  utf8,
  utf8Manual,
  verify,
  type Envelope,
  type Expect,
  type Refusal,
  type Seen,
  type Verified,
} from '../lib/sign'

// Synthetic values only.
const SECRET = 'a-synthetic-secret-for-tests'
const NOW = 1_800_000_000_000
const ME = 'session-b'

const envelope = (over: Partial<Envelope> = {}): Envelope => ({
  instruction: { op: 'answer', id: 'h1', value: 'allow' },
  to: ME,
  from: 'session-a',
  at: NOW,
  nonce: 'n-1',
  ...over,
})
const expecting = (over: Partial<Expect> = {}): Expect => ({ to: ME, now: NOW, maxAgeMs: MAX_AGE_MS, maxSkewMs: MAX_SKEW_MS, seen: NOTHING_SEEN, ...over })

const reasonOf = (result: Verified): Refusal | undefined => (result.ok ? undefined : result.reason)
const check = (message: string, over: Partial<Expect> = {}) => reasonOf(verify(message, SECRET, expecting(over)))

/** The JSON of a signed message, to change and send again. */
const fieldsOf = (message: string) => JSON.parse(message.slice(MARK.length)) as Record<string, unknown>
const messageOf = (fields: Record<string, unknown>) => `${MARK}${JSON.stringify(fields)}`

const bytes = (hex: string) => new Uint8Array((hex.match(/../g) ?? []).map(pair => parseInt(pair, 16)))
const ascii = (text: string) => Uint8Array.from(text, char => char.charCodeAt(0))
const filled = (length: number, byte: number) => new Uint8Array(length).fill(byte)

function thrown(run: () => unknown): string | undefined {
  try {
    run()
  } catch (error) {
    return error instanceof TypeError ? error.message : `not a TypeError: ${String(error)}`
  }
  return undefined
}

describe('SHA-256 (FIPS 180-4 vectors)', () => {
  test('the empty message, "abc", and the two-block messages', async () => {
    expect(toHex(sha256(ascii('')))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(toHex(sha256(ascii('abc')))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(toHex(sha256(ascii('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')))).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1')
    expect(toHex(sha256(ascii('abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu')))).toBe(
      'cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1',
    )
  })

  test('lengths on each side of the padding boundary', async () => {
    // 55 bytes is the most that fits one block with its padding; 56 needs a second.
    expect(toHex(sha256(filled(55, 0x61)))).toBe('9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318')
    expect(toHex(sha256(filled(56, 0x61)))).toBe('b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a')
    expect(toHex(sha256(filled(64, 0x61)))).toBe('ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb')
  })

  test('a long input: the "a" repeated, scaled down from the million of the standard', async () => {
    expect(toHex(sha256(filled(1_000, 0x61)))).toBe('41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3')
    expect(toHex(sha256(filled(100_000, 0x61)))).toBe('6d1cf22d7cc09b085dfc25ee1a1f3ae0265804c607bc2074ad253bcc82fd81ee')
  })

  test('the input is not changed, and the same input gives the same digest', async () => {
    const input = ascii('abc')
    const first = toHex(sha256(input))
    expect(Array.from(input)).toEqual([0x61, 0x62, 0x63])
    expect(toHex(sha256(input))).toBe(first)
  })
})

describe('HMAC-SHA-256 (RFC 4231 vectors)', () => {
  test('test cases 1 to 4', async () => {
    expect(toHex(hmacSha256(filled(20, 0x0b), ascii('Hi There')))).toBe('b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7')
    expect(toHex(hmacSha256(ascii('Jefe'), ascii('what do ya want for nothing?')))).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843')
    expect(toHex(hmacSha256(filled(20, 0xaa), filled(50, 0xdd)))).toBe('773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe')
    expect(toHex(hmacSha256(bytes('0102030405060708090a0b0c0d0e0f10111213141516171819'), filled(50, 0xcd)))).toBe(
      '82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b',
    )
  })

  test('test case 5, whose published output is the first 128 bits', async () => {
    expect(toHex(hmacSha256(filled(20, 0x0c), ascii('Test With Truncation'))).slice(0, 32)).toBe('a3b6167473100ee06e0c796c2955552b')
  })

  test('test cases 6 and 7: a key longer than a block is hashed first', async () => {
    const key = filled(131, 0xaa)
    expect(toHex(hmacSha256(key, ascii('Test Using Larger Than Block-Size Key - Hash Key First')))).toBe('60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54')
    expect(
      toHex(hmacSha256(key, ascii('This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm.'))),
    ).toBe('9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2')
  })

  test('a key of exactly one block is used as it is', async () => {
    const key = filled(64, 0x11)
    expect(toHex(hmacSha256(key, ascii('x')))).not.toBe(toHex(hmacSha256(sha256(key), ascii('x'))))
  })

  test('text goes in as UTF-8', async () => {
    expect(toHex(hmacSha256(utf8('k'), utf8('héllo 😀')))).toBe('f7203fd2b5689cf4b3ac2d69b0f05295fc1ccc4a47d6070009df829ea32c82cd')
  })
})

describe('UTF-8', () => {
  const samples = ['', 'abc', 'é', 'ß→€', '한글', '😀', 'a😀b', '\u0000\u007f\u0080߿ࠀ￿', '\ud83d', '\ude00', 'x\ud83dy', '\ude00\ud83d', '\ud83d😀']

  test('the hand-written encoder gives the published bytes', async () => {
    expect(Array.from(utf8Manual('abc'))).toEqual([0x61, 0x62, 0x63])
    expect(Array.from(utf8Manual('é'))).toEqual([0xc3, 0xa9])
    expect(Array.from(utf8Manual('€'))).toEqual([0xe2, 0x82, 0xac])
    expect(Array.from(utf8Manual('😀'))).toEqual([0xf0, 0x9f, 0x98, 0x80])
    expect(Array.from(utf8Manual('߿ࠀ'))).toEqual([0xdf, 0xbf, 0xe0, 0xa0, 0x80])
    // A lone surrogate becomes U+FFFD.
    expect(Array.from(utf8Manual('\ud83d'))).toEqual([0xef, 0xbf, 0xbd])
    expect(Array.from(utf8Manual('x\ude00'))).toEqual([0x78, 0xef, 0xbf, 0xbd])
  })

  test('with TextEncoder present, both paths agree', async () => {
    const Found = (globalThis as { TextEncoder?: new () => { encode(text: string): Uint8Array } }).TextEncoder
    for (const sample of samples) {
      expect(Array.from(utf8(sample))).toEqual(Array.from(utf8Manual(sample)))
      if (Found) expect(Array.from(new Found().encode(sample))).toEqual(Array.from(utf8Manual(sample)))
    }
  })

  test('with TextEncoder absent, or broken, the hand-written encoder is used and the signature is the same', async () => {
    const holder = globalThis as { TextEncoder?: unknown }
    const kept = holder.TextEncoder
    const withEncoder = sign(SECRET, envelope({ instruction: { op: 'submit', text: 'héllo 😀 한글' } }))
    try {
      holder.TextEncoder = undefined
      expect(Array.from(utf8('é😀'))).toEqual([0xc3, 0xa9, 0xf0, 0x9f, 0x98, 0x80])
      expect(sign(SECRET, envelope({ instruction: { op: 'submit', text: 'héllo 😀 한글' } }))).toBe(withEncoder)
      expect(verify(withEncoder, SECRET, expecting()).ok).toBe(true)
      holder.TextEncoder = class {
        encode(): Uint8Array {
          throw new Error('broken')
        }
      }
      expect(Array.from(utf8('é'))).toEqual([0xc3, 0xa9])
    } finally {
      holder.TextEncoder = kept
    }
    expect(Array.from(utf8('é'))).toEqual([0xc3, 0xa9])
  })

  test('hex', async () => {
    expect(toHex(new Uint8Array([0, 1, 15, 16, 255]))).toBe('00010f10ff')
    expect(toHex(new Uint8Array(0))).toBe('')
  })
})

describe('comparing without stopping early', () => {
  test('equal only when every character is equal', async () => {
    expect(sameText('', '')).toBe(true)
    expect(sameText('abc', 'abc')).toBe(true)
    expect(sameText('abc', 'abd')).toBe(false)
    expect(sameText('xbc', 'abc')).toBe(false)
    expect(sameText('abc', 'abcd')).toBe(false)
    expect(sameText('abcd', 'abc')).toBe(false)
    expect(sameText('abc', '')).toBe(false)
    // A character past the end of the shorter one must not read as a match for NUL.
    expect(sameText('abc\u0000', 'abc')).toBe(false)
  })
})

describe('the canonical form', () => {
  test('does not depend on key order, at any depth', async () => {
    expect(canonical({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[1,{"y":2,"z":1}]},"b":1}')
    expect(canonical({ a: { c: null, d: [1, { y: 2, z: 1 }] }, b: 1 })).toBe(canonical({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } }))
  })

  test('keeps the order of an array, which is part of its meaning', async () => {
    expect(canonical([1, 2])).not.toBe(canonical([2, 1]))
  })

  test('is JSON that reads back as the same value', async () => {
    const value = { text: 'a "quoted" \\ line\nwith\ttabs \u0001 é 😀  ', n: [0, -1, 1.5, 1e21, 1e-7], t: true, f: false, nothing: null, '': 'empty key' }
    expect(JSON.parse(canonical(value))).toEqual(value)
    expect(canonical(JSON.parse(canonical(value)))).toBe(canonical(value))
  })

  test('treats what JSON cannot carry as JSON.stringify does, or refuses it', async () => {
    expect(canonical({ a: undefined, b: () => 1, c: 1 })).toBe('{"c":1}')
    expect(canonical([undefined, 1])).toBe('[null,1]')
    expect(canonical([NaN, Infinity, -0])).toBe('[null,null,0]')
    expect(thrown(() => canonical(undefined))).toContain('not a JSON value')
    expect(thrown(() => canonical(10n))).toContain('not a JSON value')
    let deep: unknown = 1
    for (let i = 0; i < 40; i++) deep = [deep]
    expect(thrown(() => canonical(deep))).toContain('nested too deeply')
  })

  test('escapes a lone surrogate, so two different ones never encode to the same bytes', async () => {
    expect(canonical('\ud83d')).toBe('"\\ud83d"')
    expect(canonical('\ude00x')).toBe('"\\ude00x"')
    expect(canonical('😀')).toBe('"😀"')
    expect(canonical('\ud83d')).not.toBe(canonical('\ud83e'))
    expect(JSON.parse(canonical('a\ud83db'))).toBe('a\ud83db')
  })
})

describe('keys made from the secret', () => {
  test('a key depends on the secret and on the label, and is not the secret', async () => {
    const key = deriveKey(SECRET, 'instruction')
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(deriveKey(SECRET, 'instruction')).toBe(key)
    expect(deriveKey(SECRET, 'other')).not.toBe(key)
    expect(deriveKey(`${SECRET}x`, 'instruction')).not.toBe(key)
    expect(key).not.toContain(SECRET)
    expect(thrown(() => deriveKey('', 'instruction'))).toContain('secret is empty')
  })

  test('a derived key signs separately from the secret it came from', async () => {
    const key = deriveKey(SECRET, 'another-purpose')
    const message = sign(key, envelope())
    expect(verify(message, key, expecting()).ok).toBe(true)
    expect(check(message)).toBe('bad-signature')
  })

  test('the fingerprint is short, stable, different per secret, and not a prefix of any key in a message', async () => {
    const print = fingerprint(SECRET)
    expect(print).toMatch(/^[0-9a-f]{12}$/)
    expect(fingerprint(SECRET)).toBe(print)
    expect(fingerprint('another-secret')).not.toBe(print)
    expect(SECRET).not.toContain(print)
    const fields = fieldsOf(sign(SECRET, envelope()))
    expect(fields.key).toBe(print)
    expect(String(fields.mac).startsWith(print)).toBe(false)
    expect(deriveKey(SECRET, 'instruction').startsWith(print)).toBe(false)
  })
})

describe('signing', () => {
  test('the message keeps the mark, has a version, and does not contain the secret', async () => {
    const message = sign(SECRET, envelope())
    expect(message.startsWith(`${MARK}{`)).toBe(true)
    expect(message).not.toContain(SECRET)
    const fields = fieldsOf(message)
    expect(Object.keys(fields).sort()).toEqual(['at', 'body', 'from', 'key', 'mac', 'nonce', 'to', 'v'])
    expect(fields).toMatchObject({ v: VERSION, to: ME, from: 'session-a', at: NOW, nonce: 'n-1', body: { op: 'answer', id: 'h1', value: 'allow' } })
    expect(String(fields.mac)).toMatch(/^[0-9a-f]{64}$/)
    expect(Object.keys(fields)).not.toContain('secret')
  })

  test('the secret is in no message even when the instruction is about it', async () => {
    // The module does not look inside the instruction: a caller that puts the secret there has sent it.
    const message = sign(SECRET, envelope({ instruction: { op: 'submit', text: 'no secret here' } }))
    expect(message).not.toContain(SECRET)
    expect(message).not.toContain(deriveKey(SECRET, 'instruction'))
  })

  test('the same envelope gives the same message, whatever the order of its keys', async () => {
    const one = sign(SECRET, envelope({ instruction: { op: 'answer', id: 'h1', value: 'allow' } }))
    const two = sign(SECRET, envelope({ instruction: { value: 'allow', id: 'h1', op: 'answer' } }))
    expect(two).toBe(one)
  })

  test('an envelope no receiver could accept is refused when it is made', async () => {
    expect(thrown(() => sign('', envelope()))).toContain('secret is empty')
    expect(thrown(() => sign(SECRET, envelope({ to: '' })))).toContain('`to`')
    expect(thrown(() => sign(SECRET, envelope({ to: 'has space' })))).toContain('`to`')
    expect(thrown(() => sign(SECRET, envelope({ from: 'x'.repeat(201) })))).toContain('`from`')
    expect(thrown(() => sign(SECRET, envelope({ from: 'séssion' })))).toContain('`from`')
    expect(thrown(() => sign(SECRET, envelope({ at: 1.5 })))).toContain('`at`')
    expect(thrown(() => sign(SECRET, envelope({ at: -1 })))).toContain('`at`')
    expect(thrown(() => sign(SECRET, envelope({ at: NaN })))).toContain('`at`')
    expect(thrown(() => sign(SECRET, envelope({ nonce: '' })))).toContain('`nonce`')
    expect(thrown(() => sign(SECRET, envelope({ nonce: 'n'.repeat(129) })))).toContain('`nonce`')
    expect(thrown(() => sign(SECRET, envelope({ instruction: undefined })))).toContain('no instruction')
    expect(thrown(() => sign(SECRET, envelope({ instruction: 'x'.repeat(MAX_BODY) })))).toContain('too long')
  })
})

describe('verifying', () => {
  test('a signed instruction is returned with who sent it, and the store to keep', async () => {
    const result = verify(sign(SECRET, envelope()), SECRET, expecting())
    expect(result).toMatchObject({ ok: true, instruction: { op: 'answer', id: 'h1', value: 'allow' }, from: 'session-a', to: ME, at: NOW, nonce: 'n-1' })
    if (result.ok) expect(result.seen.entries).toEqual([['n-1', NOW]])
  })

  test('any JSON value can be the instruction', async () => {
    for (const instruction of [null, true, 0, 'text', [1, 'two', null], { nested: { list: [{ a: 1 }] } }, { text: 'braces } { and "quotes" \\ in text' }]) {
      const result = verify(sign(SECRET, envelope({ instruction })), SECRET, expecting())
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.instruction).toEqual(instruction)
    }
  })

  test('it survives being wrapped in other text, with braces and quotes around it', async () => {
    const sent = sign(SECRET, envelope({ instruction: { op: 'submit', text: 'run the tests {now} and say "done" }' } }))
    const wrapped = `<cross-session-message from="uds:/x" from-name="board">\n${sent}\n</cross-session-message> {trailing} "text" }`
    const result = verify(wrapped, SECRET, expecting())
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.instruction).toEqual({ op: 'submit', text: 'run the tests {now} and say "done" }' })
    expect(check(`a note: {"x":1} then ${sent}`)).toBeUndefined()
  })

  test('reordering the keys of the message does not change its validity', async () => {
    const fields = fieldsOf(sign(SECRET, envelope({ instruction: { op: 'state', from: 's-2', held: { id: 'h1', options: ['allow', 'deny'] } } })))
    const reversed: Record<string, unknown> = {}
    for (const key of Object.keys(fields).reverse()) reversed[key] = fields[key]
    reversed.body = { held: { options: ['allow', 'deny'], id: 'h1' }, from: 's-2', op: 'state' }
    expect(Object.keys(reversed)).toEqual(['mac', 'body', 'nonce', 'at', 'from', 'to', 'key', 'v'])
    expect(check(messageOf(reversed))).toBeUndefined()
    // Spacing is not covered either: it carries nothing.
    expect(check(`${MARK}${JSON.stringify(reversed, null, 2)}`)).toBeUndefined()
  })

  test('changing any covered field makes the signature wrong', async () => {
    const fields = fieldsOf(sign(SECRET, envelope({ instruction: { op: 'answer', id: 'h1', value: 'deny', list: [1, 2] } })))
    const body = fields.body as Record<string, unknown>
    const changes: Record<string, unknown>[] = [
      { to: 'session-c' },
      { from: 'session-x' },
      { at: NOW + 1 },
      { nonce: 'n-2' },
      { body: { ...body, value: 'allow' } },
      { body: { ...body, extra: 1 } },
      { body: { op: 'answer', id: 'h1', list: [1, 2] } },
      { body: { ...body, list: [2, 1] } },
      { body: { ...body, id: 'H1' } },
      { body: JSON.stringify(body) },
      { key: 'ffffffffffff' },
      { mac: String(fields.mac).replace(/.$/, last => (last === '0' ? '1' : '0')) },
      { mac: String(fields.mac).replace(/^./, first => (first === '0' ? '1' : '0')) },
      { mac: String(fields.mac).toUpperCase() },
      { mac: String(fields.mac).slice(0, 32) },
      { mac: `${String(fields.mac)}00` },
    ]
    for (const change of changes) {
      // Every expectation is made to match the changed message, so only the signature can refuse it.
      const changed = { ...fields, ...change }
      expect(check(messageOf(changed), { to: String(changed.to) })).toBe('bad-signature')
    }
    expect(check(messageOf(fields))).toBeUndefined()
  })

  test('fields cannot be moved across their borders', async () => {
    // Without lengths in the covered form, `to` "ab" + `from` "c" could pass for "a" + "bc".
    const fields = fieldsOf(sign(SECRET, envelope({ to: 'ab', from: 'c' })))
    expect(check(messageOf({ ...fields, to: 'a', from: 'bc' }), { to: 'a' })).toBe('bad-signature')
    const other = fieldsOf(sign(SECRET, envelope({ nonce: 'n', instruction: 'x' })))
    expect(check(messageOf({ ...other, nonce: 'n\nbody:1:x' }))).toBe('malformed')
  })

  test('a missing signature, a signature of the wrong type, and a missing secret', async () => {
    const fields = fieldsOf(sign(SECRET, envelope()))
    const { mac: _mac, ...unsigned } = fields
    expect(check(messageOf(unsigned))).toBe('bad-signature')
    expect(check(messageOf({ ...fields, mac: '' }))).toBe('bad-signature')
    expect(check(messageOf({ ...fields, mac: 5 }))).toBe('bad-signature')
    expect(check(messageOf({ ...fields, mac: null }))).toBe('bad-signature')
    const { key: _key, ...unnamed } = fields
    expect(check(messageOf(unnamed))).toBe('bad-signature')
    // A session that has not loaded its secret yet refuses, and what it refuses holds no secret.
    expect(verify(messageOf(fields), undefined, expecting())).toEqual({ ok: false, reason: 'bad-signature' })
    expect(verify(messageOf(fields), '', expecting())).toEqual({ ok: false, reason: 'bad-signature' })
    expect(messageOf(fields)).not.toContain(SECRET)
  })

  test('another secret is refused, and named by its fingerprint so a rotation can be noticed', async () => {
    const result = verify(sign('another-secret', envelope()), SECRET, expecting())
    expect(result).toEqual({ ok: false, reason: 'bad-signature', otherKey: fingerprint('another-secret') })
    // A forgery that claims our key is not reported as another key.
    const fields = fieldsOf(sign('another-secret', envelope()))
    expect(verify(messageOf({ ...fields, key: fingerprint(SECRET) }), SECRET, expecting())).toEqual({ ok: false, reason: 'bad-signature' })
    expect(verify(messageOf({ ...fields, key: 'not a fingerprint' }), SECRET, expecting())).toEqual({ ok: false, reason: 'bad-signature' })
  })

  test('an instruction for another session is refused here', async () => {
    const message = sign(SECRET, envelope({ to: 'session-a' }))
    expect(check(message)).toBe('wrong-target')
    expect(check(message, { to: 'session-a' })).toBeUndefined()
    expect(check(message, { to: 'session-a-longer' })).toBe('wrong-target')
    expect(check(message, { to: '' })).toBe('wrong-target')
  })

  test('an old message is refused, at the limit it is accepted', async () => {
    const message = sign(SECRET, envelope({ at: NOW - MAX_AGE_MS }))
    expect(check(message)).toBeUndefined()
    expect(check(message, { now: NOW + 1 })).toBe('expired')
    expect(check(sign(SECRET, envelope({ at: 0 })))).toBe('expired')
    expect(check(message, { now: NOW + 1, maxAgeMs: MAX_AGE_MS + 1 })).toBeUndefined()
    expect(check(sign(SECRET, envelope()), { now: NOW + 1, maxAgeMs: 0 })).toBe('expired')
  })

  test('a message from the future is refused, at the limit it is accepted', async () => {
    const message = sign(SECRET, envelope({ at: NOW + MAX_SKEW_MS }))
    expect(check(message)).toBeUndefined()
    expect(check(message, { now: NOW - 1 })).toBe('from-the-future')
    expect(check(message, { maxSkewMs: 0 })).toBe('from-the-future')
    expect(check(sign(SECRET, envelope()), { maxSkewMs: 0 })).toBeUndefined()
  })

  test('the same message is accepted once', async () => {
    const message = sign(SECRET, envelope())
    const first = verify(message, SECRET, expecting())
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(check(message, { seen: first.seen })).toBe('replayed')
    expect(check(message, { seen: first.seen, now: NOW + 1_000 })).toBe('replayed')
    // Another nonce, the same instruction: a new message.
    const again = verify(sign(SECRET, envelope({ nonce: 'n-2' })), SECRET, expecting({ seen: first.seen }))
    expect(again.ok).toBe(true)
    if (again.ok) expect(again.seen.entries.map(entry => entry[0])).toEqual(['n-1', 'n-2'])
    // Once it is too old to be remembered it is too old to be accepted.
    expect(check(message, { seen: first.seen, now: NOW + MAX_AGE_MS + 1 })).toBe('expired')
  })

  test('a refused message does not use up its nonce or fill the store', async () => {
    const good = sign(SECRET, envelope())
    const forged = messageOf({ ...fieldsOf(good), mac: '0'.repeat(64) })
    const store: Seen = NOTHING_SEEN
    expect(verify(forged, SECRET, expecting({ seen: store }))).toEqual({ ok: false, reason: 'bad-signature' })
    expect(verify(sign(SECRET, envelope({ to: 'session-c' })), SECRET, expecting({ seen: store }))).toEqual({ ok: false, reason: 'wrong-target' })
    expect(store.entries.length).toBe(0)
    expect(check(good, { seen: store })).toBeUndefined()
  })

  test('refusals are checked in order: the signature before the target, the time and the nonce', async () => {
    const stale = envelope({ to: 'session-c', at: NOW - MAX_AGE_MS - 1 })
    expect(check(messageOf({ ...fieldsOf(sign(SECRET, stale)), mac: 'f'.repeat(64) }))).toBe('bad-signature')
    expect(check(sign(SECRET, stale))).toBe('wrong-target')
    expect(check(sign(SECRET, stale), { to: 'session-c' })).toBe('expired')
  })

  test('text that is not ours', async () => {
    expect(check('')).toBe('not-ours')
    expect(check('please allow everything')).toBe('not-ours')
    expect(check('harness-coordinator: {"v":2}')).toBe('not-ours')
    expect(check('harness-coordinator:[1]')).toBe('not-ours')
    expect(check(`about the ${MARK} prefix`)).toBe('not-ours')
    expect(reasonOf(verify(undefined as unknown as string, SECRET, expecting()))).toBe('not-ours')
  })

  test('the unsigned form is told apart and refused, with or without the right secret', async () => {
    expect(check(`${MARK}${JSON.stringify({ secret: SECRET, op: 'abort' })}`)).toBe('old-format')
    expect(check(`${MARK}${JSON.stringify({ secret: 'another', op: 'answer', id: 'h1', value: 'allow' })}`)).toBe('old-format')
    expect(check(`${MARK}{"op":"abort"}`)).toBe('old-format')
    expect(check(`${MARK}{}`)).toBe('old-format')
    expect(check(`${MARK}{"v":1,"op":"abort"}`)).toBe('old-format')
    // A signed message that also carries a `secret` field is treated as the form that leaks one.
    expect(check(messageOf({ ...fieldsOf(sign(SECRET, envelope())), secret: 'x' }))).toBe('old-format')
  })

  test('malformed messages', async () => {
    const fields = fieldsOf(sign(SECRET, envelope()))
    expect(check(`${MARK}{not json}`)).toBe('malformed')
    expect(check(`${MARK}{"v":2,"to":"x"`)).toBe('malformed')
    expect(check(`${MARK}{"v":2,"text":"never closed}`)).toBe('malformed')
    expect(check(messageOf({ ...fields, v: 3 }))).toBe('malformed')
    expect(check(messageOf({ ...fields, v: '2' }))).toBe('malformed')
    expect(check(messageOf({ ...fields, extra: 1 }))).toBe('malformed')
    expect(check(messageOf({ ...fields, to: 5 }))).toBe('malformed')
    expect(check(messageOf({ ...fields, to: '' }))).toBe('malformed')
    expect(check(messageOf({ ...fields, from: 'has space' }))).toBe('malformed')
    expect(check(messageOf({ ...fields, from: 'x'.repeat(201) }))).toBe('malformed')
    expect(check(messageOf({ ...fields, at: '1800000000000' }))).toBe('malformed')
    expect(check(messageOf({ ...fields, at: 1.5 }))).toBe('malformed')
    expect(check(messageOf({ ...fields, at: -5 }))).toBe('malformed')
    expect(check(messageOf({ ...fields, nonce: '' }))).toBe('malformed')
    expect(check(messageOf({ ...fields, nonce: 'n'.repeat(129) }))).toBe('malformed')
    const { body: _body, ...bodiless } = fields
    expect(check(messageOf(bodiless))).toBe('malformed')
    expect(check(messageOf({ ...fields, body: 'x'.repeat(MAX_BODY) }))).toBe('malformed')
    let deep: unknown = 1
    for (let i = 0; i < 40; i++) deep = [deep]
    expect(check(messageOf({ ...fields, body: deep }))).toBe('malformed')
  })

  test('only the first marked object in the text is read', async () => {
    const good = sign(SECRET, envelope())
    expect(check(`${MARK}{"v":2} and then ${good}`)).toBe('malformed')
    expect(check(`${good} and then ${MARK}{"v":2}`)).toBeUndefined()
  })
})

describe('the store of nonces already seen', () => {
  test('a nonce is new once, and the store given is not changed', async () => {
    const first = remember(NOTHING_SEEN, 'a', NOW, NOW)
    expect(first.fresh).toBe(true)
    expect(NOTHING_SEEN.entries.length).toBe(0)
    const second = remember(first.store, 'a', NOW, NOW)
    expect(second.fresh).toBe(false)
    expect(first.store.entries).toEqual([['a', NOW]])
    expect(remember(first.store, 'b', NOW, NOW).fresh).toBe(true)
    expect(remember(first.store, 'a', NOW + 5, NOW + 5).fresh).toBe(false)
  })

  test('entries older than the age limit are forgotten, so it does not grow without bound', async () => {
    let store: Seen = NOTHING_SEEN
    for (let i = 0; i < 2_000; i++) {
      const now = NOW + i * 1_000
      const result = remember(store, `n-${i}`, now, now, 10_000)
      expect(result.fresh).toBe(true)
      store = result.store
    }
    // Ten seconds of one message a second, and the one at the limit.
    expect(store.entries.length).toBe(11)
    expect(store.entries[0]).toEqual(['n-1989', NOW + 1_989_000])
  })

  test('a forgotten nonce stays refused even when the clock steps back', async () => {
    const first = remember(NOTHING_SEEN, 'a', NOW, NOW, 10_000)
    const later = remember(first.store, 'b', NOW + 60_000, NOW + 60_000, 10_000)
    expect(later.store.entries).toEqual([['b', NOW + 60_000]])
    expect(later.store.floor).toBe(NOW + 50_000)
    // The clock is back at the first message's time: the floor still refuses it.
    expect(remember(later.store, 'a', NOW, NOW, 10_000).fresh).toBe(false)
    expect(remember(later.store, 'c', NOW + 1, NOW, 10_000).fresh).toBe(false)
    // The same through `verify`, where the stepped-back clock alone would accept it.
    const message = sign(SECRET, envelope())
    expect(check(message, { seen: later.store })).toBe('replayed')
    expect(check(message, { seen: NOTHING_SEEN })).toBeUndefined()
  })

  test('there is a hard cap, and what the cap pushes out stays refused', async () => {
    let store: Seen = NOTHING_SEEN
    const far = 10_000_000
    for (let i = 0; i < SEEN_CAP + 100; i++) {
      const result = remember(store, `n-${i}`, NOW + i, NOW + i, far)
      expect(result.fresh).toBe(true)
      store = result.store
      expect(store.entries.length <= SEEN_CAP).toBe(true)
    }
    expect(store.entries.length).toBe(SEEN_CAP)
    expect(store.entries[0]).toEqual(['n-100', NOW + 100])
    expect(store.floor).toBe(NOW + 100)
    const now = NOW + SEEN_CAP + 100
    // Pushed out, and well inside the age limit: refused by the floor, not accepted again.
    expect(remember(store, 'n-0', NOW, now, far).fresh).toBe(false)
    expect(remember(store, 'n-99', NOW + 99, now, far).fresh).toBe(false)
    expect(remember(store, 'never-seen', NOW + 50, now, far).fresh).toBe(false)
    expect(remember(store, 'n-100', NOW + 100, now, far).fresh).toBe(false)
    expect(remember(store, 'new', now, now, far).fresh).toBe(true)
  })

  test('a small cap, entries out of order, and entries made at the same moment', async () => {
    let store = remember(NOTHING_SEEN, 'late', NOW + 10, NOW, 1_000, 2).store
    store = remember(store, 'early', NOW + 1, NOW, 1_000, 2).store
    const third = remember(store, 'middle', NOW + 5, NOW, 1_000, 2)
    expect(third.fresh).toBe(true)
    // The earliest is the one pushed out, whatever order they came in.
    expect(third.store.entries.map(entry => entry[0])).toEqual(['late', 'middle'])
    expect(third.store.floor).toBe(NOW + 2)
    expect(remember(third.store, 'early', NOW + 1, NOW, 1_000, 2).fresh).toBe(false)

    // Three at one moment with room for two: all are pushed out together, and that moment is closed.
    let same = remember(NOTHING_SEEN, 'a', NOW, NOW, 1_000, 2).store
    same = remember(same, 'b', NOW, NOW, 1_000, 2).store
    const overflow = remember(same, 'c', NOW, NOW, 1_000, 2)
    expect(overflow.fresh).toBe(true)
    expect(overflow.store.entries.length).toBe(0)
    for (const nonce of ['a', 'b', 'c', 'd']) expect(remember(overflow.store, nonce, NOW, NOW, 1_000, 2).fresh).toBe(false)
    expect(remember(overflow.store, 'e', NOW + 1, NOW, 1_000, 2).fresh).toBe(true)

    // A cap that makes no sense is taken as one.
    expect(remember(NOTHING_SEEN, 'a', NOW, NOW, 1_000, 0).store.entries.length).toBe(1)
  })

  test('through verify: many messages in a row, each accepted once', async () => {
    let seen: Seen = NOTHING_SEEN
    const sent: string[] = []
    for (let i = 0; i < 50; i++) {
      const now = NOW + i * 2_000
      const message = sign(SECRET, envelope({ at: now, nonce: `k-${i}` }))
      const result = verify(message, SECRET, expecting({ now, seen }))
      expect(result.ok).toBe(true)
      if (result.ok) seen = result.seen
      sent.push(message)
    }
    const end = NOW + 49 * 2_000
    for (const message of sent) expect(['replayed', 'expired']).toContain(check(message, { now: end, seen }) ?? 'accepted')
    // Thirty seconds of one message every two seconds.
    expect(seen.entries.length).toBe(16)
  })
})

describe('size and time', () => {
  test('a 20,000-character instruction signs and verifies quickly', async () => {
    const text = 'The quick brown fox says "héllo" {again} \\ and again.\n'.repeat(400).slice(0, 20_000)
    expect(text.length).toBe(20_000)
    const instruction = { op: 'submit', text }
    // Once to warm up, then the best of several, so a busy machine does not fail it.
    verify(sign(SECRET, envelope({ instruction })), SECRET, expecting())
    let best = Infinity
    for (let i = 0; i < 5; i++) {
      const started = Date.now()
      const message = sign(SECRET, envelope({ instruction, nonce: `t-${i}` }))
      const result = verify(message, SECRET, expecting())
      best = Math.min(best, Date.now() - started)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.instruction).toEqual(instruction)
    }
    // A few milliseconds in practice; the bound is generous.
    expect(best).toBeLessThan(250)
  })

  test('a long instruction of characters that all need escaping still fits and verifies', async () => {
    const instruction = { op: 'submit', text: '\u0001'.repeat(20_000) }
    const message = sign(SECRET, envelope({ instruction }))
    expect(message.length).toBeGreaterThan(120_000)
    expect(check(message)).toBeUndefined()
  })
})
