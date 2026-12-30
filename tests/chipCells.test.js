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
    assert.match(screen, new RegExp(`\\n.8\\) ${answer.rows[7].label} `));
});

test("a lit block's art is drawn halfway to white, and nothing else of it changes", () => {
    const chip = at({}, { columns: 60, rows: 20 }).chip;
    const plain = chipCells(chip, { words: true });
    chip.places[0].isLit = true;
    const lit = chipCells(chip, { words: true });
    const { art } = chip.places[0];
    let changed = 0;
    for (const [y, row] of lit.entries()) {
        for (const [x, cell] of row.entries()) {
            if (cell.fg === plain[y][x].fg) continue;
            changed++;
            assert.ok(art.some((a) => x >= a.x && x < a.x + a.w && y >= a.y && y < a.y + a.h), `${x},${y} is art`);
            const half = (shift) => Math.round((((plain[y][x].fg >> shift) & 255) + 255) / 2);
            assert.strictEqual(cell.fg, (half(16) << 16) | (half(8) << 8) | half(0));
            assert.deepStrictEqual([cell.ch, cell.bg], [plain[y][x].ch, plain[y][x].bg]);
        }
    }
    assert.ok(changed > 20);
});
