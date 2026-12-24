"use strict";
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const zlib = require("zlib");
const { cpuTimed } = require("./_setup.js");

const { png } = require(path.join(__dirname, "..", "dist", "chip", "picture.js"));
const { sceneOf } = require(path.join(__dirname, "..", "dist", "chip", "scene.js"));
const overview = require("./fixtures/overview.json");
const { SAMPLES } = require("./_overviewSamples.js");

// The block places of docs/contracts.md. A hand-made Scene stands in for scene.js.
const AT = {
    goal: [0, 0, 63, 16], context: [0, 19, 31, 46], skills: [66, 0, 34, 30], tools: [34, 19, 29, 46],
    files: [66, 33, 34, 32], errors: [0, 68, 39, 32], result: [42, 68, 58, 32],
};

const mark = (x, y, w, h, tone = "line", broken = false) => ({ x, y, w, h, tone, broken });

// Real scenes of made-up agents.
const times = (n, make) => Array.from({ length: n }, (_, i) => make(i));
function scene({ steps, tokens, skills, tools, files: [files, edited], errors, checks }) {
    const agent = {
        id: "a1", access: "open", status: "finished", goal: "g", steps, context: { totalTokens: tokens },
        skills: times(skills, (i) => `skill-${i}`),
        tools: tools.map(([calls, failed], i) => ({ name: `tool-${i}`, calls, errors: failed, denials: 0 })),
        files: times(files, (i) => ({ path: `f${i}`, action: i < edited ? "edited" : "read" })),
        errors: times(errors, (n) => ({ n })),
        checks: checks.map((ok, n) => ({ n, ok })),
    };
    return sceneOf({ agents: [agent] }, "a1");
}

const SCENES = {
    busy: scene({ steps: 140, tokens: 420000, skills: 7, tools: [[18, 1], [14, 0], [11, 2], [7, 0], [6, 0], [4, 1]],
        files: [48, 17], errors: 4, checks: [false, true, false, true, true, true, true, true] }),
    quiet: scene({ steps: 3, tokens: 24000, skills: 0, tools: [[2, 0], [1, 0]], files: [2, 0], errors: 0, checks: [] }),
    failing: scene({ steps: 26, tokens: 190000, skills: 1, tools: [[14, 9], [6, 4], [3, 0]], files: [5, 2],
        errors: 13, checks: [false, false, true, false, false] }),
    full: scene({ steps: 900, tokens: 900000, skills: 60, tools: [[900, 30]], files: [900, 300], errors: 90,
        checks: times(90, (i) => i % 3 > 0) }),
};

// A scene with one block that holds these marks; the others are empty.
const only = (id, marks, number = marks.length) => ({
    blocks: Object.entries(AT).map(([other, at]) => ({ id: other, at, number: other === id ? number : 0, marks: other === id ? marks : [] })),
});

// Its own CRC, bit by bit.
function crc(bytes) {
    let c = 0xffffffff;
    for (const byte of bytes) {
        c ^= byte;
        for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ 0xffffffff) >>> 0;
}

function decode(buffer) {
    assert.deepEqual([...buffer.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const chunks = {};
    for (let at = 8; at < buffer.length; ) {
        const length = buffer.readUInt32BE(at);
        const body = buffer.subarray(at + 4, at + 8 + length);
        assert.equal(buffer.readUInt32BE(at + 8 + length), crc(body), "bad CRC");
        chunks[body.toString("latin1", 0, 4)] = body.subarray(4);
        at += 12 + length;
    }
    const { IHDR, PLTE, tRNS, IDAT, IEND } = chunks;
    assert.ok(IHDR && PLTE && IDAT && IEND);
    const width = IHDR.readUInt32BE(0);
    const height = IHDR.readUInt32BE(4);
    assert.deepEqual([IHDR[8], IHDR[9]], [8, 3]);
    const raw = zlib.inflateSync(IDAT);
    assert.equal(raw.length, (width + 1) * height);
    assert.ok(raw.every((v) => v < PLTE.length / 3), "pixel outside the palette");
    // "clear", or "r,g,b".
    const names = Array.from({ length: PLTE.length / 3 }, (_, i) =>
        (tRNS && i < tRNS.length && tRNS[i] === 0 ? "clear" : `${PLTE[3 * i]},${PLTE[3 * i + 1]},${PLTE[3 * i + 2]}`));
    const colour = (x, y) => names[raw[y * (width + 1) + 1 + x]];
    return { width, height, colour, raw };
}

const draw = (scene, size = 1000, selected) => decode(png(scene, { width: size, height: size, selected }));
const WHITE = "255,255,255";
const BLACK = "0,0,0";

// The pixels where two pictures of the same size differ, as [x0, y0, x1, y1].
function changed(a, b) {
    let box = null;
    for (let y = 0; y < a.height; y++)
        for (let x = 0; x < a.width; x++)
            if (a.colour(x, y) !== b.colour(x, y))
                box = box ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)] : [x, y, x, y];
    return box;
}

// Where a block lies: the box of its white outline when it is selected.
function outline(id, size) {
    const picture = draw(only(id, []), size, id);
    let box = [size, size, 0, 0];
    for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++)
            if (picture.colour(x, y) === WHITE) box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
    return box;
}

const inside = (box, outer) => box[0] >= outer[0] && box[1] >= outer[1] && box[2] <= outer[2] && box[3] <= outer[3];

// Lit pieces along a line of pixels; a change of shade starts a new one.
function runs(from, to, colourAt) {
    let count = 0;
    let last = BLACK;
    for (let i = from; i <= to; i++) {
        const now = colourAt(i);
        if (now !== BLACK && now !== last) count++;
        last = now;
    }
    return count;
}

test("a valid, small PNG of the asked size from 200 to 1,600 pixels", () => {
    for (const size of [200, 400, 1000, 1600]) {
        const buffer = png(SCENES.busy, { width: size, height: size, selected: "tools" });
        assert.ok(buffer.length < 2 * 1024 * 1024, `${buffer.length} bytes at ${size}`);
        const { width, height } = decode(buffer);
        assert.deepEqual([width, height], [size, size]);
    }
});

test("1,000 by 1,000 takes under 300 ms of processor time", () => {
    cpuTimed(300, () => png(SCENES.busy, { width: 1000, height: 1000, selected: "tools" }), "png");
});

test("pure black die, clear corners and a frame of orange, blue, violet and pink", () => {
    const picture = draw(only("goal", []));
    assert.equal(picture.colour(0, 0), "clear");
    assert.equal(picture.colour(999, 999), "clear");
    assert.equal(picture.colour(500, 660), BLACK);
    const rgb = (x, y) => picture.colour(x, y).split(",").map(Number);
    const near = (got, want) => got.every((v, k) => Math.abs(v - want[k]) < 30);
    // The colours turn around the centre; each is at its strongest off the middle of a side.
    const found = [];
    for (let i = 20; i < 980; i += 5) found.push(rgb(i, 10), rgb(989, i), rgb(i, 989), rgb(10, i));
    for (const want of [[255, 146, 43], [51, 154, 240], [132, 94, 247], [240, 101, 149]])
        assert.ok(found.some((got) => near(got, want)), `no ${want}`);
});

test("inside the frame everything belongs to a block: no decoration, no gradient, no white", () => {
    const picture = draw(SCENES.busy);
    const boxes = Object.keys(AT).map((id) => outline(id, 1000));
    for (let y = 70; y < 930; y++)
        for (let x = 70; x < 930; x++) {
            const colour = picture.colour(x, y);
            assert.notEqual(colour, WHITE);
            if (colour !== BLACK) assert.ok(boxes.some((box) => inside([x, y, x, y], box)), `${colour} at ${x},${y}`);
        }
    // Only the frame may use the gradient, so no hue turns up among the marks.
    const inner = new Set();
    for (let y = 70; y < 930; y++) for (let x = 70; x < 930; x++) inner.add(picture.colour(x, y));
    assert.ok(inner.size <= 5, [...inner].join(" "));
});

test("only the selected block is outlined in white", () => {
    const plain = draw(SCENES.busy);
    for (let y = 0; y < 1000; y++) for (let x = 0; x < 1000; x++) assert.notEqual(plain.colour(x, y), WHITE);
    const tools = outline("tools", 1000);
    assert.ok(inside(changed(plain, draw(SCENES.busy, 1000, "tools")), tools));
    assert.ok(tools[0] > outline("context", 1000)[2], "outlines of neighbours meet");
    assert.equal(changed(plain, draw(SCENES.busy, 1000, "nothing")), null);
});

test("marks appear where the scene says, and a change stays in its block", () => {
    const empty = draw(only("files", []));
    const top = draw(only("files", [mark(0, 0, 100, 2)]));
    const low = draw(only("files", [mark(0, 90, 40, 2)]));
    const box = outline("files", 1000);
    for (const picture of [top, low]) assert.ok(inside(changed(empty, picture), box));
    const [a, b] = [changed(empty, top), changed(empty, low)];
    assert.ok(a[1] < box[1] + 80 && b[1] > box[3] - 60, "height");
    assert.ok(a[2] > box[2] - 20 && b[2] < (box[0] + box[2]) / 2, "width");
});

test("the same scene gives the same bytes", () => {
    const options = { width: 400, height: 400 };
    assert.deepEqual(png(SCENES.busy, options), png(structuredClone(SCENES.busy), options));
});

test("a mark is a hairline, however tall the scene makes it", () => {
    const empty = draw(only("context", []));
    const box = changed(empty, draw(only("context", [mark(0, 20, 100, 60)])));
    assert.ok(box[3] - box[1] < 10, `${box[3] - box[1] + 1} pixels`);
});

test("tones differ, and a broken mark has a gap even when it is tiny", () => {
    const tones = ["line", "bright", "failed"].map((tone) => draw(only("errors", [mark(0, 50, 100, 2, tone)])));
    const box = changed(tones[0], tones[1]);
    const seen = tones.map((picture) => picture.colour(box[0], box[1]));
    assert.equal(new Set(seen).size, 3, seen.join(" "));
    const [r, g, b] = seen[2].split(",").map(Number);
    assert.ok(r > 2 * g && r > 2 * b, "failed is red");

    for (const size of [200, 1000])
        for (const m of [mark(0, 50, 100, 2, "line", true), mark(50, 50, 0.1, 0.1, "line", true), mark(50, 10, 1, 80, "line", true)]) {
            const empty = draw(only("errors", []), size);
            const picture = draw(only("errors", [m]), size);
            const [x0, y0, x1, y1] = changed(empty, picture);
            const along = x1 - x0 >= y1 - y0;
            let pieces = 0;
            let lit = false;
            for (let i = along ? x0 : y0; i <= (along ? x1 : y1); i++) {
                const now = picture.colour(along ? i : x0, along ? y0 : i) !== BLACK;
                if (now && !lit) pieces++;
                lit = now;
            }
            assert.equal(pieces, 2, `${JSON.stringify(m)} at ${size}`);
        }
});

test("the 60 lines of a full scene can be counted at 400 and 1,000 pixels", () => {
    for (const size of [400, 1000])
        for (const id of ["context", "skills", "files", "errors", "result"]) {
            const { marks } = SCENES.full.blocks.find((block) => block.id === id);
            const box = outline(id, size);
            // Left of the middle gap of a broken line.
            const x = Math.round(box[0] + (box[2] - box[0]) / 4);
            const skip = size > 400 ? 9 : 5; // past the outline of the block
            const picture = draw(only(id, marks), size);
            assert.equal(runs(box[1] + skip, box[3] - skip, (y) => picture.colour(x, y)), marks.length, `${id} at ${size}`);
        }
});

test("GOAL ticks and a TOOLS column of a full scene can be counted at 400 pixels", () => {
    const marksOf = (id) => SCENES.full.blocks.find((block) => block.id === id).marks;
    const goal = outline("goal", 400);
    const ticks = draw(only("goal", marksOf("goal")), 400);
    const y = goal[3] - Math.round((goal[3] - goal[1]) * 0.3);
    assert.equal(runs(goal[0] + 5, goal[2] - 5, (x) => ticks.colour(x, y)), marksOf("goal").length);
    const tools = outline("tools", 400);
    const column = draw(only("tools", marksOf("tools")), 400);
    const x = Math.round(tools[0] + (tools[2] - tools[0]) / 9);
    assert.equal(runs(tools[1] + 5, tools[3] - 5, (at) => column.colour(x, at)), marksOf("tools").length);
});

test("every tone, its darker shade and the block outline stay well apart", () => {
    const seen = new Set();
    for (const tone of ["line", "bright", "failed"]) {
        const picture = draw(only("errors", [mark(0, 50, 100, 1, tone), mark(0, 50 + 100 / 60, 100, 1, tone)]), 400);
        const box = outline("errors", 400);
        for (let y = box[1] + 5; y < box[3] - 5; y++) seen.add(picture.colour(box[0] + 20, y));
        seen.add(picture.colour(box[0] + 3, box[1] + 30));
    }
    seen.delete(BLACK);
    const colours = [...seen].map((colour) => colour.split(",").map(Number));
    assert.equal(colours.length, 7, [...seen].join(" "));
    for (const [i, a] of colours.entries())
        for (const b of colours.slice(i + 1))
            assert.ok(Math.hypot(...a.map((v, k) => v - b[k])) > 40, `${a} and ${b}`);
});

test("the top of every block stays empty for its name and number", () => {
    for (const size of [400, 1000]) {
        const picture = draw(SCENES.full, size);
        for (const id of Object.keys(AT)) {
            const [x0, y0, x1] = outline(id, size);
            for (let y = y0 + 10; y < y0 + size * 0.055; y++)
                for (let x = x0 + 10; x < x1 - 10; x++) assert.equal(picture.colour(x, y), BLACK, `${id} at ${x},${y}`);
        }
    }
});

test("every agent of the sample overview is drawn", () => {
    for (const { id } of overview.agents) decode(png(sceneOf(overview, id), { width: 400, height: 400 }));
});

test("every agent of every sample is drawn within 2 MB", () => {
    for (const { name, make } of SAMPLES) {
        const sample = make();
        assert.ok(sample.agents.length, name);
        for (const { id } of sample.agents) {
            const scene = sceneOf(sample, id);
            assert.ok(scene, `${name}: no scene for ${id}`);
            const buffer = png(scene, { width: 200, height: 200, selected: "result" });
            assert.ok(buffer.length < 2 * 1024 * 1024, `${name}: ${buffer.length} bytes`);
            assert.equal(buffer.readUInt32BE(16), 200, name);
        }
    }
});

test("a closed agent looks unlike one that counts 0 and unlike an unknown one", () => {
    const closed = overview.agents.filter((a) => a.access !== "open");
    assert.ok(closed.length);
    const nothing = (number) => ({ blocks: only("tools", [], 0).blocks.map((b) => ({ ...b, number })) });
    for (const size of [200, 400, 1000]) {
        const shut = draw(sceneOf(overview, closed[0].id), size);
        for (const other of [nothing(0), nothing(null)]) {
            const open = draw(other, size);
            for (const id of Object.keys(AT)) {
                const [x0, y0, x1, y1] = outline(id, size);
                let differ = 0;
                for (let y = y0 + Math.round(size * 0.07); y < y1 - 3; y++)
                    for (let x = x0 + 3; x < x1 - 3; x++) if (shut.colour(x, y) !== open.colour(x, y)) differ++;
                assert.ok(differ > 10, `${id} at ${size}`);
            }
        }
    }
    // Its edge is solid, not the dashes of unknown.
    const [x0, y0, , y1] = outline("tools", 400);
    const edge = draw(sceneOf(overview, closed[0].id), 400);
    for (let y = y0 + 3; y < y1 - 3; y++) assert.equal(edge.colour(x0 + 3, y), "46,53,68", `edge at ${y}`);
    for (const { id } of closed) assert.ok(png(sceneOf(overview, id)).equals(png(sceneOf(overview, closed[0].id))), id);
});

test("the dashes of an unknown block stand out from black", () => {
    const picture = draw(only("tools", [], null), 400);
    const [x0, y0, , y1] = outline("tools", 400);
    const seen = new Set();
    for (let y = y0 + 3; y < y1 - 3; y++) seen.add(picture.colour(x0 + 3, y)); // inside the selection ring the outline was found by
    assert.deepEqual([...seen].sort(), [BLACK, "106,119,145"].sort());
});

test("unknown is drawn differently from nothing", () => {
    for (const size of [200, 400, 1000]) {
        const [x0, y0, x1, y1] = changed(draw(only("tools", [], 0), size), draw(only("tools", [], null), size));
        const box = outline("tools", size);
        assert.ok(inside([x0, y0, x1, y1], box) && x1 - x0 > (box[2] - box[0]) / 2 && y1 - y0 > (box[3] - box[1]) / 2);
    }
});

test("zero, tiny, huge and non-square sizes are clamped", () => {
    const sizes = [[0, 0, 64, 64], [-5, 1, 64, 64], [1e9, Infinity, 1600, 1600], [NaN, undefined, 1000, 1000],
        ["300", 200.9, 300, 200], [1600, 64, 1600, 64]];
    for (const [width, height, w, h] of sizes) {
        const picture = decode(png(SCENES.busy, { width, height, selected: "goal" }));
        assert.deepEqual([picture.width, picture.height], [w, h], `${width}x${height}`);
    }
    assert.equal(decode(png(SCENES.busy)).width, 1000);
    // The chip is square and in the middle; beside it the picture is clear.
    const wide = decode(png(SCENES.busy, { width: 600, height: 200 }));
    assert.equal(wide.colour(199, 100), "clear");
    assert.notEqual(wide.colour(203, 100), "clear");
});

test("a mark stays inside the marks area, and a block without room has none", () => {
    const empty = draw(only("files", []));
    const extent = (m) => changed(empty, draw(only("files", [m])));
    const [, , right, bottom] = extent(mark(0, 0, 100, 100));
    const tall = extent(mark(50, 0, 1, 100));
    for (const broken of [false, true]) {
        assert.ok(extent(mark(0, 100, 100, 0, "line", broken))[3] <= tall[3], "below");
        assert.ok(extent(mark(100, 50, 0, 0, "line", broken))[2] <= extent(mark(0, 50, 100, 1))[2], "right");
    }
    assert.ok(right && bottom);
    const speck = (marks) => png({ blocks: [{ id: "files", at: [50, 50, 0.2, 0.2], number: 1, marks }] }, { width: 1000, height: 1000 });
    assert.ok(speck([mark(0, 0, 100, 100)]).equals(speck([])), "a block of two pixels holds no mark");
});

test("a broken scene never throws, loops or draws outside its block", () => {
    for (const scene of [null, undefined, {}, { blocks: null }, { blocks: "x" }, { blocks: 5 }, { blocks: [null, {}, { at: [NaN] }, { at: AT.goal, marks: "x" }, { at: AT.goal, marks: 5 }] }])
        decode(png(scene, { width: 200, height: 200, selected: "goal" }));
    const bad = [null, {}, mark(NaN, 0, 1, 1), mark(0, 0, Infinity, 1), mark("a", 0, 1, 1), mark(-1e12, -1e12, 1e12, 1e12, "nope", true)];
    const empty = draw(only("tools", []));
    const box = outline("tools", 1000);
    const spoilt = changed(empty, draw(only("tools", [...bad, mark(-50, 200, 500, 500, "failed")])));
    assert.ok(!spoilt || inside(spoilt, box), String(spoilt));
    // What is not four finite numbers draws nothing.
    assert.equal(changed(empty, draw(only("tools", [mark(0, 0, Infinity, 1), mark("5", 0, 5, 1), mark(0, -Infinity, 1, 1)]))), null);
    const many = Array(1000000).fill(mark(0, 0, 100, 100));
    cpuTimed(300, () => png(only("tools", many), { width: 1000, height: 1000 }), "a million marks");
    const blocks = Array(1000000).fill({ id: "goal", at: [-10, -10, 1e9, 1e9], number: 1, marks: [] });
    cpuTimed(300, () => decode(png({ blocks }, { width: 200, height: 200 })), "a million blocks");
});

module.exports = { SCENES };
