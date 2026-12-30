"use strict";
// Holds a snapshot to section 1 of the trace contract: keys, values, order, sums and links. Not a test file.
// It requires nothing from dist. checkFacts is called in tests/snapshotSamples.test.js, not here.
const assert = require("node:assert");

// A shape is a test function, a Set of allowed values, [shape] for a list, or an object with exactly those keys.
const str = (v) => typeof v === "string";
const bool = (v) => typeof v === "boolean";
const count = (v) => Number.isSafeInteger(v) && v >= 0;
const from1 = (v) => Number.isSafeInteger(v) && v >= 1;
const or = (shape) => ({ nullable: shape });
const one = (...values) => new Set(values);

function check(value, shape, at) {
    if (typeof shape === "function" || shape instanceof Set) {
        const isAllowed = shape instanceof Set ? shape.has(value) : shape(value);
        assert.ok(isAllowed, `${at}: ${JSON.stringify(value)}`);
    }
    else if (Array.isArray(shape)) {
        assert.ok(Array.isArray(value), `${at}: not a list`);
        value.forEach((v, i) => check(v, shape[0], `${at}[${i}]`));
    }
    else if ("nullable" in shape) {
        if (value !== null)
            check(value, shape.nullable, at);
    }
    else {
        assert.ok(value !== null && typeof value === "object", `${at}: not an object`);
        assert.deepStrictEqual(Object.keys(value).sort(), Object.keys(shape).sort(), `${at}: keys`);
        for (const key of Object.keys(shape))
            check(value[key], shape[key], `${at}.${key}`);
    }
}

const TOOL_NAMES = ["Agent", "AskUserQuestion", "Bash", "BashOutput", "CronCreate", "CronDelete", "CronList", "Edit",
    "EnterPlanMode", "EnterWorktree", "ExitPlanMode", "ExitWorktree", "Glob", "Grep", "KillBash", "KillShell",
    "ListMcpResourcesTool", "LS", "LSP", "Monitor", "MultiEdit", "NotebookEdit", "NotebookRead", "PowerShell", "Read",
    "ReadMcpResourceTool", "ScheduleWakeup", "SendMessage", "Skill", "SlashCommand", "SubagentHandback", "Task",
    "TaskCreate", "TaskGet", "TaskList", "TaskOutput", "TaskStop", "TaskUpdate", "TeamCreate", "TeamDelete",
    "TodoWrite", "ToolSearch", "WebFetch", "WebSearch", "Workflow", "Write", "MCP tools", "other tools"];
const BUILT_IN = ["general-purpose", "Explore", "Plan", "claude", "claude-code-guide", "statusline-setup",
    "output-style-setup", "verification", "workflow-subagent", "web-fetch"];
// Section 3.
const COMMANDS = ["Ran a command", "Ran the tests", "Ran the build", "Ran lint", "Checked types", "Installed packages",
    "Removed packages", "Started the app", "Ran a script", "Worked with packages", "Worked with containers",
    "Checked changes", "Prepared changes", "Saved the work", "Sent the work", "Got changes", "Worked with branches",
    "Joined changes", "Set changes aside or undid them", "Used GitHub", "Searched text", "Searched for files",
    "Listed files", "Read a file", "Worked on text", "Compared files", "Made a folder", "Made a file", "Removed files",
    "Moved files", "Copied files", "Changed permissions", "Asked a web address", "Packed or unpacked files",
    "Printed text", "Waited", "Worked with processes", "Tried to save the work", "Tried to send the work",
    "Tried to install packages", "Tried to remove packages"].flatMap((words) => words === "Ran a command" ? [words] : [words, `${words} and more`])
    .concat("A command that didn't run");
const PROGRAMS = ("npm pnpm yarn bun npx jest vitest mocha pytest ctest eslint ruff flake8 tsc mypy node python python3 "
    + "ruby deno tsx bash sh zsh pip pip3 brew apt apt-get cargo go make cmake docker git gh grep rg find fd ls tree "
    + "cat head tail less sed awk sort uniq cut jq wc diff mkdir touch rm rmdir mv cp chmod curl wget tar zip unzip "
    + "echo printf sleep ps kill pkill").split(" ");
const MODEL = /^claude-(?:(?:fable|haiku|mythos|opus|sonnet)(?:-\d{1,2}){1,2}|\d{1,2}(?:-\d{1,2})?-(?:fable|haiku|mythos|opus|sonnet))$/;
const NOTICES = new Set([
    "Your user settings file could not be used, so logs are hidden and your agent and skill names are not shown. Fix that file to see them.",
    "This project's settings file could not be used, so logs are hidden and your agent and skill names are not shown. Fix that file to see them.",
    "This project's local settings file could not be used, so logs are hidden and your agent and skill names are not shown. Fix that file to see them.",
    "A Read rule could not be understood, so logs are hidden and your agent and skill names are not shown. Fix the rule in your settings file: Read(path), with a plain gitignore pattern.",
    "Your settings hold more extra folders and rules than metamorph can follow, so logs are hidden and your agent and skill names are not shown. Remove some of them to see them.",
    "Your organization's settings could not be read, so logs are hidden and your agent and skill names are not shown. Ask your administrator to fix the managed settings file.",
    "Your organization sets rules in a way metamorph can't read, so logs are hidden and your agent and skill names are not shown. Sessions that run with metamorph installed save their rules and can be shown.",
    "The rules of this session are missing or damaged, so your agent and skill names are not shown.",
    "The folder this session ran in is gone, and its rules with it, so your agent and skill names are not shown.",
    "This session ran in a git worktree whose main checkout can't be found, so its rules may be missing and your agent and skill names are not shown.",
    "CLAUDE_CONFIG_DIR is not a full path, so your settings can't be found and logs and your agent and skill names are not shown. Set it to a full path.",
    "A Read rule covers Claude Code's logs, so they are not opened.",
    "Only the rules in settings files are known for this session, not ones set on the command line.",
    "Hooks or mods are turned off, or metamorph can't tell, so the pane and run records stay off.",
    "A log could not be read in full, so its numbers are unknown.",
    "The subagent logs could not be listed.",
    "Some subagents have no log that could be read.",
    "No metamorph settings were found, so the defaults apply.",
    "Your agent and skill names are not shown, because this session's rules can't all be read.",
]);
const isNotice = (s) => NOTICES.has(s) || /^[1-9]\d* agent files? (?:was|were) skipped\.$/.test(s)
    || /^[1-9]\d* log lines? could not be read\.$/.test(s);

const TOOL = one(...TOOL_NAMES);
const DOING = one("model", "tool", "waiting for you", "waiting for agents", "unknown");
const END = one("known", "guessed", "running");
const KIND = one("test", "build", "lint");
const LABEL = one("logged", "inferred");
const ID = (v) => str(v) && /^(?:main|agent-[1-9]\d*)$/.test(v);
const iso = (v) => str(v) && new Date(v).toJSON() === v && /^20[2-9]\d-|^2100-/.test(v);
const session = { id: (v) => v === "session" || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v), running: bool };
const head = { version: one(2), factsOnly: one(true), revision: from1, session };

const overviewShape = (names) => {
    const skill = (v) => v === "name not shown" || names.skills.has(v);
    const time = { work: count, waitingForYou: count, waitingForAgents: count, unknown: count, about: bool, missing: bool };
    return { ...head, startedAt: or(iso),
        time: { work: count, clock: count, waitingForYou: count, unknown: count, about: bool, missing: bool },
        hidden: count, background: count, notices: [isNotice],
        agents: [{ id: ID, parentId: or(ID), depth: or(count), startedBy: or(from1), name: str,
            agentType: or((v) => BUILT_IN.includes(v) || names.agents.has(v)), model: or((v) => MODEL.test(v)),
            status: one("running", "finished", "stopped", "unknown"), start: or(count), steps: or(count),
            requests: or(count), time: or(time),
            tokens: or({ input: count, cacheRead: count, cacheWrite: count, output: count }), context: or(count),
            contexts: or([or(count)]),
            tools: or([{ tool: TOOL, calls: count, failed: count, denied: count, own: count, missing: bool, unknown: count }]),
            files: or([{ file: from1, read: count, edited: count, first: from1, label: LABEL }]),
            skills: or([{ skill, uses: from1, first: from1 }]),
            errors: or([{ n: from1, tool: or(TOOL), start: or(count) }]),
            checks: or([{ n: from1, kind: KIND, same: from1, ok: or(bool), start: or(count) }]) }] };
};

const segment = { doing: DOING, tool: or(TOOL), start: count, ms: count, own: count, n: or(from1), failed: bool, end: END };
const flameShape = { ...head, startedAt: or(iso), notices: [isNotice],
    agents: [{ id: ID, segments: or([segment]) }], waitingForYou: [{ start: count, ms: count }] };

const traceShape = (names) => {
    const skill = (v) => v === "name not shown" || names.skills.has(v);
    const lines = { added: or(count), removed: or(count), read: or(count) };
    return { ...head, agent: ID, notices: [isNotice],
        requests: or([{ n: from1, start: or(count), input: or(count), cacheRead: or(count), cacheWrite: or(count),
            output: or(count), context: or(count) }]),
        steps: or([{ n: from1, type: one("prompt", "notice", "reply", "tool", "skill", "subagent", "error", "summary"),
            turn: count, request: or(from1), start: or(count), ms: or(count), own: or(count), end: or(END),
            outcome: or(one("ok", "failed", "denied", "unknown")), segment: or(count), tool: or(TOOL),
            command: or(one(...COMMANDS)), program: or(one(...PROGRAMS)),
            files: [{ file: from1, action: one("read", "edited"), label: LABEL }], skill: or(skill),
            agent: or((v) => v === "hidden" || ID(v)), background: bool,
            checks: [{ kind: KIND, same: from1, ok: or(bool) }], lines: or(lines) }]) };
};

const sum = (list, f) => list.reduce((total, x) => total + f(x), 0);
const isWork = (s) => s.doing === "model" || s.doing === "tool";

// Intervals joined where they touch or overlap.
function union(intervals) {
    const out = [];
    for (const [from, to] of [...intervals].sort((a, b) => a[0] - b[0])) {
        const last = out[out.length - 1];
        if (to <= from)
            continue;
        if (last && from <= last[1])
            last[1] = Math.max(last[1], to);
        else
            out.push([from, to]);
    }
    return out;
}
const length = (intervals) => sum(intervals, ([from, to]) => to - from);
const span = (s) => [s.start, s.start + s.ms];

function checkRows(rows, traces, names, isFresh) {
    const byId = new Map(rows.map((r) => [r.id, r]));
    assert.strictEqual(byId.size, rows.length, "agent ids are different");
    assert.strictEqual(rows[0] && rows[0].id, "main", "main comes first");
    const numbers = rows.slice(1).map((r) => Number(r.id.slice("agent-".length))).sort((a, b) => a - b);
    if (isFresh)
        numbers.forEach((n, i) => assert.strictEqual(n, i + 1, "agent numbers have no gaps"));

    const bases = new Map();
    for (const row of rows.slice(1)) {
        const base = row.agentType || "custom agent";
        bases.set(base, [...(bases.get(base) || []), row]);
    }
    assert.strictEqual(rows[0].name, "main");
    for (const [base, group] of bases) {
        group.sort((a, b) => Number(a.id.slice(6)) - Number(b.id.slice(6)));
        group.forEach((r, i) => assert.strictEqual(r.name, group.length > 1 ? `${base} ${i + 1}` : base, `name of ${r.id}`));
    }

    for (const row of rows) {
        if (row.id === "main" || row.parentId === null) {
            assert.strictEqual(row.parentId, null);
            assert.strictEqual(row.depth, row.id === "main" ? 0 : null, `depth of ${row.id}`);
            if (row.id !== "main")
                assert.strictEqual(row.startedBy, null);
            continue;
        }
        const parent = byId.get(row.parentId);
        assert.ok(parent, `parent of ${row.id} is shown`);
        assert.strictEqual(row.depth, parent.depth === null ? null : parent.depth + 1, `depth of ${row.id}`);
        const steps = traces.get(parent.id).steps;
        if (row.startedBy !== null && steps) {
            const step = steps[row.startedBy - 1];
            assert.ok(step && step.type === "subagent" && step.agent === row.id, `startedBy of ${row.id}`);
        }
    }

    // main, then depth first, siblings by the call that started them, unknown parents last by number.
    const children = (id) => rows.filter((r) => r.parentId === id)
        .sort((a, b) => (a.startedBy ?? Number.MAX_SAFE_INTEGER) - (b.startedBy ?? Number.MAX_SAFE_INTEGER));
    const walk = (row) => [row.id, ...children(row.id).flatMap(walk)];
    const orphans = rows.filter((r) => r.id !== "main" && r.parentId === null)
        .sort((a, b) => Number(a.id.slice(6)) - Number(b.id.slice(6)));
    assert.deepStrictEqual(rows.map((r) => r.id), [...walk(rows[0]), ...orphans.flatMap(walk)], "row order");
}

function checkSegments(segments, at) {
    segments.forEach((s, i) => {
        assert.ok(s.own <= s.ms, `${at}[${i}]: own above ms`);
        const isCall = s.tool !== null;
        if (!isCall) {
            assert.ok(s.own === s.ms && s.ms > 0, `${at}[${i}]: a stretch without a call has a length, all its own`);
            assert.ok(s.doing !== "tool" && !s.failed, `${at}[${i}]`);
        }
        const last = segments[i - 1];
        if (last)
            assert.ok(last.start < s.start || (last.start === s.start && (last.n ?? Infinity) <= (s.n ?? Infinity)),
                `${at}[${i}]: order`);
    });
    const covered = union(segments.map(span));
    const own = sum(segments, (s) => s.own);
    assert.ok(covered.length <= 1, `${at}: a gap between segments`);
    assert.strictEqual(own, length(covered), `${at}: own adds up to the span`);
    const calls = union(segments.filter((s) => s.tool !== null).map(span));
    const rest = segments.filter((s) => s.tool === null).map(span);
    assert.strictEqual(length(union([...calls, ...rest])), length(calls) + sum(rest, ([a, b]) => b - a),
        `${at}: a stretch without a call overlaps something`);
}

function checkSteps(row, trace, segments, at) {
    const { steps, requests } = trace;
    assert.strictEqual(steps.length, row.steps, `${at}: steps`);
    assert.strictEqual(requests.length, row.requests, `${at}: requests`);
    steps.forEach((s, i) => assert.strictEqual(s.n, i + 1, `${at}: step numbers`));
    for (const s of segments)
        if (s.n !== null)
            assert.ok(steps[s.n - 1], `${at}: segment of step ${s.n}`);

    let turn = 0;
    for (const step of steps) {
        const here = `${at} step ${step.n}`;
        if (step.type === "reply")
            turn += 1;
        assert.strictEqual(step.turn, turn, `${here}: turn`);
        if (step.request !== null)
            assert.ok(step.request <= requests.length, `${here}: request`);
        const isCall = step.tool !== null;
        assert.strictEqual(step.outcome !== null, isCall, `${here}: outcome`);
        assert.ok(!isCall || ["tool", "skill", "subagent"].includes(step.type), `${here}: type`);
        assert.ok(step.command !== null || step.program === null, `${here}: program`);
        assert.strictEqual(step.command === null, step.tool !== "Bash", `${here}: command`);
        assert.ok(step.outcome === "ok" || step.files.length === 0, `${here}: files of a call that did not work`);
        assert.ok(step.outcome !== "denied" || step.checks.length === 0, `${here}: checks of a denied call`);
        assert.strictEqual(step.ms === null, step.own === null, `${here}: own`);
        assert.strictEqual(step.ms === null, step.end === null, `${here}: end`);
        if (step.type === "reply" || step.type === "error") {
            const of = segments.filter((s) => s.n === step.n && s.doing === "model");
            // Without a time, a reply has no length either.
            const total = (key) => step.start === null ? null : sum(of, (s) => s[key]);
            assert.strictEqual(step.ms, total("ms"), `${here}: ms`);
            assert.strictEqual(step.own, total("own"), `${here}: own`);
            assert.strictEqual(step.segment, of.length ? segments.indexOf(of[0]) : null, `${here}: segment`);
            if (of.length)
                assert.deepStrictEqual([step.start, step.end], [of[0].start, of[of.length - 1].end], here);
        }
        else if (!isCall) {
            assert.deepStrictEqual([step.ms, step.segment], [null, null], `${here}: no length`);
        }
        else if (step.segment !== null) {
            const s = segments[step.segment];
            assert.ok(s, `${here}: segment`);
            assert.deepStrictEqual([s.n, s.tool, s.start, s.ms, s.own, s.end, s.failed],
                [step.n, step.tool, step.start, step.ms, step.own, step.end, step.outcome === "failed"], `${here}: segment`);
        }
        else {
            assert.strictEqual(step.ms, null, `${here}: a length without a segment`);
            assert.ok(!segments.some((s) => s.n === step.n), `${here}: has a segment`);
        }
    }

    requests.forEach((r, i) => {
        assert.strictEqual(r.n, i + 1, `${at}: request numbers`);
        const four = [r.input, r.cacheRead, r.cacheWrite, r.output];
        const isUnknown = four.includes(null);
        assert.ok(!isUnknown || four.every((v) => v === null), `${at}: request ${r.n} is half known`);
        assert.strictEqual(r.context, isUnknown ? null : r.input + r.cacheRead + r.cacheWrite, `${at}: context`);
    });
    assert.deepStrictEqual(row.contexts, requests.map((r) => r.context), `${at}: contexts`);
    assert.strictEqual(row.context, requests.length ? requests[requests.length - 1].context : null, `${at}: context`);
    const tokens = requests.length && requests.every((r) => r.context !== null)
        ? Object.fromEntries(["input", "cacheRead", "cacheWrite", "output"].map((k) => [k, sum(requests, (r) => r[k])]))
        : null;
    assert.deepStrictEqual(row.tokens, tokens, `${at}: tokens`);
}

// What a row says about its steps.
function checkRowLists(row, steps, segments, at) {
    const calls = steps.filter((s) => s.tool !== null);
    const labels = [...new Set(calls.map((s) => s.tool))];
    assert.deepStrictEqual([...row.tools].sort((a, b) => a.tool.localeCompare(b.tool)), labels.sort((a, b) => a.localeCompare(b))
        .map((tool) => {
            const of = calls.filter((s) => s.tool === tool);
            return { tool, calls: of.length, failed: of.filter((s) => s.outcome === "failed").length,
                denied: of.filter((s) => s.outcome === "denied").length,
                own: sum(segments.filter((s) => s.doing === "tool" && s.tool === tool), (s) => s.own),
                missing: of.some((s) => s.ms === null),
                unknown: of.filter((s) => s.outcome === "unknown").length };
        }), `${at}: tools`);
    row.tools.slice(1).forEach((t, i) => {
        const last = row.tools[i];
        assert.ok((last.own - t.own || last.calls - t.calls || t.tool.localeCompare(last.tool)) > 0, `${at}: order of tools`);
    });

    const files = new Map();
    for (const step of steps) {
        for (const f of step.files) {
            const entry = files.get(f.file) || { file: f.file, read: 0, edited: 0, first: step.n, label: "inferred" };
            entry[f.action] += 1;
            if (f.label === "logged")
                entry.label = "logged";
            files.set(f.file, entry);
        }
    }
    assert.deepStrictEqual(row.files, [...files.values()].sort((a, b) => a.file - b.file), `${at}: files`);

    const skills = new Map();
    for (const step of steps.filter((s) => s.type === "skill")) {
        // Skills without a shown name can't be told apart here.
        const entry = skills.get(step.skill) || { skill: step.skill, uses: 0, first: step.n };
        entry.uses += 1;
        skills.set(step.skill, entry);
    }
    if (!skills.has("name not shown"))
        assert.deepStrictEqual(row.skills, [...skills.values()], `${at}: skills`);

    assert.deepStrictEqual(row.errors, steps.filter((s) => s.type === "error" || s.outcome === "failed")
        .map((s) => ({ n: s.n, tool: s.tool, start: s.start })), `${at}: errors`);
    assert.deepStrictEqual(row.checks, steps.flatMap((s) => s.checks.map((c) => ({ n: s.n, kind: c.kind, same: c.same,
        ok: c.ok, start: s.start }))), `${at}: checks`);
}

// snapshot: { revision, overview, flame, traces }, other keys are left alone. names: lists or Sets.
// isFresh false: a running server keeps its numbers, so they may have gaps.
function checkSnapshot({ snapshot, names, isFresh = true }) {
    const known = { agents: new Set(names.agents), skills: new Set(names.skills) };
    const { revision, overview, flame, traces } = snapshot;
    check(overview, overviewShape(known), "overview");
    check(flame, flameShape, "flame");
    check(traces, [traceShape(known)], "traces");

    for (const part of [overview, flame, ...traces]) {
        assert.strictEqual(part.revision, revision, "one revision");
        assert.deepStrictEqual(part.session, overview.session, "one session");
    }
    assert.strictEqual(flame.startedAt, overview.startedAt);
    const rows = overview.agents;
    const ids = rows.map((r) => r.id);
    assert.deepStrictEqual(flame.agents.map((a) => a.id), ids, "flame has the same order");
    assert.deepStrictEqual(traces.map((t) => t.agent), ids, "traces have the same order");
    checkRows(rows, new Map(traces.map((t) => [t.agent, t])), known, isFresh);

    const fileNumbers = new Set();
    const work = [];
    rows.forEach((row, i) => {
        const { segments } = flame.agents[i];
        const { steps, requests } = traces[i];
        const at = row.id;
        if (segments === null) {
            const unread = [row.start, row.steps, row.requests, row.time, row.tokens, row.context, row.contexts, row.tools,
                row.files, row.skills, row.errors, row.checks, steps, requests];
            assert.ok(unread.every((v) => v === null), `${at}: a log that can't be read gives nothing`);
            return;
        }
        checkSegments(segments, at);
        work.push(...segments.filter(isWork).map(span));
        checkSteps(row, traces[i], segments, at);
        checkRowLists(row, steps, segments, at);
        row.files.forEach((f) => fileNumbers.add(f.file));

        assert.strictEqual(row.start === null, segments.length === 0 && row.time === null, `${at}: start and time`);
        if (row.time === null)
            return;
        if (segments.length)
            assert.strictEqual(Math.min(...segments.map((s) => s.start)), row.start, `${at}: start`);
        const of = (doing) => sum(segments.filter((s) => s.doing === doing), (s) => s.own);
        assert.strictEqual(row.time.work, of("model") + of("tool"), `${at}: work`);
        assert.strictEqual(row.time.work, of("model") + sum(row.tools, (t) => t.own), `${at}: model and tools`);
        assert.strictEqual(row.time.waitingForYou, of("waiting for you"), `${at}: waiting for you`);
        assert.strictEqual(row.time.waitingForAgents, of("waiting for agents"), `${at}: waiting for agents`);
        assert.strictEqual(row.time.unknown, of("unknown"), `${at}: unknown`);
        assert.strictEqual(row.time.about, segments.some((s) => isWork(s) && s.end !== "known"), `${at}: about`);
    });
    if (isFresh)
        [...fileNumbers].sort((a, b) => a - b).forEach((n, i) => assert.strictEqual(n, i + 1, "file numbers have no gaps"));

    for (const trace of traces)
        for (const step of trace.steps || [])
            assert.ok(step.agent === null || step.agent === "hidden" || ids.includes(step.agent), "a shown agent");

    const forYou = flame.waitingForYou.map(span);
    forYou.slice(1).forEach(([from], i) => assert.ok(from >= forYou[i][1], "waitingForYou in order, never overlapping"));
    const mainTime = rows[0].time;
    if (mainTime)
        assert.strictEqual(length(forYou), mainTime.waitingForYou, "waitingForYou is main's");
    const atWork = union(work);
    const timed = rows.filter((r) => r.time !== null);
    assert.deepStrictEqual(overview.time, {
        work: sum(timed, (r) => r.time.work),
        clock: length(atWork),
        waitingForYou: length(union([...forYou, ...atWork])) - length(atWork),
        unknown: sum(timed, (r) => r.time.unknown),
        about: timed.some((r) => r.time.about),
        missing: rows.some((r) => r.time === null || r.time.missing),
    }, "overview.time");
    assert.strictEqual(overview.session.running, rows.some((r) => r.status === "running"), "session.running");
    const background = traces.flatMap((t) => t.steps || [])
        .filter((s) => s.background && s.tool !== "Agent" && s.tool !== "Task").length;
    assert.strictEqual(overview.background, background, "background");
    return snapshot;
}

module.exports = { checkSnapshot, union, length };
