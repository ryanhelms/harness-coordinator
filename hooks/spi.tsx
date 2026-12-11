import type { EngineInterface } from 'claude-code'

import {
  buildMessageReceivedSubscription,
  buildWireRequestEnvelope,
  contractProvidersDir,
  contractSubscriptionsDir,
  evaluateStateDiscovery,
  evaluateStaticOperation,
  expandTildePath,
  extractTransportConfig,
  parseProviderDescriptor,
  parseUserBindings,
  parseWireResponse,
  parseWorkspaceBindings,
  resolveSpiHomePath,
  resolveSpiSingleton,
  spiBindingsPath,
  workspaceHash,
  type SpiContractId,
  type SpiExecTransportConfig,
  type SpiInvokeOutcome,
  type SpiOpName,
  type SpiOpParams,
  type SpiOpResult,
  type SpiPort,
  type SpiProviderRecord,
  type SpiResolveResult,
  type SpiStateTransportConfig,
} from '../lib/spi'
import { readText, type State } from './state'

// EngineInterface ($) adapter for zero-dependency Harness SPI consumption.
// All helper functions taking `$` are top-level function declarations so `claude plugin validate --strict`
// traces capability and environment variable usage accurately.

const EXEC_MAX_READS = 64

export type SpiEnvironment = {
  readonly home?: string
  readonly xdgConfigHome?: string
  readonly spiHome?: string
  readonly path?: string
  readonly bindMessaging?: string
  readonly bindDiscovery?: string
  readonly bindInvocation?: string
}

export async function readSpiEnv($: EngineInterface): Promise<SpiEnvironment> {
  const [home, xdgConfigHome, explicitSpiHome, path, bindMessaging, bindDiscovery, bindInvocation] = await Promise.all([
    $.env.get('HOME').catch(() => undefined),
    $.env.get('XDG_CONFIG_HOME').catch(() => undefined),
    $.env.get('HARNESS_SPI_HOME').catch(() => undefined),
    $.env.get('PATH').catch(() => undefined),
    $.env.get('HARNESS_SPI_BIND_AGENT_MESSAGING_V1').catch(() => undefined),
    $.env.get('HARNESS_SPI_BIND_HARNESS_DISCOVERY_V1').catch(() => undefined),
    $.env.get('HARNESS_SPI_BIND_AGENT_INVOCATION_V0_1').catch(() => undefined),
  ])
  const spiHome = resolveSpiHomePath({ HARNESS_SPI_HOME: explicitSpiHome, XDG_CONFIG_HOME: xdgConfigHome, HOME: home })
  return { home, xdgConfigHome, spiHome, path, bindMessaging, bindDiscovery, bindInvocation }
}

function bindDirectiveFor(env: SpiEnvironment, contractId: SpiContractId): string | undefined {
  if (contractId === 'agent-messaging@1') return env.bindMessaging
  if (contractId === 'harness-discovery@1') return env.bindDiscovery
  return env.bindInvocation
}

export async function listSpiProviders($: EngineInterface, spiHome: string | undefined, contractId: SpiContractId): Promise<SpiProviderRecord[]> {
  if (!spiHome) return []
  const dir = contractProvidersDir(spiHome, contractId)
  if (!dir) return []
  const entries = await $.fs.list(dir).catch(() => [])
  const jsonFiles = entries
    .filter(entry => entry.kind === 'file' && entry.name.endsWith('.json'))
    .sort((a, b) => a.name.localeCompare(b.name))
  const out: SpiProviderRecord[] = []
  for (const entry of jsonFiles) {
    const file = `${dir}/${entry.name}`
    const descriptor = parseProviderDescriptor(await readText($, file), contractId)
    if (descriptor) out.push({ descriptor, file })
  }
  return out
}

export async function resolveSpi<TContract extends SpiContractId>(
  $: EngineInterface,
  state: State,
  contractId: TContract,
  options: { readonly requiredFeatures?: readonly string[]; readonly contractRange?: string | null; readonly workspaceRoot?: string | null } = {},
): Promise<{ readonly env: SpiEnvironment; readonly resolution: SpiResolveResult<TContract> }> {
  const env = await readSpiEnv($)
  const wsRoot = options.workspaceRoot ?? (state.cwd || null)
  const [userRaw, wsRaw, records] = await Promise.all([
    env.spiHome ? readText($, spiBindingsPath(env.spiHome)) : Promise.resolve(undefined),
    wsRoot ? readText($, `${wsRoot.replace(/\/+$/, '')}/.harness-spi.json`) : Promise.resolve(undefined),
    listSpiProviders($, env.spiHome, contractId),
  ])
  const userBindings = parseUserBindings(userRaw)
  const wsBindings = parseWorkspaceBindings(wsRaw)
  const resolution = resolveSpiSingleton(contractId, records, {
    envDirective: bindDirectiveFor(env, contractId),
    userBinding: userBindings?.contracts?.[contractId] ?? null,
    workspaceBinding: wsBindings?.bindings?.[contractId] ?? null,
    injected: state.spi?.injected?.[contractId],
    requiredFeatures: options.requiredFeatures,
    contractRange: options.contractRange,
  })
  return { env, resolution }
}

async function runExecTransport<TResult>(
  $: EngineInterface,
  execConfig: SpiExecTransportConfig,
  envelope: object,
): Promise<{ readonly ok: true; readonly result: TResult } | { readonly ok: false; readonly error: { readonly code: 'UNAVAILABLE' | 'SCHEMA_MISMATCH' | 'INTERNAL' | 'INVALID_REQUEST' | 'INVALID_PARAMS' | 'UNSUPPORTED_OP' | 'TIMEOUT' | 'PERMISSION_DENIED'; readonly message: string; readonly retryable?: boolean } }> {
  const opened = await $.process.open({ argv: [execConfig.command, ...(execConfig.args ?? [])] }).catch(() => undefined)
  if (!opened) {
    return { ok: false, error: { code: 'UNAVAILABLE', message: `Unable to start SPI provider "${execConfig.command}"`, retryable: true } }
  }
  try {
    const sent = await $.process.send({ token: opened.token, text: `${JSON.stringify(envelope)}\n` }).then(
      () => true,
      () => false,
    )
    if (!sent) {
      return { ok: false, error: { code: 'UNAVAILABLE', message: `Failed writing SPI request to "${execConfig.command}"`, retryable: true } }
    }
    let buffer = ''
    for (let i = 0; i < EXEC_MAX_READS; i++) {
      const piece = await $.process.read({ token: opened.token }).catch(() => undefined)
      if (!piece || !('text' in piece) || typeof piece.text !== 'string') break
      buffer += piece.text
      const nl = buffer.indexOf('\n')
      if (nl !== -1) {
        const line = buffer.slice(0, nl).trim()
        if (line) return parseWireResponse<TResult>(line)
        buffer = buffer.slice(nl + 1)
      }
    }
    if (buffer.trim()) return parseWireResponse<TResult>(buffer.trim())
    return { ok: false, error: { code: 'INTERNAL', message: `SPI provider "${execConfig.command}" returned empty output` } }
  } finally {
    await $.process.close({ token: opened.token }).catch(() => undefined)
  }
}

export async function invokeSpi<TContract extends SpiContractId, TOp extends SpiOpName<TContract>>(
  $: EngineInterface,
  state: State,
  contractId: TContract,
  op: TOp,
  params: SpiOpParams<TContract, TOp>,
  options: { readonly requiredFeatures?: readonly string[]; readonly contractRange?: string | null; readonly workspaceRoot?: string | null } = {},
): Promise<SpiInvokeOutcome<SpiOpResult<TContract, TOp>>> {
  const { env, resolution } = await resolveSpi($, state, contractId, options)
  const chosen = resolution.provider
  if (!chosen) {
    return {
      ok: false,
      provider: null,
      tier: resolution.tier,
      error: { code: 'UNAVAILABLE', message: `No ${contractId} provider available (${resolution.directive})`, retryable: true },
    }
  }

  if (chosen.kind === 'injected') {
    try {
      const result = await chosen.provider.invoke(op, params)
      return {
        ok: true,
        provider: chosen.provider.id,
        contractVersion: chosen.contractVersion,
        tier: resolution.tier,
        transport: 'injected',
        features: chosen.features,
        metadata: chosen.provider.metadata,
        result,
      }
    } catch (err) {
      return {
        ok: false,
        provider: chosen.provider.id,
        tier: resolution.tier,
        transport: 'injected',
        error: { code: 'INTERNAL', message: err instanceof Error ? err.message : String(err) },
      }
    }
  }

  const { descriptor, contractVersion, features, transport } = chosen
  if (transport === 'static') {
    const out = evaluateStaticOperation<SpiOpResult<TContract, TOp>>(descriptor, op, params as Readonly<Record<string, unknown>>, env.home)
    return out.ok
      ? { ok: true, provider: descriptor.id, contractVersion, tier: resolution.tier, transport: 'static', features, metadata: descriptor.metadata, result: out.result }
      : { ok: false, provider: descriptor.id, tier: resolution.tier, transport: 'static', error: out.error }
  }

  if (transport === 'state') {
    const stateCfg = extractTransportConfig<SpiStateTransportConfig>(descriptor, 'state')
    const regFile = stateCfg?.registryFile ? expandTildePath(stateCfg.registryFile, env.home) : undefined
    const regText = regFile ? await readText($, regFile) : undefined
    if (regText) {
      const p = params as { readonly scope?: string; readonly repoRoot?: string | null; readonly id?: string }
      let workspaceText: string | undefined
      if (p.scope === 'project' && p.repoRoot && stateCfg?.workspacesDir) {
        const wsDir = expandTildePath(stateCfg.workspacesDir, env.home)
        workspaceText = await readText($, `${wsDir}/${workspaceHash(p.repoRoot)}.json`)
      }
      let detailText: string | undefined
      if (op === 'get-harness' && p.id && stateCfg?.harnessesDir) {
        const hDir = expandTildePath(stateCfg.harnessesDir, env.home)
        detailText = await readText($, `${hDir}/${p.id}.json`)
      }
      if (contractId === 'harness-discovery@1') {
        const evaluated = evaluateStateDiscovery(regText, op, p, { home: env.home, workspaceText, detailText })
        if (evaluated.ok) {
          return {
            ok: true,
            provider: descriptor.id,
            contractVersion,
            tier: resolution.tier,
            transport: 'state',
            features,
            metadata: descriptor.metadata,
            result: evaluated.result as SpiOpResult<TContract, TOp>,
          }
        }
      }
    }
    // Hybrid provider fallback to exec when state file is absent or op is not served by state.
    const execFallback = extractTransportConfig<SpiExecTransportConfig>(descriptor, 'exec')
    if (!execFallback) {
      return {
        ok: false,
        provider: descriptor.id,
        tier: resolution.tier,
        transport: 'state',
        error: { code: 'UNAVAILABLE', message: `State file missing or unsupported op "${op}"`, retryable: true },
      }
    }
    const now = await $.clock.now()
    const envelope = buildWireRequestEnvelope(contractId, op, params, {
      id: `hc-${now}-${op}`,
      contractVersion,
      context: { caller: 'harness-coordinator', workspace: state.cwd || null, deadlineMs: execFallback.timeoutMs ?? 15000, contractRange: options.contractRange ?? null },
    })
    const ran = await runExecTransport<SpiOpResult<TContract, TOp>>($, execFallback, envelope)
    return ran.ok
      ? { ok: true, provider: descriptor.id, contractVersion, tier: resolution.tier, transport: 'exec', features, metadata: descriptor.metadata, result: ran.result }
      : { ok: false, provider: descriptor.id, tier: resolution.tier, transport: 'exec', error: ran.error }
  }

  if (transport === 'exec') {
    const execCfg = extractTransportConfig<SpiExecTransportConfig>(descriptor, 'exec')
    if (!execCfg?.command) {
      return {
        ok: false,
        provider: descriptor.id,
        tier: resolution.tier,
        transport: 'exec',
        error: { code: 'UNAVAILABLE', message: 'exec transport not configured' },
      }
    }
    const now = await $.clock.now()
    const envelope = buildWireRequestEnvelope(contractId, op, params, {
      id: `hc-${now}-${op}`,
      contractVersion,
      context: { caller: 'harness-coordinator', workspace: state.cwd || null, deadlineMs: execCfg.timeoutMs ?? 15000, contractRange: options.contractRange ?? null },
    })
    const ran = await runExecTransport<SpiOpResult<TContract, TOp>>($, execCfg, envelope)
    return ran.ok
      ? { ok: true, provider: descriptor.id, contractVersion, tier: resolution.tier, transport: 'exec', features, metadata: descriptor.metadata, result: ran.result }
      : { ok: false, provider: descriptor.id, tier: resolution.tier, transport: 'exec', error: ran.error }
  }

  return {
    ok: false,
    provider: descriptor.id,
    tier: resolution.tier,
    transport,
    error: { code: 'UNAVAILABLE', message: `Unsupported SPI transport "${transport}" in plugin runtime` },
  }
}

export function messagingSpoolPath(stateDir: string): string {
  return `${stateDir}/events/message-received.jsonl`
}

export async function ensureMessagingSubscription($: EngineInterface, state: State): Promise<void> {
  if (!state.dir) return
  const env = await readSpiEnv($)
  if (!env.spiHome) return
  const subsDir = contractSubscriptionsDir(env.spiHome, 'agent-messaging@1')
  if (!subsDir) return
  const subPath = `${subsDir}/harness-coordinator.json`
  const spoolPath = messagingSpoolPath(state.dir)
  if (state.spi?.subscribedMessaging === subPath) return
  const now = await $.clock.now()
  const payload = buildMessageReceivedSubscription({
    spoolPath,
    registeredAt: new Date(now).toISOString(),
  })
  await $.fs.write(subPath, `${JSON.stringify(payload, null, 2)}\n`).catch(() => undefined)
  state.spi = { ...(state.spi ?? {}), subscribedMessaging: subPath }
}
