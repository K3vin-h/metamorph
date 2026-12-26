# Changelog

All notable changes to this project are documented here, following [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Known follow-ups

- Manifests migrated by an older release may still hold absolute paths into old version dirs (rollback fails closed); `hook-errors.log` written under `~/.claude` by the history parser; CI actions pinned by tag; non-atomic hook-error log truncation; wall-clock thresholds in timing tests.

### Added

- Session Trace: `node dist/index.js trace <session-id | path> [--port N]` opens one Claude Code session in a local web page, with the trace, step details, the context the agent could see at each step, and skill marks (available, loaded, used). It shows full content under `read.transcripts` `redacted` and `full`, refuses under `off`, stores nothing, and withholds content tied to credential files or `read.denyGlobs` matches. See [docs/privacy-model.md](docs/privacy-model.md#session-trace).
- Session Trace "What to improve": what is always loaded, and up to five kinds of suggestions (a tool denied more than once, repeated tool failure, context summaries, unused tool definitions, mostly unused skill list) with the steps behind them. It only suggests. It reads the saved `data/profile.json` read-only to note use in other sessions. Deferred tool definitions count only once a tool reference loads them, and a failed or denied Skill call does not count as use.
- Session Trace follows a session that is still running: new steps appear while the page is open. If a refresh fails, the last good version stays and it tries again.
- `paths` subcommand prints the resolved plugin, data, and host roots as JSON; slash commands use it instead of re-deriving roots in shell.
- `improve-review` step: the improver builds the diff itself from a model-written JSON patch ([docs/proposal-contract.md](docs/proposal-contract.md)).
- File lock (`dist/fileLock.js`) and `atomicWrite` (`dist/atomicWrite.js`) for the profile cache, session counter, backups, manifest, and target writes.
- Fingerprinted session cache that records the privacy mode, deny-glob hash, mistake-tracking setting, and schema version.
- CI matrix (Node 18 and 20 on Ubuntu and macOS), manifest version validation, `LICENSE`, `SECURITY.md`, and a `files` whitelist in `package.json`.
- Proposal contract, `paths` usage, and shared agent rules in the docs.

### Changed

- README shortened to a quick start; Session Trace and configuration reference moved to [docs/session-trace.md](docs/session-trace.md) and [docs/configuration.md](docs/configuration.md).
- **`write.targets.claudeMd` now defaults to off** (and a config that fails to load falls back to the safest config). Enable it explicitly to edit `CLAUDE.md`.
- **Improve is patch-based with hash-bound approval.** A patch of exact `old`/`new` edits is reviewed, and approval is refused if the target or patch changed since review.
- **Scores can shift.** Tool score is now declared tools that were used, over declared tools; unknown (unparseable) declared tools are excluded and the weights renormalized; skills have no tool evidence, so their tool and section components are excluded.
- **Dead-section findings are always low confidence**, and the improver only selects `dead-section` (full mode) sections.
- **Codex `apply_patch` events with relative, denied, unparseable, or outside-root targets are dropped** from analysis, so that activity is no longer scored.
- **Cursor and Codex targets are shown in reports but improve refuses to write them** (write roots are `~/.claude` and the project directory).
- The cache is cleared and rebuilt when the privacy mode, deny globs, or mistake tracking change, and derived files are purged. History is kept when a transcript disappears (500 most recent sessions).
- Plugin root lookup order is `CLAUDE_PLUGIN_ROOT`, `PLUGIN_ROOT`, `CURSOR_PLUGIN_ROOT`, `CODEX_PLUGIN_ROOT`; an empty value falls through.
- Data migration into the persistent data folder runs once (`.migrated` marker).
- `cursorRoot` and `codexRoot` are only honored inside the home directory.
- Config, `analysis.json`, `report.md`, style profile, Codex marketplace and improver files are written with `atomicWrite` instead of plain writes or a fixed `.tmp` name.
- `hooks/hooks.json` now falls back through `CURSOR_PLUGIN_ROOT` and `CODEX_PLUGIN_ROOT` too, matching `dist/index.js` and the slash commands.
- Docs no longer mention a TypeScript source; `dist/` is the hand-maintained source.

### Fixed

- Session Trace checks a quoted or escaped file name in a shell command whole, so `cat 'app/(auth)/page.tsx'` no longer slips past a rule that names the file. Names with parentheses, quotes, `,`, `;`, `&`, `|`, `<` or braces were cut apart there.
- A `read.denyGlobs` rule that starts with `/` (or `//`) or `~/` now works: it used to match no file, with no warning. A linked home folder or `~/.claude` no longer lets Session Trace show a file that a rule covers. A `?` in a deny-read rule is now any one character or itself and no longer stops a scan with an error, and a rule with many wildcards now rarely stalls it. Cached sessions are rebuilt once after the update.
- Undo now restores a file with an unclosed code fence, checking the backup against a saved checksum, and says precisely why something cannot be restored or listed (never had a backup, missing, unreadable, outside the current roots). It also refuses when a link now leads the recorded path somewhere else.
- Session Trace withholds a token split by `__` or `:` in hook names, `<command-name>` tags, types, denial kinds and API error values, and more split forms in tool and skill names (a stray `_` beside the separator, a token holding `__`).
- Session Trace hides a skill list that quotes a denied file however its content is nested, and lists no shell-command paths for a withheld step.
- Session Trace hides a password or token that stands on the line below its label or inside a `<password>`-style or `[password]` block, and one stated in a sentence ("the password is ...", "use ... as the password").
- Session Trace no longer scrubs a call's title again for every error, denial or context part of that call, and bounds the name checks per session, so a crafted log cannot stall it that way.
- `rollback-file` and `rollback-run` no longer overwrite a file edited or deleted since metamorph wrote it: they keep the file and the backup, say where the backup is, and exit non-zero.
- An approved write is now refused when an edit, deletion or new file is saved while it is writing (a save in the very moment of the rename can still be lost), and the automatic undo after a failed manifest write leaves a file edited since as it is and names the backup. `improve-approve` now prints why it failed, and writing again over a file metamorph created succeeds.
- `rollback-file` accepts only an exact manifest key or exact path; a same-named file's backup is never restored (same-name keys are shown as hints), and the CLI prints the real result message.
- `rollback-run` verifies each entry's run and backup under the lock, so a concurrent write cannot swap the entry between selection and restore.
- Migration merges every version dir's backup manifest (a newer empty one no longer hides real history) and rebases backup paths.
- Deny globs use one fail-closed check (`isReadDenied`) for file reads, patch targets and agent/skill definitions: names containing `..` are denied and case is folded on macOS/Windows.
- Folders from environment variables, which a project's settings can set, are checked: metamorph reads only its own plugin folder and, when installed, its older versions; a relative data folder or one reached through the current project is refused with an error, and a clone no longer imports settings or backups from the folders beside it.
- A superseded backup is only deleted when no other manifest entry references it.
- Improve context drops correction text unless the current config is `read.transcripts: "full"` with mistake tracking on.
- `redacted` mode stores only allowlisted extensions; `off` mode stores no agent call mappings.
- Cache, analysis, report, improve context and suggestion files are written 0600; a cache with a malformed `fingerprints`/`privacy` is rebuilt; a failed lock-owner write no longer leaves an empty lock.
- `validate-manifests` reports an error instead of swallowing a failure in its version/path checks.

- Backups are byte-exact and unique per write; project-local manifest keys are namespaced by project root hash.
- Manifest read-modify-write (write, rollback) is serialised with a cross-process lock (`backups/.manifest.lock`); a held lock returns an error and writes nothing.
- Migrated backup manifests are rewritten to point at the permanent data folder; an entry whose backup is missing still fails closed, and a restore never deletes a backup another entry references.
- `redacted` mode records file extensions only from a strict `.ext` shape and only from path-like tokens of a shell command, never arbitrary text (a command with a token no longer leaks fragments).
- `improve-list` shows suggestions left by the previous release (`.diff` without a record) as legacy; they can be rejected, and approve tells you to re-run prepare.
- A change to the privacy settings now also discards pending suggestions and patch/proposal copies derived from the old data (they can be regenerated).
- Backup manifest is validated and quarantined when corrupt, and the write is refused rather than losing rollback history.
- The write path checks ids strictly and aborts if the target no longer matches the expected hash.
- `confinePath` rejects `..` only as a whole path segment.
- Setup no longer deletes a real directory or overwrites a malformed Codex marketplace.
- Hook error log is scrubbed and rotated, and stdin is read with a bound.
- YAML tool lists are parsed, and unknown tools are told apart from none declared.
- Importing `dist/index.js` has no side effects.
- Improve and rollback work on a project's `.claude/CLAUDE.md` when the project or home folder is reached through a symlink (they were refused as `outside-root`); a link that leaves the allowed folders and a `~/.claude` linked elsewhere stay refused. `write.deny` rules such as `**/CLAUDE.md` now cover the project's `.claude/CLAUDE.md`, `improve` refuses a CLAUDE.md that is a link to another file, and `read.denyGlobs` matches when the home folder or `~/.claude` is a link.

### Security

- Nested tool inputs are scrubbed recursively with a depth and size cap, and values under sensitive keys are redacted.
- Deny globs now apply to skill-path reads and Codex `apply_patch` targets.
- `scrubSecrets` handles unprefixed and truncated PEM private keys (in linear time) and diff-prefixed `KEY=VALUE` lines.
- Hidden, bidi, and tag characters are rejected in patch text and escaped in diffs.
- `scrubSecrets` redacts private keys inside `KEY="..."` values and more vendor tokens (GitHub fine-grained, GitLab, Slack app and webhook, Stripe, npm, Hugging Face, Google OAuth, SendGrid, Linear, Supabase), no longer slows down on repeated JWT-like text, and leaves names such as `skill-creator-for-big-projects` alone. Data already stored in `full` mode is not scrubbed again, so `data/profile.json` from an earlier version may hold private key text. To remove it, delete that file (history for sessions whose transcripts are gone is lost too), and replace any key that was exposed.

## [1.2.8]

See git history.
