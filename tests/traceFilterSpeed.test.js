"use strict";
// Time of the text filter on hostile text of 100,000 and 1,000,000 characters.
// Each case runs in its own process with a kill time, so a pattern that hangs fails here and stops nothing.
// CPU time is measured, not the clock: the machine may be busy with other work.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const { createFilter, output, reveal } = require("../dist/trace/safeText.js");

const SMALL = 1e5;
const LARGE = 1e6;
const MAX_RATIO = 15;
// Below this, start-up and garbage collection decide the time, not the text.
const FLOOR_MS = 60;
// GitHub's machines are slower than the one the limits were set on, and not all alike. MAX_RATIO is the same there.
const SLOWER = process.env.CI ? 1.5 : 1;
// CPU time for 1,000,000 characters. Ordinary log text of that size takes about 0.2 seconds.
const MAX_CPU_MS = 5000 * SLOWER;
// The same for 100,000: if the input cap comes to lie under 1,000,000, only this one sees the work.
const MAX_SMALL_CPU_MS = 1000 * SLOWER;
// By the clock, so with room for a busy machine.
const KILL_MS = 20000;
const KILL_SMALL_MS = 8000;
const PARALLEL = 2;

const secretName = "pass" + "word";
const word = "marigold77";
const pemHead = "-".repeat(5) + "BEGIN PRIVATE" + " KEY";

// A fixed random sequence.
function random(seed) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), state | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const ALNUM = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
function noise(seed, length, alphabet = ALNUM) {
    const next = random(seed);
    let out = "";
    while (out.length < length)
        out += alphabet[Math.floor(next() * alphabet.length)];
    return out;
}
const fill = (unit, n, tail = "") => unit.repeat(Math.ceil(n / unit.length)).slice(0, n - tail.length) + tail;
// `make(i)` repeated with a running number
function count(make, n) {
    const parts = [];
    for (let i = 0, size = 0; size < n; i++)
        size += parts[parts.push(make(i)) - 1].length;
    return parts.join("").slice(0, n);
}
const nested = (open, close, n) => open.repeat(Math.floor(n / 2 / open.length)) + close.repeat(Math.floor(n / 2 / close.length));
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const setting = (value) => `"${secretName}": ${JSON.stringify(value)}`;

// name, text for a length, and optionally: what is learned first, which calls are timed
const CASES = [
    ["ordinary log lines", (n) => count((i) => `12:00:${i % 60} [info] request ${i} took ${i % 97} ms in src/app/page.tsx (ok)\n`, n), { ops: ["learn", "deny", "text", "id", "output"] }],
    ["one letter", (n) => fill("a", n), { ops: ["learn", "deny", "text", "id"] }],
    ["one line of random characters", (n) => noise(1, n)],
    ["one line of hex", (n) => noise(2, n, "0123456789abcdef")],
    ["one line of base64", (n) => noise(3, n, ALNUM + "+/")],
    ["one line of slashes and letters", (n) => fill("aB3/", n)],
    ["spaces only", (n) => fill(" ", n, "x")],
    ["tabs after a line break", (n) => fill("\n" + "\t".repeat(5000), n)],
    ["line breaks only", (n) => fill("\n", n), { ops: ["learn", "text"] }],
    ["many short lines", (n) => fill("ab\n", n), { ops: ["learn", "deny", "text"] }],
    ["many different short lines", (n) => count((i) => `line ${i}\n`, n), { ops: ["learn", "deny", "text"] }],
    ["backslashes only", (n) => fill("\\", n)],
    ["backslashes before a quote", (n) => fill("\\\\\\\\\\\\\\\"", n)],
    ["escaped line breaks and spaces", (n) => fill("\\n          ", n)],
    ["double quotes only", (n) => fill("\"", n)],
    ["mixed quotes", (n) => fill("\"'`", n)],
    ["percent signs", (n) => fill("%", n)],
    ["percent escapes", (n) => fill("%41%7a%39", n)],
    ["percent escapes, encoded again and again", (n) => fill("%25252541", n)],
    ["percent escapes under a secret name", (n) => `${secretName}=` + fill("%41%7a%39", n - 9)],
    ["\\u escapes", (n) => fill("\\u0041\\u007a", n)],
    ["\\x escapes under a secret name", (n) => `"${secretName}": "` + fill("\\x41\\x7a", n - 15) + "\""],
    ["HTML entities", (n) => fill("&#65;&#x7a;", n)],
    ["ampersands", (n) => fill("&", n)],
    ["entity openings without an end", (n) => fill("&#0", n)],
    ["quote prefixes", (n) => fill("> > > > ", n)],
    ["line numbers without text", (n) => fill("     123456789\u2192\n", n)],
    ["escape sequences never closed", (n) => fill("\x1b]0;title ", n)],
    ["one long escape sequence", (n) => "\x9b" + fill("0;", n - 1)],
    ["colour codes between letters", (n) => fill("a\x1b[31m", n)],
    ["zero-width characters", (n) => fill("a\u200b", n)],
    ["brackets, 100,000s deep", (n) => nested("[", "]", n)],
    ["curly brackets with keys", (n) => nested("{\"a\":", "}", n)],
    ["lists under a secret name, never closed", (n) => fill(`"${secretName}":[`, n)],
    ["escaped lists under a secret name", (n) => fill(`\\"${secretName}\\":[{\\"a\\":1},`, n)],
    ["one long list under a secret name", (n) => `"${secretName}":[` + fill("\"ab12cd34\",", n - 20) + "\"\"]"],
    ["many objects under a secret name", (n) => fill(`{"${secretName}":{"value":"${word}"}},`, n)],
    ["names and equals signs", (n) => fill("a=", n)],
    ["upper-case names with short values", (n) => fill("ABC=x ", n)],
    ["secret names with harmless values", (n) => fill(`${secretName}=$NAME `, n)],
    ["secret names in front of long code", (n) => fill(`${secretName}:(${"a".repeat(1980)}`, n)],
    ["secret names without a space between", (n) => fill(`${secretName}:`, n)],
    ["one long name", (n) => fill("token_", n, "=x")],
    ["dashes", (n) => fill("-", n)],
    ["flags that are nearly secret", (n) => fill("--passwor-toke-secre ", n)],
    ["an open quote with a command inside", (n) => `${secretName}="$(` + fill("a ", n - 11)],
    ["open quotes with a command inside, per line", (n) => fill(`${secretName}="$(${"a ".repeat(15000)}\n`, n)],
    ["an escaped open quote with a command inside", (n) => `${secretName}=\\"$(` + fill("  ", n - 12)],
    ["open quotes, then a key header", (n) => fill(`${secretName}="${"x".repeat(4100)}`, n, pemHead)],
    ["a quoted value with an open bracket", (n) => `${secretName}="<` + fill("a", n - 11)],
    ["pairs with spaces between value and name", (n) => fill(`value: a${" ".repeat(150)}x name: ${secretName}; `, n)],
    ["pairs with many values before the name", (n) => fill(`${"value:a ".repeat(45)}{ name: ${secretName}; `, n)],
    ["name fields without a value", (n) => fill(`name: ${secretName} `, n)],
    ["table cells of spaces", (n) => fill("|" + " ".repeat(139), n)],
    ["table cells with long values", (n) => fill("|" + " ".repeat(100) + "|" + "a".repeat(499) + " ".repeat(199) + "x", n)],
    ["table bars only", (n) => fill("|", n)],
    ["elements never closed", (n) => fill("<token>a", n)],
    ["elements with a long text", (n) => fill(`<token>${"a".repeat(1990)}`, n)],
    ["elements with attributes, never closed", (n) => fill(`<a ${"b ".repeat(95)}`, n)],
    ["YAML keys with quotes, deeper and deeper", (n) => Array.from({ length: 78 }, (_, i) => " ".repeat(i) + `"${secretName}":\n`).join("")
        + fill(" ".repeat(79) + "\"x\n", n - 8000) + " ".repeat(79) + "x: y"],
    ["YAML blocks", (n) => fill(`${secretName}: |\n  a b\n`, n)],
    ["YAML key and empty lines", (n) => `${secretName}:\n` + fill("\n", n - 10)],
    ["words after a YAML key", (n) => fill(`${secretName}: ${"a ".repeat(2100)}(\n`, n)],
    ["comma lists after a YAML key", (n) => fill(`${secretName}: ${("a".repeat(480) + ",").repeat(20)};\n`, n)],
    ["URL openings", (n) => fill("://", n)],
    ["URLs with a user and no password", (n) => fill("x://" + "u".repeat(199) + ":", n)],
    ["one URL password without end", (n) => "x://u:" + fill("a@", n - 7) + " "],
    ["mysql, never with a password", (n) => fill("mysql ", n)],
    ["mysql with -p in front of brackets", (n) => fill("mysql -p(", n)],
    ["echo in front of pipes", (n) => fill("echo a |", n, " --password-stdin")],
    ["-u with a long user", (n) => fill(` -u ${"u".repeat(195)}`, n)],
    ["setters without a quote", (n) => fill("set_password(user,", n)],
    ["headers without a value", (n) => fill("cookie: [", n)],
    ["one cookie line", (n) => "Cookie: " + count((i) => `k${i}=v${i}; `, n - 8)],
    ["Basic logins, all alike", (n) => fill(`Authorization: Basic ${b64("deploy:" + word)}\n`, n)],
    ["Bearer and spaces", (n) => "bearer" + fill(" ", n - 6)],
    ["key headers, never closed", (n) => fill(pemHead + "-".repeat(5) + "\nab\n", n)],
    ["one key header, never closed", (n) => pemHead + "-".repeat(5) + "\n" + fill(noise(5, 64) + "\n", n - 40)],
    ["key header with a long kind", (n) => "-".repeat(5) + "BEGIN " + fill("A ", n - 11)],
    ["token openings", (n) => fill("-ey" + "Jabc", n)],
    ["token with an open second part", (n) => "ey" + "J" + "a".repeat(20) + "." + "a".repeat(20) + "." + fill("-", n - 45)],
    ["token openings joined by underscores", (n) => fill("_gh" + "p_a_s" + "k-a", n)],
    ["one removed line of many words", (n) => `"${secretName}": "` + fill("ab12cd34 ", n - 15) + "\""],
    ["one removed line of many different words", (n) => `"${secretName}": "` + count((i) => `word${i} `, n - 15) + "\""],
    ["one very long secret", (n) => `"${secretName}": "` + noise(6, n - 15) + "\""],
    ["very many secrets", (n) => count((i) => `"${secretName}": "${noise(i + 100, 12)}"\n`, n)],
    ["very many removed stretches, all alike", (n) => fill(`"${secretName}":"${word}",`, n)],
    ["names nested in names", (n) => fill("AAA=BBB=CCC=DDD=", n)],

    // after learning values that make the search expensive
    ["the learned value again and again", (n) => fill(word + " ", n), { prep: [setting(word)] }],
    ["the learned value without a gap", (n) => fill(word, n), { prep: [setting(word)] }],
    ["base64 of a learned value inside one long run", (n) => fill(b64("abc" + word + "abcde") + "AAAAAAAAAAAA", n), { prep: [setting(word)] }],
    ["base64 of a learned value, spaced", (n) => fill(b64("abc" + word + "abcde") + "AAAAAAAAAAAA ", n), { prep: [setting(word)] }],
    ["one base64 run after a learned value", (n) => noise(7, n, ALNUM + "+/"), { prep: [setting(word)] }],
    ["hex of a learned value again and again", (n) => fill(Buffer.from(word).toString("hex") + "00", n), { prep: [setting(word)] }],
    ["almost a learned phrase", (n) => fill("correct horse battery stapl_ ", n), { prep: [setting("correct horse battery staple")] }],
    ["the start of 4,000 learned phrases", (n) => fill("correct horse ", n), { prep: [count((i) => i < 700 ? setting(`correct horse ${noise(i + 9000, 6)} end`) + "\n" : " ", 40000)] }],
    ["the start of learned short values", (n) => fill("abcdef ", n), { prep: [count((i) => i < 700 ? setting(`abcdef${ALNUM[i % 56]}`) + "\n" : " ", 20000)] }],
    ["a long learned phrase of one letter", (n) => fill("a", n), { prep: [setting("a a".repeat(1000))] }],
    ["percent escapes after learning", (n) => fill("%6d%61%72%69%67", n), { prep: [setting(word)] }],
    ["brackets after learning", (n) => nested("[", "]", n), { prep: [setting(word)] }],
    ["the start of a denied line", (n) => fill("the denied ", n), { denied: ["the denied line " + "x ".repeat(90)] }],
    ["many denied lines with one start", (n) => fill("the denied ", n), { denied: [count((i) => `the denied ${noise(i, 9)}\n`, 40000)] }],
    ["short denied texts and many lines", (n) => fill("abc\n", n), { denied: ["abcd"] }],
];

const optionsOf = (c) => ({ ops: ["learn", "text"], prep: [], denied: [], ...c[2] });

function prepared({ prep, denied }) {
    const f = createFilter();
    prep.forEach(f.learn);
    denied.forEach(f.deny);
    f.seal();
    return f;
}

const RUN = {
    learn: (f, text) => f.learn(text),
    deny: (f, text) => f.deny(text),
    text: (f, text) => f.text(text),
    id: (f, text) => f.id(text),
    // log text in pieces, the way a page is written
    output: (f, text) => output({ rows: text.split("\n").map((line) => ({ line: f.id(line.slice(0, 5)) })), all: f.text(text) }),
};

// In the child: one line per measurement, written at once so that it survives a kill.
function child(index, ops) {
    const [, build] = CASES[index];
    const options = optionsOf(CASES[index]);
    const texts = [SMALL, LARGE].map(build);
    let hidden;
    const time = (op, text) => {
        const f = prepared(options);
        const from = process.cpuUsage();
        const result = RUN[op](f, text);
        const used = process.cpuUsage(from);
        // for the table: a fast answer may only be a refusal
        hidden = reveal(op === "text" || op === "id" ? result : f.text("fine")) === "[hidden]";
        return (used.user + used.system) / 1000;
    };
    prepared(options).text("warm up the patterns: name=value, 12:00, src/app.js");
    for (const op of ops) {
        for (const text of texts) {
            const ms = time(op, text);
            fs.writeSync(1, `${JSON.stringify({ op, size: text === texts[0] ? SMALL : LARGE, ms, hidden })}\n`);
            if (text === texts[0] && ms > MAX_SMALL_CPU_MS)
                break; // too slow already: the large text would only burn time
        }
    }
}

function run(index, ops) {
    return new Promise((resolve) => {
        const proc = spawn(process.execPath, [__filename], {
            env: { ...process.env, NODE_TEST_CONTEXT: "", FILTER_SPEED_CASE: `${index}:${ops.join()}` }, stdio: ["ignore", "pipe", "pipe"],
        });
        let out = "";
        let err = "";
        let killed = false;
        let timer;
        const wait = () => {
            // the large text comes next only after a small one that was fast enough
            const last = out.endsWith("\n") ? JSON.parse(out.trimEnd().split("\n").pop()) : {};
            const isLargeNext = last.size === SMALL && last.ms <= MAX_SMALL_CPU_MS;
            clearTimeout(timer);
            timer = setTimeout(() => {
                killed = true;
                proc.kill("SIGKILL");
            }, isLargeNext ? KILL_MS : KILL_SMALL_MS);
        };
        wait();
        // the kill time counts from the last measurement
        proc.stdout.on("data", (d) => {
            out += d;
            wait();
        });
        proc.stderr.on("data", (d) => { err += d; });
        proc.on("close", (code) => {
            clearTimeout(timer);
            const lines = out.split("\n").filter(Boolean).map((line) => JSON.parse(line));
            resolve({ lines, killed, code, err: err.slice(0, 300) });
        });
    });
}

// { op, small, large, ... } for every call of a case. After a kill the calls that are left get a new process.
async function measure(index) {
    const results = [];
    for (let left = optionsOf(CASES[index]).ops; left.length > 0;) {
        const { lines, killed, code, err } = await run(index, left);
        const timesOf = (op) => lines.filter((l) => l.op === op).map((l) => l.ms);
        // a call that ended by itself has both times, or a small one that was too slow already
        const isDone = (op) => timesOf(op).length === 2 || timesOf(op)[0] > MAX_SMALL_CPU_MS;
        const stuck = left.findIndex((op) => !isDone(op));
        const upTo = stuck === -1 ? left.length : stuck + 1;
        for (const op of left.slice(0, upTo)) {
            const [small, large] = timesOf(op);
            const hidden = lines.some((l) => l.op === op && l.hidden);
            results.push({ op, small, large, hidden, killed, code, err });
        }
        left = left.slice(upTo);
    }
    return results;
}

// undefined when the case is fast enough
function verdict({ small, large, killed, code, err }) {
    if (small === undefined)
        return killed ? `killed at ${SMALL} characters` : `child failed (${code}): ${err}`;
    if (small > MAX_SMALL_CPU_MS)
        return `${Math.round(small)} ms at ${SMALL} characters`;
    if (large === undefined) {
        return killed ? `killed at ${LARGE} characters (${Math.round(small)} ms at ${SMALL})` : `child failed (${code}): ${err}`;
    }
    if (large > MAX_CPU_MS)
        return `${Math.round(large)} ms at ${LARGE} characters`;
    if (large > MAX_RATIO * Math.max(small, FLOOR_MS))
        return `${Math.round(large / small)} times the time for 10 times the text (${Math.round(small)} -> ${Math.round(large)} ms)`;
    return undefined;
}

if (process.env.FILTER_SPEED_CASE) {
    const [index, ops] = process.env.FILTER_SPEED_CASE.split(":");
    child(Number(index), ops.split(","));
}
else {
    const only = process.env.FILTER_SPEED_ONLY;
    const chosen = CASES.map((c, i) => [c, i]).filter(([c]) => !only || c[0].includes(only));

    // On Node 18 the heaviest cases need 10 to 20% more than these limits; they are not loosened for it.
    const skip = Number(process.versions.node.split(".")[0]) < 22
        && `the limits are set for Node 22 and later; this is Node ${process.versions.node}, where the heaviest cases are 10 to 20% over`;
    test("time grows with the length of the text, not faster", { skip }, async () => {
        const jobs = [...chosen];
        const slow = [];
        const next = async () => {
            for (let job = jobs.shift(); job; job = jobs.shift()) {
                const [[name], index] = job;
                for (const result of await measure(index)) {
                    const why = verdict(result);
                    if (process.env.FILTER_SPEED_TABLE)
                        fs.appendFileSync(process.env.FILTER_SPEED_TABLE, `${result.op} | ${name} | ${Math.round(result.small)} | ${Math.round(result.large)} | ${why ?? "ok"}${result.hidden ? " | hides everything" : ""}\n`);
                    if (why)
                        slow.push(`${result.op}: ${name}: ${why}`);
                }
            }
        };
        await Promise.all(Array.from({ length: PARALLEL }, next));
        assert.deepEqual(slow, [], `${slow.length} slow cases`);
    });

    const LONG = [LARGE + 1, 3e6];
    const marker = "Zanzibar";
    const cpu = (run) => {
        const from = process.cpuUsage();
        run();
        const used = process.cpuUsage(from);
        return (used.user + used.system) / 1000;
    };

    for (const length of LONG) {
        test(`${length} characters are over the cap: hidden, and at once`, () => {
            const text = marker + fill(" a ", length - 2 * marker.length) + marker;
            const f = createFilter();
            f.seal();
            for (const call of ["text", "id"]) {
                let shown;
                assert.ok(cpu(() => { shown = reveal(f[call](text)); }) < 1000, `${call} is slow`);
                assert.ok(!shown.includes(marker) && shown.length < 100, `${call} shows a text over the cap`);
            }
            assert.ok(!reveal(f.text(text, { max: 50 })).includes(marker), "max does not lift the cap");
            assert.ok(!reveal(f.text("", { raw: { command: text } })).includes(marker), "nor does a tool input");
            // what was too long to learn or deny may hold a secret, so nothing may be shown afterwards
            for (const call of ["learn", "deny"]) {
                const g = createFilter();
                assert.ok(cpu(() => g[call](text)) < 1000, `${call} is slow`);
                g.seal();
                assert.ok(!reveal(g.text(`${marker} again`)).includes(marker), `text is shown after a ${call} over the cap`);
            }
        });
    }
}
