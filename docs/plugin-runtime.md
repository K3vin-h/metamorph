# Plugin Runtime

How metamorph is packaged, how it starts and stops, and how it preserves your data across updates.

## One plugin, three hosts

metamorph is a plugin — an add-on installed into an AI coding tool. The same program (`dist/index.js`) runs inside three hosts: **Claude Code**, **Cursor**, and **Codex**. Each host needs its own **manifest** (a small `.json` describing the plugin — name, version, where commands live) and its own hooks file. The **entrypoint** is always `dist/index.js`.

| Host | Manifest | Hooks file | Exposes |
|-----------|-------------|----------------|-----------------|
| Claude Code | `.claude-plugin/plugin.json` (+ `marketplace.json`) | `hooks/hooks.json` | `commands/`, `agents/` |
| Cursor | `.cursor-plugin/plugin.json` | `hooks/cursor-hooks.json` | `commands/` |
| Codex | `.codex-plugin/plugin.json` | `hooks/hooks.json` | `codex-skills/` |

Every manifest lists the **same version number**. An automated test, `tests/packageValidation.test.js`, fails the build if they ever drift apart.

Each hooks file runs the same command, with a host-specific way of naming the install location. `hooks/hooks.json` (Claude Code and Codex) uses:

```
node "${CLAUDE_PLUGIN_ROOT:-${PLUGIN_ROOT:-${CURSOR_PLUGIN_ROOT:-$CODEX_PLUGIN_ROOT}}}/dist/index.js" session-start    # when a session begins
node "${CLAUDE_PLUGIN_ROOT:-${PLUGIN_ROOT:-${CURSOR_PLUGIN_ROOT:-$CODEX_PLUGIN_ROOT}}}/dist/index.js" session-end      # when a session ends
```

`hooks/cursor-hooks.json` uses `${CURSOR_PLUGIN_ROOT}` instead.

These commands use POSIX shell parameter expansion (`${VAR:-default}`), and the slash commands do the same. Windows is not a supported platform: there is no PowerShell or `cmd` variant of the hook commands.

### Plugin root and data root

Inside `dist/index.js` the plugin root (decided once, by `resolvePluginRoot` in `dist/runtime.js`) is the first non-empty of `CLAUDE_PLUGIN_ROOT`, `PLUGIN_ROOT`, `CURSOR_PLUGIN_ROOT`, `CODEX_PLUGIN_ROOT`, falling back to the parent of `dist/`. An empty variable falls through, matching the shell `:-` in the commands. Keep this order in sync with the hook and command files. The `paths` subcommand prints the resolved roots as JSON.

The data root is resolved by `resolveDataRoot` (see "Data persistence" below).

#### Folders from environment variables are checked

A project's settings can set environment variables, so folders named there are not taken on trust.

- **Plugin root:** only the folder the program runs from is accepted (a link to it keeps its own spelling, unless that path or the data folder derived from it is refused as below; the program's real folder is then used, without a line on stderr). Any other value is replaced by that folder, with one line on stderr.
- **Data folder:** refused when it is a relative path (including `~/...`), a loop of links, or inside the current project. Every step of the path as written is checked, links followed, so a link in the project is refused wherever it points. The project is `CLAUDE_PROJECT_DIR`, `CURSOR_PROJECT_DIR`, `CLAUDE_CODE_PROJECT_DIR` and the working directory, all checked. A project that is your home folder or lies above it (`/home`, `/`) is not counted. A shell standing in the data folder is accepted when nothing marks it as a project (no `.claude`, `.cursor` or `.codex` there or above, below home). Always accepted: a path below `plugins/data` or `plugins/cache` in `~/.claude`, `~/.cursor` or `~/.codex`, a path below `~/.cursor/plugins/local` or `~/.agents/plugins` (where setup links the plugin), and the folder metamorph would use anyway (for a clone, the clone itself). An empty variable counts as not set.

A refused data folder stops the command with exit code 1 and a one-line error; metamorph never continues with other settings. In Claude Code's `SessionStart` and `SessionEnd` hooks this is a non-blocking error: the session goes on. How Cursor and Codex handle it is unchecked.

This check runs inside the program. It cannot protect the command line that starts it: `node "${CLAUDE_PLUGIN_ROOT:-...}/dist/index.js"` runs whatever that variable names.

### Session id

`dist/sessionId.js` picks the session id for warm-up counting in this order: `CLAUDE_SESSION_ID`; the id in `CURSOR_TRANSCRIPT_PATH` (`agent-transcripts/<id>/`, prefixed `cursor-`); the `session_id` field of the JSON the host sends on stdin; and finally `session-<timestamp>`. Stdin is read only when it is not a terminal, at most 64 KB, so a host that keeps stdin open cannot hang the hook. A truncated or invalid payload falls through to the timestamp id.

Claude and Codex use `SessionStart`/`SessionEnd`; Cursor uses lowercase `sessionStart`/`sessionEnd`. Same behavior, different spelling.

## Commands

metamorph's slash-commands live as Markdown files in `commands/`, each opening with a `name`/`description` header.

| Command | What it does |
|---------|--------------|
| `/metamorph` | Review your habits and pick targets to improve |
| `/metamorph-report` | Show the dashboard and a clickable link to `report.md` |
| `/metamorph-setup` | Setup wizard (privacy, write targets, thresholds) |
| `/metamorph-config` | Change one setting without the full wizard |
| `/metamorph-improve` | Approve or reject a pending suggestion |
| `/metamorph-rollback` | Undo a change — restore a file to its previous version |
| `/metamorph-feedback` | Leave a note that influences the next analysis |

Per-host setup wizards live in `dist/setup/` (`setupCodex.js`, `setupCursor.js`, `symlinkPlugin.js`).

## Session lifecycle

1. **Session starts** → the host runs `dist/hooks/sessionStart.js`. It resolves your data location, ensures the data exists, and refreshes `report.md` so the dashboard is current the moment you open it.
2. **You work normally.** metamorph does nothing during the session — no live watching, no interruptions, no AI. It stays out of the way.
3. **Session ends** → the host runs `dist/hooks/sessionEnd.js`. This is when Layer 1 runs: read the session log → tally usage → score each target → write the report. (Details in [architecture.md](architecture.md).)
4. **On demand** → `/metamorph` runs Layer 2, the only step that uses AI/tokens.

Both hooks fail gracefully. Each has a time limit (10s for start, 60s for end), and any error is logged by `dist/hookErrors.js` (secret-scrubbed; the log is trimmed to its last 100 lines once it passes 256 KB) rather than crashing your session.

## Data persistence across updates

Every plugin faces the same problem: updating to a new version replaces the program files. If metamorph kept your scores and settings inside those files, an update would wipe them.

metamorph stores your data in a separate, stable folder that updates don't touch. The logic is in `dist/runtime.js`:

- **`resolveDataRoot`** decides where the data folder is. It uses the first set of `CLAUDE_PLUGIN_DATA`, `PLUGIN_DATA`, `CURSOR_PLUGIN_DATA`, `CODEX_PLUGIN_DATA` (subject to the check above); otherwise it derives it from the install path, translating the throwaway install location `plugins/cache/{publisher}/{name}/{version}/` into the permanent home `plugins/data/{publisher}-{name}/`. Outside a `cache` layout (for example a local checkout) the plugin folder itself is the data root.
- **`ensurePersistentData`** runs at startup (for every command except `trace`, which writes nothing and also skips the error log). The first time, it copies existing settings and history from the plugin folder and, for an installed plugin (`plugins/cache/{publisher}/{name}/{version}/`), from its sibling version folders into the permanent folder — only files not already present (`copyPathIfMissing`), so it never overwrites newer data — and then writes a `.migrated` marker. With the marker present it does nothing, so a file you delete is not copied back. It deliberately does **not** copy `report.md`, which is always regenerated fresh from `analysis.json` (an old copy would show stale numbers).

`trace` uses the same data folder to find `config.jsonc`, and falls back to the plugin folder's copy, then to the defaults. Since it skips the migration, it does not pick up settings left in an older version's folder.

What lives in the permanent data folder:

| File / folder | Contents |
|---------------|----------|
| `config.jsonc` | Your settings (privacy, write targets, thresholds) |
| `data/analysis.json` | Tallied usage numbers and scores (for the program) |
| `report.md` | The dashboard (for you) |
| `suggestions/` | Pending `.diff` proposals awaiting approval |
| `data/` | Working files like `profile.json` (session cache), `improve-context-*.json`, `patch-*.json`, `hook-errors.log` |
| `backups/` | Saved file copies plus a `manifest.json`, used for rollback |
| `.migrated` | Marker: the one-time migration already ran |

The full list of files is in [configuration.md](configuration.md#data-files).

That separation is why your scores, settings, and undo history all survive a plugin update.
