# metamorph

See what your Claude Code agents did, understand it, then improve them.

**Version 2 is in development and not published yet.** Version 1 stays on `main`.

You need Node.js 18 or newer. There are no dependencies to install and nothing to build. macOS and Linux are supported; Windows is not. It reads Claude Code sessions only. The `/metamorph` pane needs Claude Code 2.1.337 or newer.

## See what happened in a session

**In this development version `trace` shows facts only: counts, times, tool names from a fixed list, and file and agent numbers. No text from the log is shown.** The rest of this section describes the full page, which the `main` branch has.

Version 2 is not published yet, so this `git clone` will not work until it is. Then clone the branch and run `trace` from that folder:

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

- Each agent of a session in the `/metamorph` pane (today it shows the main agent only).
- Explanations of what was built and why.
- Improvements for your agents, backed by what their runs show, that you approve or reject.

None of these work yet. Today `/metamorph` opens a pane beside your chat with the running session's facts only (counts and times, no text from the log); `/metamorph demo` shows made-up data. Version 1's commands and session hooks are removed.

The plugin module (`hooks/register.tsx`) is checked by hand with `claude plugin validate .` and `claude plugin test .`, because the CI machines have no Claude Code.

## Kept from version 1

Your settings and backups in the data folder (`~/.claude/plugins/data/metamorph-metamorph`) are still read. Older builds of version 1 could keep them elsewhere. If yours did, [bring them over](docs/plugin-runtime.md#data-left-in-an-older-versions-folder) **before you run any command below**, or your deny rules will not apply.

You can restore a file version 1 edited, or finish a suggestion it left behind, from a terminal:

```bash
cd <your project>
CLAUDE_PLUGIN_DATA=~/.claude/plugins/data/metamorph-metamorph node <metamorph folder>/dist/index.js rollback-list
CLAUDE_PLUGIN_DATA=~/.claude/plugins/data/metamorph-metamorph node <metamorph folder>/dist/index.js rollback-file <path>
CLAUDE_PLUGIN_DATA=~/.claude/plugins/data/metamorph-metamorph node <metamorph folder>/dist/index.js improve-list
```

Run them from your project folder: that is how metamorph knows which project you mean. `<metamorph folder>` is your clone or the installed plugin folder. Keep `CLAUDE_PLUGIN_DATA=…` in front: without it a clone looks for backups in its own folder.

**Rollback does not overwrite a file that changed since metamorph wrote it**: it refuses and names the backup, so you can copy what you want by hand (a save made in the very instant of replacing the file can still be lost). `rollback-list` marks such files `DIVERGED`. All commands: [docs/configuration.md](docs/configuration.md#commands).

## Privacy and safety

- **Local scripts.** Everything runs on your machine, with no telemetry and no network calls of its own. No model is called.
- **Hiding secrets is best effort.** Some can get through onto the trace page. Your deny list (`read.denyGlobs` in `config.jsonc`) hides matching files, but not always: some commands (`cat .*`) and copies of a file slip through, and a session log can quote a file elsewhere.
- **Nothing is edited without your approval.**

Details: [privacy model](docs/privacy-model.md), [security review and known limits](docs/security-review.md), [reporting a vulnerability](SECURITY.md).

## Troubleshooting

The first two messages come from `trace`.

| Problem | What to do |
|---------|------------|
| `Port 4870 is in use` | Add `--port 4871` |
| `Transcript reading is off` | Set `read.transcripts` to `redacted` in the file named in the message |
| A command failed and you closed the terminal | Some errors are also in `data/hook-errors.log` in the [data folder](docs/configuration.md#data-files). `trace` writes none |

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
- [Privacy model](docs/privacy-model.md): what is shown, hidden and withheld
- [Plugin runtime](docs/plugin-runtime.md): packaging and data persistence
- [Security review](docs/security-review.md): threat model and controls
- [Proposal contract](docs/proposal-contract.md): the patch format

## License

[MIT](LICENSE). Source: [github.com/K3vin-h/metamorph](https://github.com/K3vin-h/metamorph).
