# metamorph

See where your Claude Code agents spent their time and tokens, and what failed.

Version 2.0.0. It replaces version 1: read [what changed and what is gone](CHANGELOG.md#200) before you update.

You need Node.js 18.2 or newer. There are no dependencies to install and nothing to build. macOS and Linux are supported; Windows is not. It reads Claude Code sessions only. The `/metamorph` pane needs Claude Code 2.1.337 or newer.

## Install

In Claude Code:

```text
/plugin marketplace add K3vin-h/metamorph
/plugin install metamorph
```

To update, also from version 1, run `/plugin marketplace update` and `/plugin update metamorph`, then restart Claude Code. Your settings and backups are kept.

## See what happened in a session

metamorph shows one session, finished or running, in four views:

- **Agents:** a chip with one block for each agent, sized by its work time. Open one to see its tools, context, files, skills, errors and checks.
- **Flame graph:** where the time or the tokens went. Wider means more.
- **Timeline:** what happened when, and what ran at the same time.
- **Steps:** what one agent did, in order, in plain words.

When more than one agent edited the same file, a link under the list of agents shows which ones, as "file 12". Edits made by shell commands aren't seen.

In Claude Code, type `/metamorph` to open it for the running session. `/metamorph demo` shows a made-up session.

For the web page, run `trace` from a clone:

```bash
git clone https://github.com/K3vin-h/metamorph.git && cd metamorph
node dist/index.js trace <session-id | path> [<other session>] [--port N]
```

To find a session ID, list your newest logs. The file name without `.jsonl` is the ID, and its first 8 characters are enough.

```bash
ls -t ~/.claude/projects/*/*.jsonl | head -5
```

**To compare two sessions,** give both. The page then has a fifth view, **Compare**, with agents, time, tokens and errors side by side. It does not say which one is better.

The command starts a server on `127.0.0.1` (port 4870 by default) and prints a `Trace ready:` URL with a token that is new on each run. Open it. Ctrl+C stops the server and the link.

**From a laptop over SSH:** the command also prints `ssh -L 4870:127.0.0.1:4870 <this-machine>`. Run that on the laptop, with your SSH name for the machine, leave it open, and open the URL there.

**Your settings.** A clone reads its own `config.jsonc`. If you have saved settings, point the command at them, or your own rules will not apply:

```bash
CLAUDE_PLUGIN_DATA=~/.claude/plugins/data/metamorph-metamorph node dist/index.js trace <session-id>
```

To try the pane from a clone, turn the installed plugin off (`claude plugin disable metamorph@metamorph`) and start `claude --plugin-dir /path/to/metamorph`. It then may use another data folder, so your saved `config.jsonc` may not reach it; when that folder has no settings, the pane's "i" says so.

## Facts only

The trace shows **no text from your logs**: no prompts, replies, commands, file paths or results. It shows numbers, times, fixed words such as "Ran the tests", program names from a fixed list, and file numbers such as "file 3".

It does show the **names of your own agents and skills**, taken from their file names. When a session's rules can't all be read, for example because its folder was deleted, your agents read "custom agent" and the "i" says why. To turn names off:

```bash
node dist/index.js config-set trace.names false
```

With a clone, put the same `CLAUDE_PLUGIN_DATA=…` in front as above.

**To hide agents, projects or sessions**, list them under `trace.exclude` in `config.jsonc` ([how](docs/configuration.md#settings)). Their logs are not opened; only to tell which project a session belongs to, its log is read up to the folder you excluded. The page still says how many agents are hidden. Your Claude Code deny rules are followed too.

A wait for your permission counts inside the tool's time. Background time isn't counted.

More on the views and how time is counted: [docs/session-trace.md](docs/session-trace.md).

## Kept from version 1

Version 1's slash commands and session hooks are removed.

Your settings and backups in the data folder (`~/.claude/plugins/data/metamorph-metamorph`) are still read. Older builds of version 1 could keep them elsewhere. If yours did, [bring them over](docs/plugin-runtime.md#data-left-in-an-older-versions-folder) **before you run any command below**, or your deny rules will not apply.

You can restore a file version 1 edited, or finish a suggestion it left behind, from a terminal:

```bash
cd <your project>
CLAUDE_PLUGIN_DATA=~/.claude/plugins/data/metamorph-metamorph node <metamorph folder>/dist/index.js rollback-list
CLAUDE_PLUGIN_DATA=~/.claude/plugins/data/metamorph-metamorph node <metamorph folder>/dist/index.js rollback-file <path>
CLAUDE_PLUGIN_DATA=~/.claude/plugins/data/metamorph-metamorph node <metamorph folder>/dist/index.js improve-list
```

Run them from your project folder: that is how metamorph knows which project you mean. `<metamorph folder>` is your clone or the installed plugin folder. Keep `CLAUDE_PLUGIN_DATA=…` in front: without it a clone looks for backups in its own folder.

**Rollback does not overwrite a file that changed since metamorph wrote it**: it refuses and names the backup, so you can copy what you want by hand (a save made in the very instant of replacing the file can still be lost). `rollback-list` marks such files `DIVERGED`. Undo goes one step back per file: metamorph's next write to a file replaces its backup. All commands: [docs/configuration.md](docs/configuration.md#commands).

## Privacy and safety

- **Local scripts.** Everything runs on your machine, with no telemetry and no network calls of its own. No model is called.
- **Facts only.** No log text reaches the page, the pane or the terminal ([what does](docs/privacy-model.md#what-leaves-the-process)).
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

The plugin module (`hooks/register.tsx`) is checked by hand with `claude plugin validate .` and `claude plugin test .`, because the CI machines have no Claude Code.

## Documentation

- [Session Trace](docs/session-trace.md): the four views, keys, how time is counted, limits
- [Configuration](docs/configuration.md): settings, data files, commands
- [Architecture](docs/architecture.md): structure and data flow
- [Privacy model](docs/privacy-model.md): what is shown and what is never shown
- [Plugin runtime](docs/plugin-runtime.md): packaging and data persistence
- [Security review](docs/security-review.md): threat model and controls
- [Proposal contract](docs/proposal-contract.md): the patch format

## License

[MIT](LICENSE). Source: [github.com/K3vin-h/metamorph](https://github.com/K3vin-h/metamorph).
