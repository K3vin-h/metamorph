# metamorph

See where your Claude Code agents spent their time and tokens, and what failed.

![The page: agents, one agent, the flame graph by time and by tokens, the timeline playing, and the steps](docs/images/demo.webp)

*A made-up session, the one of `/metamorph demo`.*

- **Follows the running session** in a pane inside Claude Code, on a web page or in a separate terminal (press `n` in the pane).
- **Facts only:** no prompts, replies, command lines, paths or results are shown, at most a program name such as `git`. The names of your own agents and skills are shown unless you turn them off.
- **Local:** no telemetry, no network calls of its own, no model calls, nothing to build.
- **You decide what is read:** exclude projects, sessions or agents. Your Claude Code deny rules are followed.

## Install

In Claude Code:

```text
/plugin marketplace add K3vin-h/metamorph
/plugin install metamorph
```

You need Node.js 18.2 or newer on macOS or Linux, and Claude Code 2.1.337 or newer for the pane.

To update, run `/plugin marketplace update` and `/plugin update metamorph`, then restart Claude Code.

## Use

Type `/metamorph` in Claude Code to open the running session, or `/metamorph demo` for a made-up one.

For the web page, run `trace` from a clone. The `export` line makes it use your saved settings and deny rules. `ls` lists your newest sessions: the ID is the file name without `.jsonl`.

```bash
git clone https://github.com/K3vin-h/metamorph.git && cd metamorph
export CLAUDE_PLUGIN_DATA=~/.claude/plugins/data/metamorph-metamorph
ls -t ~/.claude/projects/*/*.jsonl | head -5
node dist/index.js trace <session-id>
```

Open the `Trace ready:` URL it prints. Over SSH, it also prints the tunnel command for your laptop. If the port is in use, add `--port 4871`.

Give two session IDs to **compare** them side by side.

## Views

**Agents:** a chip with blocks for the agents, sized roughly by work time (a very short one still has a smallest size). Many agents of one type share a block. Open one to see its tools, context, files, skills, errors and checks.

| All agents | One agent |
|---|---|
| ![Eight agents as blocks on a chip, with a list of their work times](docs/images/agents.png) | ![The agent "tester": tools, context, files, skills, errors and checks](docs/images/agent.png) |

**Flame graph:** where the time or the tokens went. Wider means more.

![The flame graph: all agents on top, then each agent, then model and tools](docs/images/flame.png)

**Timeline:** what happened when, and what ran at the same time. **Play** runs through it.

![The timeline: seven agents at work at once, a wait for you, and two failed calls](docs/images/timeline.png)

**Steps:** what one agent did, in order, in plain words.

![The steps of "tester", such as "Edited file 13" and "Ran the tests, failed"](docs/images/steps.png)

## Settings

Settings are in `~/.claude/plugins/data/metamorph-metamorph/config.jsonc`; create the file if it isn't there. To hide projects, sessions or agents, list them under `trace.exclude`. To turn names off, set `trace.names` to `false`. The rest: [configuration](docs/configuration.md).

## Documentation

- [Session trace](docs/session-trace.md): the views, keys, how time is counted, limits
- [Configuration](docs/configuration.md): settings, data files, commands, undo
- [Privacy model](docs/privacy-model.md): what is shown and what is never shown
- [Security review](docs/security-review.md) and [reporting a vulnerability](SECURITY.md)
- [Architecture](docs/architecture.md) and [plugin runtime](docs/plugin-runtime.md)
- [Changelog](CHANGELOG.md)

## Development

`dist/` is the hand-written source and exactly what runs.

```bash
npm test
npm run lint
npm run validate
```

## License

[MIT](LICENSE)
