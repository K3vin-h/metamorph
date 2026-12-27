"use strict";
const test = require("node:test");
const assert = require("node:assert");

const { linesOf } = require("../dist/chip/pattern.js");

const KINDS = ["rails", "cells", "lines", "frames"];
const SIZES = [9, 10, 12, 14, 17, 25, 38, 50, 64, 99, 133, 200, 400, 4000];

test("nothing is drawn below 9 by 9", () => {
    for (const kind of KINDS) {
        assert.deepStrictEqual(linesOf({ x: 0, y: 0, w: 8, h: 100 }, kind), []);
        assert.deepStrictEqual(linesOf({ x: 0, y: 0, w: 100, h: 8 }, kind), []);
    }
});

test("every kind fills every size, stays inside and is bounded", () => {
    for (const kind of KINDS) for (const w of SIZES) for (const h of SIZES) {
        const box = { x: 7, y: 11, w, h };
        const lines = linesOf(box, kind);
        const at = `${kind} ${w}x${h}`;
        assert.ok(lines.length > 2 && lines.length <= 3000, `${at}: ${lines.length} lines`);
        for (const [x1, y1, x2, y2, width] of lines) {
            assert.ok(width > 0 && [x1, x2].every((x) => x >= 7 - 1e-6 && x <= 7 + w + 1e-6), `${at}: x ${x1} ${x2}`);
            assert.ok([y1, y2].every((y) => y >= 11 - 1e-6 && y <= 11 + h + 1e-6), `${at}: y ${y1} ${y2}`);
        }
        for (const y of [11, 11 + h]) assert.ok(lines.some((l) => l.join() === [7, y, 7 + w, y, 1.4].join()), `${at}: edge`);
    }
});

test("the kinds differ and the same input gives the same lines", () => {
    const box = { x: 0, y: 0, w: 100, h: 100 };
    assert.strictEqual(new Set(KINDS.map((k) => JSON.stringify(linesOf(box, k)))).size, 4);
    for (const kind of KINDS) assert.deepStrictEqual(linesOf({ ...box }, kind), linesOf(box, kind));
});

test("the number of parts follows the size", () => {
    const count = (w, h, kind) => linesOf({ x: 0, y: 0, w, h }, kind).length;
    for (const kind of ["rails", "cells"]) assert.ok(count(200, 200, kind) > count(50, 200, kind), kind);
    assert.ok(count(100, 140, "lines") > count(100, 70, "lines"));
    assert.strictEqual(count(100, 100, "frames"), 5 * 4 + 2 + 2);
});
