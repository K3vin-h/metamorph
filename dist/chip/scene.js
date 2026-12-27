"use strict";
// What one view of one snapshot holds, for the pane and the separate terminal: State, flame.js, layout.js and
// words.js put together. Every row and block carries the state it leads to, so a view only draws.
const flameApi = require("./flame.js");
const layout = require("./layout.js");
const words = require("./words.js");

const VIEWS = ["agents", "flame", "timeline", "steps"];
const BASE = Object.freeze({ view: "agents", agent: null, part: "", step: 0, measure: "time", only: "", at: 0 });
const PARTS = ["Tools", "Context", "Files", "Skills", "Errors", "Checks"];
// Rows on a page: below the chip in Agents, else the whole list.
const PAGE = { agents: 6, flame: words.PAGE, timeline: words.PAGE, steps: words.PAGE };
const NAME_MOST = 16; // columns of a name before a line of the timeline
const SPARKS = "▁▂▃▄▅▆▇█";

// A room's `most` decides which blocks share one. A path made in another room is followed with a `most` that makes its
// blocks; 0 and less are no room.
const MOSTS = [64, 48, 32, 24, 16, 12, 8, 6, 4, 3, 2, 1];

// The blocks that a path of keys opens, as far as it can be followed.
function opened(flame, overview, part, room) {
    const keys = part ? part.split("/") : [];
    let best = { only: null, label: "", path: "", depth: 0, most: room };
    for (const most of keys.length ? [room, ...MOSTS] : []) {
        if (most < 1)
            continue;
        let only = null;
        let label = "";
        let depth = 0;
        for (const key of keys) {
            const found = flameApi.agentsOf(flame, overview, { most, only }).find((b) => b.key === key);
            if (!found || found.agents.length < 2)
                break;
            only = found.agents;
            label = found.label;
            depth++;
        }
        if (depth > best.depth)
            best = { only, label, path: keys.slice(0, depth).join("/"), depth, most };
        if (depth === keys.length)
            break;
    }
    return best;
}

// The agents of a running session with more steps than in `before`, the overview of the reading before this one.
// `before` can come from stdin: only its numbers are compared.
function steppedSince(overview, before) {
    if (!before || !overview.session.running)
        return new Set();
    const had = new Map(before.agents.map((a) => [a?.id, a?.steps]));
    return new Set(overview.agents.filter((a) => a.steps > (had.get(a.id) ?? Infinity)).map((a) => a.id));
}

// The chip of the Agents view: places in character cells inside a frame, their words, and where each block leads.
function chipOf({ flame, overview }, state, { columns, rows }, stepped) {
    const space = layout.cellsSpace(columns, rows);
    const row = state.agent && overview.agents.find((a) => a.id === state.agent);
    let places;
    let blocks;
    let lit = []; // the blocks whose art is drawn brighter, once
    if (row) {
        const parts = words.partsOf(row);
        places = layout.partsChip(parts, space);
        blocks = parts.map((p) => ({ key: p.key, label: p.name, go: { ...BASE, agent: row.id, part: p.key } }));
    }
    else {
        const most = layout.most(space);
        const { only, path } = opened(flame, overview, state.part, most);
        const made = flameApi.agentsOf(flame, overview, { most, only });
        places = layout.chipOf(made, space);
        lit = made.filter((b) => b.agents.some((id) => stepped.has(id))).map((b) => b.key);
        blocks = made.map((b) => ({
            key: b.key, label: b.label,
            go: b.agents.length > 1 ? { ...BASE, part: path ? `${path}/${b.key}` : b.key } : { ...BASE, agent: b.agents[0] },
        }));
    }
    const selected = row && state.part ? state.part : null;
    places = places.map((p) => ({
        ...p, x: p.x + 1, y: p.y + 1, isLit: lit.includes(p.key),
        art: p.art.map((a) => ({ ...a, x: a.x + 1, y: a.y + 1 })),
        words: p.words.map((w) => ({ ...w, x: w.x + 1, y: w.y + 1 })),
    }));
    return {
        columns, rows, places, selected, isLit: lit.length > 0,
        words: places.flatMap((p) => p.words.map((w) => ({
            key: p.key, text: w.text, col: w.x, row: w.y,
            tone: selected && p.key !== selected ? "dim" : w.tone, isBold: w.isBold,
        }))),
        // In a very small room a block can have no place.
        blocks: blocks.flatMap((b) => {
            const at = places.find((p) => p.key === b.key);
            return at ? [{ ...b, col: at.x, row: at.y, w: at.w, h: at.h }] : [];
        }),
    };
}

const paneRow = (row) => ({ ...row, detail: [] });

// Every row of a view, also of the lists that words.js pages itself.
function allRows(data, state) {
    const made = words.detailsOf(data, { ...state, at: 0, whole: true });
    // One agent's list past a page: what follows is in its Steps.
    const beyond = made.more.find((m) => m.go.view !== state.view);
    return { details: made, rows: made.rows.map(paneRow), beyond };
}

// ---- the timeline ----

const nameColumns = (columns) => Math.min(NAME_MOST, Math.max(8, Math.floor(columns / 3)));

function lineSegments(cells) {
    const out = [];
    for (const [text, tone] of cells) {
        const last = out[out.length - 1];
        if (last && last.tone === tone)
            last.text += text;
        else
            out.push({ text, tone });
    }
    return out;
}

// One agent's row of the graph as characters.
function graph(line, row, width, chosen) {
    const cells = Array.from({ length: width }, () => [" ", "gray"]);
    const column = (x) => Math.max(0, Math.min(width - 1, Math.round(x)));
    for (const w of line.waits)
        cells[column(w.x + w.w / 2)] = ["┊", "gray"];
    // Tool bars go last, so that they win over thinking in the same column.
    for (const bar of [...row.bars].sort((a, b) => (a.gray ? 0 : 1) - (b.gray ? 0 : 1))) {
        const tone = chosen ? (bar.key === chosen ? "white" : "dim") : bar.gray ? "gray" : "white";
        const from = column(Math.floor(bar.x));
        for (let x = from; x < Math.max(from + 1, column(Math.round(bar.x + bar.w))); x++)
            cells[x] = [bar.gray ? "─" : "━", tone];
    }
    for (const fail of row.fails)
        cells[column(Math.floor(fail.x))] = ["x", "bad"];
    return cells;
}

// The time axis: a time at each mark, and below it what the waits were.
function axis(line, width, left) {
    const place = (list) => {
        const chars = Array(width).fill(" ");
        let free = 0;
        for (const { x, text } of list) {
            const at = Math.max(free, Math.min(width - text.length, Math.round(x)));
            if (at < 0 || at + text.length > width)
                continue;
            chars.splice(at, text.length, ...text);
            free = at + text.length + 1;
        }
        return [{ text: " ".repeat(left) + chars.join(""), tone: "gray" }];
    };
    const out = [place(line.marks.map((m) => ({ x: m.x, text: words.at(m.ms) })))];
    if (line.waits.length)
        out.push(place(line.waits.map((w) => ({ x: w.x + w.w / 2 - w.what.length / 2, text: w.what }))));
    return out;
}

function timelineLines(line, rows, columns, chosen) {
    const left = nameColumns(columns);
    const width = columns - left;
    const out = rows.map((row) => {
        const name = `${"  ".repeat(Math.min(2, row.depth))}${row.name}`;
        return [{ text: words.cutName(name, left - 1).padEnd(left), tone: "name" }, ...lineSegments(graph(line, row, width, chosen))];
    });
    return [...out, ...axis(line, width, left)];
}

// The growth of the context, one column per request or per few of them.
function spark(contexts, columns) {
    const width = Math.min(columns, contexts.length);
    const top = contexts.reduce((n, v) => Math.max(n, v || 0), 1);
    return Array.from({ length: width }, (_, i) => {
        const part = contexts.slice(Math.floor(i * contexts.length / width), Math.floor((i + 1) * contexts.length / width));
        const value = part.reduce((n, v) => Math.max(n, v ?? -1), -1);
        return value < 0 ? " " : SPARKS[Math.min(7, Math.floor(value * 8 / top))];
    }).join("");
}

// ---- one view ----

// Takes out of the state what the snapshot no longer holds, and says whether something was lost.
function settle(snapshot, asked, size, line) {
    const { flame, overview } = snapshot;
    const state = { ...BASE, ...asked };
    let isGone = false;
    const lost = (o) => { Object.assign(state, o); isGone = true; };
    if (!VIEWS.includes(state.view))
        state.view = "agents";
    if (state.agent !== null && !overview.agents.some((a) => a.id === state.agent))
        lost({ agent: null, part: "", step: 0 });
    const trace = snapshot.traces.find((t) => t.agent === (state.agent || "main")) || null;
    if (state.step && !(trace && trace.steps || []).some((s) => s.n === state.step))
        lost({ step: 0 });
    if (state.part) {
        if (state.view === "agents" && state.agent) {
            if (!PARTS.includes(state.part))
                lost({ part: "" });
        }
        else if (state.view === "agents" && words.sharedPart(overview, state.part) !== null) {
            const part = words.sharedPart(overview, state.part);
            if (part !== state.part)
                lost({ part });
        }
        else if (state.view === "agents") {
            const most = layout.most(layout.cellsSpace(size.columns, size.rows));
            const { path } = opened(flame, overview, state.part, most);
            if (path !== state.part)
                lost({ part: path });
        }
        else if (state.view === "flame") {
            const root = flameApi.totalsOf(flame, overview, state.measure);
            if (!flameApi.findBox(root, state.part))
                lost({ part: "" });
            else if (state.part === root.key)
                state.part = "";
        }
        else if (state.view === "timeline") {
            const found = /^(.+)@(\d+)$/.exec(state.part);
            const bar = found && flameApi.barOf(line, found[1], Number(found[2]));
            if (bar)
                Object.assign(state, { agent: found[1], part: bar.key });
            else
                lost({ part: "" });
        }
        else
            state.part = "";
    }
    if (state.view === "flame") {
        const box = state.part && flameApi.findBox(flameApi.totalsOf(flame, overview, state.measure), state.part);
        state.agent = box && box.kind !== "small" && !box.key.startsWith("all") ? box.agents[0] : null;
    }
    return { state, isGone };
}

// `size` is the room of the chip and of the lines. Without it the program that shows them has no room for a chip.
function answerOf(snapshot, asked, size, before) {
    const { flame, overview } = snapshot;
    // Lines of the timeline need a name and a column or two; a narrower screen cuts them.
    const columns = Math.max(11, size.columns);
    const line = flameApi.inOrder(flame, overview, { width: columns - nameColumns(columns), smallest: 1, gap: 3 });
    const { state, isGone } = settle(snapshot, asked, size, line);
    const trace = snapshot.traces.find((t) => t.agent === (state.agent || "main")) || null;
    const room = size.rows ? layout.most(layout.cellsSpace(columns, size.rows)) : Infinity;
    // words.js follows an open group's path with this `most`.
    const most = state.view === "agents" && !state.agent ? opened(flame, overview, state.part, room).most : room;
    const data = { flame, overview, trace, line, most,
        box: state.view === "flame" ? flameApi.totalsOf(flame, overview, state.measure) : null };
    let { details, rows, beyond } = allRows(data, state);
    let { title, sub } = details;
    let back = details.back ? details.back.go : null;
    let lines = null;
    const links = [];
    const notes = [details.note];
    let pageSize = PAGE[state.view];
    const agent = overview.agents.find((a) => a.id === state.agent) || null;

    if (state.view === "timeline") {
        const chosen = state.part ? line.rows.find((r) => r.agent === state.agent) : null;
        if (chosen) {
            lines = timelineLines(line, [chosen], columns, state.part);
            back = { ...BASE, view: "timeline", agent: chosen.agent };
        }
        else if (agent) {
            const own = line.rows.find((r) => r.agent === agent.id);
            title = agent.name;
            back = { ...BASE, view: "timeline" };
            rows = own.bars.map((bar) => ({ key: bar.key, label: words.barLine(bar, agent.name), text: "", end: "", bar: null,
                tone: bar.failed ? "bad" : "plain", go: { ...BASE, view: "timeline", agent: agent.id, part: bar.key }, detail: [] }));
            lines = timelineLines(line, [own], columns);
        }
        else {
            rows = overview.agents.map((a) => ({ key: a.id, label: a.name, text: "", end: "", bar: null, tone: "plain",
                go: { ...BASE, view: "timeline", agent: a.id }, detail: [] }));
            const from = Math.floor(Math.min(state.at, Math.max(0, rows.length - 1)) / pageSize) * pageSize;
            state.at = from;
            lines = timelineLines(line, line.rows.slice(from, from + pageSize), columns);
        }
    }
    else if (state.view === "steps") {
        back = agent ? { ...BASE, agent: agent.id } : null;
        const open = state.step ? rows.findIndex((r) => r.label === String(state.step)) : -1;
        if (open >= 0) {
            const bits = words.bits(trace, state.step).map((b) => `${b.label} ${b.value}`).join(", ");
            rows[open].detail = [...words.meaning(trace, state.step, overview), bits].filter(Boolean);
            links.splice(0, 0, ...words.links(trace, state.step, overview).map((l, i) => (
                { key: `link ${i}`, label: l.label, text: "", end: "", bar: null, tone: "plain", go: l.go, detail: [] })));
            pageSize -= links.length;
            if (open < state.at || open >= state.at + pageSize)
                state.at = open - open % pageSize;
        }
        const turns = new Map((trace && trace.steps || []).map((s) => [String(s.n), s.turn]));
        rows.forEach((r, i) => {
            const turn = turns.get(r.label);
            if (turn > 1 && i > 0 && turns.get(rows[i - 1].label) !== turn && state.only !== "failed")
                r.head = words.turn(turn);
        });
    }
    else if (state.view === "agents" && state.part === "Context" && agent && agent.contexts && agent.contexts.length)
        lines = [[{ text: spark(agent.contexts, columns), tone: "name" }]];

    const total = rows.length;
    const at = Math.max(0, Math.min(state.at, total - 1));
    state.at = at;
    // The link to the shared files stands under the first page of All agents, and takes one of its rows.
    const files = state.view === "agents" && !agent && at === 0 && details.more.find((m) => m.go.part === "files");
    if (files)
        pageSize -= 1;
    let shown = rows.slice(at, at + pageSize);
    if (state.view === "steps") {
        // The open step's links stand under it, and a page holds them too.
        shown = shown.map((r) => ({ ...r, go: { ...r.go, at } }));
        const open = shown.findIndex((r) => r.detail.length);
        if (open >= 0)
            shown.splice(open + 1, 0, ...links);
    }
    if (files)
        shown = [...shown, { key: "files", label: files.label, text: "", end: "", bar: null, tone: "plain", go: files.go, detail: [] }];
    const move = (to) =>({ ...state, at: to, step: 0 });
    let down = at + pageSize < total ? move(at + pageSize) : null;
    if (beyond) {
        notes.splice(notes.length, 0, beyond.label);
        down = down || beyond.go;
    }
    return {
        revision: overview.revision, running: overview.session.running, ticking: Boolean(snapshot.ticking),
        state, gone: isGone ? words.GONE : "", status: words.status(overview), title, sub, nums: details.nums, rows: shown,
        more: total > pageSize ? { at, shown: Math.min(pageSize, total - at), total } : null,
        note: notes.filter(Boolean).join(" "),
        // An open step closes first.
        back: state.view === "steps" && state.step ? { ...state, step: 0 } : back, up: at > 0 ? move(Math.max(0, at - pageSize)) : null, down,
        // Too small a room holds no block beside main, and so no chip.
        chip: state.view === "agents" && size.rows && room > 0 ? chipOf(data, state, size, steppedSince(overview, before)) : null,
        lines, notices: words.info(overview),
        hasFailed: state.view === "steps" && (state.only === "failed" || Boolean(trace && (trace.steps || []).some(words.isFailed))),
    };
}

module.exports = { answerOf, BASE, VIEWS };
