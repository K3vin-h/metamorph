# Changelog

All notable changes to this project are documented here, following [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

Version 2, in development. Its one feature so far is Session Trace (facts only for now, see below), and it keeps enough of version 1 to restore or finish what it left behind. There are no session hooks. The only slash command is `/metamorph`, from the plugin module (`hooks/register.tsx`): it opens a pane with the running session's facts only (no text from the log); `/metamorph demo` shows made-up data.

### Upgrading from 1.x

Version 1 left files that version 2 does not use. Nothing is deleted automatically; you can delete them by hand:

- In the data folder (`~/.claude/plugins/data/metamorph-metamorph`): `data/profile.json`, `data/style-profile.json`, `data/mistake-feedback.jsonl`, `data/feedback.log`, `data/session-counter.json`, `data/improve-context-*.json`, `data/improve-context-*.txt`, `data/proposed-*.md`, `data/profile.json.corrupt`, `data/.profile.json.*.tmp` and `report.md`.
- `data/analysis.json` too, but only once no suggestion is pending: `improve-review` and `improve-approve` still read it.
- If `/metamorph-setup` set up Cursor or Codex: `~/.cursor/plugins/local/metamorph` and `~/.agents/plugins/metamorph` are links to the plugin folder. Remove the link itself with `unlink ~/.cursor/plugins/local/metamorph` and `unlink ~/.agents/plugins/metamorph`; never delete them recursively, which can empty the plugin folder. (A clone you made there yourself is a real folder, not a link.) Then remove the `metamorph` entry from `~/.agents/plugins/marketplace.json`.

Going back to version 1 after deleting these files loses its history.

### Added

- Session Trace, facts only: `node dist/index.js trace <session-id | path> [--port N]` opens one Claude Code session in a local web page, with the agents, their counts and the main agent's steps. No text from the log is shown: no prompts, replies, file paths, commands or skill names. It follows a running session, your Claude Code permission rules and `trace.exclude`, refuses under `read.transcripts: "off"`, and stores nothing. The `main` branch has the trace with step details and context. See [docs/privacy-model.md](docs/privacy-model.md#session-trace).
- Session Trace "What to improve": what is always loaded, and suggestions with the steps behind them. It only suggests. On the `main` branch only: the facts-only trace does not show it.
- A filter for log text (`dist/trace/safeText.js`), for screens with text. It has not passed its attack test, so it is not used on real logs. See [docs/contracts.md](docs/contracts.md#known-limits-of-the-filter).

### Changed

- Folders from environment variables, which a project's settings can set, are checked: metamorph reads only its own plugin folder, and a relative data folder or one reached through the current project is refused with an error. The first `paths`, `rollback-list` or `improve-list` on a named data folder without settings warns, then puts the shipped settings in it; later runs say nothing. `trace` writes nothing.
- **Settings, suggestions and backups are no longer imported from neighbouring folders**, such as an older version's folder. If an old build left them there, see [docs/plugin-runtime.md](docs/plugin-runtime.md#data-left-in-an-older-versions-folder): until you bring them over, the defaults apply and those backups are not listed.
- Writes go to agent and skill files only. A write is refused for CLAUDE.md, settings, hooks, `rules` files, files your hooks run, and the links to them that metamorph recognises. It does not recognise every link or script: see [docs/security-review.md](docs/security-review.md#known-limits).
- A write asks your Claude Code `Edit` and `Read` deny and ask rules, and cannot change frontmatter that grants or limits power, or the `name` of an existing file.
- `improve-review` and `improve-approve` refuse a `config.jsonc` they cannot read for certain, instead of falling back to the defaults.
- **Rollback no longer overwrites a file that changed since metamorph wrote it.** It refuses, keeps the backup and prints where it is.
- A failed `rollback-file` or `rollback-run`, or a command without its argument, exits 1 and says why.
- `improve-approve` refuses a Claude folder (`~/.claude` or `CLAUDE_CONFIG_DIR`) that is itself a link, as 1.x did; a home folder reached through a link works.
- `improve-list` prints commands with the full path, to run from your project folder.
- `paths` prints the plugin, data and Claude roots and the suggestions folder. It no longer prints Cursor, Codex or report paths.
- `write.targets.claudeMd` still loads and saves, and does nothing.

### Removed

- All version 1 `/metamorph` slash commands, the diff agent and the SessionStart and SessionEnd hooks.
- Transcript analysis, scoring, the report, mistake tracking and feedback, and the style guide.
- Making new suggestions (`prepare-improve` and the other `improve-*` commands except `review`, `approve`, `reject` and `list`). Pending ones can still be finished.
- Cursor and Codex support: plugin manifests, setup, log reading and the Codex skill.

### Fixed

- A `read.denyGlobs` rule that starts with `/` (or `//`) or `~/` now works: it used to match no file, with no warning. A linked home folder or `~/.claude` no longer lets Session Trace show a file that a rule covers. A `?` in a deny-read rule is now any one character or itself, and a rule with many wildcards now rarely stalls the trace.
- Rollback restores a byte-exact backup even when it has an odd number of code fences.
- `rollback-file` accepts only an exact record key or path, and a record whose key, file and backup disagree is refused.
- A backup still restores after the Claude folder moved and left a link.
- Undo refuses a backup that no longer matches its saved checksum, and says precisely why something cannot be restored or listed (never had a backup, missing, unreadable, outside this project and the Claude folder).
- `rollback-list` also works when started from a folder that was deleted.
- `rollback-list` marks a file that a link replaced, and `write.deny` rules such as `**/CLAUDE.md` now also stop a restore of the project's `.claude/CLAUDE.md`.
- A link saved over a file while it is being written is kept, and no recovery message advises deleting or restoring over a later edit.
- The review diff shows the short name of a file when the home folder is reached through a link.
- Backups are byte-exact and unique per write, and the backup manifest is locked, validated and set aside when corrupt.

### Known follow-ups

- Known limits are listed in [docs/security-review.md](docs/security-review.md#known-limits).
- CI actions are pinned by tag.

## [1.2.8]

See git history.
