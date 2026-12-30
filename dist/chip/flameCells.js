"use strict";
// One answer of scene.js as a screen of characters, for the separate terminal: the four views' names, the chip or
// the lines of the timeline, and the details with their rows and bars.
const { canvas, chipCells, INK } = require("./cells.js");
const { cutName } = require("./words.js");

const TABS = [["agents", "Agents"], ["flame", "Flame graph"], ["timeline", "Timeline"], ["steps", "Steps"]];
const KEYS = "a agents  f flame  l timeline  s steps  1-8 open  arrows Enter  b back  j k more  "
    + "t time/tokens  x failed  r again  i notices  ? keys  q quit";
const BESIDE = 96; // from here the chip stands to the right of the details
const BAR = 12;
const TONES = { gray: INK.line, white: INK.strong, bad: INK.bad, dim: INK.dim, name: INK.white };

// The room for the chip in a screen of this size; 0 rows when there is none. The other views use the whole width.
function chipSize(columns, rows, view = "agents") {
    // A line of the timeline stands behind the number of its row.
    if (view !== "agents" || columns < 36 || rows < 14)
        return { columns: view === "timeline" ? columns - 4 : columns, rows: 0 };
    if (columns >= BESIDE) {
        const wide = Math.min(64, columns - 48);
        return { columns: wide, rows: Math.min(rows - 3, Math.round(wide / 2)) };
    }
    const wide = Math.min(columns, 64);
    return { columns: wide, rows: Math.min(Math.round(wide / 2), Math.max(10, rows - 15)) };
}

const cut = (text, max) => text.length <= max ? text : max < 3 ? "" : `${text.slice(0, max - 2)}..`;

function wrap(text, max) {
    const out = [];
    let line = "";
    for (const word of text.split(" ")) {
        if (line && line.length + 1 + word.length > max) {
            out.push(line);
            line = "";
        }
        line = cut(line ? `${line} ${word}` : word, max);
    }
    return line ? [...out, line] : out;
}

// A line is a list of [text, colour].
const plain = (text, max, fg = null) => wrap(text, max).map((line) => [[line, fg]]);

function rowLines(row, i, { columns, labelWide, cursor }) {
    const head = `${cursor === i ? ">" : " "}${i + 1}) `;
    const ink = row.tone === "bad" ? INK.bad : null;
    const detail = row.detail.flatMap((text) => plain(text, columns - 4, INK.gray)).map((line) => [["    ", null], ...line]);
    const above = row.head ? [[[row.head, INK.line]]] : [];
    // A row that is only words may run on: an agent's bar in the timeline, or a link.
    if (!row.text && !row.end && row.bar === null) {
        const [first = [["", null]], ...rest] = plain(row.label, columns - head.length, ink);
        return [...above, [[head, ink], ...first], ...rest.map((line) => [[" ".repeat(head.length), null], ...line]), ...detail];
    }
    const label = cutName(row.label, labelWide).padEnd(labelWide);
    let room = columns - head.length - label.length - 1;
    const end = cut(row.end, room - 1); // a space stands on each side of an empty middle
    room -= end.length + (end ? 1 : 0);
    const barOf = (hasText) => row.bar === null || room < 8 ? 0 : Math.min(BAR, hasText ? (room + 1) >> 1 : room);
    const spaceBeside = (bar) => Math.max(0, room - bar - (bar ? 1 : 0));
    // Words that are never to be cut stand under their row when they don't fit in it, and the bar keeps its width.
    const isUnder = row.isWhole && row.text.length > spaceBeside(barOf(true));
    const bar = barOf(Boolean(row.text) && !isUnder);
    const filled = bar ? Math.round(row.bar * bar) : 0;
    const space = spaceBeside(bar);
    const under = isUnder ? plain(row.text, columns - 4, INK.gray).map((line) => [["    ", null], ...line]) : [];
    const text = cutName(isUnder ? "" : row.text, space).padEnd(space);
    return [...above, [[head, ink], [`${label} `, ink], [bar && text ? `${text} ` : text, INK.gray],
        ["━".repeat(filled), INK.strong], ["─".repeat(bar - filled), INK.dim], [end ? ` ${end}` : "", ink ?? INK.gray]], ...under, ...detail];
}

function detailLines(answer, columns, cursor, graph) {
    const out = [];
    if (answer.back)
        out.push([["< Back", INK.gray]]);
    out.push(...plain(answer.title, columns, INK.white), ...plain(answer.sub, columns, INK.gray));
    let used = 0;
    for (const { value, label } of answer.nums) {
        const long = value.length + label.length + 1;
        if (!used || used + 3 + long > columns) {
            out.push([]);
            used = -3;
        }
        out[out.length - 1].push([used < 0 ? "" : "   ", null], [`${value} `, INK.white], [label, INK.gray]);
        used += 3 + long;
    }
    const { state, rows } = answer;
    const isOverview = state.view === "timeline" && !state.agent && !state.part;
    let focus = null; // [first, after]: the lines of the chosen or opened row
    if (isOverview && cursor >= 0)
        focus = [out.length + cursor, out.length + cursor + 1];
    // The timeline's graph stands above its rows; the growth of the context below them.
    if (state.view === "timeline")
        out.push(...graph);
    // In the timeline's overview the lines of the agents are the rows.
    if (!isOverview) {
        const labelWide = Math.min(Math.floor(columns * 0.45), rows.reduce((n, r) => r.text || r.end || r.bar !== null
            ? Math.max(n, r.label.length) : n, 1));
        rows.forEach((row, i) => {
            const made = rowLines(row, i, { columns, labelWide, cursor });
            if (i === cursor || (cursor < 0 && row.detail.length))
                focus = [out.length + (row.head ? 1 : 0), out.length + made.length];
            out.push(...made);
        });
    }
    if (state.view !== "timeline")
        out.push(...graph);
    if (answer.more)
        out.push([[`${answer.more.at + 1}-${answer.more.at + answer.more.shown} of ${answer.more.total}`, INK.line]]);
    for (const text of [answer.note, answer.gone])
        if (text)
            out.push(...plain(text, columns, INK.line));
    return { lines: out, focus };
}

function screenOf(answer, { columns, rows, keys = false, cursor = -1 }) {
    const { grid, put } = canvas(columns, rows);
    const write = (x, y, line) => line.reduce((at, [text, fg]) => put(at, y, text, fg), x);

    let x = 0;
    for (const [view, name] of TABS) {
        const isHere = answer.state.view === view;
        x = put(x, 0, isHere ? `[${name}]` : ` ${name} `, isHere ? INK.white : INK.gray);
    }
    if (x + answer.status.length < columns)
        put(columns - answer.status.length, 0, answer.status, INK.gray);
    put(0, 1, cut(answer.head || "", columns), INK.line);

    const help = keys ? [...plain(KEYS, columns, INK.gray), ...answer.notices.flatMap((n) => plain(n, columns, INK.line))] : [];
    const bottom = Math.max(2, rows - help.length);
    const chip = answer.chip && chipCells(answer.chip, { words: true });
    const isBeside = chip && columns >= BESIDE;
    let y = 2;
    let wide = columns;
    if (isBeside) {
        wide = columns - answer.chip.columns - 2;
        chip.forEach((row, j) => {
            if (j + 2 < bottom)
                row.forEach((cell, i) => { grid[j + 2][wide + 2 + i] = cell; });
        });
    }
    else if (chip) {
        for (const row of chip) {
            if (y < bottom)
                row.forEach((cell, i) => { grid[y][i] = cell; });
            y++;
        }
    }

    const isOverview = answer.state.view === "timeline" && !answer.state.agent && !answer.state.part;
    const graph = (answer.lines || []).map((line, i) => {
        const number = isOverview && i < answer.rows.length ? `${cursor === i ? ">" : " "}${i + 1}) ` : "    ";
        return [[number, null], ...line.map((s) => [s.text, TONES[s.tone]])];
    });
    const { lines, focus } = detailLines(answer, wide, cursor, graph);
    // Too short a terminal: what stands above the chosen or opened row is left out until that row shows.
    for (const line of lines.slice(focus ? Math.max(0, Math.min(focus[0], focus[1] - (bottom - y))) : 0)) {
        if (y >= bottom)
            break;
        write(0, y++, line);
    }
    let used = Math.max(y, isBeside ? Math.min(bottom, chip.length + 2) : 0);
    for (const line of help)
        write(0, used++, line);
    return grid.slice(0, Math.min(rows, used));
}

module.exports = { screenOf, chipSize };
