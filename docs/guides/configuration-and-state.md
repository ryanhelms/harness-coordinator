---
type: Reference
title: State Files, Settings & Limits
description: Local state files, notification settings, limits, test commands, and documentation site maintenance.
status: stable
tags: [settings, configuration, state, notifications, limits, website]
generated:
  by: process:codex
  at: "2026-12-12T21:02:24Z"
stale_after: "2027-06-12T21:02:24Z"
---

# State Files, Settings & Limits

## State files

| File | Holds |
| ---- | ----- |
| `~/.local/state/harness-coordinator/snapshot.json` | The last scan (schema 8): each session's state, scope and state history, the leases, presence records, "not now" answers, started coordinators, and the notices to tell (capped at 500 sessions/scopes/presence, 200 declines, 50 events). One session scans; the others read this file |
| `~/.local/state/harness-coordinator/scan-lock.json` | Which session scans, and until when |
| `~/.local/state/harness-coordinator/registry/*.json` | One lease per scope: which session coordinates it |
| `~/.local/state/harness-coordinator/presence/*.json` | One per running session: its bus name, its permission mode and plugin version, its model and effort, that it can be driven from a board, and the last notice it told (refreshed on change or every 5 minutes) |
| `~/.local/state/harness-coordinator/status/*.json` | One per running session: what it is doing, written by itself when that changes |
| `~/.local/state/harness-coordinator/declines/*.json` | One per "Not now" answer to a coordinator offer, until it ends |
| `~/.local/state/harness-coordinator/secret-v2` | The secret (`v2.<64 hex>`) that signs each instruction between two sessions. It is never sent |
| `~/.local/state/harness-coordinator/sends/*.json` | One per brief sent: sender, target, time, subject and text. The newest 200 are kept |
| `~/.local/state/harness-coordinator/events/message-received.jsonl` | CloudEvents `message.received` subscription spool written for `agent-messaging@1` inbound deliveries |
| `~/.local/state/harness-coordinator/spawns/*.json` | One per scope where the plugin started a coordinator: the scope, the time, the session's name and background id, and whether it failed, was seen and ended. Never auto-pruned; decides the role and the next automatic start |

`XDG_STATE_HOME` moves the folder. No screen text is stored: only a hash of it.

Files left behind by sessions that have ended are removed (up to 40 per scan): presence, status,
and lease files after two good scans in a row and at least 10 minutes of age (`DEAD_FILE_MS`), and
"not now" answers once expired. A lease file that cannot be read is removed after 60 seconds
(`BAD_LEASE_MS`), so it does not block its scope. The legacy unsigned `secret` file from
pre-signing versions is left alone and no longer read.

Every file is checked field by field when it is read, so a damaged one cannot stop a session.
A scan that could not list the sessions drops nobody: a session leaves the list after two
good scans in a row do not find it (and a failing source is carried over for up to 20 scans).
A snapshot written by a newer schema is read and not replaced until abandoned (at least 10 minutes
or 20 scan intervals without writes).

## Settings

Everything is optional. Three layers are read. Where two may set a field, the later one wins.

1. The plugin's install screen: notifications, sound, reminder and scan interval. These are your
   own settings.
2. `~/.config/harness-coordinator/config.json`: your own settings.
3. `.harness-coordinator.json` in the session's folder or up to four parent folders:
   what the repository you work in wants to say about its own sessions.

| Install-screen setting | Choices | Same as |
| ---------------------- | ------- | ------- |
| Notifications | `on` (default), `off` | `notify.enabled` |
| Sound | `off` (default), `chime`, `speak` | `notify.sound` |
| Reminder after (minutes) | `0`, `10` (default), `20`, `30`, `60` | `notify.reminderMinutes` |
| Scan every (seconds) | `15`, `30` (default), `60`, `120` | `intervalSeconds` |

A repository's file is data about its sessions and nothing more. Fields that can run a
program or take a decision away from you are read from your own file only, and ignored in a
repository's: `intervalSeconds`, `extraAgents`, `board.typeOnOpen`, `board.input`,
`bus.enabled`, `bus.command`, `notify.sound`, `coordination.confirmDispatch` and
`coordination.spawn`. They
are marked "yours only" below.

```json
{
  "intervalSeconds": 30,
  "notify": true,
  "stalledScans": 10,
  "ignore": ["^scratch-"],
  "extraAgents": [{ "kind": "helper", "pattern": "^my-agent$" }],
  "waiting": ["approve\\?"],
  "working": ["processing"],
  "board": { "typeOnOpen": true, "header": true, "input": "auto" },
  "bus": { "enabled": true, "pollSeconds": 15 },
  "hierarchy": { "order": ["config", "name", "folder"], "nameScope": "^(?<scope>[a-z]+)-" },
  "coordination": { "mode": "suggest", "minSessions": 3, "candidates": ["^lead-"], "spawn": "ask" },
  "scope": "storefront",
  "coordinator": ["^lead-storefront$"],
  "children": ["^storefront-"]
}
```

| Field | Meaning |
| ----- | ------- |
| `intervalSeconds` | Yours only. Seconds between scans, 5 to 3600. A change applies at the next session start or plugin reload. |
| `notify` | `false` turns notifications off and keeps the status line. It may also be an object; see below. |
| `stalledScans` | Scans with an unchanged screen before a busy agent is called stalled. Minimum `2`, default `10`. |
| `ignore` | Patterns: a session whose name or folder matches is hidden. |
| `extraAgents` | Yours only. More agent programs to find, matched on the program name (including scripts behind `node`, `bun`, `deno`, `python`, `python3`, or `npx`, stripping `.js`/`.mjs`/`.cjs`/`.py`). |
| `waiting`, `working` | Screen text that means "needs you" or "busy", added to the built-in lists. |
| `board.typeOnOpen` | Yours only. `true` (default): opening a session on the board types into it at once. `false`: it opens read-only, and `t` starts typing. |
| `board.header` | `true` (default) shows the header. |
| `board.input` | Yours only. `auto` (default) draws the board for a mouse where the surface reports clicks. `mouse` or `keys` forces one. |
| `bus.enabled` | Yours only. `false` turns briefs off: no bus name, no wake-ups, no `dispatch` tool. |
| `bus.command` | Deprecated in `0.2.0` (kept `USER_ONLY` for safety); messaging now resolves exclusively via `agent-messaging@1` SPI. |
| `bus.pollSeconds` | Seconds between inbound checks (`message.received` spool and optional `inbox` op), 5 to 600. Default 15 (backs off to 60 s when idle and quiet for 10 min). |
| `hierarchy.order` | The resolvers to try, in order. Default: `config`, `name`, `folder`. |
| `hierarchy.nameScope` | A pattern for the `name` resolver. The scope is its group named `scope`, or its first group. |
| `coordination.mode` | `suggest` (default) asks the best candidate. `auto` lets it take the role. `off` never chooses one. |
| `coordination.minSessions` | Sessions a scope needs before it gets a coordinator. Minimum `1`, default `3`. |
| `coordination.candidates` | Name patterns that mark a preferred coordinator. |
| `coordination.confirmDispatch` | Yours only. `false` lets coordinators send briefs without asking you, in every scope. Default: ask. |
| `coordination.spawn` | Yours only. `never`: no start control. `ask` (default): the board starts a session after you confirm. `auto`: the same, and a coordinator is started for a scope that needs one. See [Starting a session](scopes-and-spawning.md#starting-a-session). |
| `scope` | Repo file only (max 80 chars): the name of the scope for sessions under this folder. |
| `coordinator` | Repo file only: name patterns for the session that coordinates this scope. |
| `children` | Repo file only: name patterns for the scopes beneath this one. |

### Notices, sound and reminders

`notify` can be `true`, `false`, or an object:

```json
{ "notify": { "enabled": true, "sound": "chime", "reminderMinutes": 10 } }
```

- `enabled`: whether you get notices at all. This is the same as `notify: true` or `false`.
- `sound`: `"off"` (the default), `"chime"` (a short two-note sound) or `"speak"` (the notice read
  aloud, such as "claude worker-b needs you"). Yours only.
  - Only the one session that tells you the notice plays the sound.
  - On a machine with no sound player or speech, nothing plays.
- `reminderMinutes`: how long a session may wait before you get a second notice (`0` to `1440`,
  default `10`; `0` turns it off). The scanning session's setting applies to every session.

Once the session stops waiting, the plugin takes both notices back where your notifications can
be taken back, such as the desktop app. A terminal cannot take a notice back. Only the session
that told a notice can take it back.

An older version of the plugin reads `notify` only as `true` or `false`. It ignores the object and
keeps notifying.

### What a repository's file speaks for

`scope`, `coordinator` and `children` speak for one scope: the one the file names, or the one
rooted at the file's folder. `coordination` applies to every scope beneath the file.

A pattern that is not a valid regular expression (or longer than 200 characters) is skipped. So is
one that could stall the scan: a repeat inside a repeated group such as `(a+)+`, alternatives
inside a repeated group such as `(a|b)+`, or a backreference. Write `[ab]+` in place of `(a|b)+`.

## Limits

- It runs only while a Claude Code session with the plugin is open. It is not a daemon.
- A coordinator's one power is to send briefs to its scope. It cannot type into a session.
- A wake-up starts a turn in the receiving session, which uses that session's model and budget.
- The desktop drawing passes the plugin's tests but has not been used in the desktop app yet.
- A Claude session that runs this plugin reports its own state change within seconds. Any other
  session's change reaches the list at the next scan, up to 30 seconds later. Only the Live tab
  is immediate.
- Sessions running signed hands (standalone `0.1.0+` / pre-standalone `0.11.0+`) and older
  unsigned pre-`0.11.0` copies cannot drive each other. Reload plugins in both.
- Screen reading is a heuristic: it matches text such as a permission question or an
  interrupt hint. Add patterns for an agent whose screen it misreads.
- Only Claude sessions report their own state. Other agents need a tmux pane.
- It does not run in headless (`-p`) sessions, except for `/agent-sessions`.
- It is a Claude Code plugin. It is also listed in the Codex catalog because this marketplace's checks
  require every plugin in both; in Codex it does nothing.

## Test

Run the plugin test suite and atom parity check from the repository root:

```bash
claude plugin test .
node scripts/check-atoms.mjs
```

In CI (`.github/workflows/ci.yml`), `claude plugin validate --strict` runs against a temporary
directory staged from `vendor.json` `output[]` (`.claude-plugin`, `hooks`, `lib`, `views`,
`types`, `README.md`, `LICENSE`), omitting repository-development files like `CLAUDE.md` that are
not shipped to the marketplace.

The tests use synthetic session names and folders only.

## Documentation site

Use [Helms-AI/harness-coordinator](https://github.com/Helms-AI/harness-coordinator) as the repository in both `site/plugin.site.json` and `site/deploy.config.json`. The shared packages use the `@helms-ai` scope.

The landing page and `/docs` share the Helms themes, keyboard focus styles and reduced-motion
support from `@helms-ai/tokens`, `@helms-ai/ui` and `@helms-ai/docs`. The build serves
Space Grotesk, Geist and Geist Mono locally with their SIL Open Font Licenses. The optional
guide stays off unless the site passes a guide extension to `App`.

Run the site checks from the repository root with Node.js 22 or later and GitHub Packages read access.

```bash
cd site
npm ci --ignore-scripts --no-fund --no-audit
npm run typecheck
npm test
npm run check:rules
npm run validate:deploy
npm run build
```

### Preview dependency updates

From `site/`, run `npm run sync:deps -- --dry-run` to preview available `@helms-ai/*` updates.
In `site/deploy.config.json`, `orgDeps.dirs` limits the preview to `site/package.json`.
The dry run leaves the manifest and lockfile unchanged. When applying updates, the updater
resolves every eligible package before writing the manifest. If a lookup fails, check
GitHub Packages read access and retry.

Helms AI Site Sync uses the `HELMS_SITE_APP_PRIVATE_KEY` Actions secret to request a token for this repository only. When adding a site, grant the repository access to both the app installation and the organization secret.

The generator preserves `orgDeps.dirs` and `orgDeps.commitMode` when it writes
`.github/workflows/sync-ryanhelms-deps.yml`. This workflow checks `site/` in `direct` mode.
It pushes updates to `main` only when installation, type checking, tests and the build
succeed and GitHub issues an App token. Otherwise it opens or updates a pull request on
`chore/sync-ryanhelms-deps` for review.

See also [Harness Coordinator Overview](../getting-started/overview.md), [The Live Board & Mirroring](the-board.md), [Scopes, Discovery & Spawning](scopes-and-spawning.md), [Hooks Layout & Validator Report](../architecture/hooks-layout.md), [Pure Libraries](../architecture/pure-libraries.md), and [Hook Test Machine](../architecture/test-support.md).
