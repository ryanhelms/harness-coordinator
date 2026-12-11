import type { mock, TestBody } from 'claude-code/testing'

import { encode, unsealed, type Instruction } from '../../lib/hands'
import type { Lease, Snapshot } from '../../lib/model'
import { HOME, OWN_CONFIG, REPO_CONFIG, SPI_HOME, STATE } from './constants'

// The one pretend machine the hook tests run against. It stands for the engine:
// it answers every event the hooks raise for a fake computer with some agent
// sessions, and records what the tests assert on. `process.run` answers from
// fixtures, the disk is a map, and time moves only when the test moves its clock.
//
// This file is support, not a test: its name has no `.test.`, so the runner skips it.
// Names and folders are synthetic.

export type Engine = Parameters<TestBody>[0]
export type On = Parameters<TestBody>[1]
export type Clock = ReturnType<typeof mock.clock>

/** One row of what `claude agents` lists. */
export type Agent = { pid: number; cwd: string; sessionId: string; name: string; status: string; startedAt?: number; kind?: string; id?: string }

/** One row of what `ui.panes` lists. */
export type PaneRow = { id: string; title: string; isShown: boolean; isFocused: boolean; isPlaced: boolean }

/** The board's pane as `ui.panes` lists it while it is on screen. */
export const BOARD_ROW: PaneRow = { id: 'agent-board', title: 'Agents', isShown: true, isFocused: true, isPlaced: true }

/** What the pretend `AskUserQuestion` answers when the test gives no answer: the engine's own dialog took it. */
export const USUAL_DIALOG = 'asked by the usual dialog'

/** What a tmux control-mode child prints once attached, and after each frame request: a screen, then its size. */
const ATTACHED = '%begin 0 0 0\n%end 0 0 0\n'
const FRAME = '%begin 1 1 1\n\x1b[31mhello\x1b[0m\n%end 1 1 1\n%begin 2 2 1\n120 30\n%end 2 2 1\n'

/**
 * A pretend child process. `tmux`: a control-mode child, which answers each frame request with a
 * screen and a size. `cat`: the child a held request waits on, which prints back what is written to it.
 */
export type WireReq = {
  spi?: string
  id?: string
  contract?: string
  contractVersion?: string
  op: string
  params: Record<string, unknown>
}

export type Kid = {
  argv: string[]
  kind: 'tmux' | 'cat' | 'spi'
  /** The tmux session a control-mode child attached to, as its argv names it (`=beta`); `''` for `cat`/`spi`. */
  session: string
  isOpen: boolean
  pieces: string[]
  wake?: () => void
  /** Buffer for partial NDJSON lines written to an SPI `exec` child. */
  lineBuf?: string
}

export type MachineOptions = {
  /** What `claude agents` lists. Kept by reference: a test may change a row, or `it.agents`, mid-test. */
  agents: Agent[]
  /** The disk at the start. Nothing else is on it unless an option below says so. */
  files?: Iterable<readonly [string, string]>
  /** Seeds the plugin's shared secret, and is what `said()` decodes with. */
  secret?: string
  /** The repository's own config file, at `REPO_CONFIG`. */
  repoConfig?: Record<string, unknown>
  /** The person's own config file, at `OWN_CONFIG`. Written when given, or when `hasBus` is set. */
  ownConfig?: Record<string, unknown>
  /** agent-messaging@1 mock provider is installed via SPI descriptor. */
  hasBus?: boolean
  /** Environment variables exposed via `$.env.get`. */
  env?: Record<string, string | undefined>
  /** What `ps` prints. Default: every listed agent as a child of pid 1, in no terminal. */
  ps?: string
  /** What `tmux list-panes` prints. Default: nothing, so no session is in tmux. */
  panes?: string
  /** The folders that are git repositories. Default: the folder of every listed agent. */
  repos?: string[]
  /** The test's clock. Needed only for the slow answers, `it.scanMs` and `it.openMs`. */
  clock?: Clock
  /** What `osascript` answers: `says` to a script that acts (default `ok`), `screen` to one that reads a tab. */
  terminal?: { says?: string; screen?: string }
  /** What the person answers an `AskUserQuestion`. Left out, it answers `USUAL_DIALOG`. */
  answer?: string
  /** Whether a held request may start its `cat` child. Default true. */
  hasChild?: boolean
  /**
   * What the engine itself decides on a `tool.check`. Default `allow`, which is also what a test
   * with no `tool.check` hook gets. Pass `ask` where requests are to reach the person, or be held.
   */
  verdict?: 'ask' | 'allow' | 'deny'
  /** Another session's write lands between each look and each conditional write of this one. */
  losesRace?: boolean
}

/** What a test turns while it runs. */
export type Knobs = {
  agents: Agent[]
  /** `claude agents` exits 1. */
  scanFails: boolean
  /** Milliseconds each `claude agents` takes, on the test's clock. */
  scanMs: number
  /** Milliseconds each `process.open` of a tmux child takes, on the test's clock. */
  openMs: number
  /** The process list; `undefined` for the default made from `agents`. */
  ps: string | undefined
  panes: string
  /** Whether `ui.open` can place a pane. */
  isPlaced: boolean
  /** What `ui.panes` lists. */
  uiPanes: PaneRow[]
  /** What the engine itself decides on a `tool.check`. */
  verdict: 'ask' | 'allow' | 'deny'
  answer: string | undefined
  hasChild: boolean
  losesRace: boolean
  /** agent-messaging@1: what mock `inbox` op returns. */
  inbox: unknown[]
  /** Optional `maxBodyBytes` reported by the mock `agent-messaging@1` provider. */
  busMaxBodyBytes?: number
  /** Environment overrides returned by `$.env.get`. */
  env: Record<string, string | undefined>
  /** Swappable SPI `exec` command handlers keyed by command name. */
  spiExec: Record<string, (req: WireReq) => unknown>
  osascriptSays: string
  tabScreen: string
  // scan part: when a file was last written, by path, for `fs.stat` and `fs.list`. A path not listed: 0, as before.
  mtimes: Map<string, number>
  // board: added for the redraw tests.
  /** The text of the nth screen a tmux child answers with, counted from 1. Absent: the one fixed screen. */
  screenOf?: (count: number) => string
  /** `ui.copy` fails with this message. Absent: it copies. */
  copyRefuses?: string
  // mirror: added.
  /** The screen a tmux child answers a frame request with. `undefined`: the usual one, a red `hello`. */
  tmuxScreen: string | undefined
  /** A tmux child answers each `send-keys` with an empty reply block, as tmux does. Default false. */
  tmuxAnswersKeys: boolean
  /** A tmux child answers nothing at all: a server that has hung. Default false. */
  tmuxIsSilent: boolean
  // mirror: end.
  // mirror part (full window): a script that acts on a tab takes this long, in ms (a macOS dialog it waits on). Absent: at once.
  osascriptMs?: number
  // bus part.
  /** The tools `tool.list` lists, by full name. */
  toolList: string[]
  /** hands part: another session creates the secret file with this text just before this one's own write, once. */
  secretRace?: string
  // spawn part: added.
  /** Whether `tmux` can start. `false`: every tmux command rejects, as `$.process.run` does for a missing program. */
  hasTmux: boolean
  /** The tmux sessions `has-session -t =<name>` finds. */
  tmuxSessions: string[]
  /** What `git rev-parse --show-toplevel` prints, by the folder it runs in. A folder not listed is not in a repository. */
  gitTop: Record<string, string>
  /** `tmux new-session` and `claude --bg` fail with this exit code and error text. Absent: they start. */
  startFails?: { exitCode: number; stderr: string }
  /** What `claude --bg` prints when it starts. */
  bgSays: string
  /** A start takes this many ms. Absent: at once. Needs the `clock` option. */
  startMs?: number
  /** `claude --bg` never returns: the call rejects as a timed-out `$.process.run` does (the daemon kept the pipe open). */
  bgHangs?: boolean
  /** A row `claude --bg` adds to `agents` when it runs: the session it started. */
  bgAgent?: Agent
  // spawn part: end.
}

export type Machine = {
  it: Knobs
  /** The disk. A test may write to it as another session would. */
  files: Map<string, string>
  /** Every `process.run`, as its argv. */
  calls: string[][]
  /** spawn part: every `process.run`, as its argv and the folder it ran in (absent: the session's). */
  runs: { argv: string[]; cwd?: string }[]
  /** Every `agent-messaging@1` SPI call: `[providerOrCmd, op, ...args]`. */
  busCalls: string[][]
  /** Structured SPI `exec` calls captured by the machine. */
  spiCalls: { command: string; req: WireReq }[]
  /** The `send` calls among `spiCalls`. */
  busSends: () => WireReq[]
  /** Emit a `message.received` CloudEvent to the coordinator's subscription spool. */
  emitMessageReceived: (data: Record<string, unknown>, time?: string) => void
  /** Every child opened, in order, open or closed. */
  kids: Kid[]
  /** The tmux sessions whose control-mode child is still open. */
  open: () => string[]
  /** Every text written to a tmux child. */
  sent: string[]
  /** The `send-keys` among `sent`: what was typed into a pane. */
  keys: () => string[]
  /** Every frame painted with `ui.blit`. */
  blits: string[]
  // mirror: added.
  /** Every open tmux child says that `pane` printed something (`%output`), `times` times in one piece. */
  print: (pane?: string, times?: number) => void
  /** Every `fs.read`, as its path and the byte range asked for. */
  reads: { path: string; offset?: number; length?: number }[]
  // mirror: end.
  /** Every `session.send` between sessions. */
  sends: { to: string; text: string }[]
  /** `sends`, each read with the machine's `secret`: the instruction, and its signed sender as `from`. */
  said: () => { to: string; op?: string; [field: string]: unknown }[]
  /** Every text shown with `ui.toast`. */
  toasts: string[]
  /** Every `ui.notify`. */
  notifications: string[]
  /** Every `ui.status`, the clearing ones as `undefined`. */
  statusLines: (string | undefined)[]
  /** Every text copied with `ui.copy`. */
  copies: string[]
  /** Every pane or dialog opened with `ui.open`, by id. */
  panesOpened: string[]
  // mirror part (full window): added.
  /** Every `ui.open`, with the seat it asked for and whether it asked for the keys. */
  opens: { id: string; placement?: string; focus?: boolean }[]
  /** Every `ui.close`, by id. */
  closes: string[]
  // mirror part (full window): end.
  /** Every prompt submitted, and whether it went as the person's own. */
  prompts: { text: string; asUser: boolean }[]
  /** Every question asked through `AskUserQuestion`. */
  asks: string[]
  /** Every turn interrupted, by id. */
  aborted: string[]
  /** Every tool registered, by its short name. */
  tools: string[]
  /** Every path looked at with `fs.stat`. */
  stats: string[]
  // scan part: every folder listed with `fs.list`.
  lists: string[]
  // scan part (wave 4): the bar line, notices taken back, sounds, and what the model was handed.
  /** Every line on the bar by the prompt (`ui.toast` with `place: 'bar'`), by key; `undefined` text took it away. Not in `toasts`. */
  bar: { key?: string; text?: string }[]
  /** Every `ui.cancelNotify`, by key. */
  cancelled: string[]
  /** Every `audio.play` and `audio.speak`, as the event carried it. */
  sounds: ({ kind: 'play'; clip: unknown } | { kind: 'speak'; text: string; voice?: string })[]
  /** The `context` of every prompt submitted that carried one, in order. */
  contexts: (readonly string[])[]
  // scan part: end.
  /** The coordinator leases on the disk. */
  leases: () => Lease[]
  /** The shared snapshot on the disk, if any. */
  snapshot: () => Snapshot | null
}

const ran = (stdout: string, exitCode = 0, stderr = '') => ({
  value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
})
const FILE = { kind: 'file' as const, mtimeMs: 0, isLink: false }
const DIR = { kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false }
const EXITED = { value: { exit: { code: 0, signal: null } } }

/** Builds the pretend machine on a test's `on`, and returns what it records. */
export function machine(on: On, options: MachineOptions): Machine {
  const files = new Map<string, string>()
  // Every file has a version, from 1, as the engine's conditional writes count them.
  const versions = new Map<string, number>()
  const put = (path: string, text: string) => {
    // scan part: a file a test took out of `files` is gone, as on a disk: it is created anew at version 1.
    versions.set(path, (files.has(path) ? (versions.get(path) ?? 0) : 0) + 1)
    files.set(path, text)
  }
  // hands part: the file this version keeps its secret in (`secret` was the unsigned versions').
  if (options.secret !== undefined) put(`${STATE}/secret-v2`, options.secret)
  if (options.repoConfig) put(REPO_CONFIG, JSON.stringify(options.repoConfig))
  if (options.ownConfig) {
    put(OWN_CONFIG, JSON.stringify(options.ownConfig))
  }
  if (options.hasBus) {
    put(
      `${SPI_HOME}/contracts/agent-messaging@1/providers/mock-messaging.json`,
      JSON.stringify({
        spiVersion: '0.2',
        contract: 'agent-messaging@1',
        contractVersion: '1.1.0',
        id: 'mock-messaging',
        enabled: true,
        priority: 100,
        features: ['status', 'send', 'inbox', 'ack', 'watch-events'],
        transport: 'exec',
        exec: { command: 'spi-messaging', args: ['--stdio'] },
      }),
    )
  }
  for (const [path, text] of options.files ?? []) put(path, text)

  const it: Knobs = {
    agents: options.agents,
    scanFails: false,
    scanMs: 0,
    openMs: 0,
    ps: options.ps,
    panes: options.panes ?? '',
    isPlaced: true,
    uiPanes: [BOARD_ROW],
    verdict: options.verdict ?? 'allow',
    answer: options.answer,
    hasChild: options.hasChild ?? true,
    losesRace: options.losesRace ?? false,
    inbox: [],
    env: { ...(options.env ?? {}) },
    spiExec: {},
    osascriptSays: options.terminal?.says ?? 'ok\n',
    tabScreen: options.terminal?.screen ?? 'a screen\n$ \n',
    mtimes: new Map(),
    // mirror: added.
    tmuxScreen: undefined,
    tmuxAnswersKeys: false,
    tmuxIsSilent: false,
    // mirror: end.
    // bus part.
    toolList: [],
    // spawn part.
    hasTmux: true,
    tmuxSessions: [],
    gitTop: {},
    // The last lines `claude --bg` printed, checked live by the lead on 2026-12-08.
    bgSays: '  claude attach a1b2c3d4      open in this terminal\n  claude logs a1b2c3d4        show recent output\n  claude stop a1b2c3d4        stop this session\n',
  }
  const sleep = (ms: number) => {
    if (!options.clock) throw new Error('machine: a slow answer needs the test clock: pass `clock`')
    return options.clock.sleep(ms)
  }

  const calls: string[][] = []
  const runs: { argv: string[]; cwd?: string }[] = []
  const busCalls: string[][] = []
  const spiCalls: { command: string; req: WireReq }[] = []
  const kids: Kid[] = []
  const sent: string[] = []
  const blits: string[] = []
  const sends: { to: string; text: string }[] = []
  const toasts: string[] = []
  const notifications: string[] = []
  const statusLines: (string | undefined)[] = []
  const copies: string[] = []
  const panesOpened: string[] = []
  // mirror part (full window): added.
  const opens: { id: string; placement?: string; focus?: boolean }[] = []
  const closes: string[] = []
  // mirror part (full window): end.
  const prompts: { text: string; asUser: boolean }[] = []
  const asks: string[] = []
  const aborted: string[] = []
  const tools: string[] = []
  const stats: string[] = []
  // mirror: added.
  const reads: { path: string; offset?: number; length?: number }[] = []
  // mirror: end.
  // scan part: every folder listed with `fs.list`.
  const lists: string[] = []
  // scan part (wave 4).
  const bar: { key?: string; text?: string }[] = []
  const cancelled: string[] = []
  const sounds: Machine['sounds'] = []
  const contexts: (readonly string[])[] = []

  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => {
    tools.push(e.name)
    return { value: { tool: `mcp__harness-coordinator__${e.name}` } } as never
  })
  // bus part: what the session's tool list holds, as the test says.
  on('tool.list', () => ({ value: it.toolList.map(name => ({ name, description: '', mcp: true })) }) as never)
  on('env.get', (_, e) => {
    if (Object.prototype.hasOwnProperty.call(it.env, e.name)) return { value: it.env[e.name] }
    return { value: e.name === 'HOME' ? HOME : undefined }
  })

  // The session.
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: 'self-id' }))
  // scan part: the engine echoes what the session is doing.
  on('session.state', (_, e) => ({ status: e.status }))
  on('session.receive', (_, e) => ({ text: e.text }))
  on('session.send', (_, e) => {
    sends.push({ to: e.to, text: e.text })
    return { isDelivered: true } as never
  })
  on('prompt.submit', (_, e) => {
    // Where the engine carries `asUser` is its own business: look for it anywhere in the event.
    prompts.push({ text: e.text, asUser: JSON.stringify(e).includes('"asUser":true') })
    // scan part: what the model is handed beside the prompt.
    if (e.context?.length) contexts.push(e.context)
    return { text: e.text } as never
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }) as never)
  on('turn.abort', (_, e) => {
    aborted.push(e.turnId)
    return { value: undefined }
  })
  on('tool.check', () => ({ decision: it.verdict }) as never)
  // `$.ui.ask` is a call of the engine's AskUserQuestion tool: answer it as the person would.
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const { questions } = e as unknown as { questions: { question: string }[] }
    const question = questions[0]?.question ?? ''
    asks.push(question)
    if (it.answer === undefined) return { result: USUAL_DIALOG } as never
    return { result: { questions, answers: { [question]: it.answer } } } as never
  })

  // What is drawn and said.
  // A dialog opened with `wait` answers when it is closed, with the value it was closed with.
  const waiters = new Map<string, (value: unknown) => void>()
  on('ui.open', (_, e) => {
    panesOpened.push(e.id)
    // mirror part (full window): added.
    opens.push({ id: e.id, ...(e.placement ? { placement: e.placement } : {}), ...(e.focus ? { focus: true } : {}) })
    if (!it.isPlaced) return { value: { isPlaced: false, reason: 'the terminal is too narrow' } } as never
    if (!e.wait) return { value: { isPlaced: true } }
    return new Promise(resolve => waiters.set(e.id, value => resolve({ value: { isPlaced: true, value } }))) as never
  })
  on('ui.close', (_, e) => {
    // mirror part (full window): added.
    closes.push(e.id)
    waiters.get(e.id)?.(e.value)
    waiters.delete(e.id)
    return { value: undefined }
  })
  on('ui.panes', () => ({ value: it.uiPanes }))
  on('ui.status', (_, e) => {
    statusLines.push(e.text)
    return { value: undefined }
  })
  on('ui.toast', (_, e) => {
    // scan part: a line on the bar is kept apart, so the toasts other tests compare are as before.
    if (e.place === 'bar') {
      bar.push({ key: e.key, text: e.text })
      return { value: undefined }
    }
    if (e.text) toasts.push(e.text)
    return { value: undefined }
  })
  // scan part: notices taken back, and sounds.
  on('ui.cancelNotify', (_, e) => {
    cancelled.push(e.key)
    return { value: { isSent: true } }
  })
  on('audio.play', (_, e) => {
    sounds.push({ kind: 'play', clip: e.clip })
    return { value: undefined }
  })
  on('audio.speak', (_, e) => {
    sounds.push({ kind: 'speak', text: e.text, ...(e.voice ? { voice: e.voice } : {}) })
    return { value: { via: 'system' as const } }
  })
  on('ui.notify', (_, e) => {
    notifications.push(e.text)
    return { value: { isSent: true, channel: 'terminal_bell' as const } }
  })
  on('ui.copy', (_, e) => {
    // board: a test may make the clipboard refuse.
    if (it.copyRefuses !== undefined) return { deny: it.copyRefuses } as never
    copies.push(e.text)
    return { value: { isCopied: true } } as never
  })
  on('ui.blit', (_, e) => {
    if ('cells' in e) blits.push(e.cells)
    return { value: {} }
  })

  // The disk.
  const repos = () => options.repos ?? it.agents.map(agent => agent.cwd)
  const entries = (names: string[], dir = '') => names.map(name => ({ name, ...FILE, size: 1, mtimeMs: it.mtimes.get(`${dir}/${name}`) ?? 0 }))
  on('fs.read', (_, e) => {
    // mirror: added. The range asked for is recorded, and `length` is honoured as `offset` is.
    reads.push({ path: e.path, offset: e.offset, length: e.length })
    const end = e.length === undefined ? undefined : (e.offset ?? 0) + e.length
    // mirror: end.
    return files.has(e.path) ? { value: (files.get(e.path) ?? '').slice(e.offset ?? 0, end) } : { deny: 'missing' }
  })
  on('fs.stat', (_, e) => {
    stats.push(e.path)
    const text = files.get(e.path)
    if (text !== undefined) return { value: { ...FILE, mtimeMs: it.mtimes.get(e.path) ?? 0, size: text.length, version: versions.get(e.path) } }
    return repos().some(repo => e.path === `${repo}/.git`) ? { value: DIR } : { deny: 'missing' }
  })
  on('fs.list', (_, e) => {
    lists.push(e.path)
    const below = [...files.keys()].filter(path => path.startsWith(`${e.path}/`)).map(path => path.slice(e.path.length + 1))
    return { value: entries(below.filter(name => !name.includes('/')), e.path) }
  })
  on('fs.exists', (_, e) => {
    return { value: files.has(e.path) || [...files.keys()].some(path => path.startsWith(`${e.path}/`)) }
  })
  on('fs.write', (_, e) => {
    if (it.secretRace !== undefined && e.ifVersion !== undefined && e.path === `${STATE}/secret-v2`) {
      put(e.path, it.secretRace)
      it.secretRace = undefined
    }
    // scan part: a file a test took out of `files` has no version left.
    const version = files.has(e.path) ? (versions.get(e.path) ?? 0) : 0
    if (e.ifVersion !== undefined && (it.losesRace || e.ifVersion !== version)) return { value: { isSet: false, version } }
    put(e.path, e.text)
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: version + 1 } }
  })
  on('fs.remove', (_, e) => {
    files.delete(e.path)
    versions.delete(e.path)
    return { value: e.ifVersion === undefined ? undefined : { isDeleted: true, version: 0 } }
  })

  // Commands that run to their end.
  on('process.run', async (_, e) => {
    calls.push([...e.argv])
    const cwd = (e as { init?: { cwd?: string } }).init?.cwd
    runs.push({ argv: [...e.argv], ...(cwd === undefined ? {} : { cwd }) })
    const [program, sub] = e.argv
    // spawn part: starting a session, and what it looks at first.
    if (program === 'tmux' && !it.hasTmux) throw new Error('spawn tmux ENOENT')
    if (program === 'tmux' && sub === '-V') return ran('tmux 3.8\n')
    if (program === 'tmux' && sub === 'has-session') return it.tmuxSessions.includes((e.argv[3] ?? '').replace(/^=/, '')) ? ran('') : ran('', 1, "can't find session\n")
    if ((program === 'tmux' && sub === 'new-session') || (program === 'claude' && sub === '--bg')) {
      if (it.startMs) await sleep(it.startMs)
      if (program === 'claude' && it.bgAgent) it.agents = [...it.agents, it.bgAgent]
      if (program === 'claude' && it.bgHangs) throw new Error('process.run: still running after 30000 ms')
      if (it.startFails) return ran('', it.startFails.exitCode, it.startFails.stderr)
      return ran(program === 'claude' ? it.bgSays : '')
    }
    if (program === 'git' && sub === 'rev-parse') {
      const top = cwd === undefined ? undefined : it.gitTop[cwd]
      return top === undefined ? ran('', 128, 'fatal: not a git repository\n') : ran(`${top}\n`)
    }
    if (program === 'claude') {
      if (it.scanMs) await sleep(it.scanMs)
      // A session that has ended (`state` done or failed) is listed only with `--all`, as Claude Code does.
      const ended = (agent: Agent) => ['done', 'failed'].includes(String((agent as { state?: unknown }).state))
      const listed = e.argv.includes('--all') ? it.agents : it.agents.filter(agent => !ended(agent))
      return it.scanFails ? ran('', 1) : ran(JSON.stringify(listed))
    }
    if (program === 'ps') return ran(it.ps ?? it.agents.map(agent => `${agent.pid} 1 claude`).join('\n'))
    if (program === 'tmux' && sub === 'list-panes') return ran(it.panes)
    if (program === 'tmux' && sub === 'capture-pane') return ran('line one\nline two\n')
    if (program === 'osascript') {
      const reads = (e.argv[2] ?? '').includes('return contents of')
      // mirror part (full window): a script that acts may hang.
      if (!reads && it.osascriptMs) await sleep(it.osascriptMs)
      return ran(reads ? it.tabScreen : it.osascriptSays)
    }
    return ran('', 1)
  })

  // Children that stay open. The kit replaces the token `process.open` answers with one of its
  // own, so a token cannot be parsed: the first time one is seen it names the oldest child no
  // token names yet, among those started with the same argv when the event says which.
  const byToken = new Map<string, Kid>()
  let captures = 0
  const kidOf = (e: { token: string; subject?: { argv?: readonly string[] } }) => {
    const known = byToken.get(e.token)
    if (known) return known
    const free = kids.filter(kid => ![...byToken.values()].includes(kid))
    const argv = e.subject?.argv?.join('\n')
    const kid = (argv === undefined ? undefined : free.find(item => item.argv.join('\n') === argv)) ?? free[0]
    if (kid) byToken.set(e.token, kid)
    return kid
  }
  on('process.open', async (_, e) => {
    const prog = e.argv[0] ?? ''
    const isCat = prog === 'cat'
    const isSpi = prog === 'spi-messaging' || Object.prototype.hasOwnProperty.call(it.spiExec, prog)
    if (isCat && !it.hasChild) return { deny: 'no child here' } as never
    const session = isCat || isSpi ? '' : (e.argv[4] ?? '')
    kids.push({ argv: [...e.argv], kind: isCat ? 'cat' : isSpi ? 'spi' : 'tmux', session, isOpen: true, pieces: isCat || isSpi ? [] : [ATTACHED] })
    if (!isCat && !isSpi && it.openMs) await sleep(it.openMs)
    return { value: { token: `child-${kids.length}` } } as never
  })
  on('process.send', (_, e) => {
    const kid = kidOf(e)
    if (kid?.kind === 'cat') {
      // `cat`: what is written comes back.
      if (kid.isOpen) {
        kid.pieces.push(e.text)
        kid.wake?.()
      }
      return { value: undefined }
    }
    if (kid?.kind === 'spi') {
      kid.lineBuf = (kid.lineBuf ?? '') + e.text
      const nl = kid.lineBuf.indexOf('\n')
      if (nl !== -1) {
        const line = kid.lineBuf.slice(0, nl).trim()
        kid.lineBuf = kid.lineBuf.slice(nl + 1)
        const prog = kid.argv[0] ?? 'spi'
        try {
          const req = JSON.parse(line) as WireReq
          spiCalls.push({ command: prog, req })
          const custom = it.spiExec[prog]
          if (custom) {
            const resp = custom(req)
            kid.pieces.push(`${JSON.stringify(resp)}\n`)
          } else if (prog === 'spi-messaging') {
            busCalls.push([prog, req.op, JSON.stringify(req.params)])
            if (req.op === 'status') {
              kid.pieces.push(
                `${JSON.stringify({
                  spi: '0.2',
                  id: req.id,
                  ok: true,
                  provider: 'mock-messaging',
                  result: {
                    connected: true,
                    identity: req.params.identity ?? null,
                    transport: 'exec',
                    ...(it.busMaxBodyBytes !== undefined ? { maxBodyBytes: it.busMaxBodyBytes } : {}),
                  },
                })}\n`,
              )
            } else if (req.op === 'inbox') {
              kid.pieces.push(`${JSON.stringify({ spi: '0.2', id: req.id, ok: true, provider: 'mock-messaging', result: { messages: it.inbox } })}\n`)
            } else if (req.op === 'send') {
              kid.pieces.push(`${JSON.stringify({ spi: '0.2', id: req.id, ok: true, provider: 'mock-messaging', result: { delivered: true, messageId: '1234-msg' } })}\n`)
            } else {
              kid.pieces.push(`${JSON.stringify({ spi: '0.2', id: req.id, ok: false, provider: 'mock-messaging', error: { code: 'UNSUPPORTED_OP', message: `Unsupported op ${req.op}` } })}\n`)
            }
          }
          kid.wake?.()
        } catch (err) {
          kid.pieces.push(`${JSON.stringify({ spi: '0.2', ok: false, error: { code: 'INVALID_REQUEST', message: String(err) } })}\n`)
          kid.wake?.()
        }
      }
      return { value: undefined }
    }
    sent.push(e.text)
    // mirror: added.
    if (it.tmuxIsSilent) return { value: undefined }
    if (kid && it.tmuxAnswersKeys && e.text.startsWith('send-keys')) {
      kid.pieces.push('%begin 3 3 1\n%end 3 3 1\n')
      kid.wake?.()
    }
    // mirror part (full window): a paste is two commands, set-buffer then paste-buffer, each answered.
    if (kid && it.tmuxAnswersKeys && e.text.startsWith('set-buffer')) {
      kid.pieces.push('%begin 4 4 1\n%end 4 4 1\n%begin 5 5 1\n%end 5 5 1\n')
      kid.wake?.()
    }
    if (kid && it.tmuxScreen !== undefined && e.text.startsWith('capture-pane')) {
      kid.pieces.push(`%begin 1 1 1\n${it.tmuxScreen}\n%end 1 1 1\n%begin 2 2 1\n120 30\n%end 2 2 1\n`)
      kid.wake?.()
      return { value: undefined }
    }
    // mirror: end.
    if (kid && e.text.startsWith('capture-pane')) {
      // board: a test may give each capture its own screen.
      captures++
      kid.pieces.push(it.screenOf ? FRAME.replace('hello', it.screenOf(captures)) : FRAME)
      kid.wake?.()
    }
    return { value: undefined }
  })
  on('process.read', async (_, e) => {
    const kid = kidOf(e)
    if (!kid) return EXITED as never
    while (kid.isOpen && kid.pieces.length === 0) await new Promise<void>(resolve => (kid.wake = resolve))
    const text = kid.pieces.shift()
    return text === undefined ? (EXITED as never) : { value: { stream: 'stdout' as const, text } }
  })
  on('process.close', (_, e) => {
    const kid = kidOf(e)
    if (kid) {
      kid.isOpen = false
      kid.wake?.()
    }
    return { value: undefined }
  })

  return {
    it,
    runs,
    files,
    calls,
    busCalls,
    spiCalls,
    busSends: () => spiCalls.filter(entry => entry.req.contract === 'agent-messaging@1' && entry.req.op === 'send').map(entry => entry.req),
    emitMessageReceived: (data: Record<string, unknown>, time = '2026-12-11T00:00:00.000Z') => {
      const spool = `${STATE}/events/message-received.jsonl`
      const evt = {
        spi: '0.2',
        id: `evt-${String(data.id ?? Math.random())}`,
        contract: 'agent-messaging@1',
        type: 'message.received',
        source: 'mock-messaging',
        time,
        subject: typeof data.to === 'string' ? data.to : null,
        correlationId: typeof data.correlationId === 'string' ? data.correlationId : null,
        data,
      }
      const prev = files.get(spool) ?? ''
      put(spool, `${prev}${JSON.stringify(evt)}\n`)
    },
    kids,
    open: () => kids.filter(kid => kid.kind === 'tmux' && kid.isOpen).map(kid => kid.session),
    sent,
    keys: () => sent.filter(text => text.startsWith('send-keys')),
    blits,
    // mirror: added.
    print: (pane = '%2', times = 1) => {
      for (const kid of kids.filter(item => item.kind === 'tmux' && item.isOpen)) {
        kid.pieces.push(`%output ${pane} x\n`.repeat(times))
        kid.wake?.()
      }
    },
    reads,
    // mirror: end.
    sends,
    // hands part: a signed instruction, with the sender its signature covers as `from`.
    said: () =>
      sends.map(item => {
        const read = unsealed(item.text, options.secret ?? '')
        return read ? { to: item.to, ...(read.instruction as Record<string, unknown>), from: read.from } : { to: item.to }
      }),
    toasts,
    notifications,
    statusLines,
    copies,
    panesOpened,
    opens,
    closes,
    prompts,
    asks,
    aborted,
    tools,
    stats,
    lists,
    bar,
    cancelled,
    sounds,
    contexts,
    leases: () => [...files].filter(([path]) => path.startsWith(`${STATE}/registry/`)).map(([, text]) => JSON.parse(text) as Lease),
    snapshot: () => JSON.parse(files.get(`${STATE}/snapshot.json`) ?? 'null') as Snapshot | null,
  }
}

/** The presence file of another session: it runs the plugin, under that bus name; `hands` if it can be driven. */
// hands part: a session that can be driven says its plugin version too, as every version that signs
// instructions does. `more` sets its permission mode, or `version: null` for a copy from before signing.
export function presence(sessionId: string, busId: string, hands?: true, more: { mode?: string; version?: string | null } = {}): [string, string] {
  const key = `claude:${sessionId}`
  const version = more.version === null ? undefined : (more.version ?? '0.0.0-test')
  return [`${STATE}/presence/claude-${sessionId}.json`, JSON.stringify({ key, busId, at: 0, ...(hands ? { hands, version, mode: more.mode } : {}) })]
}

// ---- hands part: added in one block --------------------------------------------
let sealedCount = 0

/**
 * A signed instruction as another session's copy of the plugin would send it to this one
 * (`self-id`, the id the machine answers). `at`: when it was made, on the test's clock.
 */
export function sealed(secret: string, from: string, instruction: Instruction, at = 0, to = 'self-id'): string {
  return encode(secret, instruction, { to, from, at, nonce: `test.${(sealedCount++).toString(36)}` })
}
// ---- end of the hands part's block ---------------------------------------------

/** Where Claude keeps the transcript of a session started in `cwd`. */
export const transcriptOf = (cwd: string, sessionId: string) => `${HOME}/.claude/projects/${cwd.replaceAll('/', '-')}/${sessionId}.jsonl`
