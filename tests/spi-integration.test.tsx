import { expect, mock, test } from 'claude-code/testing'

import { HOME, SPI_HOME, START, STATE } from './support/constants'
import { machine, presence, type Agent, type On, type WireReq } from './support/machine'

// End-to-end SPI integration tests:
// 1. Zero-provider fail-open behavior across agent-messaging@1, harness-discovery@1, and agent-invocation@0.1.
// 2. Swapped mock providers via user bindings, workspace bindings, and env directives.
// 3. Push-only CloudEvents message.received subscription without inbox polling.

const TOOL = 'mcp__harness-coordinator__dispatch'

const AGENTS: Agent[] = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'lead', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'lane-b', status: 'idle', startedAt: 2 },
  { pid: 300, cwd: '/work/app', sessionId: 's-3', name: 'lane-c', status: 'working', startedAt: 3 },
]

test('zero-provider fail-open: works normally with no SPI providers installed', async ($, on) => {
  const clock = mock.clock(on)
  const pc = machine(on, {
    agents: AGENTS,
    ps: '100 1 claude\n200 1 claude\n300 1 codex',
  })
  await $.session.start(START)
  await clock.settle()

  // Messaging is cleanly off, zero SPI exec children opened.
  expect(pc.tools).toEqual([])
  expect(pc.kids.filter(k => k.kind === 'spi')).toEqual([])

  // Falls back to claude agents --json and built-in codex process discovery.
  expect(pc.calls.some(argv => argv[0] === 'claude' && argv[1] === 'agents')).toBe(true)
  expect(pc.snapshot()?.sessions.map(s => s.kind).sort()).toEqual(['claude', 'claude', 'claude', 'codex'])
})

test('swapped agent-messaging@1 providers via bindings and push-only CloudEvents message.received', async ($, on) => {
  const clock = mock.clock(on)
  const altCalls: WireReq[] = []
  const pc = machine(on, {
    agents: AGENTS,
    repoConfig: { coordination: { mode: 'auto' } },
    ownConfig: { coordination: { confirmDispatch: false } },
    hasBus: true,
    files: [
      presence('s-2', 'lane-b'),
      // Register a second agent-messaging@1 provider that is push-only (no `inbox` feature).
      [
        `${SPI_HOME}/contracts/agent-messaging@1/providers/nats-alt.json`,
        JSON.stringify({
          spiVersion: '0.2',
          contract: 'agent-messaging@1',
          contractVersion: '1.1.0',
          id: 'nats-alt',
          enabled: true,
          priority: 50,
          features: ['status', 'send', 'watch-events'],
          transport: 'exec',
          exec: { command: 'spi-nats-alt', args: ['--stdio'] },
        }),
      ],
      // Swap active provider from `mock-messaging` (priority 100) to `nats-alt` via user bindings.json.
      [
        `${SPI_HOME}/bindings.json`,
        JSON.stringify({
          spiVersion: '0.2',
          contracts: { 'agent-messaging@1': { provider: 'nats-alt' } },
        }),
      ],
    ],
  })
  pc.it.spiExec['spi-nats-alt'] = req => {
    altCalls.push(req)
    if (req.op === 'status') return { spi: '0.2', id: req.id, ok: true, provider: 'nats-alt', result: { connected: true, identity: 'lead', transport: 'exec' } }
    if (req.op === 'send') return { spi: '0.2', id: req.id, ok: true, provider: 'nats-alt', result: { delivered: true, messageId: 'nats-42' } }
    return { spi: '0.2', id: req.id, ok: false, provider: 'nats-alt', error: { code: 'UNSUPPORTED_OP', message: 'no inbox op' } }
  }

  await $.session.start(START)
  await clock.settle()

  // Swapped provider was selected; default mock-messaging was never invoked.
  expect(altCalls.map(c => c.op)).toEqual(['status'])
  expect(pc.busCalls).toEqual([])

  // Send goes through swapped provider.
  const sent = await $.tool.run({ tool: TOOL, to: 'lane-b', subject: 'ship 0.2.0', text: 'Ready.' } as never)
  expect(JSON.stringify(sent)).toContain('Sent to lane-b via nats-alt')
  expect(altCalls.filter(c => c.op === 'send').length).toBe(1)

  // Push-only provider receives message.received CloudEvent via spool without calling `inbox`.
  pc.emitMessageReceived({ id: 'evt-msg-1', from: 'lane-b', marker: 'QUESTION', subject: 'push event received', handled: false })
  await clock.advance(15_000)
  expect(pc.prompts.length).toBe(1)
  expect(pc.prompts[0]?.text).toContain('messaging (nats-alt): 1 new message for lead.')
  expect(pc.prompts[0]?.text).toContain('- lane-b: QUESTION push event received')
  expect(altCalls.some(c => c.op === 'inbox')).toBe(false)
})

test('harness-discovery@1 state provider discovers custom harness processes without extraAgents config', async ($, on) => {
  const clock = mock.clock(on)
  const regPath = `${HOME}/.config/harness-detection/registry.json`
  const pc = machine(on, {
    agents: AGENTS,
    ps: '100 1 claude\n200 1 claude\n450 1 pi-agent --model sonnet',
    files: [
      [
        `${SPI_HOME}/contracts/harness-discovery@1/providers/mock-detection.json`,
        JSON.stringify({
          spiVersion: '0.2',
          contract: 'harness-discovery@1',
          contractVersion: '1.0.0',
          id: 'mock-detection',
          enabled: true,
          priority: 100,
          features: ['detect', 'resolve-homes'],
          transport: 'state',
          state: { registryFile: regPath },
        }),
      ],
      [
        regPath,
        JSON.stringify({
          detectedIds: ['claude', 'pi'],
          harnesses: {
            claude: { id: 'claude', configDir: '~/.claude', detected: true },
            pi: { id: 'pi', configDir: '~/.pi', detected: true, metadata: { binaries: ['pi-agent'] } },
          },
          updatedAt: '2026-12-11T00:00:00.000Z',
        }),
      ],
    ],
  })

  await $.session.start(START)
  await clock.settle()
  expect(pc.snapshot()?.sessions.some(s => s.kind === 'pi' && s.pid === 450)).toBe(true)
})

test('agent-invocation@0.1 provider serves sessions and falls back cleanly when disabled via env', async ($, on) => {
  const clock = mock.clock(on)
  const invCalls: WireReq[] = []
  const pc = machine(on, {
    agents: AGENTS,
    files: [
      [
        `${SPI_HOME}/contracts/agent-invocation@0.1/providers/mock-router.json`,
        JSON.stringify({
          spiVersion: '0.2',
          contract: 'agent-invocation@0.1',
          contractVersion: '0.1.0',
          id: 'mock-router',
          enabled: true,
          priority: 100,
          features: ['list-targets', 'list-sessions', 'invoke-turn', 'fanout'],
          transport: 'exec',
          exec: { command: 'spi-router', args: ['--stdio'] },
        }),
      ],
    ],
  })
  pc.it.spiExec['spi-router'] = req => {
    invCalls.push(req)
    return {
      spi: '0.2',
      id: req.id,
      ok: true,
      provider: 'mock-router',
      result: {
        sessions: [
          { sessionId: 'self-id', name: 'lead', cwd: '/work/app', pid: 100, status: 'idle', startedAt: 1 },
          { sessionId: 'spi-9', name: 'spi-worker', cwd: '/work/app', pid: 900, status: 'working', startedAt: 2 },
        ],
      },
    }
  }

  await $.session.start(START)
  await clock.settle()
  // Served by agent-invocation@0.1 without calling `claude agents --json`.
  expect(invCalls.some(c => c.op === 'list-sessions')).toBe(true)
  expect(pc.calls.some(argv => argv[0] === 'claude' && argv[1] === 'agents')).toBe(false)
  expect(pc.snapshot()?.sessions.some(s => s.name === 'spi-worker')).toBe(true)

  // Override via env to `builtin`: fails open to `claude agents --json`.
  pc.it.env.HARNESS_SPI_BIND_AGENT_INVOCATION_V0_1 = 'builtin'
  await clock.advance(30_000)
  expect(pc.calls.some(argv => argv[0] === 'claude' && argv[1] === 'agents')).toBe(true)
  expect(pc.snapshot()?.sessions.some(s => s.name === 'lane-b')).toBe(true)
})

test('SPI discovery cache avoids repeated FS scans when absent and picks up live additions after TTL', async ($, on) => {
  const clock = mock.clock(on)
  const pc = machine(on, {
    agents: AGENTS,
    ps: '100 1 claude\n200 1 claude\n450 1 pi-agent --model sonnet',
  })

  await $.session.start(START)
  await clock.settle()
  // Four minutes of scans (8+ ticks) with absent SPI home: zero `fs.list` under SPI_HOME,
  // and `.harness-spi.json` is cached across ticks.
  await clock.advance(4 * 60_000)
  expect(pc.lists.filter(path => path.startsWith(SPI_HOME))).toEqual([])
  expect(pc.reads.filter(item => item.path.endsWith('/.harness-spi.json')).length).toBeLessThanOrEqual(2)
  expect(pc.snapshot()?.sessions.some(s => s.kind === 'pi')).toBe(false)

  // Install a harness-discovery@1 provider live on disk; picked up once absent TTL (30 min) elapses.
  const regPath = `${HOME}/.config/harness-detection/registry.json`
  pc.files.set(
    `${SPI_HOME}/contracts/harness-discovery@1/providers/live-disc.json`,
    JSON.stringify({
      spiVersion: '0.2',
      contract: 'harness-discovery@1',
      contractVersion: '1.0.0',
      id: 'live-disc',
      enabled: true,
      priority: 100,
      features: ['detect'],
      transport: 'state',
      state: { registryFile: regPath },
    }),
  )
  pc.files.set(
    regPath,
    JSON.stringify({
      detectedIds: ['pi'],
      harnesses: { pi: { id: 'pi', configDir: '~/.pi', detected: true, metadata: { binaries: ['pi-agent'] } } },
    }),
  )
  await clock.advance(31 * 60_000)
  expect(pc.snapshot()?.sessions.some(s => s.kind === 'pi' && s.pid === 450)).toBe(true)
})
