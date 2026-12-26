"use strict";
// Files that more than one agent edited, and two sessions side by side.
const test = require("node:test");
const assert = require("node:assert");

const words = require("../dist/chip/words.js");
const { sharedEdits, sharedPart, detailsOf, carry } = words;
const { compareOf } = require("../dist/chip/sessions.js");

const file = (n, edited, o = {}) => ({ file: n, read: 0, edited, first: 3, label: "logged", ...o });
const row = (id, o = {}) => ({
    id, parentId: id === "main" ? null : "main", depth: id === "main" ? 0 : 1, startedBy: null, name: id === "main" ? "main" : "Explore",
    agentType: id === "main" ? null : "Explore", model: null, status: "finished", start: 0, steps: 3, requests: 2,
    time: { work: 60000, waitingForYou: 0, waitingForAgents: 0, unknown: 0, about: false, missing: false },
    tokens: { input: 100, cacheRead: 5000, cacheWrite: 200, output: 300 }, context: 1000, contexts: [1000],
    tools: [{ tool: "Edit", calls: 4, failed: 0, denied: 0, own: 1000, missing: false, unknown: 0 }], files: [], skills: [],
    errors: [], checks: [], ...o,
});
const overviewOf = (agents, o = {}) => ({
    revision: 1, startedAt: "2026-01-05T09:00:00.000Z", session: { id: "session", running: false },
    time: { work: 120000, clock: 90000, waitingForYou: 0, unknown: 0, about: false, missing: false },
    hidden: 0, background: 0, agents, notices: [], ...o,
});
const data = (overview) => ({ overview, flame: { agents: [] }, trace: null });
const at = (o) => ({ view: "agents", agent: null, part: "", step: 0, measure: "time", only: "", at: 0, ...o });
const freeze = (x) => {
    if (x && typeof x === "object" && !Object.isFrozen(x)) { Object.freeze(x); Object.values(x).forEach(freeze); }
    return x;
};
// main, two Explores: file 1 is edited by two, file 2 by three, file 3 edited by one and only read by another.
const three = () => freeze(overviewOf([
    row("main", { files: [file(1, 3), file(2, 1), file(3, 1)] }),
    row("agent-1", { name: "Explore 1", files: [file(1, 1, { read: 2, first: 14 }), file(2, 2), file(3, 0, { read: 1 })] }),
    row("agent-2", { name: "Explore 2", files: [file(2, 1)] }),
]));
const none = () => overviewOf([row("main", { files: [file(1, 2)] }), row("agent-1", { files: [file(1, 0, { read: 1 }), file(2, 1)] })]);

test("sharedEdits: files that two or three shown agents edited, most agents first", () => {
    const shared = sharedEdits(three());
    assert.deepStrictEqual(shared.map((s) => [s.file, s.by.map((b) => b.agent)]),
        [[2, ["main", "agent-1", "agent-2"]], [1, ["main", "agent-1"]]]);
    assert.deepStrictEqual(shared[1].by[1], { agent: "agent-1", read: 2, edited: 1, first: 14 });
});

test("sharedEdits: none, a file only read by the second, unknown files", () => {
    assert.deepStrictEqual(sharedEdits(none()), []);
    assert.deepStrictEqual(sharedEdits(overviewOf([row("main", { files: null }), row("agent-1", { files: [file(1, 1)] })])), []);
});

test("sharedEdits: ties go by edits, then by number", () => {
    const o = overviewOf(["main", "agent-1"].map((id) => row(id, { files: [file(1, 1), file(2, id === "main" ? 5 : 1), file(3, 1)] })));
    assert.deepStrictEqual(sharedEdits(o).map((s) => s.file), [2, 1, 3]);
});

test("sharedPart names the file page that exists, and null for other parts", () => {
    const o = three();
    assert.strictEqual(sharedPart(o, "files"), "files");
    assert.strictEqual(sharedPart(o, "files/2"), "files/2");
    assert.strictEqual(sharedPart(o, "files/3"), "files");
    assert.strictEqual(sharedPart(none(), "files/1"), "");
    assert.strictEqual(sharedPart(none(), "files"), "");
    for (const part of ["", "Files", "files/", "files/0", "files/02", "files/x", "files/12/agent-1", "group:x", "small", "agent-1"])
        assert.strictEqual(sharedPart(o, part), null, part);
});

test("All agents links to the shared files, and only when there are some", () => {
    const d = detailsOf(data(three()), at({}));
    assert.deepStrictEqual(d.more, [{ key: "files", label: "2 files edited by more than one agent", go: at({ part: "files" }) }]);
    assert.deepStrictEqual(detailsOf(data(none()), at({})).more, []);
    const one = overviewOf([row("main", { files: [file(1, 1)] }), row("agent-1", { files: [file(1, 1)] })]);
    assert.strictEqual(detailsOf(data(one), at({})).more[0].label, "1 file edited by more than one agent");
});

test("the page of the shared files", () => {
    const d = detailsOf(data(three()), at({ part: "files" }));
    assert.strictEqual(d.title, "Files edited by more than one agent");
    assert.strictEqual(d.sub, "Whether the edits got in each other's way isn't known.");
    assert.deepStrictEqual(d.nums, [{ value: "2", label: "files" }]);
    assert.deepStrictEqual(d.rows.map((r) => [r.key, r.label, r.text, r.go.part]), [
        ["file 2", "file 2", "main once, Explore 1 twice, Explore 2 once", "files/2"],
        ["file 1", "file 1", "main 3 times, Explore 1 once", "files/1"],
    ]);
    assert.strictEqual(d.note, "File names stay hidden while metamorph shows facts only. Edits made by commands aren't seen.");
    assert.deepStrictEqual(d.back, { label: "All agents", go: at({}) });
});

test("more than three agents are counted, not named; hidden and unknown are said", () => {
    const agents = ["main", "agent-1", "agent-2", "agent-3", "agent-4"].map((id) => row(id, { files: [file(1, id === "main" ? 5 : 1)] }));
    const o = overviewOf([...agents, row("agent-5", { files: null })], { hidden: 2 });
    const d = detailsOf(data(o), at({ part: "files" }));
    assert.strictEqual(d.rows[0].text, "5 agents, 9 edits");
    assert.ok(d.note.endsWith("Without 2 hidden agents. Some unknown."), d.note);
    assert.ok(detailsOf(data(o), at({ part: "files/1" })).note.endsWith("Without 2 hidden agents. Some unknown."));
});

test("the list of shared files pages by 8, or comes whole", () => {
    const files = Array.from({ length: 11 }, (_, i) => file(i + 1, 1));
    const o = overviewOf([row("main", { files }), row("agent-1", { files })]);
    const first = detailsOf(data(o), at({ part: "files" }));
    assert.strictEqual(first.rows.length, 8);
    assert.deepStrictEqual(first.more, [{ label: "Next 3 of 11", go: at({ part: "files", at: 8 }) }]);
    assert.strictEqual(detailsOf(data(o), first.more[0].go).rows.length, 3);
    assert.strictEqual(detailsOf(data(o), at({ part: "files", whole: true })).rows.length, 11);
});

test("one shared file", () => {
    const d = detailsOf(data(three()), at({ part: "files/1" }));
    assert.strictEqual(d.title, "file 1");
    assert.strictEqual(d.sub, "Edited by 2 agents.");
    assert.deepStrictEqual(d.nums, [{ value: "4", label: "edits" }, { value: "2", label: "agents" }]);
    assert.deepStrictEqual(d.rows.map((r) => [r.key, r.label, r.text, r.end]), [
        ["main", "main", "edited 3 times", "first in step 3"],
        ["agent-1", "Explore 1", "read twice, edited once", "first in step 14"],
    ]);
    assert.deepStrictEqual(d.rows[1].go, at({ view: "steps", agent: "agent-1", step: 14 }));
    assert.deepStrictEqual(d.back, { label: "Files edited by more than one agent", go: at({ part: "files" }) });
    assert.strictEqual(d.note, "File names stay hidden while metamorph shows facts only. Edits made by commands aren't seen.");
});

test("a file page that is gone shows the list, and All agents when none is shared", () => {
    assert.strictEqual(detailsOf(data(three()), at({ part: "files/3" })).title, "Files edited by more than one agent");
    assert.strictEqual(detailsOf(data(none()), at({ part: "files/1" })).title, "2 agents");
    assert.strictEqual(detailsOf(data(none()), at({ part: "files" })).back, null);
});

test("an agent's Files part says who else edited a file it edited", () => {
    const texts = (o, id) => detailsOf(data(o), at({ agent: id, part: "Files" })).rows.map((r) => r.text);
    assert.deepStrictEqual(texts(three(), "agent-1"),
        ["read twice, edited once, also edited by main", "edited twice, also edited by main and Explore 2", "read once"]);
    const four = overviewOf(["main", "agent-1", "agent-2", "agent-3"].map((id) => row(id, { files: [file(1, 1)] })));
    assert.deepStrictEqual(texts(four, "main"), ["edited once, also edited by 3 agents"]);
});

test("carry keeps a shared file while it is shared, else goes up and says so", () => {
    const old = data(three());
    const to = (o, part) => carry(at({ part, at: 8 }), old, data({ ...o, revision: 2 }));
    assert.deepStrictEqual(to(three(), "files/1"), { state: at({ part: "files/1", at: 8 }), isGone: false });
    assert.deepStrictEqual(to(three(), "files"), { state: at({ part: "files", at: 8 }), isGone: false });
    assert.deepStrictEqual(to(three(), "files/3"), { state: at({ part: "files" }), isGone: true });
    assert.deepStrictEqual(to(none(), "files/1"), { state: at({}), isGone: true });
    assert.deepStrictEqual(to(none(), "files"), { state: at({}), isGone: true });
});

test("sharedEdits: a hidden agent's edit is nowhere, not in counts; the same path in two worktrees is two files", () => {
    // What the builder hands over: hidden agents have no row, and each worktree's file has its own number.
    const hidden = overviewOf([row("main", { files: [file(1, 1)] })], { hidden: 1 });
    assert.deepStrictEqual(sharedEdits(hidden), []);
    assert.deepStrictEqual(detailsOf(data(hidden), at({})).more, []);
    const trees = overviewOf([row("main", { files: [file(1, 1)] }), row("agent-1", { files: [file(2, 1)] })]);
    assert.deepStrictEqual(sharedEdits(trees), []);
});

// ---- two sessions ----

const ID = "4f2a91c0-1111-2222-3333-444455556666";
const local = (iso) => {
    const d = new Date(iso);
    const two = (n) => String(n).padStart(2, "0");
    const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()];
    return `${d.getDate()} ${month} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
const cells = (c, key) => c.groups.flatMap((g) => g.rows).find((r) => r.key === key);
const full = () => overviewOf([row("main"), row("agent-1"), row("agent-2")], { session: { id: ID, running: true } });

test("compareOf: title, heads and groups", () => {
    const c = compareOf(freeze(full()), freeze(overviewOf([row("main")], { startedAt: null })));
    assert.deepStrictEqual([c.title, c.sub], ["Two sessions", "The same facts for both, side by side."]);
    assert.deepStrictEqual(c.heads, [`1, 4f2a91c0, first seen ${local("2026-01-05T09:00:00.000Z")}, running`, "2, second session"]);
    assert.deepStrictEqual(c.groups.map((g) => [g.label, g.rows.map((r) => r.label)]), [
        ["Agents", ["agents"]],
        ["Time", ["work time", "clock time", "waiting for you"]],
        ["Tokens", ["new input", "written to cache", "written by the model", "read from cache"]],
        ["Errors", ["tool calls", "failed calls", "API errors"]],
        ["Agents by type", ["main", "Explore"]],
    ]);
    assert.deepStrictEqual(cells(c, "agents").values, ["3", "1"]);
    assert.deepStrictEqual(cells(c, "work").values, ["2 min", "2 min"]);
    assert.deepStrictEqual(cells(c, "waiting").values, ["none", "none"]);
    assert.deepStrictEqual(cells(c, "input").values, ["300", "100"]);
    assert.deepStrictEqual(cells(c, "failed").values, ["0, 0% of its calls", "0, 0% of its calls"]);
    assert.deepStrictEqual(cells(c, "type:main").values, ["1, 1 min", "1, 1 min"]);
    assert.deepStrictEqual(cells(c, "type:Explore").values, ["2, 2 min", "none"]);
    assert.strictEqual(compareOf(null, full()).heads[0], "1, first session");
});

test("compareOf: unknown, partly known, about", () => {
    const blank = { time: null, tokens: null, tools: null, errors: null };
    const a = overviewOf([row("main", blank)], { time: { work: 0, clock: 0, waitingForYou: 0, unknown: 0, about: false, missing: true } });
    const b = overviewOf([row("main"), row("agent-1", blank)],
        { time: { work: 60000, clock: 60000, waitingForYou: 5000, unknown: 2000, about: true, missing: true } });
    const c = compareOf(a, b);
    for (const key of ["work", "clock", "waiting", "input", "cacheRead", "calls", "failed", "api"])
        assert.strictEqual(cells(c, key).values[0], "unknown", key);
    assert.deepStrictEqual(cells(c, "work").values[1], "about 1 min, some time unknown");
    assert.deepStrictEqual(cells(c, "unknown").values, ["unknown", "about 2 s, some time unknown"]);
    assert.deepStrictEqual(["input", "calls", "failed", "api"].map((k) => cells(c, k).values[1]),
        ["100", "4", "0", "0"]);
    // Partly known counts read as on the page: the sum, and a note for that session.
    assert.deepStrictEqual(c.notes, [`Session 2: Some unknown.`]);
    assert.strictEqual(cells(compareOf(b, overviewOf([row("main", { time: null })],
        { time: { work: 0, clock: 0, waitingForYou: 5000, unknown: 0, about: false, missing: true } })), "waiting").values[1],
    "5 s, some time unknown");
    assert.strictEqual(cells(c, "type:main").values[0], "1, unknown");
    assert.strictEqual(cells(c, "type:Explore").values[1], "1, unknown");
});

test("compareOf: failed calls carry their share, unknown outcomes are said, soft red in both columns alike", () => {
    const tools = (failed, unknown) => [{ tool: "Bash", calls: 75, failed, denied: 0, own: 0, missing: false, unknown }];
    const a = overviewOf([row("main", { tools: tools(3, 0), errors: [{ n: 1, tool: "Bash", start: 0 }, { n: 2, tool: "Bash", start: 0 },
        { n: 3, tool: "Bash", start: 0 }, { n: 4, tool: null, start: 0 }] })]);
    const b = overviewOf([row("main", { tools: tools(0, 2) })]);
    const c = compareOf(a, b);
    assert.deepStrictEqual(cells(c, "failed"), { key: "failed", label: "failed calls", values: ["3, 4% of its calls", "0, 2 unknown"],
        bad: [true, false] });
    assert.deepStrictEqual(cells(c, "api").values, ["1", "0"]);
    assert.deepStrictEqual(cells(c, "api").bad, [true, false]);
    const idle = compareOf(overviewOf([row("main", { tools: [] })]), b);
    assert.strictEqual(cells(idle, "failed").values[0], "0");
    assert.strictEqual(cells(idle, "calls").values[0], "0");
    // No share while an outcome is unknown, also beside failures.
    const some = row("main", { tools: tools(2, 4), errors: [{ n: 1, tool: "Bash", start: 0 }, { n: 2, tool: "Bash", start: 0 }] });
    assert.strictEqual(cells(compareOf(overviewOf([some]), b), "failed").values[0], "2, 4 unknown");
});

const types = (names) => overviewOf([row("main"), ...names.map((type, i) => row(`agent-${i + 1}`, {
    agentType: type, time: { work: (i + 1) * 60000, waitingForYou: 0, waitingForAgents: 0, unknown: 0, about: false, missing: false },
}))]);

test("compareOf: at most 8 type rows, most work first; agents without a type together", () => {
    const c = compareOf(types(["a", "b", "c", "d", "e"]), types(["f", "g", "h", "i", "j", null, null]));
    const group = c.groups.find((g) => g.label === "Agents by type");
    assert.deepStrictEqual(group.rows.map((r) => r.label), ["main", "type not shown", "e", "j", "d", "i", "c", "h"]);
    assert.deepStrictEqual(cells(c, "type:").values, ["none", "2, 13 min"]);
    assert.ok(c.notes.includes("and 4 more types"), c.notes.join("|"));
    assert.ok(c.notes.includes("Agents whose type isn't shown may be of different types."));
});

test("compareOf: notes carry the head they belong to, and swapping swaps only values, heads and notes", () => {
    const a = overviewOf(full().agents, { session: { id: ID, running: false }, hidden: 2 });
    const b = types(["a"]);
    b.background = 1;
    const c = compareOf(a, b);
    assert.deepStrictEqual(c.notes, [`Session 1: Without 2 hidden agents.`, `Session 2: Background time isn't counted.`]);
    const d = compareOf(b, a);
    const shape = (x) => x.groups.map((g) => [g.label, g.rows.map((r) => [r.key, r.label])]);
    assert.deepStrictEqual(shape(d), shape(c));
    assert.deepStrictEqual(d.groups.flatMap((g) => g.rows.map((r) => [...r.values].reverse())), c.groups.flatMap((g) => g.rows.map((r) => r.values)));
    assert.deepStrictEqual(d.notes, [`Session 1: Background time isn't counted.`, `Session 2: Without 2 hidden agents.`]);
});

test("compareOf: types of equal work stand in one order, whichever side has them", () => {
    const order = (x, y) => compareOf(x, y).groups.find((g) => g.label === "Agents by type").rows.map((r) => r.label);
    assert.deepStrictEqual(order(types(["b"]), types(["a"])), ["main", "a", "b"]);
    assert.deepStrictEqual(order(types(["a"]), types(["b"])), ["main", "a", "b"]);
});

test("compareOf: nothing is said of agents without a type while their row is left out", () => {
    const c = compareOf(types([null, "a", "b", "c", "d", "e", "f", "g"]), null);
    assert.ok(!c.groups.find((g) => g.label === "Agents by type").rows.some((r) => r.label === "type not shown"));
    assert.deepStrictEqual(c.notes, ["and 1 more type"]);
});

test("compareOf: a side that isn't there says nothing about it, and no word ranks", () => {
    const c = compareOf(full(), null);
    for (const r of c.groups.flatMap((g) => g.rows))
        assert.deepStrictEqual([r.values[1], r.bad[1]], ["unknown", false], r.key);
    const both = compareOf(null, null);
    assert.deepStrictEqual(both.heads, ["1, first session", "2, second session"]);
    assert.deepStrictEqual(both.notes, []);
    const said = JSON.stringify([compareOf(full(), types(["a"])), both]);
    assert.doesNotMatch(said, /\b(better|worse|faster|slower|fewer|less|than|win|wins|winner|best|most)\b|[↑↓]/i);
});
