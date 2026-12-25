"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
require("./_setup.js"); // children get a temporary home
const zlib = require("zlib");
const { spawnSync } = require("child_process");

const DEMO = path.join(__dirname, "..", "dist", "chip", "demo.js");
const { png, labels: labelsFor, show } = require(DEMO);
// The mod cannot import demo.js, so the narrowest drawing is read from its source.
const MIN_COLUMNS = Number(/const MIN_COLUMNS = (\d+);/.exec(fs.readFileSync(path.join(__dirname, "..", "hooks", "register.tsx"), "utf8"))?.[1]);
const ARGS = ["--json", "--columns", "40", "--rows", "20", "--pixels", "320x320"];

const run = (args, env = {}) => spawnSync(process.execPath, [DEMO, ...args], { env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, encoding: "utf8" });

// Its own CRC, bit by bit, so the table in demo.js is not checked against itself.
function crc(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunks(png) {
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const out = {};
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const body = png.subarray(at + 4, at + 8 + length);
    assert.equal(png.readUInt32BE(at + 8 + length), crc(body), "bad CRC");
    out[body.toString("latin1", 0, 4)] = body.subarray(4);
    at += 12 + length;
  }
  return out;
}

test("--json gives a small, well formed palette PNG of the asked size", () => {
  const r = run(ARGS);
  assert.equal(r.status, 0, r.stderr);
  const png = Buffer.from(JSON.parse(r.stdout).png, "base64");
  assert.ok(png.length < 100000, `${png.length} bytes`);
  const { IHDR, PLTE, IDAT, IEND } = chunks(png);
  assert.deepEqual([IHDR.readUInt32BE(0), IHDR.readUInt32BE(4), IHDR[8], IHDR[9]], [320, 320, 8, 3]);
  assert.ok(IEND);
  const raw = zlib.inflateSync(IDAT);
  assert.equal(raw.length, 321 * 320);
  const highest = raw.reduce((max, v) => Math.max(max, v), 0);
  assert.ok(highest < PLTE.length / 3, "pixel outside the palette");
});

test("--json gives one width-1 BMP character and two colours per cell", () => {
  const { cells } = JSON.parse(run(ARGS).stdout);
  const buf = Buffer.from(cells, "base64");
  assert.equal(buf.length, 40 * 20 * 12);
  const codes = new Set();
  for (let i = 0; i < buf.length; i += 12) {
    codes.add(buf.readUInt32LE(i));
    for (const at of [i + 4, i + 8]) assert.ok(buf.readUInt32LE(at) <= 0x01000000);
  }
  assert.deepEqual([...codes].sort((a, b) => a - b), [0x20, 0x2580, 0x2584]);
});

test("the labels are the seven blocks, inside the picture and on their own rows", () => {
  const { labels } = JSON.parse(run(ARGS).stdout);
  assert.deepEqual(labels.map((l) => l.name), ["GOAL", "CONTEXT", "SKILLS", "TOOLS", "FILES", "ERRORS", "RESULT"]);
  for (const l of labels) {
    assert.ok(l.col >= 0 && l.col < 40 && l.row >= 0 && l.row < 20, l.name);
    assert.ok(Number.isInteger(l.number) && l.sentence.endsWith("."), l.name);
  }
  assert.equal(new Set(labels.map((l) => `${l.col},${l.row}`)).size, 7);
});

test("selecting a block changes both drawings", () => {
  const plain = JSON.parse(run(ARGS).stdout);
  const picked = JSON.parse(run([...ARGS, "--select", "errors"]).stdout);
  assert.notEqual(picked.png, plain.png);
  assert.notEqual(picked.cells, plain.cells);
});

test("a bad size is refused", () => {
  for (const bad of ["0", "9000", "nan"]) {
    const r = run(["--json", "--columns", bad, "--rows", "20", "--pixels", "320x320"]);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /size must be/);
  }
});

test("--show prints the chip in 24-bit or 256 colours, and none under NO_COLOR", () => {
  const full = run(["--show"], { COLORTERM: "truecolor" });
  assert.equal(full.status, 0, full.stderr);
  assert.match(full.stdout, /Prototype: made-up data/);
  assert.match(full.stdout, /\x1b\[38;2;/);
  // Terminal.app, which New terminal opens, may only know 256 colours.
  const few = run(["--show"]).stdout;
  assert.match(few, /\x1b\[38;5;/);
  assert.doesNotMatch(few, /\x1b\[[34]8;2;/);
  const none = run(["--show"], { NO_COLOR: "1", COLORTERM: "truecolor" }).stdout;
  assert.doesNotMatch(none, /\x1b/);
  assert.match(none, /[\u2580\u2584\u2588]/);
});

test("no Apple name in what is drawn", () => {
  assert.doesNotMatch(run(["--show"], { NO_COLOR: "1" }).stdout, /apple/i);
});

// What the mod asks for at a width and a cell size.
function sized(columns, cellWidth, cellHeight) {
  const rows = Math.max(8, Math.round((columns * cellWidth) / cellHeight));
  const scale = Math.min(1, 768 / Math.max(columns * cellWidth, rows * cellHeight));
  return [columns, rows, Math.round(columns * cellWidth * scale), Math.round(rows * cellHeight * scale)];
}

const CELLS = [[8, 16], [9, 20], [7, 17], [8, 18], [9, 18], [10, 18], [10, 22], [7, 13]];

test("no two names overlap or touch at any width the mod draws", () => {
  assert.ok(MIN_COLUMNS >= 24 && MIN_COLUMNS < 72, `MIN_COLUMNS is ${MIN_COLUMNS}`);
  for (let columns = MIN_COLUMNS; columns <= 72; columns++) {
    for (const [cellWidth, cellHeight] of CELLS) {
      const all = labelsFor(...sized(columns, cellWidth, cellHeight));
      for (const at of [(l) => l, (l) => l.picture]) {
        // Layout 1 writes one column in; layout 2 draws a button, bracketed when there is room.
        for (const [shift, extra] of [[1, 0], [0, columns < 50 ? 0 : 4]]) {
          const spans = all.map((l) => ({ name: l.name, row: at(l).row, from: at(l).col + shift, to: at(l).col + shift + l.name.length + extra }));
          for (const a of spans) {
            const where = `at ${columns} (${cellWidth}x${cellHeight})`;
            assert.ok(a.to <= columns, `${a.name} leaves the picture ${where}`);
            for (const b of spans)
              if (a !== b && a.row === b.row && a.from <= b.from) assert.ok(a.to < b.from, `${a.name} meets ${b.name} ${where}`);
          }
        }
      }
    }
  }
});

test("in picture mode each name sits where its block is in the picture", () => {
  for (const [cellWidth, cellHeight] of [[8, 16], [9, 20], [10, 18]]) {
    const [columns, rows, width, height] = sized(48, cellWidth, cellHeight);
    for (const label of labelsFor(columns, rows, width, height)) {
      // The white outline of the selected block is where the block really is.
      const raw = zlib.inflateSync(chunks(png(width, height, label.id)).IDAT);
      let left = width;
      let top = height;
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++)
          if (raw[y * (width + 1) + 1 + x] === 6) [left, top] = [Math.min(left, x), Math.min(top, y)];
      const edge = Math.max(1, Math.round(Math.min(width, height) / 110));
      const where = `${label.name} at ${cellWidth}x${cellHeight}`;
      assert.ok(Math.abs(label.picture.col - ((left + edge) * columns) / width) <= 0.5, where);
      assert.equal(label.picture.row, Math.ceil(((top + edge) * rows) / height), where);
    }
  }
});

test("the frame around the selected block is whole, also in the narrowest drawing", () => {
  for (const { id } of labelsFor(MIN_COLUMNS, MIN_COLUMNS / 2, MIN_COLUMNS * 8, MIN_COLUMNS * 8)) {
    const raw = zlib.inflateSync(chunks(png(MIN_COLUMNS, MIN_COLUMNS, id)).IDAT);
    const lit = (x, y) => raw[y * (MIN_COLUMNS + 1) + 1 + x] === 6;
    const all = [...Array(MIN_COLUMNS).keys()];
    const xs = all.filter((x) => all.some((y) => lit(x, y)));
    const ys = all.filter((y) => all.some((x) => lit(x, y)));
    const count = (of, test) => of.filter(test).length;
    assert.equal(count(all, (y) => lit(xs.at(-1), y)), count(all, (y) => lit(xs[0], y)), `${id}: right side`);
    assert.equal(count(all, (x) => lit(x, ys.at(-1))), count(all, (x) => lit(x, ys[0])), `${id}: bottom`);
  }
});

test("--show fits an 80x24 window: the made-up line and the whole chip", () => {
  const lines = show({ NO_COLOR: "1" }, 80, 24).replace(/\n$/, "").split("\n");
  assert.ok(lines.length <= 23, `${lines.length} lines leave no room for the prompt`);
  assert.equal(lines[0], "Prototype: made-up data");
  assert.ok(lines.filter((l) => /[\u2580\u2584\u2588]/.test(l)).length >= 18);
  // A tall window has room for the sentences too.
  assert.match(show({}, 80, 60), /RESULT  14/);
});

test("--show trusts Ghostty and kitty with 24-bit colour, which SSH does not announce", () => {
  for (const TERM of ["xterm-ghostty", "xterm-kitty"]) assert.match(show({ TERM }, 80, 24), /\x1b\[38;2;/);
  assert.doesNotMatch(show({ TERM: "xterm-256color" }, 80, 24), /\x1b\[38;2;/);
});
