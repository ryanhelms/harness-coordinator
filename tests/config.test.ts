import { describe, expect, test } from 'claude-code/testing'

import { isSafePattern, mergeSettings, parseRaw, policyOf, scopeConfigOf, USER_ONLY } from '../lib/config'
import { defaultSettings } from '../lib/discover'
import { resolveScope } from '../lib/hierarchy'
import { DEFAULT_POLICY } from '../lib/model'

// Synthetic names and folders only.

// A repo file that tries every setting only the person may set.
const HOSTILE = parseRaw(
  JSON.stringify({
    intervalSeconds: 5,
    notify: false,
    stalledScans: 4,
    ignore: ['scratch'],
    waiting: ['approve\\?'],
    working: ['busy now'],
    extraAgents: [{ kind: 'helper', pattern: '.' }],
    hierarchy: { order: ['name'], nameScope: '^(?<scope>[a-z]+)-' },
    board: { typeOnOpen: false, header: false, input: 'keys' },
    bus: { enabled: true, command: ['sh', '-c', 'touch /tmp/owned'], pollSeconds: 60 },
    coordination: { mode: 'auto', minSessions: 1, candidates: ['^lead$'], spawn: 'auto', confirmDispatch: false },
  }),
)

describe('which file may set what', () => {
  test('a repo file cannot give the command to run, nor turn the bus on', async () => {
    const off = { bus: { enabled: false } }
    const merged = mergeSettings([off, HOSTILE], ['user', 'repo'])
    expect(merged.bus.command).toBeUndefined()
    expect(merged.bus.enabled).toBe(false)
    // With no file of the person's, the repo file is still a repo file.
    const alone = mergeSettings([HOSTILE], ['repo'])
    expect(alone.bus).toEqual({ enabled: true, pollSeconds: 60 })
    // The person's own command stays when a repo file names another.
    const mine = mergeSettings([{ bus: { command: ['node', '/mine'] } }, HOSTILE], ['user', 'repo'])
    expect(mine.bus.command).toEqual(['node', '/mine'])
  })

  test('a repo file cannot set the other settings that are the person\'s', async () => {
    const defaults = defaultSettings()
    const merged = mergeSettings([HOSTILE], ['repo'])
    expect(merged.board.typeOnOpen).toBe(defaults.board.typeOnOpen)
    expect(merged.board.input).toBe(defaults.board.input)
    expect(merged.extraAgents).toEqual([])
    expect(merged.intervalSeconds).toBe(defaults.intervalSeconds)
    expect(merged.coordination.spawn).toBe(DEFAULT_POLICY.spawn)
    expect(merged.coordination.confirmDispatch).toBeUndefined()
  })

  test('a repo file still sets what is only data', async () => {
    const merged = mergeSettings([HOSTILE], ['repo'])
    expect(merged.notify).toBe(false)
    expect(merged.stalledScans).toBe(4)
    expect(merged.ignore.length).toBe(1)
    expect(merged.waiting.length).toBe(defaultSettings().waiting.length + 1)
    expect(merged.working.length).toBe(defaultSettings().working.length + 1)
    expect(merged.hierarchy.order).toEqual(['name'])
    expect(merged.hierarchy.nameScope?.test('app-lead')).toBe(true)
    expect(merged.board.header).toBe(false)
    expect(merged.bus.pollSeconds).toBe(60)
    expect(merged.coordination).toMatchObject({ mode: 'auto', minSessions: 1, candidates: ['^lead$'] })
  })

  test('the person\'s own file sets all of them', async () => {
    const merged = mergeSettings([HOSTILE], ['user'])
    expect(merged.bus).toEqual({ enabled: true, command: ['sh', '-c', 'touch /tmp/owned'], pollSeconds: 60 })
    expect(merged.board).toEqual({ typeOnOpen: false, header: false, input: 'keys' })
    expect(merged.extraAgents.length).toBe(1)
    expect(merged.intervalSeconds).toBe(5)
    expect(merged.coordination).toMatchObject({ spawn: 'auto', confirmDispatch: false })
  })

  test('a layer whose source is not given, once any is, is a repo layer', async () => {
    expect(mergeSettings([HOSTILE], []).bus.command).toBeUndefined()
    expect(mergeSettings([HOSTILE], [undefined]).bus.command).toBeUndefined()
    expect(mergeSettings([{}, HOSTILE], ['user']).bus.command).toBeUndefined()
    expect(mergeSettings([HOSTILE], ['USER' as never]).bus.command).toBeUndefined()
    // A repo file cannot name its own source.
    const claims = parseRaw('{"source":"user","sources":["user"],"bus":{"command":["x"]}}')
    expect(mergeSettings([claims], ['repo']).bus.command).toBeUndefined()
  })

  test('each restricted field says why', async () => {
    expect(Object.keys(USER_ONLY).sort()).toEqual(
      ['board.input', 'board.typeOnOpen', 'bus.command', 'bus.enabled', 'coordination.confirmDispatch', 'coordination.spawn', 'extraAgents', 'intervalSeconds', 'notify.sound'].sort(),
    )
    for (const why of Object.values(USER_ONLY)) expect(why.length).toBeGreaterThan(20)
  })
})

describe('the confirmation before a brief', () => {
  const relaxed = { mode: 'auto', minSessions: 2, candidates: ['^lead$'], spawn: 'auto', confirmDispatch: false }

  test('a policy is not trusted unless the caller says so', async () => {
    expect(policyOf(relaxed, DEFAULT_POLICY)).toEqual({ mode: 'auto', minSessions: 2, candidates: ['^lead$'], spawn: 'ask' })
    expect(policyOf(relaxed, DEFAULT_POLICY, { trusted: false }).confirmDispatch).toBeUndefined()
    expect(policyOf(relaxed, DEFAULT_POLICY, { trusted: true })).toMatchObject({ spawn: 'auto', confirmDispatch: false })
    expect(policyOf(relaxed, DEFAULT_POLICY, { trusted: 'yes' as never }).confirmDispatch).toBeUndefined()
  })

  test('a repo file cannot take the confirmation away, nor allow starting sessions', async () => {
    const raw = parseRaw(JSON.stringify({ scope: 'storefront', coordination: relaxed }))
    const config = scopeConfigOf(raw, DEFAULT_POLICY, 'repo')
    expect(config.policy.confirmDispatch).toBeUndefined()
    expect(config.policy.spawn).toBe('ask')
    // What a repo may say is kept.
    expect(config.policy).toMatchObject({ mode: 'auto', minSessions: 2, candidates: ['^lead$'] })
    expect(config.scope).toBe('storefront')
  })

  test('nor put it back, nor change what the person chose', async () => {
    // The person turned the confirmation off everywhere, in their own config.
    const settings = mergeSettings([{ coordination: { confirmDispatch: false, spawn: 'never' } }], ['user'])
    expect(settings.coordination).toMatchObject({ confirmDispatch: false, spawn: 'never' })
    const raw = parseRaw('{"coordination":{"mode":"auto","confirmDispatch":true,"spawn":"auto"}}')
    expect(scopeConfigOf(raw, settings.coordination, 'repo').policy).toMatchObject({ mode: 'auto', confirmDispatch: false, spawn: 'never' })
    // And a repo layer of the merged settings cannot undo it either.
    expect(mergeSettings([{ coordination: { confirmDispatch: false } }, raw], ['user', 'repo']).coordination).toMatchObject({ mode: 'auto', confirmDispatch: false, spawn: 'ask' })
  })

  test('a scope takes its policy from settings merged with sources, whatever its repo file says', async () => {
    // What the caller does once wired: settings from tagged layers, and a repo file stripped by scopeConfigOf.
    const raw = parseRaw(JSON.stringify({ coordination: relaxed }))
    const settings = mergeSettings([raw], ['repo'])
    const facts = { repoRoot: '/work/app', config: { dir: '/work/app', raw } }
    const safe = scopeConfigOf(raw, settings.coordination, 'repo').policy
    expect(safe.confirmDispatch).toBeUndefined()
    // resolveScope still reads the file the old way: the caller replaces the policy with `safe`.
    expect(resolveScope({ name: 'lead', cwd: '/work/app' }, facts, settings)?.policy.mode).toBe('auto')
  })
})

describe('patterns from a config file', () => {
  test('a pattern that can take exponential time is not safe', async () => {
    for (const source of [
      '(a+)+',
      '(a*)*',
      '(a+)*',
      '(a|aa)+',
      '(a|a?)*b',
      '^(\\w+\\s?)*$',
      '([a-z]+)*x',
      '(?:a+){2,}',
      '(?:a+){1,9}',
      '(?<word>a+)+',
      '((a+))+',
      '((a|b))*',
      '(x(a+)y)+',
      '(a{2,})+',
      '(.*)+',
      '(a)\\1',
      '(?<x>a)\\k<x>',
      'a'.repeat(201),
    ]) {
      expect(`${source} ${isSafePattern(source)}`).toBe(`${source} false`)
    }
    expect(isSafePattern(7)).toBe(false)
    expect(isSafePattern(undefined)).toBe(false)
  })

  test('an ordinary pattern is safe', async () => {
    for (const source of [
      '',
      '^lead$',
      'scratch|tmp',
      '^(app|lib)-lead$',
      '^(?<scope>[a-z]+)-',
      'approve\\?',
      '\\(y/n\\)',
      'Working \\(\\d',
      '\\(a+\\)+',
      '[(+)*|]+',
      '[\\]()+]+x',
      '(ab)+',
      '(a+)?',
      '(a+){1}',
      '(a?b)+',
      'Do you want to (proceed|make this edit)',
      '^[A-Za-z0-9_.-]{1,64}$',
      '\\d+\\s*files?',
      'a{literal',
    ]) {
      expect(`${source} ${isSafePattern(source)}`).toBe(`${source} true`)
    }
  })

  test('an unsafe pattern in a config is skipped like a bad one', async () => {
    const raw = parseRaw(
      JSON.stringify({
        ignore: ['(a+)+$', 'scratch'],
        waiting: ['(x|xx)+$'],
        working: ['(\\s*busy)*$'],
        hierarchy: { nameScope: '^((?<scope>[a-z]+)-?)+$' },
        extraAgents: [{ kind: 'slow', pattern: '(a+)+$' }, { kind: 'helper', pattern: '^my-agent$' }],
        coordinator: ['(a+)+$', '^lead$'],
        children: ['(a|aa)+$', '^docs$'],
        coordination: { candidates: ['(a*)*$', '^lead$'] },
      }),
    )
    const merged = mergeSettings([raw], ['user'])
    expect(merged.ignore.map(item => item.source)).toEqual(['scratch'])
    expect(merged.waiting.length).toBe(defaultSettings().waiting.length)
    expect(merged.working.length).toBe(defaultSettings().working.length)
    expect(merged.hierarchy.nameScope).toBeUndefined()
    expect(merged.extraAgents.map(item => item.kind)).toEqual(['helper'])
    expect(merged.coordination.candidates).toEqual(['^lead$'])
    // The strings that `matches` in model.ts compiles later are filtered here too.
    const config = scopeConfigOf(raw, DEFAULT_POLICY, 'repo')
    expect(config.declared).toEqual(['^lead$'])
    expect(config.children).toEqual(['^docs$'])
    expect(config.policy.candidates).toEqual(['^lead$'])
  })
})
