"use strict";
// Holds tests/fixtures/overview.json to the shared shapes in docs/contracts.md.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { mkTemp, rmTemp } = require("./_setup.js");
const { writeAgentsSession, makeRecent } = require("./_agentsFixture.js");
const fs = require("fs");
const overview = require(path.join(__dirname, "fixtures", "overview.json"));

// A shape is a test function, a list of allowed values (Set), [shape] for a list, or an object with exactly those keys.
const str = (v) => typeof v === "string";
const bool = (v) => typeof v === "boolean";
const count = (v) => Number.isInteger(v) && v >= 0;
const time = (v) => str(v) && new Date(v).toJSON() === v;
const or = (shape) => ({ nullable: shape });
const one = (...values) => new Set(values);
const LABEL = one("logged", "inferred");
const KIND = one("test", "build", "lint");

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

const byId = new Map(overview.agents.map((a) => [a.id, a]));
const isOpen = (id) => byId.get(id)?.access === "open";

function parentsEnd(agents) {
    const all = new Map(agents.map((a) => [a.id, a]));
    for (const agent of agents) {
        const seen = new Set();
        for (let a = agent; a.parentId !== null && a.parentId !== undefined; a = all.get(a.parentId)) {
            assert.ok(!seen.has(a.id), `parent loop at ${a.id}`);
            seen.add(a.id);
            assert.ok(all.has(a.parentId), `no agent ${a.parentId}`);
        }
    }
}

test("exact keys, types and allowed values", () => check(overview, OVERVIEW, "overview"));

test("the sample is varied enough to draw every state", () => {
    const all = (key) => new Set(overview.agents.map((a) => a[key]));
    assert.strictEqual(overview.agents.length, 12);
    for (const status of ["running", "finished", "stopped", "unknown"])
        assert.ok(all("status").has(status), status);
    for (const access of ["open", "excluded", "denied"])
        assert.ok(all("access").has(access), access);
    assert.strictEqual(new Set(overview.claims.map((c) => c.verdict)).size, 3);
    assert.strictEqual(new Set(overview.agents.flatMap((a) => a.checks.map((c) => c.ok))).size, 3);
    assert.ok(overview.agents.some((a) => a.errors.length) && overview.conflicts.length && overview.notices.length);
    assert.ok(overview.timeline.longestPath.length);
    assert.ok(overview.agents.some((a) => a.access !== "open" && a.parentId === null));
});

test("main is first, IDs are unique, parents exist and never loop", () => {
    const [main, ...rest] = overview.agents;
    assert.deepStrictEqual([main.id, main.parentId, main.depth], ["main", null, 0]);
    assert.strictEqual(byId.size, overview.agents.length);
    parentsEnd(overview.agents);
    for (const a of rest) {
        // A closed row has no link label, whether or not its parent is known.
        assert.strictEqual(a.linkLabel === "unknown", a.access === "open" && a.parentId === null, a.id);
        if (a.parentId === null)
            assert.strictEqual(a.depth, null, a.id);
        if (a.parentId !== null)
            assert.strictEqual(a.depth, byId.get(a.parentId).depth + 1, a.id);
    }
});

test("agents are listed depth first, siblings as they started, unknown parents last by ID", () => {
    // A row without a time (main's excluded child) can stand anywhere among its siblings.
    const under = (id) => overview.agents.filter((a) => a.parentId === id);
    const walk = (a) => [a.id, ...under(a.id).flatMap(walk)];
    const lost = overview.agents.slice(1).filter((a) => a.parentId === null).sort((x, y) => x.id < y.id ? -1 : 1);
    assert.deepStrictEqual(overview.agents.map((a) => a.id), [overview.agents[0], ...lost].flatMap(walk));
    for (const parent of overview.agents) {
        const starts = under(parent.id).map((a) => a.startedAt).filter(Boolean);
        assert.deepStrictEqual(starts, [...starts].sort(), parent.id);
    }
});

test("the session runs when main does, and what runs has not ended", () => {
    const { session, timeline } = overview;
    assert.strictEqual(session.running, byId.get("main").status === "running");
    const running = overview.agents.filter((a) => a.status === "running");
    for (const { id, endedAt, durationMs } of running) {
        const span = timeline.spans.find((x) => x.agentId === id);
        assert.deepStrictEqual([endedAt, durationMs, span.end], [null, null, null], id);
    }
    if (running.length)
        assert.strictEqual(timeline.end, null);
});

test("longestPath is a parent chain from main to the open agent that ended last", () => {
    const { longestPath } = overview.timeline;
    assert.strictEqual(longestPath[0], "main");
    longestPath.slice(1).forEach((id, i) => assert.strictEqual(byId.get(id).parentId, longestPath[i], id));
    const [last] = overview.agents.filter((a) => a.id !== "main" && a.access === "open" && a.endedAt !== null)
        .sort((x, y) => y.endedAt.localeCompare(x.endedAt));
    assert.strictEqual(longestPath.at(-1), last.id);
    assert.strictEqual(longestPath.length, 3);
});

test("an open agent always has a status and a link label", () => {
    for (const a of overview.agents.filter((x) => x.access === "open"))
        assert.ok(a.status !== null && a.linkLabel !== null, a.id);
});

test("while a row is excluded, no open subagent has type or parentId null", () => {
    assert.ok(overview.agents.some((a) => a.access === "excluded"));
    for (const a of overview.agents.filter((x) => x.access === "open" && x.id !== "main"))
        assert.ok(a.type !== null && a.parentId !== null, a.id);
});

test("an excluded or denied row holds nothing else", () => {
    const closed = overview.agents.filter((a) => a.access !== "open");
    assert.strictEqual(closed.length, 2);
    for (const { id, parentId, depth, access, ...rest } of closed)
        assert.deepStrictEqual(rest, CLOSED, id);
});

test("errors has an entry for every failed call", () => {
    for (const a of overview.agents)
        assert.ok(a.errors.length >= a.tools.reduce((sum, t) => sum + t.errors, 0), a.id);
});

test("every reference names an open agent", () => {
    const { conflicts, claims, timeline } = overview;
    const ids = [...conflicts.flatMap((c) => c.agents), ...claims.map((c) => c.agentId),
        ...timeline.spans.map((x) => x.agentId), ...timeline.longestPath];
    assert.deepStrictEqual(ids.filter((id) => !isOpen(id)), []);
    for (const c of conflicts)
        assert.ok(new Set(c.agents).size === c.agents.length && c.agents.length > 1, c.path);
});

test("no file key anywhere", () => {
    const keys = (v) => v && typeof v === "object"
        ? Object.entries(v).flatMap(([k, x]) => [k, ...keys(x)]) : [];
    assert.ok(!keys(overview).includes("file"));
});

test("the fixture session's agents use the contract's values and order", () => {
    const top = mkTemp("mm-contract-");
    try {
        const { refs, agents } = writeAgentsSession(top);
        assert.deepStrictEqual(refs.map((r) => r.id).sort(), Object.values(agents).map((a) => a.id).sort());
        for (const ref of refs)
            check(ref, REF, ref.id);
        parentsEnd(refs);
        const calls = (id) => fs.readFileSync(Object.values(agents).find((a) => a.id === id).file, "utf8").trim()
            .split("\n").map((line) => JSON.parse(line)).filter((r) => r.type === "assistant")
            .flatMap((r) => r.message.content).filter((c) => c.name === "Agent").map((c) => c.id);
        const walk = (id) => [id, ...calls(id).flatMap((call) =>
            refs.filter((r) => r.parentId === id && r.toolUseId === call).flatMap((r) => walk(r.id)))];
        // Depth first, siblings in the order of the calls that started them.
        assert.deepStrictEqual(refs.map((r) => r.id), walk("main"));
        for (const key of ["main", "noMeta"]) {
            const rows = fs.readFileSync(agents[key].file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
            const { model } = rows.filter((r) => r.type === "assistant").at(-1).message;
            assert.ok(model && refs.find((r) => r.id === agents[key].id).model === model, key);
        }
    }
    finally {
        rmTemp(top);
    }
});

test("every fixture log is old, until one is made recent", () => {
    const top = mkTemp("mm-recent-");
    try {
        const { agents } = writeAgentsSession(top);
        const age = (a) => Date.now() - fs.statSync(a.file).mtimeMs;
        const running = 5 * 60 * 1000; // RUNNING_MS
        assert.ok(Object.values(agents).every((a) => age(a) > running));
        makeRecent(agents.noMeta.file);
        assert.deepStrictEqual(Object.keys(agents).filter((k) => age(agents[k]) < running), ["noMeta"]);
    }
    finally {
        rmTemp(top);
    }
});
