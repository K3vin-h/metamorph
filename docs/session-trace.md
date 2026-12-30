# Session Trace

The trace shows where a **Claude Code session** went, finished or still running: which agents worked, for how long, on what, and what failed. It shows [facts only](#facts-only). What it reads and what leaves the process is described in the [privacy model](privacy-model.md#session-trace).

## Opening it

In Claude Code, `/metamorph` opens a pane for the running session (`/metamorph trace` does the same). `/metamorph demo` shows a made-up session.

The web page is started from a terminal:

```bash
node dist/index.js trace <session-id | path> [<other session>] [--port N]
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

## The four views

| View | What it shows |
|------|---------------|
| Agents | A chip with blocks for the agents, sized roughly by work time; a very short one still has a smallest size, and many of one type share a block. Opening an agent shows Tools, Context, Files, Skills, Errors and Checks |
| Flame graph | Where the time went, added up: all agents, each agent, what it did. Wider means longer; left to right is not time order. `t` switches to tokens (input, cache write and output; cache reads are a number on the left) |
| Timeline | One line per agent in the order things happened, with red dots for failed calls. Waits of over a minute are squeezed. The web page has **Play** |
| Steps | One agent's steps in order, in plain words, with how long each took. Opening a step shows one or two sentences worked out from the facts |

On the web page, one click goes one level deeper; Back and Esc go up. A selected step, box or bar stays selected when a running session is read again, or the page says that it is no longer there. Notices about the session are behind a small **i**, which appears only when there are any.

### In the pane and the separate terminal

The pane shows the same four views. The chip is a picture where the terminal can show one, else characters. Keys:

| Key | Does |
|-----|------|
| `a` `f` `l` `s` | Agents, Flame graph, Timeline, Steps |
| `1` to `8` | Open that row |
| `b` | Back |
| `j` `k` | Next rows, rows before |
| `t` | Time or tokens, in Flame |
| `x` | All or failed steps, in Steps, when a step failed |
| `r` | Read again |
| `p` | Picture or characters |
| `i` | Show the notices |
| `n` | New terminal |
| `?` | Show the keys |
| `c` | Close |

**New terminal** shows the same session in characters in a terminal of its own, or gives you the command to paste. There the up and down arrows and Enter choose and open a row, Page Down and Page Up show more rows, and `q` or Ctrl+C ends it.

### Files edited by more than one agent

When there are any, a link stands under the list of agents, in the page, the pane and the separate terminal. It lists the files by number, such as "file 12", with the agents that edited each one and how often. It does not say that the edits got in each other's way: the log's numbers don't show that. Edits made by commands, such as `sed -i`, aren't seen.

### Compare two sessions

`trace <session> <other session>` adds a view to the web page: agents, time, tokens and errors of both, side by side, then the agents by type. Nothing says which session is better. Each session follows its own rules and exclusions; when one of the two may no longer be shown, its numbers go. File numbers belong to one session: "file 3" of the other is another file. Only the overview of the second session is read by the page; to see its agents, start `trace` on it.

## Facts only

No text from the log is shown: no prompts, replies, commands, file contents, file paths, tool results, agent descriptions or goals. What you see is numbers, times, fixed words, program names from a fixed list, and the names of your own agents and skills, taken from their file names ([details](privacy-model.md#session-trace)). No setting shows the text.

- A command is described by words such as "Ran the tests" or "Searched text". Anything else is "Ran a command".
- A file is "file 3".
- Unknown values say "unknown", never 0 or "none".
- **Names** of your own agents and skills can be turned off with [`trace.names`](configuration.md#settings). Without a name an agent is "custom agent" and a skill "name not shown".
- **Excluding** agents, projects or sessions: [`trace.exclude`](configuration.md#settings). The number of hidden agents is shown; nothing else about them is, apart from what their parent shows ([details](privacy-model.md#hidden-agents)).

In counts and at the end of a row, "failed" means failed tool calls; API errors are counted and named on their own. The failed-steps filter (`x`) shows both.

## How time is counted

- A tool call runs from the call to its result. Calls that run at once share that time in the totals, so an agent's parts add up to its real time.
- **A wait for your permission is inside the tool's time.** The log does not mark it.
- **Background time isn't counted.** A background call's time ends when the call returns.
- Waiting for you, or for agents and background work, is not work. **Work time** is the agents' time without waiting and unknown time, added up; **clock time** is the time during which at least one agent worked.
- A call with no result has a guessed or unknown length, and totals then say "about" or "at least".

The full rules are in [contracts.md](contracts.md#2-time).

## Following a running session

A running session is followed while the page is open: new steps of every agent appear within a few seconds, less often for a large log. An agent that isn't known to have finished or stopped counts as running while its log changed in the last 5 minutes. With a call still open that is 15 minutes, and longer while an agent it started runs (for the main agent: any other agent), or, for the main agent in the pane, as long as the call is open. If the settings, exclusions or names change, what is shown is taken away and the session is read again. If it can no longer be shown, also because a setting can't be used, the facts are taken away and the page says why. If only the log can't be read for a while, the last facts stay on show and it keeps trying. A large log is still followed: after each reading the page waits five times as long as the reading took.

## Limits

- It reads Claude Code sessions only, not Cursor or Codex.
- Logs over 200 MB, or with a line over 50 MB, are refused.
- The log format is undocumented. After a Claude Code update, parts of a session may show as unknown.
- Thinking, writing and waiting for the model's answer can't be told apart. They are one part, "model", with network delays and retries in it.
