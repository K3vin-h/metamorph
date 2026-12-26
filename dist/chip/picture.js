"use strict";
// Draws the chip as a PNG without text. The places come in terminal cells (scene.js); the words are terminal text on
// the same cells, so the art starts below them. Colour comes from the position: orange at the top left, blue at the
// top right, violet at the bottom right and pink at the bottom left.
const zlib = require("zlib");
const { linesOf } = require("./pattern.js");

// Clockwise from the top left, one stop for each eighth of the way round.
const STOPS = [[255, 154, 118], [255, 196, 138], [30, 167, 255], [52, 110, 240], [74, 53, 224], [176, 31, 176],
    [255, 45, 114], [255, 100, 116], [255, 154, 118]];
// How far round the frame a point is (0 to 1, 0 at the top left), seen from the centre.
const turnOf = (dx, dy) => (Math.atan2(dy, dx) / (2 * Math.PI) + 1.375) % 1;
// The colour at a turn around the frame, at a strength (0 to 1); a lit one is halfway to white.
function hue(turn, strength, isLit = false) {
    const at = turn * (STOPS.length - 1);
    const from = STOPS[Math.floor(at)];
    const to = STOPS[Math.floor(at) + 1];
    const color = from.map((c, k) => Math.round((c + (to[k] - c) * (at - Math.floor(at))) * strength));
    return isLit ? color.map((c) => Math.round((c + 255) / 2)) : color;
}

const [BLACK, WHITE, FIRST] = [0, 1, 2];
const HUES = 63; // four sets of these fit a palette
const LEVELS = [1, 0.65, 0.3]; // full, thin and dimmed
const PALETTE = [[0, 0, 0], [255, 255, 255],
    ...LEVELS.flatMap((level) => Array.from({ length: HUES }, (_, i) => hue(i / HUES, level))),
    ...Array.from({ length: HUES }, (_, i) => hue(i / HUES, 1, true))];
const LIT = LEVELS.length;
const UNIT = 400; // pattern.js draws for a chip this wide

const MIN_SIDE = 64;
const MAX_SIDE = 1600;
const size = (value) => Math.min(MAX_SIDE, Math.max(MIN_SIDE, Math.floor(Number(value)) || UNIT));

function paint(chip, width, height) {
    const px = new Uint8Array(width * height);
    const { columns, rows, places, selected } = chip;
    const cw = width / columns;
    const ch = height / rows;
    const thick = Math.max(2, Math.round(cw * 0.9)); // of the frame
    // Cells to pixels. The frame is thinner than a cell is high, so what touches it reaches up to it.
    const edge = (cell, count, each, all) => cell <= 1 ? thick : cell >= count - 1 ? all - thick : Math.round(cell * each);
    const X = (c) => edge(c, columns, cw, width);
    const Y = (r) => edge(r, rows, ch, height);
    const tones = new Uint8Array(width * height);
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++)
            tones[y * width + x] = Math.floor(turnOf((x + 0.5) / width - 0.5, (y + 0.5) / height - 0.5) * HUES) % HUES;
    // Without a level the colour is white.
    const fill = (x0, y0, x1, y1, level) => {
        for (let y = Math.max(0, y0); y < Math.min(height, y1); y++)
            for (let x = Math.max(0, x0); x < Math.min(width, x1); x++)
                px[y * width + x] = level === undefined ? WHITE : FIRST + level * HUES + tones[y * width + x];
    };
    const ring = (x0, y0, x1, y1, t, level) => {
        fill(x0, y0, x1, y0 + t, level);
        fill(x0, y1 - t, x1, y1, level);
        fill(x0, y0, x0 + t, y1, level);
        fill(x1 - t, y0, x1, y1, level);
    };
    ring(0, 0, width, height, thick - 1, 0);

    const k = UNIT / Math.max(width, height);
    for (const place of places) {
        const isDim = selected && place.key !== selected;
        ring(X(place.x), Y(place.y), X(place.x + place.w), Y(place.y + place.h), 1, isDim ? 2 : 1);
        for (const art of place.art) {
            const [x0, y0, x1, y1] = [X(art.x), Y(art.y), X(art.x + art.w), Y(art.y + art.h)];
            for (const [ax, ay, bx, by, w] of linesOf({ x: x0 * k, y: y0 * k, w: (x1 - x0) * k, h: (y1 - y0) * k }, art.kind)) {
                const t = Math.max(1, Math.round(w / k));
                const left = Math.max(x0, Math.round(Math.min(ax, bx) / k - (ax === bx ? t / 2 : 0)));
                const top = Math.max(y0, Math.round(Math.min(ay, by) / k - (ay === by ? t / 2 : 0)));
                fill(left, top, ax === bx ? left + t : Math.round(Math.max(ax, bx) / k),
                    ay === by ? Math.min(y1, top + t) : Math.round(Math.max(ay, by) / k), isDim ? 2 : place.isLit ? LIT : w < 1 ? 1 : 0);
            }
        }
    }
    const chosen = places.find((p) => p.key === selected);
    if (chosen)
        ring(X(chosen.x), Y(chosen.y), X(chosen.x + chosen.w), Y(chosen.y + chosen.h), Math.max(2, Math.round(width / 200)));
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

function png(chip, { width, height } = {}) {
    const w = size(width);
    const h = size(height);
    const px = paint(chip, w, h);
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
        chunk("IDAT", zlib.deflateSync(raw)),
        chunk("IEND", Buffer.alloc(0)),
    ]);
}

module.exports = { png, paint, PALETTE, hue, turnOf };
