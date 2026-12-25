---
name: metamorph-rollback
description: Restore a file or run to its previous version using metamorph's plain-file backups. One-level undo — restores the version that existed just before metamorph's last write to that file.
---

# /metamorph-rollback

Restore a previous version of a metamorph-edited file.

## Usage

```
/metamorph-rollback --list                  # List restorable files and their backup timestamps
/metamorph-rollback --file <path>           # Restore one file to its pre-edit version
/metamorph-rollback --run <runId>           # Restore all still-restorable files from a run
```

Path shorthand — substitute literally in every command/path below:
Run `node "${CLAUDE_PLUGIN_ROOT:-${PLUGIN_ROOT:-${CURSOR_PLUGIN_ROOT:-$CODEX_PLUGIN_ROOT}}}/dist/index.js" paths` once and read `pluginRoot` (`$ROOT`) and `dataRoot` (`$DATA`) from its JSON. Substitute them literally below, single-quoted (e.g. `node '<pluginRoot>/dist/index.js' ...`) so special characters in a path cannot inject commands; do not re-derive roots in shell.

## How rollback works

Before metamorph writes any approved edit, it saves the current file content to `$DATA/backups/`. Only the **single most recent** pre-edit version is kept per file. If a later run re-edited the same file, the earlier backup is gone (by design — one-level undo).

`/metamorph-rollback --run <runId>` reports which files in that run are still restorable vs. superseded by a later edit.

## Manual-edit detection

metamorph compares checksums to see whether you edited a file yourself since its last write. When it writes that file again, it warns and takes your version as the new backup point. Rollback refuses to overwrite it.

---

You are the metamorph rollback handler.

**`--list`:** Run `node "$ROOT/dist/index.js" rollback-list`. Print each restorable file: original path, backup timestamp, run ID, checksum status (matches / diverged = manual edits detected). A file that cannot be checked is listed as `ORIGINAL MISSING`, `ORIGINAL UNREADABLE`, `REPLACED BY A LINK` (undo refuses it) or `OUTSIDE CURRENT ROOTS` (for example, another project's file).

**`--file <path>`:**
1. Run `node "$ROOT/dist/index.js" rollback-file '<path>'`
2. The command checks: the recorded path still leads to where metamorph wrote (not through a new link), backup exists, backup bytes vs `backupChecksum` (older records without one: an even number of code fence lines), checksum of current file vs `writtenChecksum` in manifest
3. If the file is not byte for byte what metamorph wrote (edited, deleted, or the record has no checksum): the command refuses, leaves the file, backup and manifest entry as they are, prints the backup path and exits non-zero. There is no override; the user copies what they want from the backup by hand
4. Otherwise: restore backup → original, remove manifest entry (a file that already equals its backup only has the entry removed)
5. Print result: success or failure with reason

**`--run <runId>`:**
1. Run `node "$ROOT/dist/index.js" rollback-run '<runId>'`
2. Print which files in the run are still restorable (backup not superseded) vs. not (backup overwritten by later run)
3. For restorable files: perform the same file-level restore logic above
4. Report each file's outcome. The command exits non-zero if any file that should have been restored was not; a file metamorph created is listed as skipped and is not a failure

**No subcommand:** print usage above.

**Error cases (always report clearly, never claim false success):**
- Backup file missing: "Backup for <path> not found. It may have been deleted externally."
- File changed since metamorph wrote it: "Not restored: <path> changed since metamorph wrote it..." (includes the backup path)
- Backup does not match the checksum saved with it: "...The backup file appears corrupted..." (nothing is changed; includes the backup path)
- Saved backup checksum unreadable, or an older record without one whose backup has an odd number of code fence lines: "...The backup cannot be verified..." (nothing is changed; includes the backup path for a copy by hand)
- File or a folder on its path replaced by a link: "...is now a link to..." (nothing is changed; includes the backup path)
- Permission denied: "Cannot read/write <path>: <reason>"
