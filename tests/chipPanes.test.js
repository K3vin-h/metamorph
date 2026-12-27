"use strict";
// words.js, flame.js and layout.js together on the three sample sessions: at every size, what has a place has words, but for the
// small boxes of the flame graph.
const test = require("node:test");
const assert = require("node:assert");

const { agentsOf, totalsOf, findBox } = require("../dist/chip/flame.js");
const { partsOf, detailsOf } = require("../dist/chip/words.js");
const { WEB, cellsSpace, most, chipOf, partsChip, flameOf } = require("../dist/chip/layout.js");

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
