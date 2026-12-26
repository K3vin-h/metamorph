"use strict";
// Reading a session fast must give the same facts as reading it plainly, with the same checks.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const f = require("./_traceFixture.js");
const { sha256 } = require("../dist/security.js");
const { isTooDeep, linesOf } = require("../dist/trace/readSession.js");
const { readLog } = require("../dist/trace/factsLog.js");
const { newNumbers, stillAllowed } = require("../dist/trace/facts.js");
const { followTrace } = require("../dist/trace/live.js");
const time = require("../dist/trace/time.js");

// ---------------------------------------------------------------- depth, hashes, lines

// The check as it was: one list of open nodes, so no depth can overflow it.
function isTooDeepPlainly(row) {
    const open = [[row, 1]];
    while (open.length > 0) {
        const [value, depth] = open.pop();
        if (depth > 500)
            return true;
        for (const key in value) {
            if (typeof value[key] === "object" && value[key] !== null)
                open[open.length] = [value[key], depth + 1];
        }
    }
    return false;
}

// Repeatable numbers from 0 up to below n.
function randoms(seed) {
    let state = seed;
    return (n) => {
        state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
        return (state >> 8) % n;
    };
}

test("a value is too deep exactly when it was before", () => {
    const next = randoms(7);
    const leaves = ["1", "\"text\"", "null", "true", "[]", "{}", "[null]", "{\"a\":0}"];
    // JSON text nested this deep, with other values beside the way down.
    const nested = (depth) => {
        let open = "";
        let close = "";
        for (let i = 0; i < depth; i++) {
            const beside = leaves[next(leaves.length)];
            const [from, to] = [["[", "]"], ["{\"k\":", "}"], [`[${beside},`, "]"], ["[", `,${beside}]`],
                [`{"0":${beside},"__proto__":`, "}"], ["{\"k\":", `,"z":${beside}}`]][next(6)];
            open += from;
            close = to + close;
        }
        return `${open}${leaves[next(leaves.length)]}${close}`;
    };
    const said = { true: 0, false: 0 };
    for (let i = 0; i < 1500; i++) {
        const value = JSON.parse(i % 3 === 0 ? `{"a":${nested(next(8))},"b":[${nested(494 + next(12))}]}` : nested(494 + next(12)));
        const expected = isTooDeepPlainly(value);
        assert.strictEqual(isTooDeep(value), expected);
        said[expected] += 1;
    }
    assert.ok(said.true > 100 && said.false > 100, "both answers are tested");
    for (const text of [...leaves, "\"\"", "[[[]]]"])
        assert.strictEqual(isTooDeep(JSON.parse(text)), false, text);
    const deep = (n) => JSON.parse("[".repeat(n) + "]".repeat(n));
    assert.deepStrictEqual([500, 501, 200000].map((n) => isTooDeep(deep(n))), [false, true, true]);
});

test("hashes are the ones createHash gives, also for odd texts", () => {
    const plain = (text) => crypto.createHash("sha256").update(text, "utf8").digest("hex");
    for (const text of ["", "a", "\0", "a\0b", "\ud800", "\udfff", "a\udc00\ud800b", "\ud83d\ude00", "\ufeffx", "\u00e9\u20ac",
        "x".repeat(1e6), "\ud800".repeat(5000), Buffer.from([0, 255, 128])])
        assert.strictEqual(sha256(text), plain(text));
    assert.strictEqual(sha256(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    assert.throws(() => sha256(undefined), TypeError);
});

test("lines are the same however the reads cut them, though the buffer is used again", async () => {
    const text = ["{\"a\":1}", "", "\u20ac\ud83d\ude00 wide", "x".repeat(40), "", "last, without an end"].join("\n");
    const bytes = Buffer.from(text);
    for (const [content, expected] of [[bytes, text.split("\n")], [Buffer.concat([bytes, Buffer.from("\n")]), [...text.split("\n"), ""]],
        [Buffer.alloc(0), [""]]]) {
        for (let size = 1; size <= 70; size++) {
            let at = 0;
            const handle = { read: async (buffer) => {
                buffer.fill(63, 0, 100); // what a line kept too long would show
                const bytesRead = content.copy(buffer, 0, at, at + size);
                at += bytesRead;
                return { bytesRead };
            } };
            const lines = [];
            for await (const line of linesOf(handle))
                lines[lines.length] = line;
            assert.deepStrictEqual(lines, expected, `reads of ${size}`);
        }
    }
});

// ---------------------------------------------------------------- logs that are not read again

const T = Date.parse("2026-12-20T10:00:00.000Z");
const HOUR = 3600 * 1000;

// Main with three agents. Every log is long quiet for a clock that is an hour ahead.
async function session(t, run) {
    await f.world(async (w) => {
        const real = Date.now;
        const clock = { ahead: HOUR };
        t.mock.method(Date, "now", () => real() + clock.ahead);
        const at = (ms, row) => ({ ...row, timestamp: new Date(T + ms).toISOString(), cwd: w.at("repo") });
        const use = (ms, id, name, input = {}) => at(ms, f.assistant([f.toolUse(id, name, input)], { requestRef: `q${id}`,
            usage: { input_tokens: 1, output_tokens: 3 } }));
        const agentRows = (raw) => [at(4000, f.prompt("go")), use(5000, `r${raw}`, "Read", { file_path: w.at("repo", raw) }),
            at(6000, f.toolResult(`r${raw}`, "ok")), use(7000, `s${raw}`, "Skill", { skill: "planner" }),
            at(8000, f.toolResult(`s${raw}`, "ok"))];
        const agents = ["aaa", "bbb", "ccc"];
        w.log(w.main, [at(0, f.prompt("go")), ...agents.flatMap((raw) => [use(1000, `c${raw}`, "Agent"),
            at(9000, f.toolResult(`c${raw}`, "done", { toolUseResult: { agentId: raw } }))])]);
        for (const raw of agents) {
            w.log(w.agent(raw), agentRows(raw));
            w.write(w.agent(raw, "meta.json"), { agentType: raw === "bbb" ? "reviewer" : "Explore", toolUseId: `c${raw}` });
        }
        w.config({});
        const name = (file) => path.basename(file, ".jsonl").replace("agent-", "").replace(f.SESSION_ID, "main");
        const numbers = newNumbers();
        const s = {
            w, at, use, clock, numbers, agentRows,
            append: (file, ...rows) => fs.appendFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join("")),
            held: () => [...numbers.logs.keys()].map(name).sort(),
            // One build with what the ones before left. It must say what a build without that says. Gives the logs it
            // opened for their facts: main's folders are always read first.
            async build(more = {}) {
                const now = Date.now();
                const plain = { agents: new Map(numbers.agents), files: new Map(numbers.files), logs: new Map() };
                const open = fs.promises.open;
                const opened = [];
                fs.promises.open = (file, ...rest) => {
                    if (file.endsWith(".jsonl"))
                        opened[opened.length] = name(file);
                    return open(file, ...rest);
                };
                let made;
                try {
                    made = await w.snapshot({ now, numbers, ...more });
                }
                finally {
                    fs.promises.open = open;
                }
                const parts = ({ overview, flame, traces, policy, watch }) => ({ overview, flame, traces, policy, watch });
                assert.deepStrictEqual(parts(made), parts(await w.snapshot({ now, numbers: plain, ...more })));
                assert.strictEqual(opened.shift(), "main");
                s.last = made;
                return opened.sort();
            },
        };
        await run(s);
    });
}

test("only the logs that changed are opened again, and the facts are those of a full read", (t) => session(t, async (s) => {
    const { w } = s;
    assert.deepStrictEqual(await s.build(), ["aaa", "bbb", "ccc", "main"]);
    assert.deepStrictEqual(s.held(), ["aaa", "bbb", "ccc", "main"]);
    assert.deepStrictEqual(await s.build(), []);
    s.append(w.main, s.at(20000, f.prompt("more")));
    assert.deepStrictEqual(await s.build(), ["main"]);
    s.append(w.agent("bbb"), s.at(21000, f.prompt("more")));
    assert.deepStrictEqual(await s.build(), ["bbb"]);
    w.log(w.agent("ddd"), s.agentRows("ddd"));
    assert.deepStrictEqual(await s.build(), ["ddd"]);
    assert.strictEqual(s.last.overview.agents.length, 5);
}));

test("a log of the same size and time that is another one is read again", (t) => session(t, async (s) => {
    const { w } = s;
    const file = w.agent("aaa");
    fs.utimesSync(file, 1000, 1000);
    await s.build();
    // Written over: only the change time tells.
    const old = fs.readFileSync(file, "utf8");
    const text = old.replace("\"Read\"", "\"Glob\"");
    assert.ok(text !== old && text.length === old.length);
    fs.writeFileSync(file, text);
    fs.utimesSync(file, 1000, 1000);
    assert.deepStrictEqual(await s.build(), ["aaa"]);
    // Another file in its place.
    fs.writeFileSync(`${file}.new`, text.replace("\"Glob\"", "\"Grep\""));
    fs.utimesSync(`${file}.new`, 1000, 1000);
    fs.renameSync(`${file}.new`, file);
    assert.deepStrictEqual(await s.build(), ["aaa"]);
    assert.deepStrictEqual(await s.build(), []);
}));

test("a log is read again when it goes quiet, and when the names change", (t) => session(t, async (s) => {
    const { w } = s;
    s.clock.ahead = 10000; // still counted as running
    assert.strictEqual((await s.build()).length, 4);
    assert.deepStrictEqual(await s.build(), []);
    s.clock.ahead = HOUR;
    assert.strictEqual((await s.build()).length, 4);
    const nameOf = () => s.last.overview.agents[1].skills[0].skill;
    assert.notStrictEqual(nameOf(), "planner");
    w.write(w.at("home/.claude/skills/planner/SKILL.md"), "---\nname: planner\n---\n");
    assert.strictEqual((await s.build()).length, 4);
    assert.strictEqual(nameOf(), "planner");
}));

test("what is kept of main's log is not taken for an agent's", (t) => session(t, async ({ w }) => {
    const names = { agents: new Set(), skills: new Set() };
    const first = { before: new Map(), now: new Map() };
    const read = (options, logs) => readLog(w.main, { names, logs, ...options });
    const log = await read({ isMain: true }, first);
    const second = { before: first.now, now: new Map() };
    assert.strictEqual(await read({ isMain: true }, second), log);
    assert.notStrictEqual(await read({ isMain: false }, second), log);
}));

test("a log is not kept when it just changed, changed during the read, or could not be read to its end", (t) => session(t, async (s) => {
    const { w } = s;
    // Written in the last 3 seconds: one more write could leave its times as they are.
    s.clock.ahead = 0;
    assert.strictEqual((await s.build()).length, 4);
    assert.deepStrictEqual(s.held(), []);
    s.clock.ahead = HOUR;
    // A half written last line.
    fs.appendFileSync(w.agent("aaa"), "{\"type\":\"us");
    // No log that can be read: null.
    fs.truncateSync(w.agent("bbb"), 200 * 1024 * 1024 + 1);
    assert.strictEqual((await s.build()).length, 4);
    assert.deepStrictEqual(s.held(), ["ccc", "main"]);
    assert.deepStrictEqual(await s.build(), ["aaa", "bbb"]);
    w.log(w.agent("aaa"), s.agentRows("aaa"));
    w.log(w.agent("bbb"), s.agentRows("bbb"));
    // It grows while it is read.
    const real = fs.promises.open;
    let isGrown = false;
    fs.promises.open = async (file, ...rest) => {
        const handle = await real(file, ...rest);
        if (file === w.agent("aaa") && !isGrown) {
            const read = handle.read.bind(handle);
            handle.read = async (...args) => {
                const out = await read(...args);
                if (!isGrown)
                    s.append(file, s.at(20000, f.prompt("more")));
                isGrown = true;
                return out;
            };
        }
        return handle;
    };
    try {
        await w.snapshot({ now: Date.now(), numbers: s.numbers });
    }
    finally {
        fs.promises.open = real;
    }
    assert.ok(isGrown);
    assert.deepStrictEqual(s.held(), ["bbb", "ccc", "main"]);
    assert.deepStrictEqual(await s.build(), ["aaa"]);
}));

test("what is kept of a log goes when it is gone, denied or hidden, and a denied one is never answered from it", (t) => session(t, async (s) => {
    const { w } = s;
    await s.build();
    fs.rmSync(w.agent("ccc"));
    assert.deepStrictEqual(await s.build(), []);
    assert.deepStrictEqual(s.held(), ["aaa", "bbb", "main"]);
    // The kept logs are handed on here on purpose: the limits alone must keep the log closed.
    w.settings({ permissions: { deny: [`Read(/${w.agent("aaa")})`] } });
    assert.deepStrictEqual(await s.build(), []);
    assert.deepStrictEqual(s.held(), ["bbb", "main"]);
    assert.strictEqual(s.last.overview.hidden, 1);
    w.config({ trace: { exclude: { agents: ["reviewer"] } } });
    assert.deepStrictEqual(await s.build(), []);
    assert.deepStrictEqual([s.held(), s.last.overview.hidden, s.last.overview.agents.length], [["main"], 2, 1]);
}));

test("a build changes nothing in what is kept, and one build's work budget is not the next one's", (t) => session(t, async (s) => {
    await s.build();
    const kept = structuredClone(s.numbers.logs);
    const real = time.sweep;
    time.sweep = (given) => given.calls.some((c) => c.tool === "Read") ? null : real(given);
    try {
        assert.deepStrictEqual(await s.build(), []);
        assert.strictEqual(s.last.overview.agents[1].steps, null);
    }
    finally {
        time.sweep = real;
    }
    assert.deepStrictEqual(s.numbers.logs, kept);
    assert.deepStrictEqual(await s.build(), []);
    assert.notStrictEqual(s.last.overview.agents[1].steps, null);
    assert.deepStrictEqual(s.numbers.logs, kept);
}));

test("a build that fails keeps nothing new, and one without numbers keeps nothing", (t) => session(t, async (s) => {
    const { w, numbers } = s;
    const real = time.sweep;
    time.sweep = () => { throw new Error("broken"); };
    try {
        await assert.rejects(w.snapshot({ numbers }));
    }
    finally {
        time.sweep = real;
    }
    assert.deepStrictEqual(s.held(), []);
    await w.snapshot();
    assert.deepStrictEqual(s.held(), []);
}));

test("a followed session drops what it keeps of the logs with the facts, and not before", (t) => session(t, async (s) => {
    const { w } = s;
    const given = [];
    let at = 0;
    const live = await followTrace(w.main, ({ revision, numbers }) => {
        given[given.length] = numbers.logs.size;
        return w.snapshot({ revision, numbers, now: Date.now() });
    }, { now: () => at, log: () => {} });
    const later = async () => {
        at += 60000;
        live.poll();
        await live.idle();
    };
    s.append(w.main, s.at(20000, f.prompt("more")));
    await later();
    assert.deepStrictEqual(given, [0, 4]);
    w.config({ trace: { exclude: { agents: ["reviewer"] } } });
    await later();
    assert.deepStrictEqual(given, [0, 4, 0]);
    assert.strictEqual(live.snapshot().overview.agents.length, 3);
    s.append(w.main, s.at(21000, f.prompt("more")));
    await later();
    assert.deepStrictEqual(given, [0, 4, 0, 3]);
}));

test("New terminal keeps the logs between readings, and drops them with the facts", (t) => session(t, async (s) => {
    const { w } = s;
    const facts = require("../dist/trace/facts.js");
    const given = [];
    let broken = false;
    let source;
    await require("../dist/chip/session.js").main(["--show", "--log", w.main], {
        facts: { ...facts, buildSnapshot: async (file, projects, options) => {
            given[given.length] = options.numbers.logs.size;
            if (broken)
                throw new facts.FactsError("failed");
            return facts.buildSnapshot(file, projects, options);
        } },
        terminal: async (made) => { source = made; },
    });
    const first = await source.build({ have: 0 });
    assert.strictEqual((await source.build({ have: first.revision })).same, true);
    await source.build({ have: 0 });
    assert.deepStrictEqual(given, [0, 4, 4], "also after a reading that found nothing new");
    // The facts leave the screen when a reading fails.
    broken = true;
    await assert.rejects(source.build({ have: 0 }));
    broken = false;
    await source.build({ have: 0 });
    assert.deepStrictEqual(given, [0, 4, 4, 4, 0]);
    // A check that says no, though the rules are back before the next reading.
    const shown = await source.build({ have: 0 });
    w.config({ trace: { exclude: { agents: ["reviewer"] } } });
    assert.strictEqual(source.check(shown), "changed");
    w.config({});
    assert.strictEqual(stillAllowed(shown), "same");
    await source.build({ have: 0 });
    assert.deepStrictEqual(given.slice(5), [4, 0]);
    // The settings are gone.
    fs.rmSync(w.at("data", "config.jsonc"));
    await assert.rejects(source.build({ have: 0 }));
    w.config({});
    await source.build({ have: 0 });
    assert.deepStrictEqual(given.slice(7), [0]);
}));
