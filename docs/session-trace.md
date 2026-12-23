# Session Trace

`trace` shows one **Claude Code session**, finished or still running: every move in order, the input and result of the step you click, a panel of what the agent could see at that step, and a short list of what could be improved. What it reads, withholds and scrubs is described in the [privacy model](privacy-model.md#session-trace).

## Running it

```bash
node dist/index.js trace <session-id | path> [--port N]
```

Give it a session ID, or the path to a `.jsonl` log under `~/.claude/projects` (`CLAUDE_CONFIG_DIR` is not followed). The first 8 or more characters of an ID are enough; if several sessions match, they are listed. It reads the log, starts a server on your machine (port 4870 unless you pass `--port`), and prints:

```text
Trace ready: http://127.0.0.1:4870/#token=<long random code>
From another computer, first run: ssh -L 4870:127.0.0.1:4870 <this-machine>
The link stops working when this command stops. Ctrl+C to stop
```

The token is new on each run. Ctrl+C prints `Server stopped.`

Run it from the installed plugin folder (`~/.claude/plugins/cache/metamorph/metamorph/<version>/`) so that it reads your saved settings. Run from a copy elsewhere, such as a git clone, it reads that folder's `config.jsonc` instead, unless `CLAUDE_PLUGIN_DATA` points to your data folder.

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

"Not used" means not by the main agent in this session; another session may need it. A deferred tool definition counts only once it was loaded. If metamorph has saved history, an unused tool or skill that other sessions used is marked with how many. Saved history leaves out file tools used outside `~/.claude`, so for those the count is too low.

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

A running session is followed while the page is open: new steps appear within a few seconds. On the last step the page moves along with the agent; on an earlier one it stays, and a button leads to the new steps. If a refresh fails, the last good version stays, the page says why, and it keeps trying. A log that takes over 4 seconds to read twice in a row is no longer followed.

## Privacy

`trace` is an explicit command that shows **full content** of the session, including prompts, file contents and command output, even when `read.transcripts` is `redacted`. It refuses to run under `off`, stores nothing, scrubs secrets on a best-effort basis (some get through), and withholds content tied to credential files or your `read.denyGlobs`. Details: [privacy model](privacy-model.md#session-trace).

## Limits

- It reads Claude Code sessions only, not Cursor or Codex.
- Logs over 200 MB, or with a line over 50 MB, are refused.
- The log format is undocumented. After a Claude Code update, parts of a session may show as unknown.
- Nothing records whether the agent followed a skill, and the context window limit is unknown.
- Secrets can still get through. See [Known limits](security-review.md#known-limits).
