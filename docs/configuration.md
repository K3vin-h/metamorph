# Configuration

Settings, data files and commands.

## Changing settings

The file is `config.jsonc` in the data folder. Edit it, or from a shell:

```bash
node dist/index.js config-set read.transcripts off
node dist/index.js config-set write.targets.skills false
```

From a clone, first run `export CLAUDE_PLUGIN_DATA=~/.claude/plugins/data/metamorph-metamorph`, or the clone's own settings are changed instead.

Your settings don't apply after an update? See [data left in an older version's folder](plugin-runtime.md#data-left-in-an-older-versions-folder) before you open `/metamorph`.

- For a list (`read.denyGlobs`, `write.allow`, `write.deny`, `trace.exclude.*`), edit `config.jsonc`. The runtime command `config-set` refuses lists and groups (such as `read` or `write.targets`) and leaves the file unchanged. It also refuses, and changes nothing, when `config.jsonc` exists but cannot be read, is not valid JSON (comments are allowed, trailing commas are not) or is not a JSON object, or when `read`, `write` or `write.targets` is not an object, a rule list is not a list of at most 100 strings of 1 to 256 characters, `trace` holds anything but `names` (`true` or `false`) and `exclude` with the lists `agents`, `projects` and `sessions`, one of those lists has more than 200 entries or an entry that could never match (`agents`: any non-blank name or ID; `projects`: a full folder path starting with `/` or `~/`, without `*`; `sessions`: a session ID or its first 8 or more characters, hex digits and hyphens only), one of the `true`/`false` settings under `read` or `write.targets` is something else, or `read.transcripts` is not `full`, `redacted` or `off`; fix the file first. Rollback still works with such a file, within the built-in limits. `config-set` also refuses a key that is not a setting and a value it would otherwise replace, such as `warmupSessions=999` or `read.transcripts=Off`. Both commands rewrite the whole file: comments go, and so do keys metamorph cannot keep, which are named in a warning, as are known keys whose unusable value goes back to the default. Two saves at the same moment are not coordinated: the later one can undo the earlier.
- `config-write <json>` replaces the whole file. It keeps the exclusion lists and `trace.names` that the payload leaves out, from the data folder's config or else the plugin's. If that config can't be read, it refuses unless the payload has all three lists; without `trace.names` in the payload, names then stay off. Without a config in the data folder, `config-set` starts from the plugin's. `config-write` also refuses, and writes nothing, when the payload is not a JSON object, or a group, rule list, exclusion list, `true`/`false` setting under `read` or `write.targets`, or `read.transcripts` is malformed in it. Other invalid values, such as `warmupSessions: 999`, are still clamped or replaced by the default.

The file is `config.jsonc` in the data folder. It may contain comments when you write it by hand; saving through metamorph removes them. It may be a symlink for reading, but `config-set` and `config-write` refuse to save while it is one: edit the file it points to, or replace the link with a regular file. Changes take effect on the next command.

## Settings

| Setting | Values | Default | Controls |
|---------|--------|---------|----------|
| `mode` | `suggest` only | `suggest` | Nothing. It cannot be changed, and metamorph makes no edits of its own |
| `read.transcripts` | `full`, `redacted`, `off` | `redacted` | Transcript privacy |
| `read.denyGlobs` | up to 100 globs of up to 256 characters | `projects/**/secrets*`, `**/*.env*`, `**/.env`, `**/credentials*` | Withheld files. A pattern starting `/` is an absolute path, `~/` is below your home folder, any other is relative to `~/.claude` ([details](privacy-model.md#deny-read-globs)). The trace shows no file name or content, so here it only keeps names from being read from them |
| `trace.exclude.agents`, `.projects`, `.sessions` | up to 200 entries each, in the forms given above | empty | Agent types or logged IDs, project folders, and session IDs (8 or more characters) to hide. See below |
| `trace.names` | `true`, `false` | `true` | Show the names of your own agents and skills, taken from their file names |
| `write.targets.agents` | `true`, `false` | `true` | Allow undo to restore agents |
| `write.targets.skills` | `true`, `false` | `true` | Allow undo to restore skills |
| `write.targets.claudeMd` | `false`, `global`, `local`, `both`, `true` | `false` | Nothing. Kept so a version 1 file still loads and saves; metamorph never edits CLAUDE.md |
| `write.allow` | path globs, relative to `~/.claude` | `agents/*`, `skills/*/SKILL.md` | Agent and skill files that undo may restore |
| `write.deny` | path globs | `[]` | Files that undo never restores, as paths under `~/.claude` |

**`trace.exclude.agents`** takes an agent **type** (`reviewer`, `plugin:reviewer`, or the part after `:`) or a **logged ID**: the `<id>` of its log file `agent-<id>.jsonl`, with or without `agent-`. Excluding `plugin:reviewer` also hides an agent logged as just `reviewer`, because it may be that one. It does **not** take the numbers on screen (`custom agent 2`) or the `agent-N` in the page's data. While any agent is excluded, agents of unknown type, agents whose parent can't be found and agents that an excluded agent started are excluded too.

**`trace.exclude.projects`** excludes a session when **any** folder it ran in is one of these, or below one, not only the first. While any project is excluded, a session with a folder that is unknown, or gone and not in a repo that still exists, is excluded too. The folders stand in the log, so it is read up to the first excluded one. **`trace.exclude.sessions`** needs no reading, and counts for every name of the log: its own, and those that links in `projects/` give it ([which links](privacy-model.md#your-rules)).

Other keys from version 1 (`warmupSessions`, `flagThreshold`, `maxSuggestionsPerRun`, the rest of `read`, `style`, `trackers`, `improve`) still load, so an old file keeps working. Nothing uses them now.

## Data files

The data folder is `CLAUDE_PLUGIN_DATA`, for an installed Claude Code plugin typically `~/.claude/plugins/data/metamorph-metamorph/`. In a git clone with no such variable set, it is the clone itself. How it is chosen and filled: [plugin-runtime.md](plugin-runtime.md#data-persistence-across-updates).

| Path | Purpose |
|------|---------|
| `config.jsonc` | Settings |
| `data/analysis.json`, `data/patch-*.json`, `suggestions/` | Left by version 1. Nothing reads them; you can delete them |
| `data/hook-errors.log` | Error log |
| `data/limits/<session-id>.json` | The deny and ask rules about files, and the added folders, of a session that the `/metamorph` pane showed. One per session, mode 0600, never cleaned up |
| `backups/` | Pre-edit file copies and `manifest.json` |

New files and folders here are for your account only (mode 0600 and 0700). Of what older versions left, only `data/hook-errors.log` is changed to that, when it is next written; for the rest use `chmod -R go= <data folder>`.

`dist/chip/session.js` writes the files in `data/limits/` (through `saveLiveRules` in `dist/trace/limits.js`). They let New terminal and `trace` follow rules that only the running session knows. You can delete them, but then rules set on the command line, and folders added during a session, are no longer known for that session: New terminal and `trace` may then show what they hid. Where your organization sets rules in a way metamorph can't read, such a session is hidden again. An open pane writes the file of its session again.

metamorph makes no new edits to your agent, skill, CLAUDE.md, settings or hook files. Rollback only puts back an agent, skill or CLAUDE.md file that version 1 changed, where `write` allows it.

## Commands

The `/metamorph` pane is the only slash command and calls none of these. Run them as `node <plugin folder>/dist/index.js <command>` from your project folder, because commands that touch project files use the current folder as the project. Claude Code's own folder is `CLAUDE_CONFIG_DIR` when that is an absolute path, else `~/.claude`.

| Command | Purpose |
|---------|---------|
| `trace <session-id \| path> [<other session>] [--port N]` | Open one Claude Code session in a local page, or two to compare them ([Session Trace](session-trace.md)). Facts only |
| `paths` | Print resolved plugin, data and host roots as JSON |
| `config-set <key> <value>` / `config-write <json>` | Config updates |
| `rollback-list` / `rollback-file <path>` / `rollback-run <runId>` | Backup restore |

### Undo

Run undo from your project folder. `<metamorph folder>` is your clone or the installed plugin folder; without `CLAUDE_PLUGIN_DATA`, a clone looks for backups in its own folder.

If an older build kept its data in its own version folder, [bring it over](plugin-runtime.md#data-left-in-an-older-versions-folder) **before you run these commands**, or your deny rules will not apply.

```bash
export CLAUDE_PLUGIN_DATA=~/.claude/plugins/data/metamorph-metamorph
node <metamorph folder>/dist/index.js rollback-list
node <metamorph folder>/dist/index.js rollback-file <path>
```

Rollback does not overwrite a file that changed since metamorph wrote it: it refuses and names the backup, so you can copy what you want by hand (a save made in the very instant of replacing the file can still be lost). `rollback-list` marks such files `DIVERGED`.

Undo goes one step back per file. metamorph keeps one record and one backup for each file: its next write to that file replaces both and deletes the older backup, so only the version from just before the last write can be restored, and the earlier run ID no longer covers that file. A restore removes the record and the backup.

`rollback-list` exits 1 when the list of backups is damaged or can't be read, and 0 when it is empty. It also exits 1 when it has nothing to show and another backup list is damaged.
