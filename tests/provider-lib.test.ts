import { describe, expect, test } from 'claude-code/testing'

import { parsePresence } from '../lib/bus'
import { findProcessAgents, parsePs, defaultSettings } from '../lib/discover'
import { displayWidth } from '../lib/layout'
import { PROVIDER_COLUMNS, PROVIDER_LOOK, modelFromArgs, modelLine, ownModelOf, providerFacts, providerOf, shortModel } from '../lib/provider'
import { cleanMember, cleanPresence } from '../lib/validate'

// The provider of each agent kind, short model names, and what a file or a
// command line may put on a row. Names are synthetic.

describe('provider marks', () => {
  test('each kind maps to its provider; aider and unknown kinds are other', () => {
    expect(providerOf('claude')).toBe('anthropic')
    expect(providerOf('codex')).toBe('openai')
    expect(providerOf('gemini')).toBe('google')
    expect(providerOf('aider')).toBe('other')
    expect(providerOf('opencode')).toBe('other')
    expect(providerOf('my-gpt-wrapper')).toBe('openai')
    expect(providerOf(undefined)).toBe('other')
  })

  test('every mark is one narrow character, distinct, and not one the board already uses', () => {
    const used = ['◆', '▲', '●', '○', '·', '◉', '▣', '▸', '▁', '▅', '▇', '□']
    const glyphs = Object.values(PROVIDER_LOOK).map(look => look.glyph)
    for (const glyph of glyphs) {
      expect([...glyph].length).toBe(1)
      expect(displayWidth(glyph)).toBe(1)
      expect(used).not.toContain(glyph)
      // Below U+FFFF, and not an emoji presentation.
      expect((glyph.codePointAt(0) ?? 0) < 0xffff).toBe(true)
      expect(/\p{Emoji_Presentation}/u.test(glyph)).toBe(false)
    }
    expect(new Set(glyphs).size).toBe(glyphs.length)
    expect(PROVIDER_COLUMNS).toBe(displayWidth(`${PROVIDER_LOOK.anthropic.glyph} `))
  })
})

describe('model names', () => {
  test('Claude model ids are shortened; the short form gives itself back', () => {
    expect(shortModel('claude-opus-5-5')).toBe('opus 5.5')
    expect(shortModel('claude-opus-5-5[1m]')).toBe('opus 5.5')
    expect(shortModel('claude-haiku-4-5-20251001')).toBe('haiku 4.5')
    expect(shortModel('claude-3-5-sonnet-20241022')).toBe('sonnet 3.5')
    expect(shortModel('anthropic/claude-sonnet-4-5')).toBe('sonnet 4.5')
    expect(shortModel('opus 5.5')).toBe('opus 5.5')
    expect(shortModel('haiku')).toBe('haiku')
    expect(shortModel('gpt-5-codex')).toBe('gpt-5-codex')
  })

  test('the line reads model · effort, and is absent when neither is known', () => {
    expect(modelLine('claude-opus-5-5', 'high')).toBe('opus 5.5 · high')
    expect(modelLine('haiku', 'medium')).toBe('haiku · medium')
    expect(modelLine(undefined, 'low')).toBe('low')
    expect(modelLine(undefined, undefined)).toBeUndefined()
    expect(ownModelOf('claude-opus-5-5', 4096)).toEqual({ model: 'opus 5.5' })
  })

  test('the session’s own presence wins over what its command line said', () => {
    const member = cleanMember({ key: 'codex:42', kind: 'codex', model: 'gpt-5', effort: 'low' })
    expect(member && providerFacts(member, [])).toEqual({ provider: 'openai', model: 'gpt-5 · low' })
    const claude = cleanMember({ key: 'claude:s-2', kind: 'claude' })
    expect(claude && providerFacts(claude, [{ key: 'claude:s-2', busId: 'worker-b', at: 0, model: 'opus 5.5', effort: 'high' }])).toEqual({
      provider: 'anthropic',
      model: 'opus 5.5 · high',
    })
    expect(claude && providerFacts(claude, undefined)).toEqual({ provider: 'anthropic' })
  })
})

describe('values from files and command lines', () => {
  test('a presence file with bad characters in its model or effort keeps the record and drops the value', () => {
    const bad = { key: 'claude:s-2', busId: 'worker-b', at: 1, model: 'opus\u001b[31m', effort: 'high; rm -rf /' }
    expect(cleanPresence(bad)).toEqual({ key: 'claude:s-2', busId: 'worker-b', at: 1 })
    expect(parsePresence(JSON.stringify(bad))?.model).toBeUndefined()
    expect(parsePresence(JSON.stringify(bad))?.effort).toBeUndefined()
    expect(cleanPresence({ ...bad, model: 'x'.repeat(41), effort: 'high' })?.model).toBeUndefined()
    expect(cleanPresence({ ...bad, model: 'claude-opus-5-5[1m]' })?.model).toBeUndefined()
    expect(cleanPresence({ ...bad, model: 'opus 5.5', effort: 'high' })).toMatchObject({ model: 'opus 5.5', effort: 'high' })
  })

  test('a snapshot member with a bad model is kept without it', () => {
    expect(cleanMember({ key: 'codex:42', kind: 'codex', model: '<b>gpt</b>' })?.model).toBeUndefined()
    expect(cleanMember({ key: 'codex:42', kind: 'codex', model: 'gpt-5', effort: 'high' })).toMatchObject({ model: 'gpt-5', effort: 'high' })
  })

  test('the model comes from --model, --model= and -m where -m means the model; aider’s -m is a message', () => {
    expect(modelFromArgs('codex --model gpt-5-codex -c model_reasoning_effort=high', 'codex')).toEqual({ model: 'gpt-5-codex', effort: 'high' })
    expect(modelFromArgs('codex -m o3', 'codex')).toEqual({ model: 'o3' })
    expect(modelFromArgs('gemini --model=gemini-2.5-pro', 'gemini')).toEqual({ model: 'gemini-2.5-pro' })
    expect(modelFromArgs('aider -m fix-the-bug', 'aider')).toEqual({})
    expect(modelFromArgs('aider --model sonnet', 'aider')).toEqual({ model: 'sonnet' })
    expect(modelFromArgs('codex --model $(evil)', 'codex')).toEqual({})
    expect(modelFromArgs('codex', 'codex')).toEqual({})
  })

  test('a process agent carries the model of its command line', () => {
    const rows = parsePs('42 1 codex --model gpt-5-codex\n43 1 gemini')
    const found = findProcessAgents(rows, defaultSettings())
    expect(found.find(agent => agent.pid === 42)).toMatchObject({ kind: 'codex', model: 'gpt-5-codex' })
    expect(found.find(agent => agent.pid === 43)?.model).toBeUndefined()
  })
})
