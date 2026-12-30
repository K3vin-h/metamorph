# metamorph v2 contracts

The shapes and rules of the trace as it is built. The trace is **facts only**: no text from any log leaves the process, and it does
not use the text filter. `node dist/index.js trace`, the web page, the `/metamorph` pane and the separate terminal all draw from
one snapshot.

- **"Must" is tested.** "Never" has a test that tries it.
- **ms** is whole milliseconds. **start** is ms after `startedAt`. **null** is "unknown" unless a table says otherwise. An empty
  list means "none".
- No text from a log leaves the process. The only exceptions are the numbers and fixed words below.
- The names of your own agents and skills come from the disk, never from the log.

## Rules that outrank everything

1. **No log text is shown.** Text may only ever leave through the text filter, which has not passed its attack test, so no view shows any.
2. **Your limits are followed, never bypassed.** Claude Code permission rules and organization settings apply to metamorph too. Agents you exclude are not opened.
3. **Metamorph adds to your workflow and changes nothing in it.** The trace never edits your settings, hooks, permissions or `CLAUDE.md` rules.
4. **No model call.** Tracing costs zero model tokens.

| Part | Files |
|---|---|
| Reading and snapshot | `dist/trace/{findSession,readSession,facts,factsLog,checkPlan,checkResult,factsCheck}.js` |
| Time, commands, names | `dist/trace/{time,commands,names}.js` |
| Limits | `dist/trace/{limits,limitSources,rules,excludeConfig}.js` |
| Server and page | `dist/trace/{cli,server,live}.js`, `dist/trace/public/*` |
| Drawing rules and words, shared by Node and the page | `dist/chip/{flame,layout,pattern,words,sessions}.js` |
| Pane and terminal | `hooks/register.tsx`, `dist/chip/{session,scene,terminal,flameCells,cells,picture}.js`, `types/index.d.ts` |
| Made-up sessions | `dist/chip/demo.json`, `tests/fixtures/flame-{1,60}.json`, `scripts/serve-sample.mjs` |

Sections: 1 snapshot, 2 time, 3 commands, 4 names, 5 flame.js, 6 layout.js and pattern.js, 7 server, 8 pane and terminal,
9 words and sentences. Then what excluded agents' text is copied into, the limits and the text filter.

---

## 1. The snapshot

**Which logs.** The main log, `<session>/subagents/agent-*.jsonl` and `<session>/subagents/workflows/<run>/agent-*.jsonl`. A workflow
agent is an ordinary agent with main as parent, unless its log or info file says otherwise. Other folders inside `subagents` are not
read; a notice says so when one holds a log. Links and irregular files are skipped and counted.

**The journal of a run.** `<session>/subagents/workflows/<run>/journal.jsonl` is read once per build when the run has an agent log, only to learn which agents ended (2, "Status").
Its rows hold what the agents answered: only their `type` and `agentId` are used, and nothing else of them is kept, shown or put in an error. A journal that is missing, a link, not a
regular file, over 10 MB or that the rules don't allow says nothing, and so does a damaged row; with more than 1,000 damaged rows the whole journal says nothing. None of these gives a notice.

```js
// dist/trace/facts.js
buildSnapshot(mainFile, projectsRoot, options = {}) -> Promise<Snapshot>   // rejects only with FactsError
buildFacts(...)      -> (await buildSnapshot(...)).overview
buildFactsTrace(...) -> the trace of options.agent ("main" by default); FactsError("no-agent") when there is none
stillAllowed(snapshot) -> "same" | "changed" | a FactsError reason         // synchronous, see 7
newNumbers() -> { agents: Map, files: Map, logs: Map }                     // see "Numbers"; logs: section 7, "A rebuild opens"
checkFacts(tree, names) -> tree                                            // see 4
FactsError                                                                 // its reasons: see 7

Snapshot = { revision, overview, flame, traces: [Trace],     // one Trace per row of overview.agents, in the same order
  names: { agents: Set, skills: Set },                       // the name list; never sent
  policy, watch, ticking }                                   // for stillAllowed, live.js and the pane; never sent
                                                             // ticking: a segment has `end` "running"
```

`options`: what `loadLimits` takes (`dataRoot`, `pluginRoot`, `live`, `isCurrent`, and overrides for tests), `now`, `revision` and `numbers` (from `newNumbers()`), which a running server passes, and `held` and `have`,
which the pane's program passes (see 8). Without any of them `revision` is 1. `now` is read once per snapshot. **Each allowed log is opened and read once.** The earlier look at `cwd` values
stays separate. It stops at the first folder that `trace.exclude.projects` covers (`sessionFolders(file, isExcluded)`), and the build then ends with `excluded`, without
asking again. Rules of a project are known only after it, so a log that only such a rule denies is read to its end before it is refused.

**Which sessions are excluded.** Every folder of the session is asked about, in the build and in `stillAllowed`, and an unknown first folder (`undefined`, also when there is none at all) counts as one.
The ID is asked about under every name of the log (below).

**Every name.** A log, info file or journal is opened only when the rules allow these names (`mayOpenByEveryName` in `findSession.js`): its real path; the path as named below the
config folder, which is `projectsRoot` as written and may lie behind a link; every name that a link directly in `projects/`, or directly in a folder there (linked folders too), gives it or its
session's main log; and the path it was given by, to `findSession`, for it or for its session's main log. A link to `projects/` or to a folder above it names what it leads to but is not listed. Not looked for: deeper
links, names below a link to `projects/` or above it, links outside `projects/`, and hard links. The links are not looked at when no session ID is excluded, no deny or ask rule about reading is in force and every rule
could be read (before the session's folders are read: the user's and the organization's rules). Otherwise a file is not opened when a name can't be worked out: it has more than 64 link names,
one of them is not valid UTF-8, more than 2,000 links are found, a folder that can be entered can't be listed, or looking fails in another way. A build looks at the links once after reading the
session's folders; `stillAllowed` looks again each time. A path below a session's `subagents` folder is not accepted as a session.

`overview`, `flame` and each `Trace` pass `checkFacts` with `names` before `buildSnapshot` returns, and again when sent.
`Block`, `Box`, timeline rows and places (5, 6) are made from them inside the page or program. They never pass
`checkFacts`, so they may hold fractions and any key.

### Overview

```js
Overview = { version: 2, factsOnly: true, revision, startedAt, session: { id, running },
  time: { work, clock, waitingForYou, unknown, about, missing }, hidden, background,
  agents: [Row], notices: [string] }

Row = { id, parentId, depth, startedBy, name, agentType, model, status, start,
  steps, requests, time: { work, waitingForYou, waitingForAgents, unknown, about, missing } | null,
  tokens: { input, cacheRead, cacheWrite, output } | null, context, contexts: [number | null] | null,
  tools:  [{ tool, calls, failed, denied, own, missing, unknown }] | null,
  files:  [{ file, read, edited, first, label }] | null,
  skills: [{ skill, uses, first }] | null,
  errors: [{ n, tool, start }] | null,
  checks: [{ n, kind, same, ok, start }] | null }
```

| Key | Type and allowed values | null, order, meaning |
|---|---|---|
| `version` | `2` | |
| `revision` | whole number | The same in `overview`, `flame` and every trace of one snapshot |
| `startedAt` | ISO 8601 UTC with ms, years 2020 to 2100 | The earliest timed row of all shown agents. null: no row has a time |
| `session.id` | the log's file name when it is a UUID, else `"session"` | |
| `session.running` | boolean | true while any shown agent has `status` `"running"` |
| `Overview.time.work` | ms | Sum of the rows' `time.work`; rows with `time` null are left out and set `missing` |
| `.clock` | ms | Time when at least one shown agent worked (see 2) |
| `.waitingForYou` | ms | Time when no shown agent worked and main was "waiting for you" |
| `.unknown` | ms | Sum of the rows' `time.unknown` |
| `.about` | boolean | A guessed or running part is in `work` |
| `.missing` | boolean | A row has `time` null or `time.missing` |
| `hidden` | whole number | Excluded and denied agents together. Nothing else about them is anywhere |
| `background` | whole number | Calls of shown agents that went on in the background, `Agent` and `Task` calls not counted |
| `agents` | rows | main, then depth first, siblings in the order of the calls that started them, unknown parents last by number. Shown agents only |
| `id` | `"main"` or `agent-N`, N from 1 | |
| `parentId`, `depth` | an `id`; whole number, main 0 | main has `parentId` null. Otherwise both null: the parent is unknown or hidden. Agents below such an agent have a parent and `depth` null |
| `startedBy` | step number in the parent's trace | null for main, an unknown parent, or when no call is known |
| `name` | see "Display name" | never null |
| `agentType` | a built-in type or a name from the list | null: a custom agent without a name, no type logged, or main |
| `model` | rebuilt from the family and version, such as `claude-opus-5-6` | null: not recognised |
| `status` | `"running"`, `"finished"`, `"stopped"`, `"unknown"` | See 2, "Status" |
| `start` | ms | First timed row. null: none |
| `steps`, `requests` | whole numbers, how many | null: the log can't be read in full |
| `Row.time` | object | null: the log can't be read in full, or has no timed row |
| `time.missing` | boolean | A call of this agent has no known length |
| `tokens` | whole numbers | null: no request, or one whose usage is unknown |
| `context` | input + cacheRead + cacheWrite of the last request | null: unknown |
| `contexts` | the same for each request, in order | an item is null when unknown; the list is null when the log can't be read |
| `tools` | most `own` first, then most calls, then by label. Each entry also has `missing`: a call of that tool has no known length, and its boxes and rows say so; and `unknown`: how many of its calls have the outcome `unknown`, so "0 failed" reads `0 failed, 1 unknown` | null: the log can't be read. `failed` never counts denied calls. `own`: the sum of `own` of its segments with `doing` "tool", so 0 for `Agent`, `Task`, `AskUserQuestion` and `ExitPlanMode`. "model" work plus all `own` = `time.work` |
| `files` | by `file` | One entry per file. A `Glob` path is never one; a `Grep` path is one only when its result shows it: numbered lines without a file name, or a list of exactly that one file. A logged folder over 4,096 characters is taken as none when a call's paths are resolved. `file`: number from 1. `read`, `edited`: uses. `first`: step. `label`: `"logged"` when any use is logged, else `"inferred"` |
| `skills` | by `first` | One entry per different skill. `skill`: a name from the list, else `"name not shown"` (then several entries can read the same) |
| `errors` | by `n` | Failed calls and API errors. `tool`: label; null is an API error. Denied calls are not here |
| `checks` | by `n`, then by place in the command | Denied calls are left out. `kind`: `test`, `build`, `lint`. `same`: see 3. `ok`: true, false, or null for "result unknown" |
| `notices` | sentences | The sentences of `NOTICE` in `limits.js` and the fixed ones of `factsCheck.js`. One of them is `Your agent and skill names are not shown, because this session's rules can't all be read.` It is there when `limits.contents` is false and `trace.names` is true. Shown behind the "i" |

**A log that can't be read in full** (read error, shrunk, over 200 MB, a line over 50 MB, calls that name more than 40 million characters of paths, a damaged line; a cut last line is excused while the log is recent; a main log over a size limit is refused as `too-large`): that row has null for `start`, `steps`, `requests`, `time`, `tokens`,
`context`, `contexts`, `tools`, `files`, `skills`, `errors`, `checks`; its flame entry has `segments` null; its trace has
`steps` and `requests` null.

**Display name.** main is `main`. Otherwise the base is `agentType`, or `custom agent`. When more than one shown agent has
the same base, each gets a space and a number after it, in the order of their `agent-N`: `Explore 1`, `Explore 2`. A name
from the list that equals `main` counts as no name. **A person never reads a bare `agent-N`,** in no view, sentence, label for screen readers
or error: it is only an id in data, keys and addresses. `trace.exclude.agents` compares the logged ids, so `agent-3` there would mean another agent.

### Numbers

`agent-N` goes to shown agents only: sorted by the time of their first row (none: last), then by logged ID as plain text.
Files are numbered from 1 by their first successful use: time, then agent number (main is 0), then step, then place in the
call. When `options.numbers` is given, a key that has a number keeps it, and new ones get the next higher number. The maps
hold hashes of IDs and paths, never the text. A failed build changes nothing in them. A followed session keeps the new numbers only of a result it uses. New terminal starts new ones when what may be shown changed (8).

### Flame

```js
Flame = { version: 2, factsOnly: true, revision, session: { id, running }, startedAt,
  agents: [{ id, segments: [Segment] | null }],      // the order of overview.agents
  waitingForYou: [{ start, ms }],                    // main's stretches of "waiting for you": in order, never overlapping
  notices: [string] }
Segment = { doing, tool, start, ms, own, n, failed, end }
```

| Key | Values |
|---|---|
| `doing` | `"model"`, `"tool"`, `"waiting for you"`, `"waiting for agents"`, `"unknown"` |
| `tool` | the tool label for a call, else null |
| `start` | ms after `startedAt` |
| `ms` | **How long it took.** For Timeline, and for "how long this call took". Waiting calls can overlap others, so never add up `ms` |
| `own` | **Its share of the agent's time.** For Flame, bars and totals. Never use one for the other |
| `n` | the step: the call, or for "model" the reply it led to. null for the rest |
| `failed` | boolean; true only for a failed call, not for a denied one |
| `end` | `"known"`, `"guessed"`, `"running"` |

Order: `start`, then `n` (null last). Zero-length calls are kept, with `ms` and `own` 0. Other zero-length segments are not
made.

### Trace

```js
Trace = { version: 2, factsOnly: true, revision, session: { id, running }, agent,       // agent: its id
  steps: [Step] | null, requests: [Request] | null, notices: [string] }
Request = { n, start, input, cacheRead, cacheWrite, output, context }
Step = { n, type, turn, request, start, ms, own, end, outcome, segment, tool, command, program,
  files: [{ file, action, label }], skill, agent, background, checks: [{ kind, same, ok }], lines }
```

| Key | Values | null |
|---|---|---|
| `Request.n` | from 1, by the time of its first row | |
| the four counts, `context` | whole numbers | All five null: usage unknown |
| `Step.n` | from 1, by time (see 2). **The same number everywhere** | |
| `type` | `prompt`, `notice`, `reply`, `tool`, `skill`, `subagent`, `error` (an API error), `summary` | |
| `turn` | How many `reply` steps there are up to and including this one. 0 before the first | |
| `request` | `Request.n` | Not part of a request |
| `start` | A call: its time. A reply: the start of its first "model" segment, else its row's time | No time logged, or it started a hidden agent |
| `ms` | A call: its segment's `ms`. A reply or API error: the sum of the `ms` of its segments, 0 without one | All other types; unknown length; a hidden agent |
| `own` | the same with `own` | when `ms` is null |
| `end` | as in Segment; for a reply the last one's | when `ms` is null |
| `outcome` | `ok`, `failed`, `denied`, `unknown` | Not a call. An API error has null too |
| `segment` | index into this agent's `segments`; for a reply the first | No segment |
| `tool` | tool label | Not a call |
| `command`, `program` | see 3 | Not a `Bash` call; `program` also when nothing matched |
| `files` | Successful calls only, in the order of the call. `action`: `read`, `edited`. `label`: `logged`, `inferred` | never; empty for none |
| `skill` | a name from the list or `"name not shown"` | Not a skill step |
| `agent` | an `id`, or `"hidden"` | Not a `subagent` step, or no log is known for the call |
| `background` | boolean | never |
| `checks` | Empty for none and for a denied call | never |
| `lines` | `{ added, removed, read }`, each a whole number or null | The result has no such field |

How steps are made:

- **One `reply` step per request,** at its first row, whether it holds text or not. Rows that share a request make no second
  one.
- **Requests:** `message.id`, `requestRef` and `requestId` of one row name one request, and a later row that carries names of two entries joins them; two different `message.id`s are never joined, and the last readable usage counts. A `<synthetic>` row makes a `reply` step and an API error an `error`
  step, both with `request` null and without a `Request`. So they never change `requests`, `contexts` or `tokens`.
- One step per tool call. **A result makes no step.**
- A row whose `uuid` was seen before in this log is skipped whole.
- Prompts, notices, slash-command skills (`type` `skill`, `tool` null), API errors and summaries each make a step.
- **Outcome,** the first that fits: `denied`: the result row has `toolDenialKind`. `failed`: the result is an error. `unknown`: no matched
  result, or the call went to the background, or it was interrupted. Else `ok`.
- **`background`** is true when the outcome is neither `denied` nor `failed`, and the call has `run_in_background: true` or the result has
  `toolUseResult.backgroundTaskId`.
- **`lines`** come from `toolUseResult` only. `structuredPatch`: lines that start with `+` or `-` in its hunks are `added`
  and `removed`. A new file (`type` `create`): the lines of `content` are `added`, `removed` is 0. `file.numLines` is `read`.
  Successful calls only. Never open a file for them.

### Fixed words in the data

Tool labels, built-in agent types, step types, model labels and notices: the lists in `factsCheck.js`. Also: the words and
programs of 3; `name not shown`; `custom agent`; `hidden`; and the values in the tables above. All other words on screen are
made in `words.js` (9) and never travel.

## 2. Time

One pure file, `dist/trace/time.js`. It knows no log format. **This is the whole boundary between the reader and the calculator:**
`factsLog.js` makes the input, `facts.js` uses the output, and neither side needs the other to test.

```js
sweep({ now, running, below, moments: [Moment], calls: [Call] })
  -> { first, stop, segments: [Segment without `failed`], forYou: [{ start, ms }], calls: [CallTime], missing }
hasOpenCall({ moments, calls }) -> boolean     // a call with a `start` that would end `running` (see "A call's end")

Moment   = { kind, at, order: [row, block], request, n, finishes }
Call     = { n, request, start, order: [row, block], tool, hidden, result: { at, order: [row, block] } | null }
CallTime = { n, ms, own, end, segment }        // in the order of the input; all null but `n` for a call without a segment
```

- `below`: the log is a subagent's, not main's.
- All times are absolute whole ms, in and out. `facts.js` subtracts `startedAt` and adds `failed` from the call's outcome.
- `order`: the row's place in the log and the block's place in the row, both from 0. Numbers sort by `row`, then `block`.
- `request`: any value that is equal for rows of one request, else different. A row without a request (synthetic, API error) gets one of its
  own. null for moments that are no reply. It is private and is not the number in `Request.n`.
- `n`: the step, already numbered. A `reply` moment has the step of its request, so several can share one. null for `result` and `other`.
- `finishes`: for a `reply`, the row's `stop_reason` is `end_turn` or `stop_sequence`. For a `result`, it is that of a successful
  `SubagentHandback` call: the agent handed in its report, neither refused nor failed. False for all other kinds.
- `tool`: the tool label. `start` null: the call has no time.
- `first`, `stop`: the span. No moments: both null, no segments, and the row's `time` is null.
- **Matching results to calls, repeated IDs and repeated rows are the reader's work.** Ends, shares and states are `time.js`'s. A result without a
  valid time gives the outcome, but `result` is null.

### Moments and calls

Only rows with a valid time make moments. One for each row, but one for each block of a row with tool results:

| `kind` | Which rows |
|---|---|
| `reply` | every `assistant` row, API errors and `<synthetic>` ones too |
| `prompt` | a user row or queued command that is a human prompt in main's log |
| `notice` | notices, agent messages and queued notices. **In a subagent's log every prompt is one too:** its prompts come from other agents |
| `cut` | "[Request interrupted by user"; in main also the output of a local command (`<local-command-stdout>` or `stderr`, in a user or a system row) that follows its `<command-name>` row with no reply between, when no reply is owed; it counts at the time the command was typed |
| `result` | a tool result |
| `other` | a user row with `isCompactSummary`: the summary of a compaction |

**An agent begins with its first `user` or `assistant` row that has a time.** A new subagent's log can begin with queued messages from hours before
it existed. An `attachment` with an earlier time, wherever it stands in the log, makes no moment, no step and no start, in main too.

In a subagent's log, an `isMeta` row without an origin is a message, so a `notice`, when no reply has come since the last one that finished.
Queued notices and prompts in between don't change that.

No moment: the output of a local command that makes no `cut`, a skill's body, internal rows (`isMeta`) that make no step, a compact boundary, every other row type.

**Order:** time, then `order`. A result that is earlier than its call counts at the call's start, right after the call. Steps are numbered in the same
order. A step without a time stands behind the step before it in the log.

**A call's end,** the first that fits:

1. **It has a `result`:** the later of its time and the call's start. `known`. Also when a prompt came in between.
2. **A later `reply` of another request, with no `prompt`, `notice` or `cut` between the call and it:** that reply. `guessed`.
3. **No later `reply` of another request, no `prompt`, `notice` or `cut` after the call, and the agent is running:** `now`, never before the last moment. `running`.
4. **Else the length is unknown.** The call is **lost**: no segment. It is lost up to the first `prompt`, `notice` or `cut` after it, else to the end.

A lost call or one without a time makes `missing` true. "Later" is by the order above.

`Agent` and `Task` calls wait for agents, in the foreground or the background. `AskUserQuestion` and `ExitPlanMode` calls wait for you. All other
calls are **tools**.

### The sweep

State starts as `none`. Go through the moments. After all moments of one time are handled, the interval up to the next time (half-open: the start
belongs to it, the end doesn't) gets **the first answer that fits.** Two marks stand beside the state:

- **idle:** no reply has come since the last one that finished, a report, or (in main) an interruption or a local command. Prompts and notices, queued ones too, can be
  logged for an idle agent for hours. Its silence is not work and not unknown until a reply shows otherwise.
- **cut** (main only): the last of these moments was an interruption or a local command's output. You are the next to act.

1. **A tool is open.** Open tools share the interval: `floor(length / count)` each, and one more ms for the earliest calls until nothing is left.
   Waiting calls get nothing.
2. **A waiting call is open.** The earliest one gets the whole interval.
3. **A call is lost here.** "unknown".
4. **cut,** and it ends with a `prompt`: "waiting for you". With a `notice`: "waiting for agents".
5. **idle,** and it ends with `other`, the summary of a compaction: "waiting for you", below main "waiting for agents". The summary changes nothing.
6. **The state is `owed`:**
   - idle, and it ends with a `prompt`: "waiting for you" (only main has prompts).
   - idle, and it ends with a `notice`, longer than `MAX_SILENT_MS`: "waiting for agents". So does the last interval of a running idle agent, up
     to `now`, when a notice was the last thing logged.
   - it ends with a `reply` or `cut`, or with a `notice` and is at most `MAX_SILENT_MS` long: "model".
   - else "unknown".
7. **The state is `finished`,** and it ends with a `prompt`: "waiting for you". With a `notice`: "waiting for agents". With a `reply` of the request
   that finished, or with any `reply` after a report: "model". With anything else: "unknown".
8. "unknown".

`MAX_SILENT_MS` is 10 minutes (600,000 ms). A notice comes whether or not the model is working, so a longer silence that ends with one is
"unknown" as a whole (for an idle agent "waiting for agents"): nothing shows that the model worked. A reply does show it, so an interval that ends with a reply has no limit.

"Ends with" is the first moment at the end time. "Open" means start ≤ interval start < end. "Earliest" is by `start`, then `order`.

| Moment | State after it |
|---|---|
| `prompt`, `notice`, `result` without `finishes` | `owed`; idle unchanged; not cut |
| `result` with `finishes` | `finished` when no call is open at that time, then idle and not cut; else `owed` |
| `reply` | `finished` when `finishes` and no call is open at that time; else `owed`. idle exactly when `finished`; not cut |
| `cut` | unchanged; in main idle and cut |
| `other` | unchanged |

**The end.** The span is from the first to the last moment. When the agent is running, and a call is open or the state is `owed` and not cut, one more interval
runs up to `now`; without an open call it is "model", `running`, with `n` null.

**Segments.** One for each call that isn't lost: `ms` is end minus start, `own` is what the sweep gave it. Answers 3 to 6 make a segment with `ms` equal
to `own` and `tool` null; neighbours that touch and have the same `doing`, `n` and `end` are joined. `end` is `known` but for the last interval of a
running agent. The `n` of "model" is the step of the first `reply` moment at or after the interval's end. **A hidden call makes no segment;** what the
sweep gives it becomes "waiting for agents" with `tool` and `n` null.

**`forYou`** are the intervals that got "waiting for you", from answers 2 and 5, touching ones joined.

**It must hold:** the sum of `own` over all segments is exactly the span; 0 ≤ `own` ≤ `ms`; the sum of `forYou` is the sum of `own` of "waiting for you".

### Totals

- `work` = sum of `own` where `doing` is "model" or "tool". The two waiting numbers and `unknown` in the same way. So work + waitingForYou +
  waitingForAgents + unknown = span.
- `about` = one of the segments in `work` has `end` other than `known`. "at least" and "about": see 9.
- **At work:** the union of [start, start + ms) over an agent's "model" and "tool" segments. `clock` is the length of the union over all shown agents.
- `Flame.waitingForYou` is main's `forYou`. Overview `waitingForYou` is its length without the moments when a shown agent was at work. Never use the
  `ms` of a waiting call for this: it can overlap other waiting (example M).
- **Permission waits are inside the tool's time.** Where a tool's time is explained, say so (9).

### Status

Recent: the log changed less than `RUNNING_MS` ago. The meta file's `stoppedByUser` and `finished` count only when the agent has no moment later than
2 seconds after the meta file's change time. Then: stopped, finished. Then `finished` for a workflow agent whose latest row in its run's journal is a
`result`, when the agent has no moment later than 2 seconds after the journal's change time; a later row, such as `started` when a run is resumed,
takes that back. Rows have no time of their own, and how a failed or skipped agent is recorded is not known, so nothing else is read
from them. Then, when the call that started the agent has a result and the agent has no moment more than 2 seconds after it: `finished` for `status` "completed", `unknown` for an error or a foreground result without a status; a
background launch says nothing. Else recent is `running`. main has no meta file. An agent that
is started again keeps its number.

A log does not change while a call is open. So an agent that isn't recent is still `running` when it has an open call (`hasOpenCall`) and one of these
holds: an agent it started, directly or not, is running (for main: any other agent); it is main of the pane's own session (`isCurrent`); or its log
changed less than `OPEN_CALL_MS` (15 minutes) ago. Else `unknown`.

### Worked examples

Times in ms from the first row, as `start + ms`. "work, waiting, unknown" add up to the
span. P prompt, N notice, R reply, X result. R* finishes (`end_turn`).

**A. Parallel tools.** P 0; R 4000 with Read, Bash, Bash; X 5000, 7001, 12001; R* 15001.

| Segment | ms | own |
|---|---|---|
| model 0 | 4000 | 4000 |
| Read 4000 | 1000 | 334 |
| Bash 4000 | 3001 | 1334 |
| Bash 4000 | 8001 | 6333 |
| model 12001 | 3000 | 3000 |

4000–5000 is shared by three: 334, 333, 333. 5000–7001 by two: 1001, 1000. The rest is the last call's. Work 15001.

**B. Missing result.** P 0; R 2000 with Bash.
- Then R* 9000: model 0+2000, Bash 2000+7000 **guessed**. Work about 9000.
- Then nothing, agent running, `now` 10000: model 0+2000, Bash 2000+8000 **running**.
- Then P 8000 and nothing more, not running: model 0+2000, no box for Bash, unknown 2000+6000. Work at least 2000. The time after the call is unknown up to the prompt, not guessed.

**C. Background call.** P 0; R 3000 with Bash; X 3200 (went to the background); R* 5200; N 65200; R* 68200.
model 0+3000, Bash 3000+200, model 3200+2000, waiting for agents 5200+60000, model 65200+3000. Work 8200, waiting 60000.

**D. Prompt while a tool is open.** P 0; R 2000 with Bash; P 5000; X 9000; R* 11000.
model 0+2000, Bash 2000+7000 known, model 9000+2000. Work 11000. The prompt changes nothing.

**E. Notice in the middle of a reply.** P 0; N 5000; R 8000 (no `stop_reason`); N 9000; R* 12000 (same request); P 20000;
P 23000; R* 25000.
model 0+12000 (one segment, one step), waiting for you 12000+11000, model 23000+2000.
Work 14000, waiting 11000. Nothing replied between the two prompts, so the agent was still idle.

**F. Restarted agent** (a subagent's log). P 0; R* 6000; agent message 126000; R* 130000.
model 0+6000, waiting for agents 6000+120000, model 126000+4000. Work 10000, waiting 120000. Same number, same row.

**G. Equal times.** P 0; R 1000 with Read; X 1000; R 1000 (next request) with Bash; X 3000; R* 3000; P 3000; R* 4000.
model 0+1000, Read 1000+**0**, Bash 1000+2000, model 3000+1000. Work 4000. The replies at 1000 and 3000 have `ms` 0.

**H. Agent call beside a tool.** P 0; R 2000 with Agent (foreground) and Bash; Bash's X 6000; Agent's X 12000; R* 13000.
model 0+2000, Agent 2000+10000 with own 6000, Bash 2000+4000 with own 4000, model 12000+1000. Work 7000, waiting 6000.
If that agent is hidden: no Agent segment; instead waiting for agents 6000+6000 with `n` null. The totals are the same.

**I. Overlapping agents.** main works 0–10000. Explore 1 works 2000–8000, Explore 2 works 4000–14000.
Work 10000 + 6000 + 10000 = 26000. Clock 14000.

**J. Result before its call** (rows out of order). P 0; X 3500; R 4000 with Read; R* 6000.
The result counts at 4000. model 0+4000, Read 4000+0, model 4000+2000. Work 6000.

**K. No `stop_reason` in the log.** P 0; R 3000; P 60000; R 62000.
model 0+3000, **unknown** 3000+57000, model 60000+2000. Text alone doesn't finish a reply, so this isn't waiting for you.

**L. Result and prompt at the same time.** P 0; R 2000 with Bash; X 5000 and P 5000, in either order; R* 7000.
model 0+2000, Bash 2000+3000 known, model 5000+2000. Work 7000.

**M. Two waiting calls at once.** P 0; R 1000 with Agent, then AskUserQuestion; Agent's X 2000; the question's X 5000; R* 6000.
model 0+1000, Agent 1000+1000 with own 1000, AskUserQuestion 1000+4000 with own 3000, model 5000+1000. Work 2000, waiting 4000. `forYou` is 2000+3000.
Do both return at 5000, then Agent's own is 4000, the question's 0, and `forYou` is empty.

**N. No result, then a restart** (a subagent's log). N 0; R 2000 with Bash; no result; N 100000; R* 104000.
model 0+2000, **unknown** 2000+98000, model 100000+4000. Work at least 6000. A guess up to the reply would show 102 seconds of Bash that nobody saw.

**O. Notice between two parallel results.** P 0; R 2000 with Read and Bash; Read's X 3000; N 3500; Bash's X 5000; R* 6000.
model 0+2000, Read 2000+1000 with own 500, Bash 2000+3000 with own 2500, model 5000+1000. Work 6000. The notice changes nothing.

**P. A report, and a restart hours later** (a subagent's log). N 0; R 2000 with SubagentHandback; X 2100 (the report is taken); agent message
7202100; R* 7205100.
model 0+2000, SubagentHandback 2000+100, waiting for agents 2100+7200000, model 7202100+3000. Work 5100, waiting 7200000. Had the reply come
right after the result, that time would be "model".

**Q. A notice after a long silence.** P 0; R 2000 with Bash; X 3000; N 603001; R* 605001.
model 0+2000, Bash 2000+1000, **unknown** 3000+600001, model 603001+2000. Work 5000, unknown 600001. With N at 603000 the stretch is 600000 long
and still "model".

**R. Idle, with queued notices.** P 0; R* 1000; N 2000; N 7202000; N 7203000; R* 7204000.
model 0+1000, waiting for agents 1000+7201000, model 7202000+2000. Work 3000, waiting 7201000. The last notice stretch is short, and the one to
the reply is "model" at any length.

**S. It replied, then silence.** P 0; R* 1000; P 2000; R 3000; N 7203000; R* 7204000.
model 0+1000, waiting for you 1000+1000, model 2000+1000, **unknown** 3000+7200000, model 7203000+1000. A reply is owed, so it isn't idle.

**T. A compaction after a finished reply.** P 0; R* 1000; summary 7201000; N 7202000; R* 7203000.
model 0+1000, waiting for you 1000+7200000, waiting for agents 7201000+1000, model 7202000+1000. The summary leaves the state `finished`. In a
subagent's log the first wait is for agents too.

**U. After an interruption** (main). P 0; R 1000; interrupted 2000; P 9000; R* 10000.
model 0+2000, waiting for you 2000+7000, model 9000+1000. With a notice in place of the second prompt: waiting for agents. In a subagent's log an
interruption changes nothing.

**V. Queued messages from before the agent existed** (a subagent's log). Queued at -7200000; its task at 0; a second queued row at -3600000, after
the task in the log; R* 4000. The queued rows make no moment and no step: model 0+4000. Its start and the span begin with the task. Work 4000.

---

## 3. What a command did

`dist/trace/commands.js`: `commandOf(text, hasFailed = false) -> { command, program }`, `bothOf(text)` (the two of them in a list: worked, failed), `COMMANDS` (Set of words), `PROGRAMS` (Set of names), `partsOf(text)`
(the top-level parts; null when constructs don't pair up).
`hasFailed`: the call ended in an error, or how it ended isn't known. Also `NOT_RUN`, "A command that didn't run", with `program` null: what
the reader puts for a call the user refused, or one that failed without `Exit code N` or `Command timed out` at the start of its
result and was not interrupted. A hook that blocks a call is such a failure.
An error that is only `[Request interrupted by user for tool use]`, or a cancelled parallel call, may or may not have run: `Ran a command`,
`program` null, its checks' results unknown. A call that didn't run has no checks.
`factsCheck.js` imports both sets. Only for the `Bash` tool. No match: `{ command: "Ran a command", program: null }`.

**Parts.** A command is split at the top level into simple parts, by `;`, newline, `|`, `|&`, `&&`, `||` and `&`. A loop, `if`, `case`,
function, `{ }` or `( )` group, `[[ ]]`, `((`, and a command with a heredoc are not looked into: each is one unknown part. `$(...)`
and backticks are not looked into either; a quote, group or heredoc that is never closed, or `<<''`, is no match for the whole command; a command keeps its description when they are its arguments, and a setting that runs
one (`X=$(ls)`) is an unknown part. Text over 10,000 characters, or a heredoc delimiter the tokenizer would read wrongly (`<<"E F"`,
`<<E"O"F`): no match for the whole command.

**The rule for one part.** It uses `tokenize` of `shellFiles.js`, after putting a space into every `((` and making a lone carriage
return part of its word. Every "no match" below makes the part unknown.

1. Any operator left except an output redirect (`>`, `>>`, `>|`, `>&`, `&>`, `&>>`): no match. Drop each redirect with the word after it. No word
   after it: no match.
2. Take off `NAME=value` words at the start (`/^[A-Za-z_]\w*=/`), then `timeout N` (`N` may end in `s`, `m`, `h`, `d`). A setting that is marked as
   quoted: no match, because the whole word may have been quoted (`'A=b' npm test` runs no test).
3. The first word is the program. It must be plain: not quoted, nothing the shell expands, no `/`, and exactly a program in the table (`Map`, not an
   object key). Else no match.
4. `--help` or `--version` anywhere before a `--`: no match.
5. For `git`, take off `-C WORD` and `--no-pager`. For `npm`, `pnpm`, `yarn` and `bun`, take off `-s` and `--silent`, and one `run`; remember the `run`.
6. The next word chooses the row. It must be plain and equal exactly; `-m X` looks at two words. `-h` or `-V` anywhere after it: no match.
7. No such row: the program's "any" row, when it has one and `-h` or `-V` isn't the only word after the program. No row: no match, and no program.

A row whose words claim a result (tests, build, lint, types, installed, removed, sent, saved) has a short list of options and
arguments known to still do it, in the code. Anything else is no match, and so is any setting but `CI`, `NODE_ENV`, `FORCE_COLOR` and
`NO_COLOR` before it. `find` with `-delete` or `-exec`, `fd -x`, `git checkout --`, and `git merge`, `rebase` or `cherry-pick` with `--abort` or `--quit`
are no match.

**The telling part.** `cd`, `echo`, `printf`, `export`, `set`, `true`, `sleep`, a setting alone, and after a pipe `head`, `tail`, `grep`, `sort`, `wc`,
`sed -n`, `awk`, `cut`, `tr`, `uniq`, `jq`, `cat`, `less` and `xargs` with none or one of these (or `echo`) are helpers: they count only when no other
part has a description. A helper that runs `$( )` or backticks, writes to a file, or is a `sed` with a `w` command adds ` and more`.
A pipe is described by its first part. Of the described parts the most telling one gives words and program,
in this order, the first of equals: tests; build; lint; types; installed or removed packages; sent the work; saved the work; other git
changes; started the app, processes or containers; changed files; ran a script; checked changes; searched; read or listed files; the
rest. When another part that is no helper is unknown or has other words, the words end in ` and more`. No described part: `Ran a command`.

**Only what surely ran is claimed.** A part with claiming words is not the telling one when:

- it follows `||` in its list, or its list is sent to the background with `&`;
- it follows `&&` (after anything but `cd`, `export`, `set`, `true` or a setting) and `hasFailed` is true, a later `;` or newline starts another
  list, or a later `||` follows: the command can then end well without it;
- an `exit`, `return` or `exec` stands before it, anywhere.

After an `exit`, `return` or `exec` (with a program) that surely ran, no later part is the telling one. After one that may not have run
(`cd x || exit 1`, inside a construct) a later part is told only with words that say nothing changed: checked changes, searched, read,
listed, worked on text, compared, printed, waited.

A text whose constructs don't pair up (an open `(`, `{`, `if`, `for`, `while` or `case`, a stray `fi`, `done`, `esac`, `}`, `)`, `then` or
`do`) is `Ran a command` as a whole: bash runs nothing of it.

Known limit: `cd` counts as sure, so `cd /missing && npm test; echo done` is described as if the folder were there.

After `set -e`, a part with an earlier part that can fail before it, on any line, is not the telling one when `hasFailed` is true:
the command may have stopped there. Each line is still its own list, because a failed `a && b` does not stop it.

Claude Code reports no error for exit code 1 when the last command is `grep`, `rg`, `find`, `diff` or `test` (`[`). When one ends the
command, it counts as `hasFailed` for what follows `&&` or `set -e`.

**Words that say it worked** (`Saved the work`, `Sent the work`, `Installed packages`, `Removed packages`) stand only when `hasFailed` is
false, nothing but `&&` follows the part, and no such quiet command ends a command it is not alone in. Else they are `Tried to save the
work`, `Tried to send the work`, `Tried to install packages`, `Tried to remove packages`.

**After `run`** only `test`, `build`, `lint`, `typecheck`, `start` and `dev` count: any other word is the name of somebody's script (`npm run install`).
**`npm` without `run`** has no `build`, `lint`, `typecheck` or `dev`.

| Program | Next word | Words |
|---|---|---|
| `npm` `pnpm` `yarn` `bun` | `test`, `t` | Ran the tests |
| the same | `build` | Ran the build |
| the same | `lint` | Ran lint |
| the same | `typecheck` | Checked types |
| the same | `install`, `i`, `ci`, `add` | Installed packages |
| the same | `uninstall`, `remove` | Removed packages |
| the same | `start`, `dev` | Started the app |
| `npx` | `jest`, `vitest`, `mocha`, `playwright test` | Ran the tests |
| `npx` | `eslint` / `tsc` | Ran lint / Checked types |
| `jest` `vitest` `mocha` `pytest` `ctest` | any | Ran the tests |
| `eslint` `flake8` | any | Ran lint |
| `ruff` | `check` | Ran lint |
| `tsc` `mypy` | any | Checked types |
| `node` | `--test` / a script | Ran the tests / Ran a script |
| `python` `python3` | `-m pytest`, `-m unittest` / `-m pip` / a script | Ran the tests / Worked with packages / Ran a script |
| `ruby` `deno` `tsx` `bash` `sh` `zsh` | a script | Ran a script |
| `pip` `pip3` `brew` `apt` `apt-get` | `install` / `uninstall`, `remove` | Installed packages / Removed packages |
| `cargo` `go` | `test` / `build` / `run` | Ran the tests / Ran the build / Ran a script |
| `cargo` | `clippy` | Ran lint |
| `make` (after any `-jN`) | `test` / `lint` / `build`, or no next word | Ran the tests / Ran lint / Ran the build |
| `cmake` | `--build <folder>` | Ran the build |
| `docker` | `build` / any | Ran the build / Worked with containers |
| `git` | `status`, `diff`, `log`, `show`, `blame` | Checked changes |
| `git` | `add` / `commit` | Prepared changes / Saved the work |
| `git` | `push` / `pull`, `fetch`, `clone` | Sent the work / Got changes |
| `git` | `checkout`, `switch`, `branch`, `worktree` | Worked with branches |
| `git` | `merge`, `rebase`, `cherry-pick` | Joined changes |
| `git` | `stash`, `restore`, `reset`, `revert`, `clean` | Set changes aside or undid them |
| `gh` | any | Used GitHub |
| `grep` `rg` | any | Searched text |
| `find` `fd` | any | Searched for files |
| `ls` `tree` | any | Listed files |
| `cat` `head` `tail` `less` | any | Read a file |
| `sed` `awk` `sort` `uniq` `cut` `jq` `wc` | any | Worked on text |
| `diff` | any | Compared files |
| `mkdir` / `touch` | any | Made a folder / Made a file |
| `rm` `rmdir` / `mv` / `cp` | any | Removed files / Moved files / Copied files |
| `chmod` | any | Changed permissions |
| `curl` `wget` | any | Asked a web address |
| `tar` `zip` `unzip` | any | Packed or unpacked files |
| `echo` `printf` | any | Printed text |
| `sleep` | any | Waited |
| `ps` `kill` `pkill` | any | Worked with processes |

- **"a script"** is `-e`, `-c` (not for `node` and `ruby`, where it only checks the syntax), or a word that doesn't start with `-`; here it may be quoted. So `node -v`, `node -c x.js` and `python` alone are no match.
- `npm run secret-name`, `npx secret-tool`, `./deploy.sh` and `/usr/bin/git status` are "Ran a command".
- Only the table's own strings are returned, never the word from the command.
- The words that claim a result (`Ran the tests`, `Ran the build`, `Ran lint`, `Checked types`, `Installed packages`, `Removed packages`,
  `Saved the work`, `Sent the work`) need every option of the command to be on that row's list of options known to still do it (`commands.js`), and
  no variable before it other than `CI`, `NODE_ENV`, `FORCE_COLOR`, `NO_COLOR`. So `--listTests`, `--dry-run`, `make -n`, `playwright install` or
  `ruff format` don't. `find` with `-delete` or `-exec`, `fd -x`, `git checkout --` and `git merge --abort` are `Ran a command`.
- So are commands that only look: `git stash list` and `git stash show`; `git add` and `git clean` with `--dry-run` or `-n` (also in a group, `-nfd`) before any `--`; and
  `cmake --build` with no word, or an option, where the folder belongs.

**Checks** have their own rules (`checksOf` and `FORMS` in `factsLog.js`). Lines of a heredoc's body are no commands; with a heredoc that
can't be read (`<<'E F'`), the command has no checks. The exit status comes first: `ok` is `true` for a known test, build or
lint command with known options whose success is the whole command's success, `false` when such a command stands alone and ends with `Exit
code` 1 to 123. A command whose constructs don't pair up has no checks, and neither has a part after an `exit` that stands on its own in a
command without constructs. So `npm test | tail` is a check of kind `test`, and its step says "Ran the tests".

**The runner's own summary** (`dist/trace/checkPlan.js` reads the command, `checkResult.js` the output) is read only for a check the exit
status leaves at null, and only when `limits.contents` is true, the call ran in the foreground to its end (not denied, interrupted, timed out
or moved to the background; a failed call needs `Exit code` 1 to 123), and the output is at most 1,000,000 characters and 20,000 lines with
nothing truncated. Only `true`, `false` or null is kept. ANSI codes are removed, and summary lines are read from column 0 (vitest, playwright and bun
indent theirs as printed), at most 200 characters each.

**Whose summary it is**, for every kind and runner. The command is at most 10,000 characters with 400 operators, and whatever else it runs:

- **One check** of the kind, on its own, in a group (`( … )`, `{ …; }`) or side by side with others (`&`), but not in a loop, `if` or
  function. Two `test` checks of node's runner, neither in a group nor beside a `&` or `||`, take two summaries in order. A script for
  several packages (workspace options) and `--watch` are never read.
- **Ran:** a check that didn't run leaves no summary to see, so what stands before it doesn't matter. With its output in a file it does, as
  the file may hold an earlier run: then no group, `&`, `||`, `exit`, `exec`, `return` or `set -e`, and `&&` only after `cd`, `export` or an assignment without `$(…)`. A "cannot overwrite" and the like in the output leaves it unread too.
- **Shows:** what follows the check, and the groups around it, in the pipe only hands on whole lines and reads no file: `cat`, `tee`,
  `tail`, `head`, `grep`, `egrep`, `rg`, `sed -n` printing, `sort`, `uniq`, `cut -c1-80` or wider, with no variable in their arguments. Or
  the check writes a literal file with `>`, `>|` or `&>` that no earlier part names, which a later such filter reads, joined by `;` or
  newline with no `cd` in between unless the name starts with `/`.
- **Nothing saved is printed:** no part reads a file that is not source by its extension (`.js .cjs .mjs .jsx .ts .tsx .py .css .json .html`)
  or the output of a check that surely ran (`cat`, `tail`, `head`, `grep`, `sed`, `awk` and the like, `<`, `$(cat …)`, `find -exec`, `xargs`), searches a
  whole folder, or shows history or kept output (`git show`, `log`, `blame`, `cat-file`, `reflog`, `gh`, `journalctl`, `docker logs`,
  `tmux capture-pane`, a reader over `ssh`). `git diff` marks every line, so it may stay.
- **One summary** of the runner in the output (two for two test checks), no `cd:` error, and for a file read back no "no such file".

**What it says.** A package script or `make` takes any test runner below; `node --test`, `jest`, `vitest`, `pytest`, `unittest` and
`playwright` take only their own. Two runners' summaries are null.

- **node:** one `pass N` and one `fail N` line, and at most one each of `tests`, `cancelled`, `skipped` and `todo`, in the runner's order.
  `false` when `fail` or `cancelled` is 1 or more. `true` when `fail` is 0, `pass` is 1 or more and nothing was cancelled: `cancelled 0`
  shows, or `tests N` shows and equals pass plus the skipped and todo that show. A failed hook of a suite is in no count, only its line
  tells (`✖`, or `not ok` with `#`), so `true` also needs `suites 0`, or a pipe that would let that line through: with `ℹ`, one that keeps the
  start, or the end, of the output (`cat`, `tee`, `sort`, `uniq`, `cut` and `head`; `cat`, `tee` and `tail`), or a `grep -E` that also looks
  for a bare `✖` (`✖` or `^✖` as one of its alternatives, with nothing after it); with `#`, only the first six.
- **Others:** `false` on a failure count of 1 or more (vitest `Tests` or `Test Files` failed; jest `Tests:` or `Test Suites:` failed; pytest
  `failed` or `error`; playwright `failed`; unittest `FAILED (failures=N)` or `errors=N`; bun `N fail`). `true` only with no failure and a
  passed test proven: vitest's `Test Files` and `Tests` lines each adding up, no `Errors` line; jest's `Test Suites:` and `Tests:` lines each adding up;
  pytest's one summary line; playwright's `Running N tests` with counts adding up to N; unittest's `Ran N tests` and `OK` with fewer than N
  skipped; bun's `0 fail` and `Ran N tests across` adding up. vitest, playwright and unittest also need the end of the output (no filter, or
  only `cat`, `tee`, `tail`).
- **Never a passed test check:** a line that shows a failure beside the summary (`✖`, `not ok`, `test at`, a stack line, an assertion field,
  `error TS`, eslint errors, `npm error`, `npm ERR!`, `ELIFECYCLE`, `error Command failed`, `error: script`), coverage named in the command
  or shown in the output (a limit can fail a run whose tests all passed), after the summary of a package script a common tool's failure line (`[warn] `, `Error: `, `does not meet`, `Found 1 error`, `Build failed`
  and the like) or, when nothing stands after the check, any word for a failure but `0 errors`, or a call that failed at all.
- **The limit of a test check:** it says what the one visible runner summary says, so a script that also runs a second runner whose output
  was filtered away is not seen; the same goes for what a silent (`-s`) or filtered script doesn't say.
- **Lint and build:** `error TS<number>` is `false` (tsc, package lint and build; null for a package script beside another check, whose
  errors they may be). eslint `✖ N problems (E errors, W warnings)` (eslint, package lint) is `false` when E is 1 or more; `true` when E
  is 0, only for eslint itself (a script may go on), with no `--max-warnings` and no "too many warnings". vite (package build): `error
  during build` is `false`; one `✓ built in` is `true` with the end of the output and no line saying error or fail. A build or lint by a package script or `make` that ran silently, or without the end of its output, is never `true`, and neither is one with a package error line. Silence is never a
  pass. Other tools have no summary that is read.

**`same`:** checks are the same when `kind`, the row's `cwd` and the command, trimmed, are equal. Compare hashes. The numbers
start at 1 in each agent, in order of first use.

---

## 4. Names

```js
// dist/trace/names.js
loadNames({ configRoot, projects, limits }) -> { agents: Set, skills: Set }   // whole names; never throws
nameFolders({ configRoot, projects }) -> [path]                               // for live.js to watch
match(set, logged) -> name | null                                             // the string from the set
wholeSkill(folder) -> string                                                  // the key of a slash-command skill
```

`trace.names` false: both sets are empty and nothing is listed. `limits.names` (boolean) carries the setting.

**Places, in this order.** `projects` are the session's own project folders: `settingsDirs(folders[0]).dirs`.

| Place | Entry | Name | Links |
|---|---|---|---|
| `<config>/agents`, `<config>/skills` | file `*.md`; folder | `reviewer`; `check` | allowed: the folder, and an entry that leads to a file or folder. The name is the link's own |
| `<project>/.claude/agents`, `/skills` | same | same | refused at every level from `.claude` down |
| `<config>/plugins/cache/<marketplace>/<plugin>/<version>/agents`, `/skills` | same | `<plugin>:reviewer` | refused at every level from `plugins` down |

- Ask `limits.withholds(path)` for each folder before listing it and for each entry before taking its name. Yes: skip it.
- Every name must match `/^[a-z0-9-]+(?::[a-z0-9-]+)?$/` and have at most 64 characters. So names with capitals, dots or `_`
  stay unnamed.
- Entries are taken in the order of the table, sorted by name inside a folder. After 1,000 names in all, stop.
- A folder that can't be read is skipped without a notice. No file is opened.

**Matching.** `match(set, logged)` looks only in the set it is given. A logged name with `:` must equal an entry. A logged name without `:` fits every
entry that equals it or has it after its `:`; exactly one such entry gives that entry's whole name, else null. So with `check` and `plugin:check` on
disk, a logged `check` stays unnamed. For agents, the caller tries the built-in types first; for skills there are none.

**Skills are told apart by their whole logged name.** `skillKey` no longer cuts at `:`. A slash-command skill is logged by its
folder. When that ends in `plugins/cache/M/P/V/skills/N` its key is `P:N`, else the folder's last part. When a key matches an
entry, the entry is its identity, so `check` and `plugin:check` merge only when they are one entry.

**Where a name may appear:** `Row.agentType`, `Row.name`, `Row.skills[].skill`, `Step.skill`. Nowhere else, and never as a key.

**`checkFacts(tree, names = { agents: new Set(), skills: new Set() })`** checks these three keys against `names`; all other
keys against fixed words, with the keys and values of section 1:

| Key | Accepts |
|---|---|
| `agentType` | a built-in type, or in `names.agents` |
| `name` | `main`; or a base (an accepted `agentType` or `custom agent`), alone or with a space and a number from 1 |
| `skill` | `name not shown`, or in `names.skills` |

`kind` stays limited to test, build and lint. Numbers stay whole and from 0. A refusal is `FactsError("failed")` and quotes
nothing. Every caller passes the `names` of the snapshot it sends.

While file contents are withheld, no folder is listed, and a notice says names are not shown.

**Settings.** `trace.names` is true or false, default true. `excludeProblem` accepts it beside `exclude`; another value is
the problem `["trace.names", "true or false"]`. `config-set trace.names false` works. In `config-write`, a payload without `trace.names` keeps the value in use, and a payload without an exclusion list keeps that list.

---

## 5. `dist/chip/flame.js`

Pure, no DOM, no Node API. In the page it is `globalThis.metamorphFlame`. Never mutates its input.

```js
agentsOf(flame, overview, { most, only = null } = {}) -> [Block]      // the chip
totalsOf(flame, overview, measure, { width = 0, narrow = 12 } = {}) -> Box   // "time" | "tokens"
inOrder(flame, overview, { width, smallest, gap }) -> Line            // the timeline
othersAt(flame, agentId, start, ms) -> [id]    // agents at work then, without this one, in row order
findBox(box, key) -> Box | null
```

### Block

```js
Block = { key, label, agents: [id], value, share, state, about, missing, failed, running, start, parts: [Part] }
Part  = { key, label, art, value, share, about, missing }
```

| Key | Meaning |
|---|---|
| `key` | An agent: its `id`. A group: `group:` and the id of its member with the lowest number. The rest: `small`. Inside a group the same rules, so a path of keys such as `small/group:agent-2` finds a block. Steady while the agents stay |
| `label` | the agent's `name`; `Explore ×6` (the base, then `×`, U+00D7); `12 small` |
| `agents` | the ids it holds, in row order. Its other values add up these real members |
| `value` | ms of work. null when `state` is `"unknown"` |
| `share` | `value` divided by the sum of all known values shown; null when `value` is null or 0, or the sum is 0 |
| `state` | `"known"` (work above 0), `"none"` (known, 0), `"unknown"` (no member has a known time) |
| `about`, `missing` | any member's |
| `failed` | failed tool calls, without API errors; null when no member's are known |
| `running` | any member is |
| `start` | the earliest; null for none. For the first-load motion |
| `parts` | From segments with `doing` "model" or "tool" only, never waiting ones: "model" and each tool with `own` above 0, "model" first, then the tools, largest first. `share` is of this block |

`art`: `"rails"` for the model; `"lines"` for Read, Grep, Glob, LS, LSP, NotebookRead, WebFetch, WebSearch, ToolSearch,
ListMcpResourcesTool, ReadMcpResourceTool; `"frames"` for Edit, MultiEdit, Write, NotebookEdit; `"cells"` for all others.

**Grouping.** `most` is how many blocks may stand beside main (`most(space)` in 6). `only` limits it to those ids: an opened group.

1. main is first and always alone. The others follow in row order.
2. At most `most` others: one block each. Done.
3. Else take the bases (the name without its number) that three or more of them share, the one with the most members first,
   then by lowest number. Make each a group until at most `most` blocks are left. A base that all of `only` share makes no group.
4. Still too many: keep the `most − 1` with the largest `value` (null counts as 0; equal: row order). The rest become `small`,
   placed last.

It must hold: every shown agent is in exactly one block. The numbers in `N small` and `×N` are agents, and add up.

### Box

```js
Box = { key, label, kind, value, own, share, state, about, missing, calls, failed, apiErrors, agents: [id], steps: [{ agent, n, own, failed }],
  art, children: [Box], tools: [Box], w }          // tools: only the root; w: only with `width`, see Merging
```

| Key | Meaning |
|---|---|
| `kind` | `"all"`, `"agent"`, `"group"`, `"model"`, `"tool"`, `"input"`, `"cache write"`, `"output"`, `"small"` |
| `key` | `all`; an id; `group:<id>`; `<agent or group key>/<label>`, such as `agent-3/Bash`; `<parent key>/small`; in `tools`: `all/Bash`, `all/model` |
| `label` | the root `All agents`; an agent or group as in Block; `model`, a tool label, `input`, `cache write`, `output`; `3 small` |
| `value` | ms or tokens, **with everything below it:** the sum of its children's known values. null only when nothing in it is known |
| `own` | an agent or group: without the agents under it, null when unknown. Others: equal to `value` |
| `share` | of the root's `value`, a fraction. null when the root is 0 |
| `state` | from `value`, for this measure: null `"unknown"`, 0 `"none"`, else `"known"`. Tokens can be known while time isn't |
| `about`, `missing` | of anything in it, agents under it too. `missing` is also true when a part is unknown. Tokens: `about` is false |
| `calls`, `failed` | an agent or group: its own calls, without agents under it. "model": replies and 0. null: unknown |
| `apiErrors` | API errors, which are no calls and not in `failed`. An agent or group: its own; `all` and `small`: added up. Others, and unknown ones: 0 |
| `steps` | "model" and tools: every step in it, largest `own` first, then by agent and `n`. Others: empty |

- **Only "model" and "tool" segments count.** Waiting and unknown time is in no box.
- **Children:** under the root main, every agent of depth 1, and every agent without a known parent. Under an agent first its
  own parts ("model" first, then the tools, largest first), then the agents it started. An agent of depth 4 or more goes beside its ancestor of depth 3.
- **Groups:** three or more siblings with the same base are always one group here. Its parts add up; the children of its
  members come behind them, grouped again.
- **Tokens:** an agent's parts are `input`, `cache write` and `output`. Cache reads are in no box. No split by tool.
- **An agent whose own value is 0 or unknown has no parts, but keeps the agents under it.** Its own unknown part never takes away what they did.
  With nothing below it, its box says `no work` or `unknown` in place of the value, has `share` null, and is drawn at the smallest width: it counts
  as 0 in every sum and width. This is decided per measure. In a group, such members count as 0 too.
- **`tools`** of the root: "model" and each tool, added up over all shown agents, largest first, with all their steps. They are for the rows on the
  left and the details of one tool, and are in no sum and no drawing. Empty for tokens. `findBox` finds them too.
- **Merging** happens only when `width` is given (the web gives 400). Then every box also has `w`, its drawn width in whole units: the
  root's is `width`. From the root down, for the children of each box: (a) two or more whose `value / parent's value × parent's w` is below
  `narrow` (all equal when the parent's value is 0) become one `small` box, placed last. (b) While there are more children than `max(1, floor(w / narrow))`, the two smallest (equal:
  the later ones) become one `small` box; an existing `small` box takes the other in. Then the widths are `spread(values, w, narrow)` (6).
  `N` in the label counts the boxes merged. They stay in `children`, without `w`, and are not merged further. So nothing disappears, and
  every box is at least `narrow` wide. Deciding by share instead would leave some boxes without room for their children.
- Without `width` (the terminal's rows) nothing is merged.

`flame.js` uses `spread` of `layout.js`, looked up when it is called, so the page may load the files in any order.

### Line (Timeline)

```js
Line = { width, end, rows: [LineRow], waits: [Wait], marks: [{ x, ms }] }
LineRow = { agent, name, depth, state, bars: [Bar], fails: [{ x, n, lane }] }
Bar  = { key, lane, x, w, start, ms, doing, tool, calls, failed, segments: [index], steps: [n], about, gray }
Wait = { start, ms, what, x, w }
xOf(line, ms) -> x        msOf(line, x) -> ms        // for Play; also inside waits
barOf(line, agentId, segment) -> Bar | null          // the bar that holds this segment
```

- **Rows:** one per agent, in row order. Never folded. `state` as in Block; no bars for `"none"` and `"unknown"`. `depth` null is drawn like 1.
- **`end`:** the largest `start + ms` of all segments of all agents, waiting and unknown ones too; 0 without any. Fixed before the waits are looked for.
- **Waits:** every stretch of more than 60,000 ms between 0 and `end` when no shown agent was at work. `what` is `"waiting for you"` when
  `flame.waitingForYou` covers more than half of it; else `"unknown"` when a shown agent has an `unknown` stretch in it; else `"no agent seen"` when a shown agent has no known times; else `"nobody worked"`. Each is `gap` wide, but all of them together at most half the width.
- **Scale:** `width` minus the gaps, divided by `end` minus the waits. Positions are in units of `width` (pixels or columns), with fractions.
  Rounding is the view's. When the waits are all there is, they share the whole width. `end` 0: every position and time is 0, and no axis is drawn.
- **Lanes:** a call takes the lowest lane, 0 to 3, that is free at its start; none free: lane 3. "model" is in lane 0. Only "model" and "tool"
  segments are drawn.
- **Bars:** in each lane, by start. A new bar begins at `x = min(xOf(start), width − smallest)` and is `w = max(smallest, xOf(end of it) − x)` wide. A segment
  joins the bar before it when its `x` would be before that bar's `x + w`, or when it touches the bar in time and has the same `doing` and `tool`. So bars
  of a lane never overlap. Compare positions with positions, never with ms.
- A bar also has `own`, the work inside it: bars can be joined over a wait, so its title words `own`, and `ms` is only for "from X to Y".
- A bar's `start` is its first segment's; its `ms` is the latest end minus `start`. Neither is worked out from `w`.
- `doing` is `"model"`, `"tool"` or `"both"`. `tool` is the label when all calls in it have the same, else null. `gray`: "model" has more than half of the
  `ms` of its segments. `steps`: the different step numbers in it, without null; a running reply has none, and then the bar opens nothing.
- `key`: the agent's id, `@` and its lowest segment index (`agent-3@41`). It holds within one `revision`; `carry` (9) finds the bar again after that.
- `fails`: one dot for each failed call at the middle of its call, also in joined bars.
- `marks`: four, at 0, ¼, ½ and ¾ of `width`; `ms` is `msOf(line, x)`.

---

## 6. `dist/chip/layout.js` and `dist/chip/pattern.js`

Pure. In the page `metamorphLayout` and `metamorphPattern`. **All places and sizes are whole numbers,** so "no gap" and "no
overlap" are tested exactly. The web draws them in an SVG with `viewBox="0 0 400 400"`. The picture scales the terminal's places
to pixels, so the words, which are terminal text, stand on the same spots.

```js
WEB   = { w: 400, h: 400, minW: 64, minH: 50, isText: false }
cellsSpace(columns, rows) -> { w: columns - 2, h: rows - 2, minW: 10, minH: 4, isText: true }   // inside the frame
most(space) -> number                        // for agentsOf
chipOf(blocks, space) -> [Place]             // all agents, or an opened group
partsChip(parts, space) -> [Place]           // one agent's six parts; parts from words.js
flameOf(box, space) -> [Place]               // web only; box from totalsOf with width: 400
wide(text, size, isBold) -> number           // estimated width
spread(values, total, min) -> [number]

Place = { key, x, y, w, h, art: [{ x, y, w, h, kind }], words: [{ text, x, y, w, h, size, tone, isBold, isSide }] }

// pattern.js
linesOf({ x, y, w, h }, kind) -> [[x1, y1, x2, y2, width]]      // kind: rails, cells, lines, frames; fractions allowed
```

`tone`: `"name"` (white), `"value"` (gray), `"bad"` (soft red). `x, y, w, h` of a word is its whole box, `y` the top. The web
sets the baseline at `y + 0.8 × size`. `isSide`: read upwards inside that box. No text is ever cut: it fits or is left out.

**`spread`** shares `total` into whole numbers. Each is at least `min`; the rest is in proportion. (1) All zero: treat them as
equal. (2) Give `min` to every value whose share is below `min`; take it off the total; repeat until none is. (3) Round the
others down. (4) Give what is left over, one each, to the largest fractions, the first when equal. It throws when `min` ×
count is over `total`.

**`chipOf`**

1. One block: it fills the space.
2. main's width: its share of `w`, at least 30% (rounded down) and at most 60%, and never so much that the others don't fit:
   `w − ceil(need / floor(h / minH)) × minW`. `need` is the number of others; over 8 it is twice that, at most `slots`, so that
   their smallest sizes take at most half of their room. Its height is `h`. Without a block with the key `main` (an opened group)
   the others get all of `w`.
3. The others fill the rest in rows: in their order, or over 8 of them the most work first (equal: their order). `columns =
   floor(width / minW)`. For each number of rows from `ceil(count / columns)` to `min(count, floor(h / minH))`: fill row by row.
   A row takes at least what the later rows can't hold, and at least 1; it takes one more while that brings its sum closer to
   (what is left) / (rows left), and while each later row keeps one. Heights are `spread(row sums, h, minH)`, widths in a row
   `spread(values, width, minW)`. Values null count as 0.
4. Take the number of rows whose worst `max(w / h, h / w)` is smallest; equal: fewer rows. Over 8 others, first the one whose worst
   `fair / area` is smallest, where 1.5 and less count as equal, so that a running session's rows seldom change;
   `fair = spread(values, width × h, minW × minH)` is what each should get by its work time.
5. The places come back main first, then in the order they are placed, which is the order the keyboard walks them.

`most(space) = min(slots, max(8, floor(slots / 2)))`, `slots = floor((w − floor(0.3 w)) / minW) × floor(h / minH)`: 16 on the
web. Half is left free so that area can follow work time; up to 8 blocks stand beside main wherever they fit.

**`partsChip`** takes the six entries of `partsOf` (9) as they are: `name` is the name, `value` the line below it, `kind` the art, `isEmpty`: no art, `isBad`: tone
`"bad"`. It is two columns and three rows, `spread([1, 1], w, 1)` and `spread([1, 1, 1], h, 1)`, in the order Tools, Context,
Files, Skills, Errors, Checks.

**`flameOf`** Row 0 is the root, 48 high, words only. The levels below it share the rest: with two levels 112 and 240, else
`spread` of equal parts. A box reaches down to the bottom when it has no children. Widths are the boxes' `w`; children stand
side by side from the parent's left edge, in the order of `children`. What a `small` box holds is not drawn. A `small` box has no words at any width, and its art starts at 0; pointing at it or clicking it says its count and amount.

**Labels and art**

| Where | Words | Art starts at |
|---|---|---|
| Agent block, big: `w > 120` and `h > 120` | name 20 bold at (16, 16), 20 high. Each part: `model 41 min`, 12, 14 high, ending 6 above its art | 66 when `h > 200`, else 57. 27 or 24 between parts |
| Agent block, small | name 12 bold at (9, 9), 12 high | 28 |
| Agent's part | name 17 bold at (14, 14); value 12 below it | 60 |
| Flame box (not `small`) | name 13 bold at (14, 14), or at 6 when `w ≤ 60`; value 12 below it | 56 |
| Root of the flame | name 14 bold and value 12 on one line | no art |
| Characters (`isText`) | name on row 0; then for each part one row of words. Big: `w ≥ 20` and `h ≥ 8`. Small: the name only | the row after |

- A line fits when `wide + 2 × pad ≤ w`. The name doesn't fit: on the web it stands on its side when `w ≥ 14` and
  `wide(name, 12) + 14 + 8 + 12 ≤ h`; art starts 8 below it. Else it is left out and art starts at 0. In characters it is left out.
- The value doesn't fit: left out, and the art starts where it would anyway.
- Parts of a big block: `spread(values, room, 8)` (1 in characters). When they don't all fit, the smallest are joined into one
  part, `N more` and its time, with art `cells`. A part's time says `about` when the part is guessed or running, `N more` when any joined part is. Where that doesn't fit, a part with a
  lost call shows its time with `+`, any other only its name: never a bare time.
- `state` `"none"` and `"unknown"`: the name, then the word `no work` or `unknown` where the first part's words go; no art. In a
  small block the word is left out; pointing at it says it.
- A part with nothing in it has words and no art.
- Every art box runs from edge to edge of its block and ends at its lower edge or at the next strip.

Where a long part line doesn't fit, a short one is tried (`24 calls`, `118k`, `3 skills`, `2 failed`), then none. A failure is never the first thing left out.

**Text width.** `wide = size × sum`, with 0.62 for each character, 0.95 for `m`, `w`, `M`, `W`, `×`, 0.35 for `i`, `l`, `j`, `.`,
`,`, `:`, `-` and the space, and × 1.05 when bold, rounded up. That is on the wide side for system fonts. All words on the chip are
ASCII and `×` by rule, so no other letters come up. With `isText` it is the number of characters.

`chipOf` takes at most `most(space)` blocks beside main and throws above that: `agentsOf` with `most` never gives more. An opened group uses the same `most`.

**Guarantees, each tested** with 0 to `most(space)` blocks beside main, and with 1, 8 and 60 agents through `agentsOf`; with random values, zeros and nulls, on `WEB` and on 36, 52 and 72 columns:

1. The places fill the space: their areas add up to `w × h`, and none overlap. (`flameOf`: in each level they fill their parent.)
2. Every block but main is at least `minW × minH`; every flame box at least 12 wide. With more than 8 others, their room is at
   least `min(2 × count, slots)` such blocks. In one row, a block with more work is at most 1 narrower (whole numbers).
3. No word box touches art, another word box, or the edge of its block.
4. The same input gives the same output.

**`linesOf`** returns `[]` below 9 × 9. The kinds: `rails` one group of three nested rails for every 50
wide, with a comb below; `cells` one cell for every 25 × 38, each with an inner box and five bars; `lines` one line for every 7
high, with two uprights; `frames` five nested boxes and two stubs. Plus one line of 1.4 along the top and the bottom. A box is
four lines. No line leaves the rectangle. The number of lines only fills the space; never say it is a count.

---

## 7. The server

```js
startServer(live, { port, other = null }) -> { address, port, token, url, close }     // other: the live of a second session
followTrace(file, build, { stillAllowed, watch, now, wall, log }) -> live
live = { snapshot(), check(), poll(), revision(), idle() }
build({ revision, numbers }) -> Promise<Snapshot>
check() -> null | { status, error }          // null: the snapshot may be answered from
```

| Route (GET) | `data` |
|---|---|
| `/api/ping` | `{ revision, reason, retrying, other }`, see below. `other`: null, or the same three keys for the second session |
| `/api/overview` | `Overview` |
| `/api/flame` | `Flame` |
| `/api/agents/main/trace`, `/api/agents/agent-N/trace` (N: 1 to 6 digits) | `Trace`. Found by comparing ids among the snapshot's traces; never made into a path |
| `/api/other/overview` | The second session's `Overview`; 404 without a second session. No other route gives anything of it |
| `/` and the files below | no token needed |

Answers stay `{ success: true, data }` and `{ success: false, error }`. `revision` is inside `data`, so nothing wraps it. Host
checks come in this order: Host name, static file, token, route, method. `/api/trace`, `/api/findings`, `/api/steps/…` and `/api/entries/…` answer 404.

| Status | `error` | When |
|---|---|---|
| 401, 403, 405, 500 | `Missing or wrong token`, `Forbidden host`, `Method not allowed`, `Internal error` | in that order of checks |
| 404 | `Not found` | no such route or agent |
| 403 | the sentence of the `FactsError` | nothing may be shown (`settings`, `blocked`, `saved`, `excluded`), or the build after a drop failed (`no-log`, `too-large`, `failed`) |
| 409 | `Your settings or names changed. The session is being read again.` | the facts were dropped and are not built again yet |

These routes answer with one more `FactsError` reason, `changed` (the 409 sentence). An agent that isn't in the session is `404` `Not found` here;
the reason `no-agent` (`This agent isn't in the session.`) is only `buildFactsTrace`'s. The pane also has `slow`.

**The ping.** `reason` is a sentence without its full stop, or null. `retrying` is true whenever nothing is held, and after a failure that will be
tried again.

| State | `reason` | `retrying` |
|---|---|---|
| following | null | false |
| reading again after a change | null | true |
| nothing may be shown, still watched | the 403 sentence | true |
| the log or the settings can't be read, the last snapshot shown | what can't be read | true |

**`live.check()` runs before every answer with facts and in every ping:**

| `live` holds | `stillAllowed` says | Then |
|---|---|---|
| a snapshot | `same` | null: answer |
| a snapshot | `changed` | drop it and the numbers **first**, remember 409, start a build at once |
| a snapshot | `settings`, `blocked`, `saved`, `excluded` | drop it and the numbers, remember 403 with that sentence |
| a snapshot | `no-log`: the main log was deleted | the same |
| none | not asked | what was remembered. Nothing is dropped or counted again |

- **At most one build runs.** Its result is used only when nothing was dropped since it began and `stillAllowed(result)` is `same`. Else it is thrown
  away, also when it failed after a drop. With a snapshot held, the next one begins after the usual pause. With nothing held, it begins after 2 seconds,
  doubling with each result thrown away in a row, up to the usual pause; a result that is used sets this back to 2 seconds.
- A build that fails while nothing is held changes what is remembered to its own sentence, and is tried again on a growing schedule (2 seconds, doubling to
  60). **So a failed rebuild after a drop leaves nothing on show.** With a snapshot held, `no-log`, `too-large` and `failed` keep it, unless the main log
  no longer exists (`ENOENT`): a deleted log is gone, and `stillAllowed` says `no-log`.
- `revision` goes up by one whenever the routes begin to answer something else: a new snapshot, a drop, another remembered sentence. It never comes back.

**`stillAllowed`** makes new limits and compares `policy`, a string made when the snapshot was built. It can be made without reading a log: whether the session is
excluded and the main log may be opened; for each agent file found, shown or hidden, what `excludesAgent` and `mayOpenLog` say about that agent itself (what follows from its parent
follows from these); for each run with an agent log, whether its journal may be opened;
`limits.contents`; `limits.notices`; `limits.names`; the sorted name list. It asks about the files, folders and types the snapshot knows: a new
subagent log is a reason to rebuild, not a change of limits. A change of settings that changes none of these is "same".

- **Watched files** (`snapshot.watch`): the main log, the `subagents` folder and every file in it (with `subagents/workflows/<run>/`), metamorph's `config.jsonc` in
  the data and plugin folders and what a link leads to, `settings.json` in the config folder, `settings.json` and
  `settings.local.json` in each project folder's `.claude`, and `nameFolders`. After a build the next one waits at least 2 seconds, or five times as long as the
  build took. A slow build never ends the following.
- **While a snapshot is `ticking`,** it is also rebuilt 10 seconds after the last build began, with the usual pauses, so running times go on when no file changes.

**A rebuild opens only the logs that changed.** What was read from a log is kept in memory with the numbers (`numbers.logs`): never on disk, and dropped
with them. In every build each log's limits are asked first, as if it were opened. What is kept then stands in for the read only when the file has the same
device, inode, size, change time and modification time, and is read the same way (main or not, recent or not, the same names). Not kept: a log that changed in
the 3 seconds before it was read or while it was read, one that can't be read, and one whose last line is damaged. After each build only the logs of that
build stay. The main log is still read for its folders each time; info files and journals are read again in every build.

**The page never mixes two revisions, and never shows an answer nobody asked for.**

1. An answer counts only when its request is the newest of its kind, and its `revision` and agent are the ones wanted now.
2. The page asks for overview and flame together, and draws only when both have the same `revision`; else it asks again for both.
3. A trace that is **older** than the overview on show is thrown away and asked for again. A **newer** one starts over at step 2, then the trace is asked
   for again.
4. On 409, and when step 2 or 3 fails twice in a row, it waits for the next ping. It never asks again at once in a loop.
5. On 403 and 409 it clears the chip, the rows, the lists, the live region and every held answer, shows the sentence, and forgets agent, part and step.
6. **On a new revision the selection goes through `carry` (9)** with the old and the new data, before anything is drawn. What was open stays open under its new
   number, or the page goes up one level and says `What you opened is no longer in the session.` In Steps and Timeline the new trace is fetched first.

**Two sessions on the page.** Compare is there only while the ping's `other` is not null; when it becomes null, Compare gives way to Agents. Each session has its own
bookkeeping (what is held, the refused revision, what is loading). `/api/other/overview` is asked for only while the first session is held: when `other.revision` differs from the
revision held, or, with nothing held, from the revision refused. One ping starts both sessions' requests side by side, and neither waits for the other. On 403 or 409 for the second
session its overview is cleared and Compare shows only that sentence; the other views stay. Rule 5 clears the second session too. Whatever clears it also cancels its request, and an
answer asked for before is thrown away. Until its first overview is there, Compare says `The second session is being read.`, after a failed try `The second session can't be shown right now. Trying again.`, and shows no table; these sentences and the first table are announced. Under the table it says for each session why it
isn't followed, also when its revision did not change, and its notices, each after `Session 1:` or `Session 2:`.

**A second session** (`trace <session> [<other session>]`) has a `live` of its own: its own log, limits, exclusions, names, numbers and revisions, made from its own folders.
The two share only the check of metamorph's settings. The same file twice is refused, also under a second name such as a link (`Pass two different sessions.`). `other.check()` runs before each of its answers, and they pass
`checkFacts` with its own names. A fault or a refusal of one takes nothing from the other's answers. Two revisions of different sessions are never compared.

**Files served:** `/` (`index.html`), `/style.css`, `/api.js`, `/motion.js`, `/info.js`, `/chip.js`, `/timeline.js`, `/steps.js`, `/compare.js`,
`/app.js`, and `/chip/flame.js`, `/chip/words.js`, `/chip/sessions.js`, `/chip/layout.js`, `/chip/pattern.js`. The page loads the five `/chip/` ones first.

---

## 8. The pane and the separate terminal

One program, `dist/chip/session.js`.

```
session.js --json (--log <file> | --demo) --view agents|flame|timeline|steps --columns N --rows M --pixels WxH
           [--agent id] [--part key] [--step N] [--measure tokens] [--only failed] [--at N] [--picture]
           [--keep] [--fresh | --have R]
session.js --show (--session <id> | --log <file> | --demo)
```

Unknown arguments, or values of another form, print the usage line and exit 1. `--part` matches `/^[A-Za-z0-9:@ /-]{1,200}$/`. A run gives up after 20 seconds, and no error's message is
printed.

**`--demo`** shows `dist/chip/demo.json` through the same views, for `/metamorph demo` and its New terminal. It reads no log and no settings, and its stdin is
not read. `head` is `Made-up data`.

**One state, shared with the page** (`words.js` reads it):

```js
State = { view, agent: id | null, part: "", step: 0, measure: "time", only: "", at: 0 }
```

| Key | Meaning |
|---|---|
| `agent` | null is the whole session |
| `part` | Agents: `""`, one of the six part names, or with `agent` null a path of block keys. Flame: a Box key. Timeline: a Bar key |
| `step` | the open step, 0 for none |
| `only` | `""` or `"failed"` |
| `at` | the first row shown, from 0 |

**One answer per run** (JSON):

```js
Answer = { reason }                                 // a FactsError reason or "slow"
  | { revision, same: true }                        // only after --have
  | { revision, running, ticking, head, status, hasFailed, state: State, gone, title, sub, nums: [{ value, label }], rows: [PaneRow],
      more: { at, shown, total } | null, note, back: State | null, up: State | null, down: State | null,
      chip: Chip | null, lines: [[{ text, tone }]] | null, notices: [string], held: Held | null }
PaneRow = { key, label, text, end, bar: 0..1 | null, tone, go: State | null, detail: [string], head?: string }
Chip = { columns, rows, png | cells, words: [{ text, col, row, tone, isBold }],
  blocks: [{ key, label, col, row, w, h, go: State }] }
```

- `head` is `This session: facts only, no text from the log`, or `Made-up data`. `state` is what was drawn, after `carry` (9); the pane goes on from it. `gone`: the
  sentence that something is no longer there, else `""`.
- `chip` only for Agents: a PNG with `--picture`, else packed character cells, never both. The words are not in the PNG.
- `lines` only for Timeline: one line of characters per agent, at most 8, then the time axis. `─` in gray is thinking, `━` in white
  is tools, `x` in red is a failure, `┊` is a wait.
- Flame has no chip in a terminal: its rows with bars are the graph. Steps are rows; the open one has its sentences in `detail`.
- **Rows:** the pane and the terminal write a row's key before it, as `1) `. Agents at most 6 below the chip. When files were edited by more than one agent, the first page of All agents holds 5 and the link to them stands under them as a row
  of its own (`key` `files`). The pages `files` and `files/N` keep the chip of all agents. Flame, Timeline and Steps at most 8; in Timeline the agents' lines are the rows. The list
  of all agents pages like the others. `up` and `down` are the states of the page before and after.
- The pane draws an answer as it is. It works out nothing: every row and block carries the state it leads to.

**The snapshot stays in the pane's memory,** so a click doesn't read a big log again. Nothing is stored on disk.

```js
stdin  = { live, held: Held | null }                // live: the session's deny and ask rules
Held   = { revision, policy, overview, flame, traces }     // plain JSON: what checkFacts lets pass, and two numbers
buildSnapshot(file, projects, { ..., live, held, have }) -> Snapshot | { revision, same: true }
```

- **`Held.policy`** is the first 48 bits, as a number, of the SHA-256 of the `policy` string (7), here made for every subagent file that is there now. `Held` has
  no name list, ID, path or `watch`.
- **`revision`** can't be a counter, because each run is a new process. It is made the same way from: size, change time, "recent" flag and "changed less than 15
  minutes ago" flag of the main log and of every file in `subagents`; size and change time of the other files in `watch`; `policy`; and, only when the snapshot is `ticking`, the
  number of whole 10 seconds since 1970.

| Order in `buildSnapshot` | |
|---|---|
| 1 | The `cwd` look, the limits, the name list and `policy`. Always, before anything else |
| 2 | `have` given, and equal to the `revision` made now without the 10 seconds: `{ revision, same: true }` |
| 3 | `held` given, without `--have` and `--fresh`, and `held.policy` equal to the one made now: every part passes `checkFacts` with the names found **now**, and has one `revision` and one trace per agent: use it. No log is read for facts, also when the logs have grown |
| 4 | Else read the logs |

- Right before printing, `stillAllowed` runs in every case, also before `same: true`; anything but `same` prints that reason. So a kept snapshot gets the same check as a new one.
- With `--keep`, an answer from a new reading carries `held`. One from the kept snapshot has `held` null: the pane has it already.
- `held` travels as text (gzip, then base64), both ways, unpacked with a 50 MB limit.
- Only answers of the newest `revision` may be drawn again. When a snapshot can't be kept, the older one is dropped too. After `changed` the
  next reading follows at once, one time.
- `held` over 50 MB, of another shape, or with another `policy` is thrown away. Its numbers may name other agents now, so the State then starts at all agents,
  with `gone`. No `held` at all: the State is used as it is.
- Too much output for one run (`isStdoutTruncated`): the pane asks once more without `--keep`, and leaves `--keep` out for this session.

**The pane** (`hooks/register.tsx`)

- It holds one `Held` in a plain variable, not in `$.state`. A new one replaces it and drops all kept answers.
- An answer belongs to session, the whole State, size, picture or characters, and `revision`. Only answers for what is on screen now are kept, for at most 4
  sizes, so two screens don't take turns. An older drawing is never shown again without a run, because only a run checks the limits.
- **A click, a new size or `p`:** a run with `--keep` and `held`. Never `--have`: nothing was drawn for this yet.
- **While the pane is open** it asks again: when `running`, 10 seconds after the last answer, or 10 times as long as the last reading took if that is more; else after
  60 seconds, so that a changed limit or a session that goes on is noticed. The question is
  for exactly what is on screen, with `--keep` and `held`, and `--fresh` when the last answer was `ticking`, else `--have R`. `same` redraws nothing. `r` is `--fresh`.
- With `--have` and `--fresh` the program uses `held` only as the old side of `carry`.
- One program runs at a time. While it runs, only the newest wish is remembered; an answer that isn't for the newest wish is kept but not drawn. The
  old drawing stays until the new one is there.
- **Any `reason` clears the `Held` and every kept answer,** and the next wish starts at all agents. Closing the pane does the same, stops the timer and
  forgets the wish; a late answer is thrown away, and so is a key pressed before.
- **After closing** nothing is read until `/metamorph` opens the pane again: a wish that was waiting starts no read and no timer, and a last drawing of
  the closing pane asks for nothing. Another plugin's hook can refuse a close: a control pressed in the pane that is still there reads again.
- **When Claude Code moves the pane** beside or under the chat, because the window got wide or narrow, the pane loses the keyboard. If it had it, it asks
  for it again, once. If the person had left the pane, it doesn't ask.
- **After a change of session** (`/clear`, `/resume`): before each read the pane asks for the log's path. When it is not the path of the wish, or of the
  last read, the `Held` and every kept answer are dropped and the drawing is cleared. The drawing that follows asks for all agents of the new session, at
  the size of Agents, so it is read once.
- **A missing path** keeps the drawing for a moment only: the same is asked again at the timer's pace, and the old facts go once two such intervals
  (10 s each while running, else 60 s) have passed since the first ask that found no path, whoever asks and however often; after "Read again" they go
  at once. The pane then says why, and reads the session again from all agents when the path is back.
- A path that comes and goes counts as missing after 3 runs in a row could not start; only a run that starts ends the wait.
- On `session.end` with reason `clear` or `resume` the pane looks again 1 s later.
- **Rules stay with their session:** the path is asked for again after the live rules are read. When it changed, nothing is run, so the rules are neither
  used nor saved for another session.
- `i` shows the notices.

| Key | Pane | New terminal |
|---|---|---|
| `a` `f` `l` `s` | Agents, Flame graph, Timeline, Steps | same |
| `1` to `8` | that row | same |
| `b` | Back | `b` and Esc |
| `j` `k` | next rows, rows before | same, and Page Down, Page Up |
| arrows, Enter | — | choose and open a row |
| `t` | time or tokens, in Flame | same |
| `x` | all or failed, in Steps | same |
| `r` `p` `n` `c` | read again, picture or characters, New terminal, close | `r`; `q` and Ctrl+C end it |
| `?` | show or hide the keys. They show only then | same |

**New terminal:** `dist/chip/terminal.js`, `runTerminal({ build, check, stdin, stdout, env })`. It keeps one snapshot in memory. Keys don't read the log
again. It keeps one set of numbers (1) until `stillAllowed` of the last snapshot that used them says anything but `same`. The next `build` then starts
new ones, and reads once more when that happens during a read: kept numbers would leave gaps that tell how many files a hidden agent used. What it keeps of
the logs also goes when a reading fails or `check` says anything but `same`. While the session runs it calls `build` every 10 seconds, with `have` unless the snapshot is `ticking`, and puts the State through `carry`. Characters
only. It uses the other screen buffer and raw mode, draws again on `resize`, and on quit, error or signal restores raw mode, the cursor and the screen. Without a
terminal on stdout it prints the first Agents view once, without keys. `check` is `stillAllowed` and is asked before every drawing; anything but `same`
clears the screen first. In a terminal too short for a view, the lines above the chosen or opened row are left out until that row shows. A frame is never higher than the
terminal: notices that don't fit are cut. With `--demo`, `build` returns the made-up snapshot and `check` always says `same`.

---

## 9. Words and sentences

`dist/chip/words.js`, pure, `globalThis.metamorphWords`; `compareOf` is in `dist/chip/sessions.js`, `globalThis.metamorphSessions`, loaded after it. **Every sentence, label and duration of the page, the pane and the
terminal comes from here.** Views add none, except key names and the words of their own controls (Play, Stop, All, Failed, "thinking",
"using tools", "failed").

```js
spent(ms) · at(ms) · amount({ ms, about, missing }) · short(n) · many(n, word) · modelWords(model)
didOf(step, overview, agentId) -> string
meaning(trace, n, overview) -> [string]            // 1 or 2 sentences
bits(trace, n) -> [{ label, value }]               // the small line
links(trace, n, overview) -> [{ label, go: State }]
carry(state, old, fresh) -> { state, isGone }        // old, fresh: { overview, flame, trace }
sharedEdits(overview) -> [{ file, by: [{ agent, read, edited, first }] }]
sharedPart(overview, part) -> "" | "files" | "files/N" | null
compareOf(a, b) -> { title, sub, heads: [h, h], groups: [{ label, rows: [{ key, label, values: [v, v], bad: [bool, bool] }] }], notes }
partsOf(row) -> [Part6]                            // for partsChip
Part6 = { key, name, value, kind, isBad, isEmpty }
detailsOf({ overview, flame, trace, line, box, most }, state) -> Details
Details = { title, sub, nums: [{ value, label }], rows: [InfoRow], more: [{ label, go: State }], note, back: { label, go: State } | null }
InfoRow = { key, label, text, end, bar: 0..1 | null, tone: "plain" | "bad", go: State | null, wrong?, isWhole? }
```

`wrong` is how `end` ends when something went wrong (`1 API error, 2 failed`, or `failed`), so that the page can colour it; a `PaneRow` carries it too.
Only the rows of agents (`""` when nothing went wrong) and of steps in a Flame box have it.

`detailsOf` also takes `whole: true` beside the State's keys: a list that would page in place then comes with every row. The separate terminal and the
pane's program page it by themselves. One agent's list is still cut.

`line` is the Line and `box` the root Box that the view has drawn; `trace` is the chosen agent's, or null while it is not there yet (its rows then
show only step numbers and times). `InfoRow.key` equals the `Block`, `Box` or part key it stands for, so pointing at one lights up the other.

**`partsOf`** returns exactly six, in this order. `key` and `name` are the same word; `value` is the part line below as finished text. `isEmpty` is true for
`none`, false for `unknown`. `isBad` is true for Errors with at least one, else false.

| `Tools` | `Context` | `Files` | `Skills` | `Errors` | `Checks` |
|---|---|---|---|---|---|
| `cells` | `rails` | `lines` | `frames` | `cells` | `lines` |

Also exported, for the views: `status`, `info`, `turn`, `barLine`, `atWork`, `tip`, `lengthOf`, `isFailed`, `GONE`, `SAYS`, `WAITING`, `many`, `percent`, `PAGE`, `cutName`, `nameParts`, `callsOf`,
`failedOf`, `apiOf`, `unknownOf`, `counted`, `isPartly`, `SOME`.

`PAGE` is 8, the rows of a page. `nameParts(text)` gives `[name, number]`: the number is the ` 1`, ` ×3` or ` 1, step 4` at the end that tells
one name from another, or `""`. `cutName(text, max)` cuts a name to `max` letters and keeps the number: `general-p.. 1`. The pane has its own copy.

**`carry`: a selection survives a rebuild, or is said to be gone.** Numbers of agents, steps and segments can move when a late row or log turns up. So the thing
that was open is looked for by what it is, never by its number alone. Used by the page, the pane's program and New terminal.

1. The same `revision` on both sides: nothing changes.
2. **What makes two things the same:** an agent: its first time on the clock (`startedAt` + `start`) and `agentType`. A step: agent, time on the clock, `type` and `tool` (not `command`:
   its words may change with the result). A segment: agent, time on the clock, `doing` and `tool`. Of several equal ones, the one at the same place among them.
3. The same number is tried first, then the others. `agent`, `step`, the ids inside `part` and the segment in a Bar's key are changed to the new numbers.
4. **Not found, or without a time and no longer equal at the same number:** the State goes up to the nearest level that exists (`step` 0, `part` `""`, then
   `agent` null), and `isGone` is true. A block or box the view can't find any more is treated the same way.
5. `isGone` is said once: `What you opened is no longer in the session.` `at` goes back to 0 with it.

**Numbers in words**

| Function | Rule |
|---|---|
| `spent` | null: `unknown`. Under 1,000: `under 1 s`. Rounded seconds under 60: `42 s`. Rounded tenths of a minute under 60 min: `2.7 min`, without `.0`. Else rounded minutes: `1 h 14 min` |
| `at` | under 1,000: `start`; else as `spent` |
| `amount` | all known: `8 min`. A guessed or running part: `about 8 min`. Known parts and something missing: `at least 8 min`. Both: `about 8 min, some time unknown`. Nothing known, or 0 with something missing: `unknown`. Under 1 s has no "about" or "at least" |
| `short` | `999`, `1.2k`, `118k`, `4.1M` |
| percent | whole; above 0 but under 1: `under 1%`. A null share gives no percent |
| `modelWords` | `claude-opus-5-6` → `Opus 5.6`; null → left out |

- No time is worded as a short one, and waiting of 0 is left out.
- Calls that wait (`Agent`, `Task`, `AskUserQuestion`, `ExitPlanMode`) show their number, never a time of work.
- An `N small` box counts tool calls without model replies, and says calls and failures only where they apply (not for tokens).

**`didOf`**

| Step | Words |
|---|---|
| `prompt` | main: `You sent a prompt`. A subagent: `Got its task from <parent's name>`, `Got its task` when unknown; later ones `Got a message` |
| `notice` | `Got a notice` |
| `reply` | `Thought and replied` |
| `error` | `The API gave an error` |
| `summary` | `Its context was summarized` |
| `subagent` | `Started <name>`; hidden: `Started an agent that isn't shown`; not known: `Started an agent` |
| `skill` | `Used the skill <name>`, or `Used a skill` |
| `Bash` | `command` |
| Edit, MultiEdit, Write, NotebookEdit | `Edited file 3`, or `Edited a file` |
| Read, NotebookRead | `Read file 3`, or `Read a file` |
| Grep, Glob, LS | `Searched text`, `Searched for files`, `Listed files` |
| WebFetch, WebSearch | `Asked a web address`, `Searched the web` |
| AskUserQuestion, ExitPlanMode | `Asked you a question`, `Showed you its plan` |
| all other tools | `Used <tool label>` |

Then `, failed` for `failed`, `, not allowed` for `denied`: `Ran the tests and more, failed`. An unknown outcome adds nothing.

### The sentences under an open step

Let `s` be the step and `a` its agent. **At most two are shown: the first two that apply, in this order.** "Timed" steps have
`ms` and are not waiting calls (`Agent`, `Task`, `AskUserQuestion`, `ExitPlanMode`). A step "with one check" has exactly one entry in
`checks`; with more, 5 to 9 don't apply. Lengths are always `ms`, never `own`.

| # | Sentence | Exactly when |
|---|---|---|
| 1 | `It was not allowed, so it did not run.` | `outcome` is `denied` |
| 1 | `It didn't run.` | `command` is `A command that didn't run` and `outcome` is not `denied`. Its title has no `, failed` |
| 2 | `It is still running.` | `end` is `running` |
| 3 | `It went on in the background. That time isn't measured.` | `background`, and not a `subagent` step |
| 4 | `Its length is a guess.` (`Its result isn't known, so its length is a guess.` when `outcome` is `unknown`) / `How long it took is unknown.` | a call with `end` `guessed` / a call with `ms` null, a `start`, not denied and not a hidden agent |
| 5 | `It tried again in step 7, which failed too.` / `…, which passed.` / `…, result unknown.` | one check with `ok` false, and a later step of `a` has a check with the same `same`; the first such step's `ok` is false / true / null |
| 6 | `It did not try again.` (running agent: `It has not tried again yet.`) | one check with `ok` false, no such step, and no later denied call of the same tool (it holds no check, so it may have been the try) |
| 7 | `Passed after 2 failed tries.` (`1 failed try`) | one check with `ok` true, and the steps with the same `same` directly before it have `ok` false; count back until one is not false |
| 8 | `Passed the first time main ran it.` | one check with `ok` true, and no earlier step of `a` has the same `same` |
| 9 | `The result of this check is unknown.` | one check with `ok` null, not running, not in the background, and not an `unknown` outcome that 4 speaks of |
| 10 | `The next Bash call was step 7.` then ` It failed too.` / ` It worked.` / ` It was not allowed.` / ` It didn't run.` / nothing | `outcome` is `failed`, no checks, and a later step has the same `tool`: its outcome is failed / ok / denied / unknown |
| 11 | `No other Bash call came after it.` (running agent: `No other Bash call has come after it yet.`) | the same, and there is none |
| 12 | `Explore 2 worked for 8 min, with no failed calls.` / `…, with 1 failed call and 2 API errors.` / `How long Explore 2 worked is unknown.` Running: `Explore 2 has worked for 8 min so far, …`. `no failed calls that are known` when a tool of the child has `unknown` above 0 | a `subagent` step whose `agent` is shown. The time is `amount(its time)`. Failed calls are the `errors` with a `tool`, API errors the others. `errors` null: end after the time |
| 13 | `This was the longest step of main.` (running agent: `This is the longest step of main so far.`) | `s` is timed and exact, `a` has 3 or more timed steps, every other one is exact and shorter |
| 14 | `That is 3.1 times as long as its usual Bash step.` (`usual reply` for a reply) | 13 doesn't apply; `s` is timed, exact and at least 5,000 ms; 3 or more other timed steps have the same `tool` (or are replies), all of them exact; their median is above 0, and `ms` is 1.5 times it or more. The median of an even number is the lower middle one. One decimal |
| 15 | `main edited this file 3 times, in steps 14, 16 and 20.` (or `read`) | exactly one entry in `files`, and 2 or more steps of `a` have the same `file` and `action`. More than 6 steps: the first 6, then `and 4 more`. It counts this agent's steps only, so it names it |
| 16 | `29 steps followed.` (`1 step`) | `type` is `prompt`: steps after it, before the next prompt; not when 0 |
| 17 | `It failed.` (a failed call or an API error) / `A check in it failed.` / `When this happened isn't known.` (a reply or call with no `ms` and no `start`) / `Nothing unusual about this one.` | none of the above, the first that fits |

**Exact** means: `ms` is known, `end` is not `guessed` or `running`, and the step did not go to the background. Steps that
could have a length (to compare with) are calls, replies and API errors, but not waiting or denied calls.

Each has a test for when it appears and one for when it must not. Nothing here comes from a model. **No sentence says more
than is known:** what may still change says `yet` or `so far`, and what is unknown is said as unknown.

**`bits`,** only what applies: `at 52 min`; `with npm` (program); `lines +24 −3`; `lines 120` (read); `context 63k` (of the step's request).
**`links`:** `Open <name>` for a shown agent it started; `Step 9, same file` for the next step with the same file, else the first other one;
`See it in Timeline` when `segment` is set and it is "model" or "tool".

### What each click shows

`amount` for all totals. In numbers, row ends and sentences, "failed" counts failed tool calls. An API error has no tool: it is no call, and is named on its own (`1 API error`,
in the numbers only when above 0). A row or box with either is `bad`, and the filter `only: "failed"` of Steps keeps both.
The labels of numbers below are for more than one: a 1 takes the singular (`1 tool call`, `1 reply`, `1 request`).

| State | Title and sentence | Numbers | Rows (key; text; end; opens) |
|---|---|---|---|
| All agents | `8 agents` (`1 agent`); `Pick one to see what it did.` | `of work`, `of clock time`, `tool calls`, `failed`, `API errors` | every agent; bar = share of work; `15 min, 1 API error, 2 failed`, or `unknown`, `no work`; the agent. **The page shows all of them** |
| A shared block | its label; `Pick one to see what it did.` | work, tool calls, failed, API errors | its agents, the same way |
| An agent | name; `Sonnet 5.6. Started by main at 44 min.` (left out when unknown; main: `Opus 5.6. Started 7 agents.`) | `worked`, `tool calls`, `failed`, `new tokens` (input + cache write + output), `API errors` | the six parts with one line each |
| Tools | `Tools`; `Used by main.` | `calls`, `in tools`, `failed` | model, then each tool; bar = share of `time.work`; `4 calls, 5 min`; its first step |
| Context | `Context`; `How much main had in mind at each request.` | `at the end` (running agent: `at the last request`), `requests` | the line of `contexts`; then Read from cache, Written to cache, Written by the model, New input, in tokens |
| Files | `Files`; `Used by main.` | how many `files` | `file 3`; `read twice, edited once`; `first in step 14`; that step |
| Skills | `Skills`; `Used by main.` | `skills used` | name; `3 times`; `first in step 2`; that step |
| Errors | `Errors`; `Calls of main that failed.` (with an API error: `Failed calls and API errors of main.`) | `failed` (calls), `of all calls` (percent; left out with no calls), `API errors` | `Step 9`; `Bash failed` or `API error`; `at 52 min`; that step |
| Checks | `Checks`; `Tests, builds and lint runs by main.` | `passed`, `failed`, `result unknown` when above 0 | `Step 9`; `test failed`; `at 52 min`; that step |
| Shared files (Agents, `agent` null, `part` `files`) | `Files edited by more than one agent`; `Whether the edits got in each other's way isn't known.` | `files` | `file 12`; `main 3 times, Explore 2 once` (more than 3 agents: `5 agents, 9 edits`); none; `files/12`. Back: `All agents` |
| One shared file (`files/12`) | `file 12`; `Edited by 2 agents.` | `edits`, `agents` | agent id; `read twice, edited once`; `first in step 14`; that step. Back: `Files edited by more than one agent` |
| Flame, nothing chosen | `Flame graph`; `Where the time went. Wider means longer.` (tokens: `Where the tokens went. Wider means more.`) | time: `of work`, `of clock time`, `waiting for you`, and `unknown` when above 0. Tokens: new tokens, `read from cache` | the root's children, then its `tools` (`all agents`; `all/Bash`); `15 min, 11%`; that box |
| A box in Flame | its label; one sentence, below | its amount, `of all work` (percent), `tool calls` or `replies`, `failed`, `API errors` | an agent or group: its parts and members. A tool or model: its steps, largest `own` first; bar = `own`; `1.3 min, failed`; that step. With steps of several agents the label is `Explore 2, step 5` |
| Timeline | `Timeline`; `Agents worked for 1 h 14 min and waited 3 h 5 min for you.` (clock time; the second half only when above 0) | none | none |
| A bar in Timeline | `tester, 8 min of Bash`; `At the same time: main.` / `4 other agents.` (more than 3) / `nobody else.` | none | its steps: `didOf`; `spent(ms)`; that step. `ms` is the bar's length |
| Steps | `Steps of main`; `29 steps, none failed.` / `29 steps, 2 failed, 1 API error.` | none | every step: number, `didOf`, `spent(ms)` or nothing when null |

- **Part lines:** Tools `17 calls, mostly Bash` (more than half; else `most often Bash`; on a tie the count alone); Context `118k tokens at the end` (running agent: `at the last request`); Files `6 files`; Skills up to three names, then `and 2
  more`; Errors `2 calls failed`, `1 API error` or both with a comma; Checks the counts that
  aren't 0, as `12 passed, 1 failed, 32 unknown`, or `45 results unknown` when no result is known. Its short form is `1 failed`, else `12 passed`, else `45 unknown`. Nothing: `none`. null: `unknown`.
- **A box of an agent or group with agents below it** says its own numbers: `own` as `worked` (tokens: its own). Its share, like its width, holds theirs
  too, and says so: `of all work, with the agents it started` (tokens: `of all tokens, …`; `they` for more than one member).
- **Box sentences:** "model": `Thinking, writing and waiting for the answer. This includes network delays and retries.` A tool: `Time <label>
  spent in Bash. This may include waiting for your permission.` A group: `6 agents of the same type.` (`3 custom agents.` for unnamed custom agents, whose types may differ.) `small`: `Too small to show one by one.`
- **Bar words:** thinking for "model", the tool's label, `several tools` when they differ, `thinking and tools` for "both".
- **More than 8 rows** (all but the list of agents and Steps). Rows that all belong to one agent: the first 8, then `12 more in Steps.`, which opens that agent's
  Steps. **Rows of several agents** (a group, a `small` box, `all/Bash`): 8 at a time in place, with `Next 8 of 23` and `Previous 8`, which change only
  `State.at`. So every row can be reached. Both are in `more`.
- **Notes,** at most one of each, small: `Bars show the share of the time this agent worked.` (Tools). `Work is longer than clock time because
  agents ran at once.` (when it is). `Background time isn't counted.` (`background` above 0; All agents and Flame). `Without 2 hidden agents.`
  (`hidden` above 0; All agents and Flame). `The list may be incomplete.` (Files with an `inferred` entry). `File names stay hidden while metamorph
  shows facts only.` (Files).
- **Files edited by more than one agent.** `sharedEdits`: files with a successful edit (`edited` above 0) in two or more rows of `overview.agents`; `by` holds those
  rows in row order; most agents first, then most edits, then number. Rows with `files` null are skipped. `sharedPart`: the part as it can be shown now: itself, `files` when
  file N is no longer shared, `""` when none is; null for any other part. All agents, with nothing open, has one `more` link (`key` `files`, by which the page finds it again), `2 files edited by more than one agent`
  (`1 file …`), only when there is one. In an agent's Files part, a file it edited that others edited too gets `, also edited by Explore 2` (more than two others: `4 agents`).
  Notes on both file pages: `File names stay hidden while metamorph shows facts only.`, `Edits made by commands aren't seen.`, `Without 2 hidden agents.`, `Some unknown.`
  It never says more than that several agents edited a file. `carry`: `files/12` stays while file 12 is shared, else it goes up as `sharedPart` says, with `isGone`.
- **Two sessions (`compareOf`).** Two overviews, or null for a side that isn't there (its cells read `unknown`). Title `Two sessions`; sentence `The same facts for both, side by
  side.` Heads: `1` or `2`, the ID's first 8 letters (else `first session`, `second session`), `first seen 25 Dec 14:05` in local time (left out when unknown), `running`.
  Groups: **Agents**; **Time** (work time, clock time, waiting for you, unknown only when above 0 in one; a known 0 is `none`; waiting never says "at least"); **Tokens** (new
  input, written to cache, written by the model, read from cache); **Errors** (tool calls; failed calls, with `, 4% of its calls` only when all calls, failures and outcomes are
  known; with unknown outcomes `2, 4 unknown`; API errors); **Agents by type** (main first, then by work in both together, then name; `6, 41 min`; agents without a type as `type not shown`; at most 8 rows).
  Failed calls and API errors above 0 are `bad`. Notes: `Session 2: Without 2 hidden agents.`, `Session 1: Background time isn't counted.`, `Session 2: Some unknown.`; then `and 4
  more types` and `Agents whose type isn't shown may be of different types.` (only when that row is shown). **Nothing ranks one session over the other,** and file numbers are never compared.
- **Shown names only:** labels say `Explore 1` or `custom agent 2`, never `agent-3` (1).
- **The "i"** appears when `notices` has an entry or `hidden` is above 0. It lists the notices, then `2 agents are hidden by your settings.`
- **Status in the nav bar:** `running, 8 agents` or `not running, 8 agents`.

---

---

**Further wording,** where the plain form could be false:

- main's sentence says `Started at least 7 agents.` when an agent is hidden or has no known parent.
- Steps: `29 steps, none known to have failed.` when a call's result is unknown and none failed.
- Timeline: `5 s is unknown.` follows the sentence when `time.unknown` is above 0.
- A bar: `At the same time:` is worked out from the bar's own segments, not the span of a joined bar. `unknown.`, or
  `main. Others unknown.`, only when a shown agent has an unknown stretch then. With nobody seen, and an agent hidden or
  without known times: `no other agent seen.`
- `29 steps have followed so far.` after the last prompt of a running agent.
- The Timeline sentence also says how long the `nobody worked` and `no agent seen` waits are, added up: `Nobody worked for
  40 min.`, or `No agent was seen at work for 40 min.` when an agent is hidden or has no known times.
- In a Flame list (the start list, a box, a group, `N small`) a box's own parts come first, and agents longest first,
  unknown last. The list of all agents in the Agents view keeps the tree's order. A row of an agent or group whose time and bar hold agents it started has `text`
  `with the agents it started` (`they` for more than one member) and `isWhole`: its words are never cut.
- With Tokens chosen, no note says that work is longer than clock time.
- While Play runs with nobody seen: `nobody at work` only when nothing is unknown or hidden, else `no agent seen at work`.

## Excluded agents: copied text

The log of an excluded agent is never opened, but Claude Code copies its text into other logs. The trace shows no text, so these
rules are for code that does (callers of the text filter; there are none). Rule 4 also decides which agents the trace shows. The rules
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

Session logs have more fields that name an agent or can hold its text. The same rule covers them:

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
   log. Whole-text comparison is not enough. A hidden text under 8
   characters, such as a report that only says "FAILED", is compared with whole texts and whole lines.
4. An agent started by an excluded agent, at any depth, is excluded too: the excluded agent wrote its prompt and got
   its report. While any exclusion is active, so is a subagent whose parent can't be found.

The price of rule 3: agents often share lines such as headings, so while an agent is excluded, other agents lose some
reports and goals. A view says "hidden" there.

How to read the rules:

- "Names" means the ID or `toolUseId` appears in it: as a field, a key (`wireToolInputs`), a tag or in the text.
- "Hidden text" in rule 3 is the agent's own text (prompt, description, report, messages), never the notice around
  it: the lines of the wrapper are in every notice.
- `systemTurns` of a `prompt_snapshot` is `true`, `false` or absent so it holds no copy.
- `api-request-shape` and `prompt_snapshot` rows are not notices, although a tool description in them mentions
  `<task-notification>`. Rule 3 covers agent text in them.

## `dist/trace/limits.js`

```js
configRoot(env, home) -> string                  // CLAUDE_CONFIG_DIR when it is absolute, else ~/.claude
loadLimits({ dataRoot, pluginRoot, folders, sessionId, live, isCurrent }) -> Limits
saveLiveRules(dataRoot, sessionId, live) -> void // deny and ask rules only, mode 0600

Limits = {
  contents: boolean,                 // false: withhold all file contents and tool results (a check reads no summary)
  evidence: boolean,                 // false: hooks or mods are turned off
  notices: [string],                 // metamorph's own words, no paths, no log text
  privacy,                           // metamorph's own deny settings, as loadPrivacy returns them
  names: boolean,                    // trace.names
  withholds(path) -> boolean,        // Read deny or ask, metamorph's own deny list and built-in secret files; also through links
  mayOpenLog(path) -> boolean,
  isSavedUnusable: boolean,          // the saved rules are there and can't be used
  mayEdit(path) -> boolean,          // false for Edit deny and ask rules, and for anything withheld
  excludesAgent({ id, type }) -> boolean,
  excludesSession({ id, folder }) -> boolean }
```

- `folders`: the folders the traced session ran in, the main agent's first folder first.
- `live`: what Claude Code gives a mod, `{ rules: [{ behavior, rule, source }], directories: [{ path, source }] }`.
  A relative path starts at the session's folders. `~name/…` makes the live rules unusable.
- `isCurrent`: the traced session is the running one, so missing live rules hide file contents.
- `folders[0]` must be a full path; otherwise contents are hidden.
- **Git worktrees:** the `.git` file of a project can name any folder. Its `config` is read only when that folder has a `HEAD`, and neither
  file may be a link; otherwise the main checkout counts as not found.
- **When something can't be used:** a settings file, an organization source or a `Read` rule that can't be used closes
  every log (`mayOpenLog` is false), and so does a relative `CLAUDE_CONFIG_DIR`. So do saved rules of the session that are
  there and can't be used. No notice says so (`isSavedUnusable` is true): the session is refused with the reason `saved`, in the
  place of `blocked`: `The saved rules of this session are damaged. Open /metamorph in that session to save them again.` When the session's folder, its main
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
- `saveLiveRules` stores only deny and ask rules about files, and the added folders, in `data/limits/<session-id>.json`.
- **Not read:** the `sandbox.filesystem` settings. They limit what sandboxed commands may read, not what logs may show.
- `trace.exclude.agents` entries are compared, whatever the case, with the agent's type, the part of the type after `:`, its logged ID
  and `agent-<logged ID>`. A logged type without its plugin also matches an excluded `plugin:name`. While any agent is excluded, an agent of unknown type counts as excluded, and so does one started by an
  excluded agent or whose parent can't be found. The `agent-N` of the data is not a logged ID.
- `trace.exclude.projects` holds full folder paths (`/…` or `~/…`, no `*`) and includes their worktrees. `excludesSession`
  answers for one folder; `facts.js` asks it for each folder of the session. While any
  project is excluded, a session whose folder is gone counts as excluded, unless the folder was in a repo that still
  exists. A home folder that is a repo does not count, and neither does a `.git` folder without `HEAD`. Under `trace` only `exclude` and `names` may stand; anything else stops the trace.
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

The only way log text may leave metamorph's process. It is parked: nothing uses it, because the trace shows no text.

**The filter has not passed. Nothing may feed it session logs before a new, unseen attack passes.** The attack of
2026-12-24 ran 220 checks with made-up secrets, with 3 seeds and the same result each time: 3 serious leaks of two
kinds. The first is still in the code; the second is fixed where the value stands:

- **Hidden in its own line, shown later.** `パスワードは 12345678 です`: the line is hidden, but `12345678` shows in
  another text. What was removed is `12345678 です`, and it is remembered as one piece. A single word out of it is
  remembered only when it mixes letters and digits or looks like a key (`fromStretch` in `removals.js`). So a password
  of digits only or letters only is lost in any language when more words are removed with it, as in
  `password: 12345678 and then restart` or `password: 12345678, user: marta`.
- **A value on a line of its own** is hidden where it stands: in an `<auth-user-pass>`, `<password>` or `[password]`
  block, and below `password:`. Not checked: whether it stays hidden when shown again later. Still shows: a value on
  the line of a tag that is never closed, on the line after `password =`, behind a comment line, more than a few lines
  down, or in a separate string from its label; several plain words below a longer phrase such as "Password for the
  router:", or more than six below "password:".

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

**A file that only your own deny rule covers is missed in a shell command:**

- A name with parentheses that is not quoted (a line of a heredoc or a patch), is escaped or partly quoted inside nested
  quotes or after an unpaired apostrophe, or has more text after it in the same word
  (`f=@app/(auth)/page.tsx;type=text/plain`).
- A name below a folder with `[` in it that is given to `cd`, `pushd` or `-C` (`cd 'app/[id]' && cat page.tsx`).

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

**Outside the filter:** the main agent may describe an excluded agent's work in its own words. That can't be detected.
Claude Code's own logs on disk still hold the originals. metamorph never changes them.
