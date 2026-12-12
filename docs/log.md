# Documentation Log

## 2026-12-12

- Updated [site dependency sync](guides/configuration-and-state.md) and its workflow generator to request a repository-scoped token from Helms AI Site Sync.
- Updated [package setup](guides/configuration-and-state.md) to use the `@helms-ai` scope on GitHub Packages. Other dependencies continue to install from npm. Website provisioning now uses `Helms-AI/plugin-deploy-vault`.
- [Version 0.2.1](guides/configuration-and-state.md) — Updated the plugin and website repository links to Helms-AI/harness-coordinator after the transfer.
- Updated the [website configuration](guides/configuration-and-state.md) to point to `Helms-AI/harness-coordinator` after the GitHub transfer.
- Updated the [documentation site](guides/configuration-and-state.md#documentation-site) to use the shared Helms styles and locally served fonts with their licenses. The guide extension is optional.
- Documented the [dependency preview](guides/configuration-and-state.md#preview-dependency-updates), how failed lookups prevent partial updates, and when the workflow sends updates for pull request review.
- Aligned the local dependency preview with the workflow. Both check only `site/`. Regenerating the workflow preserves that scope and `direct` mode.

## 2026-12-11

- Migrated `harness-coordinator` to `0.2.0` with zero-dependency Harness SPI consumers (`lib/spi.ts`, `hooks/spi.tsx`, `capabilities.json`): `agent-messaging@1` + `message.received` CloudEvents subscription, `harness-discovery@1`, and `agent-invocation@0.1` with fail-open fallbacks, removing `~/.claude/plugins/cache/*/agent-bus` crawling, hardcoded `agent-bus` CLI flags, and private inbox FS polling.
- Synchronized `0.2.0` across `.claude-plugin/plugin.json`, `capabilities.json`, `CHANGELOG.md`, `README.md`, `site/plugin.site.json`, `site/package.json`, and OKF 0.2 docs; added `tests/spi.test.ts`, `tests/spi-integration.test.tsx`, and `site/src/spi-hygiene.spec.ts`.

## 2026-12-10

- Migrated canonical rulebook subscription to `ryanhelms/plugin-site-rulebook-hub` (`plugin-full` pack) and wired `.githooks/pre-commit` + `site/scripts/check-docs-precommit.mjs` (`check:rules`, `check:precommit`, `hooks:install`).
- Completed deep code-to-docs audit across `hooks/`, `lib/`, `views/`, `types/`, and `tests/support/`: added [Surface Parity & View Architecture](architecture/parity-and-views.md), expanded [Pure Libraries](architecture/pure-libraries.md) with a full 24-module map and accurate `problem()` callers (`hooks/board.tsx` + `hooks/spawn.tsx`), updated [Hooks Layout & Validator Report](architecture/hooks-layout.md) (33 atom declarations, live line counts, `scripts/check-atoms.mjs`, and 707 tests across 59 files), added `bgHangs`/`bgAgent` knobs to [Hook Test Machine](architecture/test-support.md), updated keyboard shortcuts/limits/CLI syntax across operator guides, fixed stale monorepo test paths, and synchronized `site/plugin.site.json`.
- Converted legacy `docs/hooks-layout.md`, `docs/libraries-not-yet-adopted.md`, and `docs/test-support.md` plus deep sections of `README.md` into canonical OKF 0.2 concepts under `docs/` and removed the loose files.
- Kept `CHANGELOG.md` and all runtime plugin files (`hooks/`, `lib/`, `views/`, `scripts/`, `types/`) intact.
- Upgraded `site/` to `@ryanhelms/ui@0.16.0` (`PluginSiteTemplate`) and `@ryanhelms/docs@0.1.0`.
