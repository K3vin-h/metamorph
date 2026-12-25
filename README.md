# metamorph

metamorph does two things for people who use coding assistants. **Session Trace** shows what an agent did in one Claude Code session, and what it could see at each step. The **improver** finds agents, skills and CLAUDE.md files that are unused or out of date, and proposes small diffs that you approve or reject.

Version 1.2.8.

## Quick start

You need Node.js 18 or newer. There are no dependencies to install and nothing to build. macOS and Linux are supported; Windows is not.

In Claude Code:

```text
/plugin marketplace add K3vin-h/metamorph
/plugin install metamorph
/metamorph-setup
```

Work as usual for a few sessions, then run `/metamorph-report` and `/metamorph`. To update later, run `/plugin marketplace update` and `/plugin update metamorph`; settings and data are kept.

**Cursor:** `git clone https://github.com/K3vin-h/metamorph.git ~/.cursor/plugins/local/metamorph`, then run **Developer: Reload Window**. From Claude Code, `/metamorph-setup` can link the plugin there for you.

**Codex:** `codex plugin marketplace add K3vin-h/metamorph` (or give the path of a local checkout), restart Codex, and enable **metamorph** in the plugin picker.

## See what happened in a session

The installed plugin lives in `~/.claude/plugins/cache/metamorph/metamorph/<version>/`. From that folder:

```bash
node dist/index.js trace <session-id | path> [--port N]
```

To find a session ID, list your newest logs. The file name without `.jsonl` is the ID, and its first 8 characters are enough.

```bash
ls -t ~/.claude/projects/*/*.jsonl | head -5
```

The command starts a server on `127.0.0.1` (port 4870 by default) and prints a `Trace ready:` URL with a token that is new on each run. Open it. Ctrl+C stops the server and the link.

The page lists every step in order (prompts, replies, tool calls, errors, denials, summaries), shows the input and result of the step you select, shows what was in the agent's context at that step, and suggests what could be improved. A running session is followed live.

**From a laptop over SSH:** the command also prints `ssh -L 4870:127.0.0.1:4870 <this-machine>`. Run that on the laptop, with your SSH name for the machine, leave it open, and open the URL there.

**The page shows full session content**, including prompts, file contents and command output, even when transcript privacy is `redacted`. Anyone with the URL can read it while the server runs.

**From a git clone,** no install is needed. A clone uses its own `config.jsonc`, so point it at your saved settings if you have any, or your own deny rules will not apply:

```bash
git clone https://github.com/K3vin-h/metamorph.git && cd metamorph
CLAUDE_PLUGIN_DATA=~/.claude/plugins/data/metamorph-metamorph node dist/index.js trace <session-id>
```

To try the whole plugin from a clone, start Claude Code with `claude --plugin-dir /path/to/metamorph`.

More on the page, its labels and its limits: [docs/session-trace.md](docs/session-trace.md).

## Improve your agents and skills

1. **Set up.** `/metamorph-setup` chooses what is read, what may be edited and how transcripts are stored. The defaults work: transcripts `redacted`, agent and skill edits on, CLAUDE.md edits off.
2. **Collect.** Hooks run at session start and end. They score each target and write `report.md`, using no model tokens. The report shows `warm-up 2/5` until 5 sessions are in, then `ready`. Warm-up does not block any command.
3. **Read the report.** `/metamorph-report` shows a score from 0 to 100 and a flag for each agent and skill. See [docs/scoring-model.md](docs/scoring-model.md).
4. **Improve.** `/metamorph` asks which targets to work on, has the model draft a patch for each, and shows you the diffs. This is the step where the model reads your files.
5. **Approve or reject** each diff. Approval is refused if the file or the patch changed since you reviewed it. The original is backed up first.
6. **Roll back** with `/metamorph-rollback --list` and `--file <path>`. Only the version from just before metamorph's last edit is kept. **Rollback does not overwrite edits you made since**: it refuses, keeps the file and the backup, and prints the backup path so you can copy what you want by hand. `--list` marks such files `DIVERGED`.

## Commands

| Command | What it does |
|---------|--------------|
| `/metamorph` | Pick targets, review diffs, approve |
| `/metamorph --status` | Warm-up progress and top flags |
| `/metamorph --target <id>` | Improve one target (an agent or skill name, or `global` / `local` for CLAUDE.md) |
| `/metamorph-report` | Refresh and show the report |
| `/metamorph-setup [--reset]` | Setup wizard; `--reset` restores defaults first |
| `/metamorph-config show` / `set key=value` | Show or change one setting |
| `/metamorph-improve --list` | Pending suggestions |
| `/metamorph-improve --approve <id>` / `--reject <id>` | Apply or discard one suggestion |
| `/metamorph-rollback --list` / `--file <path>` / `--run <runId>` | List backups, restore one file or one run |
| `/metamorph-feedback "text"` / `--list` / `--clear` | Notes that shape later suggestions (500 characters each) |

In Codex, only `/metamorph` and the session hooks are provided. Settings: [docs/configuration.md](docs/configuration.md).

## Privacy and safety

- **Local scripts.** The hooks and scripts run on your machine, with no telemetry and no network calls of their own.
- **What your model sees.** A short status line at session start, and the output of any metamorph slash command. `/metamorph` also gives it a scrubbed, shortened view of each target, your feedback and, in `full` mode, mistake notes. To write an edit, the model reads the original file, unscrubbed.
- **Nothing is edited without your approval.** Improve writes only agents and skills under `~/.claude`, and CLAUDE.md files (global or project) when you enable that. Cursor and Codex targets are reported, never edited.
- **Transcript privacy** (`read.transcripts`): `redacted` (default) stores metadata only, `full` stores scrubbed tool inputs, `off` records no tool events and disables `trace`.
- **Scrubbing is best effort.** Some secrets can get through, both into stored data and onto the trace page. `read.denyGlobs` keeps matching files out of scans and scores, and `trace` withholds content tied to them, but a session log can still quote them elsewhere. It is not checked when you improve a CLAUDE.md file.

Details: [privacy model](docs/privacy-model.md), [security review and known limits](docs/security-review.md), [reporting a vulnerability](SECURITY.md).

## Troubleshooting

| Problem | What to do |
|---------|------------|
| No data in the report | Finish at least one session, then run `/metamorph-report` |
| A command fails with no message, or hooks misbehave | Read `data/hook-errors.log` in the [data folder](docs/configuration.md#data-files) |
| `Port 4870 is in use` | Add `--port 4871` |
| `Transcript reading is off` | Set `read.transcripts` to `redacted` in the file named in the message |
| Approval refused | The original file is unchanged. Run `/metamorph` again for a fresh diff |
| Rollback finds no backup | Use the exact path shown by `/metamorph-rollback --list` |
| Scores look unreliable | Collect more sessions |

## Development

`dist/` is the hand-written source and exactly what runs. There is no TypeScript source and no build step.

```bash
npm test           # node --test
npm run lint       # syntax check
npm run validate   # plugin manifest check
```

## Documentation

- [Session Trace](docs/session-trace.md): the page, labels, suggestions, limits
- [Configuration](docs/configuration.md): settings, data files, runtime commands
- [Architecture](docs/architecture.md): structure and data flow
- [Scoring model](docs/scoring-model.md): scores and flags
- [Privacy model](docs/privacy-model.md): read modes, scrubbing, deny globs
- [Plugin runtime](docs/plugin-runtime.md): packaging, hooks, data persistence
- [Security review](docs/security-review.md): threat model and controls
- [Proposal contract](docs/proposal-contract.md): the patch format

## License

[MIT](LICENSE). Source: [github.com/K3vin-h/metamorph](https://github.com/K3vin-h/metamorph).
