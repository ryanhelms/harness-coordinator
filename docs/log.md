# Documentation Log

## 2026-12-10

- Migrated canonical rulebook subscription to `ryanhelms/plugin-site-rulebook-hub` (`plugin-full` pack) and wired `.githooks/pre-commit` + `site/scripts/check-docs-precommit.mjs` (`check:rules`, `check:precommit`, `hooks:install`).
- Completed deep code-to-docs audit across `hooks/`, `lib/`, `views/`, `types/`, and `tests/support/`: added [Surface Parity & View Architecture](architecture/parity-and-views.md), expanded [Pure Libraries](architecture/pure-libraries.md) with a full 24-module map and accurate `problem()` callers (`hooks/board.tsx` + `hooks/spawn.tsx`), updated [Hooks Layout & Validator Report](architecture/hooks-layout.md) (33 atom declarations, live line counts, `scripts/check-atoms.mjs`, and 707 tests across 59 files), added `bgHangs`/`bgAgent` knobs to [Hook Test Machine](architecture/test-support.md), updated keyboard shortcuts/limits/CLI syntax across operator guides, fixed stale monorepo test paths, and synchronized `site/plugin.site.json`.
- Converted legacy `docs/hooks-layout.md`, `docs/libraries-not-yet-adopted.md`, and `docs/test-support.md` plus deep sections of `README.md` into canonical OKF 0.2 concepts under `docs/` and removed the loose files.
- Kept `CHANGELOG.md` and all runtime plugin files (`hooks/`, `lib/`, `views/`, `scripts/`, `types/`) intact.
- Upgraded `site/` to `@ryanhelms/ui@0.16.0` (`PluginSiteTemplate`) and `@ryanhelms/docs@0.1.0`.
