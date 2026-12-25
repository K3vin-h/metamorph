"use strict";
// The chip drawn straight onto a character grid: box and block characters, with
// names, numbers and marks. Only box drawing, block elements and ASCII are used
// as its own glyphs, so no font makes them two columns wide.

const { short } = require("./scene.js");
const { hue, turnOf } = require("./picture.js");

const rgb = (r, g, b) => (r << 16) | (g << 8) | b;
const INK = { die: 0, edge: rgb(82, 92, 112), name: rgb(158, 172, 198), white: rgb(255, 255, 255),
    line: rgb(116, 126, 150), bright: rgb(158, 172, 198), failed: rgb(255, 92, 72) };
const EDGES = { plain: "┌─┐│└┘", selected: "╔═╗║╚╝" };

const MIN_CHIP = 40; // columns; below this the boxes cannot hold their names
const MIN_ROWS = 18;
const MAX_CHIP = 64;
const BESIDE = 72; // from here the key stands to the right of the chip
const MAX_MARKS = 200;
const MAX_TEXT = 2000;

// ---------------------------------------------------------------- text

// Code points a terminal draws two columns wide.
const WIDE = /[\p{Emoji_Presentation}\u1100-\u115f\u2329\u232a\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{16fe0}-\u{18dff}\u{1aff0}-\u{1b2ff}\u{1f200}-\u{1f2ff}\u{20000}-\u{3fffd}]/u;

// Data text made safe to print: one line, and nothing that hides, reorders or moves. A pair of isolates around a
// name stays (scene.js adds it, so that right-to-left letters cannot move a number); a lone one does not.
// shortcut: combining marks are dropped, so some scripts lose vowel signs; measure them if that matters.
function clean(value) {
    if (typeof value !== "string" && typeof value !== "number") return "";
    return String(value).slice(0, MAX_TEXT)
        .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
        .normalize("NFC")
        .replace(/[\s\p{Zl}\p{Zp}]+/gu, " ")
        // Flag letters and skin tones join or not by terminal, so no count of them is right everywhere.
        .replace(/(?![\u2068\u2069])[\p{C}\p{M}\p{Default_Ignorable_Code_Point}\p{Regional_Indicator}\p{Emoji_Modifier}\u1160-\u11ff\u2800]/gu, "")
        .replace(/(\u2068[^\u2068\u2069]*\u2069)|[\u2068\u2069]/g, (all, pair) => pair || "")
        .trim();
}

const size = (ch) => (ch === "\u2068" || ch === "\u2069" ? 0 : WIDE.test(ch) ? 2 : 1);
const width = (text) => [...text].reduce((n, ch) => n + size(ch), 0);

function cut(text, max) {
    if (width(text) <= max) return text;
    let out = "";
    for (const ch of text) {
        if (width(out + ch) > max - 2) break;
        out += ch;
    }
    return max < 2 ? "" : `${out}..`;
}

// Words onto lines of at most `max` columns, at most `lines` of them.
function wrap(text, max, lines) {
    const out = [];
    let line = "";
    for (const word of text.split(" ")) {
        const next = line ? `${line} ${word}` : word;
        if (width(next) <= max) line = next;
        else {
            if (line) out.push(line);
            line = word;
        }
        if (out.length >= lines) break;
    }
    if (line) out.push(line);
    const more = out.length > lines;
    return out.slice(0, lines).map((l, i) => cut(more && i === lines - 1 ? `${l} ..` : l, max));
}

// ---------------------------------------------------------------- the scene

const percent = (v) => Math.max(0, Math.min(100, Number(v) || 0));

// The scene as this file relies on it, whatever came in.
function read(scene) {
    const s = scene || {};
    const note = clean(s.note);
    const blocks = (Array.isArray(s.blocks) ? s.blocks : []).slice(0, 7).filter(Boolean).map((b) => {
        const number = typeof b.number === "number" && Number.isFinite(b.number) ? b.number : null;
        const marks = (Array.isArray(b.marks) ? b.marks : []).slice(0, MAX_MARKS).filter(Boolean);
        return {
            id: b.id, name: clean(b.name) || "?", number, marks: note ? [] : marks,
            at: (Array.isArray(b.at) ? b.at : []).slice(0, 4).map(percent),
            // A closed agent has no numbers; anything else missing is "unknown", never 0.
            value: note ? "" : number !== null ? short(number) : clean(b.value) || "unknown",
            closed: Boolean(note),
            sentence: clean(b.sentence),
            per: Number(b.perMark) > 1 ? Number(b.perMark) : 1,
            failed: !note && marks.some((m) => m.tone === "failed" || m.broken),
        };
    });
    const warnings = s.warnings === null ? null : Number(s.warnings) || 0;
    return { label: clean(s.label) || "unknown", status: clean(s.status) || "unknown", access: clean(s.access), note, warnings,
        word: s.factsOnly === true ? "error" : "warning", blocks };
}

// ---------------------------------------------------------------- the grid

const blank = () => ({ ch: " ", fg: null, bg: null });

function canvas(columns, rows) {
    const grid = Array.from({ length: rows }, () => Array.from({ length: columns }, blank));
    // The only way text gets onto the grid: cut at the limit, and a wide character takes two cells.
    const put = (x, y, text, fg = null, limit = columns) => {
        if (y < 0 || y >= rows) return;
        let opening = ""; // an isolate takes no column, so it rides in a neighbour's cell
        let last = null;
        let open = false;
        // wrap and cut can part a pair: a line that starts inside one opens it again here, and is closed below.
        for (const ch of /^[^\u2068\u2069]*\u2069/.test(text) ? `\u2068${text}` : text) {
            const n = size(ch);
            if (!n) {
                if (ch === "\u2068") opening = ch;
                else if (open) {
                    last.ch += ch;
                    open = false;
                } else opening = "";
                continue;
            }
            if (x < 0 || x + n > Math.min(limit, columns)) break;
            const { bg } = grid[y][x];
            grid[y][x] = last = { ch: opening + ch, fg, bg };
            open = open || Boolean(opening);
            opening = "";
            if (n === 2) grid[y][x + 1] = { ch: "", fg, bg };
            x += n;
        }
        if (open) last.ch += "\u2069";
    };
    return { grid, put };
}

// ---------------------------------------------------------------- the chip

function frame({ grid, put }, w, h) {
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) grid[y][x].bg = INK.die;
    const edge = (x, y, ch) => put(x, y, ch, rgb(...hue(turnOf((x + 0.5) / w - 0.5, (y + 0.5) / h - 0.5), 1)));
    for (let x = 0; x < w; x++) {
        edge(x, 0, x === 0 ? "▗" : x === w - 1 ? "▖" : "▄");
        edge(x, h - 1, x === 0 ? "▝" : x === w - 1 ? "▘" : "▀");
    }
    for (let y = 1; y < h - 1; y++) {
        edge(0, y, "▐");
        edge(w - 1, y, "▌");
    }
}

// Each mark lands on at least one cell, and the worst one in it shows: failed, then
// bright, then line. A taller block means more lines in the same place.
function paintMarks({ put }, block, x, y, w, h) {
    if (w < 1 || h < 1) return;
    const cellsUsed = new Map();
    const span = (start, length, room) => {
        const from = Math.min(room - 1, Math.floor((percent(start) * room) / 100));
        return [from, Math.max(from + 1, Math.min(room, Math.floor(((percent(start) + percent(length)) * room) / 100)))];
    };
    // Tool columns stand apart: bars with a gap, where the box is wide enough for one.
    const tools = block.id === "tools";
    const lefts = [...new Set(tools ? block.marks.map((m) => percent(m.x)) : [])].sort((a, b) => a - b);
    const step = Math.min(3, Math.floor((w + 1) / lefts.length)); // Infinity capped to 3 without marks
    const crosses = new Map(); // row -> crosses already on it
    for (const mark of block.marks) {
        const bar = step >= 2 ? lefts.indexOf(percent(mark.x)) * step : -1;
        const [x0, x1] = bar >= 0 ? [bar, bar + step - 1] : span(mark.x, mark.w, w);
        const [y0, y1] = span(mark.y, mark.h, h);
        const failed = mark.broken || mark.tone === "failed";
        // Failures on one row get a cross each, side by side along the line.
        let cross = x0;
        if (failed && x1 - x0 > 2) {
            const n = crosses.get(y0) || 0;
            crosses.set(y0, n + 1);
            cross = x0 + ((2 + 3 * n) % (x1 - x0));
        }
        for (let j = y0; j < y1; j++) {
            for (let i = x0; i < x1; i++) {
                const cell = cellsUsed.get(j * w + i) || { rank: -1, count: 0 };
                const rank = failed ? (tools || i === cross ? 3 : 2) : mark.tone === "bright" ? 1 : 0;
                cellsUsed.set(j * w + i, { rank: Math.max(rank, cell.rank), count: cell.count + 1 });
            }
        }
    }
    // A tool column is a bar: a row holds 60 / h of its ticks, shown in eighths.
    const level = tools
        ? (count) => "▁▂▃▄▅▆▇█"[Math.min(8, Math.ceil((count * 8 * h) / 60)) - 1]
        : (count) => "▂▄▆"[Math.min(count, 3) - 1];
    for (const [at, { rank, count }] of cellsUsed) {
        const ch = rank === 3 ? "x" : rank === 2 ? "─" : rank === 1 ? "█" : level(count);
        put(x + (at % w), y + Math.floor(at / w), ch, rank >= 2 ? INK.failed : rank === 1 ? INK.bright : INK.line);
    }
}

function paintBlock(area, block, x0, y0, x1, y1, selected) {
    const [tl, across, tr, down, bl, br] = EDGES[selected ? "selected" : "plain"];
    const edge = selected ? INK.white : INK.edge;
    const inner = x1 - x0 - 2;
    if (inner < 1 || y1 - y0 < 3) return;
    area.put(x0, y0, tl + across.repeat(inner) + tr, edge);
    area.put(x0, y1 - 1, bl + across.repeat(inner) + br, edge);
    for (let y = y0 + 1; y < y1 - 1; y++) {
        area.put(x0, y, down, edge);
        area.put(x1 - 1, y, down, edge);
        // A closed agent is shaded: not empty like 0, and without the word of unknown.
        if (block.closed) area.put(x0 + 1, y, "░".repeat(inner), INK.edge, x1 - 1);
    }

    // The name sits in the top edge, with the number at its far end when there is room.
    const name = cut(block.name, inner);
    const room = inner - width(name);
    const air = room >= width(block.value) + 5 ? " " : "";
    area.put(x0 + 1, y0, `${air}${name}${air}`, selected ? INK.white : INK.name, x1 - 1);
    const ink = block.failed ? INK.failed : INK.white;
    let top = y0 + 1;
    if (block.value && room > width(block.value)) {
        area.put(x1 - 1 - width(block.value) - 2 * air.length, y0, `${air}${block.value}${air}`, ink, x1 - 1);
    } else if (block.value) {
        area.put(x0 + 1, top, cut(block.value, inner), ink, x1 - 1);
        top += 1;
    }
    paintMarks(area, block, x0 + 1, top, inner, y1 - 1 - top);
}

function chip(area, scene, w, h, selected) {
    frame(area, w, h);
    const margin = w >= 52 ? 2 : 1; // the frame, and a column of air when wide
    const across = (v) => margin + Math.round((Math.min(100, v) * (w - 2 * margin)) / 100);
    const down = (v) => 1 + Math.round((Math.min(100, v) * (h - 2)) / 100);
    const rects = new Map();
    for (const block of scene.blocks) {
        if (block.at.length < 4) continue;
        const [x, y, bw, bh] = block.at;
        rects.set(block.id, [across(x), down(y), across(x + bw), down(y + bh)]);
        paintBlock(area, block, ...rects.get(block.id), block.id === selected);
    }
    if (scene.note) note(area, scene.note, rects, w, h);
}

// A closed agent's words go inside a block, so they cross no edge; the middle of
// the die takes them only when no block can.
function note(area, words, rects, w, h) {
    const inside = ["goal", "result"].map((id) => rects.get(id)).filter(Boolean)
        .map(([x0, y0, x1, y1]) => [x0 + 1, y0 + 1, x1 - x0 - 2, y1 - y0 - 2]);
    for (const [x, y, wide, tall] of [...inside, [2, 1, w - 4, h - 2]]) {
        if (wide < 1 || tall < 1) continue;
        const lines = wrap(words, wide, 9);
        if (lines.length > tall || lines.join(" ") !== words) continue;
        const top = y + Math.floor((tall - lines.length) / 2);
        lines.forEach((line, i) => {
            const left = Math.floor((wide - width(line)) / 2);
            area.put(x, top + i, " ".repeat(left) + line + " ".repeat(wide - width(line) - left), INK.white);
        });
        return;
    }
}

// ---------------------------------------------------------------- words

const warned = ({ warnings, word }) => warnings === null ? `${word}s unknown`
    : `! ${short(warnings)} ${word}${warnings === 1 ? "" : "s"}`;

// The key beside or below the chip, and the whole drawing when there is no room
// for one: [text, colour] per line. It stands on the terminal's own background,
// which may be white, so only failures get a colour.
function words(scene, max, selected, keep = () => true) {
    const out = [[cut(scene.label, max), null]];
    const state = scene.access && scene.access !== "open" ? `${scene.status}, ${scene.access}` : scene.status;
    out.push([cut(state, max), null]);
    for (const line of scene.note ? wrap(scene.note, max, 3) : []) out.push([line, null]);
    if (scene.warnings !== 0) out.push([cut(warned(scene), max), INK.failed]);
    out.push(["", null]);
    for (const block of scene.blocks) {
        const chosen = block.id === selected;
        // ">" is the selection and "x" a failure, so neither needs colour.
        const head = `${chosen ? ">" : " "}${block.failed ? "x" : " "} ${block.name} ${block.value}`.trimEnd();
        out.push([cut(head, max), block.failed ? INK.failed : null]);
        if (!keep(block) || scene.note) continue;
        // What a mark stands for is never cut off: it gets its own line when the sentence is long.
        const per = block.per > 1 ? `(1 mark = ${short(block.per)})` : "";
        let lines = wrap(`${block.sentence} ${per}`.trim(), max - 3, block.id === "result" ? 4 : 2);
        if (per && !lines.join(" ").includes(per)) lines = [...wrap(block.sentence, max - 3, 1), cut(per, max - 3)];
        for (const line of lines.filter(Boolean)) out.push([cut(`   ${line}`, max), null]);
    }
    return out;
}

// Whether a window holds the chip, and below it at least the row that names the agent.
const fits = (columns, rows) => columns >= MIN_CHIP && rows >= MIN_ROWS + (columns >= BESIDE ? 0 : 1);

const whole = (value, max) => Math.max(1, Math.min(max, Math.floor(Number(value)) || 1));

// plain: the list instead of the chip, whatever the size.
function cells(scene, { columns, rows, selected, plain = false } = {}) {
    const wide = whole(columns, 500);
    const tall = whole(rows, 500);
    const area = canvas(wide, tall);
    const data = read(scene);
    // Where the whole key does not fit, sentences go before blocks do: first all but the selected
    // block's and RESULT's, then every one.
    const list = (x, y, max) => {
        const some = (b) => b.id === selected || b.id === "result";
        let lines = words(data, max, selected);
        for (const keep of [some, () => false]) if (y + lines.length > tall) lines = words(data, max, selected, keep);
        lines.forEach(([text, fg], i) => area.put(x, y + i, text, fg));
    };
    if (plain || wide < MIN_CHIP || tall < MIN_ROWS) {
        list(0, 0, wide);
        return area.grid;
    }
    const beside = wide >= BESIDE;
    const room = Math.min(MAX_CHIP, beside ? wide - 30 : wide);
    // Below the chip, three rows stay for the label, status and warnings.
    const free = beside ? tall : Math.max(MIN_ROWS, tall - 3);
    const w = Math.max(MIN_CHIP, Math.min(room, 2 * free));
    const h = Math.max(MIN_ROWS, Math.min(free, Math.round(w / 2)));
    chip(area, data, w, h, selected);
    if (beside) list(w + 2, 1, wide - w - 2);
    else if (tall >= h + 3) list(1, tall > h + 3 ? h + 1 : h, wide - 1);
    else if (tall > h) {
        // Too little for the key: who it is, its state and its warnings on one row.
        const parts = [data.label, data.status, data.warnings !== 0 && warned(data)].filter(Boolean);
        area.put(1, h, cut(parts.join(", "), wide - 1), data.warnings !== 0 ? INK.failed : null);
    }
    return area.grid;
}

// ---------------------------------------------------------------- printing

// Terminal.app and others without 24-bit colour get the nearest of the 256.
function code(color, layer, mode) {
    const parts = [color >> 16, (color >> 8) & 255, color & 255];
    if (mode === "truecolor") return `\x1b[${layer};2;${parts.join(";")}m`;
    if (color === 0) return `\x1b[${layer};5;16m`; // black, not the darkest grey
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
        if (color === "none") return row.map((cell) => cell.ch).join("");
        let last = "";
        let text = "";
        for (const { ch, fg, bg } of row) {
            const style = (fg === null ? "" : code(fg, 38, color)) + (bg === null ? "" : code(bg, 48, color));
            if (ch && style !== last) {
                text += `\x1b[0m${style}`;
                last = style;
            }
            text += ch;
        }
        return `${text}\x1b[0m`;
    }).join("\n");
}

module.exports = { cells, ansi, fits };
