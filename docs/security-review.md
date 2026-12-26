# Security Review

The threats a tool like metamorph must guard against, and exactly how it defends against each. metamorph reads your transcripts and files and can edit some of your files, so it has to be careful. Every risky action passes through several independent checks, and it can never write a file without your approval.

A security review is warranted because metamorph (1) reads files that may contain secrets, (2) can write to your agent, skill, and `CLAUDE.md` files, and (3) with `trace`, serves full session content to a browser. Anything that reads sensitive data or writes files deserves scrutiny.

## Threats and controls

| Threat | Control | Location |
|------------------------------|------------------------|-------------------|
| Project settings pointing metamorph at their own plugin or data folder (partial: see Known limits) | The plugin root must be the folder the program runs from; a data folder that is relative, a link loop, or reached through the current project is refused | `runtime.js#resolvePluginRoot`, `resolveDataRoot` |
| Another folder beside a clone passing itself off as an older version | Neighbouring folders are read only for an installed (`cache/...`) plugin | `runtime.js#runtimeCandidates` |
| Writing a file *outside* the allowed folders | Reject a `..` path segment, resolve the real path, confirm it's inside an allowed folder | `security.js#confinePath` |
| Using a symlink to escape to a forbidden location | Resolve the real location before trusting it | `security.js#confinePath` |
| Editing files you never permitted | Check the file's category against your allow/deny lists | `permissions.js#checkWritePermission` |
| Reading secret or off-limits files | Deny-read patterns + stay inside `~/.claude` | `permissions.js#checkReadPermission` |
| Secrets leaking into saved data or to the model | Find-and-redact secret patterns (unprefixed PEM keys, diff-prefixed `KEY=VALUE`), nested tool-input scrubbing with sensitive-key redaction | `security.js#scrubSecrets`, `privacy.js#scrubValue` |
| Denied files reaching the profile via skill reads or Codex patches | Deny globs on skill-path reads; patch events dropped on any denied, unparseable, relative, or outside-root target | `privacy.js#isSkillReadDenied`, `isPatchDenied` |
| File content trying to hijack the model | Strip hijack phrases + fence content as data-only | `security.js#stripDirectives`, `wrapUntrusted` |
| A dangerous setting key corrupting the program | Allow only plain, safe key names | `config.js#setConfigValue` |
| A custom transcript root pointing outside your home | `cursorRoot`/`codexRoot` accepted only strictly inside the home directory | `config.js#homeRoot` |
| A broken file replacing a good one | Validate content, then swap atomically | `writer.js#validateContent`, `writeWithBackup`, `atomicWrite.js` |
| Torn or planted temp files, concurrent hook runs | Random exclusive (`wx`) temp file + rename; cross-process lock for the cache and counter | `atomicWrite.js`, `fileLock.js` |
| Losing the rollback copy | Byte-exact, unique-per-write backups; validated manifest, quarantined when corrupt | `writer.js` |
| A patch that changes between review and write, or hides text in the diff | Approval bound to `baseHash`/`proposedHash`; improver regenerates the diff; hidden/bidi/tag characters rejected in new text and escaped in diffs | `improver.js#approveImprovement`, `applyPatch`, `visible` |
| Setup clobbering your files | Refuses to delete a real directory or overwrite a malformed Codex marketplace | `symlinkPlugin.js`, `setupCodex.js` |
| Silent or permanent changes you didn't want | Suggest-only approval + automatic backups | `improver.js`, `writer.js`, `rollback.js` |
| Another account on the machine reading a trace | Loopback-only server; random token per run for all session data, compared in constant time; GET only | `trace/server.js` |
| DNS rebinding against the trace server | Host header must name `localhost` or `127.0.0.1` (any port) | `trace/server.js` |
| Hostile log content in the trace page | Inserted as text only; CSP allows only the page's own files; `no-store`, `nosniff` | `trace/server.js`, `trace/public/` |
| `trace` opening a file that is not a session log | `confinePath` limited to `~/.claude/projects`; `.jsonl` regular files only | `trace/findSession.js` |
| Secrets or credential files shown by `trace` | Scrub before cutting; withhold a secret split across parts; built-in and configured deny lists; withhold on failure | `trace/sensitive.js`, `trace/privacy.js` |
| Oversized or damaged logs | Files over 200 MB or lines over 50 MB refused; bad rows skipped and counted | `trace/readSession.js` |

The organizing principle is **defense-in-depth**: a write passes not one check but several — path safety **and** permission **and** content validity, in that order. If any check fails, the write is refused.

## Control 1 — path confinement (`confinePath`)

A symlink is a file that acts as a shortcut to somewhere else. Without care, a program told to write `notes.txt` could be fooled if `notes.txt` is secretly a shortcut to a system file. `confinePath` prevents this. It:

1. **Rejects any path with a `..` segment** outright (the directory-climb trick). Only a whole segment counts, so a name like `my..notes.md` is not rejected here.
2. **Resolves the real path** of the target, following shortcuts. If the file doesn't exist yet, it resolves the real path of the *parent folder* first and appends the filename — catching symlink escapes a naive check would miss.
3. **Requires the real path to sit inside an allowed folder** (`~/.claude`, plus your current project folder). Anything outside is rejected. `checkWritePermission` compares it with real paths too, so a project or home folder reached through a link works; `~/.claude` itself is not resolved there, so one linked from a dotfiles repository stays uneditable.

## Control 2 — write permissions (`checkWritePermission`)

Even for a path inside the allowed folders, metamorph checks whether *that specific file* may be written, returning a clear reason on refusal:

- `path-traversal` — the path still contains a `..` trick.
- `outside-root` — the file isn't under `~/.claude` (and isn't an approved project-local `CLAUDE.md`).
- `linked-file` — the global `CLAUDE.md` is a link to the project's file; neither is edited through it.
- `category-disabled` — edits are turned off for that category (`agents`, `skills`, or `claudeMd`) in your settings.
- `deny-glob` — the file matches a "never write" pattern.
- `allow-glob-missing` — an "only write these" list is defined and this file isn't on it.

`CLAUDE.md` files get an extra rule: you choose whether metamorph may edit the **global** one, the **project-local** one, **both**, or neither (`claudeMdScopeAllowed`). The default is **off** (`false`): `CLAUDE.md` writes must be enabled explicitly. Legacy `true` is translated to `both`, `false` stays off, and an unknown value fails closed to off (`parseClaudeMdScope`).

Glob matching itself is hardened: `**/` compiles to an unambiguous linear-time regex (no catastrophic backtracking), Windows backslash separators are normalized to slashes before matching so deny rules hold on every platform, and glob lists are capped (100 entries, 256 chars each) so a pathological config can't stall permission checks.

## Control 3 — read permissions (`checkReadPermission`)

The reading side, covered more fully in [privacy-model.md](privacy-model.md). It refuses to read anything that (a) sits outside `~/.claude` or (b) matches a deny-read pattern like `**/*.env*`. A path containing `..` is refused and Windows separators are normalised before matching. A pattern may name an absolute path (`/...`) or one below your home folder (`~/...`); see [Deny-read globs](privacy-model.md#deny-read-globs) for how patterns are read and what they do not cover.

## Control 4 — config safety (`setConfigValue`)

Prototype pollution is a JavaScript attack: objects share a hidden parent (the *prototype*), so setting a key named `__proto__` can secretly change behavior for every object in the program.

When you change a setting (e.g. via `/metamorph-config set`), every segment of the setting's name must match a strict plain-identifier rule (`SAFE_KEY_RE` — letters/numbers/underscores, starting with a letter). `__proto__` fails that rule and is rejected with `Invalid config key segment`. Paths through `constructor` or `prototype` fail with `Invalid config key path`, and a bare `constructor` is refused like any unknown key. `config-set` also refuses to overwrite a list or group, such as `read.denyGlobs` or `read`; edit `config.jsonc` for those. It also refuses a key that is not a setting, and a value it would replace or clamp. It refuses to write when `config.jsonc` exists but cannot be read, is not valid JSON or is not a JSON object, or when its `read`, `write`, `write.targets`, rule lists, `true`/`false` settings under `read` and `write.targets`, or `read.transcripts` are malformed, so those settings are not silently replaced by a `config-set`. `config-write` applies the same checks on groups, rule lists, those `true`/`false` settings and `read.transcripts` to its payload, but deliberately not to the current file, which it replaces. Other invalid payload values are clamped or replaced by the default.

Neither command writes when `config.jsonc` is a symlink, including one that points nowhere: writing through it could overwrite an unrelated file, and renaming over it would silently detach the link. Only the file itself is checked, so a data folder reached through a linked parent works. The one-time data migration also leaves an existing link alone. When the file cannot be parsed, the error log records fixed text, never the parser's message, which can quote the file.

Loading settings falls back to a fresh copy of the defaults if the file is missing or broken: `CLAUDE.md` writes are off, but your own privacy settings and deny rules do not apply until the file is fixed. Every numeric setting is clamped to a sensible range. `read.cursorRoot` and `read.codexRoot` are ignored unless they sit strictly inside your home directory.

## Control 5 — content validation (`validateContent`)

Before `writeWithBackup` writes anything, it inspects the proposed content and refuses it if:

- it is **larger than 1 MB** (agent/skill files are kilobyte-scale; anything near a megabyte is malformed or hostile),
- it has a YAML header but is **missing the required `name` or `description`** field, or
- it has an **unbalanced code fence** — an odd number of ` ``` ` lines, usually meaning the file was cut off.

Only after it passes does metamorph confirm the target still matches the hash it was approved against, **back up the current file**, and write the new content with `atomicWrite` (random exclusive temp file, fsync, rename) — an all-or-nothing swap, so you never end up with a half-written file. The target is read once more just before the rename; if it was edited, deleted or newly made since, nothing is written (a save made between that re-read and the rename is still lost: a rename cannot be made conditional on what it replaces). Backups are byte-exact copies, named uniquely per write, so a retry never overwrites an older backup. Each backup is recorded in `backups/manifest.json`; project-local entries (such as a project's `.claude/CLAUDE.md`) are keyed under a hash of the project root so two projects never share a key. If the manifest cannot be written, the target write is undone, unless the file was edited since, in which case it is left as it is and the backup is named. The manifest update is serialised by `backups/.manifest.lock`, so two concurrent approvals or rollbacks cannot overwrite each other's entry; if the lock cannot be taken within 10 s the operation fails without writing. Rollback confirms a backup is intact with the checksum saved when it was made (`backupChecksum`); only older records without one fall back to the fence count (`validateBackupContent`). It refuses when the file, or a folder on its path, has been replaced by a link, and restores through `atomicWrite`.

## Control 6 — suggest-only with backups

The strongest protection isn't a single check — it's the shape of the whole system:

- **Layer 1 never writes files at all.** It only watches and reports.
- **Layer 2 only writes after approval.** `"mode": "suggest"` is force-locked in code (`mergeWithDefaults` always resets it to `"suggest"`), so it can't be turned off.
- Typing `/metamorph` only creates *proposals* in a folder. Your real files aren't touched.
- `/metamorph-improve` is the **only** path to a write, and only on approval. Rejecting deletes the proposal.
- Every approved write makes a **backup first**, so `/metamorph-rollback` can undo it. Rollback restores only over the exact bytes metamorph wrote; a file edited or deleted since is left alone, the backup is kept, and the command exits non-zero (a save made in the very instant of replacing the file can still be lost).
- If the backup index (`backups/manifest.json`) fails validation, metamorph logs a clear error to `data/hook-errors.log`, refuses to write, and moves the bad file aside as `manifest.json.corrupt-*` instead of silently losing your rollback history. A manifest that merely cannot be read (I/O error) is not moved.
- **Improve approval is hash-bound.** `improve-review` applies the model's patch in memory and builds the diff itself; the model's text is never shown as the diff. The record stores `baseHash` (the target's bytes at prepare time) and `proposedHash` (the reviewed result). Approval re-reads the target and the patch, and refuses if either hash differs, if the regenerated diff differs from the stored one, or if the suggestion was never reviewed. The write itself repeats the base-hash check. See [proposal-contract.md](proposal-contract.md).
- **Hidden text.** A patch may not introduce bidi controls, zero-width, tag, variation-selector, or other control characters that the replaced text did not already contain. Any such character in a diff is shown as a visible escape (for example `\u{202E}`).
- **Improve targets are limited** to agent (`.md`), skill (`SKILL.md`), and `CLAUDE.md` files, and only under `~/.claude` and the project directory.
- **Setup is non-destructive.** `symlinkPlugin` refuses to delete a real directory (only an existing symlink is replaced), and the Codex setup leaves a malformed or wrongly shaped `marketplace.json` untouched, saving a copy of invalid JSON.

## Contributor checklist

If you change the code, keep these true:

- [ ] Any new "write a file" path goes through `confinePath` **and** `checkWritePermission`.
- [ ] Any file that matters for correctness or rollback is written with `atomicWrite` (not `writeFileSync` or a fixed `.tmp` name). That covers the config, `analysis.json`, `report.md`, the style profile, the Codex marketplace file, and the improver context, record and diff files; only append-only logs and the `.migrated` marker use plain writes, and read-modify-write of shared state is wrapped in `withLock`.
- [ ] A change to the privacy settings purges derived artifacts, including pending suggestion records/diffs and patch copies.
- [ ] Backups stay byte-exact and unique per write; project-local manifest keys stay namespaced by project root hash.
- [ ] Anything that changes what an approval writes keeps the `baseHash`/`proposedHash` binding and the improver-built diff.
- [ ] New text shown to a reviewer passes through the hidden-character escaping; new text from a model is checked for hidden characters.
- [ ] Any new place that reads paths from a transcript applies the deny globs and fails closed when a path cannot be normalized.
- [ ] Any file content shown to the model is cleaned in order: `scrubSecrets` → `stripDirectives` → `wrapUntrusted`.
- [ ] Any new setting key is covered by the safe-name guard and clamped to a valid range.
- [ ] Any new writer validates content and backs up before overwriting.
- [ ] No code path can write a file without explicit user approval.

## Known limits

These are deliberate or accepted gaps. Do not rely on metamorph beyond them.

- Secret scrubbing and directive stripping are best-effort pattern matching. A secret or hijack phrase in an unrecognized shape can pass through.
- A millisecond race remains between the final hash check and the rename. A change made inside that window is not detected.
- A forged `analysis.json` can still choose which allowed editable file is targeted. The diff header always shows the real file, and the write checks still apply.
- A skill path whose directory name contains a literal `..` (for example `my..dir`) is treated as denied, even if no deny glob matches it.
- Codex `apply_patch` events with relative targets are dropped from analysis, so that activity is not scored.
- Cursor and Codex targets can be scored and reported but not written by improve, because the write roots are `~/.claude` and the project directory.
- The folder check does not cover the hook and command lines that start metamorph: a project that sets the plugin root variable can have its own program run.
- An absolute data folder outside the project, also one that does not exist yet, is accepted: your settings and deny list are then replaced by the defaults, or by whatever is in that folder.
- Without a project variable the check knows only the working directory, which is the normal case for slash commands: run from a subfolder, or after leaving the project, it does not see the project (metamorph does not look upward for it).
- A shell standing in the data folder is accepted when nothing marks it as a project.
- `hook-errors.log` rotation is best-effort; concurrent hook runs can interleave or lose a trim.
- `trace` redaction is best-effort. Prose passwords, unquoted code-like values, some tool-specific options, `cat .*`, `rg --heading` without line numbers, and renamed or linked copies of denied files can get through. It also hides some harmless text. See [privacy-model.md](privacy-model.md#scrubbing).
- Anyone who has the printed URL can read the trace while the server runs.
- `trace` shows what the logs hold. Changes made after a request left your machine are unknown, most of the agent's thinking is not logged, and rewound conversations are not detected.
- The session log format is undocumented; unfamiliar rows are shown or counted as unknown.
