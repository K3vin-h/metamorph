"use strict";
// buildSnapshot against the trace contract, on made-up homes in temp folders only.
const test = require("node:test");
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { buildSnapshot, stillAllowed, newNumbers, checkFacts, FactsError } = require("../dist/trace/facts.js");
const { brokenNotice, skippedNotice } = require("../dist/trace/factsCheck.js");
const { checkSnapshot } = require("./_snapshotCheck.js");
const f = require("./_traceFixture.js");

const { world } = f;
const T = Date.parse("2026-12-20T10:00:00.000Z");
const iso = (ms) => new Date(T + ms).toISOString();
// After the last row, so nothing is running.
const LATER = () => Date.now() + 1e9;

// Rows at a given time, in the repo of the world.
function rows(w, extra = {}) {
    const at = (ms, row) => ({ ...row, timestamp: iso(ms), cwd: w.at("repo"), ...extra });
    const say = (ms, request, content, { stop, ...more } = {}) => {
        const row = f.assistant(content, { requestRef: request, id: `m-${request}`,
            usage: { input_tokens: 1, cache_read_input_tokens: 10, cache_creation_input_tokens: 2, output_tokens: 3 }, ...more });
        row.message.model = "claude-opus-5-6";
        row.message.stop_reason = stop;
        return at(ms, row);
    };
    return {
        at, say,
        prompt: (ms, value = "go") => at(ms, f.prompt(value)),
        use: (ms, request, ...calls) => say(ms, request, calls.map(([id, name, input]) => f.toolUse(id, name, input ?? {}))),
        end: (ms, request) => say(ms, request, [f.text("done")], { stop: "end_turn" }),
        result: (ms, id, extra2) => at(ms, f.toolResult(id, "ok", extra2)),
        notice: (ms) => at(ms, f.user("news", { origin: { kind: "task-notification" } })),
    };
}
const metaOf = (fields) => ({ agentType: "Explore", spawnDepth: 1, finished: true, ...fields });

function checked(snapshot, { isFresh = true } = {}) {
    const { revision, overview, flame, traces, names } = snapshot;
    checkSnapshot({ snapshot: structuredClone({ revision, overview, flame, traces }), names, isFresh });
    for (const part of [snapshot.overview, snapshot.flame, ...snapshot.traces])
        checkFacts(part, snapshot.names);
    return snapshot;
}
const heldOf = (s) => JSON.parse(JSON.stringify({ revision: s.revision, overview: s.overview, flame: s.flame,
    traces: s.traces, policy: Number.parseInt(crypto.createHash("sha256").update(s.policy).digest("hex").slice(0, 12), 16) }));
const main = (s) => s.overview.agents[0];
const stepsOf = (s, id = "main") => s.traces.find((t) => t.agent === id).steps;
const segmentsOf = (s, id = "main") => s.flame.agents.find((a) => a.id === id).segments;

// The contract's tiny sample: a test fails, and Explore is started in the same reply.
function tiny(w) {
    const r = rows(w);
    w.log(w.main, [
        r.prompt(0),
        r.use(4000, "q1", ["c1", "Bash", { command: "npm test" }], ["c2", "Agent", { run_in_background: true }]),
        r.result(4000, "c2", { toolUseResult: { agentId: "aaa" } }),
        r.at(10000, f.toolResult("c1", "Exit code 1\n1 failing", { isError: true })),
        r.end(12000, "q2"),
    ]);
    const s = rows(w, { isSidechain: true });
    w.log(w.agent("aaa"), [s.prompt(4000), s.use(7000, "a1", ["d1", "Read", { file_path: w.at("repo/src/a.js") }]),
        s.result(8000, "d1"), s.end(10000, "a2")]);
    w.write(w.agent("aaa", "meta.json"), metaOf({ toolUseId: "c2" }));
}

test("one read gives the overview, the flame and a trace for each agent", () => world(async (w) => {
    tiny(w);
    const s = checked(await w.snapshot({ now: LATER() }));
    assert.strictEqual(s.revision, 1);
    assert.deepStrictEqual(s.overview.time, { work: 18000, clock: 12000, waitingForYou: 0, unknown: 0, about: false,
        missing: false });
    assert.strictEqual(s.overview.startedAt, iso(0));
    assert.deepStrictEqual(s.overview.agents.map((a) => [a.id, a.parentId, a.startedBy, a.name, a.start]),
        [["main", null, null, "main", 0], ["agent-1", "main", 4, "Explore", 4000]]);
    assert.deepStrictEqual(segmentsOf(s).map((x) => [x.doing, x.tool, x.start, x.ms, x.own, x.n, x.failed]), [
        ["model", null, 0, 4000, 4000, 2, false], ["tool", "Bash", 4000, 6000, 6000, 3, true],
        ["waiting for agents", "Agent", 4000, 0, 0, 4, false], ["model", null, 10000, 2000, 2000, 5, false]]);
    assert.deepStrictEqual(stepsOf(s).map((x) => [x.type, x.turn, x.request, x.ms, x.outcome, x.command, x.agent]), [
        ["prompt", 0, null, null, null, null, null], ["reply", 1, 1, 4000, null, null, null],
        ["tool", 1, 1, 6000, "failed", "Ran the tests", null], ["subagent", 1, 1, 0, "unknown", null, "agent-1"],
        ["reply", 2, 2, 2000, null, null, null]]);
    assert.strictEqual(stepsOf(s)[3].background, true);
    assert.deepStrictEqual(main(s).checks, [{ n: 3, kind: "test", same: 1, ok: false, start: 4000 }]);
    assert.deepStrictEqual(main(s).tools, [{ tool: "Bash", calls: 1, failed: 1, denied: 0, own: 6000, missing: false, unknown: 0 },
        { tool: "Agent", calls: 1, failed: 0, denied: 0, own: 0, missing: false, unknown: 1 }]);
    assert.strictEqual(s.ticking, false);
}));

test("each allowed log is opened once", () => world(async (w) => {
    tiny(w);
    const real = fs.promises.open;
    const opened = [];
    fs.promises.open = (file, ...rest) => {
        opened.push(path.basename(file));
        return real(file, ...rest);
    };
    try {
        await w.snapshot();
    }
    finally {
        fs.promises.open = real;
    }
    // The main log is opened twice: once for its folders, once for its facts.
    assert.deepStrictEqual(opened.sort(), [`${f.SESSION_ID}.jsonl`, `${f.SESSION_ID}.jsonl`, "agent-aaa.jsonl",
        "agent-aaa.meta.json"].sort());
}));

test("a tool with a call of unknown length says so", () => world(async (w) => {
    const r = rows(w);
    // The Bash call has no result, and a prompt comes before the next reply.
    w.log(w.main, [r.prompt(0), r.use(1000, "q1", ["c1", "Bash", {}], ["c2", "Read", {}]), r.result(2000, "c2"),
        r.prompt(50000), r.end(52000, "q2")]);
    const s = checked(await w.snapshot({ now: LATER() }));
    assert.deepStrictEqual(main(s).tools.map((t) => [t.tool, t.missing]), [["Read", false], ["Bash", true]]);
    assert.strictEqual(main(s).time.missing, true);
    assert.deepStrictEqual(stepsOf(s).filter((x) => x.tool).map((x) => [x.ms, x.end, x.segment === null, x.outcome]),
        [[null, null, true, "unknown"], [1000, "known", false, "ok"]]);
}));

test("background, denied, interrupted and unanswered calls", () => world(async (w) => {
    const r = rows(w);
    w.log(w.main, [r.prompt(0),
        r.use(1000, "q1", ["b", "Bash", { command: "npm test", run_in_background: true }], ["d", "Bash", { command: "npm test" }],
            ["i", "Bash", { command: "npm test" }], ["u", "Edit", { file_path: "x.js" }]),
        r.result(1100, "b", { toolUseResult: { backgroundTaskId: "t1" } }),
        r.result(1200, "d", { isError: true, toolDenialKind: "user-rejected" }),
        r.result(1300, "i", { toolUseResult: { interrupted: true } })]);
    const running = checked(await w.snapshot({ now: T + 9000 }));
    assert.deepStrictEqual(stepsOf(running).filter((x) => x.tool).map((x) => [x.outcome, x.background, x.end, x.ms]), [
        ["unknown", true, "known", 100], ["denied", false, "known", 200], ["unknown", false, "known", 300],
        ["unknown", false, "running", 8000]]);
    assert.strictEqual(running.ticking, true);
    assert.strictEqual(running.overview.session.running, true);
    assert.strictEqual(running.overview.background, 1);
    assert.deepStrictEqual(main(running).checks.map((c) => [c.ok, c.same]), [[null, 1], [null, 1]]);
    assert.deepStrictEqual(main(running).files, []);
    assert.deepStrictEqual([main(running).errors, stepsOf(running)[3].checks], [[], []]);
}));

test("a restarted agent keeps its row, and the gap is a wait for agents", () => world(async (w) => {
    const s = rows(w, { isSidechain: true });
    w.log(w.main, [rows(w).prompt(0)]);
    w.log(w.agent("aaa"), [s.prompt(0), s.end(6000, "a1"), s.prompt(126000, "more"), s.end(130000, "a2")]);
    const made = checked(await w.snapshot({ now: LATER() }));
    assert.strictEqual(made.overview.agents.length, 2);
    assert.deepStrictEqual(made.overview.agents[1].time, { work: 10000, waitingForYou: 0, waitingForAgents: 120000,
        unknown: 0, about: false, missing: false });
}));

test("a finished mark counts only until the agent goes on", () => world(async (w) => {
    const s = rows(w, { isSidechain: true });
    w.log(w.main, [rows(w).prompt(0)]);
    w.log(w.agent("aaa"), [s.prompt(0), s.end(1000, "a1")]);
    w.write(w.agent("aaa", "meta.json"), metaOf({ finished: undefined, stoppedByUser: true }));
    const status = async () => (await w.snapshot({ now: LATER() })).overview.agents[1].status;
    const written = (ms) => fs.utimesSync(w.agent("aaa", "meta.json"), (T + ms) / 1000, (T + ms) / 1000);
    written(0);
    assert.strictEqual(await status(), "stopped");
    written(-5000);
    assert.strictEqual(await status(), "unknown");
}));

test("rows out of order, a repeated row, and rows that make steps without time", () => world(async (w) => {
    const r = rows(w);
    const call = r.use(4000, "q1", ["c1", "Read", {}]);
    const lost = r.at(3500, f.toolResult("c1", "x"));
    const timeless = { ...r.prompt(0), timestamp: undefined };
    w.log(w.main, [r.at(-500, f.summaryBoundary(1, 1)), r.prompt(0), call, call, lost, timeless, r.end(6000, "q2")]);
    const s = checked(await w.snapshot({ now: LATER() }));
    assert.strictEqual(s.overview.startedAt, iso(-500));
    assert.deepStrictEqual(stepsOf(s).map((x) => [x.type, x.start]), [["summary", 0], ["prompt", 500], ["reply", 500],
        ["tool", 4500], ["prompt", null], ["reply", 4500]]);
    assert.strictEqual(main(s).time.work, 6000);
}));

test("an API error and a synthetic reply are steps without a request", () => world(async (w) => {
    const r = rows(w);
    const synthetic = r.say(3000, "s", [f.text("No response requested.")]);
    synthetic.message.model = "<synthetic>";
    w.log(w.main, [r.prompt(0), r.say(2000, "e", [f.text("API Error")], { isApiErrorMessage: true }), synthetic,
        r.end(4000, "q1")]);
    const s = checked(await w.snapshot({ now: LATER() }));
    assert.deepStrictEqual(stepsOf(s).map((x) => [x.type, x.request, x.turn]), [["prompt", null, 0], ["error", null, 0],
        ["reply", null, 1], ["reply", 1, 2]]);
    assert.deepStrictEqual(main(s).errors, [{ n: 2, tool: null, start: 0 }]);
    assert.strictEqual(main(s).requests, 1);
}));

test("changed lines come from the result alone", () => world(async (w) => {
    const r = rows(w);
    const answer = (ms, id, toolUseResult) => r.result(ms, id, { toolUseResult });
    w.log(w.main, [r.use(0, "q1", ["a", "Edit", {}], ["b", "Write", {}], ["c", "Read", {}], ["d", "Grep", {}]),
        answer(1, "a", { structuredPatch: [{ lines: [" a", "+b", "+c", "-d"] }] }),
        answer(2, "b", { type: "create", content: "1\n2\n3\n", structuredPatch: [] }),
        answer(3, "c", { file: { numLines: 120 } }), answer(4, "d", {})]);
    const s = checked(await w.snapshot({ now: LATER() }));
    assert.deepStrictEqual(stepsOf(s).filter((x) => x.tool).map((x) => x.lines), [{ added: 2, removed: 1, read: null },
        { added: 3, removed: 0, read: null }, { added: null, removed: null, read: 120 }, null]);
}));

test("an excluded agent is only a number", () => world(async (w) => {
    tiny(w);
    w.write(w.agent("aaa", "meta.json"), metaOf({ agentType: "my-own-agent", toolUseId: "c2", model: "claude-haiku-4-5" }));
    w.write(w.at("home/.claude/agents/my-own-agent.md"), "");
    w.config({ trace: { exclude: { agents: ["my-own-agent"] } } });
    const s = checked(await w.snapshot({ now: LATER() }));
    assert.strictEqual(s.overview.hidden, 1);
    assert.deepStrictEqual(s.overview.agents.map((a) => a.id), ["main"]);
    const step = stepsOf(s)[3];
    assert.deepStrictEqual([step.agent, step.start, step.ms, step.own, step.end, step.segment],
        ["hidden", null, null, null, null, null]);
    assert.strictEqual(main(s).tools.find((t) => t.tool === "Agent").missing, true);
    assert.ok(!JSON.stringify([s.overview, s.flame, s.traces]).includes("haiku"));
    assert.ok(!JSON.stringify([s.overview, s.flame, s.traces]).includes("my-own-agent"));
}));

test("agents are numbered by their first row, files by their first use, and a running server keeps both", () => world(async (w) => {
    const r = rows(w);
    const s = rows(w, { isSidechain: true });
    const read = (builder, ms, request, id, file) => [builder.use(ms, request, [id, "Read", { file_path: w.at("repo", file) }]),
        builder.result(ms + 1, id)];
    w.log(w.main, [r.prompt(0), ...read(r, 9000, "q1", "c1", "late.js"), ...read(r, 9500, "q2", "c2", "early.js")]);
    w.log(w.agent("zzz"), [s.prompt(1000), ...read(s, 2000, "z1", "z", "early.js")]);
    w.log(w.agent("bbb"), [s.prompt(3000)]);
    w.log(w.agent("aaa"), [s.prompt(3000)]);
    const numbers = newNumbers();
    const made = checked(await w.snapshot({ now: LATER(), numbers }));
    const starts = (snapshot) => snapshot.overview.agents.map((a) => [a.id, a.start]);
    // zzz started first; aaa and bbb at once, so the logged ID decides.
    assert.deepStrictEqual(starts(made), [["main", 0], ["agent-1", 1000], ["agent-2", 3000], ["agent-3", 3000]]);
    assert.deepStrictEqual(made.overview.agents[1].files.map((x) => x.file), [1]);
    assert.deepStrictEqual(main(made).files.map((x) => x.file), [1, 2]);

    // The session grows: an agent that turns up late with an earlier time takes the next number.
    w.log(w.agent("ccc"), [s.prompt(500)]);
    const after = checked(await w.snapshot({ now: LATER(), numbers }), { isFresh: false });
    assert.deepStrictEqual(starts(after), [["main", 0], ["agent-1", 1000], ["agent-2", 3000], ["agent-3", 3000],
        ["agent-4", 500]]);
    assert.deepStrictEqual(main(after).files.map((x) => x.file), [1, 2]);
    // A separate run numbers by time again.
    assert.deepStrictEqual(starts(checked(await w.snapshot({ now: LATER() })))[1], ["agent-1", 500]);
}));

test("workflow agents are read, as main's unless something says otherwise", () => world(async (w) => {
    tiny(w);
    const s = rows(w, { isSidechain: true });
    w.log(w.flow("wf_1", "www"), [s.prompt(5000), s.end(6000, "w1")]);
    w.log(w.flow("wf_1", "ttt"), [s.prompt(5500), s.end(6000, "t1")]);
    w.write(w.flow("wf_1", "ttt", "meta.json"), metaOf({ parentAgentId: "aaa" }));
    // The same ID again, in another run.
    w.log(w.flow("wf_2", "www"), [s.prompt(1)]);
    const made = checked(await w.snapshot({ now: LATER() }));
    assert.deepStrictEqual(made.overview.agents.map((a) => [a.parentId, a.depth, a.start]),
        [[null, 0, 0], ["main", 1, 4000], ["agent-1", 2, 5500], ["main", 1, 5000]]);
    assert.ok(made.overview.notices.includes("1 agent file was skipped."));
    assert.ok(!made.overview.notices.includes("Some subagents have no log that could be read."));
    for (const file of [w.flow("wf_1", "www"), path.dirname(w.flow("wf_1", "www"))])
        assert.ok(made.watch.includes(file), file);
    // Any other folder is not read; a log's name in it is said.
    w.write(path.join(path.dirname(w.agent("x")), "other", "note.txt"), "");
    assert.ok(!(await w.snapshot()).overview.notices.includes("Some subagents have no log that could be read."));
    w.log(path.join(path.dirname(w.agent("x")), "other", "agent-o.jsonl"), [s.prompt(1)]);
    assert.ok((await w.snapshot()).overview.notices.includes("Some subagents have no log that could be read."));
}));

test("linked, damaged and too large logs", () => world(async (w) => {
    tiny(w);
    const s = rows(w, { isSidechain: true });
    w.log(w.at("elsewhere/agent-far.jsonl"), [s.prompt(1)]);
    fs.symlinkSync(w.at("elsewhere/agent-far.jsonl"), w.agent("link"));
    fs.mkdirSync(path.dirname(path.dirname(w.flow("wf_1", "x"))), { recursive: true });
    fs.symlinkSync(w.at("elsewhere"), path.dirname(w.flow("wf_1", "x")));
    w.log(w.agent("big"), []);
    fs.truncateSync(w.agent("big"), 200 * 1024 * 1024 + 1);
    fs.appendFileSync(w.agent("aaa"), "{broken\n");
    const made = checked(await w.snapshot({ now: LATER() }));
    const [, broken, big] = made.overview.agents;
    assert.strictEqual(made.overview.agents.length, 3);
    for (const row of [broken, big])
        assert.deepStrictEqual([row.steps, row.time, row.tools, row.contexts, row.start], [null, null, null, null, null]);
    assert.deepStrictEqual([stepsOf(made, broken.id), segmentsOf(made, big.id)], [null, null]);
    assert.strictEqual(made.overview.time.missing, true);
    for (const words of ["The subagent logs could not be listed.", "1 agent file was skipped.",
        "A log could not be read in full, so its numbers are unknown.", "1 log line could not be read."])
        assert.ok(made.overview.notices.includes(words), words);
    fs.truncateSync(w.main, 200 * 1024 * 1024 + 1);
    await assert.rejects(w.snapshot(), { reason: "too-large" });
}));

test("a log that shrinks while it is read gives no numbers", () => world(async (w) => {
    tiny(w);
    const real = fs.promises.open;
    fs.promises.open = async (file, ...rest) => {
        const handle = await real(file, ...rest);
        if (String(file) === w.agent("aaa")) {
            const read = handle.read.bind(handle);
            handle.read = async (...args) => {
                const out = await read(...args);
                fs.truncateSync(w.agent("aaa"), 1);
                return out;
            };
        }
        return handle;
    };
    try {
        assert.strictEqual(checked(await w.snapshot()).overview.agents[1].steps, null);
    }
    finally {
        fs.promises.open = real;
    }
}));

test("a log that grows while it is read shows in the next revision", () => world(async (w) => {
    tiny(w);
    const real = fs.promises.open;
    let isGrown = false;
    fs.promises.open = async (file, ...rest) => {
        const handle = await real(file, ...rest);
        if (String(file) === w.agent("aaa")) {
            const read = handle.read.bind(handle);
            handle.read = async (...args) => {
                const out = await read(...args);
                if (!isGrown) {
                    isGrown = true;
                    fs.appendFileSync(w.agent("aaa"), `${JSON.stringify(rows(w, { isSidechain: true }).prompt(11000))}\n`);
                }
                return out;
            };
        }
        return handle;
    };
    try {
        const first = await w.snapshot({ held: null, now: LATER() });
        assert.ok(isGrown);
        assert.notStrictEqual((await w.snapshot({ have: first.revision, now: LATER() })).same, true);
    }
    finally {
        fs.promises.open = real;
    }
}));

// ---------------------------------------------------------------- who a user row comes from

const from = (r, ms, kind, extra = {}) => r.at(ms, f.user("a message", { isMeta: true, origin: { kind }, ...extra }));
const meta = (r, ms) => r.at(ms, f.user("a note", { isMeta: true }));

test("a row from another agent is a notice, also with a typed source", () => world(async (w) => {
    const r = rows(w);
    w.log(w.main, [r.prompt(0), r.end(1000, "q1"), from(r, 5000, "peer", { promptSource: "typed" }), r.end(6000, "q2"),
        meta(r, 8000), r.prompt(9000), r.end(10000, "q3")]);
    const s = checked(await w.snapshot({ now: LATER() }));
    assert.deepStrictEqual(stepsOf(s).map((x) => [x.type, x.turn]), [["prompt", 0], ["reply", 1], ["notice", 1],
        ["reply", 2], ["prompt", 2], ["reply", 3]]);
    // The row without an origin makes no moment in main: the gap up to the prompt is still a wait for you.
    assert.deepStrictEqual([main(s).time.waitingForAgents, main(s).time.waitingForYou, main(s).time.unknown],
        [4000, 3000, 0]);
}));

test("below main, a row without origin after a finished reply is a message too", () => world(async (w) => {
    w.log(w.main, [rows(w).prompt(0)]);
    const r = rows(w, { isSidechain: true });
    w.log(w.agent("aaa"), [r.prompt(0), r.end(1000, "a1"), meta(r, 5000), r.use(6000, "a2", ["c1", "Read", {}]),
        meta(r, 6500), r.result(7000, "c1"), r.end(8000, "a3"), from(r, 9000, "coordinator"), r.end(10000, "a4"),
        from(r, 12000, "task-notification"), r.end(13000, "a5")]);
    const s = checked(await w.snapshot({ now: LATER() }));
    assert.deepStrictEqual(stepsOf(s, "agent-1").map((x) => x.type), ["prompt", "reply", "notice", "reply", "tool",
        "reply", "notice", "reply", "notice", "reply"]);
    const { waitingForAgents, unknown, work } = s.overview.agents[1].time;
    assert.deepStrictEqual([waitingForAgents, unknown, work], [7000, 0, 6000]);
}));

// ---------------------------------------------------------------- whose a workflow run is

// main starts Explore, which starts a workflow of one agent; a second run that no log names has one too.
function workflows(w) {
    tiny(w);
    const s = rows(w, { isSidechain: true });
    w.log(w.agent("aaa"), [s.prompt(4000), s.use(5000, "a1", ["w1", "Workflow", {}]),
        s.result(5100, "w1", { toolUseResult: { runId: "wf_named" } }), s.end(10000, "a2")]);
    w.log(w.flow("wf_named", "nnn"), [s.prompt(6000)]);
    w.log(w.flow("wf_lost", "lll"), [s.prompt(7000)]);
}
const places = (s) => s.overview.agents.map((a) => [a.start, a.parentId]);

test("a run's agents are the children of the agent whose log holds the Workflow result", () => world(async (w) => {
    workflows(w);
    const s = checked(await w.snapshot({ now: LATER() }));
    assert.deepStrictEqual(places(s), [[0, null], [4000, "main"], [6000, "agent-1"], [7000, "main"]]);
    assert.strictEqual(s.overview.agents[2].startedBy, null);
}));

test("with an exclusion, a run nobody names is closed, and so are those of an excluded agent", () => world(async (w) => {
    workflows(w);
    w.config({ trace: { exclude: { agents: ["somebody-else"] } } });
    w.write(w.flow("wf_named", "nnn", "meta.json"), metaOf({ agentType: "Plan" }));
    w.write(w.flow("wf_lost", "lll", "meta.json"), metaOf({ agentType: "Plan" }));
    let s = checked(await w.snapshot({ now: LATER() }));
    assert.deepStrictEqual([places(s), s.overview.hidden], [[[0, null], [4000, "main"], [6000, "agent-1"]], 1]);
    w.config({ trace: { exclude: { agents: ["Explore"] } } });
    s = checked(await w.snapshot({ now: LATER() }));
    assert.deepStrictEqual([places(s), s.overview.hidden], [[[0, null]], 3]);
}));

// ---------------------------------------------------------------- what a kept snapshot is held to

test("a kept snapshot of one session is never given for another", () => world(async (w) => {
    tiny(w);
    const held = heldOf(await w.snapshot({ held: null }));
    const other = "0a1b2c3d-0000-4000-8000-000000000002";
    const file = w.log(path.join(path.dirname(w.main), `${other}.jsonl`), [rows(w).prompt(0)]);
    const given = await buildSnapshot(file, w.projects, { ...w.options, held });
    assert.deepStrictEqual([given.overview.session.id, given.overview.agents.length, given.overview.agents[0].steps],
        [other, 1, 1]);
    // Two sessions with the same files beside them are still two.
    const twin = "0a1b2c3d-0000-4000-8000-000000000003";
    const same = w.log(path.join(path.dirname(w.main), `${twin}.jsonl`), [rows(w).prompt(0)]);
    const alone = heldOf(await buildSnapshot(file, w.projects, { ...w.options, held: null }));
    assert.strictEqual((await buildSnapshot(same, w.projects, { ...w.options, held: alone })).overview.session.id, twin);
}));

test("any first exclusion changes what was built with agents that nothing places", () => world(async (w) => {
    tiny(w);
    w.log(w.agent("ccc"), [rows(w, { isSidechain: true }).prompt(1)]);
    w.write(w.agent("ccc", "meta.json"), metaOf({ agentType: "Plan" }));
    const s = await w.snapshot({ held: null, now: LATER() });
    assert.strictEqual(s.overview.agents.length, 3);
    w.config({ trace: { exclude: { agents: ["nobody"] } } });
    assert.strictEqual(stillAllowed(s), "changed");
    assert.strictEqual((await w.snapshot({ held: heldOf(s), now: LATER() })).overview.hidden, 1);
}));

test("an info file that names another parent changes what may be shown; one that only says finished does not", () => world(async (w) => {
    tiny(w);
    const meta = (fields) => w.write(w.agent("ccc", "meta.json"), metaOf({ agentType: "Plan", parentAgentId: "main", ...fields }));
    w.log(w.agent("ccc"), [rows(w, { isSidechain: true }).prompt(1)]);
    w.log(w.agent("sec"), [rows(w, { isSidechain: true }).prompt(2)]);
    w.write(w.agent("sec", "meta.json"), metaOf({ agentType: "secretive", parentAgentId: "main" }));
    meta({ finished: false });
    w.config({ trace: { exclude: { agents: ["secretive"] } } });
    const s = await w.snapshot({ held: null, now: LATER() });
    assert.strictEqual(s.overview.hidden, 1);
    meta({ finished: true, description: "a longer text than before" });
    assert.strictEqual(stillAllowed(s), "same");
    meta({ parentAgentId: "sec" });
    assert.strictEqual(stillAllowed(s), "changed");
    assert.strictEqual((await w.snapshot({ held: heldOf(s), now: LATER() })).overview.hidden, 2);
}));

test("a message to an agent is no proof of who started it", () => world(async (w) => {
    const r = rows(w);
    w.log(w.main, [r.use(0, "q1", ["s", "SendMessage", {}]), r.result(1, "s", { toolUseResult: { agentId: "kid" } })]);
    w.log(w.agent("kid"), [rows(w, { isSidechain: true }).prompt(1)]);
    const s = checked(await w.snapshot({ now: LATER() }));
    assert.deepStrictEqual([s.overview.agents[1].parentId, s.overview.agents[1].depth], [null, null]);
}));

test("a damaged kept snapshot is read again", () => world(async (w) => {
    tiny(w);
    const held = heldOf(await w.snapshot({ held: null, now: LATER() }));
    const damaged = (change) => {
        const copy = structuredClone(held);
        change(copy);
        return copy;
    };
    for (const bad of [damaged((h) => h.flame.agents[0].segments = 5), damaged((h) => h.flame.agents = 5),
        damaged((h) => h.traces[0] = null), damaged((h) => h.overview = null), 7, "held"]) {
        assert.strictEqual(main(await w.snapshot({ held: bad, now: LATER() })).steps, 5);
    }
}));

test("an sdk row is a prompt", () => world(async (w) => {
    const r = rows(w);
    w.log(w.main, [r.at(0, f.user("go", { origin: { kind: "sdk" } })), r.end(1, "q1")]);
    assert.strictEqual(stepsOf(await w.snapshot())[0].type, "prompt");
}));

// ---------------------------------------------------------------- logs made to be slow or large

const quickly = async (ms, run) => {
    // Processor time, so that a busy machine does not count against the code.
    const started = process.cpuUsage();
    const out = await run();
    const { user, system } = process.cpuUsage(started);
    assert.ok((user + system) / 1000 < ms, `${(user + system) / 1000} ms of processor time`);
    return out;
};

// A log with more calls than anyone makes is not read in full, and the others are.
test("a log with too many calls gives no numbers", () => world(async (w) => {
    tiny(w);
    w.log(w.agent("aaa"), [rows(w, { isSidechain: true }).say(4000, "a1",
        Array.from({ length: 100001 }, (_, i) => f.toolUse(`x${i}`, "Read", {})))]);
    const s = checked(await w.snapshot({ now: LATER() }));
    assert.deepStrictEqual([main(s).steps, s.overview.agents[1].steps, stepsOf(s, "agent-1")], [5, null, null]);
    assert.ok(s.overview.notices.includes("A log could not be read in full, so its numbers are unknown."));
}));

test("a log whose times are past the work budget gives no numbers, and no file numbers", () => world(async (w) => {
    tiny(w);
    const time = require("../dist/trace/time.js");
    const real = time.sweep;
    time.sweep = (given) => given.calls.some((c) => c.tool === "Read") ? null : real(given);
    try {
        const s = checked(await w.snapshot({ now: LATER() }));
        assert.deepStrictEqual([main(s).steps, s.overview.agents[1].steps, s.overview.agents[1].files], [5, null, null]);
    }
    finally {
        time.sweep = real;
    }
}));

// Each row joins the chain so far into a newer request that has no message ID.
test("20,000 requests joined in a chain take little time and memory", () => world(async (w) => {
    const row = (i, requestRef, requestId) => ({ type: "assistant", timestamp: iso(i), cwd: w.at("repo"), requestRef,
        requestId, message: { content: [] } });
    const chain = [row(0, "z")];
    for (let i = 1; i <= 20000; i++)
        chain.push(row(2 * i, `y${i}`), row(2 * i + 1, `y${i}`, "z"));
    w.log(w.main, chain);
    const s = await quickly(15000, () => w.snapshot({ now: LATER() }));
    assert.deepStrictEqual([main(s).requests, main(s).steps], [1, 1]);
}));

// Held against the same agents all under main, so that a slow machine slows both.
test("1,000 agents that each name the next one as parent are placed about as fast as flat ones", () => world(async (w) => {
    w.log(w.main, [rows(w).prompt(0)]);
    const id = (i) => String(i).padStart(4, "0");
    const parents = (of) => {
        for (let i = 0; i < 1000; i++)
            w.write(w.agent(id(i), "meta.json"), metaOf({ parentAgentId: of(i) }));
    };
    for (let i = 0; i < 1000; i++)
        w.log(w.agent(id(i)), [rows(w, { isSidechain: true }).prompt(i + 1)]);
    const timedSnapshot = async () => {
        const started = Date.now();
        return { s: await w.snapshot({ now: LATER() }), took: Date.now() - started };
    };
    parents(() => "main");
    const flat = await timedSnapshot();
    parents((i) => i < 999 ? id(i + 1) : "main");
    const { s, took } = await timedSnapshot();
    assert.deepStrictEqual([s.overview.agents.length, s.overview.agents[1].depth, s.overview.agents.at(-1).depth],
        [1001, 1, 1000]);
    assert.ok(took < 2 * flat.took + 1000, `${took} ms against ${flat.took} ms`);
}));

// ---------------------------------------------------------------- what finishes a reply

test("a report that was handed in finishes the reply; one that was refused does not", () => world(async (w) => {
    w.log(w.main, [rows(w).prompt(0)]);
    const s = rows(w, { isSidechain: true });
    for (const [id, extra] of [["ok", {}], ["no", { isError: true }]]) {
        w.log(w.agent(id), [s.prompt(0), s.use(2000, `${id}1`, [`${id}h`, "SubagentHandback", {}]), s.result(2100, `${id}h`, extra),
            // A row that says nothing about itself, hours later: after a finished reply it is a message.
            meta(s, 7202100), s.end(7205100, `${id}2`)]);
    }
    const made = checked(await w.snapshot({ now: LATER() }));
    const times = made.overview.agents.slice(1).map((a) => [a.time.work, a.time.waitingForAgents, a.time.unknown]);
    assert.deepStrictEqual(times.sort((a, b) => b[1] - a[1]), [[5100, 7200000, 0], [7205100, 0, 0]]);
}));

test("a command's words are chosen when its outcome is known", () => world(async (w) => {
    const commands = require("../dist/trace/commands.js");
    const real = commands.bothOf;
    const NOT_RUN = "A command that didn't run";
    assert.ok(commands.COMMANDS.has(NOT_RUN));
    commands.bothOf = () => ["Ran the tests", "Ran a command"].map((command) => ({ command, program: "npm" }));
    try {
        const r = rows(w);
        const bash = (id) => [id, "Bash", { command: "npm test" }];
        w.log(w.main, [r.prompt(0), r.use(1, "q1", bash("ok"), bash("failed"), bash("denied"), bash("unknown"), bash("open")),
            r.result(2, "ok"), r.result(3, "failed", { isError: true }),
            r.result(4, "denied", { isError: true, toolDenialKind: "user-rejected" }),
            r.result(5, "unknown", { toolUseResult: { interrupted: true } }),
            ...["Exit code 1\nboom", "Exit code 143\nCommand timed out after 2m 0s", "Command timed out after 2m 0s", "PreToolUse:Bash hook error: no",
                "<tool_use_error>blocked</tool_use_error>"].flatMap((content, i) => [r.use(10 + i, `q${i + 2}`, bash(`e${i}`)),
                r.at(20 + i, f.toolResult(`e${i}`, content, { isError: true }))]),
            // Broken off or cancelled by a neighbour: it may or may not have run.
            ...["[Request interrupted by user for tool use]", "<tool_use_error>Cancelled: parallel tool call Bash(x) errored</tool_use_error>",
                "<tool_use_error>Sibling tool call errored</tool_use_error>"].flatMap((content, i) => [r.use(30 + i, `q${i + 8}`, bash(`u${i}`)),
                r.at(40 + i, f.toolResult(`u${i}`, content, { isError: true }))])]);
        const s = checked(await w.snapshot({ now: LATER() }));
        assert.deepStrictEqual(stepsOf(s).filter((x) => x.tool).map((x) => [x.outcome, x.command]), [["ok", "Ran the tests"],
            ["failed", NOT_RUN], ["denied", NOT_RUN], ["unknown", "Ran a command"], ["unknown", "Ran a command"],
            ["failed", "Ran a command"], ["failed", "Ran a command"], ["failed", "Ran a command"], ["failed", NOT_RUN], ["failed", NOT_RUN],
            ["failed", "Ran a command"], ["failed", "Ran a command"], ["failed", "Ran a command"]]);
        assert.deepStrictEqual(stepsOf(s).filter((x) => x.tool).slice(-3).map((x) => [x.program, x.checks.map((c) => c.ok)]),
            [[null, [null]], [null, [null]], [null, [null]]]);
        assert.deepStrictEqual(stepsOf(s).filter((x) => x.command === NOT_RUN).map((x) => x.program), [null, null, null, null]);
        // Like a refused call, one that never ran checked nothing.
        assert.deepStrictEqual(stepsOf(s).filter((x) => x.command === NOT_RUN).map((x) => x.checks), [[], [], [], []]);
        assert.ok(stepsOf(s).filter((x) => x.command === "Ran a command" && x.outcome === "failed").every((x) => x.checks.length === 1));
    }
    finally {
        commands.bothOf = real;
    }
}));

test("an idle agent's queued notice and the plain message after it, a summary and an interruption", () => world(async (w) => {
    const hours = 7200000;
    const queued = (s, ms) => s.at(ms, f.attachment({ type: "queued_command", prompt: "next", origin: { kind: "coordinator" } }));
    const summary = (s, ms) => s.at(ms, f.user("summary", { isCompactSummary: true }));
    const r = rows(w);
    w.log(w.main, [r.prompt(0), r.use(1000, "q1", ["c", "Read", {}]), r.at(2000, f.user("[Request interrupted by user]")),
        r.prompt(2000 + hours), r.end(3000 + hours, "q2"), summary(r, 3000 + 2 * hours)]);
    const s = rows(w, { isSidechain: true });
    w.log(w.agent("aaa"), [s.prompt(0), s.end(1000, "a1"), queued(s, 2000), meta(s, 2000 + hours), queued(s, 3000 + hours),
        summary(s, 3000 + 2 * hours), s.end(4000 + 2 * hours, "a2")]);
    const [main, agent] = checked(await w.snapshot({ now: LATER() })).overview.agents;
    assert.deepStrictEqual([agent.steps, agent.time.work, agent.time.waitingForAgents, agent.time.unknown],
        [6, 3000, 2 * hours + 1000, 0]);
    assert.deepStrictEqual([main.time.waitingForYou, main.time.unknown], [2 * hours, 1000]);
}));

test("rows that are joined keep the usage of the last row that has one", () => world(async (w) => {
    const row = (ms, id, requestRef, input) => {
        const made = rows(w).say(ms, requestRef, []);
        made.requestRef = requestRef;
        made.requestId = undefined;
        made.message.id = id;
        made.message.usage = input === undefined ? undefined : { input_tokens: input, output_tokens: input };
        return made;
    };
    // Whichever of the two names a request was begun under, the later usage is the one that counts.
    for (const [first, second] of [[row(1, "m1", undefined, 1), row(2, undefined, "r", 20)],
        [row(1, undefined, "r", 1), row(2, "m1", undefined, 20)]]) {
        w.log(w.main, [first, second, row(3, "m1", "r")]);
        const [agent] = checked(await w.snapshot({ now: LATER() })).overview.agents;
        assert.deepStrictEqual([agent.requests, agent.tokens, agent.context, agent.contexts],
            [1, { input: 20, cacheRead: 0, cacheWrite: 0, output: 20 }, 20, [20]]);
    }
}));

test("queued rows from before an agent existed are not its own", () => world(async (w) => {
    const queued = (s, ms) => s.at(ms, f.attachment({ type: "queued_command", prompt: "earlier", origin: { kind: "coordinator" } }));
    const hours = 3600000;
    const r = rows(w);
    w.log(w.main, [queued(r, -3 * hours), r.prompt(0), r.end(5000, "q1")]);
    const s = rows(w, { isSidechain: true });
    // One stands before the task in the log and one after it; one that came while the agent ran counts.
    w.log(w.agent("aaa"), [queued(s, -2 * hours), s.prompt(2000), queued(s, -hours), queued(s, 3000), s.end(4000, "a1")]);
    w.log(w.agent("bbb"), [s.prompt(1000), s.end(1500, "b1")]);
    const made = checked(await w.snapshot({ now: LATER() }));
    assert.strictEqual(made.overview.startedAt, iso(0));
    assert.deepStrictEqual(made.overview.agents.map((a) => [a.id, a.start, a.steps]),
        [["main", 0, 2], ["agent-1", 1000, 2], ["agent-2", 2000, 3]]);
    assert.deepStrictEqual(stepsOf(made, "agent-2").map((x) => [x.type, x.start, x.turn]), [["prompt", 0 + 2000, 0],
        ["notice", 3000, 0], ["reply", 2000, 1]]);
    assert.deepStrictEqual(segmentsOf(made, "agent-2").map((x) => [x.doing, x.start, x.ms]),
        [["model", 2000, 2000]]);
    assert.strictEqual(made.overview.time.unknown, 0);
}));

// ---------------------------------------------------------------- unknown parents

// main runs a workflow; metas says what the info file of each agent in the run holds.
function run(w, metas) {
    const r = rows(w);
    w.log(w.main, [r.prompt(0), r.use(1, "q1", ["wf", "Workflow", {}]), r.result(2, "wf", { toolUseResult: { runId: "wf_1" } })]);
    Object.entries(metas).forEach(([id, meta], i) => {
        w.log(w.flow("wf_1", id), [rows(w, { isSidechain: true }).prompt(10 + i)]);
        w.write(w.flow("wf_1", id, "meta.json"), { agentType: "Plan", ...meta });
    });
}
// The shown agents as [start, parentId], and how many are hidden.
const family = async (w) => {
    const s = checked(await w.snapshot({ now: LATER() }));
    return [s.overview.agents.slice(1).map((a) => [a.start, a.parentId]).sort((a, b) => a[0] - b[0]), s.overview.hidden];
};
const exclude = (w, name) => w.config({ trace: { exclude: { agents: [name] } } });

test("in a run, the parent an info file names comes before the run", () => world(async (w) => {
    run(w, { kid: { parentAgentId: "sec" }, gkid: { parentAgentId: "kid" }, orphan: { parentAgentId: "far" }, plain: {} });
    w.log(w.agent("sec"), [rows(w, { isSidechain: true }).prompt(5)]);
    w.write(w.agent("sec", "meta.json"), { agentType: "secretive", parentAgentId: "main" });
    // The log of orphan's parent is a link, which is never read.
    w.log(w.at("elsewhere/agent-far.jsonl"), [rows(w, { isSidechain: true }).prompt(6)]);
    fs.symlinkSync(w.at("elsewhere/agent-far.jsonl"), w.agent("far"));
    const [shown] = await family(w);
    assert.deepStrictEqual(shown.map((a) => a[0]), [5, 10, 11, 12, 13]);
    const s = await w.snapshot({ now: LATER() });
    const idAt = (start) => s.overview.agents.find((a) => a.start === start).id;
    assert.deepStrictEqual(shown.map((a) => a[1]), ["main", idAt(5), idAt(10), null, "main"]);
    exclude(w, "secretive");
    // Only the agent that the run places is left.
    assert.deepStrictEqual(await family(w), [[[13, "main"]], 4]);
}));

test("a deeper agent that names no parent has an unknown one", () => world(async (w) => {
    // The first is the Workflow call's own, which main's log holds.
    run(w, { one: { spawnDepth: 1, toolUseId: "wf" }, two: { spawnDepth: 2 }, stray: { toolUseId: "nowhere" } });
    assert.deepStrictEqual(await family(w), [[[10, "main"], [11, null], [12, null]], 0]);
    exclude(w, "nobody");
    assert.deepStrictEqual(await family(w), [[[10, "main"]], 2]);
}));

test("an info file rewritten with its size and time kept is read again", () => world(async (w) => {
    w.log(w.main, [rows(w).prompt(0)]);
    w.log(w.agent("kid"), [rows(w, { isSidechain: true }).prompt(1)]);
    const meta = w.agent("kid", "meta.json");
    const put = (agentType) => {
        w.write(meta, { agentType, parentAgentId: "main" });
        fs.utimesSync(meta, 1.7e9, 1.7e9);
    };
    put("Plan");
    exclude(w, "Test");
    const s = await w.snapshot();
    // The change time is coarse on some file systems.
    await new Promise((done) => setTimeout(done, 20));
    put("Test");
    assert.strictEqual(stillAllowed(s), "changed");
}));

test("no number of more than six digits leaves", () => {
    const names = { agents: new Set(), skills: new Set() };
    for (const tree of [{ name: "custom agent 4111111111111111" }, { name: "Explore 1000000" }, { id: "agent-4111111111111111" },
        { notices: ["4111111111111111 log lines could not be read."] }, { notices: ["1000000 agent files were skipped."] }])
        assert.throws(() => checkFacts(tree, names), FactsError, JSON.stringify(tree));
    checkFacts({ name: "custom agent 999999", id: "agent-999999", notices: [brokenNotice(5e6), skippedNotice(5e6)] }, names);
});

// ---------------------------------------------------------------- names

const skillBody = (folder) => `Base directory for this skill: ${folder}\n\ntext`;

function named(w) {
    for (const file of ["agents/reviewer.md", "agents/constructor.md", "skills/check/SKILL.md", "skills/constructor/SKILL.md"])
        w.write(w.at("home/.claude", file), "");
    const r = rows(w);
    w.log(w.main, [r.use(0, "q1", ["a", "Skill", { skill: "check" }], ["b", "Skill", { skill: "constructor" }],
        ["c", "Skill", { skill: "__proto__" }], ["d", "Skill", { skill: "check" }], ["e", "Agent", {}]),
    r.result(1, "a"), r.result(2, "d", { isError: true }),
    r.at(3, f.user(skillBody(w.at("home/.claude/skills/check")))),
    r.at(4, f.user(skillBody("/somewhere/else/secretive"))),
    ]);
    const s = rows(w, { isSidechain: true });
    w.log(w.agent("aaa"), [s.prompt(1)]);
    w.write(w.agent("aaa", "meta.json"), metaOf({ agentType: "reviewer" }));
    w.log(w.agent("bbb"), [s.prompt(2)]);
    w.write(w.agent("bbb", "meta.json"), metaOf({ agentType: "constructor" }));
    w.log(w.agent("ccc"), [s.prompt(3)]);
    w.write(w.agent("ccc", "meta.json"), metaOf({ agentType: "__proto__" }));
    w.log(w.agent("ddd"), [s.prompt(4)]);
    w.write(w.agent("ddd", "meta.json"), metaOf({ agentType: "reviewer" }));
}

test("your own agents and skills are named, others never", () => world(async (w) => {
    named(w);
    const s = checked(await w.snapshot({ now: LATER() }));
    assert.deepStrictEqual(main(s).skills.map((x) => [x.skill, x.uses]), [["check", 3], ["constructor", 1],
        ["name not shown", 1], ["name not shown", 1]]);
    assert.deepStrictEqual(s.overview.agents.slice(1).map((a) => [a.name, a.agentType]), [["reviewer 1", "reviewer"],
        ["constructor", "constructor"], ["custom agent", null], ["reviewer 2", "reviewer"]]);
}));

test("with names off or contents withheld no name is read", () => world(async (w) => {
    named(w);
    w.config({ trace: { names: false } });
    let s = checked(await w.snapshot());
    assert.deepStrictEqual([s.names.agents.size, s.names.skills.size, s.overview.agents[1].name], [0, 0, "custom agent 1"]);
    assert.ok(!s.overview.notices.join().includes("names are not shown"));
    fs.rmSync(w.at("data/config.jsonc"));
    // Damaged rules of the running session withhold file contents.
    s = checked(await w.snapshot({ live: {} }));
    assert.strictEqual(s.names.agents.size, 0);
    assert.ok(s.overview.notices.includes("Your agent and skill names are not shown, because this session's rules can't all be read."));
}));

test("a check's result is read from its output for main and an agent, and for neither when contents are withheld", () => world(async (w) => {
    const command = "npm test 2>&1 | tail -20";
    const passed = "ℹ tests 5\nℹ suites 0\nℹ pass 5\nℹ fail 0\nℹ cancelled 0\n";
    const r = rows(w);
    w.log(w.main, [r.use(0, "q1", ["a", "Bash", { command }]), r.at(1, f.toolResult("a", passed))]);
    const s = rows(w, { isSidechain: true });
    w.log(w.agent("aaa"), [s.prompt(1), s.use(2, "q2", ["b", "Bash", { command }]), s.at(3, f.toolResult("b", passed))]);
    w.write(w.agent("aaa", "meta.json"), metaOf({ agentType: "general-purpose" }));
    const results = async (options) => checked(await w.snapshot(options)).overview.agents.map((a) => a.checks.map((c) => c.ok));
    assert.deepStrictEqual(await results(), [[true], [true]]);
    // Damaged rules of the running session withhold file contents.
    assert.deepStrictEqual(await results({ live: {} }), [[null], [null]]);
}));

test("a hidden session has no folder of names listed", () => world(async (w) => {
    named(w);
    w.config({ trace: { exclude: { projects: [w.at("repo")] } } });
    const real = fs.readdirSync;
    const listed = [];
    fs.readdirSync = (dir, ...rest) => {
        listed.push(String(dir));
        return real(dir, ...rest);
    };
    try {
        await assert.rejects(w.snapshot(), { reason: "excluded" });
    }
    finally {
        fs.readdirSync = real;
    }
    assert.ok(!listed.some((dir) => /\.claude\/(agents|skills)/.test(dir)), listed.join());
}));

// ---------------------------------------------------------------- the journal of a workflow run

const journalOf = (w, run = "wf_1") => path.join(path.dirname(w.flow(run, "x")), "journal.jsonl");
const started = (agentId) => ({ type: "started", agentId, label: "PLANTED-label", phase: "PLANTED-phase" });
const resulted = (agentId) => ({ type: "result", agentId, result: { summary: "PLANTED-result" } });

// Workflow agents whose logs changed just now and end in a tool result, so a running one is thinking.
function flowing(w, journal, ids = ["www"]) {
    const s = rows(w, { isSidechain: true });
    w.log(w.main, [rows(w).prompt(0)]);
    for (const id of ids)
        w.log(w.flow("wf_1", id), [s.prompt(0), s.use(1000, `q-${id}`, [`c-${id}`, "Read", {}]), s.result(2000, `c-${id}`)]);
    if (journal)
        w.log(journalOf(w), [{ type: "launched", inputSha256: "PLANTED-hash" }, ...journal]);
}
const flowStatus = async (w) => checked(await w.snapshot()).overview.agents.slice(1).map((a) => a.status);

test("a workflow agent with a result in its run's journal is finished, and its work time stands still", () => world(async (w) => {
    flowing(w, [started("www"), started("two"), resulted("www")], ["two", "www"]);
    assert.deepStrictEqual((await flowStatus(w)).sort(), ["finished", "running"]);
    w.log(journalOf(w), [started("www"), started("two"), resulted("www"), resulted("two")]);
    // Main is old, so that only the agents could be running.
    fs.utimesSync(w.main, T / 1000, T / 1000);
    const now = Date.now();
    const at = async (ms) => checked(await w.snapshot({ now: now + ms })).overview;
    const [first, later] = [await at(0), await at(60000)];
    assert.deepStrictEqual(first.agents.slice(1).map((a) => [a.status, a.time.work]), [["finished", 2000], ["finished", 2000]]);
    assert.deepStrictEqual([first, later].map((o) => [o.time.work, o.session.running]), [[4000, false], [4000, false]]);
}));

test("a workflow agent is running until its latest journal row is a result", () => world(async (w) => {
    flowing(w, [started("www")]);
    assert.deepStrictEqual(await flowStatus(w), ["running"]);
    w.log(journalOf(w), [started("www"), resulted("www"), started("www")]);
    assert.deepStrictEqual(await flowStatus(w), ["running"]);
    w.log(journalOf(w), [started("www"), started("www"), resulted("www")]);
    assert.deepStrictEqual(await flowStatus(w), ["finished"]);
    // A row of a kind nobody has seen yet says nothing about how it ended.
    w.log(journalOf(w), [resulted("www"), { type: "other", agentId: "www" }]);
    assert.deepStrictEqual(await flowStatus(w), ["running"]);
}));

test("a journal's result counts only until the agent goes on, and after what the info file says", () => world(async (w) => {
    flowing(w, [resulted("www")]);
    const written = (ms) => fs.utimesSync(journalOf(w), (T + ms) / 1000, (T + ms) / 1000);
    // The agent's last moment is at 2000.
    written(0);
    assert.deepStrictEqual(await flowStatus(w), ["finished"]);
    written(-1000);
    assert.deepStrictEqual(await flowStatus(w), ["running"]);
    written(0);
    w.write(w.flow("wf_1", "www", "meta.json"), metaOf({ stoppedByUser: true }));
    assert.deepStrictEqual(await flowStatus(w), ["stopped"]);
}));

test("a journal that is missing, denied, linked, no file, too large or damaged says nothing", () => world(async (w) => {
    flowing(w, null);
    const file = journalOf(w);
    const says = async (status, why) => assert.deepStrictEqual(await flowStatus(w), [status], why);
    await says("running", "missing");
    w.log(file, [resulted("www")]);
    w.settings({ permissions: { deny: [`Read(/${file})`] } });
    await says("running", "denied");
    w.settings({});
    await says("finished", "allowed");
    fs.truncateSync(file, 10e6);
    await says("finished", "as large as it may be");
    fs.truncateSync(file, 10e6 + 1);
    await says("running", "too large");
    fs.rmSync(file);
    fs.symlinkSync(w.log(w.at("elsewhere/journal.jsonl"), [resulted("www")]), file);
    await says("running", "linked");
    fs.rmSync(file);
    fs.mkdirSync(file);
    await says("running", "a folder");
    fs.rmdirSync(file);
    const damaged = ["{", "null", "7", "[]", "", { type: "result" }, { type: "result", agentId: 7 }, '{"type":"result","agentId":"www"'];
    w.log(file, damaged);
    await says("running", "damaged");
    w.log(file, [...damaged, resulted("www"), ...damaged]);
    await says("finished", "a good row among damaged ones");
}));

test("a journal of damaged or empty lines only holds nothing up", () => world(async (w) => {
    flowing(w, []);
    for (const line of ["\n", "x\n", '{"agentId"\n']) {
        w.write(journalOf(w), line.repeat(1e6));
        assert.deepStrictEqual(await quickly(1500, () => flowStatus(w)), ["running"]);
    }
}));

test("each run has its own journal and its own rule", () => world(async (w) => {
    flowing(w, [resulted("www")]);
    const s = rows(w, { isSidechain: true });
    w.log(w.flow("wf_2", "two"), [s.prompt(0), s.use(1000, "q", ["c", "Read", {}]), s.result(2000, "c")]);
    w.log(journalOf(w, "wf_2"), [started("two")]);
    assert.deepStrictEqual((await flowStatus(w)).sort(), ["finished", "running"]);
    const made = await w.snapshot();
    w.settings({ permissions: { deny: [`Read(/${journalOf(w)})`] } });
    assert.strictEqual(stillAllowed(made), "changed");
}));

test("a journal that grows after it was read shows in the next revision", () => world(async (w) => {
    flowing(w, [started("www")]);
    const real = fs.promises.open;
    fs.promises.open = async (file, ...rest) => {
        const handle = await real(file, ...rest);
        if (String(file) === journalOf(w)) {
            const close = handle.close.bind(handle);
            handle.close = async () => {
                await close();
                fs.appendFileSync(file, `${JSON.stringify(resulted("www"))}\n`);
            };
        }
        return handle;
    };
    let first;
    try {
        first = await w.snapshot({ held: null, now: LATER() });
    }
    finally {
        fs.promises.open = real;
    }
    assert.strictEqual(first.overview.agents[1].status, "unknown");
    const next = await w.snapshot({ have: first.revision, now: LATER() });
    assert.strictEqual(next.overview?.agents[1].status, "finished");
}));

test("nothing a journal says is in the snapshot", () => world(async (w) => {
    flowing(w, [started("www"), resulted("www"), '{"type":"result","result":"PLANTED-damaged']);
    const s = checked(await w.snapshot());
    assert.strictEqual(s.overview.agents[1].status, "finished");
    assert.doesNotMatch(JSON.stringify({ ...s, names: [...s.names.agents, ...s.names.skills] }), /PLANTED/);
}));

test("a run's journal is opened once, is watched, and its rule counts for what is on show", () => world(async (w) => {
    flowing(w, [started("www"), started("two")], ["two", "www"]);
    const real = fs.promises.open;
    let opened = 0;
    fs.promises.open = (file, ...rest) => {
        opened += path.basename(file) === "journal.jsonl" ? 1 : 0;
        return real(file, ...rest);
    };
    let first;
    // LATER: no log is recent, so only the journal can change the revision.
    try {
        first = await w.snapshot({ held: null, now: LATER() });
    }
    finally {
        fs.promises.open = real;
    }
    assert.strictEqual(opened, 1);
    assert.ok(first.watch.includes(journalOf(w)));
    assert.strictEqual((await w.snapshot({ have: first.revision, now: LATER() })).same, true);
    fs.appendFileSync(journalOf(w), `${JSON.stringify(resulted("www"))}\n`);
    const next = await w.snapshot({ have: first.revision, now: LATER() });
    assert.deepStrictEqual(next.overview.agents.slice(1).map((a) => a.status).sort(), ["finished", "unknown"]);
    assert.strictEqual(stillAllowed(next), "same");
    w.settings({ permissions: { deny: [`Read(/${journalOf(w)})`] } });
    assert.strictEqual(stillAllowed(next), "changed");
}));

// ---------------------------------------------------------------- still allowed

test("stillAllowed sees what changes what may be shown, and only that", () => world(async (w) => {
    tiny(w);
    const s = await w.snapshot();
    assert.strictEqual(stillAllowed(s), "same");
    w.settings({ permissions: { deny: ["Read(//nowhere/at/all)"] }, theme: "dark" });
    w.log(w.agent("new"), []);
    assert.strictEqual(stillAllowed(s), "same");
    w.write(w.at("home/.claude/agents/reviewer.md"), "");
    assert.strictEqual(stillAllowed(s), "changed");
    fs.rmSync(w.at("home/.claude/agents/reviewer.md"));
    w.config({ trace: { exclude: { agents: ["Explore"] } } });
    assert.strictEqual(stillAllowed(s), "changed");
    w.config({ trace: { exclude: { sessions: [f.SESSION_ID] } } });
    assert.strictEqual(stillAllowed(s), "excluded");
    w.config("{");
    assert.strictEqual(stillAllowed(s), "settings");
    fs.rmSync(w.at("data/config.jsonc"));
    w.settings({ permissions: { deny: [`Read(/${w.main})`] } });
    assert.strictEqual(stillAllowed(s), "blocked");
    assert.strictEqual(stillAllowed({ ...s }), "changed");
    assert.ok(s.watch.includes(w.main) && s.watch.includes(w.agent("aaa")));
    for (const file of ["data/config.jsonc", "plugin/config.jsonc", "home/.claude/settings.json",
        "repo/.claude/settings.local.json", "home/.claude/agents"])
        assert.ok(s.watch.includes(w.at(file)), file);
}));

// ---------------------------------------------------------------- the pane's kept snapshot

test("a pane's kept snapshot is used again while the rules and names are the same", () => world(async (w) => {
    tiny(w);
    const first = checked(await w.snapshot({ held: null, now: LATER() }));
    assert.ok(first.revision > 1 && Number.isSafeInteger(first.revision));
    const held = heldOf(first);
    const unchanged = await w.snapshot({ have: first.revision, now: LATER() });
    assert.deepStrictEqual([unchanged, stillAllowed(unchanged)], [{ revision: first.revision, same: true }, "same"]);
    fs.appendFileSync(w.main, `${JSON.stringify(rows(w).prompt(20000))}\n`);
    const kept = await w.snapshot({ held, now: LATER() });
    assert.deepStrictEqual([kept.revision, main(kept).steps, stillAllowed(kept)], [first.revision, 5, "same"]);
    const read = await w.snapshot({ held, have: first.revision, now: LATER() });
    assert.deepStrictEqual([main(read).steps, read.revision === first.revision], [6, false]);
    // Another shape or order, no revision, a planted string and other rules: read again.
    const bare = JSON.parse(JSON.stringify(held, (key, value) => key === "revision" ? undefined : value));
    for (const bad of [{ ...held, traces: [] }, { ...held, traces: [...held.traces].reverse() }, bare,
        { ...held, overview: { ...held.overview, notices: ["planted"] } }, { ...held, policy: 1 }])
        assert.strictEqual(main(await w.snapshot({ held: bad, now: LATER() })).steps, 6);
    w.config({ trace: { exclude: { agents: ["Explore"] } } });
    assert.strictEqual((await w.snapshot({ held, now: LATER() })).overview.hidden, 1);
}));

test("a running session's revision changes every 10 seconds", () => world(async (w) => {
    const r = rows(w);
    w.log(w.main, [r.prompt(0), r.use(1000, "q1", ["a", "Bash", {}])]);
    const at = async (now) => (await w.snapshot({ held: null, now })).revision;
    assert.strictEqual(await at(T + 20000), await at(T + 29999));
    assert.notStrictEqual(await at(T + 20000), await at(T + 30000));
}));

test("a build that fails changes no number", () => world(async (w) => {
    tiny(w);
    const numbers = newNumbers();
    const real = Set.prototype.has;
    // Makes checkFacts refuse the result: no step type is known.
    Set.prototype.has = function (value) {
        return value === "prompt" && real.call(this, "subagent") ? false : real.call(this, value);
    };
    try {
        await assert.rejects(buildSnapshot(w.main, w.projects, { ...w.options, numbers }), FactsError);
    }
    finally {
        Set.prototype.has = real;
    }
    assert.deepStrictEqual([numbers.agents.size, numbers.files.size], [0, 0]);
    await w.snapshot({ numbers });
    assert.deepStrictEqual([numbers.agents.size, numbers.files.size], [1, 1]);
}));

test("long chains of checks are read at once, and too many of them give no numbers", () => world(async (w) => {
    const r = rows(w);
    const command = "npm test && ".repeat(800);
    const calls = (count) => [r.say(0, "q1", Array.from({ length: count }, (_, i) =>
        f.toolUse(`x${i}`, "Bash", { command: `${command}npm test` })))];
    w.log(w.main, calls(150));
    const s = await quickly(5000, () => w.snapshot({ now: LATER() }));
    assert.strictEqual(main(s).checks.length, 150 * 801);
    w.log(w.main, calls(300));
    assert.deepStrictEqual([main(await w.snapshot({ now: LATER() })).steps], [null]);
}));

test("no sentence speaks of file contents, which the trace never shows", () => {
    const { NOTICE } = require("../dist/trace/limits.js");
    assert.doesNotMatch(Object.values(NOTICE).join("\n"), /file contents/);
});

test("facts.js exports only what something uses or the contract names", () => {
    const facts = require("../dist/trace/facts.js");
    assert.strictEqual(facts.subagentPaths, undefined);
    assert.strictEqual(facts.buildFlame, undefined);
});
