# Architecture & Testing

## Deep Dives

- [Hooks Layout & Validator Report](hooks-layout.md) — Split of `hooks/register.tsx` into focused modules, call graph, and hook ordering
- [Surface Parity & View Architecture](parity-and-views.md) — Compile-time and runtime terminal/desktop parity contract (`lib/features.ts`), `views/` renderers, and client modules
- [Pure Libraries](pure-libraries.md) — Complete map of zero-I/O modules under `lib/` plus deep invariants for `layout`, `lock`, `notify`, `errors`, and `sign`
- [Hook Test Machine](test-support.md) — Shared pretend machine in `tests/support/` for deterministic hook tests
