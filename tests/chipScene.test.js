"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const { sceneOf, short, NOTES } = require("../dist/chip/scene.js");

const overview = require("./fixtures/overview.json");
const copy = () => structuredClone(overview);
const blockOf = (scene, id) => scene.blocks.find((b) => b.id === id);
const open = (a) => a.access === "open";
const sum = (list, of) => list.reduce((n, x) => n + of(x), 0);

// The table in docs/contracts.md.
const PLACES = [
    ["goal", "GOAL", [0, 0, 63, 16]],
    ["context", "CONTEXT", [0, 19, 31, 46]],
    ["skills", "SKILLS", [66, 0, 34, 30]],
    ["tools", "TOOLS", [34, 19, 29, 46]],
    ["files", "FILES", [66, 33, 34, 32]],
    ["errors", "ERRORS", [0, 68, 39, 32]],
    ["result", "RESULT", [42, 68, 58, 32]],
];

// One agent holding only what a test sets.
function one(fields) {
    const data = copy();
    Object.assign(data.agents[1], { steps: 0, context: { totalTokens: 0 }, skills: [], tools: [], files: [],
        errors: [], checks: [] }, fields);
    return sceneOf(data, data.agents[1].id);
}
const marks = (fields, id) => blockOf(one(fields), id).marks;

test("every agent has the seven blocks in the places of the contract", () => {
    for (const a of overview.agents) {
        const scene = sceneOf(overview, a.id);
        assert.deepStrictEqual(scene.blocks.map((b) => [b.id, b.name, b.at]), PLACES, a.id);
        assert.deepStrictEqual([scene.id, scene.access], [a.id, a.access]);
    }
});

test("numbers and marks follow the data of every open agent", () => {
    for (const a of overview.agents.filter(open)) {
        const scene = sceneOf(overview, a.id);
        const calls = sum(a.tools, (t) => t.calls);
        const passed = a.checks.filter((c) => c.ok === true).length;
        const numbers = [a.steps, a.context.totalTokens, a.skills.length, calls, a.files.length, a.errors.length,
            a.checks.some((c) => typeof c.ok === "boolean") ? passed : null];
        assert.deepStrictEqual(scene.blocks.map((b) => b.number), numbers, a.id);
        assert.deepStrictEqual(scene.blocks.map((b) => b.value), numbers.map((n) => n === null ? "unknown" : String(n)), a.id);
        const results = a.id === "main" ? overview.agents.length - 1 : a.checks.length;
        assert.deepStrictEqual(scene.blocks.map((b) => b.marks.length),
            [a.steps, Math.ceil(a.context.totalTokens / 10000), a.skills.length, calls, a.files.length,
                a.errors.length, results], a.id);
        assert.strictEqual(scene.note, null);
    }
});

test("the sentences of the contract table", () => {
    const main = sceneOf(overview, "main");
    assert.deepStrictEqual(main.blocks.map((b) => b.sentence), [
        "Add rate limiting to the sample API.",
        "tokens in the last request",
        "planner",
        "Bash 14, Agent 9",
        "0 edited; the list may be incomplete",
        "Bash 1",
        "no checks logged; 4 of 11 subagents have warnings; 2 not opened, 1 still running",
    ]);
    const limiter = sceneOf(overview, "a1111111111111111");
    assert.strictEqual(blockOf(limiter, "files").sentence, "1 edited; the list may be incomplete");
    assert.strictEqual(blockOf(limiter, "skills").sentence, "none");
    assert.strictEqual(blockOf(limiter, "result").sentence, "of 2 checks passed");
    assert.strictEqual(blockOf(sceneOf(overview, "a9999999999999999"), "errors").sentence, "none");
    assert.strictEqual(blockOf(sceneOf(overview, "a2222222222222222"), "result").sentence, "of 1 check passed");
    assert.doesNotMatch(JSON.stringify(main), /All tests pass|docs are updated/);
});

test("RESULT never shows success or zero for what is not known", () => {
    const result = (checks) => {
        const b = blockOf(one({ checks }), "result");
        return [b.number, b.value, b.sentence, b.state];
    };
    assert.deepStrictEqual(result([]), [null, "unknown", "no checks logged", "unknown"]);
    assert.deepStrictEqual(result([{ ok: null }]), [null, "unknown", "1 check logged, 1 result unknown", "unknown"]);
    assert.deepStrictEqual(result([{ ok: true }, { ok: null }, {}]), [1, "1", "of 3 checks passed, 2 results unknown", "known"]);
    assert.deepStrictEqual(result([{ ok: false }]), [0, "0", "of 1 check passed", "known"]);
});

test("main's RESULT says which subagents are not opened or still running, and draws them as half lines", () => {
    const main = { id: "main", access: "open", checks: [{ ok: true }] };
    const sub = (id, more) => ({ id, parentId: "main", access: "open", status: "finished", errors: [], ...more });
    const of = (...subs) => blockOf(sceneOf({ agents: [main, ...subs] }, "main"), "result");
    const block = of(sub("a"), sub("b", { status: "running" }), sub("c", { access: "excluded", status: "running" }),
        sub("d", { access: "denied" }), sub("e", { status: "unknown" }), sub("f", { status: "running", errors: [{}] }));
    assert.strictEqual(block.sentence,
        "of 1 check passed; 1 of 6 subagents have warnings; 2 not opened, 2 still running");
    assert.deepStrictEqual(block.marks.map((m) => [m.w, m.tone]),
        [[92, "line"], [46, "line"], [46, "line"], [46, "line"], [46, "line"], [92, "failed"]]);
    assert.strictEqual(of(sub("a", { errors: [{}] })).sentence,
        "of 1 check passed; 1 of 1 subagent has warnings");
    assert.strictEqual(of().sentence, "of 1 check passed");
});

test("every block says whether it is known, unknown or closed", () => {
    const zero = one({});
    assert.strictEqual(blockOf(zero, "goal").state, "known");
    assert.strictEqual(blockOf(one({ steps: null }), "goal").state, "unknown");
    const closed = one({ access: "excluded" });
    assert.ok(closed.blocks.every((b) => b.state === "closed"));
    assert.deepStrictEqual(NOTES, { excluded: "Hidden by you", denied: "Blocked by your permission rules" });
});

test("short: one rule for long numbers", () => {
    const cases = [[0, "0"], [999, "999"], [1000, "1k"], [1234, "1.2k"], [22500, "22.5k"], [123456, "123.5k"],
        [999949, "999.9k"], [999950, "1M"], [999999999, "1G"], [1.5e12, "1.5T"], [null, "unknown"], [NaN, "unknown"],
        [-1, "unknown"]];
    for (const [n, text] of cases)
        assert.strictEqual(short(n), text, String(n));
    const tools = [{ name: "Bash", calls: 1234, errors: 1100, denials: 0 }];
    const scene = one({ tools, errors: Array.from({ length: 2300 }, () => ({})) });
    assert.strictEqual(blockOf(scene, "tools").sentence, "Bash 1.2k");
    assert.strictEqual(blockOf(scene, "errors").sentence, "Bash 1.1k, other 1.2k");
});

test("a name of only invisible characters gives way to the type or the id", () => {
    for (const blank of ["\u200b\u200d", "\u2800\u2800", "\u3164 \ufeff"]) {
        assert.strictEqual(one({ description: blank }).label, "Explore");
        assert.strictEqual(one({ description: blank, type: blank }).label, "a9999999999999999");
    }
});

test("with more than 60 tools the failing one keeps its column", () => {
    const tools = Array.from({ length: 80 }, (_, i) => ({ name: "t" + i, calls: 5, errors: 0, denials: 0 }));
    tools.push({ name: "rare", calls: 1, errors: 1, denials: 0 });
    const got = marks({ tools }, "tools");
    assert.strictEqual(got.length, 60);
    assert.strictEqual(got.filter((m) => m.broken).length, 1);
});

test("errors without a failed tool call are counted as other", () => {
    const scene = one({ tools: [{ name: "Bash", calls: 2, errors: 1, denials: 0 }], errors: [{ n: 1 }, { n: 2 }, { n: 3 }] });
    assert.strictEqual(blockOf(scene, "errors").sentence, "Bash 1, other 2");
});

test("label and warnings", () => {
    const label = (id) => sceneOf(overview, id).label;
    assert.strictEqual(label("main"), "main");
    assert.strictEqual(label("a1111111111111111"), "Add the rate limiter");
    assert.strictEqual(one({ description: null }).label, "Explore");
    assert.strictEqual(one({ description: null, type: null }).label, "a9999999999999999");
    // 2 errors, 1 conflict, 1 contradicted claim.
    assert.strictEqual(sceneOf(overview, "a2222222222222222").warnings, 4);
    // A supported claim is not a warning: 1 error and 1 conflict.
    assert.strictEqual(sceneOf(overview, "a1111111111111111").warnings, 2);
    assert.strictEqual(sceneOf(overview, "a3333333333333333").warnings, 0);
});

test("tone and broken match the data", () => {
    const limiter = sceneOf(overview, "a1111111111111111");
    const look = (id) => blockOf(limiter, id).marks.map((m) => [m.tone, m.broken]);
    assert.deepStrictEqual(look("files"), [["bright", false], ["line", false]]);
    assert.deepStrictEqual(look("errors"), [["failed", true]]);
    assert.deepStrictEqual(look("result"), [["failed", true], ["bright", false]]);
    assert.deepStrictEqual(marks({ checks: [{ n: 1, kind: "test", ok: null }] }, "result").map((m) => [m.tone, m.broken]),
        [["line", false]]);
    // Two errors and one denial of six calls.
    const tools = blockOf(sceneOf(overview, "a2222222222222222"), "tools").marks;
    assert.strictEqual(tools.filter((m) => m.broken && m.tone === "failed").length, 3);
    assert.strictEqual(tools.filter((m) => !m.broken && m.tone === "line").length, 3);
});

test("TOOLS has a column per tool", () => {
    const tools = blockOf(sceneOf(overview, "main"), "tools").marks;
    const columns = new Map();
    for (const m of tools)
        columns.set(m.x, (columns.get(m.x) || 0) + 1);
    assert.deepStrictEqual([...columns.values()].sort((a, b) => a - b), [9, 14]);
});

test("main has a line per subagent, broken when it has warnings", () => {
    const result = blockOf(sceneOf(overview, "main"), "result").marks;
    const warned = overview.agents.slice(1).map((a) => sceneOf(overview, a.id).warnings > 0);
    assert.deepStrictEqual(result.map((m) => m.broken), warned);
    assert.deepStrictEqual(result.map((m) => m.tone), warned.map((w) => w ? "failed" : "line"));
});

test("at most 60 marks in a block; above that one mark stands for more", () => {
    const many = (n) => Array.from({ length: n }, () => ({}));
    const scene = one({ steps: 61, context: { totalTokens: 1000000 }, skills: many(200), files: many(1000),
        errors: many(120), checks: many(61) });
    const got = Object.fromEntries(scene.blocks.map((b) => [b.id, [b.marks.length, b.perMark]]));
    assert.deepStrictEqual(got, { goal: [31, 2], context: [50, 20000], skills: [50, 4], tools: [0, 1],
        files: [59, 17], errors: [60, 2], result: [31, 2] });
    assert.strictEqual(blockOf(one({ steps: 60 }), "goal").perMark, 1);
    assert.strictEqual(blockOf(one({}), "context").perMark, 10000);
});

test("0 and 1,000,000 calls", () => {
    assert.deepStrictEqual(marks({ tools: [{ name: "Bash", calls: 0, errors: 0, denials: 0 }] }, "tools"), []);
    const block = blockOf(one({ tools: [{ name: "Bash", calls: 1000000, errors: 1, denials: 0 },
        { name: "Read", calls: 3, errors: 0, denials: 0 }] }), "tools");
    assert.strictEqual(block.number, 1000003);
    assert.ok(block.marks.length <= 60 && block.marks.length >= 59 && block.perMark >= 16667);
    // One failure among a million calls still shows.
    assert.strictEqual(block.marks.filter((m) => m.broken).length, 1);
    const tools = Array.from({ length: 80 }, (_, i) => ({ name: "t" + i, calls: 5, errors: 0, denials: 0 }));
    assert.strictEqual(marks({ tools }, "tools").length, 60);
});

test("every mark lies inside its block", () => {
    const many = Array.from({ length: 999 }, () => ({}));
    const busy = one({ steps: 1e6, context: { totalTokens: 1e7 }, skills: many, files: many, errors: many, checks: many,
        tools: [{ name: "a", calls: 1e6, errors: 0, denials: 0 }] });
    for (const scene of [busy, ...overview.agents.map((a) => sceneOf(overview, a.id))])
        for (const m of scene.blocks.flatMap((b) => b.marks))
            assert.ok(m.x >= 0 && m.y >= 0 && m.w > 0 && m.h > 0 && m.x + m.w <= 100 && m.y + m.h <= 100, JSON.stringify(m));
});

test("what is not known reads unknown, never 0", () => {
    const scene = one({ steps: null, context: null, skills: null, tools: null, files: null, errors: null, checks: null,
        goal: null, status: null });
    assert.strictEqual(scene.status, "unknown");
    for (const b of scene.blocks) {
        assert.deepStrictEqual([b.number, b.value, b.sentence, b.marks], [null, "unknown", "unknown", []], b.id);
    }
    assert.strictEqual(blockOf(one({ context: { totalTokens: null } }), "context").value, "unknown");
    for (const steps of [-1, 1.5, "7", Infinity, NaN])
        assert.strictEqual(blockOf(one({ steps }), "goal").number, null, String(steps));
    const tools = [{ name: "Bash", calls: "many", errors: 0, denials: 0 }];
    assert.strictEqual(blockOf(one({ tools }), "tools").value, "unknown");
});

test("a closed agent gives its note and no numbers", () => {
    const notes = { excluded: "Hidden by you", denied: "Blocked by your permission rules" };
    for (const a of overview.agents.filter((x) => !open(x))) {
        const scene = sceneOf(overview, a.id);
        assert.deepStrictEqual([scene.note, scene.label, scene.status, scene.warnings],
            [notes[a.access], a.id, "unknown", 0]);
        for (const b of scene.blocks)
            assert.deepStrictEqual([b.number, b.value, b.sentence, b.marks], [null, "unknown", notes[a.access], []], b.id);
    }
    // A closed row that holds data anyway, and an access nobody knows, stay closed.
    const leaky = one({ access: "excluded", description: "SECRET", goal: "SECRET", status: "SECRET", steps: 9,
        errors: [{}] });
    assert.deepStrictEqual([leaky.status, leaky.warnings], ["unknown", 0]);
    assert.doesNotMatch(JSON.stringify(leaky), /SECRET/);
    assert.strictEqual(blockOf(leaky, "goal").number, null);
    assert.strictEqual(one({ access: "other" }).access, "denied");
});

test("control characters are removed and long text is cut", () => {
    const hostile = "a\u001b[31m\u0007b\r\n\tc\u202e\u2066\u009b\ud800d 🚀";
    const scene = one({ description: hostile, goal: "🚀".repeat(100000), status: "x\u001by",
        skills: [hostile], tools: [{ name: hostile, calls: 1, errors: 1, denials: 0 }], errors: [{}] });
    assert.strictEqual(scene.label, "a[31mb cd 🚀");
    assert.strictEqual(scene.status, "xy");
    assert.strictEqual(blockOf(scene, "skills").sentence, scene.label);
    assert.strictEqual(blockOf(scene, "errors").sentence, "a[31mb cd 🚀 1");
    assert.strictEqual(blockOf(scene, "goal").sentence, "🚀".repeat(299) + "…");
    assert.strictEqual(one({ description: "x".repeat(500) }).label, "x".repeat(79) + "…");
});

test("no such agent, or no overview, is null", () => {
    for (const [data, id] of [[overview, "nope"], [null, "main"], [{}, "main"], [{ agents: [null, 4] }, "main"],
        [overview, undefined]])
        assert.strictEqual(sceneOf(data, id), null);
});

test("loads as a plain browser script, without require or module", () => {
    const context = vm.createContext({});
    for (const file of ["scene.js", "agentTree.js"])
        vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "dist", "chip", file), "utf8"), context);
    const got = vm.runInContext(`const o = ${JSON.stringify(overview)};
        JSON.stringify([metamorphChip.sceneOf(o, "main"), metamorphChip.treeOf(o)])`, context);
    const { treeOf } = require("../dist/chip/agentTree.js");
    assert.strictEqual(got, JSON.stringify([sceneOf(overview, "main"), treeOf(overview)]));
});
