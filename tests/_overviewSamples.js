"use strict";
// Overviews made to break the drawing code, all valid by docs/contracts.md. Every call returns a fresh object.
// Not a test file.

// Minute `m` of the sample day; null stays null.
const at = (m) => m === null ? null : new Date(Date.UTC(2026, 0, 5, 9, 0) + m * 60000).toISOString();
const tool = (name, calls, errors = 0, denials = 0) => ({ name, calls, errors, denials });
const file = (path, action = "edited", label = "logged") => ({ path, action, label });
const errorsAt = (count, title) => Array.from({ length: count }, (_, i) => ({ n: i + 1, title }));
const checkAt = (n, ok, kind = "test") => ({ n, kind, ok });
const claim = (agentId, verdict, stepNs = [], kind = "test") => ({ agentId, kind, verdict, stepNs });
const agentId = (n) => `a${String(n).padStart(16, "0")}`;

// An open agent that ran from minute `from` to minute `to` (null: not over). `over` replaces any key.
function agent(id, parentId, from, to, over = {}) {
    return {
        id, parentId, depth: null, type: "general-purpose", description: `Task of ${id}`, model: "claude-sonnet-4-5",
        toolUseId: `toolu_${id}`, status: to === null ? "running" : "finished", linkLabel: "logged", access: "open",
        goal: "Check the module. Report what you changed.", report: "Done.",
        startedAt: at(from), endedAt: at(to), steps: 12, requests: 6,
        durationMs: from === null || to === null ? null : (to - from) * 60000,
        tokens: { input: 1200, cacheRead: 40000, cacheWrite: 3000, output: 900 }, context: { totalTokens: 22500 },
        tools: [tool("Read", 4)], skills: [], files: [], commits: [], errors: [], checks: [],
        ...over,
    };
}

function mainAgent(from, to, over = {}) {
    return agent("main", null, from, to, {
        type: null, description: null, toolUseId: null, status: to === null ? "running" : "unknown",
        goal: "Add rate limiting to the sample API.", ...over,
    });
}

function closed(id, parentId, access) {
    return {
        id, parentId, depth: null, access, type: null, description: null, model: null, toolUseId: null, status: null,
        linkLabel: null, goal: null, report: null, startedAt: null, endedAt: null, steps: null, requests: null,
        durationMs: null, tokens: null, context: null, tools: [], skills: [], files: [], commits: [], errors: [], checks: [],
    };
}

// Puts the rows in the contract's order and works out what follows from them: depth, link label, session, timeline.
function build(rows, { title = "Sample session", goal = rows[0].goal, conflicts = [], claims = [], notices = [] } = {}) {
    const [main, ...rest] = rows;
    const agents = [];
    const walk = (a, depth) => {
        a.depth = depth;
        if (a.access === "open")
            a.linkLabel = a.parentId === null && a !== main ? "unknown" : "logged";
        agents.push(a);
        rest.filter((c) => c.parentId === a.id)
            .sort((x, y) => String(x.startedAt).localeCompare(String(y.startedAt)))
            .forEach((c) => walk(c, depth === null ? null : depth + 1));
    };
    walk(main, 0);
    rest.filter((a) => a.parentId === null).sort((x, y) => x.id < y.id ? -1 : 1).forEach((a) => walk(a, null));

    // A subagent took an Agent call, an edit took an editing tool, and every call is a step.
    for (const a of agents.filter((x) => x.access === "open")) {
        const has = (name) => a.tools.some((x) => x.name === name);
        const children = agents.filter((c) => c.parentId === a.id && c.access === "open").length;
        const missing = [];
        if (children && !has("Agent"))
            missing[0] = tool("Agent", children);
        if (a.files.some((f) => f.action === "edited") && !has("Edit"))
            missing[1] = tool("Edit", 1);
        a.tools = a.tools.concat(missing.filter(Boolean));
        if (a.steps !== null)
            a.steps = Math.max(a.steps, a.tools.reduce((sum, x) => sum + x.calls, 0));
    }

    const timed = agents.filter((a) => a.startedAt !== null);
    const ends = timed.map((a) => a.endedAt).filter(Boolean).sort();
    const [last] = agents.slice(1).filter((a) => a.endedAt !== null).sort((x, y) => y.endedAt.localeCompare(x.endedAt));
    const longestPath = [];
    for (let a = last || main; a; a = agents.find((p) => p.id === a.parentId))
        longestPath.unshift(a.id);
    return {
        version: 1,
        session: { id: "0a1b2c3d-0000-4000-8000-00000000000a", title, goal, running: main.status === "running" },
        agents, conflicts, claims,
        timeline: {
            start: timed.map((a) => a.startedAt).sort()[0] || null,
            end: timed.some((a) => a.status === "running") ? null : ends.at(-1) || null,
            spans: timed.map((a) => ({ agentId: a.id, start: a.startedAt, end: a.endedAt })),
            longestPath,
        },
        notices,
    };
}

// A session with no subagent.
function onlyMain() {
    return build([mainAgent(0, 7, { tools: [tool("Bash", 3), tool("Edit", 2)], files: [file("src/limit.js")] })]);
}

// 60 rows, main included: 20 siblings of one type, 10 parents with 2 children each, 9 of mixed types. Some run.
function sixtyAgents() {
    const rows = [mainAgent(0, null, { tools: [tool("Agent", 59)] })];
    let n = 0;
    const add = (parentId, type, over) => {
        n += 1;
        const status = ["finished", "finished", "stopped", "unknown", "running"][n % 5];
        rows.push(agent(agentId(n), parentId, n, status === "running" ? null : n + 3, { type, status, ...over }));
        return agentId(n);
    };
    for (let i = 0; i < 20; i++)
        add("main", "Explore");
    for (let i = 0; i < 10; i++) {
        const parent = add("main", "general-purpose");
        add(parent, "test-runner", { checks: [checkAt(2, i % 2 === 0)] });
        add(parent, "test-runner", { files: [file("src/shared.js")] });
    }
    for (let i = 0; i < 9; i++)
        add("main", ["code-reviewer", "doc-updater", "Plan"][i % 3]);
    return build(rows, { conflicts: [{
        path: "src/shared.js", agents: rows.filter((a) => a.files.length).map((a) => a.id),
        overlapping: true, label: "inferred",
    }] });
}

// main, then a chain down to depth 3. A denied agent with an open child and a denied child stands beside it.
// The child of the denied one ends early: longestPath may not pass a closed row.
function threeLevels() {
    return build([
        mainAgent(0, 40),
        agent("a1", "main", 1, 20),
        agent("a2", "a1", 2, 25),
        agent("a3", "a2", 3, 30, { checks: [checkAt(5, true, "build")] }),
        closed("d1", "main", "denied"),
        agent("d1open", "d1", 4, 6),
        closed("d1shut", "d1", "denied"),
    ]);
}

// Nothing is known beyond the IDs: nulls, empty lists, lost parents (one with a child of its own).
function everythingUnknown() {
    const blank = (id, parentId) => agent(id, parentId, null, null, {
        type: null, description: null, model: null, toolUseId: null, status: "unknown", goal: null, report: null,
        steps: null, requests: null, tokens: null, context: null, tools: [],
    });
    const main = blank("main", null);
    const halfKnown = blank("z-half", "main");
    halfKnown.context = { totalTokens: null };
    return build([main, halfKnown, blank("Z-lost", null), blank("a-lost", null), blank("child-of-lost", "a-lost")],
        { title: null, goal: null });
}

// Excluded and denied rows, also without a parent, among three open siblings of one type.
function closedRows() {
    const explore = (id, from) => agent(id, "main", from, from + 2, { type: "Explore" });
    return build([
        mainAgent(0, 30, { report: "[hidden]" }),
        explore("e1", 1), explore("e2", 2), explore("e3", 3),
        closed("x-main", "main", "excluded"),
        closed("x-child", "x-main", "excluded"),
        closed("x-grandchild", "x-child", "excluded"),
        closed("X-lost", null, "excluded"),
        closed("n-main", "main", "denied"),
        closed("n-lost", null, "denied"),
    ], { notices: ["Some agents are hidden."] });
}

// Every agent has failed calls, denials and failed checks; every claim is contradicted.
function allFailing() {
    const bad = (errors) => ({
        status: "stopped", report: "All tests pass.",
        tools: [tool("Bash", errors + 2, errors, 2), tool("Edit", 0)],
        errors: errorsAt(errors, "Bash · npm test"), checks: [checkAt(1, false), checkAt(2, false, "lint")],
        files: [file("src/limit.js", "edited", "inferred")],
    });
    const rows = [mainAgent(0, 30, { ...bad(3), status: "unknown" })];
    for (let i = 1; i <= 6; i++)
        rows.push(agent(agentId(i), "main", i, 20, { ...bad(i), steps: 20 }));
    return build(rows, {
        claims: rows.map((a) => claim(a.id, "contradicted", [1])),
        conflicts: [{ path: "src/limit.js", agents: rows.map((a) => a.id), overlapping: true, label: "logged" }],
    });
}

// Made-up hostile text, assembled here so this file stays plain ASCII.
const ch = (...codes) => String.fromCodePoint(...codes);
const ESC = ch(0x1b);
function hostile() {
    return {
        html: "<" + "img src=x onerror=alert(1)>\"'&amp;",
        script: "</" + "script><" + "svg onload=alert(2)>]]>-->",
        colour: ESC + "[31;5mred" + ESC + "[0m",
        screen: ESC + "[2J" + ESC + "[H" + ESC + "]0;title" + ch(7) + ch(0x9b) + "31m",
        link: ESC + "]8;;http://example.invalid" + ch(7) + "click" + ESC + "]8;;" + ch(7),
        controls: "a" + ch(0, 8, 9, 10, 11, 12, 13, 0x7f, 0x85, 0x2028, 0x2029) + "b",
        bidi: "safe" + ch(0x202e) + "txt.exe" + ch(0x2066, 0x200f, 0x202b),
        invisible: ch(0xfeff, 0x200b, 0x200d, 0x2060, 0xad),
        emoji: ch(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467, 0x1f1ec, 0x1f1e7, 0x1f44d, 0x1f3fd, 0x2764, 0xfe0f),
        wide: ch(0x6f22, 0x5b57, 0xff21, 0x3042).repeat(30),
        stacked: "Z" + ch(0x0301).repeat(200),
        halfPair: "cut " + ch(0xd83d) + " and " + ch(0xdc00),
        long: "long ".repeat(20000),
        unbroken: "x".repeat(5000),
        path: "../".repeat(8) + "etc/passwd",
        proto: "__proto__",
        empty: "",
        blank: "   ",
    };
}

// One agent per hostile string, in every text field. Some IDs and types are names of Object members.
function hostileStrings() {
    const h = hostile();
    const texts = Object.values(h);
    const odd = ["__proto__", "constructor", "toString", "hasOwnProperty"];
    const rows = [mainAgent(0, 60, { goal: h.screen, report: h.script, model: h.colour })];
    texts.forEach((text, i) => {
        const id = odd[i] || agentId(i);
        rows.push(agent(id, "main", i + 1, i + 2, {
            // Three in a row share a type, so that a group gets a hostile label.
            type: texts[i - i % 3], description: text, model: text, toolUseId: text, goal: text, report: text,
            tools: [tool(text, 2, 1), tool("constructor", 1)], skills: [...new Set([text, "__proto__"])],
            // The first two edit every path, so that the conflicts are real; a path is listed once.
            files: i < 2 ? texts.map((t) => file(t))
                : [...new Set([text, h.path])].map((t) => file(t, "edited", "inferred")),
            commits: [{ hash: i % 2 ? text : null, subject: text, label: "logged" }],
            errors: [{ n: 1, title: text }], checks: [checkAt(2, null)],
        }));
    });
    return build(rows, {
        title: h.bidi, goal: h.html, notices: texts,
        conflicts: texts.map((path) => ({ path, agents: ["__proto__", "constructor"], overlapping: false, label: "inferred" })),
    });
}

// Work was done and tests are claimed, but no check ran.
function noChecks() {
    const report = "All tests pass.";
    return build([mainAgent(0, 10, { report }), agent("a1", "main", 1, 5, { report }), agent("a2", "main", 2, 6, { report })],
        { claims: [claim("a1", "not found"), claim("a2", "not found", [], "build")] });
}

// 1,000 files in one agent, 500 of them also in a second one.
function thousandFiles() {
    const path = (i) => `packages/p${i % 17}/src/${"deep/".repeat(i % 9)}file-${i}.js`;
    const files = (count) => Array.from({ length: count },
        (_, i) => file(path(i), i % 3 ? "edited" : "read", i % 2 ? "logged" : "inferred"));
    return build([mainAgent(0, 30), agent("a1", "main", 1, 20, { files: files(1000) }),
        agent("a2", "main", 2, 25, { files: files(500) })], {
        conflicts: Array.from({ length: 167 },
            (_, i) => ({ path: path(i * 3 + 1), agents: ["a1", "a2"], overlapping: true, label: "logged" })),
    });
}

// Counts far past what a block can draw, next to zeros. The two subagents end at the same minute.
function hugeNumbers() {
    const many = (count, make) => Array.from({ length: count }, (_, i) => make(i));
    const none = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    return build([
        mainAgent(0, 600000, {
            steps: 2000000, requests: 1000000, context: { totalTokens: 1000000000 },
            tokens: { input: 1e12, cacheRead: 1e15, cacheWrite: 1e12, output: 1e12 },
            tools: [tool("Bash", 1000000, 500, 1000), tool("Read", 1), ...many(200, (i) => tool(`mcp__server__tool_${i}`, i))],
            skills: many(300, (i) => `skill-${i}`), errors: errorsAt(500, "Bash · make"),
            checks: many(200, (i) => checkAt(i, [true, false, null][i % 3])),
        }),
        agent("a1", "main", 0, 9, {
            steps: 0, requests: 0, tokens: none, context: { totalTokens: 0 }, tools: [tool("Bash", 0)],
        }),
        agent("a2", "main", 9, 9),
    ]);
}

const SAMPLES = Object.entries({
    onlyMain, sixtyAgents, threeLevels, everythingUnknown, closedRows, allFailing, hostileStrings, noChecks,
    thousandFiles, hugeNumbers,
}).map(([name, make]) => ({ name, make }));

module.exports = {
    SAMPLES, onlyMain, sixtyAgents, threeLevels, everythingUnknown, closedRows, allFailing, hostileStrings, noChecks,
    thousandFiles, hugeNumbers,
};
