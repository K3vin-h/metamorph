# Changelog

All notable changes to this project are documented here, following [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- A test, build or lint run now also says passed or failed when its output went through `tail` or `grep`: the result is read from the tool's own summary, such as `pass 12` and `fail 0`. It stays "unknown" when the summary doesn't prove it or may belong to another run, so let `✖` through too: `npm test | grep -E '^(ℹ (tests|pass|fail)|✖)'`. Only the answer is kept, and nothing is read this way while file contents are withheld.

### Changed

- The line for an agent's checks lists what there is, such as `12 passed, 1 failed, 32 unknown`. Before, it said `0 of 45 passed` when all 45 results were unknown.
- In a session with many agents, the chip's blocks follow the work time: agents of one type share a block sooner, and those with the most work come first.
- Rows in the pane and the separate terminal start with the key that opens them as `1)`, so it no longer reads as a second step number.

### Fixed

- Agents started by a workflow, and the built-in web-fetch agent, are shown by their type instead of as "custom agent".
- Lines in a heredoc whose end marker holds a space are no longer counted as checks.
- In a narrow terminal, the end of a row is shortened with `..` instead of losing its last character.

## [2.1.2]

### Changed

- A shorter README about the current version only. The undo steps moved to `docs/configuration.md`.

### Fixed

- A workflow agent is shown as finished as soon as its run's journal says so. Before, it could be shown as running for up to 5 minutes after it ended, with its work time still growing. The journal is opened only when your read rules allow it, and nothing the agents answered is shown.

## [2.1.1]

### Fixed

- The pane keeps the keyboard when the window gets so wide or narrow that Claude Code moves the pane beside or under the chat. Before, its keys went to the chat input.
- One call, reply or request is no longer called "1 tool calls", "1 replies" or "1 requests".

## [2.1.0]

### Removed

- `improve-list`, `improve-review`, `improve-approve` and `improve-reject`. They only finished suggestions that version 1 left. If you still have one to apply, do it with 2.0.1 before you update.
- `suggestionsDir` in the output of `paths`.

Nothing is deleted from your data folder. metamorph no longer reads `data/analysis.json`, `data/patch-*.json` and `suggestions/`; you can delete them by hand. Undo works as before.

## [2.0.1]

### Fixed

- Undo no longer restores a `CLAUDE.md` that a `write.deny` rule covers when a link makes the global and the project's `CLAUDE.md` the same file, for example when `~/.claude` is a link into the project. A rule for either name now counts, also when the home folder itself is the project.

## [2.0.0]

Version 2. Its one feature so far is the session trace, and it keeps enough of version 1 to restore or finish what it left behind. The SessionStart and SessionEnd hooks of version 1 are gone; the pane only notices when a session ends, to show the next one. The only slash command is `/metamorph`, from the plugin module (`hooks/register.tsx`).

### Upgrading from 1.x

Version 1 left files that version 2 does not use. Nothing is deleted automatically; you can delete them by hand:

- In the data folder (`~/.claude/plugins/data/metamorph-metamorph`): `data/profile.json`, `data/style-profile.json`, `data/mistake-feedback.jsonl`, `data/feedback.log`, `data/session-counter.json`, `data/improve-context-*.json`, `data/improve-context-*.txt`, `data/proposed-*.md`, `data/profile.json.corrupt`, `data/.profile.json.*.tmp` and `report.md`.
- `data/analysis.json` too, but only once no suggestion is pending: `improve-review` and `improve-approve` still read it.
- If `/metamorph-setup` set up Cursor or Codex: `~/.cursor/plugins/local/metamorph` and `~/.agents/plugins/metamorph` are links to the plugin folder. Remove the link itself with `unlink ~/.cursor/plugins/local/metamorph` and `unlink ~/.agents/plugins/metamorph`; never delete them recursively, which can empty the plugin folder. (A clone you made there yourself is a real folder, not a link.) Then remove the `metamorph` entry from `~/.agents/plugins/marketplace.json`.

Going back to version 1 after deleting these files loses its history.

### Added

- Session trace with four views (Agents, Flame graph, Timeline, Steps) in the `/metamorph` pane, a separate terminal and a local web page (`node dist/index.js trace <session-id | path> [<other session>] [--port N]`). `/metamorph demo` shows made-up data.
- Facts only: no text from a log is shown. Your Claude Code permission rules and `trace.exclude` are followed; `trace` stores nothing. See [docs/privacy-model.md](docs/privacy-model.md#session-trace).
- Files edited by more than one agent are listed, as "file 12" with the agents that edited it. Edits made by commands aren't seen.
- The web page can compare two sessions: agents, time, tokens and errors side by side, without a winner. Each session follows its own rules and exclusions.
- A large running session is still followed; it updates less often. Changed rules still take its facts away at once.
- The pane answers a key press sooner, most of all in a long session: it no longer loads the parked text filter, and it reads the session's folders without parsing every line.
- Opening a large session takes less time. While the web page or the terminal follows a session, only the logs that changed are read again, and the main log for its folders; what was read from the others stays in memory and is dropped as soon as rules, names or settings change.
- Every subagent has its own steps, and commands are described in fixed words. A command that only looks, such as `git stash list` or `git add -n`, is not said to have changed anything.
- "failed" counts failed tool calls; API errors are counted and named on their own.
- An agent that waits for a long command still shows as running.
- A log must be allowed under every name: as given, as named below the Claude folder, its real path, and the names that links in `projects/` give it, also when a session is opened by its ID. A subagent's log can't be opened as a session of its own. A session with damaged saved rules is not shown until `/metamorph` in it saves them again, and excluding `plugin:reviewer` also hides an agent logged as `reviewer`.
- A session is excluded when any folder it ran in is in `trace.exclude.projects`, not only the first, and its log is read no further than that folder. An excluded session ID also counts for a log that a link in `projects/` gives that ID.
- A project's `.git` file can no longer make metamorph open a file such as `~/.aws/config`: only a real git folder's settings are read, and no links to them.
- After `/clear` or `/resume` the pane shows the new session. When Claude Code gives no path to the log, facts that can't be checked again leave the pane: at once after "Read again", else after a short time. Long names are cut in front of their number.
- The names of your own agents and skills are shown; `trace.names: false` turns them off.
- A filter for log text (`dist/trace/safeText.js`), parked: it has not passed its attack test, and nothing uses it. See [docs/contracts.md](docs/contracts.md#known-limits-of-the-filter). It checks a quoted file name such as `app/(auth)/page.tsx` whole.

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

- The error log hides more kinds of passwords and keys, such as the password in `postgres://user:password@host`, `Authorization: Basic`, `aws_secret_access_key` and newer token forms. A damaged list of backups no longer puts a piece of its text there.
- The error log, settings, suggestions and backups that metamorph creates can be read by your account only. An error log that is already there is changed when it is next written.
- `improve-review` and `improve-approve` show control characters in a damaged record as visible text instead of sending them to the terminal.
- A damaged kept reading no longer makes the pane show an error or keep the program busy.
- A `read.denyGlobs` rule that starts with `/` (or `//`) or `~/` now works: it used to match no file, with no warning. A linked home folder or `~/.claude` no longer lets Session Trace show a file that a rule covers. A `?` in a deny-read rule is now any one character or itself, and a rule with many wildcards now rarely stalls the trace.
- `rollback-list` exits 1 when the list of backups is damaged or unreadable. A damaged list is never merged over: a warning names it. Its valid records are still brought in from an old plugin folder, the number left out is shown, and a copy of the list is kept.
- An interrupted first run no longer leaves a half-copied settings file, or backup records that point into the plugin folder.
- `config-set` and `config-write` name the settings keys they cannot keep, and those whose unusable value goes back to the default.
- Undo, settings and `improve-*` commands name what they could not write, instead of printing a raw error.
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
