"use strict";
// words.js, flame.js and layout.js together on the three sample sessions: at every size, what has a place has words, but for the
// small boxes of the flame graph.
const test = require("node:test");
const assert = require("node:assert");

const { agentsOf, totalsOf, findBox } = require("../dist/chip/flame.js");
const { partsOf, detailsOf } = require("../dist/chip/words.js");
const { spread, WEB, cellsSpace, most, chipOf, partsChip, flameOf } = require("../dist/chip/layout.js");

const SESSIONS = [["1 agent", require("./fixtures/flame-1.json")], ["8 agents", require("../dist/chip/demo.json")],
    ["60 agents", require("./fixtures/flame-60.json")]];
const PANES = [["36x18", cellsSpace(36, 18)], ["60x20", cellsSpace(60, 20)], ["100x24", cellsSpace(100, 24)], ["web", WEB]];

for (const [name, { snapshot: { overview, flame } }] of SESSIONS)
    for (const [size, space] of PANES) {
        test(`${name} on ${size}: every block has words, also in an opened one`, () => {
            const blank = [];
            const walk = (only) => {
                const blocks = agentsOf(flame, overview, { most: most(space), only });
                const places = chipOf(blocks, space);
                places.forEach((p, i) => { if (!p.words.length) blank.push(`${blocks[i].label} ${p.w}x${p.h}`); });
                for (const b of blocks)
                    if (b.agents.length > 1 && (!only || b.agents.length < only.length))
                        walk(b.agents);
            };
            walk(null);
            assert.deepStrictEqual(blank, []);
        });

        test(`${name} on ${size}: every part has its name and a value, and errors are red`, () => {
            const bad = [];
            for (const row of overview.agents) {
                const parts = partsOf(row);
                partsChip(parts, space).forEach((p, i) => {
                    if (p.words.length < 2)
                        bad.push(`${row.name} ${parts[i].key} "${parts[i].value}" in ${p.w}x${p.h}`);
                    else if (parts[i].isBad && p.words[1].tone !== "bad")
                        bad.push(`${row.name} ${parts[i].key} not red`);
                });
            }
            assert.deepStrictEqual(bad, []);
        });
    }

test("flame on 60 agents: small boxes have art and no words, the others keep their names", () => {
    const { overview, flame } = SESSIONS[2][1].snapshot;
    for (const measure of ["time", "tokens"]) {
        const root = totalsOf(flame, overview, measure, { width: WEB.w });
        const seen = [];
        for (const p of flameOf(root, WEB)) {
            const box = findBox(root, p.key);
            if (box.kind === "small") {
                seen.push(box.label);
                assert.deepStrictEqual(p.words, [], `${measure} ${p.key}`);
                assert.deepStrictEqual(p.art.map((a) => [a.y, a.h]), [[p.y, p.h]], `${measure} ${p.key}`);
            }
            else if (p.w >= 100)
                assert.strictEqual(p.words[0]?.text, box.label, `${measure} ${p.key}`);
        }
        assert.ok(seen.some((label) => /^\d+ small$/.test(label)), `${measure} has a small box`);
    }
});

test("no pane size makes the chip or the parts fail", () => {
    for (const [name, { snapshot: { overview, flame } }] of SESSIONS)
        for (let columns = 4; columns <= 40; columns++)
            for (let rows = 3; rows <= 12; rows++) {
                const space = cellsSpace(columns, rows);
                assert.doesNotThrow(() => {
                    chipOf(agentsOf(flame, overview, { most: most(space) }), space);
                    partsChip(partsOf(overview.agents[0]), space);
                }, `${name} ${columns}x${rows}`);
            }
});

test("a lost call is said on the made-up session that has one", () => {
    const { overview, flame, traces } = SESSIONS[0][1].snapshot;
    const box = totalsOf(flame, overview, "time");
    const say = (state) => detailsOf({ overview, flame, box, trace: traces[0], most: 32 },
        { agent: null, part: "", step: 0, measure: "time", only: "", at: 0, ...state });
    const lost = overview.agents[0].tools.filter((t) => t.missing).map((t) => t.tool);
    assert.deepStrictEqual(lost, ["Bash"]);
    assert.match(say({ view: "agents", agent: "main", part: "Tools" }).rows.find((r) => r.key === "Bash").end, /some time unknown$/);
    assert.match(say({ view: "flame", part: "main/Bash" }).nums[0].value, /some time unknown$/);
});

test("long skill names leave a short value, not none", () => {
    const row = { ...SESSIONS[1][1].snapshot.overview.agents[0], skills: ["subagent-driven-development", "verification-before-completion", "test-driven-development"].map((skill) => ({ skill })) };
    for (const [size, space] of PANES)
        assert.deepStrictEqual(partsChip(partsOf(row), space)[3].words.map((w) => w.text), ["Skills", "3 skills"], size);
});

for (const [name, { snapshot: { overview, flame } }] of SESSIONS)
    for (const measure of ["time", "tokens"])
        test(`${name}, flame of ${measure}: every box but the small ones has words`, () => {
            const root = totalsOf(flame, overview, measure, { width: WEB.w });
            const places = flameOf(root, WEB);
            assert.deepStrictEqual(places.filter((p) => !p.words.length && findBox(root, p.key).kind !== "small").map((p) => `${p.key} ${p.w}x${p.h}`), []);
        });

test("every art on the web has its least size", () => {
    for (const [name, { snapshot: { overview, flame } }] of SESSIONS) {
        const places = [...chipOf(agentsOf(flame, overview, { most: most(WEB) }), WEB),
            ...overview.agents.flatMap((row) => partsChip(partsOf(row), WEB)),
            ...["time", "tokens"].flatMap((m) => flameOf(totalsOf(flame, overview, m, { width: WEB.w }), WEB))];
        for (const p of places)
            assert.ok(p.art.every((a) => a.h >= 9 && a.w >= 9), `${name} ${p.key}: ${p.art.map((a) => `${a.w}x${a.h}`)}`);
    }
});

// A session like a real one, its agents in the order they started: [name, minutes of work]. One type of agent runs 22
// times and has the most work, one other agent is long, main is long and many are short.
function busy() {
    const custom = Array.from({ length: 22 }, (_, i) => [`custom agent ${i + 1}`, 129 / 22 + (i % 2 ? 1 : -1)]);
    const agents = [["main", 80], ["git-manager 1", 0.5], ["code-reviewer 2", 9], ["react-reviewer 1", 4.6], ["typescript-reviewer 1", 4.3],
        ["general-purpose 4", 40], ["general-purpose 5", 16], ["git-manager 2", 0.3], ["security-reviewer 2", 9.7], ["code-reviewer 3", 7.3],
        ["database-reviewer 1", 6.8], ["git-manager 3", 0.4], ["git-manager 4", 0.4], ["git-manager 5", 0.1], ["git-manager 6", 0.2],
        ["git-manager 7", 0.3], ...custom, ["code-reviewer 1", 3.5], ["general-purpose 1", 0.6], ["general-purpose 2", 1.3],
        ["general-purpose 3", 3.5], ["security-reviewer 1", 11], ["react-reviewer 2", 5.7], ["security-reviewer 3", 8.6],
        ["typescript-reviewer 2", 2.9], ["database-reviewer 2", 7.4], ["code-reviewer 4", 7.9], ["code-reviewer 5", 5.6],
        ["typescript-reviewer 3", 4.8], ["security-reviewer 4", 5.4]];
    const id = (i) => (i ? `agent-${i}` : "main");
    return {
        overview: { agents: agents.map(([name], i) => ({ id: id(i), name, time: {}, status: "done", start: i, tools: [], errors: [] })) },
        flame: { agents: agents.map(([, m], i) => ({ id: id(i), segments: [{ doing: "model", own: Math.round(m * 60000), ms: Math.round(m * 60000), start: 0 }] })) },
    };
}

// What a block should get: its share of the room beside main by work time, and never under the smallest size.
test("a busy session: every block beside main is close to the size its work asks for, the most work first", () => {
    const { flame, overview } = busy();
    for (const [size, space, least] of [["web", WEB, 0.8], ["100x40", cellsSpace(100, 40), 0.7], ["72x30", cellsSpace(72, 30), 0.6]]) {
        const blocks = agentsOf(flame, overview, { most: most(space) }).slice(1).sort((a, b) => b.value - a.value);
        const places = chipOf(agentsOf(flame, overview, { most: most(space) }), space).slice(1);
        const area = places.map((p) => p.w * p.h);
        const fair = spread(blocks.map((b) => b.value), area.reduce((a, b) => a + b), space.minW * space.minH);
        // The keyboard walks the places in this order, so it is also the order on the chip.
        assert.deepStrictEqual(places.map((p) => p.key), blocks.map((b) => b.key), size);
        assert.ok(places.every((p, i) => !i || p.y > places[i - 1].y || (p.y === places[i - 1].y && p.x > places[i - 1].x)), size);
        assert.deepStrictEqual(blocks.flatMap((b, i) => area[i] < least * fair[i] ? [`${b.label} ${area[i]} of ${fair[i]}`] : []), [], size);
        assert.strictEqual(blocks[0].label, "custom agent ×22");
        assert.ok(space !== WEB || area[0] > 1.8 * area[1], "twice the work shows");
    }
});

test("while agents work on, the rows of the chip seldom change", () => {
    let changes = 0, updates = 0;
    for (let start = 0; start < 20; start++) {
        let before = 0;
        for (let t = 0; t < 100; t++) {
            const work = Array.from({ length: 12 }, (_, i) => 60000 + (i * 7919 + start * 104729) % 120000 + t * 2000);
            const blocks = [600000, ...work].map((value, i) => ({ key: i ? `agent-${i}` : "main", label: i ? `coder ${i}` : "main", value, parts: [] }));
            const rows = new Set(chipOf(blocks, WEB).slice(1).map((p) => p.y)).size;
            changes += before && rows !== before ? 1 : 0;
            before = rows;
            updates++;
        }
    }
    assert.ok(changes < updates / 50, `${changes} of ${updates}`);
});

test("the short line of checks that all have no result fits the narrowest chips", () => {
    const parts = partsOf({ ...require("../dist/chip/demo.json").snapshot.overview.agents[0],
        checks: Array(450).fill({ ok: null }) });
    for (const space of [cellsSpace(36, 10), cellsSpace(36, 18), cellsSpace(48, 14)])
        assert.match(partsChip(parts, space)[5].words.map((w) => w.text).join(" | "), /^Checks \| 450 (results )?unknown$/, `${space.w}x${space.h}`);
});
