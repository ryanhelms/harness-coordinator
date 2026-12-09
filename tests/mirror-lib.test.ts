import { describe, expect, test } from 'claude-code/testing'

import { screenGrid, screenRows } from '../lib/ansi'
import { readDelay } from '../lib/terminal'
import { MAX_FRAMES_ASKED, FRAME_REPLIES, KEY_REPLIES, expectReplies, frameWait, isLeaveKey, isShown, mayAskFrame, type Pending } from '../lib/tmuxctl'
import { TAIL_BYTES, tailRange, takeTail } from '../lib/transcript'

// The mirror's small pure rules: when a frame may be asked for, when a timed
// read comes next, which key leaves typing, which bytes of a transcript are
// read, and what a row of text keeps that a cell cannot. Records are synthetic.

const ESC = '\x1b'

describe('how often a frame is asked for', () => {
  test('one for each frame time: the wait is what is left of it', async () => {
    expect(frameWait(undefined, 500, 33)).toBe(0)
    expect(frameWait(1000, 1000, 33)).toBe(33)
    expect(frameWait(1000, 1010, 33)).toBe(23)
    expect(frameWait(1000, 1033, 33)).toBe(0)
    expect(frameWait(1000, 5000, 33)).toBe(0)
    // A clock that went backwards holds nothing back.
    expect(frameWait(1000, 900, 33)).toBe(0)
  })

  test('a child that answers nothing is asked for a few frames, not for ever more; keys do not count', async () => {
    let pending: Pending = []
    for (let i = 0; i < 100; i++) pending = expectReplies(pending, KEY_REPLIES)
    expect(mayAskFrame(pending)).toBe(true)
    for (let i = 0; i < MAX_FRAMES_ASKED - 1; i++) pending = expectReplies(pending, FRAME_REPLIES)
    expect(mayAskFrame(pending)).toBe(true)
    pending = expectReplies(pending, FRAME_REPLIES)
    expect(mayAskFrame(pending)).toBe(false)
    expect(mayAskFrame(pending.slice(0, -2))).toBe(true)
  })

  test('a screen is the one shown only with the same text in the same grid', async () => {
    const last = { screen: 'one\ntwo', columns: 80, rows: 24 }
    expect(isShown(last, 'one\ntwo', 80, 24)).toBe(true)
    expect(isShown(last, 'one\ntwo ', 80, 24)).toBe(false)
    expect(isShown(last, 'one\ntwo', 81, 24)).toBe(false)
    expect(isShown(last, 'one\ntwo', 80, 25)).toBe(false)
    expect(isShown(undefined, 'one\ntwo', 80, 24)).toBe(false)
  })
})

describe('when a timed read comes next', () => {
  test('a terminal tab: one second, doubling to eight', async () => {
    expect([0, 1, 2, 3, 4, 50].map(unchanged => readDelay(unchanged, 1000, 8000))).toEqual([1000, 2000, 4000, 8000, 8000, 8000])
  })

  test('a transcript: two seconds, doubling to sixteen', async () => {
    expect([0, 1, 2, 3, 4, 9].map(unchanged => readDelay(unchanged, 2000, 16000))).toEqual([2000, 4000, 8000, 16000, 16000, 16000])
  })

  test('a count that is no count is the fast rate, and the wait is never nothing', async () => {
    expect(readDelay(-3, 1000, 8000)).toBe(1000)
    expect(readDelay(Number.NaN, 1000, 8000)).toBe(1000)
    expect(readDelay(1.9, 1000, 8000)).toBe(2000)
    expect(readDelay(1e9, 1000, 8000)).toBe(8000)
    // A cap below the fast rate does not make the read faster than it.
    expect(readDelay(3, 1000, 10)).toBe(1000)
    expect(readDelay(0, 0, 0)).toBe(1)
  })
})

describe('the key that leaves typing', () => {
  test('Ctrl+], however the surface spells it, and nothing else', async () => {
    expect(isLeaveKey({ key: ']', ctrl: true })).toBe(true)
    expect(isLeaveKey({ key: '\x1d' })).toBe(true)
    expect(isLeaveKey({ key: 'ctrl+]' })).toBe(true)
    expect(isLeaveKey({ key: ']' })).toBe(false)
    expect(isLeaveKey({ key: ']', shift: true })).toBe(false)
    expect(isLeaveKey({ key: ']', ctrl: true, meta: true })).toBe(false)
    expect(isLeaveKey({ key: '[', ctrl: true })).toBe(false)
    expect(isLeaveKey({ key: 'escape' })).toBe(false)
    expect(isLeaveKey({ key: 'c', ctrl: true })).toBe(false)
  })
})

describe('reading only what a transcript gained', () => {
  const record = (text: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })

  test('the first read takes the end of the file; the next ones only the bytes added', async () => {
    expect(tailRange(undefined, 1000)).toEqual({ offset: 0, length: 1000, isFresh: true })
    expect(tailRange(undefined, TAIL_BYTES + 10)).toEqual({ offset: 10, length: TAIL_BYTES, isFresh: true })
    expect(tailRange(1000, 1400)).toEqual({ offset: 1000, length: 400, isFresh: false })
    expect(tailRange(1000, 1000)).toEqual({ offset: 1000, length: 0, isFresh: false })
  })

  test('a file that shrank, an unknown place, or a great deal added: the end is read anew', async () => {
    expect(tailRange(1000, 400)).toEqual({ offset: 0, length: 400, isFresh: true })
    expect(tailRange(-1, 400)).toEqual({ offset: 0, length: 400, isFresh: true })
    expect(tailRange(10, TAIL_BYTES + 100).isFresh).toBe(true)
  })

  test('rows read before are kept in front of the new ones', async () => {
    const first = `${record('one')}\n${record('two')}\n`
    const range = tailRange(undefined, first.length)
    const taken = takeTail([], first, range, first.length)
    expect(taken).toEqual({ rows: [{ who: 'agent', text: 'one' }, { who: 'agent', text: 'two' }], at: first.length })
    const added = `${record('three')}\n`
    const size = first.length + added.length
    const next = takeTail(taken.rows, added, tailRange(taken.at, size), size)
    expect(next.rows.map(row => row.text)).toEqual(['one', 'two', 'three'])
    expect(next.at).toBe(size)
  })

  test('a record still being written is left for the next read, and shown once, whole', async () => {
    const whole = record('a long answer')
    const half = whole.slice(0, 30)
    const first = `${record('one')}\n${half}`
    const taken = takeTail([], first, tailRange(undefined, first.length), first.length)
    expect(taken.rows.map(row => row.text)).toEqual(['one'])
    // The next read starts at the first byte of the unfinished line.
    expect(taken.at).toBe(first.length - half.length)
    const size = first.length + whole.length - half.length + 1
    const range = tailRange(taken.at, size)
    expect(range).toEqual({ offset: taken.at, length: whole.length + 1, isFresh: false })
    const next = takeTail(taken.rows, `${whole}\n`, range, size)
    expect(next.rows.map(row => row.text)).toEqual(['one', 'a long answer'])
    expect(next.at).toBe(size)
  })

  test('a last record with no line end is taken when it is whole; bytes are counted, not characters', async () => {
    const text = `${record('one')}\n${record('last')}`
    expect(takeTail([], text, tailRange(undefined, text.length), text.length).rows.map(row => row.text)).toEqual(['one', 'last'])
    // An unfinished line with characters of two, three and four bytes: 1 + 2 + 3 + 4 + 1.
    const cut = '{é中😀"'
    const size = 500
    expect(takeTail([], `${record('one')}\n${cut}`, { offset: 0, length: size, isFresh: true }, size).at).toBe(size - 11)
    // A character cut by the range cannot be counted: the next read is a fresh one.
    const broken = takeTail([], `${record('one')}\n{"a":"�`, { offset: 0, length: size, isFresh: true }, size)
    expect(broken.at).toBe(-1)
    expect(tailRange(broken.at, size).isFresh).toBe(true)
  })

  test('a fresh read from the middle of the file drops its cut first line; a later read drops nothing', async () => {
    const text = `ut record"}\n${record('kept')}\n`
    expect(takeTail([{ who: 'you', text: 'old' }], text, { offset: 50, length: text.length, isFresh: true }, 50 + text.length).rows).toEqual([
      { who: 'agent', text: 'kept' },
    ])
    const added = `${record('first of the new')}\n`
    expect(takeTail([], added, { offset: 50, length: added.length, isFresh: false }, 50 + added.length).rows.map(row => row.text)).toEqual(['first of the new'])
  })

  test('only the last sixty rows are kept', async () => {
    const before = Array.from({ length: 59 }, (_, i) => ({ who: 'agent' as const, text: `row ${i}` }))
    const added = `${record('a')}\n${record('b')}\n`
    const rows = takeTail(before, added, { offset: 10, length: added.length, isFresh: false }, 10 + added.length).rows
    expect(rows.length).toBe(60)
    expect(rows[0]?.text).toBe('row 1')
    expect(rows.at(-1)?.text).toBe('b')
  })
})

describe('what a row of text keeps that a cell cannot', () => {
  test('bold, italic and underline are passed through, and end where the screen ends them', async () => {
    const rows = screenRows(`${ESC}[1mB${ESC}[22mp${ESC}[3;4mIU${ESC}[23mU${ESC}[24mp${ESC}[1;31mR${ESC}[0mp`, 20, 1)
    expect(rows).toEqual([
      [
        { t: 'B', w: true },
        { t: 'p' },
        { t: 'IU', i: true, u: true },
        { t: 'U', u: true },
        { t: 'p' },
        { t: 'R', f: '#cd3131', w: true },
        { t: 'p' },
      ],
    ])
  })

  test('a wide character is drawn as itself, once; the cell grid keeps its placeholder and its blank', async () => {
    expect(screenRows('a中b\u{1F600}c', 20, 1)).toEqual([[{ t: 'a中b\u{1F600}c' }]])
    const grid = screenGrid('a中b', 4, 1)
    expect([0, 1, 2, 3].map(column => String.fromCodePoint(grid.words[column * 3] as number)).join('')).toBe('a□ b')
    // The grid is three words a cell, whatever else a cell carries.
    expect(grid.words.length).toBe(12)
  })

  test('the crop counts a wide character as two columns, and one cut in half by the left edge is a blank', async () => {
    // Columns: a=0, 中=1-2, b=3, c=4.
    expect(screenRows('a中bc', 4, 1).map(row => row.map(span => span.t).join(''))).toEqual(['a中b'])
    expect(screenRows('a中bc', 4, 1, 2).map(row => row.map(span => span.t).join(''))).toEqual([' bc'])
    expect(screenRows('a中bc', 4, 1, 1).map(row => row.map(span => span.t).join(''))).toEqual(['中bc'])
  })
})
