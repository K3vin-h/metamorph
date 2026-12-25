"use strict";
// Holds an Overview to the shared shapes in docs/contracts.md. Not a test file.
const assert = require("node:assert");

// A shape is a test function, a list of allowed values (Set), [shape] for a list, or an object with exactly those keys.
const str = (v) => typeof v === "string";
const bool = (v) => typeof v === "boolean";
const count = (v) => Number.isInteger(v) && v >= 0;
const time = (v) => str(v) && new Date(v).toJSON() === v;
const or = (shape) => ({ nullable: shape });
const one = (...values) => new Set(values);
const LABEL = one("logged", "inferred");
const KIND = one("test", "build", "lint");
const FILE_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
// An edit by the shell is inferred, never logged.
const EDITORS = { logged: one(...FILE_TOOLS), inferred: one(...FILE_TOOLS, "Bash", "PowerShell") };

function check(value, shape, at) {
    if (typeof shape === "function")
        assert.ok(shape(value), `${at}: ${JSON.stringify(value)}`);
    else if (shape instanceof Set)
        assert.ok(shape.has(value), `${at}: ${JSON.stringify(value)}`);
    else if (Array.isArray(shape)) {
        assert.ok(Array.isArray(value), `${at}: not a list`);
        value.forEach((v, i) => check(v, shape[0], `${at}[${i}]`));
    }
    else if ("nullable" in shape) {
        if (value !== null)
            check(value, shape.nullable, at);
    }
    else {
        assert.deepStrictEqual(Object.keys(value).sort(), Object.keys(shape).sort(), `${at}: keys`);
        for (const key of Object.keys(shape))
            check(value[key], shape[key], `${at}.${key}`);
    }
}

const REF = {
    id: str, parentId: or(str), depth: or(count), type: or(str), description: or(str), model: or(str), toolUseId: or(str),
    status: or(one("running", "finished", "stopped", "unknown")), linkLabel: or(one("logged", "unknown")),
    access: one("open", "excluded", "denied"),
};
const DIGEST = {
    goal: or(str), report: or(str), startedAt: or(time), endedAt: or(time), steps: or(count), requests: or(count),
    durationMs: or(count), tokens: or({ input: count, cacheRead: count, cacheWrite: count, output: count }),
    context: or({ totalTokens: or(count) }), tools: [{ name: str, calls: count, errors: count, denials: count }],
    skills: [str], files: [{ path: str, action: one("read", "edited"), label: LABEL }],
    commits: [{ hash: or(str), subject: str, label: LABEL }], errors: [{ n: count, title: str }],
    checks: [{ n: count, kind: KIND, ok: or(bool) }],
};
const OVERVIEW = {
    version: one(1),
    session: { id: str, title: or(str), goal: or(str), running: bool },
    agents: [{ ...REF, ...DIGEST }],
    conflicts: [{ path: str, agents: [str], overlapping: bool, label: LABEL }],
    claims: [{ agentId: str, kind: KIND, verdict: one("supported", "contradicted", "not found"), stepNs: [count] }],
    timeline: { start: or(time), end: or(time), spans: [{ agentId: str, start: time, end: or(time) }], longestPath: [str] },
    notices: [str],
};
// What an excluded or denied agent's row holds besides id, parentId, depth and access.
const CLOSED = {
    type: null, description: null, model: null, toolUseId: null, status: null, linkLabel: null, goal: null, report: null,
    startedAt: null, endedAt: null, steps: null, requests: null, durationMs: null, tokens: null, context: null,
    tools: [], skills: [], files: [], commits: [], errors: [], checks: [],
};

const index = (agents) => new Map(agents.map((a) => [a.id, a]));

function parentsEnd(agents) {
    const all = index(agents);
    for (const agent of agents) {
        const seen = new Set();
        for (let a = agent; a.parentId !== null && a.parentId !== undefined; a = all.get(a.parentId)) {
            assert.ok(!seen.has(a.id), `parent loop at ${a.id}`);
            seen.add(a.id);
            assert.ok(all.has(a.parentId), `no agent ${a.parentId}`);
        }
    }
}

const RULES = {
    shape: (o) => check(o, OVERVIEW, "overview"),

    parents({ agents }) {
        const [main, ...rest] = agents;
        const byId = index(agents);
        assert.deepStrictEqual([main.id, main.parentId, main.depth], ["main", null, 0]);
        assert.strictEqual(byId.size, agents.length, "IDs are not unique");
        parentsEnd(agents);
        for (const a of rest) {
            // A closed row has no link label, whether or not its parent is known.
            assert.strictEqual(a.linkLabel === "unknown", a.access === "open" && a.parentId === null, a.id);
            // Below an unknown parent the depth stays unknown.
            const above = a.parentId === null ? null : byId.get(a.parentId).depth;
            assert.strictEqual(a.depth, above === null ? null : above + 1, a.id);
        }
    },

    order({ agents }) {
        // A row without a time (main's excluded child) can stand anywhere among its siblings.
        const under = (id) => agents.filter((a) => a.parentId === id);
        const walk = (a) => [a.id, ...under(a.id).flatMap(walk)];
        const lost = agents.slice(1).filter((a) => a.parentId === null).sort((x, y) => x.id < y.id ? -1 : 1);
        assert.deepStrictEqual(agents.map((a) => a.id), [agents[0], ...lost].flatMap(walk), "order of agents");
        for (const parent of agents) {
            const starts = under(parent.id).map((a) => a.startedAt).filter(Boolean);
            assert.deepStrictEqual(starts, [...starts].sort(), `siblings under ${parent.id}`);
        }
    },

    running({ agents, session, timeline }) {
        assert.strictEqual(session.running, agents[0].status === "running", "session.running");
        const running = agents.filter((a) => a.status === "running");
        for (const { id, endedAt, durationMs } of running) {
            const span = timeline.spans.find((x) => x.agentId === id);
            assert.deepStrictEqual([endedAt, durationMs, span?.end], [null, null, null], `${id} is running`);
        }
        if (running.length)
            assert.strictEqual(timeline.end, null, "timeline.end while running");
    },

    longestPath({ agents, timeline }) {
        const { longestPath } = timeline;
        const byId = index(agents);
        assert.strictEqual(longestPath[0], "main", "longestPath starts at main");
        longestPath.slice(1).forEach((id, i) => assert.strictEqual(byId.get(id)?.parentId, longestPath[i], `longestPath: ${id}`));
        const [last] = agents.filter((a) => a.id !== "main" && a.access === "open" && a.endedAt !== null)
            .sort((x, y) => y.endedAt.localeCompare(x.endedAt));
        assert.strictEqual(longestPath.at(-1), last ? last.id : "main", "longestPath ends at the agent that ended last");
    },

    openRows({ agents }) {
        for (const a of agents.filter((x) => x.access === "open"))
            assert.ok(a.status !== null && a.linkLabel !== null, `${a.id}: open without status or link label`);
    },

    whileExcluded({ agents }) {
        if (!agents.some((a) => a.access === "excluded"))
            return;
        for (const a of agents.filter((x) => x.access === "open" && x.id !== "main"))
            assert.ok(a.type !== null && a.parentId !== null, `${a.id}: open and unknown while excluded`);
    },

    closedRows({ agents }) {
        for (const { id, parentId, depth, access, ...rest } of agents.filter((a) => a.access !== "open"))
            assert.deepStrictEqual(rest, CLOSED, `${id}: closed row`);
    },

    errorCount({ agents }) {
        for (const a of agents)
            assert.ok(a.errors.length >= a.tools.reduce((sum, t) => sum + t.errors, 0), `${a.id}: too few errors`);
    },

    // Cross-field: each call is a step, a subagent is started by an Agent call, and an edit needs a tool that edits.
    calls({ agents }) {
        // Holds for made-up data: nothing is asked of an agent whose steps are unknown.
        for (const a of agents.filter((x) => x.access === "open" && x.steps !== null)) {
            const calls = a.tools.reduce((sum, t) => sum + t.calls, 0);
            assert.ok(calls <= a.steps, `${a.id}: ${calls} calls in ${a.steps} steps`);
            // The call that started a closed agent is hidden, so it is not counted.
            if (agents.some((c) => c.parentId === a.id && c.access === "open"))
                assert.ok(a.tools.some((t) => t.name === "Agent" && t.calls), `${a.id}: a parent without an Agent call`);
            for (const { action, label } of a.files)
                assert.ok(action !== "edited" || a.tools.some((t) => EDITORS[label].has(t.name) && t.calls),
                    `${a.id}: ${label} edit without a tool that edits`);
        }
    },

    references({ agents, conflicts, claims, timeline }) {
        const byId = index(agents);
        const ids = [...conflicts.flatMap((c) => c.agents), ...claims.map((c) => c.agentId),
            ...timeline.spans.map((x) => x.agentId), ...timeline.longestPath];
        assert.deepStrictEqual(ids.filter((id) => byId.get(id)?.access !== "open"), [], "names no open agent");
        for (const c of conflicts)
            assert.ok(new Set(c.agents).size === c.agents.length && c.agents.length > 1, `conflict ${c.path}`);
    },

    noFileKey(o) {
        const keys = (v) => v && typeof v === "object"
            ? Object.entries(v).flatMap(([k, x]) => [k, ...keys(x)]) : [];
        assert.ok(!keys(o).includes("file"), "a file key");
    },

    // Further rules of "Values the shapes leave open".
    values({ agents, claims, timeline }) {
        const byId = index(agents);
        const [main] = agents;
        assert.deepStrictEqual([main.type, main.description, main.toolUseId], [null, null, null], "main has no meta");
        assert.ok(["running", "unknown", null].includes(main.status), "status of main");
        for (const a of agents) {
            assert.match(a.id, /^[A-Za-z0-9_-]+$/, "agent ID");
            assert.strictEqual(new Set(a.skills).size, a.skills.length, `${a.id}: a skill twice`);
            assert.strictEqual(a.durationMs === null, a.endedAt === null, `${a.id}: durationMs`);
            for (const { n } of [...a.errors, ...a.checks])
                assert.ok(n < a.steps, `${a.id}: step ${n} of ${a.steps}`);
            if (byId.get(a.parentId)?.access === "excluded")
                assert.strictEqual(a.access, "excluded", `${a.id}: started by an excluded agent`);
        }
        for (const c of claims) {
            if (c.verdict === "not found")
                assert.deepStrictEqual(c.stepNs, [], "stepNs of not found");
            assert.ok(c.stepNs.every((n) => n < byId.get(c.agentId).steps), `${c.agentId}: claim step`);
        }
        const timed = agents.filter((a) => a.startedAt !== null);
        const spans = timeline.spans.map((x) => [x.agentId, x.start, x.end]);
        assert.deepStrictEqual(spans.sort(), timed.map((a) => [a.id, a.startedAt, a.endedAt]).sort(), "spans");
        assert.strictEqual(timeline.start, timed.map((a) => a.startedAt).sort()[0] ?? null, "timeline.start");
        const open = timed.some((a) => a.status === "running");
        assert.strictEqual(timeline.end, open ? null : timed.map((a) => a.endedAt).filter(Boolean).sort().at(-1) ?? null,
            "timeline.end");
    },
};

function checkOverview(overview) {
    for (const rule of Object.values(RULES))
        rule(overview);
}

module.exports = { check, checkOverview, parentsEnd, REF, RULES };
