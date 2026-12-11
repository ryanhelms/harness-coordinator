// What the hook tests share: where the pretend machine keeps things, and the props the
// engine hands the plugin's components. Support, not a test: no `.test.` in the name.
// Names and folders are synthetic.

export const PLUGIN = 'harness-coordinator'
export const HOME = '/home/test'
/** The plugin's state folder: its secret, snapshot, presence files, leases and send log. */
export const STATE = `${HOME}/.local/state/${PLUGIN}`
/** The person's own config file. */
export const OWN_CONFIG = `${HOME}/.config/${PLUGIN}/config.json`
/** The Harness SPI config root on the pretend machine. */
export const SPI_HOME = `${HOME}/.config/harness-spi`
/** The config file of the repository the tests start their session in. */
export const REPO_CONFIG = '/work/app/.harness-coordinator.json'

/** An interactive terminal session started in the repository. */
export const START = { cwd: '/work/app', surface: 'terminal', isInteractive: true } as const
/** A slash command typed in a wide, full-screen terminal. */
export const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const
/** The board's pane, drawn on the terminal. */
export const PANE = {
  plugin: PLUGIN,
  component: 'Pane',
  requestId: 'agent-board',
  surface: 'terminal',
  props: { title: 'Agents', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const
/** The band above the prompt, drawn on the terminal. */
export const BAND = {
  plugin: PLUGIN,
  component: 'AbovePrompt',
  surface: 'terminal',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 3, bodyColumns: 80, scroll: { offset: 0, bodyRows: 3 }, view: {} },
} as const
/** The origin the engine gives a message that came from another session. */
export const PEER = { kind: 'peer-send-message' } as never

/** Three sessions in one repository: enough for a queue, a vacant coordinator role, and a session to open. */
export const TEAM = [
  { pid: 100, cwd: '/work/app', sessionId: 'self-id', name: 'this-one', status: 'idle', startedAt: 1 },
  { pid: 200, cwd: '/work/app', sessionId: 's-2', name: 'worker-b', status: 'waiting', startedAt: 2 },
  { pid: 300, cwd: '/work/app', sessionId: 's-3', name: 'worker-c', status: 'working', startedAt: 3 },
]
