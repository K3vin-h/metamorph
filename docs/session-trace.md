# Session Trace

`trace` shows one **Claude Code session**, finished or still running: every move in order, the input and result of the step you click, a panel of what the agent could see at that step, and a short list of what could be improved. What it reads, withholds and scrubs is described in the [privacy model](privacy-model.md#session-trace).

## Running it

In this development version `trace` shows **facts only**: no text from the log. The page lists the agents with their counts (steps, tool calls, files by number, errors, checks) and the main agent's steps with number, type, time, tool name and whether it failed. Step details, the context view, suggestions, goals, reports, skill names and the timeline are not shown, so the parts of this page about them describe the `main` branch.

In Claude Code, `/metamorph` opens a pane that shows the running session's facts on the chip (the main agent only; `r` reads again, `/metamorph demo` shows made-up data). When it can't show them it says why. Its New terminal button gives a command that shows the same session.

```bash
node dist/index.js trace <session-id | path> [--port N]
```

Give it a session ID, or the path to a `.jsonl` log under `~/.claude/projects` (under `CLAUDE_CONFIG_DIR` instead when that is set to an absolute path). The first 8 or more characters of an ID are enough; if several sessions match, they are listed. It reads the log, starts a server on your machine (port 4870 unless you pass `--port`), and prints:

```text
Trace ready: http://127.0.0.1:4870/#token=<long random code>
From another computer, first run: ssh -L 4870:127.0.0.1:4870 <this-machine>
The link stops working when this command stops. Ctrl+C to stop
```

The token is new on each run. Ctrl+C prints `Server stopped.`

A git clone reads its own `config.jsonc`, unless `CLAUDE_PLUGIN_DATA` points to your data folder.

**From a laptop:** run the printed `ssh` command there, with `<this-machine>` replaced by the name you use to SSH in. Leave it open and open the URL. A reload needs the printed URL again.

## What the page shows

- **Trace**: prompts, notices, replies, tool calls, skill loads, subagent calls, errors, permission denials and context summaries, in log order.
- **Step details**: the selected step's input and result. Use the up and down arrows to move.
- **Session line**: skills used, files opened or edited with file tools, errors and denials. Steps run under a skill carry its name in the list.
- **Chip panel**: what the agent could see: instructions, memory, hooks, files, tool results, conversation, skills, tools, system prompt and unknown, with sizes. Click a box, then an item, to read it. For replies and tool calls this is the request that produced the step; for prompts, errors and the like it is the next request. The panel says which.
- **What to improve**: a closed row above the trace. Open it to see what is always loaded (tool definitions, skill list, instructions, memory, system prompt) and any suggestions, each with its evidence and buttons for the steps behind it.

## Suggestions

There are five. They only suggest: nothing is edited or turned off.

| Suggestion | Shown when |
|------------|------------|
| One tool was denied more than once | Two or more calls of one tool were denied for the same kind of reason |
| One tool kept failing | 5 or more failed calls of one tool |
| The context was summarized | At least one summary; lists the largest blocks before it |
| Tools were sent but never called | Unused tool definitions are 20% or more of the context, over 10 or more requests |
| Skill list is large and mostly unused | The list is 15% or more of the context and 20 or more listed skills were not used |

"Not used" means not by the main agent in this session; another session may need it. A deferred tool definition counts only once it was loaded. No history of other sessions is saved yet, so the list says so.

## Labels and skill marks

The page marks facts with one of three labels:

| Label | Meaning |
|-------|---------|
| logged | Read or measured directly from the session log |
| inferred | Worked out by metamorph, for example by matching text, or by estimating token counts from character counts |
| unknown | The log does not say |

Each skill has three separate marks at the selected step. One does not imply another.

| Mark | Meaning |
|------|---------|
| available | The skill was named in a skill list logged up to this step (yes or unknown) |
| loaded | Its body is in the context the agent could see (yes, no or unknown). A summary can remove it |
| used | Claude Code tagged this step or an earlier one with the skill. **This does not prove the instructions were followed** |

In the Skills box: ● used, ◐ loaded only, ○ used earlier and now gone, ? used and context unknown.

## Following a running session

A running session is followed while the page is open: new steps appear within a few seconds. On the last step the page moves along with the agent; on an earlier one it stays, and a button leads to the new steps. If a refresh fails, the last good version stays (unless the session is now excluded or blocked, or the settings can't be used), the page says why, and it keeps trying. A log that takes over 4 seconds to read twice in a row is no longer followed.

## Privacy

`trace` is an explicit command that shows facts only, also when `read.transcripts` is `full`. It refuses to run under `off`, stores nothing, and does not open a log your permission rules deny or one you exclude. Details: [privacy model](privacy-model.md#session-trace).

## Limits

- It reads Claude Code sessions only, not Cursor or Codex.
- Logs over 200 MB, or with a line over 50 MB, are refused.
- The log format is undocumented. After a Claude Code update, parts of a session may show as unknown.
- Nothing records whether the agent followed a skill, and the context window limit is unknown.
- Secrets can still get through. See [Known limits](security-review.md#known-limits).
