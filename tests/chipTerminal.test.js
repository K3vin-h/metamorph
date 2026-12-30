"use strict";
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");
const { runTerminal } = require("../dist/chip/terminal.js");
const { FactsError } = require("../dist/trace/factsCheck.js");

const made = require("../dist/chip/demo.json");
const demo = (o = {}, edit = (x) => x) => ({ ...JSON.parse(edit(JSON.stringify(made.snapshot))),
    names: { agents: new Set(made.names.agents), skills: new Set(made.names.skills) }, ticking: false, ...o });
const LEAVE = "\x1b[?25h\x1b[?1049l";
const settle = () => new Promise((done) => setTimeout(done, 5));

function world({ isTTY = true, build, check = () => "same", every = 1e6, env = { NO_COLOR: "1" } } = {}) {
    const seen = { out: "", raw: [], builds: [] };
    const stdin = Object.assign(new EventEmitter(), { isTTY, setRawMode: (on) => seen.raw.splice(seen.raw.length, 0, on),
        resume() {}, pause() {}, setEncoding() {} });
    const stdout = Object.assign(new EventEmitter(), { isTTY, columns: 100, rows: 30,
        write: (text) => { seen.out += text; return true; } });
    const proc = new EventEmitter();
    const done = runTerminal({
        head: "Made-up data", stdin, stdout, proc, env, every, check,
        build: async (o) => { seen.builds.splice(seen.builds.length, 0, o); return build ? build(o) : demo(); },
    });
    // What the last drawing shows.
    const screen = () => seen.out.slice(seen.out.lastIndexOf("\x1b[2J") + 4);
    const press = async (...keys) => {
        for (const key of keys) {
            stdin.emit("data", key);
            await settle();
        }
    };
    return { seen, stdin, stdout, proc, done, screen, press };
}

test("without a terminal it prints the first Agents view once, without keys or escape codes", async () => {
    const w = world({ isTTY: false });
    assert.strictEqual(await w.done, 0);
    assert.match(w.seen.out, /\[Agents\]/);
    assert.match(w.seen.out, /8 agents/);
    assert.doesNotMatch(w.seen.out, /\x1b|q quit/);
    assert.deepStrictEqual(w.seen.raw, []);
});

test("the keys move through the four views and back, and q leaves the terminal as it was", async () => {
    const w = world();
    await settle();
    assert.ok(w.seen.out.startsWith("\x1b[?1049h\x1b[?25l"));
    assert.deepStrictEqual(w.seen.raw, [true]);
    assert.match(w.screen(), /\[Agents\][\s\S]*8 agents/);
    await w.press("f");
    assert.match(w.screen(), /\[Flame graph\][\s\S]*Wider means longer/);
    await w.press("t");
    assert.match(w.screen(), /Wider means more/);
    await w.press("l");
    assert.match(w.screen(), /\[Timeline\][\s\S]*start/);
    await w.press("s");
    assert.match(w.screen(), /Steps of main[\s\S]*1-8 of 36/);
    await w.press("j");
    assert.match(w.screen(), /9-16 of 36/);
    await w.press("\x1b[5~");
    assert.match(w.screen(), /1-8 of 36/);
    await w.press("a", "1");
    assert.match(w.screen(), /Tools[\s\S]*24 calls/);
    await w.press("\x1b");
    assert.match(w.screen(), /8 agents/);
    await w.press("\x1b[B", "\x1b[B", "\r");
    assert.match(w.screen(), /< Back[\s\S]*Explore 1/);
    await w.press("b", "?");
    assert.match(w.screen(), /q quit/);
    await w.press("q");
    assert.strictEqual(await w.done, 0);
    assert.ok(w.seen.out.endsWith(LEAVE));
    assert.deepStrictEqual(w.seen.raw, [true, false]);
    assert.strictEqual(w.stdin.listenerCount("data") + w.stdout.listenerCount("resize") + w.proc.listenerCount("SIGTERM"), 0);
});

test("Ctrl+C, a signal and a closed output all end it", async () => {
    for (const [end, code] of [[(w) => w.stdin.emit("data", "\x03"), 0], [(w) => w.proc.emit("SIGINT"), 130],
        [(w) => w.proc.emit("SIGTERM"), 143], [(w) => w.stdout.emit("error", new Error("EPIPE")), 0]]) {
        const w = world();
        await settle();
        end(w);
        assert.strictEqual(await w.done, code);
        assert.ok(w.seen.out.endsWith(LEAVE));
        assert.deepStrictEqual(w.seen.raw, [true, false]);
    }
});

test("limits that changed clear the screen before anything else is drawn", async () => {
    let allowed = "same";
    const w = world({ check: () => allowed });
    await settle();
    allowed = "excluded";
    await w.press("f");
    assert.strictEqual(w.screen().trim(), "You exclude this session.");
    await w.press("q");
    await w.done;
});

test("facts that may not be shown are dropped, not only cleared from the screen", async () => {
    let allowed = "same";
    const w = world({ check: () => allowed });
    await settle();
    allowed = "no-log";
    await w.press("f");
    assert.doesNotMatch(w.screen(), /agents/);
    allowed = "same";
    w.stdout.emit("resize");
    assert.doesNotMatch(w.screen(), /8 agents/, "only a new reading may be shown");
    await w.press("q");
});

test("a running session is read again with --have, a ticking one in full, and what was open is kept", async () => {
    const running = () => demo({ revision: 3 }, (t) => t.replaceAll('"running":false', '"running":true'));
    let next = running;
    const w = world({ build: (o) => next(o), every: 15 });
    await settle();
    await w.press("1");
    next = () => ({ revision: 3, same: true });
    await new Promise((done) => setTimeout(done, 40));
    assert.deepStrictEqual(w.seen.builds[0], { have: 0 });
    assert.deepStrictEqual(w.seen.builds.at(-1), { have: 3 });
    assert.match(w.screen(), /< Back/);
    next = () => ({ ...running(), ticking: true });
    await w.press("r");
    await new Promise((done) => setTimeout(done, 40));
    assert.deepStrictEqual(w.seen.builds.at(-1), { have: 0 });
    assert.match(w.screen(), /< Back/);
    await w.press("q");
    await w.done;
});

test("a failed reading leaves only its fixed sentence", async () => {
    const w = world({ build: () => { throw new FactsError("too-large"); } });
    await settle();
    assert.strictEqual(w.screen().trim(), "The session log is too large to read.");
    await w.press("q");
    assert.strictEqual(await w.done, 0);
    const other = world({ build: () => { throw new Error("SECRET"); } });
    await settle();
    assert.doesNotMatch(other.seen.out, /SECRET/);
    await other.press("q");
    await other.done;
});

test("an error of its own ends it with the terminal as it was, and without the error's words", async () => {
    const w = world({ check: () => { throw new Error("SECRET"); } });
    assert.strictEqual(await w.done, 1);
    assert.ok(w.seen.out.endsWith(LEAVE));
    assert.deepStrictEqual(w.seen.raw, [true, false]);
    assert.doesNotMatch(w.seen.out, /SECRET/);
});

test("x switches to the failed steps only where something failed", async () => {
    const w = world();
    await settle();
    await w.press("s", "x");
    assert.match(w.screen(), /Steps of main[\s\S]*1-8 of 36/);
    await w.press("q");
    await w.done;
});

test("notices show as a small i with their number, and i shows them", async () => {
    const notice = "Your agent and skill names are not shown, because this session's rules can't all be read.";
    const noted = () => {
        const made = demo();
        made.overview.notices = [notice];
        return made;
    };
    const w = world({ build: noted });
    await settle();
    assert.match(w.screen(), /\r\ni 1$/);
    assert.doesNotMatch(w.screen(), /withheld/);
    await w.press("i");
    assert.match(w.screen(), /i 1\r\nYour agent and skill names are not shown/);
    assert.ok(w.screen().split("\r\n").length <= w.stdout.rows);
    await w.press("i");
    assert.doesNotMatch(w.screen(), /withheld/);
    await w.press("q");
    await w.done;
    const none = world();
    await settle();
    assert.doesNotMatch(none.screen(), /i \d/);
    await none.press("q");
    await none.done;
});

test("a session that is not running is asked for its revision at a slower pace, and a resumed one is drawn", async () => {
    let next = () => demo({ revision: 3 });
    const w = world({ build: (o) => next(o), every: 40 });
    await settle();
    await new Promise((done) => setTimeout(done, 100));
    assert.strictEqual(w.seen.builds.length, 1, "not at the running pace");
    next = () => ({ revision: 3, same: true });
    for (let i = 0; i < 100 && w.seen.builds.length < 2; i++)
        await new Promise((done) => setTimeout(done, 20));
    assert.deepStrictEqual(w.seen.builds[1], { have: 3 });
    next = () => demo({ revision: 4 }, (t) => t.replace('"running":false', '"running":true'));
    for (let i = 0; i < 100 && !/\brunning, 8/.test(w.screen().replace("not running", "")); i++)
        await new Promise((done) => setTimeout(done, 20));
    assert.match(w.screen().replace("not running", ""), /\brunning, 8/);
    await w.press("q");
    await w.done;
});

test("the art of an agent with a new step is lit in one drawing only", async () => {
    const running = (revision) => demo({ revision }, (t) => t.replaceAll('"running":false', '"running":true'));
    let next = () => running(3);
    const w = world({ build: () => next(), env: { COLORTERM: "truecolor" } });
    await settle();
    const usual = w.screen();
    next = () => {
        const made = running(4);
        made.overview.agents[0].steps += 1;
        return made;
    };
    await w.press("r");
    assert.notStrictEqual(w.screen(), usual);
    await w.press("?", "?");
    assert.strictEqual(w.screen(), usual);
    await w.press("q");
    await w.done;
});

// A real process: the fake is only that its output says it is a terminal.
const HARNESS = `
const { EventEmitter } = require("node:events");
const { runTerminal } = require(${JSON.stringify(path.join(__dirname, "..", "dist", "chip", "terminal.js"))});
const made = require(${JSON.stringify(path.join(__dirname, "..", "dist", "chip", "demo.json"))});
const stdin = Object.assign(new EventEmitter(), { isTTY: true, resume() {}, pause() {}, setEncoding() {},
    setRawMode: (on) => process.stderr.write("raw " + on + "\\n") });
Object.assign(process.stdout, { isTTY: true, columns: 80, rows: 24 });
process.stdout.on("error", () => {});
const snapshot = { ...made.snapshot, names: { agents: new Set(made.names.agents), skills: new Set(made.names.skills) } };
const alive = setInterval(() => process.stdout.emit("resize"), 20);
runTerminal({ head: "", stdin, stdout: process.stdout, env: {}, every: 1e6, check: () => "same", build: async () => snapshot })
    .then((code) => { clearInterval(alive); process.stdout.write("", () => process.exit(code)); });
`;

test("in a real process: SIGINT, SIGTERM and a closed pipe", async () => {
    for (const how of ["SIGINT", "SIGTERM", "EPIPE"]) {
        const child = spawn(process.execPath, ["-e", HARNESS], { stdio: ["ignore", "pipe", "pipe"], timeout: 15000 });
        let out = "";
        let err = "";
        child.stderr.on("data", (d) => { err += d; });
        child.stdout.on("data", (d) => { out += d; });
        await new Promise((ready) => child.stdout.once("data", ready));
        if (how === "EPIPE") child.stdout.destroy();
        else child.kill(how);
        const code = await new Promise((done) => child.on("close", done));
        assert.strictEqual(code, { SIGINT: 130, SIGTERM: 143, EPIPE: 0 }[how], `${how}: ${err}`);
        assert.strictEqual(err, "raw true\nraw false\n", how);
        if (how !== "EPIPE") assert.ok(out.endsWith(LEAVE), how);
    }
});

test("the link to the shared files has a number key and the arrows, and a file page outlives a rebuild", async () => {
    const w = world({ every: 2, build: async ({ have }) => demo({ revision: have + 1, ...(have ? {} : { revision: 1 }) }) });
    await settle();
    assert.match(w.screen(), / 6\) 2 files edited by more than one agent/);
    await w.press("\x1b[A", "\r");
    assert.match(w.screen(), /Files edited by more than one agent/);
    await w.press("1");
    assert.match(w.screen(), /file 12[\s\S]*Edited by 3 agents/);
    await w.press("r");
    assert.match(w.screen(), /file 12[\s\S]*Edited by 3 agents/);
    assert.doesNotMatch(w.screen(), /no longer/);
    await w.press("b");
    assert.match(w.screen(), / 1\) file 12/);
    w.stdin.emit("data", "q");
    await w.done;
});

test("the words of a flame row with started agents are never cut", async () => {
    const made = require("./fixtures/flame-60.json");
    const snapshot = { ...made.snapshot, names: { agents: new Set(made.names.agents), skills: new Set(made.names.skills) }, ticking: false };
    for (const columns of [40, 60, 100]) {
        const w = world({ build: async () => snapshot });
        w.stdout.columns = columns;
        w.stdout.rows = 60;
        await settle();
        await w.press("f");
        const drawn = w.screen().replace(/\s+/g, " ");
        w.stdin.emit("data", "q");
        await w.done;
        assert.match(drawn, /with the agents they started/, String(columns));
        // One bar width on every row, or the bars would not compare.
        const widths = w.screen().split("\r\n").map((l) => (l.match(/[━─]+/) || [""])[0].length).filter(Boolean);
        assert.ok(new Set(widths).size <= 1 && (columns < 60 || widths.length), `${columns}: ${widths}`);
    }
});

test("in a very short terminal every step can still be reached by the arrows, and an opened one is shown", async () => {
    for (const rows of [3, 6, 10]) {
        const w = world();
        w.stdout.rows = rows;
        await settle();
        await w.press("s");
        const unseen = [];
        for (let i = 0; i < 8; i++) {
            await w.press("\x1b[B");
            if (!new RegExp(`>${i + 1}\\) ${i + 1} `).test(w.screen()))
                unseen.splice(unseen.length, 0, i + 1);
            assert.ok(w.screen().split("\r\n").length <= rows);
        }
        await w.press("8");
        const opened = w.screen();
        w.stdin.emit("data", "q");
        await w.done;
        assert.deepStrictEqual(unseen, [], String(rows));
        assert.match(opened, /\n \d\) 8 +Started Explore 5/, String(rows));
    }
});

test("in a short terminal the arrows reach the link to the shared files", async () => {
    const w = world();
    w.stdout.rows = 10;
    await settle();
    await w.press("\x1b[A");
    const drawn = w.screen();
    w.stdin.emit("data", "q");
    await w.done;
    assert.match(drawn, />6\) 2 files edited by more than one agent/);
});

test("no frame is higher than the terminal, so a refused session leaves no old line to scroll back to", async () => {
    let allowed = "same";
    const noisy = () => demo({ overview: { ...demo().overview, hidden: 2, notices: ["x ".repeat(200).trim()] } });
    const w = world({ build: async () => noisy(), check: () => allowed, every: 2 });
    w.stdout.columns = 40;
    w.stdout.rows = 8;
    await settle();
    await w.press("i", "?");
    const frames = w.seen.out.split("\x1b[2J");
    allowed = "excluded";
    await settle();
    const after = w.screen();
    w.stdin.emit("data", "q");
    await w.done;
    assert.ok(frames.every((f) => f.split("\n").length <= 8), String(Math.max(...frames.map((f) => f.split("\n").length))));
    assert.strictEqual(after.split("\n").length, 1);
    assert.doesNotMatch(after, /agents|main|Explore/);
    assert.doesNotMatch(w.seen.out, /\x1b\]/);
});
