"use strict";
const test = require("node:test");
const assert = require("node:assert");

// A stand-in for layout.js, written from the four steps in section 6 of the contract.
function spread(values, total, min) {
    if (values.length * min > total) throw new RangeError("too many");
    const v = values.some((x) => x > 0) ? values : values.map(() => 1);
    const out = v.map(() => null);
    let left = total;
    let sum = v.reduce((a, b) => a + b, 0);
    for (let again = true; again;) {
        again = false;
        v.forEach((x, i) => {
            if (out[i] === null && (sum === 0 || x * left / sum < min)) {
                out[i] = min; left -= min; sum -= x; again = true;
            }
        });
    }
    const shares = v.map((x, i) => out[i] === null ? x * left / sum : 0);
    shares.forEach((s, i) => { if (out[i] === null) out[i] = Math.floor(s); });
    let spare = total - out.reduce((a, b) => a + b, 0);
    shares.map((s, i) => [s ? s - Math.floor(s) : -1, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1])
        .forEach(([, i]) => { if (spare > 0) { out[i]++; spare--; } });
    return out;
}
globalThis.metamorphLayout = { spread };

const { agentsOf, totalsOf, inOrder, othersAt, findBox, xOf, msOf, barOf } = require("../dist/chip/flame.js");

const seg = (doing, start, ms, o = {}) => ({ doing, tool: null, start, ms, own: ms, n: null, failed: false, end: "known", ...o });
const model = (start, ms, o) => seg("model", start, ms, o);
const tool = (name, start, ms, o) => seg("tool", start, ms, { tool: name, ...o });

// A session from short agent lists: { id, base, parent, depth, segments | null, tokens | null, errors }
function session(list, extra = {}) {
    const rows = list.map((a) => {
        const segments = a.segments === undefined ? [] : a.segments;
        const work = (segments || []).filter((s) => s.doing === "model" || s.doing === "tool").reduce((n, s) => n + s.own, 0);
        const tools = {};
        for (const s of segments || []) {
            if (s.doing !== "tool") continue;
            const t = tools[s.tool] || (tools[s.tool] = { tool: s.tool, calls: 0, failed: 0, denied: 0, own: 0 });
            t.calls++; t.own += s.own; t.failed += s.failed ? 1 : 0;
        }
        for (const name of a.lost || []) {
            const t = tools[name] || (tools[name] = { tool: name, calls: 0, failed: 0, denied: 0, own: 0 });
            t.calls++; t.missing = true;
        }
        const id = a.id || "main";
        return {
            id, parentId: id === "main" ? null : a.parent === undefined ? "main" : a.parent,
            depth: id === "main" ? 0 : a.depth === undefined ? 1 : a.depth,
            name: a.name || (id === "main" ? "main" : "Explore"), status: a.status || "finished",
            start: segments && segments.length ? segments[0].start : null,
            requests: segments ? 2 : null,
            time: segments && a.time !== null ? { work, about: segments.some((s) => s.end !== "known"), missing: Boolean(a.missing) } : null,
            tokens: a.tokens === undefined ? { input: 10, cacheRead: 999, cacheWrite: 20, output: 30 } : a.tokens,
            tools: segments ? Object.values(tools) : null,
            errors: segments ? Array.from({ length: a.errors || 0 }, (_, i) => ({ n: i + 1, tool: "Bash", start: 0 })) : null,
        };
    });
    return {
        overview: { agents: rows, hidden: 0, ...extra },
        flame: { agents: list.map((a, i) => ({ id: rows[i].id, segments: a.segments === undefined ? [] : a.segments })), waitingForYou: extra.forYou || [] },
    };
}
const worker = (i, ms, o = {}) => ({ id: `agent-${i}`, name: `Explore ${i}`, segments: [model(0, ms)], ...o });
const sum = (list, of) => list.reduce((n, x) => n + (of(x) || 0), 0);
const freeze = (x) => {
    if (x && typeof x === "object" && !Object.isFrozen(x)) { Object.freeze(x); Object.values(x).forEach(freeze); }
    return x;
};
const boxes = (box) => [box, ...box.children.flatMap(boxes)];

test("one block for each agent when they fit", () => {
    const s = session([{ segments: [model(0, 6000), tool("Bash", 6000, 4000), tool("Read", 10000, 2000), seg("waiting for you", 12000, 9000)], errors: 2 },
        worker(1, 4000, { status: "running" })]);
    const [main, one] = agentsOf(s.flame, s.overview, { most: 8 });
    assert.deepStrictEqual([main.key, main.label, main.value, main.state, main.failed, main.running], ["main", "main", 12000, "known", 2, false]);
    assert.deepStrictEqual(main.parts.map((p) => [p.key, p.art, p.value]), [["model", "rails", 6000], ["Bash", "cells", 4000], ["Read", "lines", 2000]]);
    assert.strictEqual(main.parts[0].share, 0.5);
    assert.strictEqual(main.share, 0.75);
    assert.strictEqual(one.running, true);
    assert.strictEqual(one.start, 0);
});

test("model comes first in a block and a box, then the tools by size; rows on the left go by size", () => {
    const s = session([{ segments: [tool("Read", 0, 2000), tool("Bash", 2000, 9000), model(11000, 1000)] }]);
    assert.deepStrictEqual(agentsOf(s.flame, s.overview)[0].parts.map((p) => p.key), ["model", "Bash", "Read"]);
    const root = totalsOf(s.flame, s.overview, "time");
    assert.deepStrictEqual(root.children[0].children.map((b) => b.label), ["model", "Bash", "Read"]);
    assert.deepStrictEqual(root.tools.map((b) => b.label), ["Bash", "Read", "model"]);
});

test("unknown is not none, and neither has a share", () => {
    const s = session([{ segments: [model(0, 5000)] }, worker(1, 0, { segments: [] , time: undefined }), worker(2, 0, { segments: null, tokens: null })]);
    s.overview.agents[1].time = { work: 0, about: false, missing: false };
    const [, none, unknown] = agentsOf(s.flame, s.overview, { most: 8 });
    assert.deepStrictEqual([none.state, none.value, none.share], ["none", 0, null]);
    assert.deepStrictEqual([unknown.state, unknown.value, unknown.share, unknown.failed, unknown.missing], ["unknown", null, null, null, true]);
    assert.deepStrictEqual(unknown.parts, []);
});

test("repeats share a block only when they don't fit, and opening it shows each", () => {
    const s = session([{ segments: [model(0, 1000)] }, ...[1, 2, 3, 4, 5, 6].map((i) => worker(i, i * 1000)), worker(7, 100, { name: "tester" })]);
    assert.strictEqual(agentsOf(s.flame, s.overview, { most: 7 }).length, 8);
    const blocks = agentsOf(s.flame, s.overview, { most: 2 });
    assert.deepStrictEqual(blocks.map((b) => [b.key, b.label]), [["main", "main"], ["group:agent-1", "Explore ×6"], ["agent-7", "tester"]]);
    assert.strictEqual(blocks[1].value, 21000);
    const open = agentsOf(s.flame, s.overview, { most: 6, only: blocks[1].agents });
    assert.strictEqual(open.length, 6, "a base all of them share makes no group");
    const tight = agentsOf(s.flame, s.overview, { most: 3, only: blocks[1].agents });
    assert.deepStrictEqual(tight.map((b) => b.label), ["Explore 5", "Explore 6", "4 small"]);
    assert.strictEqual(tight[2].key, "small");
});

test("the rest go into a small block, placed last", () => {
    const s = session([{}, worker(1, 10, { name: "a" }), worker(2, 500, { name: "b" }), worker(3, 0, { name: "c", segments: null }), worker(4, 400, { name: "d" })]);
    const blocks = agentsOf(s.flame, s.overview, { most: 2 });
    assert.deepStrictEqual(blocks.map((b) => b.label), ["main", "b", "3 small"]);
    assert.strictEqual(blocks[2].value, 410);
    assert.strictEqual(blocks[2].missing, true);
});

test("boxes: root, agents, their parts and the agents they started", () => {
    const s = session([
        { segments: [model(0, 1000, { n: 1 }), tool("Bash", 1000, 3000, { n: 2, failed: true }), tool("Bash", 4000, 5000, { n: 3, end: "guessed" })], errors: 1 },
        worker(1, 0, { name: "a", segments: [model(0, 2000, { n: 1 })] }),
        worker(2, 0, { name: "b", parent: "agent-1", depth: 2, segments: [model(0, 500, { n: 1 })] }),
        worker(3, 0, { name: "c", parent: "agent-2", depth: 3, segments: [model(0, 10)] }),
        worker(4, 0, { name: "d", parent: "agent-3", depth: 4, segments: [model(0, 10)] }),
        worker(5, 0, { name: "e", parent: null, depth: null, segments: [model(0, 90)] }),
    ]);
    const root = totalsOf(s.flame, s.overview, "time");
    assert.deepStrictEqual([root.key, root.label, root.kind, root.value, root.share, root.about], ["all", "All agents", "all", 11610, 1, true]);
    assert.deepStrictEqual(root.children.map((b) => b.key), ["main", "agent-1", "agent-5"]);
    const [main, a] = root.children;
    assert.deepStrictEqual(main.children.map((b) => [b.key, b.value, b.calls, b.failed, b.about]), [["main/model", 1000, 2, 0, false], ["main/Bash", 8000, 2, 1, true]]);
    assert.deepStrictEqual(main.children[1].steps, [{ agent: "main", n: 3, own: 5000, failed: false }, { agent: "main", n: 2, own: 3000, failed: true }]);
    assert.deepStrictEqual([a.value, a.own], [2520, 2000]);
    assert.deepStrictEqual(a.children.map((b) => b.key), ["agent-1/model", "agent-2"]);
    assert.deepStrictEqual(findBox(root, "agent-2").children.map((b) => b.key), ["agent-2/model", "agent-3", "agent-4"], "depth 4 goes beside depth 3");
    assert.deepStrictEqual(root.tools.map((b) => [b.key, b.kind, b.value]), [["all/Bash", "tool", 8000], ["all/model", "model", 3610]]);
    assert.strictEqual(findBox(root, "all/Bash"), root.tools[0]);
    assert.strictEqual(findBox(root, "nothing"), null);
    assert.strictEqual(root.w, undefined);
});

test("three siblings with one base are one group; its members' agents are grouped again", () => {
    const s = session([{}, worker(1, 10), worker(2, 20), worker(3, 30),
        worker(4, 1, { parent: "agent-1", depth: 2 }), worker(5, 2, { parent: "agent-2", depth: 2 }), worker(6, 3, { parent: "agent-3", depth: 2 })]);
    const root = totalsOf(s.flame, s.overview, "time");
    const group = root.children[1];
    assert.deepStrictEqual([group.key, group.label, group.kind, group.value, group.own], ["group:agent-1", "Explore ×3", "group", 66, 60]);
    assert.deepStrictEqual(group.agents, ["agent-1", "agent-2", "agent-3"]);
    assert.deepStrictEqual(group.children.map((b) => [b.key, b.value]), [["group:agent-1/model", 60], ["group:agent-4", 6]]);
    assert.strictEqual(totalsOf(s.flame, session([{}, worker(1, 1), worker(2, 1)]).overview, "time").children.length, 3, "two are not");
});

test("an unknown part never takes away what is below; nothing below says unknown", () => {
    const s = session([{}, worker(1, 0, { name: "a", segments: null, tokens: null }), worker(2, 40, { name: "b", parent: "agent-1", depth: 2 }),
        worker(3, 0, { name: "c", segments: null })]);
    const root = totalsOf(s.flame, s.overview, "time");
    const a = findBox(root, "agent-1");
    assert.deepStrictEqual([a.value, a.own, a.state, a.missing, a.calls], [40, null, "known", true, null]);
    assert.deepStrictEqual(a.children.map((b) => b.key), ["agent-2"]);
    const c = findBox(root, "agent-3");
    assert.deepStrictEqual([c.value, c.state, c.share], [null, "unknown", null]);
    const tokens = totalsOf(s.flame, s.overview, "tokens");
    assert.strictEqual(findBox(tokens, "agent-3").value, 60, "tokens can be known while time isn't");
    assert.deepStrictEqual(findBox(tokens, "agent-3").children.map((b) => [b.label, b.value]), [["output", 30], ["cache write", 20], ["input", 10]]);
    assert.deepStrictEqual([tokens.about, tokens.tools], [false, []]);
    assert.strictEqual(tokens.value, 180);
});

test("merging keeps every box at least narrow wide and counts what it took", () => {
    const s = session([{ segments: [model(0, 100000)] }, ...Array.from({ length: 40 }, (_, i) => worker(i + 1, 100 + i, { name: `w${i}` }))]);
    const root = totalsOf(s.flame, s.overview, "time", { width: 400 });
    assert.strictEqual(root.w, 400);
    assert.deepStrictEqual(root.children.map((b) => b.label), ["main", "40 small"]);
    assert.deepStrictEqual(root.children.map((b) => b.w), [382, 18]);
    const small = root.children[1];
    assert.deepStrictEqual([small.key, small.kind, small.children.length, small.value], ["all/small", "small", 40, sum(Array.from({ length: 40 }, (_, i) => 100 + i), (x) => x)]);
    assert.ok(small.children.every((b) => b.w === undefined));
    assert.strictEqual(small.share, small.value / root.value);
});

test("one box too many merges the two smallest, the later ones first", () => {
    const s = session([{ segments: [] }, ...[31, 31, 31, 7].map((ms, i) => worker(i + 1, ms, { name: `w${i}` }))]);
    const root = totalsOf(s.flame, s.overview, "time", { width: 40, narrow: 12 });
    assert.deepStrictEqual(root.children.map((b) => b.label), ["w0", "w1", "3 small"]);
    const wider = totalsOf(s.flame, session([{ segments: [] }]).overview, "time", { width: 40 });
    assert.deepStrictEqual(wider.children.map((b) => b.w), [40]);
});

test("under a parent worth nothing all are equal, so only too many are merged", () => {
    const idle = (count) => session([{ segments: [] }, ...Array.from({ length: count }, (_, i) => worker(i + 1, 0, { name: `w${i}` }))]);
    const few = idle(3);
    const root = totalsOf(few.flame, few.overview, "time", { width: 400 });
    assert.deepStrictEqual(root.children.map((b) => [b.label, b.w]), [["main", 100], ["w0", 100], ["w1", 100], ["w2", 100]]);
    const many = idle(40);
    assert.deepStrictEqual(totalsOf(many.flame, many.overview, "time", { width: 400 }).children.map((b) => b.label), ["41 small"]);
});

// The tiny sample of section 10: main runs a test that fails and starts Explore in the same reply.
const tiny = () => ({
    flame: { waitingForYou: [], agents: [
        { id: "main", segments: [model(0, 4000, { n: 2 }), tool("Bash", 4000, 6000, { n: 3, failed: true }),
            seg("waiting for agents", 4000, 0, { tool: "Agent", n: 4 }), model(10000, 2000, { n: 5 })] },
        { id: "agent-1", segments: [model(4000, 3000, { n: 2 }), tool("Read", 7000, 1000, { n: 3 }), model(8000, 2000, { n: 4 })] },
    ] },
    overview: { agents: [
        { id: "main", parentId: null, depth: 0, name: "main", status: "unknown", start: 0, requests: 2,
            time: { work: 12000, about: false, missing: false }, tokens: { input: 15, cacheRead: 2500, cacheWrite: 800, output: 300 },
            tools: [{ tool: "Bash", calls: 1, failed: 1, own: 6000 }, { tool: "Agent", calls: 1, failed: 0, own: 0 }], errors: [{ n: 3, tool: "Bash", start: 4000 }] },
        { id: "agent-1", parentId: "main", depth: 1, name: "Explore", status: "finished", start: 4000, requests: 2,
            time: { work: 6000, about: false, missing: false }, tokens: { input: 12, cacheRead: 900, cacheWrite: 1100, output: 130 },
            tools: [{ tool: "Read", calls: 1, failed: 0, own: 1000 }], errors: [] },
    ] },
});

test("the tiny sample adds up", () => {
    const { flame, overview } = tiny();
    const root = totalsOf(flame, overview, "time");
    assert.deepStrictEqual([root.value, ...root.children.map((b) => b.value)], [18000, 12000, 6000]);
    assert.deepStrictEqual(root.children[0].children.map((b) => [b.label, b.value]), [["model", 6000], ["Bash", 6000]], "Agent adds nothing");
    assert.deepStrictEqual(agentsOf(flame, overview, { most: 32 }).map((b) => b.value), [12000, 6000]);
    assert.strictEqual(totalsOf(flame, overview, "tokens").value, 1115 + 1242);
    assert.strictEqual(inOrder(flame, overview, { width: 400, smallest: 2, gap: 20 }).end, 12000);
});

test("in the page it is a plain script, and layout may load after it", () => {
    const page = {};
    page.globalThis = page;
    const vm = require("node:vm");
    vm.runInNewContext(require("node:fs").readFileSync(require.resolve("../dist/chip/flame.js"), "utf8"), page);
    page.metamorphLayout = { spread };
    const { flame, overview } = tiny();
    assert.strictEqual(page.metamorphFlame.totalsOf(flame, overview, "time", { width: 400 }).value, 18000);
});

test("timeline: waits are squeezed, places can be read back", () => {
    const s = session([{ segments: [model(0, 10000), tool("Bash", 100000, 10000, { n: 4, failed: true }), seg("unknown", 110000, 5000)] }],
        { forYou: [{ start: 10000, ms: 90000 }] });
    const line = inOrder(s.flame, s.overview, { width: 400, smallest: 2, gap: 20 });
    assert.strictEqual(line.end, 115000);
    assert.deepStrictEqual(line.waits.map((w) => [w.start, w.ms, w.what, w.w]), [[10000, 90000, "waiting for you", 20]]);
    assert.strictEqual(xOf(line, 0), 0);
    assert.strictEqual(xOf(line, 115000), 400);
    assert.strictEqual(xOf(line, 55000), line.waits[0].x + 10);
    assert.strictEqual(Math.round(msOf(line, xOf(line, 55000))), 55000);
    assert.strictEqual(Math.round(msOf(line, xOf(line, 105000))), 105000);
    assert.deepStrictEqual([line.marks.length, line.marks[0]], [4, { x: 0, ms: 0 }]);
    const [row] = line.rows;
    assert.strictEqual(row.bars.length, 2, "waiting and unknown are not drawn");
    assert.deepStrictEqual([row.bars[1].key, row.bars[1].doing, row.bars[1].tool, row.bars[1].calls, row.bars[1].failed, row.bars[1].steps], ["main@1", "tool", "Bash", 1, 1, [4]]);
    assert.deepStrictEqual(row.fails.map((f) => [f.n, f.lane]), [[4, 0]]);
    assert.strictEqual(barOf(line, "main", 1), row.bars[1]);
    assert.strictEqual(barOf(line, "main", 2), null);
});

test("timeline: nobody worked, lanes, joining", () => {
    const s = session([{ segments: [model(0, 1000), tool("Read", 1000, 1000, { n: 2 }), tool("Grep", 1000, 1000, { n: 3 }), tool("A", 1000, 1000), tool("B", 1000, 1000), tool("C", 1000, 1000)] },
        worker(1, 0, { segments: [model(100000, 1000), tool("Bash", 101000, 10)] }), worker(2, 0, { segments: null, depth: null })]);
    const line = inOrder(s.flame, s.overview, { width: 400, smallest: 2, gap: 20 });
    assert.deepStrictEqual(line.waits.map((w) => w.what), ["no agent seen"]);
    const [main, one, two] = line.rows;
    assert.deepStrictEqual(main.bars.map((b) => b.lane), [0, 0, 1, 2, 3], "no lane above 3: the fifth call joins the fourth");
    assert.strictEqual(one.bars.length, 1, "a tiny call joins the bar before it");
    assert.deepStrictEqual([one.bars[0].doing, one.bars[0].tool, one.bars[0].gray, one.bars[0].ms], ["both", "Bash", true, 1010]);
    assert.deepStrictEqual([two.state, two.bars, two.depth], ["unknown", [], 1]);
    assert.deepStrictEqual(othersAt(s.flame, "main", 100000, 5000), ["agent-1"]);
    assert.deepStrictEqual(othersAt(s.flame, "agent-1", 100000, 5000), []);
});

test("timeline with no time at all has no axis, and only waits share the width", () => {
    const empty = inOrder(session([{}]).flame, session([{}]).overview, { width: 400, smallest: 2, gap: 20 });
    assert.deepStrictEqual([empty.end, empty.marks, empty.waits, xOf(empty, 5), msOf(empty, 100)], [0, [], [], 0, 0]);
    const s = session([{ segments: [seg("waiting for you", 0, 100000)] }]);
    const waiting = inOrder(s.flame, s.overview, { width: 400, smallest: 2, gap: 20 });
    assert.deepStrictEqual(waiting.waits.map((w) => [w.x, w.w]), [[0, 400]]);
});

// A seeded generator, so a failure can be run again.
function random(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function madeUp(seed) {
    const r = random(seed);
    const int = (n) => Math.floor(r() * n);
    const pick = (list) => list[int(list.length)];
    const count = int(r() < 0.1 ? 60 : 9);
    const segments = () => {
        if (r() < 0.12) return null;
        let at = int(200000);
        return Array.from({ length: r() < 0.15 ? 0 : 1 + int(6) }, (_, i) => {
            const doing = pick(["model", "model", "tool", "tool", "waiting for you", "waiting for agents", "unknown"]);
            const ms = r() < 0.15 ? 0 : int(r() < 0.1 ? 500000 : 9000);
            const s = seg(doing, at, ms, { tool: doing === "tool" ? pick(["Bash", "Read", "Edit"]) : null, n: r() < 0.9 ? i + 1 : null, failed: doing === "tool" && r() < 0.2, end: pick(["known", "known", "guessed", "running"]) });
            at += r() < 0.3 ? 0 : ms + (r() < 0.2 ? 90000 : 0);
            return s;
        });
    };
    const agent = (o) => ({ ...o, lost: r() < 0.2 ? [pick(["Bash", "Read", "Grep", "Agent"])] : [], time: r() < 0.08 ? null : undefined, segments: segments(), tokens: r() < 0.15 ? null : { input: pick([0, int(50)]), cacheRead: int(999), cacheWrite: pick([0, int(5000)]), output: pick([0, int(900)]) }, errors: int(3), missing: r() < 0.1 });
    const list = [agent({})];
    for (let i = 1; i <= count; i++) {
        const lost = r() < 0.08;
        const parent = lost ? null : r() < 0.6 ? list[0] : pick(list);
        const depth = !parent ? null : parent === list[0] ? 1 : parent.depth == null ? null : parent.depth + 1;
        list.push(agent({ id: `agent-${i}`, parent: parent ? parent.id || "main" : null, depth, name: `${pick(["Explore", "Explore", "reviewer", "custom agent"])} ${i}` }));
    }
    return { list, hidden: int(3), r };
}
const finite = (x) => {
    if (typeof x === "number") assert.ok(Number.isFinite(x), "not a finite number");
    else if (x && typeof x === "object") Object.values(x).forEach(finite);
};

test("2,000 made-up sessions keep the rules", () => {
    for (let seed = 1; seed <= 2000; seed++) {
        const { list, hidden, r } = madeUp(seed);
        const s = freeze(session(list, { hidden }));
        const rows = s.overview.agents;
        const why = `seed ${seed}`;
        const ids = rows.map((a) => a.id);
        const work = rows.map((a) => a.time ? sum(s.flame.agents.find((f) => f.id === a.id).segments.filter((x) => x.doing === "model" || x.doing === "tool"), (x) => x.own) : null);
        const tokens = rows.map((a) => a.tokens ? a.tokens.input + a.tokens.cacheWrite + a.tokens.output : null);

        const most = 2 + Math.floor(r() * 7);
        const chip = (only) => {
            const blocks = agentsOf(s.flame, s.overview, { most, only });
            finite(blocks);
            const inside = only || ids;
            assert.deepStrictEqual(blocks.flatMap((b) => b.agents).sort(), [...inside].sort(), why);
            assert.ok(blocks.length <= most + 1, why);
            for (const b of blocks) {
                const own = b.agents.map((id) => work[ids.indexOf(id)]).filter((x) => x !== null);
                assert.strictEqual(b.value, own.length ? sum(own, (x) => x) : null, why);
                assert.strictEqual(sum(b.parts, (p) => p.value), b.value || 0, why);
                const n = /^(\d+) small$|×(\d+)$/.exec(b.label);
                if (n) assert.strictEqual(Number(n[1] || n[2]), b.agents.length, why);
                if (b.agents.length > 1) chip(b.agents);
            }
            assert.strictEqual(new Set(blocks.map((b) => b.key)).size, blocks.length, why);
        };
        chip(null);

        for (const [measure, expected] of [["time", work], ["tokens", tokens]]) {
            for (const width of [0, 400, 40]) {
                const root = totalsOf(s.flame, s.overview, measure, { width });
                finite(root);
                const known = expected.filter((x) => x !== null);
                assert.strictEqual(root.value, known.length ? sum(known, (x) => x) : null, why);
                const all = boxes(root);
                const agents = all.filter((b) => b.kind === "agent" || b.kind === "group").flatMap((b) => b.agents);
                assert.strictEqual(new Set(agents).size, agents.length, why);
                assert.deepStrictEqual([...agents].sort(), [...ids].sort(), why);
                assert.strictEqual(new Set(all.map((b) => b.key)).size, all.length, why);
                for (const b of all) {
                    if (b.children.length) assert.strictEqual(b.value || 0, sum(b.children, (c) => c.value), why);
                    if (b.kind === "agent") assert.strictEqual(b.own, expected[ids.indexOf(b.key)], why);
                    if (b.kind === "small") assert.strictEqual(b.label, `${b.children.length} small`, why);
                    if (width && b.w !== undefined && b.children.length && b.kind !== "small") {
                        assert.strictEqual(sum(b.children, (c) => c.w), b.w, why);
                        assert.ok(b.children.every((c) => c.w >= 12), why);
                    }
                }
                if (measure === "time") {
                    for (const t of root.tools) assert.strictEqual(t.value || 0, sum(t.steps, (x) => x.own) + sum(s.flame.agents.filter((a, i) => rows[i].time).flatMap((a) => a.segments || []).filter((x) => x.n === null && (x.tool || (x.doing === "model" ? "model" : null)) === t.label), (x) => x.own), why);
                    assert.ok(root.tools.every((t) => t.value !== null || t.missing), why);
                    assert.strictEqual(sum(root.tools, (t) => t.value), root.value || 0, why);
                }
                // The same session again, one agent more and other values: keys that stay mean the same agents.
                if (!width) {
                    const more = session([...list, worker(99, 7, { name: "late" })], { hidden });
                    const again = boxes(totalsOf(more.flame, more.overview, measure));
                    for (const b of all.filter((x) => x.kind === "agent")) assert.ok(again.some((x) => x.key === b.key && x.label === b.label), why);
                }
            }
        }

        const line = inOrder(s.flame, s.overview, { width: 400, smallest: 2, gap: 20 });
        finite(line);
        assert.deepStrictEqual(line.rows.map((x) => x.agent), ids, why);
        line.rows.forEach((row, i) => {
            const drawn = (s.flame.agents[i].segments || []).map((x, k) => x.doing === "model" || x.doing === "tool" ? k : null).filter((k) => k !== null);
            assert.deepStrictEqual(row.bars.flatMap((b) => b.segments).sort((a, b) => a - b), row.state === "known" ? drawn : [], why);
            for (let lane = 0; lane < 4; lane++) {
                let edge = 0;
                for (const b of row.bars.filter((x) => x.lane === lane)) {
                    assert.ok(b.x >= edge - 1e-9 && b.w >= 2 - 1e-9 && b.x + b.w <= 400 + 1e-9, why);
                    edge = b.x + b.w;
                }
            }
        });
    }
});

test("only the part of a block that is guessed says about", () => {
    const s = session([{ segments: [model(0, 1000), tool("Bash", 1000, 4000, { n: 2, end: "guessed" }), tool("Read", 5000, 500, { n: 3 })] }]);
    assert.deepStrictEqual(agentsOf(s.flame, s.overview)[0].parts.map((p) => [p.label, p.about]), [["Bash", true], ["model", false], ["Read", false]]
        .sort((a, b) => (b[0] === "model") - (a[0] === "model")));
});

test("a tool with a lost call is not complete, and one with only lost calls still has a box", () => {
    const s = session([{ segments: [model(0, 1000), tool("Bash", 1000, 4000, { n: 2 })], missing: true, lost: ["Bash", "Read", "Agent"] }]);
    const root = totalsOf(s.flame, s.overview, "time");
    const [main] = root.children;
    assert.deepStrictEqual(main.children.map((b) => [b.label, b.value, b.state, b.missing, b.calls]),
        [["model", 1000, "known", false, 2], ["Bash", 4000, "known", true, 2], ["Read", null, "unknown", true, 1]]);
    assert.deepStrictEqual(root.tools.map((b) => [b.label, b.value, b.missing]), [["Bash", 4000, true], ["model", 1000, false], ["Read", null, true]]);
    assert.strictEqual(root.value, 5000);
    assert.deepStrictEqual(agentsOf(s.flame, s.overview)[0].parts.map((p) => [p.label, p.value, p.missing]), [["model", 1000, false], ["Bash", 4000, true]]);
    const drawn = totalsOf(s.flame, s.overview, "time", { width: 400 });
    assert.strictEqual(sum(drawn.children[0].children, (b) => b.w), drawn.children[0].w);
});

test("a joined bar says how much work is in it, not how long it spans", () => {
    const s = session([{ segments: Array.from({ length: 200 }, (_, i) => model(i * 3605000, 5000, { n: i + 1 })) }]);
    const line = inOrder(s.flame, s.overview, { width: 400, smallest: 3, gap: 40 });
    const { bars } = line.rows[0];
    assert.ok(bars.length < 200, "some are joined over waits");
    assert.strictEqual(sum(bars, (b) => b.own), 1000000);
    assert.ok(bars.every((b) => b.own === b.segments.length * 5000 && b.ms >= b.own));
    const both = inOrder(session([{ segments: [tool("Bash", 0, 10000), tool("Read", 0, 4000)] }]).flame,
        session([{ segments: [tool("Bash", 0, 10000), tool("Read", 0, 4000)] }]).overview, { width: 400, smallest: 3, gap: 40 });
    assert.deepStrictEqual(both.rows[0].bars.map((b) => b.own), [10000, 4000]);
});

test("waits together take at most half the width", () => {
    const s = session([{ segments: [0, 1, 2, 3].map((i) => model(i * 101000, 1000)) }]);
    const line = inOrder(s.flame, s.overview, { width: 100, smallest: 1, gap: 40 });
    assert.strictEqual(line.waits.length, 3);
    assert.strictEqual(Math.round(sum(line.waits, (w) => w.w)), 50);
});

test("a small box counts tool calls, not replies", () => {
    const s = session([{ segments: [model(0, 100000, { n: 1 }), tool("Bash", 100000, 100, { n: 2 }), tool("Read", 100100, 100, { n: 3 })] }]);
    const [main] = totalsOf(s.flame, s.overview, "time", { width: 100 }).children;
    const thin = totalsOf(session([{ segments: [model(0, 100, { n: 1 }), tool("Bash", 100, 100000, { n: 2 }), tool("Read", 100100, 100, { n: 3 })] }]).flame,
        session([{ segments: [model(0, 100, { n: 1 }), tool("Bash", 100, 100000, { n: 2 }), tool("Read", 100100, 100, { n: 3 })] }]).overview, "time", { width: 100 }).children[0];
    assert.deepStrictEqual(main.children.map((b) => [b.label, b.calls]), [["model", 2], ["2 small", 2]]);
    assert.deepStrictEqual(thin.children.map((b) => [b.label, b.calls]), [["Bash", 1], ["2 small", 1]]);
});

test("where one block or none fits beside main, one or none is given", () => {
    const s = session([{}, worker(1, 10, { name: "a" }), worker(2, 20, { name: "b" }), worker(3, 30, { name: "c" })]);
    assert.deepStrictEqual(agentsOf(s.flame, s.overview, { most: 1 }).map((b) => b.label), ["main", "3 small"]);
    assert.deepStrictEqual(agentsOf(s.flame, s.overview, { most: 0 }).map((b) => b.label), ["main"]);
    assert.deepStrictEqual(agentsOf(s.flame, s.overview, { most: 0, only: ["agent-1", "agent-2"] }), []);
});

test("an agent with unknown time has no parts; its lost tool still shows among all tools", () => {
    const s = session([{}, worker(1, 0, { segments: [], time: null, lost: ["Read"] })]);
    const root = totalsOf(s.flame, s.overview, "time");
    assert.deepStrictEqual([root.children[1].state, root.children[1].children], ["unknown", []]);
    assert.deepStrictEqual(root.tools.map((b) => [b.label, b.value, b.missing]), [["Read", null, true]]);
});

test("calls that overlap in one bar count their time once", () => {
    const s = session([{ segments: [0, 1, 2, 3, 4].map((i) => tool("Bash", i === 4 ? 2000 : 0, 10000, { n: i + 1 })) }]);
    const bars = inOrder(s.flame, s.overview, { width: 400, smallest: 2, gap: 20 }).rows[0].bars;
    const shared = bars.find((b) => b.lane === 3);
    assert.deepStrictEqual([shared.segments, shared.own, shared.ms], [[3, 4], 12000, 12000]);
});

const marksOf = (segments, width = 1000) => {
    const s = session([{ segments }]);
    return inOrder(s.flame, s.overview, { width, smallest: 2, gap: 20 });
};
const onLine = (line, why) => {
    assert.strictEqual(line.marks.length, 4, why);
    line.marks.forEach((m, i) => {
        assert.ok(!line.waits.some((w) => m.ms > w.start && m.ms < w.start + w.ms), `${why}: mark ${m.ms} in a wait`);
        assert.ok(Math.abs(m.x - xOf(line, m.ms)) < 1e-6 && m.x <= 0.9 * line.width + 1e-6, `${why}: place ${m.x}`);
        if (i)
            assert.ok(m.ms > line.marks[i - 1].ms && m.x - line.marks[i - 1].x >= line.width / 10, `${why}: apart ${line.marks.map((k) => k.ms)}`);
    });
};

test("four marks at round times, evenly where nothing is squeezed", () => {
    for (const [end, step] of [[64 * 60000, 15 * 60000], [70 * 60000, 20 * 60000], [20000, 5000], [50000, 15000], [3600000 * 10, 3 * 3600000]]) {
        const line = marksOf([model(0, end)]);
        onLine(line, `end ${end}`);
        assert.deepStrictEqual(line.marks.map((m) => m.ms), [0, 1, 2, 3].map((i) => i * step), `end ${end}`);
    }
});

test("marks stay round and never stand in a wait", () => {
    const line = marksOf([model(0, 22 * 60000), model((22 + 185) * 60000, 43 * 60000)]);
    onLine(line, "one long wait");
    assert.ok(line.marks.every((m) => m.ms % 60000 === 0), line.marks.map((m) => m.ms).join());
    for (let seed = 1; seed <= 500; seed++) {
        const r = random(seed);
        let at = 0;
        const segments = Array.from({ length: 1 + Math.floor(r() * 8) }, () => {
            at += r() < 0.5 ? Math.floor(r() * 3e7) : 0;
            const s = model(at, 1 + Math.floor(r() * (r() < 0.5 ? 5000 : 3e6)));
            at += s.ms;
            return s;
        });
        const made = marksOf(segments, 300 + Math.floor(r() * 900));
        assert.strictEqual(made.marks.length, 4, `seed ${seed}`);
        made.marks.forEach((m, i) => {
            assert.ok(!made.waits.some((w) => m.ms > w.start && m.ms < w.start + w.ms), `seed ${seed}: in a wait`);
            assert.ok(Number.isFinite(m.x) && m.x >= 0 && m.x <= made.width && (!i || m.ms >= made.marks[i - 1].ms), `seed ${seed}`);
        });
    }
});

test("a wait says unknown only when a shown agent has unknown time in it", () => {
    const what = (list, o = {}) => {
        const s = session(list, o);
        return inOrder(s.flame, s.overview, { width: 400, smallest: 2, gap: 20 }).waits.map((w) => w.what);
    };
    const idle = { segments: [model(0, 1000), model(121000, 1000)] };
    // Two prompts 120 s apart with no reply between them.
    assert.deepStrictEqual(what([{ segments: [seg("unknown", 0, 120000), model(120000, 1000)] }]), ["unknown"]);
    assert.deepStrictEqual(what([idle]), ["nobody worked"]);
    assert.deepStrictEqual(what([idle], { hidden: 1 }), ["nobody worked"]);
    assert.deepStrictEqual(what([idle, worker(1, 0, { segments: null })]), ["no agent seen"], "it may have worked then");
    assert.deepStrictEqual(what([idle, worker(1, 0, { segments: [], time: null })]), ["no agent seen"]);
    assert.deepStrictEqual(what([idle, worker(1, 0, { segments: [seg("unknown", 500000, 1000)] })]), ["nobody worked", "unknown"], "only the wait that holds it");
    assert.deepStrictEqual(what([idle, worker(1, 0, { segments: [seg("unknown", 60000, 1000)] })]), ["unknown"]);
    assert.deepStrictEqual(what([{ segments: [model(0, 1000), seg("unknown", 1000, 1000), model(301000, 1000)] }], { forYou: [{ start: 2000, ms: 299000 }] }), ["waiting for you"]);
});
