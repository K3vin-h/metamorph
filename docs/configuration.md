# Configuration

Settings, data files and the commands behind the slash commands.

## Changing settings

- `/metamorph-setup` runs the wizard. It covers read scope, transcript privacy, write targets, warm-up, flag threshold and deny-read globs. `--reset` restores defaults first.
- `/metamorph-config show` prints the settings, and `/metamorph-config set key=value` changes one:

```text
/metamorph-config set warmupSessions=3
/metamorph-config set flagThreshold=50
/metamorph-config set read.transcripts=full
/metamorph-config set read.mistakeTracking=false
/metamorph-config set write.targets.claudeMd=true
```

- `write.targets.claudeMd=true` allows both global and project CLAUDE.md. For only one, write `"global"` or `"local"` in `config.jsonc`.
- For a list (`read.denyGlobs`, `write.allow`, `write.deny`), edit `config.jsonc`. The wizard can also change `read.denyGlobs`. The runtime command `config-set` refuses lists and groups (such as `read` or `write.targets`) and leaves the file unchanged. It also refuses, and changes nothing, when `config.jsonc` exists but cannot be read, is not valid JSON (comments are allowed, trailing commas are not) or is not a JSON object, or when `read`, `write` or `write.targets` is not an object, a rule list is not a list of at most 100 strings of 1 to 256 characters, one of the `true`/`false` settings under `read` or `write.targets` is something else, or `read.transcripts` is not `full`, `redacted` or `off`; fix the file first. `config-set` also refuses a key that is not a setting and a value it would otherwise replace, such as `warmupSessions=999` or `read.transcripts=Off`.
- `config-write <json>` replaces the whole file, even a broken one, which is how `--reset` repairs it. It refuses, and writes nothing, when the payload is not a JSON object, or a group, rule list, `true`/`false` setting under `read` or `write.targets`, or `read.transcripts` is malformed in it. Other invalid values, such as `warmupSessions: 999`, are still clamped or replaced by the default.

The file is `config.jsonc` in the data folder. It may contain comments when you write it by hand; saving through metamorph removes them. It may be a symlink for reading, but `config-set`, `config-write` and the wizard refuse to save while it is one: edit the file it points to, or replace the link with a regular file. Changes take effect on the next hook run.

## Settings

| Setting | Values | Default | Controls |
|---------|--------|---------|----------|
| `mode` | `suggest` only | Cannot auto-apply | Metamorph only suggests |
| `warmupSessions` | 1-50 | 5 | Sessions before the report shows `ready` |
| `flagThreshold` | 0-100 | 40 | Score below which a used target is `underused` |
| `maxSuggestionsPerRun` | 1-20 | 3 | Targets per `/metamorph` run |
| `read.scope` | `global`, `project`, `both` | `both` | Which config is read: global, project or both |
| `read.transcripts` | `full`, `redacted`, `off` | `redacted` | Transcript privacy |
| `read.mistakeTracking` | `true`, `false` | `true` | Keep short mistake and correction events |
| `read.denyGlobs` | up to 100 globs of up to 256 characters | `projects/**/secrets*`, `**/*.env*`, `**/.env`, `**/credentials*` | Files left out of scans and scores, and withheld by `trace`. A pattern starting `/` is an absolute path, `~/` is below your home folder, any other is relative to `~/.claude` ([details](privacy-model.md#deny-read-globs)). Not checked when you improve a CLAUDE.md file |
| `read.trackCursor` | `true`, `false` | `true` | Include Cursor sessions |
| `read.trackCodex` | `true`, `false` | `true` | Include Codex sessions |
| `read.cursorRoot`, `read.codexRoot` | a folder inside your home | `~/.cursor`, `~/.codex` | Cursor and Codex folders |
| `improve.skipNeverInvoked` | `true`, `false` | `true` | Leave unused targets out of recommendations |
| `improve.minScore` | 0-100 | 30 | Lowest score recommended |
| `improve.minInvocations` | 0-100 | 1 | Fewest uses recommended |
| `write.targets.agents` | `true`, `false` | `true` | Allow edits to agents |
| `write.targets.skills` | `true`, `false` | `true` | Allow edits to skills |
| `write.targets.claudeMd` | `false`, `global`, `local`, `both` (`true` means `both`) | `false` | Allow edits to CLAUDE.md |
| `write.allow` | path globs, relative to `~/.claude` | `agents/*`, `skills/*/SKILL.md` | Paths that agent and skill edits are limited to. Does not apply to CLAUDE.md |
| `write.deny` | path globs | `[]` | Paths under `~/.claude` that are never edited. Does not cover a project's CLAUDE.md |

## Data files

The data folder is `CLAUDE_PLUGIN_DATA`, for an installed Claude Code plugin typically `~/.claude/plugins/data/metamorph-metamorph/`. In a git clone with no such variable set, it is the clone itself. How it is chosen and migrated: [plugin-runtime.md](plugin-runtime.md#data-persistence-across-updates).

| Path | Purpose |
|------|---------|
| `config.jsonc` | Settings |
| `report.md` | Text report |
| `data/analysis.json` | Scores and flags |
| `data/profile.json` | Session cache |
| `data/feedback.log` | User feedback entries (last 200) |
| `data/hook-errors.log` | Error log |
| `data/style-profile.json` | Style patterns for suggested edits |
| `data/mistake-feedback.jsonl` | Mistake and rejection events |
| `data/improve-context-*.json`, `data/patch-*.json` | Prepared context and model-written patches |
| `suggestions/` | Pending records and reviewed diffs |
| `backups/` | Pre-edit file copies and `manifest.json` |

metamorph reads configured agent, skill, CLAUDE.md and transcript paths. It writes to agent, skill and CLAUDE.md paths only after approval and only where settings allow.

## Runtime commands

The slash commands call these. From a shell:

```bash
node "${CLAUDE_PLUGIN_ROOT:-${PLUGIN_ROOT:-${CURSOR_PLUGIN_ROOT:-$CODEX_PLUGIN_ROOT}}}/dist/index.js" <command>
```

Outside a plugin host those variables are unset. Run `node <plugin folder>/dist/index.js <command>` from your project folder, because commands that touch project files use the current folder as the project.

| Command | Purpose |
|---------|---------|
| `session-start` / `session-end` | Run hooks manually |
| `trace <session-id \| path> [--port N]` | Open one Claude Code session in a local page ([Session Trace](session-trace.md)) |
| `report-refresh` / `report-print` | Regenerate or print `report.md` |
| `improve-stats` / `improve-targets` / `improve-targets-actionable` / `improve-status` | Improve-flow output |
| `paths` | Print resolved plugin, data and host roots as JSON |
| `prepare-improve-batch [--force] <ids...>` | Build context files for selected targets; `--force` includes skipped ones |
| `prepare-improve <id> [runId]` | Prepare one target |
| `improve-review <id>` | Apply the patch in memory, build and store the diff |
| `improve-approve <id>` / `improve-reject <id>` / `improve-list` | Suggestion lifecycle, one suggestion at a time |
| `config-set <key> <value>` / `config-write <json>` | Config updates |
| `feedback-add <text>` / `feedback-list` / `feedback-clear` | Feedback log |
| `rollback-list` / `rollback-file <path>` / `rollback-run <runId>` | Backup restore |
| `setup-cursor` / `setup-codex` | Link the plugin into Cursor or Codex |

The patch-writing subagent is `agents/metamorph-diff.md`.
