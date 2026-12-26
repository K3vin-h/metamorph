"use strict";
// The time rules: section 2 of the trace contract. Every worked example there, with its numbers.
const test = require("node:test");
const assert = require("node:assert");
const { sweep } = require("../dist/trace/time.js");
const { union, length } = require("./_snapshotCheck.js");

// ---- rows -> the input of sweep, as the reader makes it ----
// P prompt, N notice, R reply (calls: "Bash#id"; end: it finishes), X result of the call with that id, C cut, O other.
const P = (at) => ({ kind: "prompt", at });
const N = (at) => ({ kind: "notice", at });
const C = (at) => ({ kind: "cut", at });
const R = (at, ...calls) => ({ kind: "reply", at, calls });
const Rend = (at, request) => ({ kind: "reply", at, calls: [], finishes: true, request });
const X = (at, id) => ({ kind: "result", at, id });

function input(rows, more = {}) {
    const moments = [];
    const calls = [];
    const requests = new Map();
    let n = 0;
    rows.forEach((row, i) => {
        const moment = { kind: row.kind, at: row.at, order: [i, 0], request: null, n: null, finishes: row.finishes === true };
        if (row.kind === "reply") {
            moment.request = row.request ?? `row ${i}`;
            if (!requests.has(moment.request))
                requests.set(moment.request, ++n);
            moment.n = requests.get(moment.request);
            row.calls.forEach((text, block) => {
                const [tool, id] = text.split("#");
                calls.push({ id, n: ++n, request: moment.request, start: row.at, order: [i, block + 1], tool,
                    hidden: false, result: null });
            });
        }
        else if (row.kind === "prompt" || row.kind === "notice") {
            moment.n = ++n;
        }
        moments.push(moment);
    });
    rows.forEach((row, i) => {
        if (row.kind === "result")
            calls.find((c) => c.id === (row.id ?? calls[0].id)).result = { at: row.at, order: [i, 0] };
    });
    return { now: 0, running: false, moments, calls, ...more };
}

// [tool or doing, start, ms, own, end]
const boxes = (out) => out.segments.map((s) => [s.tool ?? s.doing, s.start, s.ms, s.own, s.end]);
const box = (name, start, ms, own = ms, end = "known") => [name, start, ms, own, end];
const total = (out, ...doing) => out.segments.filter((s) => doing.includes(s.doing)).reduce((n, s) => n + s.own, 0);
const totals = (out) => [total(out, "model", "tool"), total(out, "waiting for you"),
    total(out, "waiting for agents"), total(out, "unknown")];

function expect(rows, expected, sums, more) {
    const out = sweep(input(rows, more));
    assert.deepStrictEqual(boxes(out), expected);
    assert.deepStrictEqual(totals(out), sums, "work, waiting for you, waiting for agents, unknown");
    assert.strictEqual(sums.reduce((a, b) => a + b), out.stop - out.first);
    return out;
}

test("A: parallel tools share the time", () => {
    const out = expect([P(0), R(4000, "Read#a", "Bash#b", "Bash#c"), X(5000, "a"), X(7001, "b"), X(12001, "c"), Rend(15001)],
        [box("model", 0, 4000), box("Read", 4000, 1000, 334), box("Bash", 4000, 3001, 1334),
            box("Bash", 4000, 8001, 6333), box("model", 12001, 3000)], [15001, 0, 0, 0]);
    assert.deepStrictEqual([out.first, out.stop, out.missing, out.forYou], [0, 15001, false, []]);
    assert.deepStrictEqual(out.calls[0], { n: 3, ms: 1000, own: 334, end: "known", segment: 1 });
    assert.deepStrictEqual(out.segments.map((s) => s.n), [2, 3, 4, 5, 6]);
});

test("B: a missing result is guessed up to the next reply", () => {
    const out = expect([P(0), R(2000, "Bash"), Rend(9000)],
        [box("model", 0, 2000), box("Bash", 2000, 7000, 7000, "guessed")], [9000, 0, 0, 0]);
    assert.strictEqual(out.missing, false);
});

test("B: with nothing after it in a running agent, the call is still running", () => {
    const out = expect([P(0), R(2000, "Bash")],
        [box("model", 0, 2000), box("Bash", 2000, 8000, 8000, "running")], [10000, 0, 0, 0],
        { running: true, now: 10000 });
    assert.strictEqual(out.stop, 10000);
});

test("B: a prompt and no reply leaves the call lost", () => {
    const out = expect([P(0), R(2000, "Bash"), P(8000)],
        [box("model", 0, 2000), box("unknown", 2000, 6000)], [2000, 0, 0, 6000]);
    assert.strictEqual(out.missing, true);
    assert.deepStrictEqual(out.calls, [{ n: 3, ms: null, own: null, end: null, segment: null }]);
});

test("C: a call that went to the background", () => {
    expect([P(0), R(3000, "Bash"), X(3200), Rend(5200), N(65200), Rend(68200)],
        [box("model", 0, 3000), box("Bash", 3000, 200), box("model", 3200, 2000),
            box("waiting for agents", 5200, 60000), box("model", 65200, 3000)], [8200, 0, 60000, 0]);
});

test("D: a prompt while a tool is open changes nothing", () => {
    expect([P(0), R(2000, "Bash"), P(5000), X(9000), Rend(11000)],
        [box("model", 0, 2000), box("Bash", 2000, 7000), box("model", 9000, 2000)], [11000, 0, 0, 0]);
});

test("E: a notice in the middle of a reply", () => {
    const rows = [P(0), N(5000), { ...R(8000), request: "r" }, N(9000), Rend(12000, "r"), P(20000), P(23000), Rend(25000)];
    // Nothing has replied between the two prompts, so that stretch is a wait too.
    const out = expect(rows, [box("model", 0, 12000), box("waiting for you", 12000, 11000), box("model", 23000, 2000)],
        [14000, 11000, 0, 0]);
    assert.strictEqual(out.segments[0].n, input(rows).moments[2].n, "one step");
    assert.deepStrictEqual(out.forYou, [{ start: 12000, ms: 11000 }]);
});

test("F: a restarted agent waited for agents", () => {
    expect([N(0), Rend(6000), N(126000), Rend(130000)],
        [box("model", 0, 6000), box("waiting for agents", 6000, 120000), box("model", 126000, 4000)],
        [10000, 0, 120000, 0]);
});

test("G: equal times", () => {
    expect([P(0), R(1000, "Read#a"), X(1000, "a"), R(1000, "Bash#b"), X(3000, "b"), Rend(3000), P(3000), Rend(4000)],
        [box("model", 0, 1000), box("Read", 1000, 0), box("Bash", 1000, 2000), box("model", 3000, 1000)],
        [4000, 0, 0, 0]);
});

const AGENT_AND_BASH = [P(0), R(2000, "Agent#a", "Bash#b"), X(6000, "b"), X(12000, "a"), Rend(13000)];

test("H: an Agent call beside a tool", () => {
    expect(AGENT_AND_BASH, [box("model", 0, 2000), box("Agent", 2000, 10000, 6000), box("Bash", 2000, 4000),
        box("model", 12000, 1000)], [7000, 0, 6000, 0]);
});

test("H: a hidden agent has no segment, and the totals are the same", () => {
    const given = input(AGENT_AND_BASH);
    given.calls[0].hidden = true;
    const out = sweep(given);
    assert.deepStrictEqual(boxes(out), [box("model", 0, 2000), box("Bash", 2000, 4000),
        box("waiting for agents", 6000, 6000), box("model", 12000, 1000)]);
    assert.deepStrictEqual([out.segments[2].tool, out.segments[2].n], [null, null]);
    assert.deepStrictEqual(out.calls[0], { n: 3, ms: null, own: null, end: null, segment: null });
    assert.deepStrictEqual(totals(out), [7000, 0, 6000, 0]);
    assert.strictEqual(out.missing, false);
});

test("I: overlapping agents", () => {
    const works = (from, to) => sweep(input([P(from), Rend(to)]));
    const all = [works(0, 10000), works(2000, 8000), works(4000, 14000)];
    assert.strictEqual(all.reduce((n, out) => n + total(out, "model", "tool"), 0), 26000);
    assert.strictEqual(length(union(all.flatMap((out) => out.segments.map((s) => [s.start, s.start + s.ms])))), 14000);
});

test("J: a result before its call counts at the call's start", () => {
    expect([P(0), X(3500, "a"), R(4000, "Read#a"), Rend(6000)],
        [box("model", 0, 4000), box("Read", 4000, 0), box("model", 4000, 2000)], [6000, 0, 0, 0]);
});

test("K: text alone does not finish a reply", () => {
    expect([P(0), R(3000), P(60000), R(62000)],
        [box("model", 0, 3000), box("unknown", 3000, 57000), box("model", 60000, 2000)], [5000, 0, 0, 57000]);
});

test("L: a result and a prompt at the same time, in either order", () => {
    for (const same of [[X(5000), P(5000)], [P(5000), X(5000)]]) {
        expect([P(0), R(2000, "Bash"), ...same, Rend(7000)],
            [box("model", 0, 2000), box("Bash", 2000, 3000), box("model", 5000, 2000)], [7000, 0, 0, 0]);
    }
});

const TWO_WAITS = (agentBack) => [P(0), R(1000, "Agent#a", "AskUserQuestion#q"), X(agentBack, "a"), X(5000, "q"), Rend(6000)];

test("M: two waiting calls at once", () => {
    const out = expect(TWO_WAITS(2000), [box("model", 0, 1000), box("Agent", 1000, 1000),
        box("AskUserQuestion", 1000, 4000, 3000), box("model", 5000, 1000)], [2000, 3000, 1000, 0]);
    assert.deepStrictEqual(out.forYou, [{ start: 2000, ms: 3000 }]);
    const both = expect(TWO_WAITS(5000), [box("model", 0, 1000), box("Agent", 1000, 4000),
        box("AskUserQuestion", 1000, 4000, 0), box("model", 5000, 1000)], [2000, 0, 4000, 0]);
    assert.deepStrictEqual(both.forYou, []);
});

test("N: no result, then a restart", () => {
    const out = expect([N(0), R(2000, "Bash"), N(100000), Rend(104000)],
        [box("model", 0, 2000), box("unknown", 2000, 98000), box("model", 100000, 4000)], [6000, 0, 0, 98000]);
    assert.strictEqual(out.missing, true);
});

test("O: a notice between two parallel results changes nothing", () => {
    expect([P(0), R(2000, "Read#a", "Bash#b"), X(3000, "a"), N(3500), X(5000, "b"), Rend(6000)],
        [box("model", 0, 2000), box("Read", 2000, 1000, 500), box("Bash", 2000, 3000, 2500), box("model", 5000, 1000)],
        [6000, 0, 0, 0]);
});

test("an interruption ends a lost call, and main then waits", () => {
    expect([P(0), R(2000, "Bash"), C(5000), P(9000), Rend(10000)], [box("model", 0, 2000), box("unknown", 2000, 3000),
        box("waiting for you", 5000, 4000), box("model", 9000, 1000)], [3000, 4000, 0, 3000]);
    // A running session that was interrupted owes nothing.
    assert.strictEqual(sweep(input([P(0), R(2000), C(5000)], { running: true, now: 60000 })).stop, 5000);
});

test("a running agent that owes a reply is at the model up to now", () => {
    const out = expect([P(0), R(2000, "Read"), X(3000)],
        [box("model", 0, 2000), box("Read", 2000, 1000), box("model", 3000, 4000, 4000, "running")],
        [7000, 0, 0, 0], { running: true, now: 7000 });
    assert.strictEqual(out.segments[2].n, null);
});

test("a running agent that has finished, or a now before the last row, adds nothing", () => {
    assert.strictEqual(sweep(input([P(0), Rend(2000)], { running: true, now: 9000 })).stop, 2000);
    const out = sweep(input([P(0), R(2000, "Bash")], { running: true, now: 1000 }));
    assert.strictEqual(out.stop, 2000);
    assert.deepStrictEqual(out.calls[0], { n: 3, ms: 0, own: 0, end: "running", segment: 1 });
});

test("no moments: no span, and a call without a time is missing", () => {
    assert.deepStrictEqual(sweep({ now: 5, running: true, moments: [], calls: [] }),
        { first: null, stop: null, segments: [], forYou: [], calls: [], missing: false });
    const given = input([P(0), R(1000, "Read"), Rend(2000)]);
    given.calls[0].start = null;
    const out = sweep(given);
    assert.strictEqual(out.missing, true);
    assert.deepStrictEqual(out.calls, [{ n: 3, ms: null, own: null, end: null, segment: null }]);
    assert.strictEqual(total(out, "model"), 2000);
});

// ---- 5,000 made-up agents ----
function seeded(seed) {
    return () => {
        seed = seed + 0x6D2B79F5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

function randomAgent(random) {
    const below = (n) => Math.floor(random() * n);
    const rows = [];
    const open = [];
    let at = 1000000;
    let made = 0;
    for (let i = below(30); i > 0; i--) {
        at += random() < 0.35 ? 0 : below(5000);
        const what = below(10);
        if (what < 4) {
            const calls = [...Array(random() < 0.5 ? 0 : 1 + below(4))].map(() => {
                const id = `c${++made}`;
                open.push(id);
                return `${["Read", "Bash", "Agent", "AskUserQuestion"][below(4)]}#${id}`;
            });
            const request = random() < 0.25 ? "shared" : undefined;
            rows.push(calls.length || random() < 0.5 ? { ...R(at, ...calls), request } : Rend(at, request));
            // Now and then the result row carries an earlier time than its call.
            if (calls.length && random() < 0.1)
                rows.push(X(at - below(3000), open.pop()));
        }
        else if (what < 7 && open.length) {
            rows.push(X(at, open.splice(below(open.length), 1)[0]));
        }
        else {
            rows.push([P, N, C, (t) => ({ kind: "other", at: t })][below(4)](at));
        }
    }
    const given = input(rows, { running: random() < 0.5, now: at - 1000 + below(20000) });
    for (const call of given.calls) {
        call.hidden = call.tool === "Agent" && random() < 0.3;
        if (random() < 0.05)
            Object.assign(call, { start: null, result: null });
    }
    return given;
}

function shuffled(list, random) {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

function holds(given, out) {
    if (!given.moments.length) {
        assert.deepStrictEqual([out.first, out.stop, out.segments, out.forYou], [null, null, [], []]);
        return;
    }
    const span = out.stop - out.first;
    assert.strictEqual(out.segments.reduce((n, s) => n + s.own, 0), span, "own adds up to the span");
    const calls = [];
    const rest = [];
    out.segments.forEach((s, i) => {
        assert.ok(Number.isInteger(s.ms) && Number.isInteger(s.own) && s.own >= 0 && s.own <= s.ms, "lengths");
        assert.ok(s.start >= out.first && s.start + s.ms <= out.stop, "inside the span");
        const last = out.segments[i - 1];
        assert.ok(!last || last.start < s.start || (last.start === s.start && (last.n ?? 1e9) <= (s.n ?? 1e9)), "order");
        if (s.tool === null)
            assert.ok(s.own === s.ms && s.ms > 0);
        (s.tool === null ? rest : calls).push([s.start, s.start + s.ms]);
    });
    // Every moment has one answer: nothing is left out, and a stretch without a call overlaps nothing that had
    // the time. A hidden agent's wait can lie under a later waiting call, which then has none of it.
    assert.strictEqual(length(union([...calls, ...rest])), span, "no moment without an answer");
    const isHiding = given.calls.some((c) => c.hidden);
    const owners = union(out.segments.filter((s) => s.tool !== null && (s.doing === "tool" || !isHiding))
        .map((s) => [s.start, s.start + s.ms]));
    assert.strictEqual(length(union([...owners, ...rest])),
        length(owners) + rest.reduce((n, [a, b]) => n + b - a, 0), "one answer");
    out.forYou.forEach((w, i) => assert.ok(w.ms > 0 && (!i || w.start > out.forYou[i - 1].start + out.forYou[i - 1].ms)));
    assert.strictEqual(out.forYou.reduce((n, w) => n + w.ms, 0), total(out, "waiting for you"));
    assert.deepStrictEqual(out.calls.map((c) => c.n), given.calls.map((c) => c.n), "calls in the order given");
    for (const c of out.calls) {
        if (c.segment === null)
            assert.deepStrictEqual([c.ms, c.own, c.end], [null, null, null]);
        else
            assert.deepStrictEqual([out.segments[c.segment].n, out.segments[c.segment].ms, out.segments[c.segment].own,
                out.segments[c.segment].end], [c.n, c.ms, c.own, c.end]);
    }
}

test("5,000 made-up agents: the sums hold, and the order of the input does not matter", () => {
    const random = seeded(20261225);
    const seen = new Set();
    for (let i = 0; i < 5000; i++) {
        const given = randomAgent(random);
        const before = structuredClone(given);
        const out = sweep(given);
        assert.deepStrictEqual(given, before, "the input is left alone");
        holds(given, out);
        const again = sweep({ ...given, moments: shuffled(given.moments, random), calls: shuffled(given.calls, random) });
        const byN = (calls) => [...calls].sort((a, b) => a.n - b.n);
        assert.deepStrictEqual({ ...again, calls: byN(again.calls) }, { ...out, calls: byN(out.calls) }, `agent ${i}`);
        out.segments.forEach((s) => seen.add(`${s.doing} ${s.end}`));
    }
    for (const kind of ["model known", "model running", "tool known", "tool guessed", "tool running", "unknown known",
        "waiting for you known", "waiting for agents known", "waiting for agents running"])
        assert.ok(seen.has(kind), `the made-up agents reach: ${kind}`);
});

test("what is left over goes to the earliest calls, one ms each", () => {
    const { segments } = sweep(input([P(0), R(1000, "Read#a", "Bash#b", "Bash#c"), X(1005, "a"), X(1005, "b"), X(1005, "c"), Rend(2000)]));
    assert.deepStrictEqual(segments.filter((s) => s.doing === "tool").map((s) => s.own), [2, 2, 1]);
});

test("a reply that finishes while a call is open does not finish the turn", () => {
    const given = input([P(0), R(2000, "Bash#a"), Rend(3000), X(5000, "a"), P(9000)]);
    // The result counts, but no row of its own marks its time.
    given.moments = given.moments.map((m) => m.kind === "result" ? { ...m, kind: "other" } : m);
    const { segments, forYou } = sweep(given);
    assert.deepStrictEqual(forYou, []);
    assert.deepStrictEqual(segments.filter((s) => s.doing !== "tool" && s.start >= 5000).map((s) => s.doing), ["unknown"]);
});

test("a call without a result is not guessed across an interruption, though a reply follows", () => {
    const { segments, missing } = sweep(input([P(0), R(2000, "Bash#a"), C(5000), R(9000), Rend(10000)]));
    assert.deepStrictEqual([segments.filter((s) => s.tool !== null), missing], [[], true]);
});

// ---- speed: a log made to be slow must not stop the server

const timed = (given, ...more) => {
    // Processor time, so that a busy machine does not count against the code.
    const started = process.cpuUsage();
    const out = sweep(given, ...more);
    const { user, system } = process.cpuUsage(started);
    return { out, took: (user + system) / 1000 };
};

test("40,000 calls without a result are placed at once", () => {
    const rows = Array.from({ length: 40000 }, (_, i) => R(i * 10, `Bash#${i}`));
    const { out, took } = timed(input(rows));
    assert.strictEqual(out.segments.filter((s) => s.tool !== null).length, 39999);
    assert.ok(took < 2000, `${took} ms`);
});

test("20,000 calls open at once share the time at once, to the last ms", () => {
    const n = 20000;
    const rows = [...Array.from({ length: n }, (_, i) => R(i * 7, `Bash#${i}`)),
        ...Array.from({ length: n }, (_, i) => X(n * 7 + i * 11, String(i)))];
    // The results are matched here: input would look through all calls for each one.
    const given = input(rows.map((row) => row.kind === "reply" ? { ...row, request: "one" } : { kind: "other", at: row.at }));
    const byId = new Map(given.calls.map((c) => [c.id, c]));
    rows.forEach((row, i) => {
        if (row.kind === "result") {
            given.moments[i].kind = "result";
            byId.get(row.id).result = { at: row.at, order: [i, 0] };
        }
    });
    const { out, took } = timed(given);
    assert.ok(out.calls.every((c) => c.segment !== null));
    assert.strictEqual(out.segments.reduce((sum, s) => sum + s.own, 0), out.stop - out.first);
    assert.ok(out.segments.every((s) => s.own >= 0 && s.own <= s.ms));
    assert.ok(took < 2000, `${took} ms`);
});

test("work past the budget gives no times at all", () => {
    const given = input([P(0), R(1000, "Read#a", "Read#b"), X(2000, "a"), X(3000, "b"), Rend(4000)]);
    given.calls.forEach((c) => c.hidden = true);
    // 5 moments, 2 calls and 3 shares of hidden tools.
    assert.strictEqual(sweep(given, 9), null);
    assert.notStrictEqual(sweep(given, 10), null);
    assert.strictEqual(sweep(input([P(0), Rend(1)]), 1), null);
});

// A result that hands in an agent's report.
const Report = (at, id) => ({ kind: "result", at, id, finishes: true });
const HOURS = 7200000;

test("P: a report finishes the reply, and a restart hours later was a wait", () => {
    const out = sweep(input([N(0), R(2000, "SubagentHandback#a"), Report(2100, "a"), N(2100 + HOURS), Rend(5100 + HOURS)]));
    assert.deepStrictEqual(boxes(out), [box("model", 0, 2000), box("SubagentHandback", 2000, 100), box("waiting for agents", 2100, HOURS),
        box("model", 2100 + HOURS, 3000)]);
    assert.deepStrictEqual(totals(out), [5100, 0, HOURS, 0]);
});

test("after a report a reply of any request is model, a prompt ends a wait for you, and a running agent owes nothing", () => {
    const rows = [P(0), R(2000, "SubagentHandback#a"), Report(2100, "a")];
    assert.deepStrictEqual(totals(sweep(input([...rows, Rend(4000)]))), [4000, 0, 0, 0]);
    assert.deepStrictEqual(totals(sweep(input([...rows, P(9100)]))), [2100, 7000, 0, 0]);
    assert.strictEqual(sweep({ ...input(rows), running: true, now: 50000 }).stop, 2100);
    // A call that is still open: its result comes later and a reply is owed again.
    const open = input([P(0), R(2000, "SubagentHandback#a", "Bash#b"), Report(2100, "a"), X(3000, "b"), N(3000 + HOURS)]);
    assert.strictEqual(totals(sweep(open))[3], HOURS);
});

test("Q: a notice after a long silence shows no work", () => {
    const rows = (at) => [P(0), R(2000, "Bash#a"), X(3000, "a"), N(at), Rend(at + 2000)];
    const limit = 10 * 60 * 1000;
    assert.deepStrictEqual(totals(sweep(input(rows(3000 + limit)))), [5000 + limit, 0, 0, 0]);
    const out = sweep(input(rows(3001 + limit)));
    assert.deepStrictEqual(totals(out), [5000, 0, 0, limit + 1]);
    assert.deepStrictEqual(boxes(out)[2], box("unknown", 3000, limit + 1));
    // A reply that does come shows that the model worked, however long it took.
    assert.deepStrictEqual(totals(sweep(input([P(0), Rend(5 * limit)]))), [5 * limit, 0, 0, 0]);
});

const O = (at) => ({ kind: "other", at });
const MIN10 = 10 * 60 * 1000;
const doings = (out) => out.segments.filter((s) => s.tool === null).map((s) => [s.doing, s.ms]);
const below = (rows) => sweep(input(rows, { below: true }));

test("R: after a finished reply an agent stays idle until it replies, whatever is logged", () => {
    const queued = [P(0), Rend(1000), N(2000), N(2000 + HOURS), N(3000 + HOURS), Rend(4000 + HOURS)];
    // The first notice ends a wait; the silent hours too; a short one is model, and so is the reply that comes.
    assert.deepStrictEqual(doings(sweep(input(queued))), [["model", 1000], ["waiting for agents", 1000 + HOURS], ["model", 2000]]);
    const prompted = sweep(input([P(0), Rend(1000), N(2000), P(2000 + HOURS), Rend(3000 + HOURS)]));
    assert.deepStrictEqual(totals(prompted), [2000, HOURS, 1000, 0]);
    assert.deepStrictEqual(prompted.forYou, [{ start: 2000, ms: HOURS }]);
    // However long, a stretch that ends with a reply is model.
    assert.deepStrictEqual(totals(sweep(input([P(0), Rend(1000), N(2000), Rend(2000 + HOURS)]))), [1000 + HOURS, 0, 1000, 0]);
});

test("S: once it has replied, a long silence is unknown again", () => {
    const out = sweep(input([P(0), Rend(1000), P(2000), R(3000), N(3000 + HOURS), Rend(4000 + HOURS)]));
    assert.deepStrictEqual(totals(out), [3000, 1000, 0, HOURS]);
});

test("T: the stretch before a summary is a wait, and changes nothing", () => {
    const rows = [P(0), Rend(1000), O(1000 + HOURS), N(2000 + HOURS), Rend(3000 + HOURS)];
    assert.deepStrictEqual(totals(sweep(input(rows))), [2000, HOURS, 1000, 0]);
    assert.deepStrictEqual(totals(below(rows)), [2000, 0, 1000 + HOURS, 0]);
    // Before the finished reply there is nothing to wait after.
    assert.deepStrictEqual(totals(sweep(input([P(0), O(HOURS), Rend(HOURS + 1000)]))), [1000, 0, 0, HOURS]);
});

test("U: after an interruption main waits for who acts next", () => {
    const start = [P(0), R(1000), C(2000)];
    assert.deepStrictEqual(totals(sweep(input([...start, P(9000), Rend(10000)]))), [3000, 7000, 0, 0]);
    assert.deepStrictEqual(totals(sweep(input([...start, N(9000), Rend(10000)]))), [3000, 0, 7000, 0]);
    // It is idle after that, as after a finished reply.
    assert.deepStrictEqual(totals(sweep(input([...start, N(3000), P(3000 + HOURS), Rend(4000 + HOURS)]))),
        [3000, HOURS, 1000, 0]);
    // Below main an interruption changes nothing.
    assert.deepStrictEqual(totals(below([...start, N(9000), Rend(10000)])), [10000, 0, 0, 0]);
});

test("a running idle agent with a queued notice is waiting once the silence is long", () => {
    const rows = [P(0), Rend(1000), N(2000)];
    const at = (ms) => sweep(input(rows, { running: true, now: 2000 + ms }));
    assert.deepStrictEqual(boxes(at(MIN10))[2], box("model", 2000, MIN10, MIN10, "running"));
    assert.deepStrictEqual(boxes(at(MIN10 + 1))[2], box("waiting for agents", 2000, MIN10 + 1, MIN10 + 1, "running"));
    // A prompt asks for a reply, and an agent that owes one is at the model.
    assert.strictEqual(sweep(input([P(0), Rend(1000), P(2000)], { running: true, now: 2000 + HOURS })).segments.at(-1).doing, "model");
    assert.strictEqual(sweep(input([P(0), R(1000), N(2000)], { running: true, now: 2000 + HOURS })).segments.at(-1).doing, "model");
});

test("a call without a result is lost at a prompt, notice or interruption, also while the session runs", () => {
    for (const boundary of [P, N, C]) {
        const out = sweep(input([P(0), R(1000, "Bash#a"), boundary(2000), P(99000)], { running: true, now: 100000 }));
        assert.ok(!out.segments.some((s) => s.tool === "Bash"), boundary(0).kind);
        assert.ok(out.missing && out.calls[0].ms === null);
    }
    const open = sweep(input([P(0), R(1000, "Bash#a")], { running: true, now: 100000 }));
    assert.deepStrictEqual(boxes(open).at(-1), box("Bash", 1000, 99000, 99000, "running"));
});
