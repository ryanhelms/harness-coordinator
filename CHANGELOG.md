# Changelog

The plugin follows [Semantic Versioning](https://semver.org). Bump `version` in
`.claude-plugin/plugin.json` for every release; pushes to `main` automatically vendor
the updated plugin into `ryanhelms/marketplace`.

## 0.2.1 (2026-12-12)

- Updated the plugin and website repository links to Helms-AI/harness-coordinator after the transfer.

## 0.2.0 (2026-12-11)

Migrated `harness-coordinator` onto zero-dependency Harness SPI (`0.2`) consumers:

- **`agent-messaging@1` SPI + `message.received` CloudEvents:** Removed `~/.claude/plugins/cache/*/agent-bus` crawling, hardcoded `agent-bus` CLI flags, hardcoded 16 KB message-size limit, and private inbox directory FS polling in favor of `agent-messaging@1` SPI resolution (`status`, `send`, optional `inbox`) and a `message.received` CloudEvents subscription spool (`~/.local/state/harness-coordinator/events/message-received.jsonl`).
- **`harness-discovery@1` SPI consumer:** Consults `harness-discovery@1` (`detect`) before `ps` process matching so newly discovered harnesses and custom binaries are recognized automatically, failing open to built-in patterns (`codex`, `aider`, `gemini`, `opencode`) when zero providers are installed.
- **`agent-invocation@0.1` session discovery:** Consults `agent-invocation@0.1` (`list-sessions`) for primary session discovery and background start lookup, failing open cleanly to `claude agents --json` when zero providers exist.
- **Strict typing & capabilities manifest:** Added `lib/spi.ts`, `hooks/spi.tsx`, and `capabilities.json` with explicit named contracts, generic SPI ports/adapters, and tests covering zero-provider fail-open behavior and swapped mock providers.

## 0.1.0 (2026-12-09)

Initial standalone release of `harness-coordinator`:

- Live board (`/agent-board`) and session listing (`/agent-sessions`) for agent sessions running on this machine (Claude, Codex, Aider and others), grouped into scopes with coordinators.
- Live terminal mirroring and interactive typing (tmux and macOS Terminal.app), status line summary, header band, beside-prompt count, and wait/stall notifications with optional sound and reminders.
- Signed cross-session hands (prompt submission, interrupt, and permission responses), brief dispatching between coordinators and lanes, and starting sessions/coordinators from the board.
- Full terminal and desktop parity contract verified in CI.
