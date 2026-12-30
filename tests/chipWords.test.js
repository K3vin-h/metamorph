"use strict";
const test = require("node:test");
const assert = require("node:assert");

// Nothing here merges narrow boxes, so layout.js is not needed.
const words = require("../dist/chip/words.js");
const { spent, at, amount, short, many, percent, modelWords, didOf, meaning, bits, links, carry, partsOf, detailsOf } = words;
const { totalsOf, inOrder } = require("../dist/chip/flame.js");

const step = (n, o = {}) => ({
    n, type: "tool", turn: 1, request: 1, start: n * 1000, ms: 1000, own: 1000, end: "known", outcome: "ok", segment: null,
    tool: "Bash", command: "Ran a command", program: null, files: [], skill: null, agent: null, background: false, checks: [], lines: null, ...o,
});
const reply = (n, o = {}) => step(n, { type: "reply", tool: null, command: null, outcome: null, ...o });
const prompt = (n, o = {}) => step(n, { type: "prompt", tool: null, command: null, outcome: null, ms: null, own: null, end: null, turn: 0, ...o });
const check = (ok, o = {}) => ({ checks: [{ kind: "test", same: 1, ok }], outcome: ok === false ? "failed" : "ok", ...o });

const row = (id, o = {}) => ({
    id, parentId: id === "main" ? null : "main", depth: id === "main" ? 0 : 1, startedBy: null, name: id === "main" ? "main" : "Explore",
    agentType: id === "main" ? null : "Explore", model: "claude-opus-5-6", status: "finished", start: 0, steps: 3, requests: 2,
    time: { work: 60000, waitingForYou: 0, waitingForAgents: 0, unknown: 0, about: false, missing: false },
    tokens: { input: 100, cacheRead: 5000, cacheWrite: 200, output: 300 }, context: 118000, contexts: [1000, 118000],
    tools: [], files: [], skills: [], errors: [], checks: [], ...o,
});
const freeze = (x) => {
    if (x && typeof x === "object" && !Object.isFrozen(x)) { Object.freeze(x); Object.values(x).forEach(freeze); }
    return x;
};
const overviewOf = (agents, o = {}) => ({
    revision: 1, startedAt: "2026-01-05T09:00:00.000Z", session: { id: "session", running: false },
    time: { work: 60000, clock: 60000, waitingForYou: 0, unknown: 0, about: false, missing: false },
    hidden: 0, background: 0, agents, notices: [], ...o,
});
const meant = (steps, n, agents = [row("main")]) => meaning(freeze({ agent: "main", steps, requests: [] }), n, freeze(overviewOf(agents)));
const says = (sentence, steps, n, agents) => assert.ok(meant(steps, n, agents).includes(sentence), `${sentence} <- ${JSON.stringify(meant(steps, n, agents))}`);
const never = (part, steps, n, agents) => assert.ok(!meant(steps, n, agents).some((s) => s.includes(part)), `${part} in ${JSON.stringify(meant(steps, n, agents))}`);

test("numbers in words", () => {
    assert.deepStrictEqual([null, 0, 999, 1000, 42400, 59600, 162000, 120000, 3597000, 4440000, 3600000].map(spent),
        ["unknown", "under 1 s", "under 1 s", "1 s", "42 s", "1 min", "2.7 min", "2 min", "1 h", "1 h 14 min", "1 h"]);
    assert.deepStrictEqual([null, 999, 42000].map(at), ["unknown", "start", "42 s"]);
    const ms = 480000;
    assert.deepStrictEqual([{ ms }, { ms, about: true }, { ms, missing: true }, { ms, about: true, missing: true }, { ms: null, about: true, missing: true }].map(amount),
        ["8 min", "about 8 min", "at least 8 min", "about 8 min, some time unknown", "unknown"]);
    assert.deepStrictEqual([null, 0, 999, 1200, 118000, 4100000].map(short), ["unknown", "0", "999", "1.2k", "118k", "4.1M"]);
    assert.deepStrictEqual([many(1, "call"), many(0, "call"), many(2, "reply"), many(1, "reply")], ["1 call", "0 calls", "2 replies", "1 reply"]);
    assert.deepStrictEqual([null, 0, 0.004, 0.115, 1].map(percent), [null, "0%", "under 1%", "12%", "100%"]);
    assert.deepStrictEqual(["claude-opus-5-6", "claude-haiku-4-5", "claude-fable-5", "claude-3-5-sonnet", null, "gpt"].map(modelWords),
        ["Opus 5.6", "Haiku 4.5", "Fable 5", "Sonnet 3.5", null, null]);
});

test("what a step did", () => {
    const overview = overviewOf([row("main"), row("agent-1", { name: "Explore 1" }), row("agent-2", { parentId: null, depth: null })]);
    const did = (s, id = "main") => didOf(s, overview, id);
    assert.strictEqual(did(prompt(1)), "You sent a prompt");
    assert.strictEqual(did(prompt(1), "agent-1"), "Got its task from main");
    assert.strictEqual(did(prompt(1), "agent-2"), "Got its task");
    assert.strictEqual(did(prompt(5, { turn: 2 }), "agent-1"), "Got a message");
    assert.deepStrictEqual(["notice", "reply", "error", "summary"].map((type) => did(step(1, { type, tool: null, outcome: null }))),
        ["Got a notice", "Thought and replied", "The API gave an error", "Its context was summarized"]);
    assert.deepStrictEqual(["agent-1", "hidden", null].map((agent) => did(step(1, { type: "subagent", tool: "Agent", agent }))),
        ["Started Explore 1", "Started an agent that isn't shown", "Started an agent"]);
    assert.deepStrictEqual(["check", "name not shown"].map((skill) => did(step(1, { type: "skill", tool: "Skill", skill }))),
        ["Used the skill check", "Used a skill"]);
    assert.strictEqual(did(step(1, { command: "Ran the tests" })), "Ran the tests");
    const file = [{ file: 3, action: "read", label: "logged" }];
    assert.deepStrictEqual(["Edit", "Write", "Read", "NotebookRead"].map((tool) => did(step(1, { tool, files: file }))),
        ["Edited file 3", "Edited file 3", "Read file 3", "Read file 3"]);
    assert.deepStrictEqual(["MultiEdit", "Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch", "AskUserQuestion", "ExitPlanMode", "TodoWrite"].map((tool) => did(step(1, { tool }))),
        ["Edited a file", "Read a file", "Searched text", "Searched for files", "Listed files", "Asked a web address", "Searched the web", "Asked you a question", "Showed you its plan", "Used TodoWrite"]);
    assert.deepStrictEqual(["failed", "denied", "unknown"].map((outcome) => did(step(1, { tool: "LS", outcome }))),
        ["Listed files, failed", "Listed files, not allowed", "Listed files"]);
});

test("sentence 1: not allowed", () => {
    const s = "It was not allowed, so it did not run.";
    says(s, [step(1, { outcome: "denied" })], 1);
    never(s, [step(1, { outcome: "failed" })], 1);
});

test("sentence 2: still running", () => {
    const s = "It is still running.";
    says(s, [step(1, { end: "running" })], 1);
    never(s, [step(1, { end: "guessed" })], 1);
});

test("sentence 3: background", () => {
    const s = "It went on in the background. That time isn't measured.";
    says(s, [step(1, { background: true, outcome: "unknown" })], 1);
    never(s, [step(1)], 1);
    never(s, [step(1, { type: "subagent", tool: "Agent", background: true })], 1);
});

test("sentence 4: no result", () => {
    const guess = "Its length is a guess.";
    const unknown = "How long it took is unknown.";
    says(guess, [step(1, { end: "guessed" })], 1);
    says(unknown, [step(1, { ms: null, own: null, end: null, outcome: "unknown" })], 1);
    never("its length", [step(1)], 1);
    never("its length", [reply(1, { end: "guessed" })], 1);
    never("its length", [reply(1, { ms: null, end: null })], 1);
    never("its length", [step(1, { ms: null, start: null, end: null })], 1);
    never("its length", [step(1, { ms: null, end: null, type: "subagent", tool: "Agent", agent: "hidden" })], 1);
});

test("sentences 5 and 6: a check that failed", () => {
    const failed = step(3, check(false));
    says("It tried again in step 7, which failed too.", [failed, step(7, check(false)), step(8, check(true))], 3);
    says("It tried again in step 7, which passed.", [failed, step(7, check(true))], 3);
    says("It tried again in step 7, result unknown.", [failed, step(7, check(null))], 3);
    says("It did not try again.", [failed, step(5, { checks: [{ kind: "test", same: 2, ok: true }] })], 3);
    never("tried again", [step(3, { outcome: "failed" }), step(4, { outcome: "ok" })], 3);
    never("did not try again", [failed, step(7, check(true))], 3);
    never("try again", [step(3, check(true)), step(7, check(true))], 3);
    const two = { outcome: "failed", checks: [{ kind: "test", same: 1, ok: false }, { kind: "lint", same: 2, ok: false }] };
    never("try again", [step(3, two)], 3);
});

test("sentences 7 and 8: a check that passed", () => {
    const passed = step(9, check(true));
    says("Passed after 2 failed tries.", [step(1, check(true)), step(3, check(false)), step(5, check(false)), passed], 9);
    says("Passed after 1 failed try.", [step(3, check(false)), passed], 9);
    never("Passed after", [step(3, check(false)), step(5, check(null)), passed], 9);
    never("Passed the first time", [step(3, check(null)), passed], 9);
    never("Passed after", [step(3, check(false)), step(5, check(true)), passed], 9);
    says("Passed the first time main ran it.", [step(3, { checks: [{ kind: "test", same: 2, ok: false }] }), passed], 9);
    never("Passed", [step(9, { checks: [{ kind: "test", same: 1, ok: true }, { kind: "lint", same: 2, ok: true }] })], 9);
});

test("sentence 9: a check with an unknown result", () => {
    const s = "The result of this check is unknown.";
    says(s, [step(1, check(null))], 1);
    never(s, [step(1, check(true))], 1);
    says(s, [step(1, check(null, { ms: null, start: null, end: null }))], 1);
    for (const o of [{ end: "running" }, { background: true }, { end: "guessed", outcome: "unknown" }, { ms: null, end: null, outcome: "unknown" }])
        never(s, [step(1, check(null, o))], 1);
    never(s, [step(1, { checks: [{ kind: "test", same: 1, ok: null }, { kind: "lint", same: 2, ok: null }] })], 1);
});

test("sentences 10 and 11: the next call of a tool that failed", () => {
    const failed = step(3, { outcome: "failed" });
    const read = step(5, { tool: "Read" });
    says("The next Bash call was step 7. It failed too.", [failed, read, step(7, { outcome: "failed" })], 3);
    says("The next Bash call was step 7. It worked.", [failed, step(7)], 3);
    says("The next Bash call was step 7. It was not allowed.", [failed, step(7, { outcome: "denied" })], 3);
    says("The next Bash call was step 7.", [failed, step(7, { outcome: "unknown" })], 3);
    says("No other Bash call came after it.", [step(1), failed, read], 3);
    never("Bash call", [step(3), step(7)], 3);
    never("Bash call", [step(3, check(false)), step(7)], 3);
    never("No other", [failed, step(7)], 3);
});

test("sentence 12: what a started agent did", () => {
    const start = (o) => step(1, { type: "subagent", tool: "Agent", command: null, agent: "agent-1", ms: 0, ...o });
    const agents = (o) => [row("main"), row("agent-1", { name: "Explore 2", time: { work: 480000, about: false, missing: false }, ...o })];
    says("Explore 2 worked for 8 min, with no failed calls.", [start()], 1, agents());
    says("Explore 2 worked for 8 min, with 2 failed calls.", [start({ background: true })], 1, agents({ errors: [{}, {}] }));
    says("Explore 2 worked for about 8 min, with 1 failed call.", [start()], 1, agents({ time: { work: 480000, about: true }, errors: [{}] }));
    says("Explore 2 worked for 8 min.", [start()], 1, agents({ errors: null }));
    says("How long Explore 2 worked is unknown.", [start()], 1, agents({ time: null, errors: null }));
    never("worked", [start({ agent: "hidden" })], 1, agents());
    never("worked", [start({ agent: null })], 1, agents());
    never("worked", [step(1)], 1, agents());
});

test("sentence 13: the longest step", () => {
    const s = "This was the longest step of main.";
    const three = [step(1, { ms: 9000 }), step(2), reply(3)];
    says(s, three, 1);
    never(s, three, 2);
    never(s, three.slice(0, 2), 1);
    never(s, [step(1, { ms: 9000 }), step(2), step(3, { ms: 9000 })], 1);
    never(s, [step(1, { ms: 9000 }), step(2), step(3, { tool: "Agent" })], 1);
    never(s, [step(1, { ms: 9000, tool: "AskUserQuestion" }), step(2), step(3), step(4)], 1);
    says(s, [...three, step(4, { tool: "Agent", ms: 99000 })], 1);
});

test("sentence 14: longer than usual", () => {
    const longest = step(9, { tool: "Read", ms: 100000 });
    const peers = [step(1, { ms: 2000 }), step(2, { ms: 3000 }), step(3, { ms: 4000 }), step(4, { ms: 90000 })];
    const s = step(5, { ms: 9300 });
    says("That is 3.1 times as long as its usual Bash step.", [...peers, s, longest], 5);
    says("That is 3.0 times as long as its usual reply.", [reply(1, { ms: 2000 }), reply(2, { ms: 2000 }), reply(3, { ms: 2000 }), reply(5, { ms: 6000 }), longest], 5);
    never("its usual", [...peers, step(5, { ms: 4900 }), longest], 5);
    never("its usual", [...peers.slice(0, 2), s, longest], 5);
    never("its usual", [step(1, { ms: 0 }), step(2, { ms: 0 }), step(3, { ms: 9 }), s, longest], 5);
    never("its usual", [step(1, { ms: 7000 }), step(2, { ms: 7000 }), step(3, { ms: 7000 }), s, longest], 5);
    never("its usual", [...peers, step(5, { ms: 200000 }), longest], 5);
});

test("sentence 15: a file used more than once", () => {
    const use = (n, action = "edited", file = 2) => step(n, { tool: "Edit", files: [{ file, action, label: "logged" }] });
    says("main edited this file 3 times, in steps 14, 16 and 20.", [use(14), use(15, "read"), use(16), use(18, "edited", 3), use(20)], 16);
    says("main read this file 2 times, in steps 1 and 2.", [use(1, "read"), use(2, "read")], 1);
    says("main edited this file 10 times, in steps 1, 2, 3, 4, 5, 6 and 4 more.", Array.from({ length: 10 }, (_, i) => use(i + 1)), 1);
    never("this file", [use(1), use(2, "read")], 1);
    never("this file", [step(1, { files: [{ file: 1, action: "read" }, { file: 2, action: "read" }] }), use(2, "read", 1)], 1);
});

test("sentences 16 and 17, and only two at a time", () => {
    says("2 steps followed.", [prompt(1), reply(2), step(3), prompt(4), step(5)], 1);
    says("1 step followed.", [prompt(1), reply(2)], 1);
    never("followed", [prompt(1), prompt(2)], 1);
    never("followed", [reply(1), step(2)], 1);
    assert.deepStrictEqual(meant([step(1)], 1), ["Nothing unusual about this one."]);
    never("Nothing unusual", [step(1, { outcome: "denied" })], 1);
    assert.deepStrictEqual(meant([step(1, { end: "running", background: true, ms: 99000 }), step(2), step(3)], 1),
        ["It is still running.", "It went on in the background. That time isn't measured."]);
});

test("the small line and the links", () => {
    const trace = { agent: "main", requests: [{ n: 1, context: 63000 }], steps: [
        step(1, { start: 3120000, program: "npm", segment: 0, files: [{ file: 1, action: "edited" }], lines: { added: 24, removed: 3, read: null } }),
        step(2, { type: "subagent", tool: "Agent", agent: "agent-1", segment: 1, request: null }),
        step(3, { files: [{ file: 1, action: "read" }], lines: { added: null, removed: null, read: 120 }, start: null, request: null, segment: 2 }),
    ] };
    const overview = overviewOf([row("main"), row("agent-1", { name: "Explore 1" })]);
    assert.deepStrictEqual(bits(trace, 1).map((b) => `${b.label} ${b.value}`), ["at 52 min", "with npm", "lines +24 −3", "context 63k"]);
    assert.deepStrictEqual(bits(trace, 3).map((b) => `${b.label} ${b.value}`), ["lines 120"]);
    assert.deepStrictEqual(links(trace, 1, overview).map((l) => [l.label, l.go.view, l.go.step, l.go.part]),
        [["Step 3, same file", "steps", 3, ""], ["See it in Timeline", "timeline", 1, "main@0"]]);
    assert.deepStrictEqual(links(trace, 2, overview).map((l) => [l.label, l.go.view, l.go.agent]), [["Open Explore 1", "agents", "agent-1"]]);
    assert.deepStrictEqual(links(trace, 3, overview)[0].label, "Step 1, same file");
});

test("the six parts say unknown as unknown and nothing as none", () => {
    const value = (o) => partsOf(row("main", o)).map((p) => p.value);
    assert.deepStrictEqual(partsOf(row("main")).map((p) => [p.key, p.name, p.kind]), [["Tools", "Tools", "cells"], ["Context", "Context", "rails"], ["Files", "Files", "lines"], ["Skills", "Skills", "frames"], ["Errors", "Errors", "cells"], ["Checks", "Checks", "lines"]]);
    assert.deepStrictEqual(value({ requests: 0, context: null }), ["none", "none", "none", "none", "none", "none"]);
    assert.deepStrictEqual(value({ tools: null, context: null, requests: null, files: null, skills: null, errors: null, checks: null }), Array(6).fill("unknown"));
    assert.deepStrictEqual(value({
        tools: [{ tool: "Read", calls: 3, own: 9 }, { tool: "Bash", calls: 14, own: 1 }], files: [{}, {}], errors: [{ tool: "Bash" }, { tool: "Bash" }, { tool: null }],
        skills: ["planner", "check", "test", "fix", "land"].map((skill) => ({ skill })), checks: [{ ok: true }, { ok: true }, { ok: true }, { ok: false }, { ok: null }],
    }), ["17 calls, mostly Bash", "118k tokens at the end", "2 files", "planner, check, test and 2 more", "2 calls failed, 1 API error", "3 passed, 1 failed, 1 unknown"]);
    const [tools, , , , errors] = partsOf(row("main", { errors: [{ tool: null }] }));
    assert.deepStrictEqual([tools.isEmpty, tools.isBad, errors.value, errors.isBad], [true, false, "1 API error", true]);
    assert.strictEqual(partsOf(row("main", { tools: null }))[0].isEmpty, false);
});

// ---- what each click shows ----

const seg = (doing, start, ms, o = {}) => ({ doing, tool: null, start, ms, own: ms, n: null, failed: false, end: "known", ...o });
function session(o = {}) {
    const main = row("main", {
        start: 0, requests: 2, time: { work: 600000, about: false, missing: false },
        tools: [{ tool: "Bash", calls: 2, failed: 1, denied: 0, own: 300000 }, { tool: "Agent", calls: 3, failed: 0, denied: 0, own: 0 }],
        files: [{ file: 1, read: 2, edited: 1, first: 3, label: "inferred" }], skills: [{ skill: "check", uses: 3, first: 2 }],
        errors: [{ n: 3, tool: "Bash", start: 3120000 }, { n: 5, tool: null, start: null }],
        checks: [{ n: 3, kind: "test", same: 1, ok: false, start: 3120000 }, { n: 4, kind: "lint", same: 2, ok: true, start: 0 }, { n: 6, kind: "build", same: 3, ok: null, start: 0 }],
    });
    const subs = [1, 2, 3].map((i) => row(`agent-${i}`, { name: `Explore ${i}`, start: 2640000, startedBy: 2, time: { work: 60000 * i, about: false, missing: false }, model: "claude-sonnet-5-6" }));
    const agents = [main, ...subs];
    const overview = overviewOf(agents, { time: { work: 960000, clock: 720000, waitingForYou: 11100000, unknown: 5000, about: false, missing: false }, hidden: 2, background: 1, ...o });
    const flame = {
        agents: [{ id: "main", segments: [seg("model", 0, 300000, { n: 1 }), seg("tool", 300000, 200000, { tool: "Bash", n: 3, failed: true }), seg("tool", 500000, 100000, { tool: "Bash", n: 4 })] },
            ...subs.map((a) => ({ id: a.id, segments: [seg("model", a.start, a.time.work, { n: 1 })] }))],
        waitingForYou: [{ start: 700000, ms: 1900000 }],
    };
    const trace = { agent: "main", requests: [], steps: [prompt(1), reply(2), step(3, { command: "Ran the tests", outcome: "failed", ms: 200000, segment: 1 }), step(4, { ms: 100000, segment: 2 }), step(5, { type: "error", tool: null, outcome: null, ms: null })] };
    const line = inOrder(flame, overview, { width: 400, smallest: 2, gap: 20 });
    const box = totalsOf(flame, overview, "time");
    return { overview, flame, trace, line, box, most: 32 };
}
const open = (o, data = session()) => detailsOf(freeze(structuredClone(data)), { view: "agents", agent: null, part: "", step: 0, measure: "time", only: "", at: 0, ...o });
const cells = (d) => d.rows.map((r) => [r.label, r.text, r.end].filter(Boolean).join(" | "));
const nums = (d) => d.nums.map((n) => `${n.value} ${n.label}`);

test("all agents", () => {
    const d = open({});
    assert.deepStrictEqual([d.title, d.sub, d.back], ["4 agents", "Pick one to see what it did.", null]);
    assert.deepStrictEqual(nums(d), ["16 min of work", "12 min of clock time", "5 tool calls", "1 failed", "1 API error"]);
    assert.deepStrictEqual(cells(d), ["main | 10 min, 1 API error, 1 failed", "Explore 1 | 1 min", "Explore 2 | 2 min", "Explore 3 | 3 min"]);
    assert.deepStrictEqual([d.rows[1].key, d.rows[1].go.agent, d.rows[0].tone, d.rows[1].tone], ["agent-1", "agent-1", "bad", "plain"]);
    assert.strictEqual(d.rows[0].bar, 0.625);
    assert.strictEqual(d.note, "Without 2 hidden agents. Work is longer than clock time because agents ran at once. Background time isn't counted.");
    const quiet = open({}, session({ time: { work: 5, clock: 5, about: false, missing: false }, hidden: 0, background: 0 }));
    assert.strictEqual(quiet.note, "");
    const lost = session();
    Object.assign(lost.overview.agents[1], { time: null, tools: null, errors: null });
    lost.overview.agents[2].time = { work: 0 };
    assert.deepStrictEqual(cells(open({}, lost)).slice(1, 3), ["Explore 1 | unknown", "Explore 2 | no work"]);
    assert.deepStrictEqual(nums(open({}, lost)).slice(2), ["5 tool calls", "1 failed", "1 API error"]);
    assert.ok(open({}, lost).note.endsWith("Some unknown."));
});

test("one call, one reply and one request are not said as many", () => {
    const data = session();
    Object.assign(data.overview.agents[0], { requests: 1, tools: [{ tool: "Bash", calls: 1, failed: 0, denied: 0, own: 300000 }] });
    data.flame.agents = data.flame.agents.slice(0, 1);
    data.flame.agents[0].segments = [seg("model", 0, 300000, { n: 1 }), seg("tool", 300000, 200000, { tool: "Bash", n: 3 })];
    data.box = totalsOf(data.flame, data.overview, "time");
    const said = (o) => nums(open(o, data));
    assert.ok(said({}).includes("1 tool call"));
    assert.ok(said({ agent: "main" }).includes("1 tool call"));
    assert.ok(said({ agent: "main", part: "Tools" }).includes("1 call"));
    assert.ok(said({ agent: "main", part: "Context" }).includes("1 request"));
    assert.ok(said({ view: "flame", part: "main/Bash" }).includes("1 tool call"));
    assert.ok(said({ view: "flame", part: "main/model" }).includes("1 reply"));
});

test("a shared block, opened by its path", () => {
    const d = open({ part: "group:agent-1" }, { ...session(), most: 1 });
    assert.deepStrictEqual([d.title, d.back.go.part, d.rows.length], ["Explore ×3", "", 3]);
    assert.deepStrictEqual(nums(d), ["6 min of work", "0 tool calls", "0 failed"]);
    assert.strictEqual(open({ part: "group:agent-9" }, session()).title, "4 agents");
});

test("an agent and its parts", () => {
    const main = open({ agent: "main" });
    assert.deepStrictEqual([main.title, main.sub], ["main", "Opus 5.6. Started at least 3 agents."]);
    assert.deepStrictEqual(nums(main), ["10 min worked", "5 tool calls", "1 failed", "600 new tokens", "1 API error"]);
    assert.deepStrictEqual(main.rows.map((r) => r.key), ["Tools", "Context", "Files", "Skills", "Errors", "Checks"]);
    assert.deepStrictEqual([main.rows[0].go.part, main.rows[4].tone, main.back.go.agent], ["Tools", "bad", null]);
    assert.strictEqual(open({ agent: "agent-1" }).sub, "Sonnet 5.6. Started by main at 44 min.");
    const lost = session();
    Object.assign(lost.overview.agents[1], { parentId: null, model: null, tokens: null });
    assert.strictEqual(open({ agent: "agent-1" }, lost).sub, "");
    assert.strictEqual(nums(open({ agent: "agent-1" }, lost))[3], "unknown new tokens");
});

test("tools, context, files and skills", () => {
    const tools = open({ agent: "main", part: "Tools" });
    assert.deepStrictEqual([tools.title, tools.sub, tools.note, tools.back.go.part], ["Tools", "Used by main.", "Bars show the share of the time this agent worked.", ""]);
    assert.deepStrictEqual(nums(tools), ["5 calls", "5 min in tools", "1 failed"]);
    assert.deepStrictEqual(cells(tools), ["model | 2 replies, 5 min", "Bash | 2 calls, 5 min", "Agent | 3 calls"]);
    assert.deepStrictEqual([tools.rows[1].bar, tools.rows[1].go.view, tools.rows[1].go.step, tools.rows[0].go.step], [0.5, "steps", 3, 2]);
    assert.strictEqual(open({ agent: "main", part: "Tools" }, { ...session(), trace: null }).rows[1].go, null);

    const context = open({ agent: "main", part: "Context" });
    assert.deepStrictEqual([context.sub, ...nums(context)], ["How much main had in mind at each request.", "118k at the end", "2 requests"]);
    assert.deepStrictEqual(cells(context), ["Read from cache | 5k tokens", "Written to cache | 200 tokens", "Written by the model | 300 tokens", "New input | 100 tokens"]);

    const files = open({ agent: "main", part: "Files" });
    assert.deepStrictEqual([...nums(files), ...cells(files), files.rows[0].go.step], ["1 file", "file 1 | read twice, edited once | first in step 3", 3]);
    assert.strictEqual(files.note, "The list may be incomplete. File names stay hidden while metamorph shows facts only.");

    const skills = open({ agent: "main", part: "Skills" });
    assert.deepStrictEqual([...nums(skills), ...cells(skills)], ["1 skill used", "check | 3 times | first in step 2"]);
});

test("errors and checks", () => {
    const errors = open({ agent: "main", part: "Errors" });
    assert.deepStrictEqual([errors.sub, ...nums(errors)], ["Failed calls and API errors of main.", "1 failed", "20% of all calls", "1 API error"]);
    assert.deepStrictEqual(cells(errors), ["Step 3 | Bash failed | at 52 min", "Step 5 | API error"]);
    const none = session();
    Object.assign(none.overview.agents[0], { tools: [], errors: [] });
    assert.deepStrictEqual(nums(open({ agent: "main", part: "Errors" }, none)), ["0 failed"]);

    const checks = open({ agent: "main", part: "Checks" });
    assert.deepStrictEqual([checks.sub, ...nums(checks)], ["Tests, builds and lint runs by main.", "1 passed", "1 failed", "1 result unknown"]);
    assert.deepStrictEqual(cells(checks), ["Step 3 | test failed | at 52 min", "Step 4 | lint passed | at start", "Step 6 | build result unknown | at start"]);
});

test("a part of an agent that can't be read says unknown", () => {
    const data = session();
    Object.assign(data.overview.agents[0], { time: null, tools: null, files: null, skills: null, errors: null, checks: null, context: null, contexts: null, tokens: null, requests: null });
    data.flame.agents[0].segments = null;
    for (const part of ["Tools", "Context", "Files", "Skills", "Errors", "Checks"]) {
        const d = open({ agent: "main", part }, data);
        assert.ok(d.nums.every((n) => n.value === "unknown"), `${part}: ${nums(d)}`);
    }
});

test("flame: nothing chosen, time and tokens", () => {
    const d = open({ view: "flame" });
    assert.deepStrictEqual([d.title, d.sub], ["Flame graph", "Where the time went. Wider means longer."]);
    assert.deepStrictEqual(nums(d), ["16 min of work", "12 min of clock time", "3 h 5 min waiting for you", "5 s unknown"]);
    assert.deepStrictEqual(cells(d), ["main | 10 min, 63%", "Explore ×3 | 6 min, 38%", "model | all agents | 11 min, 69%", "Bash | all agents | 5 min, 31%"]);
    assert.deepStrictEqual([d.rows[1].key, d.rows[2].key, d.rows[1].go.part], ["group:agent-1", "all/model", "group:agent-1"]);
    const data = session();
    data.box = totalsOf(data.flame, data.overview, "tokens");
    const tokens = open({ view: "flame", measure: "tokens" }, data);
    assert.deepStrictEqual([tokens.sub, ...nums(tokens), tokens.rows.length], ["Where the tokens went. Wider means more.", "2.4k new tokens", "20k read from cache", 2]);
    assert.strictEqual(tokens.rows[0].go.measure, "tokens");
});

test("flame: a box", () => {
    const main = open({ view: "flame", part: "main" });
    assert.deepStrictEqual([main.title, main.sub, main.back.go.part], ["main", "Opus 5.6. Started at least 3 agents.", ""]);
    assert.deepStrictEqual(nums(main), ["10 min worked", "63% of all work", "5 tool calls", "1 failed", "1 API error"]);
    assert.deepStrictEqual(cells(main), ["model | 5 min, 31%", "Bash | 5 min, 31%"]);

    const bash = open({ view: "flame", part: "main/Bash" });
    assert.deepStrictEqual([bash.title, bash.sub, bash.back.go.part], ["Bash", "Time main spent in Bash. This may include waiting for your permission.", "main"]);
    assert.deepStrictEqual(cells(bash), ["Step 3 | 3.3 min, failed", "Step 4 | 1.7 min"]);
    assert.deepStrictEqual([bash.rows[0].go.view, bash.rows[0].go.step, bash.rows[0].tone], ["steps", 3, "bad"]);

    assert.strictEqual(open({ view: "flame", part: "main/model" }).sub, "Thinking, writing and waiting for the answer. This includes network delays and retries.");
    assert.strictEqual(open({ view: "flame", part: "main/model" }).nums[2].label, "replies");

    const group = open({ view: "flame", part: "group:agent-1" });
    assert.strictEqual(group.sub, "3 agents of the same type.");
    assert.deepStrictEqual(cells(group), ["model | 6 min, 38%", "Explore 3 | 3 min, 19%", "Explore 2 | 2 min, 13%", "Explore 1 | 1 min, 6%"]);
    assert.deepStrictEqual([group.rows[1].go.view, group.rows[1].go.agent], ["agents", "agent-3"]);

    const several = open({ view: "flame", part: "all/model" });
    assert.ok(several.rows.every((r) => /^(main|Explore \d), step \d$/.test(r.label)), cells(several).join());
    assert.strictEqual(open({ view: "flame", part: "main/nothing" }).title, "Flame graph");
});

test("the rows of a box go by size, model first only when equal", () => {
    const data = session();
    data.flame.agents[0].segments = [seg("model", 0, 1000, { n: 1 }), seg("tool", 1000, 5000, { tool: "Bash", n: 3 })];
    data.box = totalsOf(data.flame, data.overview, "time");
    assert.deepStrictEqual(data.box.children[0].children.map((b) => b.label), ["model", "Bash"]);
    assert.deepStrictEqual(open({ view: "flame", part: "main" }, data).rows.map((r) => r.label), ["Bash", "model"]);
});

test("more than 8 rows: one agent points to Steps, several page", () => {
    const data = session();
    data.flame.agents[0].segments = Array.from({ length: 20 }, (_, i) => seg("tool", i * 1000, 1000, { tool: "Bash", n: i + 1 }));
    data.box = totalsOf(data.flame, data.overview, "time");
    const one = open({ view: "flame", part: "main/Bash" }, data);
    assert.deepStrictEqual([one.rows.length, one.more.map((m) => m.label), one.more[0].go.view, one.more[0].go.agent], [8, ["12 more in Steps."], "steps", "main"]);
    data.flame.agents[1].segments = [seg("tool", 0, 500, { tool: "Bash", n: 1 })];
    data.box = totalsOf(data.flame, data.overview, "time");
    const first = open({ view: "flame", part: "all/Bash" }, data);
    assert.deepStrictEqual([first.rows.length, first.more.map((m) => [m.label, m.go.at])], [8, [["Next 8 of 21", 8]]]);
    const last = open({ view: "flame", part: "all/Bash", at: 16 }, data);
    assert.deepStrictEqual([last.rows.length, last.more.map((m) => [m.label, m.go.at])], [5, [["Previous 8", 8]]]);
});

test("timeline: the whole session and one bar", () => {
    const d = open({ view: "timeline" });
    assert.deepStrictEqual([d.title, d.sub, d.nums, d.rows], ["Timeline", "Agents worked for 12 min and waited 3 h 5 min for you. 5 s is unknown.", [], []]);
    assert.strictEqual(open({ view: "timeline" }, session({ time: { work: 1, clock: 720000, waitingForYou: 0 } })).sub, "Agents worked for 12 min.");
    const bar = open({ view: "timeline", part: "main@1" }, session({ hidden: 0 }));
    assert.deepStrictEqual([bar.title, bar.sub, bar.back.go.part], ["main, 5 min of Bash", "At the same time: nobody else.", ""]);
    assert.deepStrictEqual(cells(bar), ["Step 3 | Ran the tests, failed | 3.3 min", "Step 4 | Ran a command | 1.7 min"]);
    assert.deepStrictEqual(cells(open({ view: "timeline", part: "main@1" }, { ...session(), trace: null })), ["Step 3 | 3.3 min", "Step 4 | 1.7 min"]);
    assert.strictEqual(open({ view: "timeline", part: "agent-1@0" }, session({ hidden: 0 })).sub, "At the same time: Explore 2 and Explore 3.");
    const busy = session({ hidden: 0 });
    busy.flame.agents.forEach((a) => { a.segments = [seg("model", 0, 1000, { n: 1 })]; });
    busy.line = inOrder(busy.flame, busy.overview, { width: 400, smallest: 2, gap: 20 });
    assert.strictEqual(open({ view: "timeline", part: "main@0" }, busy).sub, "At the same time: Explore 1, Explore 2 and Explore 3.");
    busy.flame.agents.push({ id: "agent-4", segments: [seg("model", 0, 1000, { n: 1 })] });
    busy.overview.agents.push(row("agent-4"));
    assert.strictEqual(open({ view: "timeline", part: "main@0" }, busy).sub, "At the same time: 4 other agents.");
    assert.strictEqual(open({ view: "timeline", part: "main@99" }).title, "Timeline");
});

test("steps", () => {
    const d = open({ view: "steps" });
    assert.deepStrictEqual([d.title, d.sub], ["Steps of main", "5 steps, 1 failed, 1 API error."]);
    assert.deepStrictEqual(cells(d), ["1 | You sent a prompt", "2 | Thought and replied | 1 s", "3 | Ran the tests, failed | 3.3 min", "4 | Ran a command | 1.7 min", "5 | The API gave an error"]);
    assert.deepStrictEqual([d.rows[2].tone, d.rows[2].go.step], ["bad", 3]);
    assert.strictEqual(open({ view: "steps", step: 3 }).rows[2].go.step, 0, "clicking again closes it");
    assert.deepStrictEqual(open({ view: "steps", only: "failed" }).rows.map((r) => r.label), ["3", "5"]);
    const one = session();
    one.trace.steps = [reply(1)];
    assert.strictEqual(open({ view: "steps" }, one).sub, "1 step, none failed.");
    one.trace.steps = null;
    assert.deepStrictEqual([open({ view: "steps" }, one).sub, open({ view: "steps" }, one).rows], ["Its steps are unknown.", []]);
    assert.deepStrictEqual(cells(open({ view: "steps" }, { ...session(), trace: null })), ["1 | 5 min", "3 | 3.3 min", "4 | 1.7 min"]);
});

test("the small sentences of the page", () => {
    const overview = overviewOf([row("main")]);
    assert.strictEqual(words.status(overview), "not running, 1 agent");
    assert.strictEqual(words.status({ ...overview, session: { running: true }, agents: [row("main"), row("agent-1")] }), "running, 2 agents");
    assert.deepStrictEqual(words.info(overview), []);
    assert.deepStrictEqual(words.info({ ...overview, notices: ["A."], hidden: 2 }), ["A.", "2 agents are hidden by your settings."]);
    assert.deepStrictEqual(words.info({ ...overview, hidden: 1 }), ["1 agent is hidden by your settings."]);
    assert.strictEqual(words.turn(2), "Turn 2");
    const bar = { ms: 480000, own: 480000, doing: "tool", tool: "Bash", calls: 3, failed: 1, start: 3000000, about: false };
    assert.strictEqual(words.barLine(bar, "tester"), "tester, 8 min of Bash, 3 calls, 1 failed, from 50 min to 58 min");
    assert.strictEqual(words.barLine({ ...bar, doing: "model", tool: null, calls: 0, failed: 0, about: true, start: 0 }, "main"), "main, about 8 min of thinking, from start to 8 min");
    assert.deepStrictEqual([words.barLine({ ...bar, doing: "both" }, "a"), words.barLine({ ...bar, tool: null }, "a")].map((s) => s.split(", ")[1]), ["8 min of thinking and tools", "8 min of several tools"]);
    assert.strictEqual(words.atWork(720000, ["main"], overview), "12 min: main");
    assert.strictEqual(words.atWork(0, ["a", "b", "c"], overview), "start: 3 agents at work");
    assert.strictEqual(words.atWork(0, [], overview), "start: nobody at work");
});

test("no view ever shows an agent id to a person", () => {
    const data = session();
    const states = [{}, { agent: "agent-1" }, { view: "flame" }, { view: "flame", part: "all/model" }, { view: "flame", part: "group:agent-1" },
        { view: "timeline", part: "agent-1@0" }, { view: "steps", agent: "agent-1" }];
    for (const state of states) {
        const shown = JSON.stringify(open(state, data), (k, v) => k === "key" || k === "go" ? undefined : v);
        assert.doesNotMatch(shown, /agent-\d/, JSON.stringify(state));
    }
});

test("a reply or call without a time says so", () => {
    const s = "When this happened isn't known.";
    const none = { ms: null, own: null, start: null, end: null };
    assert.deepStrictEqual(meant([reply(1, none)], 1), [s]);
    assert.deepStrictEqual(meant([step(1, none)], 1), [s]);
    never(s, [step(1)], 1);
    never(s, [reply(1, { ms: null, end: null })], 1);
    never(s, [step(1, { ms: null, end: null, outcome: "unknown" })], 1);
    never(s, [step(1, { ...none, type: "subagent", tool: "Agent", agent: "hidden" })], 1);
    never(s, [step(1, { ...none, type: "notice", tool: null, outcome: null })], 1);
});

test("an agent with no work says so as its worked number; a short total does not", () => {
    const worked = (work) => {
        const data = session();
        data.overview.agents[1].time = { work, about: false, missing: false };
        data.flame.agents[1].segments = [seg("model", 0, work, { n: 1 })];
        data.box = totalsOf(data.flame, data.overview, "time");
        const box = totalsOf(data.flame, { ...data.overview, agents: [data.overview.agents[1]] }, "time");
        return [open({ agent: "agent-1" }, data).nums[0].value, open({ view: "flame", part: "agent-1" }, { ...data, box }).nums[0].value];
    };
    assert.deepStrictEqual(worked(0), ["no work", "no work"]);
    assert.deepStrictEqual(worked(1), ["under 1 s", "under 1 s"]);
    assert.deepStrictEqual(worked(999), ["under 1 s", "under 1 s"]);
});

// The tiny sample of section 10, as far as the sentences read it.
test("the tiny sample says what happened", () => {
    const overview = overviewOf([row("main"), row("agent-1", { time: { work: 6000, about: false, missing: false } })]);
    const trace = freeze({ agent: "main", requests: [{ n: 1, context: 1510 }], steps: [
        prompt(1, { start: 0 }), reply(2, { start: 0, ms: 4000, segment: 0 }),
        step(3, { start: 4000, ms: 6000, outcome: "failed", segment: 1, command: "Ran the tests", program: "npm", checks: [{ kind: "test", same: 1, ok: false }] }),
        step(4, { type: "subagent", tool: "Agent", start: 4000, ms: 0, outcome: "unknown", segment: 2, command: null, agent: "agent-1", background: true }),
        reply(5, { start: 10000, ms: 2000, segment: 3, turn: 2, request: 2 }),
    ] });
    assert.deepStrictEqual(meaning(trace, 3, overview), ["It did not try again.", "This was the longest step of main."]);
    assert.deepStrictEqual(meaning(trace, 4, overview), ["Explore worked for 6 s, with no failed calls."]);
    assert.deepStrictEqual(meaning(trace, 1, overview), ["4 steps followed."]);
    assert.deepStrictEqual(bits(trace, 3).map((b) => `${b.label} ${b.value}`), ["at 4 s", "with npm", "context 1.5k"]);
    assert.deepStrictEqual(trace.steps.map((s) => didOf(s, overview, "main")),
        ["You sent a prompt", "Thought and replied", "Ran the tests, failed", "Started Explore", "Thought and replied"]);
});

test("in the page it is a plain script, and flame may load after it", () => {
    const page = {};
    page.globalThis = page;
    require("node:vm").runInNewContext(require("node:fs").readFileSync(require.resolve("../dist/chip/words.js"), "utf8"), page);
    page.metamorphFlame = require("../dist/chip/flame.js");
    assert.strictEqual(page.metamorphWords.spent(42000), "42 s");
    const data = session();
    assert.strictEqual(page.metamorphWords.detailsOf(data, { view: "flame", agent: null, part: "main", at: 0 }).title, "main");
});

// ---- what was open survives a rebuild ----

function side(revision, ids, steps, segments) {
    const agents = [row("main"), ...ids.map(([id, start]) => row(id, { start }))];
    return {
        overview: overviewOf(agents, { revision }),
        flame: { agents: [{ id: "main", segments: [] }, ...ids.map(([id]) => ({ id, segments }))] },
        trace: { agent: ids.length ? ids[ids.length - 1][0] : "main", steps },
    };
}
const was = (o) => ({ view: "steps", agent: null, part: "", step: 0, measure: "time", only: "", at: 8, ...o });

test("carry keeps the same things under their new numbers", () => {
    const tool = (n, start) => step(n, { start });
    const old = side(1, [["agent-1", 5000]], [tool(1, 100), tool(2, 200), tool(3, 200)], [seg("model", 0, 10), seg("tool", 10, 5, { tool: "Bash" })]);
    const fresh = side(2, [["agent-1", 1000], ["agent-2", 5000]], [tool(1, 50), tool(2, 100), tool(3, 200), tool(4, 200)], [seg("model", 0, 1), seg("model", 0, 10), seg("tool", 10, 5, { tool: "Bash" })]);
    // the second of two equal steps stays the second one
    const state = was({ agent: "agent-1", step: 3 });
    assert.deepStrictEqual(carry(state, old, fresh), { state: { ...state, agent: "agent-2", step: 4 }, isGone: false });
    assert.strictEqual(carry(was({ view: "flame", part: "agent-1/Bash" }), old, fresh).state.part, "agent-2/Bash");
    assert.strictEqual(carry(was({ part: "small/group:agent-1" }), old, fresh).state.part, "small/group:agent-2");
    assert.strictEqual(carry(was({ view: "timeline", part: "agent-1@1" }), old, fresh).state.part, "agent-2@2");
    assert.strictEqual(carry(was({ view: "agents", agent: "agent-1", part: "Tools" }), old, fresh).state.part, "Tools");
    assert.strictEqual(carry(state, old, { ...fresh, overview: { ...fresh.overview, revision: 1 } }).state, state, "the same revision changes nothing");
});

test("a very long value in the older reading is worked out a fixed number of times, however many agents there are", (t) => {
    const old = side(1, Array.from({ length: 300 }, (_, i) => [`agent-${i + 1}`, i]), [], []);
    old.overview.agents[1].agentType = "y".repeat(10000);
    const made = t.mock.method(JSON, "stringify");
    assert.strictEqual(carry(was({ agent: "agent-1" }), old, side(2, [["agent-1", 0]], [], [])).isGone, true);
    const long = made.mock.calls.filter((c) => c.result.length > 10000).length;
    assert.ok(long > 0 && long <= 4, `${long} times`);
});

test("carry goes up a level and says so when a thing is gone", () => {
    const old = side(1, [["agent-1", 5000]], [step(1)], [seg("model", 0, 10)]);
    const other = side(2, [["agent-1", 5000]], [step(1, { tool: "Read" })], []);
    assert.deepStrictEqual(carry(was({ agent: "agent-1", step: 1 }), old, other), { state: was({ agent: "agent-1", step: 0, at: 0 }), isGone: true });
    assert.deepStrictEqual(carry(was({ view: "timeline", part: "agent-1@0" }), old, other), { state: was({ view: "timeline", at: 0 }), isGone: true });
    const gone = side(2, [["agent-1", 7000]], [step(1)], []);
    assert.deepStrictEqual(carry(was({ agent: "agent-1", part: "Tools", step: 1 }), old, gone), { state: was({ at: 0 }), isGone: true });
    assert.deepStrictEqual(carry(was({ view: "flame", part: "agent-1/Bash" }), old, gone), { state: was({ view: "flame", at: 0 }), isGone: true });
    assert.strictEqual(words.GONE, "What you opened is no longer in the session.");
});

test("carry trusts a thing without a time only where it was and still equal", () => {
    const old = side(1, [["agent-1", null]], [step(1, { start: null })], []);
    assert.strictEqual(carry(was({ agent: "agent-1", step: 1 }), old, side(2, [["agent-1", null]], [step(1, { start: null })], [])).isGone, false);
    assert.strictEqual(carry(was({ agent: "agent-1", step: 1 }), old, side(2, [["agent-1", null]], [step(1, { start: null, tool: "Read" })], [])).isGone, true);
    assert.strictEqual(carry(was({ agent: "agent-1" }), old, side(2, [["agent-2", null]], [], [])).isGone, true);
});

test("no time is worded as a short one", () => {
    const say = (o) => amount(o);
    assert.strictEqual(say({ ms: 0, missing: true }), "unknown");
    assert.strictEqual(say({ ms: 0, about: true, missing: true }), "unknown");
    assert.deepStrictEqual([say({ ms: 0, about: true }), say({ ms: 500, about: true }), say({ ms: 500, missing: true }), say({ ms: 500, about: true, missing: true })],
        ["under 1 s", "under 1 s", "under 1 s, some time unknown", "under 1 s, some time unknown"]);
    assert.deepStrictEqual([say({ ms: 102000, missing: true, isTool: true }), say({ ms: 102000, about: true, missing: true, isTool: true }),
        say({ ms: 0, missing: true, isTool: true }), say({ ms: 102000, isTool: true })],
    ["1.7 min, some time unknown", "about 1.7 min, some time unknown", "unknown", "1.7 min"]);
    const quiet = session({ time: { work: 5000, clock: 5000, waitingForYou: 0, unknown: 0, about: false, missing: false } });
    assert.deepStrictEqual(open({ view: "flame" }, quiet).nums.map((n) => n.label), ["of work", "of clock time"]);
    const lost = session();
    Object.assign(lost.overview.agents[1], { time: { work: 0, about: false, missing: true } });
    lost.flame.agents[1].segments = [];
    lost.box = totalsOf(lost.flame, lost.overview, "time");
    assert.strictEqual(open({ agent: "agent-1" }, lost).nums[0].value, "unknown");
});

test("a tool with a lost call says so, and a call that waits shows only its number", () => {
    const data = session();
    data.overview.agents[0].tools = [{ tool: "Bash", calls: 8, failed: 0, own: 102000, missing: true },
        { tool: "Read", calls: 1, failed: 0, own: 0, missing: true },
        ...["Agent", "Task", "AskUserQuestion", "ExitPlanMode"].map((tool) => ({ tool, calls: 3, failed: 0, own: 0, missing: false }))];
    data.flame.agents[0].segments = [seg("model", 0, 1000, { n: 2 }), seg("tool", 1000, 102000, { tool: "Bash", n: 3 })];
    data.box = totalsOf(data.flame, data.overview, "time");
    const rows = open({ agent: "main", part: "Tools" }, data).rows;
    assert.deepStrictEqual(rows.slice(1).map((r) => r.end),
        ["8 calls, 1.7 min, some time unknown", "1 call, unknown", "3 calls", "3 calls", "3 calls", "3 calls"]);
    assert.deepStrictEqual(rows.slice(2).map((r) => r.bar), [null, null, null, null, null]);
    const bash = open({ view: "flame", part: "main/Bash" }, data);
    assert.strictEqual(bash.nums[0].value, "1.7 min, some time unknown");
    const read = open({ view: "flame", part: "main/Read" }, data);
    assert.deepStrictEqual([read.nums[0].value, read.rows], ["unknown", []]);
    assert.match(cells(open({ view: "flame" }, data)).find((c) => c.startsWith("Read")), / unknown$/);
    assert.match(cells(open({ view: "flame" }, data)).find((c) => c.startsWith("Bash")), /1\.7 min, some time unknown, \d+%$/);
});

test("a joined bar is titled by the work in it", () => {
    const data = session();
    data.flame.agents[0].segments = Array.from({ length: 200 }, (_, i) => seg("model", i * 3605000, 5000, { n: i + 1 }));
    data.line = inOrder(data.flame, data.overview, { width: 400, smallest: 3, gap: 40 });
    const bar = data.line.rows[0].bars[0];
    assert.strictEqual(open({ view: "timeline", part: bar.key }, data).title, `main, ${spent(bar.own)} of thinking`);
    assert.ok(words.barLine(bar, "main").startsWith(`main, ${spent(bar.own)} of thinking, from start to ${spent(bar.ms)}`));
});

test("a small box says calls only where they apply", () => {
    const data = session();
    data.flame.agents[0].segments = [seg("model", 0, 100000, { n: 1 }), seg("tool", 100000, 100, { tool: "Bash", n: 3 }), seg("tool", 100100, 100, { tool: "Read", n: 4 })];
    data.box = totalsOf(data.flame, data.overview, "time", { width: 100 });
    const small = data.box.children[0].children.find((b) => b.kind === "small");
    assert.ok(open({ view: "flame", part: small.key }, data).nums.some((n) => n.label === "tool calls" && n.value !== "unknown"));
    const many40 = session();
    many40.overview.agents = [row("main"), ...Array.from({ length: 40 }, (_, i) => row(`agent-${i + 1}`, { name: `w${i}` }))];
    many40.flame.agents = many40.overview.agents.map((a) => ({ id: a.id, segments: [] }));
    many40.box = totalsOf(many40.flame, many40.overview, "tokens", { width: 100 });
    const tokens = open({ view: "flame", part: "all/small", measure: "tokens" }, many40);
    assert.deepStrictEqual(tokens.nums.map((n) => n.label), ["tokens", "of all tokens"]);
});

test("every row has its own key", () => {
    const data = session();
    Object.assign(data.overview.agents[0], {
        skills: [{ skill: "name not shown", uses: 1, first: 2 }, { skill: "name not shown", uses: 1, first: 3 }],
        checks: [{ n: 3, kind: "test", same: 1, ok: true, start: 0 }, { n: 3, kind: "lint", same: 2, ok: true, start: 0 }],
    });
    for (const part of ["Skills", "Checks"]) {
        const keys = open({ agent: "main", part }, data).rows.map((r) => r.key);
        assert.strictEqual(new Set(keys).size, 2, keys.join());
    }
});

test("the notes are sentences, and one token is not two", () => {
    assert.match(open({}).note, /^Without 2 hidden agents\. /);
    assert.ok(open({}).note.endsWith("Background time isn't counted."));
    const data = session();
    Object.assign(data.overview.agents[0], { context: 1, contexts: [1], tokens: { input: 1, cacheRead: 1, cacheWrite: 0, output: 0 } });
    assert.deepStrictEqual(open({ agent: "main" }, data).nums[3], { value: "1", label: "new token" });
    assert.strictEqual(partsOf(data.overview.agents[0])[1].value, "1 token at the end");
    assert.strictEqual(open({ agent: "main", part: "Context" }, data).rows[0].end, "1 token");
    data.box = totalsOf(data.flame, data.overview, "tokens");
    const box = open({ view: "flame", part: "main", measure: "tokens" }, data);
    assert.strictEqual(box.nums[0].label, "token");
    assert.match(box.rows[0].end, /^1 token, /);
});

test("the parts have a short form, and a failure stays in it", () => {
    const short_ = (o) => partsOf(row("main", o)).map((p) => p.short);
    assert.deepStrictEqual(short_({
        tools: [{ tool: "Bash", calls: 24, own: 1 }], files: [{}, {}], skills: [{ skill: "a" }, { skill: "b" }, { skill: "c" }],
        errors: [{ tool: "Bash" }, { tool: null }], checks: [{ ok: true }, { ok: false }, { ok: false }],
    }), ["24 calls", "118k", "2 files", "3 skills", "1 failed", "2 failed"]);
    assert.deepStrictEqual(short_({ tools: null, context: null, requests: null, files: null, skills: null, errors: [{ tool: null }], checks: [{ ok: true }] }),
        ["unknown", "unknown", "unknown", "unknown", "1 API error", "1 passed"]);
});

test("the checks line lists only what there is, and never reads unknown as failed", () => {
    const checks = (passed, failed, unknown) => partsOf(row("main", { checks: [[true, passed], [false, failed], [null, unknown]]
        .flatMap(([ok, n]) => Array(n).fill({ ok })) }))[5];
    for (const [counts, value, short] of [
        [[12, 1, 32], "12 passed, 1 failed, 32 unknown", "1 failed"],
        [[12, 0, 0], "12 passed", "12 passed"],
        [[12, 0, 33], "12 passed, 33 unknown", "12 passed"],
        [[0, 3, 0], "3 failed", "3 failed"],
        [[0, 3, 2], "3 failed, 2 unknown", "3 failed"],
        [[0, 0, 45], "45 results unknown", "45 unknown"],
        [[0, 0, 1], "1 result unknown", "1 unknown"],
    ])
        assert.deepStrictEqual([checks(...counts).value, checks(...counts).short], [value, short], String(counts));
});

test("a length that isn't known is never what was worked for", () => {
    const nothing = { work: 0, about: false, missing: true };
    says("How long Explore 2 worked is unknown.", [step(1, { type: "subagent", tool: "Agent", command: null, agent: "agent-1", ms: 0 })], 1,
        [row("main"), row("agent-1", { name: "Explore 2", time: nothing })]);
    const line = (waitingForYou) => open({ view: "timeline" }, session({ time: { work: 0, clock: 0, waitingForYou, about: false, missing: true } })).sub;
    assert.strictEqual(line(0), "How long the agents worked is unknown.");
    assert.strictEqual(line(11100000), "How long the agents worked is unknown. They waited 3 h 5 min for you.");
});

test("a count with something missing is the plain number, and says some is unknown", () => {
    const data = session();
    const [main, ...subs] = data.overview.agents;
    Object.assign(main, { tools: [], errors: [] });
    Object.assign(subs[0], { tools: null, errors: null, tokens: null });
    data.box = totalsOf(data.flame, data.overview, "time");
    const check = (state) => {
        const d = open(state, data);
        assert.ok(!nums(d).some((n) => n.startsWith("at least") && / (calls|failed|tokens|cache)$/.test(n)), nums(d).join());
        return [nums(d).filter((n) => / (tool calls|failed)$/.test(n)), d.note.includes("Some unknown.")];
    };
    assert.deepStrictEqual(check({}), [["0 tool calls", "0 failed"], true]);
    assert.deepStrictEqual(check({ view: "flame", part: "group:agent-1" }), [["0 tool calls", "0 failed"], true]);
    assert.deepStrictEqual(check({ view: "flame", part: "main" })[1], false, "nothing of this box is missing");
    data.box = totalsOf(data.flame, data.overview, "tokens");
    assert.ok(open({ view: "flame", measure: "tokens" }, data).note.includes("Some unknown."));
    for (const a of data.overview.agents)
        Object.assign(a, { tools: null, errors: null });
    assert.deepStrictEqual(nums(open({}, data)).slice(2), ["unknown tool calls", "unknown failed"]);
    assert.ok(!open({}, data).note.includes("Some unknown."), "all unknown is said as unknown");
    assert.ok(!open({}).note.includes("Some unknown."));
});

test("a step that waits shows no time", () => {
    const data = session();
    data.trace.steps = ["Agent", "Task", "AskUserQuestion", "ExitPlanMode", "Bash"].map((tool, i) => step(i + 1, { tool, type: i < 2 ? "subagent" : "tool", ms: 5000 }));
    assert.deepStrictEqual(open({ view: "steps" }, data).rows.map((r) => r.end), ["", "", "", "", "5 s"]);
    data.flame.agents[0].segments = [seg("waiting for agents", 0, 5000, { tool: "Agent", n: 1 }), seg("tool", 0, 5000, { tool: "Bash", n: 2 })];
    assert.deepStrictEqual(open({ view: "steps" }, { ...data, trace: null }).rows.map((r) => r.end), ["", "5 s"]);
});

test("steps lead back to their agent", () => {
    for (const data of [session(), { ...session(), trace: null }]) {
        const { back } = open({ view: "steps" }, data);
        assert.deepStrictEqual([back.label, back.go.view, back.go.agent, back.go.part, back.go.step], ["main", "agents", "main", "", 0]);
    }
    assert.strictEqual(open({ view: "steps", agent: "agent-2" }).back.label, "Explore 2");
    const data = session();
    data.trace.steps = null;
    assert.strictEqual(open({ view: "steps" }, data).back.label, "main");
});

test("the page's words and its two rules are here", () => {
    assert.deepStrictEqual([words.SAYS.views.flame, words.SAYS.play, words.SAYS.session, words.SAYS.pick], ["Flame graph", "Play", "Whole session", "Agent"]);
    assert.deepStrictEqual([words.SAYS.inside("Bash", "main"), words.SAYS.open("main"), words.SAYS.grew("1k", "2k")],
        ["Bash in main", "Open main", "Context at each request, from 1k to 2k tokens"]);
    assert.ok(Object.isFrozen(words.SAYS));
    assert.strictEqual(words.tip("main", "5 min"), "main, 5 min");
    const of = (value, o = {}, isTokens) => words.lengthOf({ value, about: false, missing: false, ...o }, isTokens);
    assert.deepStrictEqual([of(null), of(0), of(0, { missing: true }), of(0, { missing: true }, true), of(60000), of(60000, { missing: true, kind: "tool" }), of(1, {}, true)],
        ["unknown", "no work", "unknown", "no work", "1 min", "1 min, some time unknown", "1 token"]);
    assert.deepStrictEqual(words.WAITING, ["Agent", "Task", "AskUserQuestion", "ExitPlanMode"]);
    assert.deepStrictEqual([{ outcome: "failed" }, { type: "error" }, { outcome: "denied" }, { outcome: "ok" }].map(words.isFailed), [true, true, false, false]);
});

test("no comparison while a length it compares with is not known", () => {
    const long = step(1, { ms: 90000 });
    const peers = [step(2), step(3), step(4)];
    const ten = step(5, { ms: 9000 });
    says("This was the longest step of main.", [long, ...peers], 1);
    says("That is 9.0 times as long as its usual Bash step.", [...peers, ten, step(6, { tool: "Read", ms: 99000 })], 5);
    const unsure = [{ ms: null, own: null, end: null, outcome: "unknown" }, { end: "guessed" }, { end: "running" }, { background: true }];
    for (const o of unsure) {
        never("longest", [long, ...peers, step(7, o)], 1);
        never("longest", [step(1, { ms: 90000, ...o }), ...peers], 1);
        never("its usual", [...peers, ten, step(7, o), step(6, { tool: "Read", ms: 99000 })], 5);
    }
    never("longest", [long, ...peers, reply(7, { ms: null, start: null, end: null })], 1);
    never("longest", [long, ...peers, step(7, { type: "error", tool: null, outcome: null, ms: null })], 1);
    says("This was the longest step of main.", [long, ...peers, prompt(7), step(8, { tool: "Agent", ms: null }), step(9, { outcome: "denied", ms: null })], 1);
    never("longest", [step(1, { outcome: "denied", ms: 90000 }), ...peers], 1);
});

test("what may still change says so far, or yet", () => {
    const running = [row("main", { status: "running" })];
    says("This is the longest step of main so far.", [step(1, { ms: 90000 }), step(2), step(3)], 1, running);
    says("It has not tried again yet.", [step(1, check(false))], 1, running);
    says("No other Bash call has come after it yet.", [step(1, { outcome: "failed" })], 1, running);
});

test("a call that was not allowed could have been the next try", () => {
    never("tried again", [step(3, check(false)), step(5, { outcome: "denied" })], 3);
    never("try again", [step(3, check(false)), step(5, { outcome: "denied" })], 3);
    says("It did not try again.", [step(3, check(false)), step(5, { tool: "Read", outcome: "denied" })], 3);
});

test("a guess says only what is known of the result", () => {
    says("Its result isn't known, so its length is a guess.", [step(1, { end: "guessed", outcome: "unknown" })], 1);
    never("result", [step(1, { end: "guessed", outcome: "ok" })], 1);
    never("log", [step(1, { ms: null, own: null, end: null, outcome: "ok" })], 1);
});

test("nothing unusual is never said of what failed", () => {
    const two = (outcome) => ({ outcome, checks: [{ kind: "test", same: 1, ok: false }, { kind: "lint", same: 2, ok: true }] });
    assert.deepStrictEqual(meant([step(1, two("failed"))], 1), ["It failed."]);
    assert.deepStrictEqual(meant([step(1, two("ok"))], 1), ["A check in it failed."]);
    assert.deepStrictEqual(meant([step(1, { type: "error", tool: null, outcome: null, ms: null })], 1), ["It failed."]);
});

test("a started agent's failed calls are calls; API errors are named", () => {
    const start = step(1, { type: "subagent", tool: "Agent", command: null, agent: "agent-1", ms: 0 });
    const child = (o) => [row("main"), row("agent-1", { name: "Explore 2", time: { work: 3000, about: false, missing: false }, ...o })];
    const api = { tool: null };
    const bash = { tool: "Bash" };
    says("Explore 2 worked for 3 s, with no failed calls and 1 API error.", [start], 1, child({ errors: [api] }));
    says("Explore 2 worked for 3 s, with 1 failed call and 2 API errors.", [start], 1, child({ errors: [bash, api, api] }));
    says("Explore 2 has worked for 3 s so far, with no failed calls.", [start], 1, child({ status: "running" }));
    says("Explore 2 worked for 3 s, with no failed calls that are known.", [start], 1, child({ tools: [{ tool: "Bash", calls: 1, missing: true }] }));
    assert.strictEqual(open({ agent: "main", part: "Errors" }, onlyCalls()).sub, "Calls of main that failed.");
});
const onlyCalls = () => {
    const data = session();
    data.overview.agents[0].errors = [{ n: 3, tool: "Bash", start: 0 }];
    return data;
};

test("the other sentences that could be false", () => {
    const value = (tools) => partsOf(row("main", { tools }))[0].value;
    const t = (tool, calls) => ({ tool, calls, own: 0 });
    assert.deepStrictEqual([value([t("Bash", 5), t("Read", 4)]), value([t("Bash", 4), t("Read", 3), t("Edit", 3)]), value([t("Bash", 3), t("Read", 3)])],
        ["9 calls, mostly Bash", "10 calls, most often Bash", "6 calls"]);
    assert.strictEqual(partsOf(row("main", { status: "running" }))[1].value, "118k tokens at the last request");
    const running = session();
    running.overview.agents[0].status = "running";
    assert.strictEqual(open({ agent: "main", part: "Context" }, running).nums[0].label, "at the last request");
    const custom = session();
    custom.overview.agents.slice(1).forEach((a, i) => { a.name = `custom agent ${i + 1}`; });
    custom.box = totalsOf(custom.flame, custom.overview, "time");
    assert.strictEqual(open({ view: "flame", part: "group:agent-1" }, custom).sub, "3 custom agents.");
    assert.strictEqual(open({ agent: "main" }, session({ hidden: 0 })).sub, "Opus 5.6. Started 3 agents.");
    const lost = session({ hidden: 0 });
    lost.overview.agents[3].parentId = null;
    assert.strictEqual(open({ agent: "main" }, lost).sub, "Opus 5.6. Started at least 2 agents.");
    const open_ = session();
    open_.trace.steps = [step(1, { outcome: "unknown" }), step(2)];
    assert.strictEqual(open({ view: "steps" }, open_).sub, "2 steps, none known to have failed.");
    assert.strictEqual(open({ view: "timeline" }, session({ time: { work: 1, clock: 720000, waitingForYou: 0, unknown: 0 } })).sub, "Agents worked for 12 min.");
});

test("nobody else and nobody at work only when that is known", () => {
    const bar = (o, hidden = 0) => {
        const data = session({ hidden });
        Object.assign(data.flame.agents[1], o);
        data.line = inOrder(data.flame, data.overview, { width: 400, smallest: 2, gap: 20 });
        return open({ view: "timeline", part: "main@1" }, data).sub;
    };
    assert.strictEqual(bar({}), "At the same time: nobody else.");
    assert.strictEqual(bar({}, 1), "At the same time: no other agent seen.", "a hidden agent may have worked");
    assert.strictEqual(bar({ segments: null }), "At the same time: no other agent seen.", "no stretch of it is known");
    assert.strictEqual(bar({ segments: [seg("unknown", 300000, 1000)] }), "At the same time: unknown.");
    assert.strictEqual(bar({ segments: [seg("unknown", 900000, 1000)] }, 1), "At the same time: no other agent seen.", "unknown at another time");
    const some = session({ hidden: 0 });
    some.flame.agents[1].segments = [seg("model", 300000, 1000, { n: 1 })];
    some.flame.agents[2].segments = null;
    some.line = inOrder(some.flame, some.overview, { width: 400, smallest: 2, gap: 20 });
    assert.strictEqual(open({ view: "timeline", part: "main@1" }, some).sub, "At the same time: Explore 1.", "another agent has no times at all");
    some.flame.agents[2].segments = [seg("unknown", 300000, 1000)];
    assert.strictEqual(open({ view: "timeline", part: "main@1" }, some).sub, "At the same time: Explore 1. Others unknown.");
    const quiet = overviewOf([row("main")]);
    assert.strictEqual(words.atWork(0, [], quiet), "start: nobody at work");
    for (const o of [{ time: { ...quiet.time, unknown: 1 } }, { time: { ...quiet.time, missing: true } }, { agents: [row("main", { time: null })] }, { hidden: 1 }])
        assert.strictEqual(words.atWork(0, [], { ...quiet, ...o }), "start: no agent seen at work");
});

test("a bar joined over a wait counts only who worked while it did", () => {
    const data = session();
    data.flame.agents[0].segments = Array.from({ length: 200 }, (_, i) => seg("model", i * 3605000, 5000, { n: i + 1 }));
    data.flame.agents[1].segments = [seg("model", 1800000, 1000, { n: 1 })]; // during a wait
    data.flame.agents.slice(2).forEach((a) => { a.segments = []; });
    data.overview.hidden = 0;
    data.line = inOrder(data.flame, data.overview, { width: 400, smallest: 10, gap: 40 });
    const bar = data.line.rows[0].bars[0];
    assert.ok(bar.ms > 1800000 && bar.segments.length > 1);
    assert.strictEqual(open({ view: "timeline", part: bar.key }, data).sub, "At the same time: nobody else.");
});

test("steps that followed the last prompt of a running agent may not be all", () => {
    const running = [row("main", { status: "running" })];
    says("2 steps have followed so far.", [prompt(1), reply(2), step(3)], 1, running);
    says("1 step has followed so far.", [prompt(1), reply(2)], 1, running);
    says("1 step followed.", [prompt(1), reply(2), prompt(3)], 1, running);
    says("1 step followed.", [prompt(1), reply(2)], 1);
});

test("a result without a time says only that the length is unknown", () => {
    says("How long it took is unknown.", [step(1, { ms: null, own: null, end: null, outcome: "ok" })], 1);
});

test("the fixed command words read well with the status behind them", () => {
    const overview = overviewOf([row("main")]);
    const did = (command, outcome) => didOf(step(1, { command, outcome }), overview, "main");
    for (const command of ["Ran the tests and more", "Searched text and more", "Tried to save the work", "Tried to send the work",
        "Tried to install packages", "Tried to remove packages", "A command that didn't run"]) {
        assert.strictEqual(did(command, "failed"), command === "A command that didn't run" ? command : `${command}, failed`);
        assert.strictEqual(did(command, "denied"), `${command}, not allowed`);
        assert.strictEqual(did(command, "unknown"), command);
    }
});

test("an open step stays open when its command words change with its result", () => {
    const old = side(1, [["agent-1", 5000]], [step(1, { command: "Saved the work", outcome: "unknown" })], []);
    const fresh = side(2, [["agent-1", 5000]], [step(1, { command: "Tried to save the work", outcome: "failed" })], []);
    assert.deepStrictEqual(carry(was({ agent: "agent-1", step: 1 }), old, fresh), { state: was({ agent: "agent-1", step: 1 }), isGone: false });
});

test("a command that didn't run is not said to have failed", () => {
    const notRun = (n, o = {}) => step(n, { command: "A command that didn't run", outcome: "failed", checks: [], ...o });
    const did = (s) => didOf(s, overviewOf([row("main")]), "main");
    assert.strictEqual(did(notRun(1)), "A command that didn't run");
    assert.strictEqual(did(notRun(1, { outcome: "denied" })), "A command that didn't run, not allowed");
    assert.strictEqual(meant([notRun(1)], 1)[0], "It didn't run.");
    assert.deepStrictEqual(meant([notRun(1), step(2, { outcome: "ok" })], 1), ["It didn't run.", "The next Bash call was step 2. It worked."]);
    assert.ok(meant([step(1, { outcome: "failed", checks: [] }), notRun(2)], 1).includes("The next Bash call was step 2. It didn't run."));
    assert.ok(!meant([notRun(1, { outcome: "denied" })], 1).includes("It didn't run."));
    // It holds no check, so it may have been the next try of one that failed.
    const failed = step(1, { outcome: "failed", checks: [{ kind: "test", same: 1, ok: false }] });
    assert.ok(!meant([failed, notRun(2)], 1).includes("It did not try again."));
});

test("no failed calls is said plainly only when every outcome of the child is known", () => {
    const start = step(1, { type: "subagent", tool: "Agent", command: null, agent: "agent-1", ms: 0 });
    const said = (tools) => meaning({ agent: "main", steps: [start], requests: [] }, 1, overviewOf([row("main"),
        row("agent-1", { name: "Explore 2", time: { work: 3000, about: true, missing: false }, tools })]))[0];
    const known = "Explore 2 worked for about 3 s, with no failed calls";
    const read = (unknown) => ({ tool: "Read", calls: 2, failed: 0, missing: false, unknown });
    assert.strictEqual(said([]), `${known}.`);
    assert.strictEqual(said([read(0), read(0)]), `${known}.`);
    assert.strictEqual(said([read(0), read(1)]), `${known} that are known.`);
});

test("0 failed says how many are unknown, wherever it stands large", () => {
    const data = session();
    const [main] = data.overview.agents;
    Object.assign(main, { tools: [{ tool: "Bash", calls: 3, failed: 0, denied: 0, own: 300000, missing: false, unknown: 2 }], errors: [] });
    data.box = totalsOf(data.flame, data.overview, "time");
    const failed = (state) => nums(open(state, data)).filter((n) => / failed/.test(n) || /of all calls/.test(n));
    for (const state of [{}, { agent: "main" }, { agent: "main", part: "Tools" }, { agent: "main", part: "Errors" },
        { view: "flame", part: "main" }, { view: "flame", part: "main/Bash" }])
        assert.deepStrictEqual(failed(state), ["0 failed, 2 unknown"], JSON.stringify(state));
    assert.deepStrictEqual(failed({ view: "flame", part: "main/model" }), ["0 failed"], "a reply can't fail unseen");
    main.errors = [{ n: 3, tool: "Bash", start: 0 }];
    main.tools[0].failed = 1;
    assert.deepStrictEqual(failed({ agent: "main" }), ["1 failed"]);
    assert.deepStrictEqual(failed({ agent: "main", part: "Errors" }), ["1 failed", "33% of all calls"]);
});

test("a check's unknown result is said also when only its length is a guess", () => {
    const s = "The result of this check is unknown.";
    says(s, [step(1, check(null, { end: "guessed" }))], 1);
    says(s, [step(1, check(null, { ms: null, own: null, end: null }))], 1);
    never(s, [step(1, check(null, { end: "guessed", outcome: "unknown" }))], 1);
    never(s, [step(1, check(null, { ms: null, own: null, end: null, outcome: "unknown" }))], 1);
});

test("the Timeline sentence says how long nobody worked", () => {
    const sub = (o = {}, segments, width = 400) => {
        const data = session({ hidden: 0, time: { work: 1, clock: 120000, waitingForYou: 0, unknown: 0, about: false, missing: false }, ...o });
        data.flame.agents = [{ id: "main", segments: segments || [seg("model", 0, 60000), seg("waiting for agents", 60000, 2400000), seg("model", 2460000, 60000)] }];
        data.overview.agents = [data.overview.agents[0]];
        data.flame.waitingForYou = [];
        data.line = inOrder(data.flame, data.overview, { width, smallest: 2, gap: 20 });
        return open({ view: "timeline" }, data).sub;
    };
    assert.strictEqual(sub(), "Agents worked for 2 min. Nobody worked for 40 min.");
    assert.strictEqual(sub({ hidden: 1 }), "Agents worked for 2 min. No agent was seen at work for 40 min.");
    assert.strictEqual(sub({}, [seg("model", 0, 60000), seg("unknown", 60000, 120000), seg("model", 180000, 60000)]), "Agents worked for 2 min.", "unknown is not idle");
    assert.strictEqual(sub({}, [seg("model", 0, 60000), seg("model", 90000, 60000)]), "Agents worked for 2 min.", "no gap over a minute");
    const lost = session({ hidden: 0 });
    lost.flame.agents[1] = { id: "agent-1", segments: null };
    lost.overview.agents[1].time = null;
    lost.flame.waitingForYou = [];
    lost.line = inOrder(lost.flame, lost.overview, { width: 400, smallest: 2, gap: 20 });
    assert.match(open({ view: "timeline" }, lost).sub, /No agent was seen at work for /);
});

test("agents in a Flame list stand longest first, unknown last; the Agents view keeps the tree's order", () => {
    const data = session();
    const [, ...subs] = data.overview.agents;
    subs.forEach((a, i) => { a.name = `w${i}`; });
    data.flame.agents[0].segments = [seg("model", 0, 1000, { n: 1 })];
    data.flame.agents[1].segments = null;
    subs[0].time = null;
    data.box = totalsOf(data.flame, data.overview, "time");
    assert.deepStrictEqual(open({ view: "flame" }, data).rows.slice(0, 4).map((r) => r.label), ["w2", "w1", "main", "w0"]);
    assert.deepStrictEqual(open({}, data).rows.map((r) => r.label), ["main", "w0", "w1", "w2"]);
    // under a parent
    subs.forEach((a) => { a.parentId = "agent-1"; a.depth = 2; });
    subs[0].parentId = "main";
    subs[0].depth = 1;
    data.box = totalsOf(data.flame, data.overview, "time");
    assert.deepStrictEqual(open({ view: "flame", part: "agent-1" }, data).rows.map((r) => r.label), ["w2", "w1"]);
});

test("the members of a group and of \"N small\" stand longest first", () => {
    const data = session();
    data.flame.agents[1].segments = [seg("model", 0, 500000, { n: 1 })];
    data.box = totalsOf(data.flame, data.overview, "time");
    assert.deepStrictEqual(open({ view: "flame", part: "group:agent-1" }, data).rows.map((r) => r.label), ["model", "Explore 1", "Explore 3", "Explore 2"]);
    const small = session();
    small.overview.agents = [row("main"), ...[100, 300, 200].map((ms, i) => row(`agent-${i + 1}`, { name: `w${i}` }))];
    small.flame.agents = [{ id: "main", segments: [seg("model", 0, 1000000)] }, ...[100, 300, 200].map((ms, i) => ({ id: `agent-${i + 1}`, segments: [seg("model", 0, ms)] }))];
    small.box = totalsOf(small.flame, small.overview, "time", { width: 400 });
    assert.deepStrictEqual(open({ view: "flame", part: "all/small" }, small).rows.map((r) => r.label), ["w1", "w2", "w0"]);
});

test("tokens have no note about work and clock time", () => {
    const data = session();
    data.box = totalsOf(data.flame, data.overview, "tokens");
    for (const part of ["", "main"]) {
        const { note } = open({ view: "flame", measure: "tokens", part }, data);
        assert.ok(!note.includes("clock time") && note.includes("Without 2 hidden agents."), note);
    }
});

const numbers = (details) => details.nums.map((n) => `${n.value} ${n.label}`);

// The demo with other errors and, when asked, Explore 2 started by Explore 1.
function changed({ errors = {}, parent = false }) {
    const made = structuredClone(require("../dist/chip/demo.json").snapshot);
    for (const agent of made.overview.agents) {
        agent.name = agent.id === "main" ? "main" : `${agent.id} alone`; // three of one name would share a box
        if (errors[agent.id])
            agent.errors = errors[agent.id];
        if (parent && agent.id === "agent-2")
            Object.assign(agent, { parentId: "agent-1", depth: 2 });
    }
    const flame = require("../dist/chip/flame.js");
    const ask = (state) => require("../dist/chip/words.js").detailsOf({ flame: made.flame, overview: made.overview,
        trace: made.traces.find((t) => t.agent === (state.agent || "main")) || null,
        box: flame.totalsOf(made.flame, made.overview, state.measure || "time") },
    { view: "agents", agent: null, part: "", step: 0, measure: "time", only: "", at: 0, ...state });
    return { made, ask };
}

test("the flame box of an agent that started others shows its own numbers, and its share says what it holds", () => {
    const { ask } = changed({ parent: true });
    for (const measure of ["time", "tokens"]) {
        const box = numbers(ask({ view: "flame", part: "agent-1", measure }));
        const [worked, calls, failed, tokens] = numbers(ask({ agent: "agent-1" }));
        assert.strictEqual(box[0], measure === "time" ? worked : tokens.replace("new ", ""));
        assert.match(box[1], /% of all (work|tokens), with the agents it started$/);
        assert.deepStrictEqual(box.slice(2), [calls, failed]);
    }
    assert.match(numbers(changed({}).ask({ view: "flame", part: "agent-1" }))[1], /% of all work$/);
});

test("`failed` is failed tool calls in every view, and API errors are named on their own", () => {
    const call = (n) => ({ n, tool: "Read", start: 1000 * n });
    const api = (n) => ({ n, tool: null, start: 1000 * n });
    const { made, ask } = changed({ errors: { "agent-1": [call(2), api(3)], "agent-2": [api(2)] } });
    const failed = made.overview.agents.reduce((n, a) => n + a.errors.filter((e) => e.tool !== null).length, 0);
    const list = ask({});
    assert.ok(numbers(list).includes(`${failed} failed`), numbers(list).join());
    assert.ok(numbers(list).includes("2 API errors"), numbers(list).join());
    const row = (id) => list.rows.find((r) => r.key === id);
    assert.match(row("agent-1").end, /, 1 API error, 1 failed$/);
    assert.match(row("agent-2").end, /, 1 API error$/);
    assert.strictEqual(row("agent-2").tone, "bad");
    for (const [id, calls] of [["agent-1", 1], ["agent-2", 0]]) {
        for (const state of [{ agent: id }, { view: "flame", part: id }, { agent: id, part: "Errors" }]) {
            const said = numbers(ask(state));
            assert.ok(said.some((s) => s.startsWith(`${calls} failed`)), said.join());
            assert.ok(said.includes("1 API error"), said.join());
        }
        const box = ask({ view: "flame" }).rows.find((r) => r.key === id);
        assert.strictEqual(box.tone, "bad");
    }
    assert.strictEqual(ask({ agent: "agent-2" }).rows.find((r) => r.key === "Errors").end, "1 API error");
    const trace = made.traces.find((t) => t.agent === "main");
    Object.assign(trace.steps[0], { type: "error", outcome: null });
    const bad = trace.steps.filter((s) => s.outcome === "failed").length;
    assert.ok(ask({ view: "steps", agent: "main" }).sub.includes(`${bad ? `${bad} failed` : "none"}`));
    assert.match(ask({ view: "steps", agent: "main" }).sub, /, 1 API error\.$/);
    const flame = require("../dist/chip/flame.js").totalsOf(made.flame, made.overview, "time");
    assert.deepStrictEqual([flame.failed, flame.apiErrors], [failed, 2]);
});

test("a flame row whose time holds the agents it started says so, and its bar stays that time", () => {
    const flameApi = require("../dist/chip/flame.js");
    const { overview, flame } = require("./fixtures/flame-60.json").snapshot;
    const root = flameApi.totalsOf(flame, overview, "time");
    const state = { view: "flame", agent: null, part: "", step: 0, measure: "time", only: "", at: 0 };
    const rowsOf = (part) => require("../dist/chip/words.js").detailsOf({ flame, overview, box: root, trace: null }, { ...state, part }).rows;
    const rows = rowsOf("");
    const group = rows.find((r) => r.key === "group:agent-3");
    const box = root.children.find((c) => c.key === "group:agent-3");
    assert.strictEqual(group.text, "with the agents they started");
    assert.ok(group.isWhole);
    assert.strictEqual(group.bar, box.value / root.value);
    assert.strictEqual(rows.find((r) => r.label === "main").text, "");
    assert.strictEqual(rowsOf("group:agent-3").find((r) => r.key === "agent-10").text, "with the agents it started");
});
