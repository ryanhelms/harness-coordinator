import { describe as group, expect, test } from 'claude-code/testing'

import { LIMITS, describe, fromJson, note, prune, summary, toJson, type ErrorEntry, type ErrorLog, type ErrorSummary } from '../lib/errors'

// Synthetic names, folders and made-up token strings only.
const MINUTE = 60_000
const HEX = '0123456789abcdef0123456789abcdef'
const BASE64 = 'dGhpcyBpcyBub3QgYSByZWFsIHNlY3JldCBhdCBhbGw9'

group('noting a failure', () => {
  test('a new failure adds an entry', async () => {
    const log = note([], { where: 'scan.claude', what: 'exit code 1', at: 1000 })
    const expected: ErrorEntry = { where: 'scan.claude', what: 'exit code 1', count: 1, first: 1000, last: 1000 }
    expect(log).toEqual([expected])
  })

  test('the same failure again adds to the count and does not add an entry', async () => {
    let log: ErrorLog = []
    for (const at of [1000, 2000, 3000]) log = note(log, { where: 'scan.claude', what: 'exit code 1', at })
    expect(log).toEqual([{ where: 'scan.claude', what: 'exit code 1', count: 3, first: 1000, last: 3000 }])
    // Another place, or another message, is another entry.
    log = note(log, { where: 'scan.tmux', what: 'exit code 1', at: 4000 })
    log = note(log, { where: 'scan.claude', what: 'timed out', at: 5000 })
    expect(log.map(entry => `${entry.where} ${entry.what} ${entry.count}`)).toEqual([
      'scan.claude exit code 1 3',
      'scan.tmux exit code 1 1',
      'scan.claude timed out 1',
    ])
  })

  test('the entry seen last is at the end; the input log is not changed', async () => {
    const one = note([], { where: 'a', what: 'first', at: 1000 })
    const two = note(one, { where: 'b', what: 'second', at: 2000 })
    const three = note(two, { where: 'a', what: 'first', at: 3000 })
    expect(three.map(entry => entry.where)).toEqual(['b', 'a'])
    expect(one).toEqual([{ where: 'a', what: 'first', count: 1, first: 1000, last: 1000 }])
    expect(two.length).toBe(2)
  })

  test('what is cut to 200 characters, on one line, with no control characters', async () => {
    const long = note([], { where: 'bus.send', what: 'x'.repeat(500), at: 1 })
    expect(long[0]?.what.length).toBe(LIMITS.what)
    const lines = note([], { where: 'bus.send', what: 'first\nsecond\u0000\u001b[31m third\u0007', at: 1 })
    expect(lines[0]?.what).toBe('first second [31m third')
    // Never half a surrogate pair at the cut.
    const pairs = note([], { where: 'bus.send', what: `${'x'.repeat(199)}😀 more`, at: 1 })
    expect(pairs[0]?.what).toBe('x'.repeat(199))
  })

  test('what is scrubbed as describe scrubs it', async () => {
    const log = note([], { where: 'mirror.tmux', what: `open /Users/sample-person/work/app failed with ${HEX}`, at: 1 })
    expect(log[0]?.what).toBe('open ~/work/app failed with [hidden]')
  })

  test('where is short and plain; an empty where or what still gives an entry', async () => {
    expect(note([], { where: 'scan claude\n', what: 'x', at: 1 })[0]?.where).toBe('scan-claude')
    expect(note([], { where: 'w'.repeat(90), what: 'x', at: 1 })[0]?.where.length).toBe(LIMITS.where)
    expect(note([], { where: '', what: '', at: 1 })).toEqual([{ where: 'unknown', what: 'unknown error', count: 1, first: 1, last: 1 }])
    const hostile = { where: 7, what: { toString: () => 'x' }, at: 1 } as unknown as { where: string; what: string; at: number }
    expect(note([], hostile)).toEqual([{ where: 'unknown', what: 'unknown error', count: 1, first: 1, last: 1 }])
  })

  test('at most 50 entries; the one seen longest ago goes first', async () => {
    let log: ErrorLog = []
    for (let index = 0; index < 80; index++) log = note(log, { where: 'scan.claude', what: `problem ${index}`, at: index })
    expect(log.length).toBe(LIMITS.entries)
    expect(log[0]?.what).toBe('problem 30')
    expect(log[49]?.what).toBe('problem 79')
    // An old entry that is seen again is kept.
    log = note(log, { where: 'scan.claude', what: 'problem 30', at: 100 })
    log = note(log, { where: 'scan.claude', what: 'a new one', at: 101 })
    expect(log.length).toBe(LIMITS.entries)
    expect(log.some(entry => entry.what === 'problem 30' && entry.count === 2)).toBe(true)
    expect(log.some(entry => entry.what === 'problem 31')).toBe(false)
  })

  test('a failure with no usable time takes the latest time in the log; a clock set back does not move last', async () => {
    const log = note([], { where: 'a', what: 'x', at: 5000 })
    expect(note(log, { where: 'b', what: 'y', at: Number.NaN })[1]).toEqual({ where: 'b', what: 'y', count: 1, first: 5000, last: 5000 })
    expect(note(log, { where: 'a', what: 'x', at: 2000 })).toEqual([{ where: 'a', what: 'x', count: 2, first: 2000, last: 5000 }])
    expect(note(null as unknown as ErrorLog, { where: 'a', what: 'x', at: 1 }).length).toBe(1)
  })
})

group('forgetting old entries', () => {
  test('an entry last seen the given age ago, or longer, is forgotten', async () => {
    let log: ErrorLog = []
    log = note(log, { where: 'a', what: 'old', at: 0 })
    log = note(log, { where: 'b', what: 'edge', at: 10 * MINUTE })
    log = note(log, { where: 'c', what: 'new', at: 25 * MINUTE })
    expect(prune(log, 40 * MINUTE, 30 * MINUTE).map(entry => entry.what)).toEqual(['new'])
    expect(prune(log, 40 * MINUTE, 30 * MINUTE + 1).map(entry => entry.what)).toEqual(['edge', 'new'])
    expect(prune(log, 40 * MINUTE, 0)).toEqual([])
    // An entry dated later than now (the clock was set back) stays, and so does everything when the age is no number.
    expect(prune(log, 0, 30 * MINUTE).length).toBe(3)
    expect(prune(log, 40 * MINUTE, Number.NaN).length).toBe(3)
    expect(prune(undefined as unknown as ErrorLog, 0, 1)).toEqual([])
  })
})

group('a thrown value as one safe line', () => {
  test('an Error gives its message, with its name when it has one of its own, and never its stack', async () => {
    expect(describe(new Error('the pane is gone'))).toBe('the pane is gone')
    expect(describe(new TypeError('not a function'))).toBe('TypeError: not a function')
    const withStack = new Error('first line\n    at scan (/work/app/hooks/register.tsx:1:1)')
    expect(describe(withStack)).toBe('first line')
    expect(describe(withStack).includes('register')).toBe(false)
  })

  test('a call the engine refused gives the reason, not the wrapper around it', async () => {
    const refused = Object.assign(new Error('harness-coordinator: $.ui.copy: the clipboard is not available'), { name: 'HooksError' })
    expect(describe(refused)).toBe('the clipboard is not available')
    // Any other name is kept.
    expect(describe(Object.assign(new Error('x: $.y: z'), { name: 'OtherError' }))).toBe('OtherError: x: $.y: z')
  })

  test('strings, objects with a message or a code, and other values', async () => {
    expect(describe('plain text')).toBe('plain text')
    expect(describe({ message: 'from an object' })).toBe('from an object')
    expect(describe({ code: 'ENOENT' })).toBe('error code ENOENT')
    expect(describe({ code: 127 })).toBe('error code 127')
    expect(describe(42)).toBe('42')
    expect(describe(false)).toBe('false')
    for (const nothing of [undefined, null, '', '   \n ', {}, [], () => 'x', Symbol('x'), { message: 7 }]) {
      expect(describe(nothing)).toBe('unknown error')
    }
  })

  test('a home folder at the start of a path becomes ~', async () => {
    expect(describe("ENOENT: no such file, open '/Users/sample-person/work/app/config.json'")).toBe("ENOENT: no such file, open '~/work/app/config.json'")
    expect(describe('/home/sample-person/.local/state/tool/snapshot.json is locked')).toBe('~/.local/state/tool/snapshot.json is locked')
    expect(describe('read C:\\Users\\sample-person\\work failed')).toBe('read ~\\work failed')
    expect(describe('two: /Users/one/a and /home/two/b')).toBe('two: ~/a and ~/b')
    expect(describe('/Users/sample-person')).toBe('~')
    // Not at the start of a path: left alone.
    expect(describe('/srv/home/shared/file')).toBe('/srv/home/shared/file')
    expect(describe('/work/Users/list')).toBe('/work/Users/list')
  })

  test('long hex and base64-looking runs are hidden', async () => {
    expect(describe(`token ${HEX} was refused`)).toBe('token [hidden] was refused')
    expect(describe(`Authorization: Bearer ${BASE64}`)).toBe('Authorization: Bearer [hidden]')
    expect(describe(`key=sk-test-${HEX}`)).toBe('key=[hidden]')
    expect(describe(`a.${BASE64}.${HEX}`)).toBe('a.[hidden].[hidden]')
    expect(describe(`/work/cache/${HEX}/file`)).toBe('[hidden]')
    expect(describe(`https://host.example/path?sig=${BASE64}`).includes(BASE64)).toBe(false)
    // 23 characters are not a long run; 24 are.
    expect(describe('id 0123456789abcdef0123456')).toBe('id 0123456789abcdef0123456')
    expect(describe('id 0123456789abcdef01234567')).toBe('id [hidden]')
  })

  test('paths and words joined by hyphens are kept', async () => {
    expect(describe('cannot read /work/app-2/src/components/board-view/index')).toBe('cannot read /work/app-2/src/components/board-view/index')
    expect(describe('~/work/app-2/src/components/board-view/index is missing')).toBe('~/work/app-2/src/components/board-view/index is missing')
    expect(describe('the-scan-of-the-claude-agents-list-failed')).toBe('the-scan-of-the-claude-agents-list-failed')
  })

  test('hostile values: nothing throws, nothing long or secret comes out', async () => {
    const thrower = {
      get message(): string {
        throw new Error('no')
      },
    }
    const proxy = new Proxy(
      {},
      {
        get() {
          throw new Error('no')
        },
        getPrototypeOf() {
          throw new Error('no')
        },
      },
    )
    const odd = new Error('real message')
    Object.defineProperty(odd, 'name', { value: 12 })
    const loop: Record<string, unknown> = {}
    loop.self = loop
    const hostile: unknown[] = [
      thrower,
      proxy,
      loop,
      odd,
      Object.create(null),
      { message: 'x'.repeat(1_000_000) },
      new Error(`${'word '.repeat(100)}${HEX}`),
      `\u0000\u001b]0;title\u0007 text \u202e reversed`,
      `${'/Users/'.repeat(500)}name`,
      `${'a1'.repeat(5000)}`,
      `${'='.repeat(3000)} ${'/'.repeat(3000)}`,
      { message: `secret ${BASE64}`, stack: `at /Users/sample-person/x ${HEX}` },
      BigInt(7),
    ]
    for (const value of hostile) {
      const line = describe(value)
      expect(typeof line).toBe('string')
      expect(line.length > 0 && line.length <= LIMITS.what).toBe(true)
      expect(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(line)).toBe(false)
      expect(line.includes(HEX) || line.includes(BASE64) || line.includes('sample-person')).toBe(false)
    }
    expect(describe(odd)).toBe('real message')
    expect(describe(thrower)).toBe('unknown error')
    expect(describe(proxy)).toBe('unknown error')
    expect(describe(BigInt(7))).toBe('7')
  })
})

group('the problems line', () => {
  test('no entries, or none in the last ten minutes: nothing', async () => {
    expect(summary([], 0)).toBeUndefined()
    const log = note([], { where: 'scan.claude', what: 'exit code 1', at: 0 })
    expect(summary(log, LIMITS.recentMs)).toBeUndefined()
    expect(summary(log, LIMITS.recentMs - 1)?.count).toBe(1)
    expect(summary('no log' as unknown as ErrorLog, 0)).toBeUndefined()
  })

  test('one problem, and how often it happened', async () => {
    let log = note([], { where: 'scan.claude', what: 'exit code 1', at: 1000 })
    const once: ErrorSummary | undefined = summary(log, 2000)
    expect(once).toEqual({
      count: 1,
      latest: { where: 'scan.claude', what: 'exit code 1', count: 1, first: 1000, last: 1000 },
      text: '1 problem: scan.claude: exit code 1',
    })
    log = note(log, { where: 'scan.claude', what: 'exit code 1', at: 3000 })
    expect(summary(log, 4000)?.text).toBe('1 problem: scan.claude: exit code 1 (2 times)')
  })

  test('several problems: the count of distinct ones in the window, and the most recent', async () => {
    let log: ErrorLog = []
    log = note(log, { where: 'bus.send', what: 'old', at: 0 })
    log = note(log, { where: 'scan.claude', what: 'exit code 1', at: 11 * MINUTE })
    log = note(log, { where: 'scan.claude', what: 'exit code 1', at: 12 * MINUTE })
    log = note(log, { where: 'mirror.tmux', what: 'the pane is gone', at: 13 * MINUTE })
    const said = summary(log, 14 * MINUTE)
    expect(said?.count).toBe(2)
    expect(said?.latest.where).toBe('mirror.tmux')
    expect(said?.text).toBe('2 problems, latest: mirror.tmux: the pane is gone')
  })
})

group('keeping the log in a file', () => {
  test('what is written is read back the same', async () => {
    let log: ErrorLog = []
    log = note(log, { where: 'scan.claude', what: 'exit code 1', at: 1000 })
    log = note(log, { where: 'scan.claude', what: 'exit code 1', at: 2000 })
    log = note(log, { where: 'bus.send', what: 'not delivered: "quoted" \\ text', at: 3000 })
    expect(fromJson(toJson(log))).toEqual(log)
    expect(fromJson(toJson([]))).toEqual([])
    expect(JSON.parse(toJson(log)).version).toBe(1)
  })

  test('a bare list of entries is read too', async () => {
    expect(fromJson('[{"where":"a","what":"x","count":2,"first":1,"last":5}]')).toEqual([{ where: 'a', what: 'x', count: 2, first: 1, last: 5 }])
  })

  test('hostile text: the parser never throws and always gives a log', async () => {
    const hostile: unknown[] = [
      undefined,
      null,
      7,
      {},
      '',
      'not json',
      '{',
      'null',
      '7',
      '"text"',
      '{}',
      '{"entries":7}',
      '{"entries":{"length":5}}',
      '{"entries":[null,7,"x",[],{}]}',
      '{"entries":[{"where":7,"what":"x","last":1}]}',
      '{"entries":[{"where":"a","what":"x"}]}',
      '{"entries":[{"where":"a","what":"x","last":"soon"}]}',
      '{"entries":[{"where":"a","what":"x","last":1e999}]}',
      '{"__proto__":{"entries":[{"where":"a","what":"x","last":1}]}}',
      `[${'['.repeat(2000)}`,
      'x'.repeat(LIMITS.json + 1),
    ]
    for (const text of hostile) expect(fromJson(text)).toEqual([])
  })

  test('what is read is cleaned and bounded like what is noted', async () => {
    const entries = [
      { where: 'a', what: `secret ${HEX}\nsecond line`, count: 2.9, first: 9, last: 5, extra: true },
      { where: 'b\u0000', what: 'x'.repeat(900), count: -4, first: 'never', last: 6 },
      { where: 'c', what: 'counted', count: 1e30, last: 7 },
      // The same place and message twice: one entry.
      { where: 'd', what: 'twice', count: 2, first: 8, last: 8 },
      { where: 'd', what: 'twice', count: 3, first: 2, last: 9 },
    ]
    expect(fromJson(JSON.stringify({ version: 1, entries }))).toEqual([
      { where: 'a', what: 'secret [hidden] second line', count: 2, first: 5, last: 5 },
      { where: 'b', what: 'x'.repeat(200), count: 1, first: 6, last: 6 },
      { where: 'c', what: 'counted', count: 1e9, first: 7, last: 7 },
      { where: 'd', what: 'twice', count: 5, first: 2, last: 9 },
    ])
    // Far more entries than the limit: the 50 seen last are kept.
    const many = Array.from({ length: 2000 }, (_, index) => ({ where: 'a', what: `problem ${index}`, count: 1, first: index, last: index }))
    const read = fromJson(JSON.stringify(many))
    expect(read.length).toBe(LIMITS.entries)
    expect(read[49]?.what).toBe('problem 1999')
    // A text past the size limit is not read at all.
    expect(fromJson(JSON.stringify(many.concat(many, many, many)))).toEqual([])
  })
})
