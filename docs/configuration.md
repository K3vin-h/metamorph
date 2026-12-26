# Configuration

Settings, data files and commands.

## Changing settings

The file is `config.jsonc` in the data folder. Edit it, or from a shell:

```bash
node dist/index.js config-set read.transcripts off
node dist/index.js config-set write.targets.skills false
```

- For a list (`read.denyGlobs`, `write.allow`, `write.deny`, `trace.exclude.*`), edit `config.jsonc`. The runtime command `config-set` refuses lists and groups (such as `read` or `write.targets`) and leaves the file unchanged. It also refuses, and changes nothing, when `config.jsonc` exists but cannot be read, is not valid JSON (comments are allowed, trailing commas are not) or is not a JSON object, or when `read`, `write` or `write.targets` is not an object, a rule list is not a list of at most 100 strings of 1 to 256 characters, `trace` holds anything but `exclude` with the lists `agents`, `projects` and `sessions`, one of those lists has more than 200 entries or an entry that could never match (`agents`: any non-blank name or ID; `projects`: a full folder path starting with `/` or `~/`, without `*`; `sessions`: a session ID or its first 8 or more characters, hex digits and hyphens only), one of the `true`/`false` settings under `read` or `write.targets` is something else, or `read.transcripts` is not `full`, `redacted` or `off`; fix the file first. `improve-review` and `improve-approve` refuse such a file too (a linked one is fine for them); rollback still works with it, within the built-in limits. `config-set` also refuses a key that is not a setting and a value it would otherwise replace, such as `warmupSessions=999` or `read.transcripts=Off`.
- `config-write <json>` replaces the whole file. It keeps the exclusion lists the payload leaves out, from the data folder's config or else the plugin's. If that config can't be read, it refuses unless the payload has all three lists. Without a config in the data folder, `config-set` starts from the plugin's. `config-write` also refuses, and writes nothing, when the payload is not a JSON object, or a group, rule list, exclusion list, `true`/`false` setting under `read` or `write.targets`, or `read.transcripts` is malformed in it. Other invalid values, such as `warmupSessions: 999`, are still clamped or replaced by the default.

The file is `config.jsonc` in the data folder. It may contain comments when you write it by hand; saving through metamorph removes them. It may be a symlink for reading, but `config-set` and `config-write` refuse to save while it is one: edit the file it points to, or replace the link with a regular file. Changes take effect on the next command.

## Settings

| Setting | Values | Default | Controls |
|---------|--------|---------|----------|
| `mode` | `suggest` only | Cannot auto-apply | Metamorph only suggests |
| `read.transcripts` | `full`, `redacted`, `off` | `redacted` | Transcript privacy |
| `read.denyGlobs` | up to 100 globs of up to 256 characters | `projects/**/secrets*`, `**/*.env*`, `**/.env`, `**/credentials*` | Files withheld by `trace`. A pattern starting `/` is an absolute path, `~/` is below your home folder, any other is relative to `~/.claude` ([details](privacy-model.md#deny-read-globs)) |
| `trace.exclude.agents`, `.projects`, `.sessions` | up to 200 entries each, in the forms given above | empty | Agent types or IDs, project folders, and session IDs (8 or more characters) to hide. Agent IDs are the ones in the logs: the names `trace` shows, `agent 1`, `agent 2` and so on, are not agent IDs (an ID holds no space) and match nothing here, so name the type instead. `trace` applies these and Claude Code's `Read` rules |
| `write.targets.agents` | `true`, `false` | `true` | Allow edits to agents |
| `write.targets.skills` | `true`, `false` | `true` | Allow edits to skills |
| `write.targets.claudeMd` | `false`, `global`, `local`, `both`, `true` | `false` | Nothing. Kept so a version 1 file still loads and saves; metamorph never edits CLAUDE.md |
| `write.allow` | path globs, relative to `~/.claude` | `agents/*`, `skills/*/SKILL.md` | Paths that agent and skill edits are limited to |
| `write.deny` | path globs | `[]` | Paths under `~/.claude` that are never edited, or restored by rollback |

Other keys from version 1 (`warmupSessions`, `flagThreshold`, `maxSuggestionsPerRun`, the rest of `read`, `style`, `trackers`, `improve`) still load, so an old file keeps working. Nothing uses them now.

## Data files

The data folder is `CLAUDE_PLUGIN_DATA`, for an installed Claude Code plugin typically `~/.claude/plugins/data/metamorph-metamorph/`. In a git clone with no such variable set, it is the clone itself. How it is chosen and filled: [plugin-runtime.md](plugin-runtime.md#data-persistence-across-updates).

| Path | Purpose |
|------|---------|
| `config.jsonc` | Settings |
| `data/analysis.json` | Written by version 1; `improve-review` and `improve-approve` find a suggestion's target in it |
| `data/hook-errors.log` | Error log |
| `data/patch-*.json` | Model-written patches |
| `suggestions/` | Pending records and reviewed diffs |
| `backups/` | Pre-edit file copies and `manifest.json` |

metamorph writes to agent (`.md`) and skill (`SKILL.md`) files only, after approval and only where settings allow. It never edits CLAUDE.md, settings or hook files, whatever the settings say. The one exception is rollback, which puts back a CLAUDE.md that version 1 changed.

## Commands

No slash command calls these yet. Run them as `node <plugin folder>/dist/index.js <command>` from your project folder, because commands that touch project files use the current folder as the project. Claude Code's own folder is `CLAUDE_CONFIG_DIR` when that is an absolute path, else `~/.claude`.

| Command | Purpose |
|---------|---------|
| `trace <session-id \| path> [--port N]` | Open one Claude Code session in a local page ([Session Trace](session-trace.md)). Facts only in this version |
| `paths` | Print resolved plugin, data and host roots as JSON |
| `improve-review <id>` | Apply the patch in memory, build and store the diff |
| `improve-approve <id>` / `improve-reject <id>` / `improve-list` | Suggestion lifecycle, one suggestion at a time |
| `config-set <key> <value>` / `config-write <json>` | Config updates |
| `rollback-list` / `rollback-file <path>` / `rollback-run <runId>` | Backup restore |
