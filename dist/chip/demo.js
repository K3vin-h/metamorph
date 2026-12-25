#!/usr/bin/env node
"use strict";
// Throwaway pane prototype: draws a chip from made-up data as a PNG and as
// character cells. It reads nothing.
const zlib = require("zlib");

const rgb = (r, g, b) => (r << 16) | (g << 8) | b;
// Palette: 0 is transparent, then the flat colours, then the frame gradient.
const [NONE, DIE, BLOCK, LINE, BRIGHT, RED, WHITE, GRADIENT] = [0, 1, 2, 3, 4, 5, 6, 7];
const STEPS = 96;
const STOPS = [[255, 146, 43], [51, 154, 240], [132, 94, 247], [240, 101, 149], [255, 146, 43]];
const PALETTE = [0, rgb(7, 8, 11), rgb(21, 24, 31), rgb(82, 92, 112), rgb(158, 172, 198), rgb(255, 92, 72), rgb(255, 255, 255)];
for (let i = 0; i < STEPS; i++) {
    const at = (i / STEPS) * (STOPS.length - 1);
    const from = STOPS[Math.floor(at)];
    const to = STOPS[Math.floor(at) + 1];
    PALETTE.push(rgb(...from.map((c, k) => Math.round(c + (to[k] - c) * (at - Math.floor(at))))));
}

const FRAME = 0.075;
const GAP = 0.035;

// x, y, width, height in hundredths of the space inside the frame.
const BLOCKS = [
    { id: "goal", name: "GOAL", at: [0, 0, 63, 16], number: 1, sentence: "goal is open: make the flaky login test pass." },
    { id: "context", name: "CONTEXT", at: [0, 19, 31, 46], number: 42, sentence: "percent of the context window is in use." },
    { id: "skills", name: "SKILLS", at: [66, 0, 34, 30], number: 2, sentence: "skills ran, /test and /check." },
    { id: "tools", name: "TOOLS", at: [34, 19, 29, 46], number: 23, sentence: "tool calls went to five tools." },
    { id: "files", name: "FILES", at: [66, 33, 34, 32], number: 6, sentence: "files were read and two of them changed." },
    { id: "errors", name: "ERRORS", at: [0, 68, 39, 32], number: 3, sentence: "calls failed before the fix worked." },
    { id: "result", name: "RESULT", at: [42, 68, 58, 32], number: 14, sentence: "tests pass and none fail." },
];
const TOOL_CALLS = [9, 6, 4, 3, 1];

function geometry(width, height) {
    const side = Math.min(width, height);
    const frame = Math.max(2, Math.round(side * FRAME));
    const inset = frame + Math.max(1, Math.round(side * GAP));
    const inner = side - 2 * inset;
    const left = Math.floor((width - side) / 2);
    const top = Math.floor((height - side) / 2);
    const rects = BLOCKS.map(({ at: [x, y, w, h] }) => {
        const x0 = left + inset + Math.round((x / 100) * inner);
        const y0 = top + inset + Math.round((y / 100) * inner);
        return [x0, y0, left + inset + Math.round(((x + w) / 100) * inner) - x0, top + inset + Math.round(((y + h) / 100) * inner) - y0];
    });
    return { side, frame, left, top, rects };
}

function paint(width, height, selected) {
    const px = new Uint8Array(width * height);
    const { side, frame, left, top, rects } = geometry(width, height);
    const fill = (x, y, w, h, color) => {
        for (let j = Math.max(0, y); j < Math.min(height, y + h); j++)
            px.fill(color, j * width + Math.max(0, x), j * width + Math.max(0, Math.min(width, x + w)));
    };

    // The die: rounded corners, a frame whose colour turns around the centre.
    const half = side / 2;
    const radius = side * 0.09;
    for (let y = 0; y < side; y++) {
        for (let x = 0; x < side; x++) {
            const dx = x + 0.5 - half;
            const dy = y + 0.5 - half;
            const cornerX = Math.max(0, Math.abs(dx) - (half - radius));
            const cornerY = Math.max(0, Math.abs(dy) - (half - radius));
            const corner = Math.hypot(cornerX, cornerY);
            if (corner > radius) continue;
            const depth = corner > 0 ? radius - corner : half - Math.max(Math.abs(dx), Math.abs(dy));
            const turn = (Math.atan2(dy, dx) / (2 * Math.PI) + 0.5 + 0.875) % 1;
            px[(top + y) * width + left + x] = depth < frame ? GRADIENT + Math.floor(turn * STEPS) : DIE;
        }
    }

    const line = Math.max(1, Math.round(side / 220));
    const pitch = Math.max(2 * line, Math.round(side / 48));
    const pad = Math.max(1, Math.round(side / 90));
    BLOCKS.forEach(({ id }, n) => {
        const [bx, by, bw, bh] = rects[n];
        fill(bx, by, bw, bh, BLOCK);
        const x = bx + pad;
        const y = by + pad;
        const w = bw - 2 * pad;
        const h = bh - 2 * pad;
        if (id === "goal") {
            // Three lines of a sentence, at the bottom so a label has room above.
            const parts = [1, 0.86, 0.55].slice(0, Math.max(1, Math.floor((h + pitch - line) / pitch)));
            parts.forEach((part, i) => fill(x, y + h - line - (parts.length - 1 - i) * pitch, Math.round(w * part), line, i ? LINE : BRIGHT));
        } else if (id === "context") {
            // Rows of text; the part in use is brighter.
            for (let j = 0, i = 0; j + line <= h; j += pitch, i++) {
                const used = j > h * 0.58;
                fill(x, y + j, Math.round(w * (0.45 + ((i * 37) % 56) / 100)), line, used ? BRIGHT : LINE);
            }
        } else if (id === "skills") {
            // Two chips of vertical traces, one per skill.
            const tall = Math.floor((h - pad) / 2);
            for (let k = 0; k < 2; k++) {
                const yy = y + k * (tall + pad);
                fill(x, yy, w, line, BRIGHT);
                for (let i = 0; i < w; i += pitch) fill(x + i, yy + 2 * line, line, Math.max(1, tall - 2 * line), LINE);
            }
        } else if (id === "tools") {
            // A column per tool, a tick per call, stacked from the bottom.
            const column = w / TOOL_CALLS.length;
            const step = Math.max(line + 1, Math.floor(h / Math.max(...TOOL_CALLS)));
            TOOL_CALLS.forEach((calls, t) => {
                const cx = x + Math.round(t * column);
                const cw = Math.max(1, Math.round(column) - Math.max(1, line));
                for (let c = 0; c < Math.min(calls, Math.floor(h / step)); c++)
                    fill(cx, y + h - (c + 1) * step + step - Math.max(1, step >> 1), cw, Math.max(1, step >> 1), c === calls - 1 ? BRIGHT : LINE);
            });
        } else if (id === "files") {
            // One small page per file; the two changed ones are bright.
            const cw = Math.floor((w - 2 * pad) / 3);
            const ch = Math.floor((h - pad) / 2);
            for (let f = 0; f < 6; f++) {
                const fx = x + (f % 3) * (cw + pad);
                const fy = y + Math.floor(f / 3) * (ch + pad);
                for (let j = 0; j + line <= ch; j += pitch) fill(fx, fy + j, j ? cw : Math.ceil(cw * 0.6), line, f === 1 || f === 3 ? BRIGHT : LINE);
            }
        } else if (id === "errors") {
            // A broken line per failure: it runs, snaps, and carries on lower.
            const thick = h > 24 ? line * 2 : 1;
            const room = Math.floor(h / 3);
            const drop = Math.max(1, Math.min(3 * thick, room - thick - 1));
            [0.62, 0.38, 0.5].forEach((snap, f) => {
                const yy = y + f * room + Math.max(0, (room - drop - thick) >> 1);
                const cut = Math.round(w * snap);
                const hole = Math.max(2, Math.round(w / 12));
                fill(x, yy, cut, thick, RED);
                fill(x + cut - thick, yy, thick, drop, RED);
                fill(x + cut + hole, yy + drop, w - cut - hole, thick, RED);
            });
        } else {
            // A meter of passing tests: up to 14 bars in the frame's colours.
            const bars = Math.max(1, Math.min(14, Math.floor((w + line) / (line + 1))));
            const bar = Math.floor((w + line) / bars);
            for (let t = 0; t < bars; t++) {
                const tall = Math.round(h * (0.3 + (0.3 * t) / bars));
                fill(x + t * bar, y + h - tall, bar - line, tall, GRADIENT + Math.floor((t / bars) * STEPS * 0.75));
            }
        }
    });
    // The selection goes on last: in a small drawing the next block reaches into it.
    const chosen = BLOCKS.findIndex(({ id }) => id === selected);
    if (chosen >= 0) {
        const [bx, by, bw, bh] = rects[chosen];
        const edge = Math.max(1, Math.round(side / 110));
        fill(bx - edge, by - edge, bw + 2 * edge, edge, WHITE);
        fill(bx - edge, by + bh, bw + 2 * edge, edge, WHITE);
        fill(bx - edge, by, edge, bh, WHITE);
        fill(bx + bw, by, edge, bh, WHITE);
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

function png(width, height, selected) {
    const px = paint(width, height, selected);
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 3, 0, 0, 0], 8); // 8 bits, palette
    const raw = Buffer.alloc((width + 1) * height); // each row starts with filter 0
    for (let y = 0; y < height; y++) raw.set(px.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", header),
        chunk("PLTE", Buffer.from(PALETTE.flatMap((c) => [c >> 16, (c >> 8) & 255, c & 255]))),
        chunk("tRNS", Buffer.from([0])), // only colour 0 is clear
        chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
        chunk("IEND", Buffer.alloc(0)),
    ]);
}

// One cell holds two pixels, upper and lower: [code point, foreground, background].
function cells(columns, rows, selected) {
    const px = paint(columns, rows * 2, selected);
    const out = [];
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < columns; c++) {
            const up = px[2 * r * columns + c];
            const down = px[(2 * r + 1) * columns + c];
            if (up !== NONE) out.push([0x2580, up, down]);
            else out.push(down !== NONE ? [0x2584, down, NONE] : [0x20, NONE, NONE]);
        }
    }
    return out;
}

function packed(columns, rows, selected) {
    const buffer = Buffer.alloc(columns * rows * 12);
    cells(columns, rows, selected).forEach(([code, fg, bg], i) => {
        buffer.writeUInt32LE(code, i * 12);
        // 0x01000000 is the terminal's own colour.
        buffer.writeUInt32LE(fg === NONE ? 0x01000000 : PALETTE[fg], i * 12 + 4);
        buffer.writeUInt32LE(bg === NONE ? 0x01000000 : PALETTE[bg], i * 12 + 8);
    });
    return buffer.toString("base64");
}

// Where each block starts, in cells, for the text the mod puts on the drawing.
// Characters and the picture differ when a cell is not exactly 1:2.
function labels(columns, rows, width, height) {
    const chars = geometry(columns, rows * 2).rects;
    const { rects } = geometry(width, height);
    return BLOCKS.map(({ id, name, number, sentence }, n) => ({
        id, name, number, sentence,
        col: chars[n][0],
        row: Math.ceil(chars[n][1] / 2),
        picture: { col: Math.round((rects[n][0] * columns) / width), row: Math.ceil((rects[n][1] * rows) / height) },
    }));
}

// Terminal.app and others without 24-bit colour get the nearest of the 256.
function ansi(color, layer, truecolor) {
    const parts = [color >> 16, (color >> 8) & 255, color & 255];
    if (truecolor) return `\x1b[${layer};2;${parts.join(";")}m`;
    // The colour cube turns the dark blocks navy, so near-greys use the grey ramp.
    if (Math.max(...parts) - Math.min(...parts) < 40) {
        const grey = Math.round(((parts[0] + parts[1] + parts[2]) / 3 - 8) / 10);
        return `\x1b[${layer};5;${232 + Math.max(0, Math.min(23, grey))}m`;
    }
    const [r, g, b] = parts.map((v) => Math.round((v / 255) * 5));
    return `\x1b[${layer};5;${16 + 36 * r + 6 * g + b}m`;
}

function show(env, width, height) {
    // Two columns a row: the header, a blank line, the chip and the prompt fit the window.
    const columns = Math.max(24, Math.min(64, width || 64, height ? 2 * (height - 3) : 64));
    const rows = Math.round(columns / 2);
    // SSH drops COLORTERM, but these two name themselves in TERM.
    const truecolor = /truecolor|24bit/i.test(env.COLORTERM || "") || /^xterm-(ghostty|kitty)$/.test(env.TERM || "");
    const grid = cells(columns, rows, null);
    const lines = [];
    for (let r = 0; r < rows; r++) {
        let text = "";
        for (const [code, fg, bg] of grid.slice(r * columns, (r + 1) * columns)) {
            if (env.NO_COLOR) {
                // Without colour only the lit pixels say anything.
                const lit = (i) => i !== NONE && i !== DIE && i !== BLOCK;
                const up = code === 0x2580 && lit(fg);
                const down = code === 0x2580 ? lit(bg) : code === 0x2584 && lit(fg);
                text += up ? (down ? "\u2588" : "\u2580") : down ? "\u2584" : " ";
                continue;
            }
            text += "\x1b[0m";
            if (fg !== NONE) text += ansi(PALETTE[fg], 38, truecolor);
            if (bg !== NONE) text += ansi(PALETTE[bg], 48, truecolor);
            text += String.fromCharCode(code);
        }
        lines.push(env.NO_COLOR ? text : `${text}\x1b[0m`);
    }
    const key = BLOCKS.map((b) => `  ${b.name.padEnd(8)}${b.number}  ${b.sentence}`);
    // The sentences would scroll the chip away in a short window.
    const fits = !height || rows + key.length + 4 <= height;
    return ["Prototype: made-up data", "", ...lines, ...(fits ? ["", ...key] : []), ""].join("\n");
}

function whole(value, max) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 8 || n > max) throw new Error(`size must be a whole number from 8 to ${max}`);
    return n;
}

function main(argv) {
    if (argv.includes("--show")) {
        process.stdout.write(show(process.env, process.stdout.columns, process.stdout.rows));
        return;
    }
    const value = (name) => argv[argv.indexOf(name) + 1];
    if (!argv.includes("--json")) throw new Error("usage: demo.js --show | --json --columns N --rows M --pixels WxH");
    const columns = whole(value("--columns"), 255);
    const rows = whole(value("--rows"), 255);
    const [width, height] = String(value("--pixels")).split("x").map((v) => whole(v, 1024));
    const selected = argv.includes("--select") ? value("--select") : null;
    process.stdout.write(JSON.stringify({
        png: png(width, height, selected).toString("base64"),
        cells: packed(columns, rows, selected),
        labels: labels(columns, rows, width, height),
    }));
}

if (require.main === module) {
    try {
        main(process.argv.slice(2));
    } catch (err) {
        process.stderr.write(`${err.message}\n`);
        process.exitCode = 1;
    }
}

module.exports = { png, labels, show };
