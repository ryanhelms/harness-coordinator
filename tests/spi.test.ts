import { describe, expect, test } from 'claude-code/testing'

import { parseMessagingEvents } from '../lib/bus'
import { defaultSettings, findProcessAgents, harnessesFromDiscovery, parsePs, parseSpiSessions } from '../lib/discover'
import {
  buildMessageReceivedSubscription,
  buildWireRequestEnvelope,
  contractProvidersDir,
  contractSubscriptionsDir,
  evaluateStateDiscovery,
  evaluateStaticOperation,
  parseProviderDescriptor,
  parseWireResponse,
  resolveSpiHomePath,
  resolveSpiSingleton,
  satisfiesSemver,
  workspaceHash,
  type SpiInjectedProvider,
  type SpiProviderRecord,
} from '../lib/spi'

// Pure SPI unit tests: 6-tier resolution, SemVer Option C ranges, state/static evaluators,
// wire codecs, CloudEvents subscription builders, and fail-open discovery/session adapters.

const record = (id: string, priority: number, over: Partial<SpiProviderRecord['descriptor']> = {}): SpiProviderRecord => ({
  file: `/home/test/.config/harness-spi/contracts/agent-messaging@1/providers/${id}.json`,
  descriptor: {
    spiVersion: '0.2',
    contract: 'agent-messaging@1',
    contractVersion: '1.1.0',
    id,
    enabled: true,
    priority,
    features: ['status', 'send', 'inbox'],
    transport: 'exec',
    exec: { command: `${id}-bin`, args: ['--stdio'] },
    ...over,
  },
})

describe('SPI SemVer and path resolution', () => {
  test('satisfiesSemver enforces Option C ranges', async () => {
    expect(satisfiesSemver('1.1.0', '^1.0.0')).toBe(true)
    expect(satisfiesSemver('2.0.0', '^1.0.0')).toBe(false)
    expect(satisfiesSemver('0.1.2', '^0.1.0')).toBe(true)
    expect(satisfiesSemver('0.2.0', '^0.1.0')).toBe(false)
    expect(satisfiesSemver('1.0.0', '>=1.0.0 <2.0.0')).toBe(true)
  })

  test('resolveSpiHomePath honors HARNESS_SPI_HOME, XDG_CONFIG_HOME, and HOME', async () => {
    expect(resolveSpiHomePath({ HARNESS_SPI_HOME: '/custom/spi/', HOME: '/home/u' })).toBe('/custom/spi')
    expect(resolveSpiHomePath({ XDG_CONFIG_HOME: '/xdg/', HOME: '/home/u' })).toBe('/xdg/harness-spi')
    expect(resolveSpiHomePath({ HOME: '/home/u/' })).toBe('/home/u/.config/harness-spi')
    expect(contractProvidersDir('/spi', 'agent-messaging@1')).toBe('/spi/contracts/agent-messaging@1/providers')
    expect(contractSubscriptionsDir('/spi', 'agent-messaging@1')).toBe('/spi/contracts/agent-messaging@1/subscriptions')
  })
})

describe('SPI 6-tier singleton resolution', () => {
  const providers = [record('alpha', 50), record('beta', 100)]

  test('zero providers fails open to fallback tier', async () => {
    const res = resolveSpiSingleton('agent-messaging@1', [], { requiredFeatures: ['status', 'send'] })
    expect(res.provider).toBeNull()
    expect(res.tier).toBe('fallback')
    expect(res.directive).toBe('builtin')
  })

  test('auto-priority picks highest priority, while user/workspace/env bindings swap providers', async () => {
    const auto = resolveSpiSingleton('agent-messaging@1', providers, { requiredFeatures: ['status', 'send'] })
    expect(auto.tier).toBe('auto-priority')
    expect(auto.provider?.kind).toBe('file')
    if (auto.provider?.kind === 'file') expect(auto.provider.descriptor.id).toBe('beta')

    const userBound = resolveSpiSingleton('agent-messaging@1', providers, {
      userBinding: { provider: 'alpha' },
      requiredFeatures: ['status', 'send'],
    })
    expect(userBound.tier).toBe('user-binding')
    if (userBound.provider?.kind === 'file') expect(userBound.provider.descriptor.id).toBe('alpha')

    const wsBound = resolveSpiSingleton('agent-messaging@1', providers, {
      userBinding: { provider: 'alpha' },
      workspaceBinding: { preferred: ['beta'] },
      requiredFeatures: ['status', 'send'],
    })
    expect(wsBound.tier).toBe('workspace')
    if (wsBound.provider?.kind === 'file') expect(wsBound.provider.descriptor.id).toBe('beta')

    const envDisabled = resolveSpiSingleton('agent-messaging@1', providers, { envDirective: 'disabled' })
    expect(envDisabled.tier).toBe('env')
    expect(envDisabled.provider).toBeNull()
  })

  test('injected mock providers take precedence when eligible', async () => {
    const injected: SpiInjectedProvider<'agent-messaging@1'> = {
      id: 'injected-bus',
      contractVersion: '1.1.0',
      features: ['status', 'send'],
      invoke: op => (op === 'status' ? { connected: true, identity: 'lead', transport: 'injected' } : { delivered: true, messageId: 'inj-1' }) as never,
    }
    const res = resolveSpiSingleton('agent-messaging@1', providers, { injected, requiredFeatures: ['status', 'send'] })
    expect(res.tier).toBe('injected')
    expect(res.provider?.kind).toBe('injected')
    if (res.provider?.kind === 'injected') expect(res.provider.provider.id).toBe('injected-bus')
  })

  test('descriptors missing required features or unsupported transport are skipped cleanly', async () => {
    const incomplete = record('no-send', 200, { features: ['status'] })
    const ipcOnly = record('ipc-only', 300, { transport: 'ipc', exec: undefined, ipc: { protocol: 'unix', socketPath: '/tmp/bus.sock' } })
    const res = resolveSpiSingleton('agent-messaging@1', [incomplete, ipcOnly, ...providers], { requiredFeatures: ['status', 'send'] })
    expect(res.candidates.find(c => c.id === 'no-send')?.reason).toBe('missing-feature:send')
    expect(res.candidates.find(c => c.id === 'ipc-only')?.reason).toBe('unsupported-transport:ipc')
    if (res.provider?.kind === 'file') expect(res.provider.descriptor.id).toBe('beta')
  })
})

describe('SPI wire codecs, static/state evaluators, and CloudEvents', () => {
  test('wire request/response codecs validate envelopes strictly', async () => {
    const req = buildWireRequestEnvelope('agent-messaging@1', 'send', { to: 'lane-b', body: 'hi' }, { id: 'req-1', contractVersion: '1.1.0' })
    expect(req.spi).toBe('0.2')
    expect(req.op).toBe('send')
    expect(parseWireResponse(JSON.stringify({ ok: true, result: { delivered: true, messageId: 'm-1' } }))).toEqual({
      ok: true,
      result: { delivered: true, messageId: 'm-1' },
    })
    expect(parseWireResponse('bad json').ok).toBe(false)
    expect(parseWireResponse(JSON.stringify({ ok: false, error: { code: 'UNAVAILABLE', message: 'down' } }))).toEqual({
      ok: false,
      error: { code: 'UNAVAILABLE', message: 'down' },
    })
  })

  test('state and static evaluators handle harness-discovery@1 projections', async () => {
    const regJson = JSON.stringify({
      detectedIds: ['claude', 'codex'],
      harnesses: {
        claude: { id: 'claude', configDir: '~/.claude', detected: true },
        codex: { id: 'codex', configDir: '~/.codex', detected: true, metadata: { binaries: ['codex-cli'] } },
      },
      updatedAt: '2026-12-11T00:00:00Z',
    })
    const wsJson = JSON.stringify({
      detectedIds: ['pi'],
      harnesses: { pi: { id: 'pi', configDir: '/work/app/.pi', detected: true, metadata: { binaries: ['pi-agent'] } } },
    })
    const stateRes = evaluateStateDiscovery(regJson, 'detect', { scope: 'project', repoRoot: '/work/app' }, { home: '/home/test', workspaceText: wsJson })
    expect(stateRes.ok).toBe(true)
    if (stateRes.ok) {
      const data = stateRes.result as { detectedIds: string[]; harnesses: Record<string, { configDir?: string }> }
      expect(data.detectedIds).toEqual(['claude', 'codex', 'pi'])
      expect(data.harnesses.codex?.configDir).toBe('/home/test/.codex')
    }

    const staticDesc = parseProviderDescriptor(
      JSON.stringify({
        spiVersion: '0.2',
        contract: 'harness-discovery@1',
        id: 'static-disc',
        transport: 'static',
        static: {
          detect: {
            detectedIds: ['goose'],
            harnesses: { goose: { id: 'goose', configDir: '~/.config/goose', detected: true } },
          },
        },
      }),
      'harness-discovery@1',
    )!
    const staticRes = evaluateStaticOperation<{ homes: Record<string, string> }>(staticDesc, 'resolve-homes', {}, '/home/test')
    expect(staticRes).toEqual({ ok: true, result: { homes: { goose: '/home/test/.config/goose' }, updatedAt: null } })
    expect(workspaceHash('/work/app')).toMatch(/^[0-9a-f]{12}$/)
  })

  test('harnessesFromDiscovery and parseSpiSessions normalize SPI payloads cleanly', async () => {
    const harnesses = harnessesFromDiscovery({
      detectedIds: ['claude', 'pi'],
      harnesses: {
        claude: { id: 'claude', detected: true },
        pi: { id: 'pi', detected: true, metadata: { binaries: ['pi-agent'] } },
      },
    })
    const rows = parsePs('10 1 ttys001 pi-agent\n20 1 ttys002 codex')
    const found = findProcessAgents(rows, defaultSettings(), harnesses)
    expect(found.map(s => `${s.kind}:${s.pid}`)).toEqual(['pi:10', 'codex:20'])

    const spiSessions = parseSpiSessions([
      { sessionId: 's-1', name: 'lead', cwd: '/work/app', pid: 100, status: 'busy', kind: 'background', id: 'bg99', model: 'claude-opus-4' },
      { sessionId: 's-2', target: 'router-worker', harness: 'codex', status: 'active', startedAt: '2026-12-11T00:00:00.000Z' },
    ])
    expect(spiSessions[0]).toMatchObject({
      key: 'claude:s-1',
      kind: 'claude',
      state: 'working',
      background: true,
      bgId: 'bg99',
      source: 'claude-agents',
    })
    expect(spiSessions[1]).toMatchObject({
      key: 'codex:s-2',
      kind: 'codex',
      name: 'router-worker',
      state: 'working',
      startedAt: Date.parse('2026-12-11T00:00:00.000Z'),
      source: 'process',
    })
  })

  test('subscription descriptor and CloudEvents spool parser handle message.received cleanly', async () => {
    const sub = buildMessageReceivedSubscription({ spoolPath: '/state/events/message-received.jsonl', registeredAt: '2026-12-11T00:00:00.000Z' })
    expect(sub.contract).toBe('agent-messaging@1')
    expect(sub.events).toEqual(['message.received'])
    expect(sub.delivery.command).toBe('tee')

    const parsed = parseMessagingEvents('bad line\n', 0)
    expect(parsed.events).toEqual([])
    expect(parsed.nextOffset).toBe(9)
  })
})
