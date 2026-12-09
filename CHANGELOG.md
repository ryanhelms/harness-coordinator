# Changelog

The plugin follows [Semantic Versioning](https://semver.org). Bump `version` in
`.claude-plugin/plugin.json` for every release; pushes to `main` automatically vendor
the updated plugin into `ryanhelms/marketplace`.

## 0.1.0 (2026-12-09)

Initial standalone release of `harness-coordinator`:

- Live board (`/agent-board`) and session listing (`/agent-sessions`) for agent sessions running on this machine (Claude, Codex, Aider and others), grouped into scopes with coordinators.
- Live terminal mirroring and interactive typing (tmux and macOS Terminal.app), status line summary, header band, beside-prompt count, and wait/stall notifications with optional sound and reminders.
- Signed cross-session hands (prompt submission, interrupt, and permission responses), agent-bus brief dispatching between coordinators and lanes, and starting sessions/coordinators from the board.
- Full terminal and desktop parity contract verified in CI.
