"use strict";
// The chip as characters: a frame of box lines, a divider around each block, one texture for each kind of work, and
// the words in cells of their own. Only box drawing, block elements and ASCII are used as glyphs of its own, so no
// font makes them two columns wide. Also the character grid and how it is printed.
const { hue, turnOf } = require("./picture.js");

const rgb = ([r, g, b]) => (r << 16) | (g << 8) | b;
const INK = { die: 0, white: 0xffffff, gray: 0x9a9ca4, dim: 0x55575e, bad: 0xff5c48, line: 0x777b87, strong: 0xe6e8ec };
const TONES = { name: INK.white, value: INK.gray, bad: INK.bad, dim: INK.dim };
const TEXTURE = { rails: "║ ", cells: "▚ ", lines: "┄┄", frames: "╬═" };

const blank = () => ({ ch: " ", fg: null, bg: null });

function canvas(columns, rows) {
    const grid = Array.from({ length: rows }, () => Array.from({ length: columns }, blank));
    // The only way text gets onto the grid. Everything that reaches it is metamorph's own words and numbers.
    const put = (x, y, text, fg = null) => {
        if (y < 0 || y >= rows)
            return x;
        for (const ch of text) {
            if (x >= 0 && x < columns)
                grid[y][x] = { ch, fg, bg: grid[y][x].bg };
            x++;
        }
        return x;
    };
    return { grid, put };
}

// The colour of a cell of the chip comes from where it is.
const turnAt = (chip, x, y) => turnOf((x + 0.5) / chip.columns - 0.5, (y + 0.5) / chip.rows - 0.5);
const colorAt = (chip, x, y, strength = 1) => rgb(hue(turnAt(chip, x, y), strength));

function chipCells(chip, { words = false } = {}) {
    const { columns, rows, places, selected } = chip;
    const { grid, put } = canvas(columns, rows);
    const draw = (x, y, ch, strength) => put(x, y, ch, colorAt(chip, x, y, strength));
    for (const row of grid)
        for (const cell of row)
            cell.bg = INK.die;
    for (let x = 0; x < columns; x++) {
        draw(x, 0, x === 0 ? "┏" : x === columns - 1 ? "┓" : "━");
        draw(x, rows - 1, x === 0 ? "┗" : x === columns - 1 ? "┛" : "━");
    }
    for (let y = 1; y < rows - 1; y++) {
        draw(0, y, "┃");
        draw(columns - 1, y, "┃");
    }
    for (const place of places) {
        const strength = selected && place.key !== selected ? 0.4 : 1;
        if (place.y > 1)
            for (let x = place.x; x < place.x + place.w; x++)
                draw(x, place.y, "─", strength);
        if (place.x > 1)
            for (let y = place.y; y < place.y + place.h; y++)
                draw(place.x, y, y === place.y && place.y > 1 ? "┌" : "│", strength);
        for (const art of place.art) {
            const from = art.x > 1 ? art.x + 1 : art.x;
            for (let y = art.y; y < art.y + art.h; y++)
                for (let x = from; x < art.x + art.w; x++)
                    put(x, y, TEXTURE[art.kind][(x - from) % 2], rgb(hue(turnAt(chip, x, y), strength, place.isLit)));
        }
    }
    const chosen = places.find((p) => p.key === selected);
    if (chosen) {
        const { x, y, w, h } = chosen;
        const white = (i, j, ch) => {
            if (i > 0 && j > 0 && i < columns - 1 && j < rows - 1)
                put(i, j, ch, INK.white);
        };
        for (let i = x; i < x + w; i++) {
            white(i, y, "─");
            if (y + h < rows - 1)
                white(i, y + h, "─");
        }
        for (let j = y; j < y + h; j++) {
            white(x, j, "│");
            if (x + w < columns - 1)
                white(x + w, j, "│");
        }
    }
    if (words)
        for (const w of chip.words)
            put(w.col, w.row, w.text, TONES[w.tone]);
    return grid;
}

// Raster cells: [code point, foreground, background] for each. 0x01000000 is the terminal's own colour.
function packed(grid) {
    const out = Buffer.alloc(grid.length * grid[0].length * 12);
    let i = 0;
    for (const row of grid) {
        for (const { ch, fg, bg } of row) {
            out.writeUInt32LE(ch.codePointAt(0), i);
            out.writeUInt32LE(fg ?? 0x01000000, i + 4);
            out.writeUInt32LE(bg ?? 0x01000000, i + 8);
            i += 12;
        }
    }
    return out.toString("base64");
}

// Terminal.app and others without 24-bit colour get the nearest of the 256.
function code(color, layer, mode) {
    const parts = [color >> 16, (color >> 8) & 255, color & 255];
    if (mode === "truecolor")
        return `\x1b[${layer};2;${parts.join(";")}m`;
    if (color === 0)
        return `\x1b[${layer};5;16m`; // black, not the darkest grey
    // The colour cube turns dim greys navy, so near-greys use the grey ramp.
    if (Math.max(...parts) - Math.min(...parts) < 40) {
        const grey = Math.round(((parts[0] + parts[1] + parts[2]) / 3 - 8) / 10);
        return `\x1b[${layer};5;${232 + Math.max(0, Math.min(23, grey))}m`;
    }
    const [r, g, b] = parts.map((v) => Math.round((v / 255) * 5));
    return `\x1b[${layer};5;${16 + 36 * r + 6 * g + b}m`;
}

function ansi(grid, { color = "none" } = {}) {
    return grid.map((row) => {
        if (color === "none")
            return row.map((cell) => cell.ch).join("");
        let last = "";
        let text = "";
        for (const { ch, fg, bg } of row) {
            const style = (fg === null ? "" : code(fg, 38, color)) + (bg === null ? "" : code(bg, 48, color));
            if (style !== last) {
                text += `\x1b[0m${style}`;
                last = style;
            }
            text += ch;
        }
        return `${text}\x1b[0m`;
    }).join("\n");
}

module.exports = { chipCells, packed, ansi, canvas, INK };
