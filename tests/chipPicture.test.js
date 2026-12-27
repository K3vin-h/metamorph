"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { answerOf, BASE } = require("../dist/chip/scene.js");
const { png, paint, PALETTE } = require("../dist/chip/picture.js");

const made = require("../dist/chip/demo.json");
const demo = { ...made.snapshot, names: { agents: new Set(made.names.agents), skills: new Set(made.names.skills) } };
const chip = (state, size = { columns: 60, rows: 30 }) => answerOf(demo, { ...BASE, ...state }, size).chip;

test("a picture of the asked size, with no text in it", () => {
    const data = png(chip({}), { width: 480, height: 480 });
    assert.strictEqual(data.subarray(1, 4).toString(), "PNG");
    assert.strictEqual(data.readUInt32BE(16), 480);
    assert.strictEqual(data.readUInt32BE(20), 480);
    assert.ok(!data.includes(Buffer.from("tEXt")) && !data.includes(Buffer.from("main")));
    assert.ok(PALETTE.length <= 256);
});

test("the cells of every word stay empty of art", () => {
    for (const state of [{}, { agent: "main" }]) {
        const drawn = chip(state);
        const px = paint(drawn, 480, 480);
        const cw = 480 / drawn.columns;
        const ch = 480 / drawn.rows;
        for (const w of drawn.words) {
            // Inside the cells, a pixel off every edge.
            for (let y = Math.ceil(w.row * ch) + 2; y < Math.floor((w.row + 1) * ch) - 1; y++)
                for (let x = Math.ceil(w.col * cw) + 2; x < Math.floor((w.col + w.text.length) * cw) - 1; x++)
                    assert.strictEqual(px[y * 480 + x], 0, `${w.text} at ${x},${y}`);
        }
    }
});

test("colour comes from the place: the four corners differ", () => {
    const px = paint(chip({}), 480, 480);
    const rgb = (x, y) => PALETTE[px[y * 480 + x]];
    const [tl, tr, br, bl] = [rgb(2, 2), rgb(477, 2), rgb(477, 477), rgb(2, 477)];
    assert.ok(tl[0] > 200 && tl[1] > 100, `orange ${tl}`);
    assert.ok(tr[2] > 200 && tr[0] < 80, `blue ${tr}`);
    assert.ok(br[2] > 180 && br[1] < 90, `violet ${br}`);
    assert.ok(bl[0] > 200 && bl[1] < 90, `pink ${bl}`);
});

test("a chosen part is outlined in white and the rest dims", () => {
    const count = (px) => px.filter((i) => String(PALETTE[i]) === "255,255,255").length;
    assert.strictEqual(count(paint(chip({ agent: "main" }), 480, 480)), 0);
    assert.ok(count(paint(chip({ agent: "main", part: "Tools" }), 480, 480)) > 200);
});

test("a lit block's art is lighter in the picture", () => {
    const drawn = chip({});
    const light = () => [...paint(drawn, 480, 480)].reduce((n, i) => n + PALETTE[i][0] + PALETTE[i][1] + PALETTE[i][2], 0);
    const before = light();
    drawn.places[0].isLit = true;
    assert.ok(light() > before * 1.05);
    assert.ok(PALETTE.length <= 256);
});
