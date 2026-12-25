# metamorph v2 contracts

**Much of this is not built yet.** For example, `dist/trace/agents.js`, `digest.js`, `overview.js` do
not exist. `trace` shows real sessions as facts only (see "Facts-only mode"): it follows Claude Code's permission rules and
`trace.exclude`, and does not use the text filter.

**Status now:** of the parts below, the limits (`dist/trace/limits.js`) and the text filter (`dist/trace/safeText.js`)
exist; the filter has not passed its attack test. The other signatures are targets for later packages. `trace` uses the
limits and never the filter.

What every part of metamorph v2 agrees on: the rules, the shared data shapes, the two safety modules and who owns
which file. Contracts change only through the orchestrator, who tells every affected coder.

## Rules that outrank everything

1. **No secret leaves the filter.** All log text passes one filter before it is shown, saved or sent to a model. If the filter fails or is unsure, the text is hidden.
2. **Your limits are followed, never bypassed.** Claude Code permissions, hooks and organization settings apply to metamorph too. Agents you exclude are not opened.
3. **Metamorph adds to your workflow and changes nothing in it.** It never edits your settings, hooks, permissions or `CLAUDE.md` rules.
4. **No model call unless you ask for one.** Tracing costs zero model tokens.

`node dist/index.js trace` shows facts only. No variable, setting or argument shows the text of a real log.

## Shared shapes

```js
// dist/trace/agents.js   findAgents(mainFile, projectsRoot, limits, now, { refreshLimits }) -> { refs: AgentRef[], notices: [string] }
AgentRef = { id, parentId, depth, type, description, model, toolUseId, file,
  status: "running" | "finished" | "stopped" | "unknown",
  linkLabel: "logged" | "unknown",
  access: "open" | "excluded" | "denied" }       // main: id "main", parentId null

// dist/trace/digest.js   prepareLogs(refs, { limits, refreshLimits, filter }) -> { logs: Log[], countsOnly, notices }   seals once
//                        digest(log, { filter }) -> Digest                      after seal
Log    = { ref, root, repo, title, edits: [{ path, label, time }], ... }   // raw values, never leave the process;
         // root: the checkout the agent worked in; repo: its main checkout; the rest is digest.js's own

// dist/trace/trace.js    buildTrace(log, { filter }) -> Trace   after seal; every string in it is Safe
Digest = { goal, report, startedAt, endedAt, steps, requests, durationMs,
  tokens:  { input, cacheRead, cacheWrite, output },
  context: { totalTokens },                      // size of the last request
  tools:   [{ name, calls, errors, denials }],
  skills:  [name],
  files:   [{ path, action: "read" | "edited", label: "logged" | "inferred" }],
  commits: [{ hash: string | null, subject, label }],
  errors:  [{ n, title }],
  checks:  [{ n, kind: "test" | "build" | "lint", ok: boolean | null }] }

// dist/trace/overview.js   buildOverview(mainFile, projectsRoot, limits) -> Overview
Overview = { version, session: { id, title, goal, running },
  agents: [AgentRef without `file`, plus Digest],
  conflicts: [Conflict], claims: [Claim], timeline: Timeline, notices: [string] }

Conflict = { path, agents: [id], overlapping: boolean, label }
Claim    = { agentId, kind, verdict: "supported" | "contradicted" | "not found", stepNs }
Timeline = { start, end, spans: [{ agentId, start, end }], longestPath: [id] }
```

- **Goal:** a subagent's opening prompt, or the latest human prompt for main. Shown word for word after filtering.
- **Report:** the last `SubagentHandback` message; if absent, the last reply. Always labelled "reported by the agent".
- **Files:** Bash is by far the most-used tool. Shell edits are `inferred`, and the UI must say the list may be incomplete.
- **Tokens:** count each request once; several rows can share one.
- **Unknown stays unknown.** Never guess a parent, status or result.

### Who opens, filters and returns what

All of these functions return plain values, not promises, except `sessionFolders`, which is `async`.

1. `sessionFolders(mainFile)` in `findSession.js` returns the `cwd` values of the main log, first one first (the first entry is `undefined` when a damaged row, a row that is not an object, or a `cwd` that is not a full path comes before the first one). It is the
   only code that may read a log before the limits are known, because the folders decide which rules apply. It keeps
   nothing else. The caller passes the folders to `loadLimits`, then asks `excludesSession({ id, folder: folders[0] })`.
   When that is `true`, `buildOverview` throws and nothing more is opened.
2. `findAgents` opens a log only when `limits.mayOpenLog` allows it, the main log included. An `AgentRef` holds raw
   strings and never leaves the process. `file` is `null` unless `access` is `"open"`, so a closed log can't be opened by
   mistake. Closed refs keep their other raw values: `readLog` needs `toolUseId` to find copies. Only `buildOverview`
   empties the closed rows.
3. `buildOverview` makes one filter, calls `prepareLogs`, then `digest` for each log. Inside `prepareLogs`, `readLog` reads
   every open agent, and only then comes `seal`. `refreshLimits()` gives new `Limits` right before each log is opened.
   `readLog` reads each log once, up to the size it had when it was opened. It calls `learn` with all text in the log, hides what names a closed agent, and
   calls `deny` with that agent's text and with withheld file contents. "Closed" is `ref.access !== "open"`; `readLog`
   does not ask `excludesAgent` about known agents, because rule 4 below closes more. An `Agent` call that belongs to no
   known agent (its log is missing or was skipped) is hidden with its result when `excludesAgent` covers its
   `subagent_type`, or when any agent is excluded.
   - A hidden row keeps its step, with `[hidden]` as text, so step numbers are the same in digest and trace. It doesn't
     count in tools, files, commits, errors or checks.
   - Every path a call reads is checked with `limits.withholds`, paths in shell commands included. 1B makes `privacy.js`
     accept that check beside metamorph's own list. A path that can't be told is withheld.
   - Each call and its output are also checked with `deniedInCall` and `deniedInOutput`: commands that print a login without
     naming a file, and login files recognised by content. What they catch is withheld as a whole and goes to `deny`.
   - When `limits.contents` is `false`, tool results, report and file contents are hidden in every open log.
   - Images and other binary blocks are left out. Longer text goes to `learn` and `deny` in pieces below the filter's
     size cap, cut at line ends, each piece starting 200 characters before the last one ended.
   - Steps and request hashes come from the unchanged rows; hiding is applied afterwards.
   - A row that can't be parsed or has an unknown type gives no step; its raw text goes to `learn`, and to `deny` while any
     agent is closed. A last line without an end belongs to the next build.
   - If an open log can't be read in full (a read error, a file that shrank, a line over the cap), its text and the text of
     all others is hidden: counts only, and a notice.
4. In a `Digest` and an `Overview` every string is a `Safe`, fixed words such as `"finished"` included (`own`). Numbers,
   booleans and `null` are plain. `output(overview)` gives the JSON that the views get; `tests/fixtures/overview.json`
   is such a result, so there they are plain strings.
5. Conflicts compare the raw `Log.edits`, resolved, and `Log.repo`, never filtered text: two different paths can look the
   same after filtering. A conflict whose path the filter changed is left out.
6. 2A may `reveal` a report or a time to compute claims and the timeline. The result is `Safe` again. A hidden report
   gives no claims.
7. The step list uses the same `Log` and the same sealed filter, so `/api/trace` follows the limits and exclusions too.
   1B changes `buildTrace` and lets `steps.js` read a subagent's log, where every row is a sidechain row. 2E connects
   the web page and the command line. Until then they show what version 1 shows, and nothing is released.

### Values the shapes leave open

These are settled here, for open agents; closed rows have their own shape below. `tests/overviewContract.test.js` checks `tests/fixtures/overview.json` against them.

| Field | Value |
|---|---|
| `Overview.version` | `1` |
| `session.title`, `session.goal` | string or `null` |
| `session.running`, `Conflict.overlapping` | boolean |
| `startedAt`, `endedAt`, `Timeline.start`, `end`, span times | ISO 8601 UTC with milliseconds; `null` when not known or not over |
| `steps`, `requests` | whole numbers: how many, not the list |
| `durationMs`, `context.totalTokens`, the four token counts | whole numbers; `durationMs`, `tokens`, `context` and `totalTokens` may be `null` |
| `errors[].n`, `checks[].n`, `Claim.stepNs[]` | step numbers in that agent's trace; `stepNs` is empty for "not found" |
| `checks[].kind`, `Claim.kind` | `"test"`, `"build"`, `"lint"` |
| `commits[].label`, `files[].label`, `Conflict.label` | `"logged"`, `"inferred"` |
| `AgentRef.type`, `description`, `model`, `toolUseId` | string or `null` |
| main | `id` `"main"`, `parentId` `null`, `depth` `0`, `type`, `description` and `toolUseId` `null` |
| `linkLabel` `"unknown"` | only then is `parentId` `null` for a subagent; `depth` is `null` with it, and for every agent below it |

How the values are found:

- **`access`:** `"excluded"` when `excludesAgent` or rule 4 below covers the agent (`findAgents` applies rule 4), else `"denied"` when `mayOpenLog` is false, else `"open"`.
- **`status`**, from the meta file: `stoppedByUser: true` is `"stopped"`, even with `finished: true`; `finished: true` is
  `"finished"`. Both keys are missing, not `false`, when they don't apply. With neither, a log that changed within
  `RUNNING_MS` is `"running"`, any other `"unknown"`. A resumed agent follows the same rule.
- **`session`:** `id` is the main log's file name; `title` is main's `Log.title`; `running` is main's `status` `"running"`.
- **`status` of main**, which has no meta file: `"running"` or `"unknown"` by the same time rule. `now` is for tests, and
  `findSession.js` exports `RUNNING_MS`.
- **Order of agents:** main, then depth first, siblings in the order of the calls that started them; agents without a
  known parent last, by ID. Only `findAgents` can see that order; everything after it keeps it.
- **Agent files:** a link, anything but a regular file, or a name that is not `agent-<letters, digits, _ or ->.jsonl` is
  skipped, and `notices` says how many were.
- **`goal`** of a subagent: the first user row that is not `isMeta`. Never a `queued_command`: about a third of real agent
  logs start with one, and it holds other text. Later prompts to a resumed agent don't change it.
- **Goal of main:** the latest human prompt; never a row with `isMeta` or `isCompactSummary`.
- **`model`:** from the meta file; for main and for an agent without one, from `message.model` of its last reply.
- **`report`:** a log can have several handbacks, or none. The last one counts.
- **Requests and tokens:** rows with the same `requestRef` (the `id` of the `api-request` row; `requestId` is another ID) are one request with the same usage. In real logs most requests
  have several rows, so a sum per row is about twice too high.
- **`context.totalTokens`:** `input`, `cacheRead` and `cacheWrite` of the last request, without output.
- **`steps`** counts the steps of the existing trace; `n` is the step number there, starting at 0.
- **`tools[]`:** a denied call counts in `calls` and `denials`, not in `errors`.
- **`skills`:** skills the agent used, not those listed for it; each once, in order of first use.
- **`errors`:** one entry per failed call and per API error, so never fewer than the sum of `tools[].errors`. `title` is the
  title of that step in the existing trace.
- **`files[].path`, `Conflict.path`:** inside the agent's checkout, relative to it (so a worktree and the main checkout
  give the same path); elsewhere `~/…` or absolute. Match on the resolved path.
- **`Conflict.overlapping`:** the times between each agent's first and last edit of that file overlap.
- **`durationMs`** is `null` while `endedAt` is, so also for a running agent. **`Timeline.end`** is `null` while any open agent is running.
- **`longestPath`:** from main down to the open subagent that ended last, by `parentId`. Running agents don't count; at the
  same time the first in the order of agents wins; when none has ended it is just main. An agent below a closed agent or an unknown parent doesn't count.
- **`Conflict.label`:** `"logged"` when both agents have the same `Log.root` and both edits are logged, else `"inferred"`.

An agent log whose ID is `main` is refused: that ID belongs to the main agent.

An agent without a meta file still gets its parent and `toolUseId` from the row in another log that names its ID
(`toolUseResult.agentId`): that link is logged. Its `type` stays `null`, so it is excluded while any agent is.

`Claim`, `Conflict`, `Timeline` spans and `longestPath` name open agents only.

### The row of an excluded or denied agent

Only `id`, `parentId`, `depth` and `access` hold anything. Every other key of `AgentRef` (without `file`) and of
`Digest` is present: `type`, `description`, `model`, `toolUseId`, `status`, `linkLabel`, `goal`, `report`,
`startedAt`, `endedAt`, `steps`, `requests`, `durationMs`, `tokens` and `context` are `null`; `tools`, `skills`,
`files`, `commits`, `errors` and `checks` are `[]`. The view writes its own words: "Hidden by you" for
`excluded`, "Blocked by your permission rules" for `denied`. It has no timeline span, because its times are not known:
the timeline shows a row with those words and no bar.

While any agent is excluded, a subagent with `type` or `parentId` `null` is excluded too (rule 4 below). So an open agent
with an unknown parent never stands next to an excluded one, and the sample file has none. A closed row can have
`parentId` `null`; its `linkLabel` is `null` like the rest.

### What the views draw

The chip is a square. Each block has a fixed place, in hundredths of the space inside the frame (x, y, width, height).
The picture, the text version and the SVG all use this table.

| Block | Place | Number | Sentence |
|---|---|---|---|
| GOAL | 0, 0, 63, 16 | `steps` | the goal |
| CONTEXT | 0, 19, 31, 46 | `context.totalTokens` | tokens in the last request |
| SKILLS | 66, 0, 34, 30 | `skills` | their names |
| TOOLS | 34, 19, 29, 46 | sum of `calls` | the tools used most |
| FILES | 66, 33, 34, 32 | `files` | how many were edited; the list may be incomplete |
| ERRORS | 0, 68, 39, 32 | `errors` | how many per tool |
| RESULT | 42, 68, 58, 32 | `checks` with `ok: true`; `null` when no check has `ok` `true` or `false` | of how many checks; the report stays behind its button |

- `null` is drawn as "unknown", never as 0.
- `sceneOf` (`dist/chip/scene.js`) gives each block a `state`: `"known"`, `"unknown"` (`number` is `null`) or
  `"closed"` (an excluded or denied agent). The three look different in every drawing: the picture draws a solid edge, a
  dashed one and hatching; characters draw the number, the word "unknown" and shading.
- Long numbers have one rule, `short(n)` of `scene.js`: 999 stays, 1,234 is `1.2k`, then `M`, `G` and `T`. `value` keeps
  the full number as text; sentences use `short`. A tool name with right-to-left letters stands between U+2068 and
  U+2069 in a sentence, so it cannot move its number.
- RESULT's sentence says "no checks logged" for none and adds ", N results unknown" for checks without a result. For
  main it adds "; N of M subagents have warnings" and, when there are any, "N not opened, N still running". Main's marks
  are one per subagent: failed with warnings, otherwise a whole line only for an open, finished one and half a line for
  the rest.
- Repeats: three or more open siblings with the same `type` are one group. Agents with `type` `null` are not grouped.
- Agents with `parentId` `null` stand in a group of their own, "Started by: unknown".
- At most 50 levels are drawn (`MAX_DEPTH`, main is 0). Deeper agents stand flat under the last level, in their order, never
  under "Started by: unknown".
- Warnings in main's RESULT block: each subagent's errors, its conflicts and its contradicted claims.
- The ten-part context view needs a step and stays in the existing trace view. 2E connects it.
- Drawing code takes an `Overview` as its argument. In Wave 1 only tests and development scripts read
  `tests/fixtures/overview.json`, which is not in the package. 1C's drawing program takes it with `--overview <file>`.
  1D draws the SVG for the web; 1C draws PNG and characters only. The web page asks for `/api/overview`, which only the facts-only server has (2E adds the full one);
  the 404 leaves today's page as it is. The existing step list stays, from `/api/trace`.


## Excluded agents: copied text

The log of an excluded agent is never opened, but Claude Code copies its text into other logs. The rules
below hold for **every log that is opened**, not only the main one: an open agent that started an excluded one has its
prompt and report. An excluded agent
is one that `excludesAgent` returns `true` for, which includes every agent of unknown type while any agent is excluded,
and every agent that rule 4 adds. A **denied** agent's text is hidden by the same rules.

| Row | Where the agent's text is | What names the agent |
|---|---|---|
| `assistant` | `Agent` call `input.prompt`, `input.description`; `SendMessage` `input.message`, `input.content`, `input.summary`; the same again in `wireToolInputs.<id>.{prompt,description,message,summary}` (content is not repeated there) | call `id`; `input.to`, `input.recipient` |
| `user` | the content of a tool result (`message.content[].content[]`); `toolUseResult.{prompt,content,handbackReport,description}` | `tool_use_id`; `toolUseResult.agentId` |
| `user` | `<task-notification>` and `<agent-message from="…">` text in `message.content` | `<task-id>`, `<tool-use-id>`, `origin.from`, `origin.senderTaskId` |
| `queue-operation` | `content` | `<task-id>`, `<tool-use-id>` in the text |
| `attachment` `queued_command` | `attachment.prompt`, `rendered[]`, `renderedInHumanTurn[]`, `attachment.reportPointer` | the same tags |
| `attachment` `critical_system_reminder`, `hook_additional_context`, `hook_success` | `attachment.content`, `attachment.stdout`, `rendered[]` | the agent ID in the text, `attachment.toolUseID` |
| `attachment` `prompt_snapshot` | `systemPrompt` | nothing |
| `api-request-blob`, `api-request-shape` | `message.content`, `shape` | sometimes the IDs, sometimes nothing |

Real logs have more fields that name an agent or can hold its text. The same rule covers them:

| Row | Where the agent's text is | What names the agent |
|---|---|---|
| `user`, `attachment` `queued_command` | `origin.body`, `origin.handbackReportText`, `origin.name`, `origin.failure.{message,details}` (under `attachment.origin` in a queued command) | `origin.from`, `origin.senderTaskId`, the tags in the text |
| `user` | `reportPointer.note`; `toolUseResult.{reportPointer.note,adviceNotes[],message}` | `toolUseResult.agentId`, `toolUseResult.resumedAgentId`, `toolUseResult.revivedAgentId`, the call ID |
| `attachment` `task_status` | `attachment.description`, `attachment.deltaSummary`, `rendered[]` | `attachment.taskId` |
| `call-started` | `input` | `toolUseId` |

`<task-id>` is often the ID of a background task that is not an agent. So:

1. A row, block or part that names an excluded agent by ID or `toolUseId` is hidden, and so is the result of a hidden
   call: the result of a failed `SendMessage` names no agent.
2. While any exclusion is active, a `<task-notification>` or `<agent-message` that names no agent discovery found is
   hidden too. One exception: its `<tool-use-id>` is a `Bash` or `Monitor` call in the same log, so it is about a
   background command.
3. Every line of 8 or more characters of a hidden text is a denied line: a text that contains it is hidden, in every
   log. Whole-text comparison is not enough: it left 195 rows in ten large real sessions. A hidden text under 8
   characters, such as a report that only says "FAILED", is compared with whole texts and whole lines.
4. An agent started by an excluded agent, at any depth, is excluded too: the excluded agent wrote its prompt and got
   its report. While any exclusion is active, so is a subagent whose parent can't be found.

The price of rule 3: agents often share lines such as headings, so while an agent is excluded, other agents lose some
reports (about 1 in 10 in those sessions) and goals (about 1 in 30). The view says "hidden" there.

How to read the rules:

- "Names" means the ID or `toolUseId` appears in it: as a field, a key (`wireToolInputs`), a tag or in the text.
- "Hidden text" in rule 3 is the agent's own text (prompt, description, report, messages), never the notice around
  it: the lines of the wrapper are in every notice.
- `systemTurns` of a `prompt_snapshot` is `true`, `false` or absent in real logs, so it holds no copy.
- `api-request-shape` and `prompt_snapshot` rows are not notices, although a tool description in them mentions
  `<task-notification>`. Rule 3 covers agent text in them.

## Facts-only mode (`dist/trace/facts.js`)

How real sessions are shown: no text from any log leaves the process. It does not use the text filter, and where it
differs from the sections above, it wins. Built: the functions below, the command line, the web page and the pane.

The pane (`hooks/register.tsx`) runs `dist/chip/session.js`, which shows the main agent of the running session:

- `--json --log <transcriptPath> --columns N --rows M --pixels WxH`: `{ frames, labels, status, notices }`, a drawing of
  the chip with each block selected from one read; or `{ reason }`, a `FactsError` reason or `slow` (20 s). No message
  of any error is printed. The path comes from `$.session.info()`, never `$.session.identity()`.
- `--show --session <id>` (or `--log <file>`): the same facts as characters, for New terminal.
- The pane sends the session's rules (`$.state` `engine.rules`) on stdin, passed to `buildFacts` as `live` with
  `isCurrent`. Their deny and ask rules are saved with `saveLiveRules`, so `--show` and `trace` follow them too.

The server of this mode (`startServer(live, { port, facts: true })`) has three data routes: `/api/ping`,
`/api/overview` (`FactsOverview`) and `/api/trace` (`FactsTrace`, whose `version` is that of the shape; the ping's
counts rebuilds). The routes for step details, context, entries and findings are not there (404). A rebuild that fails
keeps the last facts on show. The one exception: when it fails because the session is excluded or blocked, or the
settings can't be used (reading turned off and a removed config included), the facts held are dropped, the ping's
`version` rises, the two data routes answer 403 with the fixed sentence of `factsCheck.js`, and the page shows it in
place of the facts. While the main log is gone, the settings are not read again, so no change to them drops anything. A rebuild starts when the main log, a file under `<session>/subagents`, metamorph's `config.jsonc` or the user's `settings.json` changes, and once when one of them has gone quiet for `RUNNING_MS`; a change to any other Claude Code settings file starts none.

```js
// dist/trace/facts.js
buildFacts(mainFile, projectsRoot, options = {}) -> Promise<FactsOverview>      // for /api/overview and the pane
                                                       // options.agentNumbers: a Map kept between calls, so agents keep their numbers
buildFactsTrace(mainFile, projectsRoot, options = {}) -> Promise<FactsTrace>    // for /api/trace; opens the main log only
checkFacts(tree) -> tree          // synchronous; throws FactsError("failed"), quoting nothing
FactsError extends TraceError     // .reason, and .message is the fixed sentence for it

// dist/trace/findSession.js
sessionFolders(mainFile) -> Promise<[string]>   // full-path `cwd` values, first one first, at most 501, the first entry `undefined` when unknown; TraceError
RUNNING_MS = 300000
```

`options` (all optional but the first two): `dataRoot`, `pluginRoot`, `live`, `isCurrent` as for `loadLimits`; `now`
(milliseconds, for `running`); for tests `env`, `home`, `root`, `managedDir`, `profileDirs`, `windowsDir`. Nothing else
is passed to `loadLimits`.

An excluded session ID is refused before anything is opened, an excluded project's session once its `cwd` values are
read. `checkFacts` refuses any key that is not part of these two shapes, so a route sends the result itself, not a
wrapper.

`mainFile` must be a `.jsonl` file inside `projectsRoot`. Both builders run `checkFacts` on their result, and callers
run it again on what they send or draw. They reject only with a `FactsError`:

| `reason` | `message` |
|---|---|
| `no-log` | There is no session log that can be read. |
| `settings` | Reading transcripts is off, or metamorph's settings can't be used. |
| `blocked` | Your permission rules do not let metamorph open this session. (Also when a Claude Code settings file can't be used. A denied main log gives no overview at all.) |
| `excluded` | You exclude this session. |
| `too-large` | The session log is too large to read. |
| `failed` | The facts of this session could not be worked out. |

```js
FactsOverview = { version: 1, factsOnly: true,
  session: { id, title: null, goal: null, running: boolean },
  agents: [Row], conflicts: [], claims: [], timeline: { start: null, end: null, spans: [], longestPath: [] },
  notices: [string] }
FactsTrace = { version: 1, factsOnly: true, session: { id, running: boolean },
  steps: [{ n, type, time, tool, failed: boolean }] | null,     // null: the log can't be read in full
  notices: [string] }
```

`conflicts`, `claims`, `timeline` and `commits` are not worked out. Views must not say "none" for them.

| Field | Value |
|---|---|
| `session.id` | the log's file name when it is a UUID, else `"session"` |
| `id` | `"main"`, then `"agent 1"`, `"agent 2"`, ... in the order of the rows; a logged ID holds no space, so none can be taken for one. `trace` keeps an agent's number while it runs, so an agent added later takes the next one, wherever its row is |
| `parentId`, `depth` | `"main"`, `"agent N"` or `null`; a whole number or `null` |
| `access` | `"open"`, `"excluded"`, `"denied"`. A closed row holds only `id`, `parentId`, `depth`, `access`; the rest is `null` or `[]`, as above |
| `status`, `linkLabel` | `"running"`, `"finished"`, `"stopped"`, `"unknown"`; `"logged"`, `"unknown"` |
| `type` (agent) | `general-purpose`, `Explore`, `Plan`, `claude`, `claude-code-guide`, `statusline-setup`, `output-style-setup`, `verification`, or `null` (a custom type too) |
| `model` | `claude-<fable, haiku, mythos, opus or sonnet>-N[-N]`, `claude-N[-N]-<family>` (old names), or `null`; N has one or two digits |
| `description`, `toolUseId`, `goal`, `report` | always `null` |
| `startedAt`, `endedAt`, step `time` | ISO 8601 UTC with milliseconds, years 2020 to 2100, or `null`; `endedAt` and `durationMs` are `null` while running |
| `steps`, `requests`, `durationMs`, `tokens.*`, `context.totalTokens`, `calls`, `errors`, `denials`, `n` | whole numbers from 0; `tokens` and `context` are `null` with no request, or one whose usage is not whole numbers |
| step `failed` | `true` for an `error` or `denial` step, and for a call step whose result was an error or a denial |
| `tools[].name`, step `tool` | a tool in `TOOLS` of `factsCheck.js`, `"MCP tools"` or `"other tools"`; step `tool` is also `null` |
| `skills` | one `"name not shown"` for each different skill used |
| `files[]` | `{ path: "file N", action: "read" \| "edited", label: "logged" \| "inferred" }`; one N per path in the whole session; successful calls only; a path both read and edited has two entries; shell reads are `inferred`, so the list may be incomplete. A number holds for one read only |
| `errors[]` | `{ n, title }`: `"<tool name> failed"` or `"API error"` |
| `checks[]` | `{ n, kind: "test" \| "build" \| "lint", ok: true \| false \| null }`; `n` is the call's step; denied calls are left out |
| step `type` | `prompt`, `notice`, `reply`, `tool`, `skill`, `subagent`, `error`, `denial`, `summary` |
| `notices[]` | the sentences of `NOTICE` in `limits.js` (one of them says that the first folder of the session is not known); "N agent file(s) was/were skipped."; "N log line(s) could not be read."; "A log could not be read in full, so its numbers are unknown."; "The subagent logs could not be listed."; "Some subagents have no log that could be read." (an opened log names an agent that has no file, or `<session>/subagents` holds a folder, which is not read); from the pane's program also "No metamorph settings were found in CLAUDE_PLUGIN_DATA, so the defaults apply." |

- **A log that can't be read in full** (read error, shrunk, over 200 MB, line over 50 MB, a damaged line; a cut last line
  is excused while the log is recent): that open row has `null` for
  `startedAt`, `endedAt`, `steps`, `requests`, `durationMs`, `tokens`, `context`, `tools`, `skills`, `files`, `errors`,
  `checks`. `null` is "unknown", never "none". The main log over a size limit rejects with `too-large`.
- **Requests:** `message.id`, `requestRef` and `requestId` of one row name one request, and a later row that carries
  names of two entries joins them. Two different `message.id`s are never joined. The last readable usage counts.
- **Errors:** a failed result row that is in the log twice is one entry of `errors`.
  The chip says "errors" where the sample overview says "warnings", and main's "N of M subagents" counts only
  subagents that were opened and whose errors are known.
- **`ok`** is `null` (unknown) unless one of two rules holds. Unknown is always acceptable, a wrong `true` or `false`
  never is.
  - `true`: the result is not an error, the command is one of the forms in `FORMS` of `factsLog.js` (a known test,
    build or lint command) with only options listed there (and, for some, paths), and every command beside it is
    `cd` or another such form, joined so that the whole command's success is its success. Variables set before it may
    only be `CI`, `NODE_ENV`, `FORCE_COLOR` and `NO_COLOR`.
  - `false`: the result is an error whose text starts with `Exit code N`, N from 1 to 123, and the command is such a
    form and stands alone: no other command, `cd`, `timeout` or redirect to or from a file.
  - Any other option, subcommand or form, a word the shell expands (globs included), a cancelled, refused,
    hook-blocked, interrupted or backgrounded call, any other error, and a command over 10000 characters give `null`.
  - A command that only names a check (`npm test --help`) keeps its entry with `ok` `null`.
- **What still passes:** a number or time in its own field is shown as it is, so a log written to hide something in its
  token counts or times could do so.

## `dist/trace/limits.js`

```js
configRoot(env, home) -> string                  // CLAUDE_CONFIG_DIR when it is absolute, else ~/.claude
loadLimits({ dataRoot, pluginRoot, folders, sessionId, live, isCurrent }) -> Limits
saveLiveRules(dataRoot, sessionId, live) -> void // deny and ask rules only, mode 0600

Limits = {
  contents: boolean,                 // false: withhold all file contents and tool results
  evidence: boolean,                 // false: hooks or mods are turned off
  notices: [string],                 // metamorph's own words, no paths, no log text
  privacy,                           // metamorph's own deny settings, as loadPrivacy returns them
  withholds(path) -> boolean,        // Read deny or ask, metamorph's own deny list and built-in secret files; also through links
  mayOpenLog(path) -> boolean,
  mayEdit(path) -> boolean,          // false for Edit deny and ask rules, and for anything withheld
  excludesAgent({ id, type }) -> boolean,
  excludesSession({ id, folder }) -> boolean }
```

- `folders`: the folders the traced session ran in, the main agent's first folder first.
- `live`: what Claude Code gives a mod, `{ rules: [{ behavior, rule, source }], directories: [{ path, source }] }`.
  A relative path starts at the session's folders. `~name/…` makes the live rules unusable.
- `isCurrent`: the traced session is the running one, so missing live rules hide file contents.
- `folders[0]` must be a full path; otherwise contents are hidden.
- **When something can't be used:** a settings file, an organization source or a `Read` rule that can't be used closes
  every log (`mayOpenLog` is false), and so does a relative `CLAUDE_CONFIG_DIR`. When the session's folder, its main
  checkout or the live rules are missing, logs stay open and `contents` is false: file contents and tool results are
  withheld, and a notice says why. `evidence` is false when a settings file can't be used.
  Settings behind a link that leads nowhere count as unusable, not as absent. More than 500 folders, 500 rule sources or
  50,000 pairs of a folder and a rule that starts in every folder also close every log (an identical rule counts
  once). So do settings files of more than 10,000,000 bytes together, rules of more than 200,000 characters together, and folders
  and rules that take too long to follow. A path that takes too many comparisons counts as covered.
- **WSL:** `wslInheritsWindowsSettings` lets Claude Code take the Windows host's policy. metamorph does not read it: when
  `/mnt/c/Program Files/ClaudeCode` holds managed settings and no live rules are known, everything is closed. A policy
  only in the Windows registry, or a Windows drive mounted elsewhere than `/mnt/c`, is not seen.
- **Paths:** `withholds`, `mayOpenLog` and `mayEdit` take a path as the log has it. They expand `~/`, try a relative path
  in every folder of the session, and follow links, also for files that are gone. `link/../x` counts both as the system
  reads it and as a tool that tidies it first: pass paths as the log has them, do not resolve them.
- **Rules:** one with a parameter, such as `Read(file_path:…)`, is unclear and closes everything. A search tool denied
  without a path (`Grep`) hides nothing. A rule about a link in a session folder also covers where the link leads. For a
  wildcard, only links among the first 1,000 direct entries of all folders together are found. Session folders are
  compared without case. Three or more stars in a row stand for any number of folders.
- `saveLiveRules` stores only deny and ask rules about files.
- **Not read:** the `sandbox.filesystem` settings. They limit what sandboxed commands may read, not what logs may show.
- `trace.exclude.projects` holds full folder paths (`/…` or `~/…`, no `*`) and includes their worktrees. While any
  project is excluded, a session whose folder is gone counts as excluded, unless the folder was in a repo that still
  exists. A home folder that is a repo does not count, and neither does a `.git` folder without `HEAD`. Unknown keys under `trace` stop the trace.
- A `Limits` object answers from one moment: it remembers rules, links and answers. Make a new one on every refresh and
  right before opening a log, and open the log straight after `mayOpenLog` says yes.
- `loadLimits` also accepts `root` (another config folder to take the user rules from; a write uses it), and `env`, `home`,
  `managedDir`, `profileDirs` and `windowsDir` for tests.
- `editsOnly: true` is for a write, which reads no transcript: metamorph's own settings (`read.transcripts`,
  `read.denyGlobs`, `trace.exclude`) are not read, so there is no `excludesAgent` or `excludesSession`. Claude Code's
  rules count as usual, and `mayEdit` does not apply metamorph's built-in secret-file names.
- It **throws** when reading transcripts is off or metamorph's own settings can't be used, also when they are
  behind a link that leads nowhere. Then nothing is opened.

## `dist/trace/safeText.js`

The only way log text may leave metamorph's process.

**The filter has not passed. Nothing may feed it real logs before a new, unseen attack passes.** The attack of
2026-12-24 ran 220 checks with made-up secrets, with 3 seeds and the same result each time: 3 serious leaks of two
kinds. Both are still in the code:

- **Hidden in its own line, shown later.** `パスワードは 12345678 です`: the line is hidden, but `12345678` shows in
  another text. What was removed is `12345678 です`, and it is remembered as one piece. A single word out of it is
  remembered only when it mixes letters and digits or looks like a key (`fromStretch` in `removals.js`). So a password
  of digits only or letters only is lost in any language when more words are removed with it, as in
  `password: 12345678 and then restart` or `password: 12345678, user: marta`.
- **A value on a line of its own.** In an OpenVPN `<auth-user-pass>` block a passphrase of plain words shows, there and
  later. The rule for `<name>value</name>` reads one line only. `<password>`, `[password]` and `password:` with the
  value on the next line, not indented, leak the same way. Only a value that looks random by itself is hidden.

```js
createFilter() -> Filter
Filter = {
  learn(text),            // remember secrets found in this text; call for every log first
  deny(text),             // remember lines of withheld content
  seal(),                 // from here on text may leave; before it, everything reads "[hidden]"
  text(value, { raw, denied, max }) -> Safe,
  id(value) -> Safe }     // recognised ID shapes pass, anything else is filtered as text
own`fixed words ${safeOrNumber}` -> Safe   // metamorph's own words; plain strings can't be inserted
reveal(safe) -> string    // throws on anything that isn't Safe
output(tree) -> string    // JSON; throws when a plain string is anywhere in it
```

- `Safe` keeps its text in a private field and can only be made inside this module.
- Order inside `text`:
  1. `[hidden]` before `seal`, after a failure, for an unknown option, or over a cap;
  2. control characters and escape sequences removed;
  3. a `denied` reason from the caller, then denied lines, give the `[withheld: ...]` text;
  4. the existing `present()`, which removes what the patterns see;
  5. learned secrets, then denied lines once more;
  6. random-looking strings (`id` skips this for a whole ID);
  7. cut to `max`.
- Learned secrets are what `scrubStrict` removed. They are found again whatever the case, spaces or signs between their
  letters, and in URL-encoded, JSON-escaped, HTML-entity, base64, base64url and hex form, up to three layers deep.
  Memory only: hashes, and the last few long values as they are.
- A value that reads like a key is also found by any 8 characters of it. A value of words with digits or signs, from 10
  characters, is also found when up to a few characters are cut off, or by a longer start or end of it. A phrase is
  found by three words in a row. A value of letters only is found only whole.
- Under a name that does not sound secret (`NODE_ENV=production`), a value is learned only if it reads like a key.
- Random-looking: `passwordShape.js` and `keyShape.js` judge a string by itself. UUIDs, 40-character and 7 to
  12-character hashes, `sha256:` digests, checksums beside a file name, and Claude's own message, request and tool IDs
  pass, unless they were learned.
- Caps: 1,000,000 characters for each learned or denied text, 200,000 for each shown text and for all strings of its
  `raw` input together, 6,000,000 hashes in each index of the memory. A shown text over its cap, or one that gives an
  error, is `[hidden]`. Any failure or cap while learning or denying is permanent: from then on everything is `[hidden]`.

Two duties of the caller: `learn` a tool input both as its texts and as `JSON.stringify(input)`, because only there
does a key such as `password` stand next to its value; and use fixed names as object keys in `output`, never log text.
Use `own` only as a template tag, `` own`…` ``: nothing at run time can tell a template literal from an array built to
look like one, so a test in `tests/traceSafeText.test.js` reads the source for any other use.

The order of use: folder and settings, `loadLimits`, may this log be opened, `learn` and `deny` for every open log,
`seal`, `text`, `output`. Until `seal`, show counts only.

### Known limits of the filter

It has not passed its attack: see the two open leaks at the top of this section. No filter catches every secret. Each
line below was tried on the code with made-up values.

**Never recognised, so shown everywhere:**

- A password with nothing marking it that reads like words: `gazelle orchard`, `Summer2024`, `qwerty123456`.
- A random string with nothing marking it, some of the time. Letters and digits: about 3 to 6 in 10 show at 8
  characters, 1 in 10 at 12, 1 in 100 at 20. Letters only: all show under 20 characters, about 4 in 10 above that, and
  all of them when every letter is lowercase.
- A password made of words (`gazelle`, `Gazelle-1963`) in a sentence without a colon that goes on after it, in Italian,
  Russian, Greek, Arabic, Hebrew, Hindi and Thai.
- A value after a label that is not in the word lists (`secretWords.js`, `secretCompounds.js`), such as `la clave es ...`
  or `codeword is ...`, and so any label in a language that is not listed there.
- A string that reads as a key inside a lookup call (`get("app.name")`, `getSecret("prod/db/main")`) and a file name in
  `open()`.

**Hidden where it is marked, shown elsewhere:**

- Pieces of 7 characters or fewer, one or two words of a passphrase, a piece from the middle of a password made of words
  (`lle-Harb` of `Gazelle-Harbour-1963`), and any cut copy of one that is letters only. So a caller that cuts a secret
  into such pieces shows it, and a secret learned in two halves is found only in part.
- 4 or 5 characters that are only letters or only digits (`4821`), everyday words (`production`), paths and file names.
- Words, dates, addresses and `Summer2024` under a name that does not sound secret.
- A value of words written backwards, with letters of another alphabet that look the same, with swapped letters (rot13),
  as octal escapes or as binary digits.
- A user, host, database or date beside a password stays readable.

**Denied text:** a copy that is reworded, or shorter than 47 characters, can show. So can a line under 8 characters
when the denied text has longer ones.

**Hidden although harmless:**

- A setting such as `REGION=eu-west-1`, and hashes of 16, 32 or 64 characters with no file name or `sha256:` beside
  them. Checksums beside a file name and pod names pass.
- Lists of codes under a heading such as "Recovery codes".
- Some numbers and names in text about logins ("password reset for user 10482"), and a file name right after
  `password`.
- Any text that shares 47 characters in a row with a withheld line is withheld whole.

In five real sessions 1.8% of the words that people and agents wrote were hidden, real secrets included: 1,638 of
89,553 (per session 2.06, 1.31, 3.72, 0.22 and 0%).

**Outside the filter:** the main agent may describe an excluded agent's work in its own words. That can't be detected.
Claude Code's own logs on disk still hold the originals. metamorph never changes them.

## Who owns which file

Two coders never edit the same file. A package that needs another's file asks the orchestrator.

| Package | Owns |
|---|---|
| Wave 0 | `docs/contracts.md`, `dist/trace/{limits,limitSources,rules,excludeConfig}.js`, `dist/frontmatterGuard.js`, the filter: `dist/trace/{safeText,learned,pieces,textForms,removals,commonWords,keyShape,passwordShape,sensitive,loginFiles}.js` and `dist/trace/secret{Calls,Compounds,Forms,Kept,Labels,Layout,Lookups,Names,Shapes4,Stated,Values,Window,Words}.js`, their tests, the shared test data (`tests/_agentsFixture.js`, `tests/_agentsCopies.js`, `tests/_secrets.js`, `tests/fixtures/overview.json`, `scripts/make-big-session.mjs`) |
| 1A Agents | `dist/trace/findSession.js`; `dist/trace/agents.js` and `tests/traceAgents.test.js` (not written yet) |
| 1B Digest | `dist/trace/{digest,logFacts,copies,readSession,steps,trace,privacy}.js`, their tests |
| 1C Chip and pane | `dist/chip/*`, `hooks/register.tsx`, `hooks/pane/*`, `types/*`, their tests |
| 1D Web look | `dist/trace/public/*`, the `STATIC` file list in `dist/trace/server.js`, `tests/traceUi.test.js` |
| 2A Overview | `dist/trace/{overview,claims,timeline,conflicts,compare}.js` and tests |
| 2B Evidence | `dist/evidence/*`, `dist/trace/history.js` and tests |
| 2C Explain and setup | `dist/explain/*`, `hooks/explain/*`, `hooks/setup/*` and tests |
| 2D Separate terminal | `dist/tui/*` and tests |
| 2E Wiring (after 2A to 2D) | `dist/trace/{live,server,cli}.js`, `dist/index.js`, `hooks/hooks.json`, `hooks/register.tsx`, `hooks/pane/*`, the views' data loading, and tests |
| 3A Propose | `dist/improve/*` except `eval/`, `hooks/improve/*`, `docs/proposal-contract.md` and tests |
| 3B Test | `dist/improve/eval/*` and tests |
| 3C Undo and upgrade | `hooks/undo/*`, `dist/config.js`, `config.jsonc` and tests |
| 3D Release (after 3A to 3C) | `dist/index.js`, `hooks/register.tsx`, manifests, `package.json`, `README.md`, `CHANGELOG.md`, `docs/` |
