# Security Review

The threats a tool like metamorph must guard against, and exactly how it defends against each. metamorph reads your session logs and files and can edit some of your files, so it has to be careful. Every risky action passes through several independent checks, and it can never write a file without your approval.

A security review is warranted because metamorph (1) reads logs that may contain secrets, (2) can write to your agent and skill files (and restore a `CLAUDE.md` that version 1 changed), and (3) with `trace`, serves facts about a session to a browser. Anything that reads sensitive data or writes files deserves scrutiny.

## Threats and controls

| Threat | Control | Location |
|------------------------------|------------------------|-------------------|
| Project settings pointing metamorph at their own plugin or data folder (partial: see Known limits) | The plugin folder is the one the program runs from; a data folder that is relative, a link loop, or reached through the current project is refused | `runtime.js#resolvePluginRoot`, `resolveDataRoot` |
| Writing a file *outside* the allowed folders | Reject a `..` path segment, resolve the real path, confirm it's inside an allowed folder | `security.js#confinePath` |
| Using a symlink to escape to a forbidden location | Resolve the real location before trusting it | `security.js#confinePath` |
| Editing files you never permitted | Refuse CLAUDE.md and anything but agent and skill files; then check your allow/deny lists | `permissions.js#checkWritePermission` |
| Editing what your Claude Code permission rules protect | A new write asks your `Edit` and `Read` deny and ask rules | `writer.js#editRefusal`, `trace/limits.js` |
| Restoring one file's backup into another | A record's key, file and backup name must belong together | `writer.js#belongs` |
| A dangerous setting key corrupting the program | Allow only plain, safe key names | `config.js#setConfigValue` |
| A broken file replacing a good one | Validate content, then swap atomically | `writer.js#validateContent`, `writeWithBackup`, `atomicWrite.js` |
| Torn or planted temp files, concurrent runs | Random exclusive (`wx`) temp file + rename; cross-process lock for the backup manifest | `atomicWrite.js`, `fileLock.js` |
| Losing the rollback copy | Byte-exact, unique-per-write backups; validated manifest, quarantined when corrupt | `writer.js` |
| A patch that changes between review and write, or hides text in the diff | Approval bound to `baseHash`/`proposedHash`; improver regenerates the diff; hidden/bidi/tag characters rejected in new text and escaped in diffs | `improver.js#approveImprovement`, `applyPatch`, `visible` |
| Silent or permanent changes you didn't want | Suggest-only approval + automatic backups | `improver.js`, `writer.js`, `rollback.js` |
| Another account on the machine reading a trace | Loopback-only server; random token per run for all session data, compared in constant time; GET only | `trace/server.js` |
| DNS rebinding against the trace server | Host header must name `localhost` or `127.0.0.1` (any port) | `trace/server.js` |
| Hostile log content in the trace page | No log text is sent: every string must be a fixed word or a name from disk, and every number whole. CSP allows only the page's own files; `no-store`, `nosniff` | `trace/factsCheck.js`, `trace/server.js` |
| `trace` opening a file that is not a session log | `confinePath` limited to `projects` in Claude Code's folder; `.jsonl` regular files only | `trace/findSession.js` |
| Secrets shown by `trace` | No text is shown; a command becomes fixed words and a program name from a fixed table | `trace/facts.js`, `trace/commands.js`, `trace/factsCheck.js` |
| Showing what you hid | A log with an excluded ID, or that your own or your organization's rules deny, is not opened; one of an excluded project is read only up to the folder that excludes it, one that a project's own rule denies only for its folders ([privacy-model.md](privacy-model.md#your-rules)); limits and names are checked again before every answer, and held facts are dropped when they change | `trace/limits.js`, `trace/facts.js#stillAllowed`, `trace/live.js` |
| A name taken from a log | Names come from file and folder names on disk; a log's value only selects one | `trace/names.js` |
| A project's `.git` file that leads to a file with logins, such as `~/.aws/config` | A `config` is read only from a folder with a `HEAD`, and links are not followed | `trace/limitSources.js#mainCheckout` |
| The code that handles log text being loaded again by a later change | A test runs the pane, New terminal and `trace` and checks that none of the parked files is loaded | `tests/traceLoaded.test.js` |
| Another account reading the error log, settings or backups | New files are made with mode 0600 and folders with 0700; an existing error log is changed when it is written | `hookErrors.js`, `runtime.js`, `writer.js`, `config.js` |
| A password in the error log | Best-effort scrubbing of what a command was given; a damaged file is reported in fixed text | `hookErrors.js`, `security.js#scrubSecrets` |
| Oversized or damaged logs | Files over 200 MB or lines over 50 MB refused; bad rows skipped and counted | `trace/readSession.js` |

The organizing principle is **defense-in-depth**: a write passes not one check but several — path safety **and** permission **and** content validity, in that order. If any check fails, the write is refused.

## Control 1 — path confinement (`confinePath`)

A symlink is a file that acts as a shortcut to somewhere else. Without care, a program told to write `notes.txt` could be fooled if `notes.txt` is secretly a shortcut to a system file. `confinePath` prevents this. It:

1. **Rejects any path with a `..` segment** outright (the directory-climb trick). Only a whole segment counts, so a name like `my..notes.md` is not rejected here.
2. **Resolves the real path** of the target, following shortcuts. If the file doesn't exist yet, it resolves the real path of the *parent folder* first and appends the filename — catching symlink escapes a naive check would miss.
3. **Requires the real path to sit inside an allowed folder** (`~/.claude`, plus your current project folder). Anything outside is rejected. A home folder reached through a link works; a Claude folder that is itself a link takes no new write (undo still follows one that moved).

## Control 2 — write permissions (`checkWritePermission`)

Even for a path inside the allowed folders, metamorph checks whether *that specific file* may be written, returning a clear reason on refusal:

- `metamorph never edits CLAUDE.md` — the file is a `CLAUDE.md` or `CLAUDE.local.md` (any folder, any letter case), or the file that such a link leads to. No setting turns this off, but not every link is recognised (see [Known limits](#known-limits)).
- `path-traversal` — the path still contains a `..` trick.
- `outside-root` — the file isn't under `~/.claude`, for example an agent that is a link into a dotfiles repo.
- `category-disabled` — edits are turned off for that category (`agents` or `skills`) in your settings.
- `deny-glob` — the file matches a "never write" pattern.
- `allow-glob-missing` — an "only write these" list is defined and this file isn't on it.
- `metamorph only edits agent and skill files` — anything but an agent `.md` or a `SKILL.md`, so settings, hook and permission files stay untouched even if your lists allow them.
- `metamorph never edits rules files` — the file is also, by any name, a file under a `rules` folder of `~/.claude`, the config folder or the project's `.claude`, subfolders included. Past 2,000 entries (or a link loop) every write is refused and the folder is named.
- `metamorph never edits settings or hooks` — the file is also, through a link, `settings.json` or `settings.local.json`, an entry directly in a `hooks` folder, or a file that a hook command in those settings names by a path that exists. The folders looked in: the target's own, `~/.claude`, the config folder, the project root and its `.claude`.
- `the file has more than one hard link` — a write swaps in a new file, so the other name would be detached and keep the old text.

Then the writer asks Claude Code's own rules, with the project root (or the current folder) as the session folder: a `Read` or `Edit` deny or ask rule that covers the file stops the write, and so does any settings file or rule that cannot be read for certain. A file under `~/.claude` also has that folder's rules when `CLAUDE_CONFIG_DIR` points elsewhere. The path, the protections above and these rules are checked again right before the write. Review and approve ask the same rules, so you are not offered a change that would be refused. `read.transcripts` and `read.denyGlobs` in metamorph's own settings are about reading logs and do not stop a write.

**Undo does not ask your Edit rules.** `rollback-file` and `rollback-run` are your own command and put back your own earlier bytes. They still check the path, the file type, your deny globs, that the record's name, file and backup belong together, that the backup matches the checksum saved with it (older records have none), that no link has replaced the file or a folder on its path, and that the file is exactly what metamorph wrote; otherwise the restore is refused and the backup kept. If only the config folder moved and left a link, the same place in it still counts. It also skips the other-name and hard-link checks, so that a write made before those checks existed can be taken back.

Rollback is the one exception: it may restore a `CLAUDE.md` that version 1 changed, from its backup, unless a deny rule covers it.

Glob matching itself is hardened: `**/` compiles to an unambiguous linear-time regex (no catastrophic backtracking), Windows backslash separators are normalized to slashes before matching so deny rules hold on every platform, and glob lists are capped (100 entries, 256 chars each) so a pathological config can't stall permission checks. A deny-read pattern may name an absolute path (`/...`) or one below your home folder (`~/...`); see [Deny-read globs](privacy-model.md#deny-read-globs) for how patterns are read and what they do not cover.

## Control 3 — config safety (`setConfigValue`)

Prototype pollution is a JavaScript attack: objects share a hidden parent (the *prototype*), so setting a key named `__proto__` can secretly change behavior for every object in the program.

When you change a setting (with `config-set`), every segment of the setting's name must match a strict plain-identifier rule (`SAFE_KEY_RE` — letters/numbers/underscores, starting with a letter). `__proto__` fails that rule and is rejected with `Invalid config key segment`. Paths through `constructor` or `prototype` fail with `Invalid config key path`, and a bare `constructor` is refused like any unknown key. `config-set` also refuses to overwrite a list or group, such as `read.denyGlobs` or `read`; edit `config.jsonc` for those. It also refuses a key that is not a setting, and a value it would replace or clamp. It refuses to write when `config.jsonc` exists but cannot be read, is not valid JSON or is not a JSON object, or when its `read`, `write`, `write.targets`, rule lists, `trace.exclude` lists, `true`/`false` settings under `read` and `write.targets`, or `read.transcripts` are malformed, so those settings are not silently replaced by a `config-set`. `config-write` applies the same checks on groups, rule lists, exclusion lists, those `true`/`false` settings and `read.transcripts` to its payload, but deliberately not to the current file, which it replaces. Other invalid payload values are clamped or replaced by the default.

Neither command writes when `config.jsonc` is a symlink, including one that points nowhere: writing through it could overwrite an unrelated file, and renaming over it would silently detach the link. Only the file itself is checked, so a data folder reached through a linked parent works. The one-time data migration also leaves an existing link alone. When the file cannot be parsed, the error log records fixed text, never the parser's message, which can quote the file.

Loading settings falls back to a fresh copy of the defaults if the file is missing or broken: your own privacy settings and deny rules do not apply until the file is fixed. `trace`, `config-set`, `improve-review` and `improve-approve` read it strictly and refuse instead, and rollback then keeps only the built-in limits. Every numeric setting is clamped to a sensible range. Nothing in this version reads `read.cursorRoot` or `read.codexRoot`; version 1 settings that name them still load.

## Control 4 — content validation (`validateContent`)

Before `writeWithBackup` writes anything, it inspects the proposed content and refuses it if:

- it is **larger than 1 MB** (agent/skill files are kilobyte-scale; anything near a megabyte is malformed or hostile),
- it has a YAML header but is **missing the required `name` or `description`** field, or
- it has an **unbalanced code fence** — an odd number of ` ``` ` lines, usually meaning the file was cut off.

Only after it passes does metamorph confirm the target still matches the hash it was approved against, **back up the current file**, and write the new content with `atomicWrite` (random exclusive temp file, fsync, rename) — an all-or-nothing swap, so you never end up with a half-written file. Backups are byte-exact copies, named uniquely per write, so a retry never overwrites an older backup. Each backup is recorded in `backups/manifest.json`; project-local entries (such as a project's `.claude/CLAUDE.md` that version 1 changed) are keyed under a hash of the project root so two projects never share a key. If the manifest cannot be written, the target write is undone. The manifest update is serialised by `backups/.manifest.lock`, so two concurrent approvals or rollbacks cannot overwrite each other's entry; if the lock cannot be taken within 10 s the operation fails without writing. Rollback restores only over the exact content metamorph wrote, through `atomicWrite`.

### Frontmatter that grants or limits power

A write to an agent or skill may change the body and these frontmatter keys: `description`, `when_to_use`, `argument-hint`, `color`, `version`, `license`. The raw text of every other key (`tools`, `allowed-tools`, `disallowedTools`, `permissionMode`, `mcpServers`, `hooks`, `model` and any key added later) must stay as it is, and a new file may not carry one (`frontmatterGuard.js`). `name` is locked too, because rules such as `Agent(name)` and `trace.exclude` depend on it; only a new file chooses one. There is no YAML parser here: when the frontmatter cannot be split into top-level keys for certain (quoted or duplicate keys, anchors, unclosed quotes or brackets, tabs, a BOM, a second block), only an unchanged frontmatter passes. Review refuses with the same message. Rollback is exempt: it restores your own earlier bytes.

## Control 5 — suggest-only with backups

The strongest protection isn't a single check — it's the shape of the whole system:

- **`trace` never writes files.** The pane saves only the session's deny and ask rules about files, in the data folder.
- **Improve only writes after approval.** `"mode": "suggest"` is force-locked in code (`mergeWithDefaults` always resets it to `"suggest"`), so it can't be turned off.
- A suggestion is only a *proposal* in a folder. Your real files aren't touched.
- `improve-approve` is the **only** path to a write. Rejecting deletes the proposal.
- Every approved write makes a **backup first**, so `rollback-file` can undo it. If the file is not exactly what metamorph wrote (you edited or deleted it since, or the record has no checksum), the restore is refused, the backup is kept, its full path is printed and the command exits non-zero. A file already equal to its backup only has its record removed. An approved write, too, is refused if the file changes before it is replaced. In both, a save made in the very instant of replacing the file can still be lost.
- If the backup index (`backups/manifest.json`) fails validation, metamorph logs an error in fixed text to `data/hook-errors.log`, refuses to write, and moves the bad file aside as `manifest.json.corrupt-*` instead of silently losing your rollback history. A manifest that merely cannot be read (I/O error) is not moved.
- **Improve approval is hash-bound.** `improve-review` applies the model's patch in memory and builds the diff itself; the model's text is never shown as the diff. The record stores `baseHash` (the target's bytes when the suggestion was made) and `proposedHash` (the reviewed result). Approval re-reads the target and the patch, and refuses if either hash differs, if the regenerated diff differs from the stored one, or if the suggestion was never reviewed. The write itself repeats the base-hash check. See [proposal-contract.md](proposal-contract.md).
- **Hidden text.** A patch may not introduce bidi controls, zero-width, tag, variation-selector, or other control characters that the replaced text did not already contain. Any such character in a diff, or in a record's key or a host that a message names, is shown as a visible escape (for example `\u{202E}`).
- **Improve targets are limited** to agent (`.md`) and skill (`SKILL.md`) files under `~/.claude`. CLAUDE.md is never one.

## Contributor checklist

If you change the code, keep these true:

- [ ] Any new "write a file" path goes through `confinePath` **and** `checkWritePermission`.
- [ ] Any file that matters for correctness or rollback is written with `atomicWrite` (not `writeFileSync` or a fixed `.tmp` name). That covers the config, the saved rule lists, and the improver record and diff files; only append-only logs and the `.migrated` marker use plain writes, and read-modify-write of shared state is wrapped in `withLock`.
- [ ] Backups stay byte-exact and unique per write; manifest keys for a project, or for a config folder other than `~/.claude`, stay namespaced by a hash of that folder; a backup is only ever replaced for its own file.
- [ ] Anything that changes what an approval writes keeps the `baseHash`/`proposedHash` binding and the improver-built diff.
- [ ] New text shown to a reviewer passes through the hidden-character escaping; new text from a model is checked for hidden characters.
- [ ] Any new place that reads paths from a transcript applies the deny globs and fails closed when a path cannot be normalized.
- [ ] Any file content shown to a model is cleaned in order: `scrubSecrets` → `stripDirectives` → `wrapUntrusted` (for a later release: no code calls the last two steps now).
- [ ] Any new setting key is covered by the safe-name guard and clamped to a valid range.
- [ ] Any new writer validates content and backs up before overwriting.
- [ ] No code path can write a file without explicit user approval.

## Known limits

These are deliberate or accepted gaps. Do not rely on metamorph beyond them.

- The folder check does not cover the command lines that start metamorph: a project that sets the plugin root variable can have its own program run.
- An absolute data folder outside the project, also one that does not exist yet, is accepted: your settings and deny list are then replaced by the defaults, or by whatever is in that folder. The first `paths`, `rollback-list` or `improve-list` on such a folder warns, then puts the shipped settings in it; later runs say nothing. `trace` writes nothing.
- Without a project variable the check knows only the working directory: run from a subfolder, or after leaving the project, it does not see the project (metamorph does not look upward for it).
- A shell standing in the data folder is accepted when nothing marks it as a project.
- A skill or agent body can be changed, and a `!`command`` line in a skill body runs when the skill loads, within what the unchanged `allowed-tools` and your permission rules allow. Read the diff.
- A link from a `CLAUDE.md` is noticed only when that `CLAUDE.md` is next to the target, or in `~/.claude`, the config folder, the project root or its `.claude`. One elsewhere (such as a project subfolder) that points at an agent or skill file is not seen, nor is a chain of dangling links, nor a file that `CLAUDE.md` pulls in with `@import`.
- Protected files under another name are only looked for as listed in Control 2. Not seen: a file run by a hook that is defined elsewhere (a plugin, organization settings, agent or skill frontmatter, a parent or other folder's settings), by a status line or helper command, or through a script that another script calls; a file in a subfolder of `hooks`; a path built from other variables.
- Secret scrubbing and directive stripping (the latter for a later release: no code calls it now) are best-effort pattern matching. A secret or hijack phrase in an unrecognized shape can pass through.
- A millisecond race remains between the final hash check and the rename. A change made inside that window is not detected.
- An agent or skill file that is a link out of the Claude folder, for example into a dotfiles repo, can't be changed.
- A file run by a hook command is not recognised when the command reaches it with `cd` plus a relative path, wildcards, escapes or a changed `PATH`.
- A write does not know rules given on the command line or added in a session, nor a project's rules when you approve from another folder.
- An organization's `policyHelper` or macOS profile stops every write, because its rules can't be read.
- A forged backup record with a correct checksum is believed.
- A forged `analysis.json` can still choose which allowed editable file is targeted. The diff header always shows the real file, and the write checks still apply.
- A hidden agent still shows as a number, as the step in its parent that started it, and as the parent's wait ([privacy-model.md](privacy-model.md#hidden-agents)).
- The info file of an excluded agent (`agent-<id>.meta.json`) is read for its type and place; a `Read` rule on it stops that ([privacy-model.md](privacy-model.md#hidden-agents)).
- A log that only a project's own rule denies is read to its end for the session's folders, which is where that rule is found.
- `hook-errors.log` rotation is best-effort; concurrent runs can interleave or lose a trim.
- The trace shows numbers and times as they are, so a log written to hide something in its token counts or times could do so.
- A name of your own agent or skill can show a client or project. Turn names off (`trace.names`) or exclude the agent.
- The text filter (`trace/safeText.js`) has not passed its attack test. Nothing uses it.
- Anyone who has the printed URL can read the facts while the server runs.
- `trace` shows what the logs hold. Rewound conversations are not detected.
- The session log format is undocumented; unfamiliar rows are left out or counted as unknown.
