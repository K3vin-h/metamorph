"use strict";
// Draws a Scene as a chip die seen from above: a PNG without text. It only reads
// the places of the blocks and their marks; scene.js decides what they mean.
const zlib = require("zlib");

// Palette: 0 is transparent, then the flat colours, then the frame gradient: many
// hues at full strength, so no bands show, and a few weaker ones that keep the
// rounded edges smooth.
const [NONE, DIE, EDGE, LINE, BRIGHT, FAILED, WHITE, DIM, GRADIENT] = [0, 1, 2, 3, 4, 5, 6, 7, 10];
const HUES = 168;
const SOFT_HUES = 24;
const LEVELS = 4;
const SOFT = GRADIENT + HUES;
const STOPS = [[255, 146, 43], [51, 154, 240], [132, 94, 247], [240, 101, 149], [255, 146, 43]];
// How far round the frame a point is (0 to 1), seen from the centre.
const turnOf = (dx, dy) => (Math.atan2(dy, dx) / (2 * Math.PI) + 1.375) % 1;
// The colour at a turn around the frame, at a strength (0 to 1).
function hue(turn, strength) {
    const at = turn * (STOPS.length - 1);
    const from = STOPS[Math.floor(at)];
    const to = STOPS[Math.floor(at) + 1];
    return from.map((c, k) => Math.round((c + (to[k] - c) * (at - Math.floor(at))) * strength));
}
const PALETTE = [
    [0, 0, 0], [0, 0, 0], [46, 53, 68], [106, 119, 145], [198, 210, 232], [255, 78, 60], [255, 255, 255],
    [74, 84, 108], [154, 165, 190], [160, 45, 35], // DIM: line, bright, failed
    ...Array.from({ length: HUES }, (_, i) => hue(i / HUES, 1)),
    ...Array.from({ length: SOFT_HUES * (LEVELS - 1) }, (_, i) =>
        hue(Math.floor(i / (LEVELS - 1)) / SOFT_HUES, ((i % (LEVELS - 1)) + 1) / LEVELS)),
];
const TONES = { line: LINE, bright: BRIGHT, failed: FAILED };

const SIDE = 1000;
const MIN_SIDE = 64;
const MAX_SIDE = 1600;
// The scene keeps to seven blocks of 60 marks; this only bounds a broken one.
const MAX_BLOCKS = 16;
const MAX_MARKS = 200;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const size = (value) => (Number.isNaN(Number(value)) ? SIDE : clamp(Math.floor(Number(value)), MIN_SIDE, MAX_SIDE));
// A box of hundredths, cut to the space it is in; null when it is not four numbers.
function box(x, y, w, h) {
    if (![x, y, w, h].every(Number.isFinite)) return null;
    const x0 = clamp(x, 0, 100);
    const y0 = clamp(y, 0, 100);
    return [x0, y0, clamp(x + w, x0, 100), clamp(y + h, y0, 100)];
}

// The square the die takes, and the space inside its frame where the blocks go.
function space(width, height) {
    const side = Math.min(width, height);
    const left = Math.floor((width - side) / 2);
    const top = Math.floor((height - side) / 2);
    const frame = Math.max(2, Math.round(side * 0.05));
    const inset = frame + Math.round(side * 0.03);
    return { side, left, top, frame, inset, inner: side - 2 * inset };
}
// A block's [x0, y0, x1, y1] in pixels, so the pane can put its name on it; null for a box that is not one.
function place(block, width, height) {
    const at = Array.isArray(block) && box(...block);
    if (!at) return null;
    const { left, top, inset, inner } = space(width, height);
    const [x0, x1] = [at[0], at[2]].map((v) => left + inset + Math.round((v / 100) * inner));
    const [y0, y1] = [at[1], at[3]].map((v) => top + inset + Math.round((v / 100) * inner));
    return [x0, y0, x1, y1];
}

// The die: rounded corners, a frame whose colour turns around the centre.
function paintDie(px, width, left, top, side, frame) {
    const half = side / 2;
    const radius = side * 0.085;
    const edge = Math.ceil(Math.max(radius, frame + 1));
    for (let y = 0; y < side; y++) {
        const row = (top + y) * width + left;
        const whole = y < edge || y >= side - edge;
        if (!whole) px.fill(DIE, row, row + side);
        for (let x = 0; x < side; x++) {
            if (!whole && x === edge) x = side - edge;
            const dx = x + 0.5 - half;
            const dy = y + 0.5 - half;
            const corner = Math.hypot(Math.max(0, Math.abs(dx) - (half - radius)), Math.max(0, Math.abs(dy) - (half - radius)));
            const depth = corner > 0 ? radius - corner : half - Math.max(Math.abs(dx), Math.abs(dy));
            if (depth < -0.5) continue;
            const lit = Math.round(clamp(Math.min(depth + 0.5, frame - depth + 0.5), 0, 1) * LEVELS);
            if (!lit) {
                px[row + x] = DIE;
                continue;
            }
            const turn = turnOf(dx, dy);
            px[row + x] = lit === LEVELS
                ? GRADIENT + Math.floor(turn * HUES)
                : SOFT + Math.floor(turn * SOFT_HUES) * (LEVELS - 1) + lit - 1;
        }
    }
}

function paint(scene, width, height, selected) {
    const px = new Uint8Array(width * height);
    const { side, left, top, frame } = space(width, height);
    paintDie(px, width, left, top, side, frame);

    const fill = (x0, y0, x1, y1, color) => {
        for (let y = y0; y < y1; y++) px.fill(color, y * width + x0, y * width + x1);
    };
    // The four edges of a rectangle, solid or in dashes.
    const ring = (x0, y0, x1, y1, thick, color, dash = Math.max(x1 - x0, y1 - y0)) => {
        for (let x = x0; x < x1; x += 2 * dash) {
            fill(x, y0, Math.min(x1, x + dash), y0 + thick, color);
            fill(x, y1 - thick, Math.min(x1, x + dash), y1, color);
        }
        for (let y = y0; y < y1; y += 2 * dash) {
            fill(x0, y, x0 + thick, Math.min(y1, y + dash), color);
            fill(x1 - thick, y, x1, Math.min(y1, y + dash), color);
        }
    };

    const edge = Math.max(1, Math.round(side / 600));
    const pad = edge + Math.max(1, Math.round(side / 120));
    const thickest = Math.max(1, Math.round(side / 160));
    // The top of a block stays empty: the pane writes its name and number there.
    const head = Math.round(side * 0.06);
    const blocks = Array.isArray(scene?.blocks) ? scene.blocks.slice(0, MAX_BLOCKS) : [];
    for (const block of blocks) {
        const at = place(block?.at, width, height);
        if (!at) continue;
        const [bx0, by0, bx1, by1] = at;
        // Three looks: a count has a solid edge, unknown a lighter dashed one, and a closed agent is hatched.
        const closed = Boolean(scene.note);
        if (block.number === null && !closed) ring(bx0, by0, bx1, by1, edge, LINE, Math.max(2, Math.round(side / 90)));
        else ring(bx0, by0, bx1, by1, edge, EDGE);
        if (closed) {
            const step = Math.max(6, Math.round(side / 50));
            for (let y = by0 + head; y < by1 - pad; y++)
                for (let x = bx0 + pad; x < bx1 - pad; x++) if ((x + y) % step < edge) px[y * width + x] = LINE;
        }
        const w = bx1 - bx0 - 2 * pad;
        const h = by1 - by0 - head - pad;

        const marks = w > 2 && h > 2 && Array.isArray(block.marks) ? block.marks.slice(0, MAX_MARKS) : [];
        const last = []; // the latest mark that starts in each pixel column
        for (const mark of marks) {
            const m = mark && box(mark.x, mark.y, mark.w, mark.h);
            if (!m) continue;
            // Both edges are rounded, so that marks which do not meet stay apart.
            const span = (from, to, room) => {
                const start = Math.min(room - 1, Math.round((from / 100) * room));
                return [start, Math.max(start + 1, Math.round((to / 100) * room))];
            };
            let [x0, x1] = span(m[0], m[2], w);
            let [y0, y1] = span(m[1], m[3], h);
            const flat = x1 - x0 >= y1 - y0;
            // Hairlines: the short side stays near half the space between two marks
            // of a scene (a sixtieth of the block), so black shows between them.
            const thin = clamp(Math.round((flat ? h : w) * 0.008), 1, thickest);
            if (flat) y1 = Math.min(y1, y0 + thin);
            else x1 = Math.min(x1, x0 + thin);
            const ox = bx0 + pad;
            const oy = by0 + head;
            // Where the pixels leave no gap, every other mark is darker, so they can still be counted.
            const before = last[x0];
            const dim = Boolean(before && !before.dim && y0 <= before.y1 && y1 >= before.y0);
            last[x0] = { y0, y1, dim };
            const color = (TONES[mark.tone] ?? LINE) + (dim ? DIM - LINE : 0);
            if (!mark.broken) {
                fill(ox + x0, oy + y0, ox + x1, oy + y1, color);
                continue;
            }
            // Broken: two pieces along the long side, with a gap between them.
            const [start, end, room] = flat ? [x0, x1, w] : [y0, y1, h];
            const length = Math.max(3, end - start);
            const from = Math.min(start, room - length);
            const gap = Math.max(1, Math.round(length / 5));
            const half = (length - gap) >> 1;
            for (const [a, b] of [[from, from + half], [from + half + gap, from + length]]) {
                if (flat) fill(ox + a, oy + y0, ox + b, oy + y1, color);
                else fill(ox + x0, oy + a, ox + x1, oy + b, color);
            }
        }

        if (block.id === selected) {
            const thick = Math.max(2, Math.round(side / 250));
            const out = thick + Math.max(1, Math.round(side / 400));
            ring(bx0 - out, by0 - out, bx1 + out, by1 + out, thick, WHITE);
        }
    }
    return px;
}

// zlib.crc32 is newer than Node 18.
const CRC = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});

function chunk(type, data) {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    let crc = 0xffffffff;
    for (const byte of body) crc = CRC[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, out.length - 4);
    return out;
}

function png(scene, { width, height, selected } = {}) {
    const w = size(width);
    const h = size(height);
    const px = paint(scene, w, h, selected);
    const header = Buffer.alloc(13);
    header.writeUInt32BE(w, 0);
    header.writeUInt32BE(h, 4);
    header.set([8, 3, 0, 0, 0], 8); // 8 bits, palette
    const raw = Buffer.alloc((w + 1) * h); // each row starts with filter 0
    for (let y = 0; y < h; y++) raw.set(px.subarray(y * w, (y + 1) * w), y * (w + 1) + 1);
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", header),
        chunk("PLTE", Buffer.from(PALETTE.flat())),
        chunk("tRNS", Buffer.from([NONE])), // only colour 0 is clear
        chunk("IDAT", zlib.deflateSync(raw)),
        chunk("IEND", Buffer.alloc(0)),
    ]);
}

module.exports = { png, paint, place, PALETTE, hue, turnOf };
