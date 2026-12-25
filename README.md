# metamorph

See what your Claude Code agents did, understand it, then improve them.

**Version 2 is in development on this branch.** Version 1 stays on `main`.

You need Node.js 18 or newer. There are no dependencies to install and nothing to build. macOS and Linux are supported; Windows is not. It reads Claude Code sessions only. The `/metamorph` pane needs Claude Code 2.1.337 or newer.

## See what happened in a session

**Session trace is switched off in this development version until the text filter has passed its tests; the `main` branch still has it.** The rest of this section describes it for when it is on again.

Clone this branch and run it from that folder:

```bash
git clone -b v2 https://github.com/K3vin-h/metamorph.git && cd metamorph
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

**Your deny rules.** A clone reads its own `config.jsonc`. If you have saved settings from version 1, point the command at them, or your own deny rules will not apply:

```bash
CLAUDE_PLUGIN_DATA=~/.claude/plugins/data/metamorph-metamorph node dist/index.js trace <session-id>
```

More on the page, its labels and its limits: [docs/session-trace.md](docs/session-trace.md).

## What is coming

- A `/metamorph` pane beside your chat, with each agent of a session in it.
- Explanations of what was built and why.
- Improvements for your agents, backed by what their runs show, that you approve or reject.

None of these work yet. `/metamorph` opens a prototype pane filled with made-up data, and version 1's commands and session hooks are removed.

The mod is checked by hand with `claude plugin validate .` and `claude plugin test .`, because the CI machines have no Claude Code.

## Kept from version 1

Your settings and backups are still read. You can restore a file version 1 edited, or finish a suggestion it left behind, from a terminal:

```bash
cd <your project>
node <metamorph folder>/dist/index.js rollback-list
node <metamorph folder>/dist/index.js rollback-file <path>
node <metamorph folder>/dist/index.js improve-list
```

Run them from your project folder: that is how metamorph knows which project you mean. Give the full path to `dist/index.js` in the plugin folder; `improve-list` prints its own commands that way.

From a clone, set `CLAUDE_PLUGIN_DATA` as above. **Rollback does not overwrite a file that changed since metamorph wrote it**: it refuses and names the backup, so you can copy what you want by hand (a save made in the very instant of replacing the file can still be lost). `rollback-list` marks such files `DIVERGED`. All commands: [docs/configuration.md](docs/configuration.md#commands).

## Privacy and safety

- **Local scripts.** Everything runs on your machine, with no telemetry and no network calls of its own. No model is called.
- **Scrubbing is best effort.** Some secrets can get through onto the trace page. `read.denyGlobs` keeps matching files off the page, but a session log can still quote them elsewhere.
- **Nothing is edited without your approval.**

Details: [privacy model](docs/privacy-model.md), [security review and known limits](docs/security-review.md), [reporting a vulnerability](SECURITY.md).

## Troubleshooting

| Problem | What to do |
|---------|------------|
| `Port 4870 is in use` | Add `--port 4871` |
| `Transcript reading is off` | Set `read.transcripts` to `redacted` in the file named in the message |
| A command fails with no message | Read `data/hook-errors.log` in the [data folder](docs/configuration.md#data-files) |

## Development

`dist/` is the hand-written source and exactly what runs. There is no TypeScript source and no build step.

```bash
npm test           # node --test
npm run lint       # syntax check
npm run validate   # plugin manifest check
```

## Documentation

- [Session Trace](docs/session-trace.md): the page, labels, suggestions, limits
- [Configuration](docs/configuration.md): settings, data files, commands
- [Architecture](docs/architecture.md): structure and data flow
- [Privacy model](docs/privacy-model.md): what is shown, scrubbed and withheld
- [Plugin runtime](docs/plugin-runtime.md): packaging and data persistence
- [Security review](docs/security-review.md): threat model and controls
- [Proposal contract](docs/proposal-contract.md): the patch format

## License

[MIT](LICENSE). Source: [github.com/K3vin-h/metamorph](https://github.com/K3vin-h/metamorph).
