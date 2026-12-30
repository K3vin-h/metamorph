"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

// words.js is another package's file, and layout.js prefers the global: a stand-in keeps these words fixed.
const spent = (ms) => (ms === null ? "unknown" : ms < 3600000 ? `${Math.round(ms / 60000)} min`
    : `${Math.floor(ms / 3600000)} h ${Math.round((ms % 3600000) / 60000)} min`);
globalThis.metamorphWords = {
    spent,
    amount: ({ ms, about, missing }) => `${missing ? "at least " : about ? "about " : ""}${spent(ms)}`,
    short: (n) => (n < 1000 ? String(n) : `${Math.round(n / 1000)}k`),
};

const { WEB, cellsSpace, most, chipOf, partsChip, flameOf, wide, spread } = require("../dist/chip/layout.js");

const MIN = 60000;
const sum = (list) => list.reduce((a, b) => a + b, 0);

function random(seed) {
    let s = seed;
    const next = () => {
        s = (s + 0x6d2b79f5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return { int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), pick: (list) => list[Math.floor(next() * list.length)] };
}

const NAMES = ["main", "Explore 1", "tester", "a", "general-purpose 12", "custom agent 60", "12 small", "Explore ×6",
    "a-very-long-agent-name-that-goes-on-and-on-without-end", "mmmmmmmmmmmmmmmmmmmm"];
const TOOLS = ["model", "Bash", "Read", "Edit", "NotebookEdit", "ReadMcpResourceTool", "Grep"];
const value = (r) => r.pick([null, 0, r.int(1, 100), r.int(1, 90 * MIN), r.int(1, 90 * MIN)]);

function block(r, key, label) {
    const v = value(r);
    const parts = v > 0 ? TOOLS.slice(0, r.int(1, TOOLS.length))
        .map((t) => ({ key: t, label: t, art: "cells", value: r.int(1, v), share: null })).sort((a, b) => b.value - a.value) : [];
    return { key, label, value: v, state: v === null ? "unknown" : v ? "known" : "none", about: false, missing: false, parts };
}

const blocksOf = (r, others, hasMain = true) => [
    ...(hasMain ? [block(r, "main", "main")] : []),
    ...Array.from({ length: others }, (_, i) => block(r, `agent-${i + 1}`, r.pick(NAMES))),
];

const isApart = (a, b, gap) => a.x + a.w + gap <= b.x || b.x + b.w + gap <= a.x || a.y + a.h + gap <= b.y || b.y + b.h + gap <= a.y;

// Words, art and place of one block. In characters, rows share an edge; on the web nothing touches.
function checkInside(p, space, at) {
    for (const o of [p, ...p.words, ...p.art])
        assert.ok([o.x, o.y, o.w, o.h].every(Number.isInteger) && o.w > 0 && o.h > 0, `${at}: not whole ${JSON.stringify(o)}`);
    const v = space.isText ? 0 : 1;
    p.words.forEach((w, i) => {
        const what = `${at}: "${w.text}" ${JSON.stringify(w)} in ${p.x},${p.y},${p.w},${p.h}`;
        assert.ok(w.x > p.x && w.x + w.w < p.x + p.w && w.y >= p.y + v && w.y + w.h <= p.y + p.h - v, `${what}: edge`);
        for (const o of p.words.slice(i + 1)) assert.ok(isApart(w, o, v) || (w.y === o.y && isApart(w, o, 1)), `${what}: words`);
        for (const art of p.art) assert.ok(isApart(w, art, v), `${what}: art ${JSON.stringify(art)}`);
        if (!w.isSide) assert.ok(w.w >= (space.isText ? w.text.length : wide(w.text, w.size, w.isBold)), `${what}: cut`);
        else assert.ok(w.h >= wide(w.text, w.size, w.isBold), `${what}: cut`);
    });
    p.art.forEach((a, i) => {
        assert.ok(a.x === p.x && a.w === p.w && a.y >= p.y && a.y + a.h <= p.y + p.h, `${at}: art edge to edge`);
        for (const b of p.art.slice(i + 1)) assert.ok(isApart(a, b, 0), `${at}: art over art`);
    });
}

function checkFills(places, area, at) {
    assert.strictEqual(sum(places.map((p) => p.w * p.h)), area.w * area.h, `${at}: area`);
    places.forEach((p, i) => {
        assert.ok(p.x >= area.x && p.y >= area.y && p.x + p.w <= area.x + area.w && p.y + p.h <= area.y + area.h, `${at}: outside`);
        for (const q of places.slice(i + 1)) assert.ok(isApart(p, q, 0), `${at}: overlap`);
    });
}

// Gives the places in the order of the blocks; many are placed by their work.
function checkChip(blocks, space, at) {
    const made = chipOf(blocks, space);
    assert.strictEqual(made.length, blocks.length, at);
    const places = blocks.map((b) => made.find((p) => p.key === b.key));
    if (blocks[0]?.key === "main") assert.strictEqual(made[0].key, "main", at);
    if (!blocks.length) return places;
    checkFills(places, { x: 0, y: 0, w: space.w, h: space.h }, at);
    for (const p of places) {
        if (p.key !== "main" && places.length > 1) assert.ok(p.w >= space.minW && p.h >= space.minH, `${at}: ${p.w}x${p.h} too small`);
        checkInside(p, space, at);
    }
    return places;
}

const spaces = (r) => [WEB, cellsSpace(36, r.int(12, 40)), cellsSpace(52, r.int(12, 50)), cellsSpace(72, r.int(12, 60))];

function partsOfRow(r) {
    const kinds = ["cells", "rails", "lines", "frames", "cells", "lines"];
    return ["Tools", "Context", "Files", "Skills", "Errors", "Checks"].map((name, i) => ({
        key: name, name, value: r.pick(["none", "24 calls", "118k tokens", "unknown", "2 of 2 passed, 14 results unknown"]),
        kind: kinds[i], isBad: name === "Errors", isEmpty: r.pick([true, false]),
    }));
}

// A box tree as flame.js gives it with width 400: widths are spread, a merged box stays without w.
function boxOf(r, w, depth, kind = "agent", v = value(r)) {
    const box = { key: `b${r.int(1, 1e9)}`, label: r.pick([...NAMES, ...TOOLS]), kind, value: v, about: r.pick([true, false]),
        missing: r.pick([true, false]), state: v === null ? "unknown" : v ? "known" : "none",
        art: r.pick(["rails", "cells", "lines", "frames"]), w, children: [], tools: r.pick([[], [{}]]) };
    const n = depth > 0 ? r.int(0, Math.min(4, Math.floor(w / 12))) : 0;
    if (n) {
        const values = Array.from({ length: n }, () => value(r));
        const kinds = values.map((_, i) => r.pick(i === n - 1 ? ["agent", "model", "small"] : ["agent", "model"]));
        box.children = spread(values, w, 12).map((cw, i) => boxOf(r, cw, kinds[i] === "small" ? 0 : depth - 1, kinds[i], values[i]));
        const last = box.children[n - 1];
        if (last.kind === "small")
            last.children = [{ key: `${last.key}/merged`, label: "merged", children: [] }];
    }
    return box;
}

function checkFlame(root, at) {
    const places = flameOf(root, WEB);
    const byKey = new Map(places.map((p) => [p.key, p]));
    // Children start where the parent ends and fill its width; their heights may differ.
    const widths = (box) => {
        const p = byKey.get(box.key);
        const kids = box.kind === "small" ? [] : box.children;
        let x = p.x;
        for (const c of kids) {
            const q = byKey.get(c.key);
            assert.deepStrictEqual([q.x, q.y], [x, p.y + p.h], `${at}: side by side`);
            x += q.w;
            widths(c);
        }
        if (kids.length) assert.strictEqual(x, p.x + p.w, `${at}: fills the parent`);
    };
    widths(root);
    let count = 0;
    const each = (box) => {
        count++;
        const p = byKey.get(box.key);
        assert.ok(p.w >= 12, `${at}: narrow`);
        checkInside(p, WEB, at);
        if (box.kind === "small") {
            assert.deepStrictEqual(p.words, [], `${at}: no words in a small box`);
            assert.ok(p.art.every((a) => a.y === p.y), `${at}: art from the top of a small box`);
        }
        const kids = box.kind === "small" ? [] : box.children;
        if (!kids.length) assert.strictEqual(p.y + p.h, 400, `${at}: reaches the bottom`);
        kids.forEach(each);
    };
    each(root);
    assert.strictEqual(places.length, count, `${at}: what a small box holds is not drawn`);
    return places;
}

test("spread shares a whole total with a smallest size", () => {
    assert.deepStrictEqual(spread([1, 1, 1], 10, 1), [4, 3, 3]);
    assert.deepStrictEqual(spread([0, 0], 5, 1), [3, 2]);
    assert.deepStrictEqual(spread([null, 100], 100, 12), [12, 88]);
    assert.deepStrictEqual(spread([1, 2, 97], 40, 10), [10, 10, 20]);
    assert.deepStrictEqual(spread([], 40, 10), []);
    assert.throws(() => spread([1, 1, 1], 29, 10));
    const r = random(1);
    for (let i = 0; i < 2000; i++) {
        const values = Array.from({ length: r.int(1, 40) }, () => value(r));
        const min = r.int(1, 20), total = min * values.length + r.int(0, 500);
        const out = spread(values, total, min);
        assert.strictEqual(sum(out), total);
        assert.ok(out.every((v) => Number.isInteger(v) && v >= min), `${values} ${total} ${min} -> ${out}`);
    }
});

test("width of text", () => {
    assert.strictEqual(wide("Explore 3", 12, true), 64);
    assert.strictEqual(wide("m.×", 10, false), 23);
});

test("how many blocks fit beside main", () => {
    assert.strictEqual(most(WEB), 16); // half of the 32 smallest blocks that fit beside main
    assert.deepStrictEqual(cellsSpace(52, 20), { w: 50, h: 18, minW: 10, minH: 4, isText: true });
    const r = random(2);
    assert.throws(() => chipOf(blocksOf(r, 17), WEB));
    assert.deepStrictEqual([cellsSpace(36, 20), cellsSpace(100, 40), cellsSpace(22, 10)].map(most), [8, 27, 2]); // up to 8 wherever they fit
});

test("one block fills the chip, and none gives nothing", () => {
    const r = random(3);
    assert.deepStrictEqual(chipOf([], WEB), []);
    const [p] = checkChip(blocksOf(r, 0), WEB, "one");
    assert.deepStrictEqual([p.x, p.y, p.w, p.h], [0, 0, 400, 400]);
});

const session = () => {
    const agent = (key, label, ...parts) => ({ key, label, state: "known", value: sum(parts.map((p) => p[2])) * MIN,
        parts: parts.map(([l, art, m]) => ({ key: l, label: l, art, value: m * MIN })) });
    return [agent("main", "main", ["model", "rails", 41], ["Bash", "cells", 14], ["Edit", "frames", 7]),
        ...[1, 2, 3, 4, 5, 6].map((i) => agent(`agent-${i}`, `Explore ${i}`, ["model", "rails", 6], ["Read", "lines", 2])),
        agent("agent-7", "tester", ["Bash", "cells", 14], ["model", "rails", 10])];
};

test("the sketch's 8 agents", () => {
    const places = checkChip(session(), WEB, "sketch");
    const [main] = places, tester = places.at(-1);
    assert.deepStrictEqual([main.x, main.w, main.h], [0, 185, 400]);
    assert.deepStrictEqual([tester.x, tester.y, tester.w], [185, 267, 215]);
    assert.deepStrictEqual(main.words.map((w) => w.text), ["main", "model 41 min", "Bash 14 min", "Edit 7 min"]);
    assert.deepStrictEqual(main.art.map((a) => a.kind), ["rails", "cells", "frames"]);
    assert.strictEqual(main.art[0].y, 66);
    for (const p of places.slice(1, 7)) assert.deepStrictEqual([p.w >= 107, p.h, p.words.length, p.words[0].isSide, p.art.length], [true, 89, 1, false, 2]);
});

test("too many kinds of work are joined", () => {
    const parts = TOOLS.concat(TOOLS).map((t, i) => ({ key: `${t}${i}`, label: t, art: "lines", value: (20 - i) * MIN }));
    const blocks = [{ key: "main", label: "main", state: "known", value: 1, parts }];
    const [p] = chipOf(blocks, { ...WEB, h: 200 });
    checkInside(p, WEB, "more");
    assert.match(p.words.at(-1).text, /^\d+ more .+ min$/);
    assert.strictEqual(p.art.at(-1).kind, "cells");
});

test("no work and unknown say so and have no art", () => {
    for (const [state, word] of [["none", "no work"], ["unknown", "unknown"]]) {
        const [p] = chipOf([{ key: "main", label: "main", state, value: null, parts: [] }], WEB);
        assert.deepStrictEqual([p.words.map((w) => w.text), p.art], [["main", word], []]);
    }
});

test("the six parts of one agent", () => {
    const r = random(4);
    for (let i = 0; i < 300; i++) for (const space of spaces(r)) {
        const parts = partsOfRow(r), places = partsChip(parts, space);
        assert.deepStrictEqual(places.map((p) => p.key), parts.map((p) => p.key));
        checkFills(places, { x: 0, y: 0, w: space.w, h: space.h }, "parts");
        places.forEach((p, j) => {
            checkInside(p, space, `parts ${space.w}x${space.h}`);
            assert.strictEqual(p.art.length, parts[j].isEmpty ? 0 : 1);
        });
    }
    const places = partsChip(partsOfRow(r).map((p) => ({ ...p, value: "2 failed", isEmpty: false })), WEB);
    assert.deepStrictEqual(places.map((p) => [p.x, p.y]), [[0, 0], [200, 0], [0, 134], [200, 134], [0, 267], [200, 267]]);
    assert.deepStrictEqual(places[4].words.map((w) => w.tone), ["name", "bad"]);
    assert.strictEqual(places[0].art[0].y, 60);
});

test("flame: rows, heights and labels", () => {
    const box = (key, label, w, children = [], more = {}) => ({ key, label, kind: "agent", value: 60 * MIN, state: "known", art: "cells", w, children, ...more });
    const root = box("all", "All agents", 400, [box("main", "main", 386, [box("main/Bash", "Bash", 372), box("main/Edit", "Edit", 14)]), box("agent-1", "tester", 14)], { tools: [{}] });
    const places = checkFlame(root, "rows");
    assert.deepStrictEqual(places.map((p) => [p.key, p.y, p.h]), [["all", 0, 48], ["main", 48, 112], ["main/Bash", 160, 240], ["main/Edit", 160, 240], ["agent-1", 48, 352]]);
    assert.deepStrictEqual(places[0].words.map((w) => w.text), ["All agents", "1 h 0 min"]);
    assert.deepStrictEqual(places[3].words.map((w) => [w.text, w.isSide]), [["Edit", true]]);
    assert.strictEqual(places[1].art[0].y, 104);
    const tokens = flameOf(box("all", "All agents", 400, [], { value: 118000, tools: [] }), WEB);
    assert.strictEqual(tokens[0].words[1].text, "118k");
});

test("flame: an agent without work says so", () => {
    const root = { key: "all", label: "All agents", value: 0, state: "none", w: 400, tools: [], children: [
        { key: "agent-1", label: "tester", kind: "agent", value: null, state: "unknown", art: "cells", w: 400, children: [] }] };
    const [all, one] = flameOf(root, WEB);
    assert.deepStrictEqual([all.words[1].text, one.words[1].text, one.art], ["no work", "unknown", []]);
});

test("random layouts: 3000 chips and flames", () => {
    const r = random(20261225);
    let deepest = 0;
    for (let i = 0; i < 1000; i++) {
        for (const space of [WEB, spaces(r)[r.int(1, 3)]]) {
            const others = r.pick([0, 1, 7, most(space), r.int(0, most(space))]);
            const blocks = blocksOf(r, Math.min(others, most(space)), r.pick([true, true, false]));
            checkChip(blocks, space, `chip ${i}: ${blocks.length} on ${space.w}x${space.h}`);
        }
        const root = boxOf(r, 400, r.int(0, 5), "all");
        deepest = Math.max(deepest, new Set(checkFlame(root, `flame ${i}`).map((p) => p.y)).size);
    }
    assert.strictEqual(deepest, 6, "five levels under the root were drawn");
});

test("small names are 12 high", () => {
    const [, p] = chipOf([{ key: "main", label: "main", state: "none", parts: [] }, { key: "agent-1", label: "a", state: "none", parts: [] }], { ...WEB, h: 100 });
    assert.strictEqual(p.words[0].h, 12);
});

test("1, 8 and 60 agents with long names", () => {
    const r = random(5);
    for (const count of [1, 8, 60]) for (const space of spaces(r)) {
        // As agentsOf does it: at most `most` beside main, the rest in one block.
        const others = Math.min(count - 1, most(space));
        for (let i = 0; i < 20; i++) checkChip(blocksOf(r, others), space, `${count} agents`);
    }
});

test("the same input gives the same output, and the input stays", () => {
    const blocks = session(), before = JSON.stringify(blocks);
    assert.deepStrictEqual(chipOf(blocks, WEB), chipOf(blocks, WEB));
    assert.strictEqual(JSON.stringify(blocks), before);
});

test("in the page it is a plain script", () => {
    const page = vm.createContext({ metamorphWords: { spent: () => "1 min" } });
    for (const name of ["layout", "pattern"])
        vm.runInContext(fs.readFileSync(path.join(__dirname, `../dist/chip/${name}.js`), "utf8"), page);
    assert.strictEqual(vm.runInContext("metamorphLayout.chipOf([{ key: 'main', label: 'main', state: 'known', value: 1, parts: [] }], metamorphLayout.WEB).length", page), 1);
    assert.ok(vm.runInContext("metamorphPattern.linesOf({ x: 0, y: 0, w: 50, h: 50 }, 'cells').length", page) > 2);
});

test("main takes at most 60 percent", () => {
    const places = chipOf([{ key: "main", label: "main", state: "known", value: 1000 * MIN, parts: [] },
        { key: "agent-1", label: "tester", state: "known", value: MIN, parts: [] }], WEB);
    assert.deepStrictEqual(places.map((p) => p.w), [240, 160]);
});

test("no word goes below the bottom of its block", () => {
    const parts = ["Tools", "Errors"].map((name) => ({ key: name, name, value: "2 failed", short: "2", kind: "cells", isBad: true, isEmpty: false }));
    for (const rows of [3, 4, 5, 6, 8])
        for (const p of partsChip(parts.concat(parts, parts), cellsSpace(40, rows)))
            for (const w of p.words) assert.ok(w.y + w.h <= p.y + p.h, `${rows} rows: ${w.text} at ${w.y} in ${p.y}+${p.h}`);
});

test("the short value where the long one doesn't fit, else none", () => {
    const parts = (value, short) => ["a", "b", "c", "d", "e", "f"].map((key) => ({ key, name: key, value, short, kind: "cells", isBad: false, isEmpty: false }));
    const said = (value, short) => partsChip(parts(value, short), cellsSpace(36, 18))[0].words.map((w) => w.text);
    assert.deepStrictEqual(said("9 calls", "9"), ["a", "9 calls"]);
    assert.deepStrictEqual(said("planner, check, test and 2 more", "5 skills"), ["a", "5 skills"]);
    assert.deepStrictEqual(said("planner, check, test and 2 more", "a very long short form"), ["a"]);
});

test("a failure that has no room for its words turns the name red", () => {
    const parts = ["Tools", "Errors"].map((name) => ({ key: name, name, value: "2 calls failed", short: "2 failed", kind: "cells", isBad: name === "Errors", isEmpty: false }));
    const [tools, errors] = partsChip(parts, cellsSpace(20, 18));
    assert.deepStrictEqual([tools, errors].map((p) => p.words.map((w) => [w.text, w.tone])), [[["Tools", "name"]], [["Errors", "bad"]]]);
});

test("handed more blocks than fit where none fits, main alone is placed", () => {
    const blocks = ["main", "small"].map((key) => ({ key, label: key, state: "known", value: 1, parts: [] }));
    const none = cellsSpace(12, 5);
    assert.strictEqual(most(none), 0);
    assert.deepStrictEqual(chipOf(blocks, none).map((p) => [p.key, p.w, p.h]), [["main", 10, 3]]);
    assert.deepStrictEqual(chipOf(blocks.slice(1).concat(blocks.slice(1)), none), []);
});

test("a number alone is never a name; a group keeps its count", () => {
    const names = (label) => chipOf(["main", label].map((l, i) => ({ key: i ? "agent-1" : "main", label: l, state: "known", value: 1, parts: [] })), cellsSpace(22, 6))[1].words.map((w) => w.text);
    assert.deepStrictEqual(names("subagentdriven 2"), []);
    assert.deepStrictEqual(names("subagentdriven ×24"), ["×24"]);
    const narrow = { w: 12, h: 6, minW: 6, minH: 4, isText: true }; // too narrow for "small" on a row of its own
    assert.deepStrictEqual(chipOf(["main", "12 small"].map((label, i) => ({ key: i ? "small" : "main", label, state: "known", value: 1, parts: [] })), narrow)[1].words.map((w) => w.text), ["+12"]);
});

test("a tool with a lost call keeps its time, marked, where the long words don't fit", () => {
    const said = (width, parts) => chipOf([{ key: "main", label: "main", state: "known", value: 1, parts }], { ...WEB, w: width })[0].words.map((w) => w.text);
    const grep = [{ key: "Grep", label: "Grep", art: "lines", value: 2 * MIN, missing: true }];
    assert.deepStrictEqual(said(400, grep), ["main", "Grep at least 2 min"]);
    assert.deepStrictEqual(said(130, grep), ["main", "Grep 2 min+"]);
    const many = ["a", "b", "c"].map((label, i) => ({ key: label, label, art: "lines", value: (9 - i) * MIN, missing: label === "c" }));
    const [place] = chipOf([{ key: "main", label: "main", state: "known", value: 1, parts: many }], { ...WEB, h: 125 });
    assert.strictEqual(place.words.at(-1).text, "2 more at least 15 min");
});

test("a part has words only when there is room for its art too", () => {
    const parts = ["model", "Bash", "Read", "Edit", "Grep"].map((label, i) => ({ key: label, label, art: "cells", value: (i ? 1 : 500) * MIN }));
    for (let h = 121; h <= 400; h++) {
        const [place] = chipOf([{ key: "main", label: "main", state: "known", value: 1, parts }], { ...WEB, h });
        assert.ok(place.art.every((a) => a.h >= 9), `${h}: ${place.art.map((a) => a.h)}`);
        assert.strictEqual(place.words.length - 1, place.art.length, `${h}`);
    }
});

test("a long name takes as many rows as it needs, at a smaller size on the web", () => {
    const names = (label, space) => chipOf([{ key: "main", label, state: "known", value: 1, parts: [] }], space)[0].words.map((w) => [w.text, w.size]);
    assert.deepStrictEqual(names("general-purpose 3", { ...WEB, w: 64, h: 50 }), [["general-", 10], ["purpose 3", 10]]);
    assert.deepStrictEqual(names("general-purpose 3", cellsSpace(12, 6)), [["general-", 1], ["purpose", 1], ["3", 1]]);
    assert.deepStrictEqual(names("custom agent 1", cellsSpace(12, 6)), [["custom", 1], ["agent 1", 1]]);
    assert.deepStrictEqual(names("general-purpose ×6", { ...WEB, w: 69, h: 112 }), [["general-", 10], ["purpose", 10], ["×6", 10]]);
    assert.deepStrictEqual(names("general-purpose 3", cellsSpace(12, 4)), [], "two rows are not enough");
});

test("a guessed or running part says about where it fits, else its name alone, never a bare time", () => {
    const { agentsOf } = require("../dist/chip/flame.js");
    const { overview, flame } = require("../dist/chip/demo.json").snapshot;
    const guessed = { ...flame, agents: flame.agents.map((a) => ({ ...a, segments: a.segments && a.segments.map((s) => ({ ...s, end: "guessed" })) })) };
    const texts = (f, space) => chipOf(agentsOf(f, overview, { most: 4 }), space).flatMap((p) => p.words.map((w) => w.text));
    const timed = /^(\S+) (?:about )?\d.*(?:min|s|h)/;
    for (const space of [WEB, cellsSpace(60, 20), cellsSpace(36, 14)]) {
        const exact = texts(flame, space).filter((t) => timed.test(t));
        const said = texts(guessed, space).filter((t) => timed.test(t));
        assert.ok(exact.every((t) => !/about/.test(t)));
        assert.ok(said.every((t) => /about/.test(t)), said.join("|"));
        for (const t of exact)
            assert.ok(texts(guessed, space).some((x) => x.startsWith(timed.exec(t)[1])), t);
    }
    assert.ok(texts(guessed, WEB).some((t) => /^\S+ about \d/.test(t)));
});

test("a part with a lost call keeps its mark beside about, and joined parts say it too", () => {
    const block = (parts) => ({ key: "main", label: "main", state: "known", about: false, parts });
    const part = (label, o) => ({ label, art: "cells", value: 6 * MIN, missing: false, about: false, ...o });
    const texts = (parts, space) => chipOf([block(parts)], space)[0].words.map((w) => w.text);
    const seen = [];
    for (let columns = 8; columns <= 40; columns++)
        seen.splice(seen.length, 0, ...texts([part("AskUserQuestion", { about: true, missing: true })], cellsSpace(columns, 12)).filter((t) => /\d min/.test(t)));
    // Never a bare time: "+" says it too, and stays where "about" no longer fits.
    assert.ok(seen.every((t) => /about|at least|\+/.test(t)), seen.join("|"));
    assert.ok(seen.includes("AskUserQuestion 6 min+"), seen.join("|"));
    assert.ok(seen.includes("AskUserQuestion about 6 min+"), seen.join("|"));
    const parts = ["a", "b", "c", "d", "e", "f", "g", "h"].map((n) => part(n, { about: n === "h" }));
    assert.ok(texts(parts, cellsSpace(60, 14)).some((t) => /more about /.test(t)), texts(parts, cellsSpace(60, 14)).join("|"));
});

test("over 8 beside main, the smallest sizes leave room to share, and in a row more work is not narrower", () => {
    const r = random(20261229);
    for (let i = 0; i < 1500; i++) {
        const space = i % 2 ? WEB : cellsSpace(r.int(36, 130), r.int(14, 50));
        const slots = Math.floor((space.w - Math.floor(0.3 * space.w)) / space.minW) * Math.floor(space.h / space.minH);
        const others = r.int(1, most(space));
        const blocks = blocksOf(r, others);
        if (i % 3 === 0) blocks[0].value = 1000 * 90 * MIN; // main has nearly all the work
        const [main, ...places] = checkChip(blocks, space, `${i}`);
        if (others > 8)
            assert.ok((space.w - main.w) * space.h >= Math.min(2 * others, slots) * space.minW * space.minH, `${i}: ${others} in ${space.w - main.w}x${space.h}`);
        places.forEach((p, a) => places.forEach((q, b) => {
            if (p.y === q.y && blocks[a + 1].value > blocks[b + 1].value)
                assert.ok(p.w >= q.w - 1, `${i}: ${p.w} < ${q.w}`); // 1: whole numbers
        }));
    }
});
