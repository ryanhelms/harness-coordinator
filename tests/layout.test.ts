import { describe, expect, test } from 'claude-code/testing'

import {
  DROP_ORDER,
  ELLIPSIS,
  MIN_BOARD,
  clipMiddle,
  clipText,
  displayWidth,
  fitColumns,
  planBoard,
  wrapText,
  type BoardInput,
  type BoardPlan,
  type ColumnPart,
  type FittedPart,
  type ListWindow,
  type Region,
} from '../lib/layout'

// Synthetic sizes and names only.

type Board = Extract<BoardPlan, { kind: 'board' }>

const base: BoardInput = {
  columns: 80,
  rows: 24,
  listCount: 12,
  selectedIndex: 0,
  hasDetail: false,
  hasHeld: false,
  hasCoordinatorLine: false,
  footerLines: 2,
  isTypingBarShown: false,
}

function board(over: Partial<BoardInput>): Board {
  const plan = planBoard({ ...base, ...over })
  if (plan.kind !== 'board') throw new Error(`no board at ${plan.columns}x${plan.rows}`)
  return plan
}

const REGIONS: Region[] = ['header', 'coordinator', 'queue', 'crumbs', 'list', 'tabs', 'held', 'detail', 'typingBar', 'footer', 'rules']
const total = (plan: Board) => REGIONS.reduce((sum, region) => sum + plan.regions[region], 0)

/** True when the text holds half a surrogate pair. */
function hasLoneSurrogate(text: string): boolean {
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(at + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      at++
    } else if (code >= 0xdc00 && code <= 0xdfff) return true
  }
  return false
}

describe('display width', () => {
  test('plain, wide, combining and zero-width characters', async () => {
    expect(displayWidth('')).toBe(0)
    expect(displayWidth('worker-a')).toBe(8)
    expect(displayWidth('日本語')).toBe(6)
    expect(displayWidth('한글')).toBe(4)
    expect(displayWidth('😀')).toBe(2)
    expect(displayWidth('e\u0301')).toBe(1)
    expect(displayWidth('a\u200db')).toBe(2)
    expect(displayWidth('a\tb\n')).toBe(2)
    expect(displayWidth('ＡＢ')).toBe(4)
    expect(displayWidth('…')).toBe(1)
  })
})

describe('cutting text', () => {
  test('a text that fits is returned as it is; a cut one ends with an ellipsis', async () => {
    expect(clipText('worker-a', 8)).toBe('worker-a')
    expect(clipText('worker-a', 20)).toBe('worker-a')
    expect(clipText('abcdefghij', 5)).toBe('abcd…')
    expect(clipText('abcdefghij', 1)).toBe(ELLIPSIS)
    expect(clipText('abcdefghij', 0)).toBe('')
    expect(clipText('abcdefghij', -3)).toBe('')
    expect(clipText('abcdefghij', Number.NaN)).toBe('')
    expect(clipText('', 5)).toBe('')
  })

  test('wide characters count as two columns and are never cut in half', async () => {
    expect(clipText('日本語テキスト', 5)).toBe('日本…')
    expect(clipText('日本語', 4)).toBe('日…')
    expect(clipText('日本語', 2)).toBe('…')
    expect(clipText('日本語', 6)).toBe('日本語')
    expect(clipText('😀😀😀', 4)).toBe('😀…')
    expect(clipText('😀😀😀', 5)).toBe('😀😀…')
    expect(hasLoneSurrogate(clipText('😀😀😀', 3))).toBe(false)
  })

  test('a combining mark stays with its letter', async () => {
    const text = 'e\u0301e\u0301e\u0301'
    expect(clipText(text, 3)).toBe(text)
    expect(clipText(text, 2)).toBe('e\u0301…')
  })

  test('a line break becomes a space and other control characters go', async () => {
    expect(clipText('one\ntwo', 20)).toBe('one two')
    expect(clipText('one\r\n\ttwo', 20)).toBe('one two')
    expect(clipText('a\u001b[31mb', 20)).toBe('a[31mb')
  })

  test('cutting the middle keeps both ends', async () => {
    expect(clipMiddle('abcdefghij', 5)).toBe('ab…ij')
    expect(clipMiddle('abcdefghij', 6)).toBe('abc…ij')
    expect(clipMiddle('abcdefghij', 10)).toBe('abcdefghij')
    expect(clipMiddle('abcdefghij', 1)).toBe('…')
    expect(clipMiddle('abcdefghij', 2)).toBe('a…')
    expect(clipMiddle('abcdefghij', 0)).toBe('')
    expect(clipMiddle('日本語テキスト', 7)).toBe('日…ト')
    expect(clipMiddle('team-alpha-worker-17', 12)).toBe('team-a…er-17')
  })

  test('no cut is wider than asked or splits a surrogate pair, for many texts and widths', async () => {
    const texts = [
      'worker-a',
      'a much longer session name than fits',
      '日本語のセッション名',
      '😀 mixed 日本 text e\u0301 with marks',
      '👨\u200d👩\u200d👧 family',
      '\ud83d lone',
      'a\u0301\u0302\u0303b',
      '',
    ]
    const wrong: string[] = []
    for (const text of texts) {
      for (let width = 0; width <= 45; width++) {
        for (const [name, cut] of [
          ['clipText', clipText(text, width)],
          ['clipMiddle', clipMiddle(text, width)],
        ] as const) {
          if (displayWidth(cut) > width) wrong.push(`${name} too wide: ${JSON.stringify(text)} at ${width}`)
          if (!hasLoneSurrogate(text) && hasLoneSurrogate(cut)) wrong.push(`${name} split a pair: ${JSON.stringify(text)} at ${width}`)
          if (displayWidth(text) <= width && cut !== text.replace(/\u001b/g, '')) wrong.push(`${name} changed a text that fits: ${JSON.stringify(text)} at ${width}`)
        }
        for (const maxLines of [1, 2, 5]) {
          const lines = wrapText(text, width, maxLines)
          if (lines.length > maxLines) wrong.push(`wrapText too many lines: ${JSON.stringify(text)} at ${width}`)
          for (const line of lines) {
            if (displayWidth(line) > width) wrong.push(`wrapText too wide: ${JSON.stringify(text)} at ${width}`)
            if (!hasLoneSurrogate(text) && hasLoneSurrogate(line)) wrong.push(`wrapText split a pair: ${JSON.stringify(text)} at ${width}`)
          }
        }
      }
    }
    expect(wrong).toEqual([])
  })
})

describe('wrapping text', () => {
  test('lines break at spaces', async () => {
    expect(wrapText('the quick brown fox', 10, 5)).toEqual(['the quick', 'brown fox'])
    expect(wrapText('the quick brown fox', 40, 5)).toEqual(['the quick brown fox'])
    expect(wrapText('  spaced   out  ', 40, 5)).toEqual(['spaced out'])
  })

  test('the last line ends with an ellipsis when text is left over', async () => {
    expect(wrapText('the quick brown fox', 10, 1)).toEqual(['the quick…'])
    expect(wrapText('the quick brown fox jumps', 9, 2)).toEqual(['the quick', 'brown fo…'])
    expect(wrapText('the quick brown fox', 10, 2)).toEqual(['the quick', 'brown fox'])
  })

  test('a word longer than a line is broken inside', async () => {
    expect(wrapText('aaaaaaaaaaaa', 5, 3)).toEqual(['aaaaa', 'aaaaa', 'aa'])
    expect(wrapText('aaaaaaaaaaaa', 5, 2)).toEqual(['aaaaa', 'aaaa…'])
    expect(wrapText('日本語テキスト', 5, 5)).toEqual(['日本', '語テ', 'キス', 'ト'])
  })

  test('a line break in the text starts a new line; empty lines at the end are left out', async () => {
    expect(wrapText('one\ntwo', 10, 5)).toEqual(['one', 'two'])
    expect(wrapText('one\n\ntwo', 10, 5)).toEqual(['one', '', 'two'])
    expect(wrapText('one\n\n\n', 10, 5)).toEqual(['one'])
    expect(wrapText('one\r\ntwo', 10, 1)).toEqual(['one…'])
  })

  test('no room gives no lines', async () => {
    expect(wrapText('text', 0, 5)).toEqual([])
    expect(wrapText('text', 5, 0)).toEqual([])
    expect(wrapText('', 5, 5)).toEqual([])
    // A character wider than the line cannot be shown.
    expect(wrapText('日本', 1, 5)).toEqual([])
  })
})

describe('one line made of parts', () => {
  const parts: ColumnPart[] = [
    { id: 'name', priority: 3, min: 10, preferred: 30 },
    { id: 'state', priority: 2, min: 8, preferred: 12 },
    { id: 'trail', priority: 1, min: 4, preferred: 10 },
  ]
  const widths = (fitted: FittedPart[]) => fitted.map(part => part.width)

  test('a 40-column pane: every part is shown and the name takes what is left', async () => {
    expect(widths(fitColumns(parts, 40, 1))).toEqual([26, 8, 4])
    expect(fitColumns(parts, 40, 1).some(part => part.isDropped)).toBe(false)
  })

  test('a wide pane gives each part what it would like and no more', async () => {
    expect(widths(fitColumns(parts, 220, 1))).toEqual([30, 12, 10])
  })

  test('the lowest priority is dropped before a higher one is cut', async () => {
    expect(fitColumns(parts, 20, 1)).toEqual([
      { id: 'name', width: 11, isDropped: false },
      { id: 'state', width: 8, isDropped: false },
      { id: 'trail', width: 0, isDropped: true },
    ])
    expect(widths(fitColumns(parts, 12, 1))).toEqual([12, 0, 0])
  })

  test('only the last part left is cut below its minimum', async () => {
    expect(widths(fitColumns(parts, 5, 1))).toEqual([5, 0, 0])
    expect(fitColumns(parts, 0, 1).every(part => part.isDropped)).toBe(true)
  })

  test('the order given is kept, whatever the priorities', async () => {
    const mixed: ColumnPart[] = [
      { id: 'low', priority: 1, min: 6, preferred: 6 },
      { id: 'high', priority: 9, min: 6, preferred: 20 },
      { id: 'low-too', priority: 1, min: 6, preferred: 6 },
    ]
    // Of two parts with the same priority, the later one goes first.
    expect(widths(fitColumns(mixed, 13))).toEqual([6, 7, 0])
    expect(widths(fitColumns(mixed, 40))).toEqual([6, 20, 6])
  })

  test('the widths and gaps never add up to more than the columns, for many sizes', async () => {
    const wrong: string[] = []
    const sets: ColumnPart[][] = [
      parts,
      [],
      [{ id: 'only', priority: 0, min: 50, preferred: 10 }],
      [
        { id: 'a', priority: 1, min: 0, preferred: 5 },
        { id: 'b', priority: 1, min: 3, preferred: 3 },
        { id: 'c', priority: 2, min: -4, preferred: Number.NaN },
        { id: 'd', priority: Number.NaN, min: 2.7, preferred: 9.2 },
      ],
    ]
    for (const set of sets) {
      for (const gap of [0, 1, 3]) {
        for (let columns = -2; columns <= 240; columns++) {
          const fitted = fitColumns(set, columns, gap)
          const shown = fitted.filter(part => !part.isDropped)
          const used = shown.reduce((sum, part) => sum + part.width, 0) + gap * Math.max(0, shown.length - 1)
          if (fitted.length !== set.length) wrong.push(`a part is missing at ${columns}`)
          if (used > Math.max(0, columns)) wrong.push(`too wide at ${columns}: ${used}`)
          for (const [index, part] of fitted.entries()) {
            if (part.width < 0 || !Number.isInteger(part.width)) wrong.push(`a bad width at ${columns}`)
            if (part.isDropped !== (part.width === 0)) wrong.push(`dropped and width disagree at ${columns}`)
            const asked = set[index] as ColumnPart
            const most = Math.max(Math.floor(asked.min) || 0, Math.floor(asked.preferred) || 0, 0)
            if (part.width > most) wrong.push(`more than preferred at ${columns}`)
          }
        }
      }
    }
    expect(wrong).toEqual([])
  })
})

describe('the rows of the board', () => {
  test('a pane below the minimum is too small, and says what the minimum is', async () => {
    expect(planBoard({ ...base, rows: MIN_BOARD.rows - 1 })).toEqual({ kind: 'tooSmall', columns: 80, rows: 4, minColumns: 20, minRows: 5 })
    expect(planBoard({ ...base, columns: MIN_BOARD.columns - 1 }).kind).toBe('tooSmall')
    expect(planBoard({ ...base, rows: Number.NaN }).kind).toBe('tooSmall')
    expect(planBoard({ ...base, rows: -10, columns: -10 }).kind).toBe('tooSmall')
    expect(planBoard({ ...base, rows: MIN_BOARD.rows, columns: MIN_BOARD.columns }).kind).toBe('board')
  })

  test('a 10-row pane with a session shown: the footer, rules, queue and crumbs go, in that order', async () => {
    const plan = board({ rows: 10, listCount: 30, selectedIndex: 7, hasDetail: true, hasCoordinatorLine: true, queueLines: 2 })
    expect(plan.regions).toEqual({
      header: 1,
      coordinator: 1,
      queue: 0,
      crumbs: 0,
      list: 3,
      tabs: 1,
      held: 0,
      detail: 4,
      typingBar: 0,
      problems: 0,
      footer: 0,
      rules: 0,
    })
    expect(plan.dropped).toEqual(['footer', 'rules', 'queue', 'crumbs'])
    expect(plan.window).toEqual({ from: 6, to: 9, above: 6, below: 21 })
    expect(total(plan)).toBe(10)
    expect(plan.spare).toBe(0)
  })

  test('a 10-row pane with no session shown gives the list what the rest leaves', async () => {
    const plan = board({ rows: 10, listCount: 30, selectedIndex: 29 })
    // header, crumbs, a rule above the list, a rule and two lines of footer: 6. The list has 4.
    expect(plan.regions.list).toBe(4)
    expect(plan.regions.footer).toBe(2)
    expect(plan.rules).toEqual({ aboveList: true, aboveDetail: false, aboveFooter: true })
    expect(plan.window).toEqual({ from: 26, to: 30, above: 26, below: 0 })
    expect(plan.dropped).toEqual([])
    expect(total(plan)).toBe(10)
  })

  test('a 6-row pane keeps the selected row, the held request, the typing bar and the detail', async () => {
    const plan = board({
      rows: 6,
      listCount: 30,
      selectedIndex: 12,
      hasDetail: true,
      hasHeld: true,
      hasCoordinatorLine: true,
      isTypingBarShown: true,
      queueLines: 3,
    })
    expect(plan.regions).toEqual({
      header: 0,
      coordinator: 0,
      queue: 0,
      crumbs: 0,
      list: 1,
      tabs: 1,
      held: 2,
      detail: 1,
      typingBar: 1,
      problems: 0,
      footer: 0,
      rules: 0,
    })
    expect(plan.window).toEqual({ from: 12, to: 13, above: 12, below: 17 })
    expect(plan.dropped).toEqual(['footer', 'rules', 'queue', 'crumbs', 'coordinator', 'header'])
  })

  test('a held request in a short pane is never dropped and grows before the detail does', async () => {
    const plan = board({ rows: 8, listCount: 30, selectedIndex: 3, hasDetail: true, hasHeld: true })
    expect(plan.regions.held).toBe(3)
    expect(plan.regions.list).toBe(1)
    expect(plan.regions.detail).toBe(2)
    expect(plan.regions.tabs).toBe(1)
    expect(plan.regions.header).toBe(1)
    expect(plan.window.from).toBe(3)
    expect(total(plan)).toBe(8)
    // At the minimum size it still has its two rows.
    expect(board({ rows: 5, hasDetail: true, hasHeld: true, isTypingBarShown: true }).regions.held).toBe(2)
    // With room it gets what it asked for.
    expect(board({ rows: 40, hasDetail: true, hasHeld: true, heldLines: 6 }).regions.held).toBe(6)
  })

  test('a 40-column pane is planned like any other width', async () => {
    const plan = board({ columns: 40, rows: 24, hasDetail: true })
    expect(plan.columns).toBe(40)
    expect(total(plan)).toBe(24)
    expect(clipText('a much longer session name than fits', plan.columns - 30)).toBe('a much lo…')
  })

  test('a 220 by 56 pane with a list of 200: the list takes about a third, the detail the rest', async () => {
    const input = { columns: 220, rows: 56, listCount: 200, hasDetail: true, hasCoordinatorLine: true, queueLines: 4 }
    const middle = board({ ...input, selectedIndex: 100 })
    expect(middle.regions).toEqual({
      header: 1,
      coordinator: 1,
      queue: 4,
      crumbs: 1,
      list: 16,
      tabs: 1,
      held: 0,
      detail: 27,
      typingBar: 0,
      problems: 0,
      footer: 2,
      rules: 3,
    })
    expect(middle.rules).toEqual({ aboveList: true, aboveDetail: true, aboveFooter: true })
    expect(middle.dropped).toEqual([])
    expect(total(middle)).toBe(56)
    expect(middle.window).toEqual({ from: 92, to: 108, above: 92, below: 92 })

    const start: ListWindow = board({ ...input, selectedIndex: 0 }).window
    expect(start).toEqual({ from: 0, to: 16, above: 0, below: 184 })
    const end: ListWindow = board({ ...input, selectedIndex: 199 }).window
    expect(end).toEqual({ from: 184, to: 200, above: 184, below: 0 })
  })

  test('a list of 200 with no session shown fills the pane around the selection', async () => {
    const input = { columns: 220, rows: 56, listCount: 200 }
    // header, crumbs, a rule, a rule and two lines of footer: 6. The list has 50.
    expect(board({ ...input, selectedIndex: 0 }).window).toEqual({ from: 0, to: 50, above: 0, below: 150 })
    expect(board({ ...input, selectedIndex: 100 }).window).toEqual({ from: 75, to: 125, above: 75, below: 75 })
    expect(board({ ...input, selectedIndex: 199 }).window).toEqual({ from: 150, to: 200, above: 150, below: 0 })
  })

  test('a selection out of range is the nearest row; an empty list keeps one row to say so', async () => {
    expect(board({ listCount: 200, selectedIndex: 999 }).window.to).toBe(200)
    expect(board({ listCount: 200, selectedIndex: -5 }).window.from).toBe(0)
    expect(board({ listCount: 200, selectedIndex: Number.NaN }).window.from).toBe(0)
    const empty = board({ listCount: 0 })
    expect(empty.window).toEqual({ from: 0, to: 0, above: 0, below: 0 })
    expect(empty.regions.list).toBe(1)
  })

  test('a short list leaves rows spare without a session shown, and gives them to the detail with one', async () => {
    const plain = board({ rows: 40, listCount: 2 })
    expect(plain.regions.list).toBe(2)
    expect(plain.spare).toBe(40 - total(plain))
    expect(plain.spare > 0).toBe(true)
    const shown = board({ rows: 40, listCount: 2, hasDetail: true })
    expect(shown.spare).toBe(0)
    expect(shown.regions.detail).toBe(40 - total(shown) + shown.regions.detail)
  })

  // Split by height, so that each part keeps well inside a test's time.
  const HEIGHTS = [[...Array(12).keys()], [12, 13, 14, 15, 16, 17, 18, 19, 20, 21], [22, 23, 24, 25, 26, 27, 28, 29, 30, 31], [40, 56, 70, 200]]
  for (const rowSizes of HEIGHTS) test(`for every size and content, ${rowSizes[0]} to ${rowSizes[rowSizes.length - 1]} rows: never more rows than the pane has, the selected row in the window, nothing negative`, async () => {
    const wrong: string[] = []
    let boards = 0
    for (const rows of rowSizes) {
      // The width only decides whether there is a board: the rows do not depend on it.
      for (const columns of [19, 20, 220]) {
        for (const listCount of [0, 1, 2, 5, 30, 200]) {
          for (const selectedIndex of [0, Math.floor(listCount / 2), listCount - 1, -1, 999]) {
            for (let flags = 0; flags < 16; flags++) {
              for (const footerLines of [0, 2, 4]) {
                for (const queueLines of [0, 4]) {
                  const input: BoardInput = {
                    columns,
                    rows,
                    listCount,
                    selectedIndex,
                    hasDetail: (flags & 1) > 0,
                    hasHeld: (flags & 2) > 0,
                    hasCoordinatorLine: (flags & 4) > 0,
                    isTypingBarShown: (flags & 8) > 0,
                    footerLines,
                    queueLines,
                  }
                  const plan = planBoard(input)
                  // Written out only for a board that is wrong.
                  const at = { toString: () => JSON.stringify(input) }
                  if (plan.kind === 'tooSmall') {
                    if (rows >= MIN_BOARD.rows && columns >= MIN_BOARD.columns) wrong.push(`too small at a usable size: ${at}`)
                    continue
                  }
                  boards++
                  if (rows < MIN_BOARD.rows || columns < MIN_BOARD.columns) wrong.push(`a board below the minimum: ${at}`)
                  for (const region of REGIONS) {
                    const got = plan.regions[region]
                    if (!Number.isInteger(got) || got < 0) wrong.push(`a bad row count for ${region}: ${at}`)
                  }
                  if (plan.spare < 0) wrong.push(`negative spare: ${at}`)
                  if (total(plan) + plan.spare !== rows) wrong.push(`rows do not add up: ${at}`)
                  if (total(plan) > rows) wrong.push(`more rows than the pane: ${at}`)
                  // What is never dropped.
                  if (plan.regions.list < 1) wrong.push(`no list row: ${at}`)
                  if (input.hasHeld && plan.regions.held < 2) wrong.push(`the held request lost its rows: ${at}`)
                  if (!input.hasHeld && plan.regions.held !== 0) wrong.push(`a held box nobody asked for: ${at}`)
                  if (input.isTypingBarShown !== (plan.regions.typingBar === 1)) wrong.push(`typing bar: ${at}`)
                  if (input.hasDetail !== plan.regions.detail > 0) wrong.push(`detail: ${at}`)
                  if (!input.hasDetail && plan.regions.tabs !== 0) wrong.push(`tabs with no session: ${at}`)
                  if (plan.regions.footer > footerLines || plan.regions.queue > queueLines) wrong.push(`more than asked: ${at}`)
                  const drawn = [plan.rules.aboveList, plan.rules.aboveDetail, plan.rules.aboveFooter].filter(Boolean).length
                  if (drawn !== plan.regions.rules) wrong.push(`rules disagree: ${at}`)
                  if (plan.rules.aboveFooter && plan.regions.footer === 0) wrong.push(`a rule above no footer: ${at}`)
                  // The window.
                  const { from, to, above, below } = plan.window
                  if (from < 0 || to < from || to > listCount || above !== from || below !== listCount - to) wrong.push(`a bad window: ${at}`)
                  if (to - from > plan.regions.list) wrong.push(`a window larger than the list rows: ${at}`)
                  if (listCount > 0) {
                    const selected = Math.min(Math.max(0, selectedIndex), listCount - 1)
                    if (selected < from || selected >= to) wrong.push(`the selected row is outside the window: ${at}`)
                    if (to - from !== Math.min(plan.regions.list, listCount)) wrong.push(`list rows left empty: ${at}`)
                  }
                  // The order things go in: once a region is dropped, everything that goes before it has no row.
                  for (const [index, region] of DROP_ORDER.entries()) {
                    if (!plan.dropped.includes(region)) continue
                    for (const earlier of DROP_ORDER.slice(0, index)) {
                      if (plan.regions[earlier] > 0) wrong.push(`${earlier} kept while ${region} was dropped: ${at}`)
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
    expect(wrong.slice(0, 5)).toEqual([])
    expect(boards > 1_000).toBe(true)
  })
})
