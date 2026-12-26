"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { answerOf, BASE } = require("../dist/chip/scene.js");
const { chipCells, packed, ansi } = require("../dist/chip/cells.js");
const { screenOf, chipSize } = require("../dist/chip/flameCells.js");

const made = require("../dist/chip/demo.json");
const demo = { ...made.snapshot, names: { agents: new Set(made.names.agents), skills: new Set(made.names.skills) } };
const at = (state, size) => answerOf(demo, { ...BASE, ...state }, size);
const text = (grid) => grid.map((row) => row.map((c) => c.ch).join(""));

test("the chip in characters has a frame, textures and words in their own cells", () => {
    const answer = at({}, { columns: 60, rows: 20 });
    const lines = text(chipCells(answer.chip, { words: true }));
    assert.strictEqual(lines.length, 20);
    assert.ok(lines.every((l) => [...l].length === 60));
    assert.match(lines[0], /^┏━+┓$/);
    assert.match(lines.join("\n"), /main/);
    assert.match(lines.join("\n"), /[║▚┄╬]/);
    for (const word of answer.chip.words)
        assert.strictEqual([...lines[word.row]].slice(word.col, word.col + word.text.length).join(""), word.text);
    const bare = text(chipCells(answer.chip));
    assert.doesNotMatch(bare.join(""), /[a-z]/);
});

test("a chosen part has a white outline", () => {
    const chosen = chipCells(at({ agent: "main", part: "Files" }, { columns: 60, rows: 20 }).chip);
    assert.ok(chosen.flat().some((c) => c.fg === 0xffffff));
    const none = chipCells(at({ agent: "main" }, { columns: 60, rows: 20 }).chip);
    assert.ok(!none.flat().some((c) => c.fg === 0xffffff));
});

test("packed cells are twelve bytes a cell, and ansi without colour is the characters", () => {
    const grid = chipCells(at({}, { columns: 40, rows: 10 }).chip);
    assert.strictEqual(Buffer.from(packed(grid), "base64").length, 40 * 10 * 12);
    assert.strictEqual(ansi(grid, { color: "none" }), text(grid).join("\n"));
});

test("every view fits its screen at three sizes, with keys only when asked", () => {
    for (const [columns, rows] of [[60, 30], [100, 30], [120, 45], [36, 12]]) {
        for (const view of ["agents", "flame", "timeline", "steps"]) {
            const answer = at({ view }, chipSize(columns, rows));
            const screen = text(screenOf(answer, { columns, rows }));
            assert.ok(screen.length <= rows, `${view} ${columns}x${rows}: ${screen.length}`);
            assert.ok(screen.every((l) => [...l].length <= columns));
            if (rows >= 30)
                assert.ok(screen.join("\n").includes(answer.title), `${view} title`);
            assert.doesNotMatch(screen.join("\n"), /undefined|NaN|agent-\d/);
            assert.doesNotMatch(screen.join("\n"), /q quit/);
            assert.match(text(screenOf(answer, { columns, rows, keys: true })).join("\n"), /q quit/);
        }
    }
});

test("the last row of a page is on screen at 60x30", () => {
    const answer = at({ view: "steps" }, chipSize(60, 30));
    const screen = text(screenOf(answer, { columns: 60, rows: 30 })).join("\n");
    assert.match(screen, new RegExp(`\\n.8 ${answer.rows[7].label} `));
});
