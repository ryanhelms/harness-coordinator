---
type: Architecture
title: Surface Parity & View Architecture
description: Compile-time and runtime terminal/desktop parity contract in lib/features.ts, view renderers in views/, and client surface modules.
status: stable
tags: [architecture, parity, views, terminal, desktop, ui]
generated:
  by: plugin-forge/0.4.0
  at: "2026-12-10T22:35:00Z"
stale_after: "2027-06-10T00:00:00Z"
---

# Surface Parity & View Architecture

Every interactive surface that Harness Coordinator draws is governed by a single **parity contract** in `lib/features.ts`, binding both `terminal` and `desktop` targets (`TARGETS = ['terminal', 'desktop']`). Any surface outside those two falls back to `desktop` (`targetOf`).

## Two-layer enforcement

1. **Compile-time types (`lib/features.ts`).** Every entry in `FEATURES` defines `site`, `capabilities`, and `render` mapped over `Target`. Missing a renderer for either surface, or naming an element only available on another surface (`ElementTable<P>`), fails TypeScript validation (`claude plugin validate --strict` on staged `vendor.json` output).
2. **Runtime mount tests (`tests/parity.test.tsx`).** Mounts every feature on both `terminal` and `desktop` in every declared capability state and asserts that every listed control key is rendered. Runs via `claude plugin test .` locally and in the `Parity contract` GitHub Actions job.

## Bound features (`FEATURES`)

| Feature | Terminal site | Desktop site | Renderers | Capability states |
| --- | --- | --- | --- | --- |
| `board` | `Pane` (`agent-board`) | `Pane` (`agent-board`) | `drawBoardTerminal`, `drawBoardDesktop` (`views/board.tsx`) | 19 states: `list`, `open`, `typing`, `line`, `remote`, `held`, `composing`, `outside`, `coordinating`, `briefing`, `scrolled`, `scrolledText`, `problems`, `problemsList`, `shown`, `background`, `startable`, `startableCoordinator`, `starting` |
| `header` | `AbovePrompt` | `Pane` (`agent-header`) | `drawHeader` (`views/header.tsx`) | `shown` (`header:board`, `header:next`) |
| `offer` | `AbovePrompt` | `AbovePrompt` | `drawOffer` (`views/offer.tsx`) | `shown` (`take`, `decline`) |
| `ask` | `AbovePrompt` | `AbovePrompt` | `drawAsk` (`views/ask.tsx`) | `permission` (`ask:allow`, `ask:deny`, `ask:fallback`) |
| `watched` | `AbovePrompt` | `AbovePrompt` | `drawWatched` (`views/ask.tsx`) | `shown` (`watched:stop`) |
| `live` | `Pane` (`agent-live`, `placement: "full"`) | `Pane` (`agent-live`, `placement: "full"`) | `drawLiveTerminal`, `drawLiveDesktop` (`views/mirror-full.tsx`) | `full`, `back` |
| `need` | `BesidePrompt` | `BesidePrompt` | `drawNeed` (`views/header.tsx`) | `shown` (`need:open`) |

On the terminal, `AbovePrompt` is served by one hook in `registerBand` (`hooks/board.tsx`) with strict priority order: **held request (`ask`) -> watched notice (`watched`) -> coordinator offer (`offer`) -> fleet header (`header`)**. On desktop, `header` opens as its own widget pane (`agent-header`) at session start while `ask`, `watched`, and `offer` still claim `AbovePrompt`.

## View modules (`views/`)

| File | Responsibility |
| --- | --- |
| `views/look.ts` | Okabe-Ito colorblind-safe palette (`AMBER`, `RED`, `BLUE`, `GREEN`, `BROWN`) and `lookOf()` mapping each state to a distinct glyph (`▲`, `◆`, `●`, `○`, `·`), color, and word so rows remain legible without color. |
| `views/provider.tsx` | `drawProvider()` renders the single narrow provider mark (`✻` Anthropic, `◎` OpenAI, `✦` Google, `◌` other) from `lib/provider.ts`. |
| `views/board.tsx` | `layoutBoard()` (using `lib/layout.ts` `planBoard`, `fitColumns`, `packWidths`, `windowAt`, `clipText`, `clipMiddle`, `wrapText`) and `drawBoardTerminal` / `drawBoardDesktop`. |
| `views/header.tsx` | `drawHeader()` for the fleet summary band/pane and `drawNeed()` / `needText()` for the `BesidePrompt` count. |
| `views/ask.tsx` | `drawAsk()` (truncating details over `BAND_MAX = 160` and disabling `Allow once` when cut) and `drawWatched()` with the `Stop being watched` opt-out button. |
| `views/offer.tsx` | `drawOffer()` with `Take the role` and `Not now` buttons. |
| `views/mirror-full.tsx` | `drawLiveTerminal` / `drawLiveDesktop` for the full-window live view (`LIVE_HEAD_ROWS = 2`, caption + `Esc`/`Ctrl+C`/`Tab`/`Shift+Tab`/`Back to the board` buttons). |

## Client surface modules

Two files under `views/` run directly on the client surface via `<ui.Client>` and are reported as `surface modules` by the plugin validator:

- **`views/mirror-client.tsx`**: Renders styled text spans (`Span[][]`) on surfaces without a `Raster` cell grid and captures keyboard input in the desktop live view and the full-window view on both surfaces. Because `surface.post` is frame-coalesced (at most once per frame, with newer posts superseding undelivered ones), the module assigns monotonic sequence numbers to queued keys (up to `HELD = 2000`, aged out after `4 × 250 ms` ticks) and sends all unacknowledged keys per post until the hooks module returns `ack: { id, n }` in props (`takeBatch` in `lib/tmuxctl.ts`).
- **`views/need-client.tsx`**: Renders `◆ N need you` inside `BesidePrompt` (which permits only `Box`, `Text`, and `Client`, not `Button`). Left-click or `Enter`/`Space` posts `{ open: 'need' }`, handled by the `ui.message` hook in `hooks/board.tsx` to open the board on the first waiting session.

## Adding a new surface feature

1. Define its plain-data view model and handlers in `views/`.
2. Implement renderers for both `terminal` and `desktop` (or a shared renderer using `ElementTable`).
3. Register the feature and its required capability keys in `FEATURES` inside `lib/features.ts`.
4. Add driver states for every new capability in `tests/parity.test.tsx`, then run `claude plugin test .` and `node scripts/check-atoms.mjs`.

See also [Hooks Layout & Validator Report](hooks-layout.md), [Pure Libraries](pure-libraries.md), [Hook Test Machine](test-support.md), and [The Live Board & Mirroring](../guides/the-board.md).
