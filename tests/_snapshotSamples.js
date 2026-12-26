"use strict";
// Makes the three made-up data files (section 10 of the trace contract) from short lists, and does its own adding up:
// it requires nothing from dist. Not a test file. `node tests/_snapshotSamples.js` writes the files again.
const fs = require("node:fs");
const path = require("node:path");
const { union, length } = require("./_snapshotCheck.js");

const SEC = 1000;
const MIN = 60 * SEC;
const sum = (list, f) => list.reduce((total, x) => total + f(x), 0);

// ---- the short lists ----
const prompt = () => ({ type: "prompt" });
const notice = () => ({ type: "notice" });
const skill = (name) => ({ type: "skill", skill: name });
const apiError = () => ({ type: "error" });
// A new request: `ms` of thinking, then its calls one after another. A list inside the list runs side by side.
const reply = (ms, ...calls) => ({ type: "reply", ms, calls });
// Time without a call: "waiting for you", "waiting for agents" or "unknown".
const wait = (ms, doing) => ({ type: "wait", ms, doing });
const call = (tool, ms, more = {}) => ({ tool, ms, ...more });
const bash = (ms, command, program, more = {}) => call("Bash", ms, { command, program, ...more });
const file = (tool, ms, key, lines, more = {}) => call(tool, ms,
    { files: [[key, tool === "Read" ? "read" : "edited"]], lines, ...more });
// Starts the agent `child`. Without `ms` the call lasts as long as that agent works.
const start = (child, ms) => call("Agent", ms ?? duration(child.items), { child });

function duration(items) {
    return sum(items, (item) => (item.ms || 0)
        + sum(item.calls || [], (c) => Array.isArray(c) ? Math.max(...c.map((x) => x.ms)) : c.ms));
}

// ---- one agent ----
const DOING = { Agent: "waiting for agents", Task: "waiting for agents", AskUserQuestion: "waiting for you",
    ExitPlanMode: "waiting for you" };

// Calls that start together: tools share the time, else the earliest waiting call has it all.
function shares(calls) {
    const own = calls.map(() => 0);
    let from = 0;
    for (const to of [...new Set(calls.map((c) => c.ms))].sort((a, b) => a - b)) {
        if (to === from)
            continue;
        const open = calls.map((c, i) => i).filter((i) => calls[i].ms > from);
        const tools = open.filter((i) => !DOING[calls[i].tool]);
        const takers = tools.length ? tools : open.slice(0, 1);
        const each = Math.floor((to - from) / takers.length);
        takers.forEach((i, at) => own[i] += each + (at < (to - from) % takers.length ? 1 : 0));
        from = to;
    }
    return own;
}

const emptyStep = (n, type, turn, at) => ({ n, type, turn, request: null, start: at, ms: null, own: null, end: null,
    outcome: null, segment: null, tool: null, command: null, program: null, files: [], skill: null, agent: null,
    background: false, checks: [], lines: null });

// Returns the agent's steps, segments and request starts. `launched` collects the agents it starts.
function play(spec, at, launched) {
    const steps = [];
    const segments = [];
    const requests = [];
    const isTimed = !spec.isUntimed;
    let now = at;
    let turn = 0;
    let request = null;
    const add = (type) => {
        const step = emptyStep(steps.length + 1, type, turn, isTimed ? now : null);
        steps.push(step);
        return step;
    };
    const segment = (doing, tool, from, ms, own, n, more = {}) => {
        const made = { doing, tool, start: from, ms, own, n, failed: false, end: "known", ...more };
        segments.push(made);
        return made;
    };
    const run = (group) => {
        const own = shares(group);
        const from = now;
        group.forEach((c, i) => {
            const isAgent = c.tool === "Agent";
            const step = add(isAgent ? "subagent" : c.tool === "Skill" ? "skill" : "tool");
            const checks = c.checks || [];
            Object.assign(step, { request, start: isTimed ? from : null, tool: c.tool, outcome: c.out || "ok",
                command: c.command ?? null, program: c.program ?? null, checks, skill: c.skill ?? null,
                background: c.background === true, lines: c.lines ?? null,
                files: (c.files || []).map(([key, action]) => ({ file: key, action, label: "logged" })) });
            if (c.isHidden) {
                Object.assign(step, { agent: "hidden", start: null });
                if (own[i])
                    segment("waiting for agents", null, from, own[i], own[i], null);
                return;
            }
            if (c.child) {
                step.agent = c.child.key;
                launched.push({ spec: c.child, at: from, parent: spec.key, startedBy: step.n });
            }
            if (!isTimed || c.isLost)
                return;
            const end = c.end || "known";
            Object.assign(step, { ms: c.ms, own: own[i], end });
            step.segment = segment(DOING[c.tool] || "tool", c.tool, from, c.ms, own[i], step.n,
                { failed: c.out === "failed", end });
        });
        now += Math.max(...group.map((c) => c.ms));
    };

    for (const item of spec.items) {
        if (item.type === "reply") {
            turn += 1;
            request = requests.length + 1;
            const step = add("reply");
            requests.push(step.start);
            Object.assign(step, { request, ms: 0, own: 0, end: "known" });
            if (!isTimed)
                Object.assign(step, { ms: null, own: null, end: null });
            else if (item.ms) {
                const end = item.end || "known";
                Object.assign(step, { ms: item.ms, own: item.ms, end });
                step.segment = segment("model", null, now, item.ms, item.ms, step.n, { end });
                now += item.ms;
            }
            item.calls.forEach((c) => run(Array.isArray(c) ? c : [c]));
        }
        else if (item.type === "wait") {
            segment(item.doing, null, now, item.ms, item.ms, null);
            now += item.ms;
        }
        else {
            const step = add(item.type);
            if (item.type === "skill")
                step.skill = item.skill;
            if (item.type === "error")
                Object.assign(step, { ms: 0, own: 0, end: "known" });
        }
    }
    segments.sort((a, b) => a.start - b.start || (a.n ?? Number.MAX_SAFE_INTEGER) - (b.n ?? Number.MAX_SAFE_INTEGER));
    for (const step of steps)
        if (step.segment !== null)
            step.segment = segments.indexOf(step.segment);
    return { steps, segments, requests };
}

// ---- requests and rows ----
// How the context grew, as a share of the agent's largest.
const CURVE = [0.12, 0.2, 0.26, 0.34, 0.41, 0.46, 0.58, 0.63, 0.72, 0.8, 0.91, 1];

function usage(starts, top, unknown) {
    const each = (total) => Math.round(total / starts.length);
    return starts.map((at, i) => {
        const x = starts.length === 1 ? CURVE.length - 1 : i / (starts.length - 1) * (CURVE.length - 1);
        const low = Math.floor(x);
        const high = Math.min(CURVE.length - 1, low + 1);
        const context = Math.round(top * (CURVE[low] + (CURVE[high] - CURVE[low]) * (x - low)));
        if (i === unknown)
            return { n: i + 1, start: at, input: null, cacheRead: null, cacheWrite: null, output: null, context: null };
        const input = Math.min(context, each(3000));
        const cacheWrite = Math.min(context - input, each(top * 0.8));
        return { n: i + 1, start: at, input, cacheRead: context - input - cacheWrite, cacheWrite, output: each(top * 0.26),
            context };
    });
}

function rowOf(agent) {
    const { spec, steps, segments, requests } = agent;
    const head = { id: agent.id, parentId: agent.parentRow ? agent.parentRow.id : null, depth: agent.depth,
        startedBy: agent.startedBy, name: agent.name, agentType: spec.type, model: spec.model, status: spec.status };
    if (!steps) {
        return { ...head, start: null, steps: null, requests: null, time: null, tokens: null, context: null,
            contexts: null, tools: null, files: null, skills: null, errors: null, checks: null };
    }
    const own = (doing) => sum(segments.filter((s) => s.doing === doing), (s) => s.own);
    const calls = steps.filter((s) => s.tool !== null);
    const tools = [...new Set(calls.map((s) => s.tool))].map((tool) => {
        const of = calls.filter((s) => s.tool === tool);
        return { tool, calls: of.length, failed: of.filter((s) => s.outcome === "failed").length,
            denied: of.filter((s) => s.outcome === "denied").length,
            own: sum(segments.filter((s) => s.doing === "tool" && s.tool === tool), (s) => s.own),
            missing: of.some((s) => s.ms === null),
            unknown: of.filter((s) => s.outcome === "unknown").length };
    }).sort((a, b) => b.own - a.own || b.calls - a.calls || a.tool.localeCompare(b.tool));
    const files = new Map();
    const skills = new Map();
    for (const step of steps) {
        for (const f of step.files) {
            const entry = files.get(f.file) || { file: f.file, read: 0, edited: 0, first: step.n, label: f.label };
            entry[f.action] += 1;
            files.set(f.file, entry);
        }
        if (step.type === "skill") {
            const entry = skills.get(step.skill) || { skill: step.skill, uses: 0, first: step.n };
            entry.uses += 1;
            skills.set(step.skill, entry);
        }
    }
    const isUsed = requests.length && requests.every((r) => r.context !== null);
    return { ...head,
        start: spec.isUntimed ? null : agent.at, steps: steps.length, requests: requests.length,
        time: spec.isUntimed ? null : { work: own("model") + own("tool"), waitingForYou: own("waiting for you"),
            waitingForAgents: own("waiting for agents"), unknown: own("unknown"),
            about: segments.some((s) => (s.doing === "model" || s.doing === "tool") && s.end !== "known"),
            missing: calls.some((s) => s.ms === null && s.agent !== "hidden") },
        tokens: isUsed ? Object.fromEntries(["input", "cacheRead", "cacheWrite", "output"]
            .map((k) => [k, sum(requests, (r) => r[k])])) : null,
        context: requests.length ? requests[requests.length - 1].context : null,
        contexts: requests.map((r) => r.context),
        tools, files: [...files.values()].sort((a, b) => a.file - b.file), skills: [...skills.values()],
        errors: steps.filter((s) => s.type === "error" || s.outcome === "failed")
            .map((s) => ({ n: s.n, tool: s.tool, start: s.start })),
        checks: steps.flatMap((s) => s.checks.map((c) => ({ n: s.n, ...c, start: s.start }))) };
}

// ---- the whole session ----
const STARTED_AT = "2026-01-05T09:00:00.000Z";

function snapshotOf({ names, main, orphans = [], hidden = 0, notices = [] }) {
    const agents = [];
    const queue = [{ spec: main, at: 0, parent: null, startedBy: null }, ...orphans];
    // The queue grows while it is read: each agent adds the ones it starts.
    for (const launch of queue) {
        const { spec } = launch;
        const played = spec.items ? play(spec, launch.at, queue) : { steps: null, segments: null, requests: null };
        const requests = played.requests && usage(played.requests, spec.top, spec.unknownRequest);
        const parentRow = agents.find((a) => a.spec.key === launch.parent) || null;
        agents.push({ ...launch, ...played, requests, parentRow,
            depth: spec === main ? 0 : parentRow ? parentRow.depth + 1 : null });
    }

    // Numbers: by the time of the first row, untimed agents last, then by key.
    const first = (a) => a.steps && !a.spec.isUntimed ? a.at : Number.MAX_SAFE_INTEGER;
    const [head, ...rest] = agents;
    head.id = head.name = "main";
    head.number = 0;
    rest.sort((a, b) => first(a) - first(b) || a.spec.key.localeCompare(b.spec.key))
        .forEach((a, i) => Object.assign(a, { number: i + 1, id: `agent-${i + 1}` }));
    const bases = new Map();
    for (const a of rest) {
        const base = a.spec.type || "custom agent";
        bases.set(base, [...(bases.get(base) || []), a]);
    }
    for (const [base, group] of bases)
        group.forEach((a, i) => a.name = group.length > 1 ? `${base} ${i + 1}` : base);

    const children = (of) => rest.filter((a) => a.parentRow === of).sort((a, b) => a.startedBy - b.startedBy);
    const walk = (a) => [a, ...children(a).flatMap(walk)];
    const rows = [...walk(head), ...rest.filter((a) => !a.parentRow).flatMap(walk)];

    // Files: numbered by first use, then agent, step and place in the call.
    const uses = agents.flatMap((a) => (a.steps || []).flatMap((s) => s.files.map((f) => ({ f, s, a }))));
    uses.sort((x, y) => x.s.start - y.s.start || x.a.number - y.a.number || x.s.n - y.s.n);
    const numbers = new Map();
    for (const { f } of uses) {
        if (!numbers.has(f.file))
            numbers.set(f.file, numbers.size + 1);
        f.file = numbers.get(f.file);
    }
    const byKey = new Map(agents.map((a) => [a.spec.key, a.id]));
    for (const a of agents)
        for (const step of a.steps || [])
            if (step.agent && step.agent !== "hidden")
                step.agent = byKey.get(step.agent);

    const overviewRows = rows.map(rowOf);
    const isRunning = overviewRows.some((r) => r.status === "running");
    const session = { id: "session", running: isRunning };
    const common = { version: 2, factsOnly: true, revision: 1 };
    const atWork = union(rows.flatMap((a) => (a.segments || [])
        .filter((s) => s.doing === "model" || s.doing === "tool").map((s) => [s.start, s.start + s.ms])));
    const forYou = union(head.segments.filter((s) => s.doing === "waiting for you").map((s) => [s.start, s.start + s.own]));
    const timed = overviewRows.filter((r) => r.time);
    const overview = { ...common, startedAt: STARTED_AT, session,
        time: { work: sum(timed, (r) => r.time.work), clock: length(atWork),
            waitingForYou: length(union([...forYou, ...atWork])) - length(atWork),
            unknown: sum(timed, (r) => r.time.unknown), about: timed.some((r) => r.time.about),
            missing: overviewRows.some((r) => !r.time || r.time.missing) },
        hidden,
        background: sum(agents, (a) => (a.steps || []).filter((s) => s.background && s.tool !== "Agent").length),
        agents: overviewRows, notices };
    const flame = { ...common, session, startedAt: STARTED_AT,
        agents: rows.map((a) => ({ id: a.id, segments: a.segments })),
        waitingForYou: forYou.map(([from, to]) => ({ start: from, ms: to - from })), notices };
    const traces = rows.map((a) => ({ ...common, session, agent: a.id, steps: a.steps, requests: a.requests, notices }));
    return { names, snapshot: { revision: 1, overview, flame, traces } };
}

// ---- the 8 agents of the sketch (metamorph-look.html) ----
function demo() {
    const edit = (ms, key, added, removed) => file("Edit", ms, key, { added, removed, read: null });
    // The last Explore ends on an edit of a file the others change too, after every file has been read once.
    const explore = (k) => ({ key: `e${k}`, type: "Explore", model: "claude-haiku-5-5", status: "finished", top: 38000,
        items: [prompt(), reply(6 * MIN, ...[...Array(6)].map((_, i) =>
            file("Read", k === 6 && i === 5 ? 15 * SEC : 20 * SEC, `file ${3 + k + i}`,
                { added: null, removed: null, read: 40 + 37 * i })), ...(k === 6 ? [edit(5 * SEC, "file 1", 2, 0)] : []))] });
    const test = (ms, ok) => bash(ms, "Ran the tests", "npm",
        { out: ok ? "ok" : "failed", checks: [{ kind: "test", same: 1, ok }] });
    const tester = { key: "t", type: "tester", model: "claude-sonnet-5-6", status: "finished", top: 64000, items: [
        prompt(), skill("test"),
        reply(6 * MIN, edit(160 * SEC, "file 2", 3, 0), test(160 * SEC, false),
            edit(160 * SEC, "file 1", 4, 1)),
        reply(4 * MIN, test(3 * MIN, false), test(3 * MIN, true))] };
    const checked = (kind, same, command) => bash(MIN, command, "npm", { checks: [{ kind, same, ok: true }] });
    const main = { key: "main", type: null, model: "claude-opus-5-6", status: "unknown", top: 118000, items: [
        prompt(), skill("planner"),
        reply(8 * MIN, ...[1, 2, 3, 4, 5, 6].map((k) => start(explore(k), 0))),
        reply(MIN, bash(75 * SEC, "Listed files", "ls"), bash(75 * SEC, "Searched text", "grep"),
            bash(75 * SEC, "Checked changes", "git"), bash(75 * SEC, "Installed packages", "npm")),
        reply(4 * MIN, edit(80 * SEC, "file 1", 24, 3), edit(80 * SEC, "file 2", 61, 0), edit(80 * SEC, "file 1", 8, 12)),
        reply(0), wait(185 * MIN, "waiting for you"), prompt(),
        reply(16 * MIN, bash(MIN, "Ran a script", "node"), bash(MIN, "Ran a script", "node"), start(tester, 0),
            bash(90 * SEC, "Checked changes", "git"), bash(90 * SEC, "Searched text", "grep"),
            edit(90 * SEC, "file 1", 5, 2), edit(90 * SEC, "file 2", 17, 9)),
        skill("check"),
        reply(0), wait(12 * MIN, "waiting for agents"), notice(),
        reply(12 * MIN, bash(MIN, "Checked changes", "git"), bash(MIN, "Saved the work", "git"),
            checked("build", 1, "Ran the build"), checked("lint", 2, "Ran lint"))] };
    return snapshotOf({ names: { agents: ["tester"], skills: ["planner", "check", "test"] }, main });
}

// ---- one agent, with everything that can go wrong ----
function one() {
    const check = (kind, same, ok, command = "Ran the tests", program = "npm", out) => bash(20 * SEC, command, program,
        { out: out || (ok === false ? "failed" : "ok"), checks: [{ kind, same, ok }] });
    const edit = () => file("Edit", 2 * SEC, "one", { added: 4, removed: 1, read: null });
    const main = { key: "main", type: null, model: "claude-opus-5-6", status: "unknown", top: 90000, unknownRequest: 2,
        items: [
            prompt(),
            reply(30 * SEC, check("test", 1, false), edit()),
            reply(40 * SEC, check("test", 1, false), edit()),
            reply(50 * SEC, edit(), check("test", 1, true)),
            // A check whose result can't be known, and one tried once.
            reply(20 * SEC, check("test", 2, null, "Ran a command", null), check("lint", 3, true, "Ran lint")),
            reply(10 * SEC, call("Read", SEC, { out: "failed" }),
                file("Read", SEC, "two", { added: null, removed: null, read: 120 })),
            reply(15 * SEC, bash(3 * SEC, "Removed files", "rm", { out: "denied" })),
            apiError(),
            // No result: its length is a guess up to the next reply, which then has no time of its own.
            reply(5 * SEC, call("WebFetch", 45 * SEC, { out: "unknown", end: "guessed" })),
            reply(0, bash(200, "Started the app", "npm", { out: "unknown", background: true })),
            // No result and a prompt comes first: the call is lost.
            reply(25 * SEC, bash(0, "Ran a command", null, { out: "unknown", isLost: true })),
            wait(10 * MIN, "unknown"), prompt(),
            reply(35 * SEC),
        ] };
    return snapshotOf({ names: { agents: [], skills: [] }, main });
}

// ---- sixty agents ----
function sixty() {
    let made = 0;
    const perType = {};
    const MODELS = ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6"];
    // `edits`: a file of main's that this agent edits where the others search.
    const agent = (type, more = {}, extra = [], edits = null) => {
        const i = ++made;
        perType[type] = (perType[type] || 0) + 1;
        const key = `a${String(i).padStart(2, "0")}`;
        return { key, type, model: MODELS[i % 3], status: "finished", top: 20000 + 1000 * (i % 30), items: [
            prompt(),
            reply((5 + i % 7) * SEC, file("Read", SEC, `shared ${i % 9}`, { added: null, removed: null, read: 30 + i }),
                edits ? file("Edit", (1 + i % 3) * SEC, edits, { added: 1, removed: 1, read: null })
                    : call("Grep", (1 + i % 3) * SEC)),
            ...extra,
            reply((3 + i % 5) * SEC, bash(2 * SEC, "Checked changes", "git")),
            reply(2 * SEC)], ...more };
    };
    const explore = (more, extra) => agent("Explore", more, extra);
    const reviewer = (more, extra) => agent("reviewer", more, extra);
    const custom = (more, extra, edits) => agent(null, more, extra, edits);
    // An agent that starts the agents given and waits for them.
    const boss = (type, ...children) => agent(type, {}, [reply(SEC, children.map((c) => start(c)))]);

    // main -> 1 -> 2 -> 3 -> 4 -> 5 levels.
    const chain = boss("general-purpose", boss("Plan", boss("claude", boss("general-purpose", explore()))));
    const unreadable = explore({ items: null });
    const idle = custom({ items: [prompt()] });
    const untimed = custom({ isUntimed: true, status: "unknown" });
    const overlapping = agent("general-purpose", {}, [reply(2 * SEC, [call("Read", 3 * SEC),
        call("Grep", 6 * SEC), bash(9 * SEC, "Searched text", "rg")])]);
    const restarted = explore({}, [reply(0), wait(2 * MIN, "waiting for agents"), notice()]);
    const skilled = reviewer({}, [skill("check")]);
    const running = explore({ status: "running" });
    running.items = [prompt(), reply(4 * SEC, bash(2 * MIN, "Ran the tests", "npm", { out: "unknown", end: "running" }))];

    const waves = [
        // Each wave has at most six agents at work at once.
        [chain, boss("Plan", explore(), reviewer()), overlapping, restarted, reviewer()],
        [unreadable, idle, untimed, boss("general-purpose", custom({}, [], "main 0"), explore()), boss("Plan", reviewer())],
        [skilled, boss("general-purpose", boss("Plan", explore())), boss("claude", reviewer(), reviewer()), custom({}, [], "main 0")],
    ];
    const group = (edits) => [reviewer(), reviewer(), reviewer(), explore(), explore(), custom({}, [], edits)];
    waves.push(group("main 1"), group());
    const orphans = [explore(), explore()].map((spec, i) => ({ spec, at: (20 + i) * SEC, parent: null, startedBy: null }));
    // What is left of 24 Explore and of the 17 of other types.
    const tail = [];
    const others = () => ["general-purpose", "Plan", "claude"].reduce((n, type) => n + (perType[type] || 0), 0);
    while (others() < 17)
        tail.push(agent(["general-purpose", "Plan", "claude"][tail.length % 3]));
    while (perType.Explore < 24)
        tail.push(explore());
    for (let i = 0; i < tail.length; i += 6)
        waves.push(tail.slice(i, i + 6));
    waves.push([running]);

    const items = [prompt()];
    const count = () => sum(items, (item) => 1 + (item.calls || []).flat().length);
    const launch = (wave, more) => reply(2 * SEC, wave.map((c) => ({ ...start(c, c === idle || c === untimed ? SEC
        : c === unreadable ? MIN : undefined), ...more })));
    const work = (i) => [call("Read", SEC), call("Grep", SEC), file("Edit", 2 * SEC, `main ${i % 4}`,
        { added: 1 + i % 20, removed: i % 6, read: null }), bash(3 * SEC, "Ran lint", "npm")];
    items.push(reply(SEC, call("Agent", 30 * SEC, { isHidden: true })));
    waves.slice(0, -1).forEach((wave, i) => items.push(reply(3 * SEC, ...work(i)), launch(wave)));
    // Up to 297 steps here; the three that follow make 300.
    for (let i = waves.length; count() < 297; i++)
        items.push(reply((1 + i % 4) * SEC, ...work(i).slice(0, 297 - count() - 1)));
    // Started in the background, so its own command is the one call still running.
    items.push(reply(2 * SEC, call("Agent", 0, { child: running, out: "unknown", background: true })), reply(SEC));
    const main = { key: "main", type: null, model: "claude-opus-5-6", status: "running", top: 160000, items };
    return snapshotOf({ names: { agents: ["reviewer"], skills: ["check"] }, main, orphans, hidden: 2,
        notices: ["A log could not be read in full, so its numbers are unknown."] });
}

const ROOT = path.join(__dirname, "..");
const SAMPLES = [
    { file: path.join(ROOT, "tests", "fixtures", "flame-1.json"), make: one },
    { file: path.join(ROOT, "dist", "chip", "demo.json"), make: demo },
    { file: path.join(ROOT, "tests", "fixtures", "flame-60.json"), make: sixty },
];
const textOf = (sample) => JSON.stringify(sample.make()) + "\n";

if (require.main === module) {
    for (const sample of SAMPLES) {
        fs.mkdirSync(path.dirname(sample.file), { recursive: true });
        fs.writeFileSync(sample.file, textOf(sample));
    }
}

module.exports = { SAMPLES, textOf };
