"use strict";
// New terminal: the four views in a terminal of their own, characters only. One snapshot is held in memory, so a key
// reads no log. It uses the other screen and raw mode, and leaves both as they were however it ends.
const { answerOf, BASE } = require("./scene.js");
const { screenOf, chipSize } = require("./flameCells.js");
const { ansi } = require("./cells.js");
const words = require("./words.js");
const { FactsError } = require("../trace/factsCheck.js");

const ENTER = "\x1b[?1049h\x1b[?25l";
const LEAVE = "\x1b[?25h\x1b[?1049l";
const CLEAR = "\x1b[H\x1b[2J";
const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
const VIEW_KEYS = { a: "agents", f: "flame", l: "timeline", s: "steps" };
const sentence = (reason) => new FactsError(reason).message || new FactsError("failed").message;
const reasonOf = (err) => err instanceof FactsError ? err.reason : "failed";

// SSH drops COLORTERM, but these two name themselves in TERM.
function colors(env) {
    if (env.NO_COLOR)
        return "none";
    return /truecolor|24bit/i.test(env.COLORTERM || "") || /^xterm-(ghostty|kitty)$/.test(env.TERM || "") ? "truecolor" : "256";
}

function viewOf(snapshot, state, head, columns, rows, before) {
    const made = answerOf(snapshot, state, chipSize(columns, rows, state.view), before);
    made.head = head;
    return made;
}

// Lines of at most `columns`, cut between words where there is a space.
const wrapped = (text, columns) => text.match(new RegExp(`.{1,${columns}}(?= |$)|.{1,${columns}}`, "g")).map((l) => l.trim());

async function once({ build, check, head, stdout }) {
    try {
        const snapshot = await build({ have: 0 });
        const allowed = check(snapshot);
        if (allowed !== "same")
            return void stdout.write(`${sentence(allowed)}\n`);
        const columns = stdout.columns || 80;
        const made = viewOf(snapshot, BASE, head, columns, 45);
        stdout.write(`${ansi(screenOf(made, { columns, rows: 60 }))}\n`);
        stdout.write(made.notices.map((n) => `${n}\n`).join(""));
    }
    catch (err) {
        stdout.write(`${sentence(reasonOf(err))}\n`);
    }
}

async function runTerminal({ build, check, head, stdin, stdout, env = process.env, proc = process, every = 10000, idle = 6 * every }) {
    if (!stdout.isTTY) {
        await once({ build, check, head, stdout });
        return 0;
    }
    const color = colors(env);
    let snapshot = null;
    let before = null; // the overview of the reading before, until it has been drawn once
    let shown = null; // the answer on screen
    let state = { ...BASE };
    let gone = "";
    let cursor = -1;
    let keys = false;
    let info = false; // the notices behind the small "i"
    let isBuilding = false;
    let readAt = 0; // when the revision was last asked for
    let isOver = false;
    let finish;
    let timer;
    const done = new Promise((resolve) => { finish = resolve; });
    const handlers = [];
    const listen = (on, name, handler) => {
        on.on(name, handler);
        handlers.splice(handlers.length, 0, () => on.removeListener(name, handler));
    };

    function end(code) {
        if (isOver)
            return;
        isOver = true;
        clearInterval(timer);
        handlers.forEach((off) => off());
        stdin.setRawMode?.(false);
        stdin.pause();
        // A closed output takes this or not; raw mode is left already.
        try {
            stdout.write(LEAVE);
        }
        catch {
            // Nothing to restore it on.
        }
        finish(code);
    }
    // An error of our own ends it, without its words.
    const guarded = (fn) => (...args) => {
        try {
            return fn(...args);
        }
        catch {
            end(1);
        }
    };

    function say(text) {
        snapshot = null;
        shown = null;
        stdout.write(`${CLEAR}${text}`);
    }

    function draw() {
        if (isOver || !snapshot)
            return;
        const allowed = check(snapshot);
        if (allowed !== "same") {
            say(sentence(allowed));
            state = { ...BASE };
            if (allowed === "changed")
                load(0);
            return;
        }
        const columns = stdout.columns || 80;
        const rows = stdout.rows || 24;
        shown = viewOf(snapshot, state, head, columns, rows, before);
        before = null;
        state = shown.state;
        shown.gone = shown.gone || gone;
        cursor = Math.min(cursor, shown.rows.length - 1);
        // As on the page: a small "i" with the number of notices in the last line. The keys show them too.
        const count = shown.notices.length;
        const said = count ? [`i ${count}`, ...(info && !keys ? shown.notices.flatMap((n) => wrapped(n, columns)) : [])] : [];
        // A frame higher than the terminal would scroll, and some terminals keep what scrolled off past a clear.
        const mark = said.slice(0, Math.max(1, rows - 2));
        const screen = ansi(screenOf(shown, { columns, rows: rows - mark.length, keys, cursor }), { color });
        stdout.write(CLEAR + [screen, ...mark].join("\n").replaceAll("\n", "\r\n"));
    }

    // One reading at a time.
    async function load(have) {
        if (isBuilding || isOver)
            return;
        isBuilding = true;
        readAt = Date.now();
        try {
            const fresh = await build({ have });
            if (isOver || fresh.same)
                return;
            if (snapshot) {
                const side = (s, id) => ({ overview: s.overview, flame: s.flame,
                    trace: s.traces.find((t) => t.agent === (id || "main")) || null });
                // Numbers can move, whatever the two revisions say.
                const old = { ...side(snapshot, state.agent), overview: { ...snapshot.overview, revision: -1 } };
                const { agent } = words.carry({ ...state, step: 0 }, old, side(fresh, state.agent)).state;
                const moved = words.carry(state, old, side(fresh, agent));
                state = moved.state;
                gone = moved.isGone ? words.GONE : "";
            }
            before = snapshot?.overview ?? null;
            snapshot = fresh;
            guarded(draw)();
        }
        catch (err) {
            if (!isOver) {
                state = { ...BASE };
                say(sentence(reasonOf(err)));
            }
        }
        finally {
            isBuilding = false;
        }
    }

    function open(go) {
        if (!go)
            return;
        state = go;
        gone = "";
        cursor = -1;
        draw();
    }

    function press(key) {
        if (key === "q" || key === "\x03")
            return end(0);
        if (key === "r")
            return void load(0);
        if (!shown)
            return;
        const rows = shown.rows.length;
        if (Object.hasOwn(VIEW_KEYS, key)) {
            const view = VIEW_KEYS[key];
            // Each view opens on the whole session, except Steps, which opens on one agent.
            open({ ...BASE, view, measure: state.measure, agent: view === "steps" ? state.agent : null });
        }
        else if (/^[1-8]$/.test(key))
            open(shown.rows[Number(key) - 1]?.go);
        else if (key === "\r" || key === "\n")
            open(shown.rows[cursor]?.go);
        else if (key === "b" || key === "\x1b")
            open(shown.back);
        else if (key === "j" || key === "\x1b[6~")
            open(shown.down);
        else if (key === "k" || key === "\x1b[5~")
            open(shown.up);
        else if (key === "t" && state.view === "flame")
            open({ ...state, measure: state.measure === "tokens" ? "time" : "tokens", part: "", at: 0 });
        else if (key === "x" && shown.hasFailed)
            open({ ...state, only: state.only ? "" : "failed", step: 0, at: 0 });
        else if (key === "i") {
            info = !info;
            draw();
        }
        else if (key === "?") {
            keys = !keys;
            draw();
        }
        else if (rows && (key === "\x1b[A" || key === "\x1b[B")) {
            cursor = key === "\x1b[B" ? (cursor + 1) % rows : (Math.max(cursor, 0) + rows - 1) % rows;
            draw();
        }
    }

    // Before the other screen is entered, so that nothing can end this and leave it.
    listen(stdout, "error", () => end(0));
    for (const [signal, code] of Object.entries(SIGNALS))
        listen(proc, signal, () => end(code));
    stdout.write(ENTER);
    stdin.setRawMode?.(true);
    stdin.setEncoding?.("utf8");
    listen(stdin, "data", guarded((data) => {
        // One read can hold several keys.
        for (const key of String(data).match(/\x1b\[[0-9;]*[~A-Za-z]|\x1bO[A-Za-z]|[\s\S]/g) || [])
            if (!isOver)
                press(key.replace(/^\x1bO/, "\x1b["));
    }));
    listen(stdin, "end", () => end(0));
    listen(stdout, "resize", guarded(draw));
    timer = setInterval(guarded(() => {
        if (!snapshot)
            return void load(0);
        const allowed = check(snapshot);
        if (allowed !== "same")
            return draw();
        // A session that is not running can go on: its revision is asked for too, at a slower pace.
        if (snapshot.overview.session.running || Date.now() - readAt >= idle)
            load(snapshot.ticking ? 0 : snapshot.revision);
    }), every);
    stdin.resume();
    load(0);
    return done;
}

module.exports = { runTerminal };
