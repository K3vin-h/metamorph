"use strict";
// The samples of _overviewSamples.js are valid, and the checker refuses broken ones.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { checkOverview, RULES } = require("./_overviewCheck.js");
const samples = require("./_overviewSamples.js");

const { SAMPLES } = samples;
const objects = (v) => v && typeof v === "object" ? [v, ...Object.values(v).flatMap(objects)] : [];

test("the checker's further rules hold for the sample file too", () => {
    checkOverview(require(path.join(__dirname, "fixtures", "overview.json")));
});

for (const { name, make } of SAMPLES)
    test(`${name}: valid, fresh on each call, the same after JSON`, () => {
        const a = make();
        const b = make();
        checkOverview(a);
        assert.strictEqual(samples[name], make);
        assert.deepStrictEqual(a, b);
        const seen = new Set(objects(a));
        assert.strictEqual(seen.size, objects(a).length, "an object is used twice");
        assert.ok(objects(b).every((x) => !seen.has(x)), "an object is shared between calls");
        assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), a);
    });

test("the samples are as nasty as their names say", () => {
    const { agents } = samples.sixtyAgents();
    assert.strictEqual(agents.length, 60);
    assert.strictEqual(new Set(agents.map((a) => a.status)).size, 4);
    assert.strictEqual(samples.onlyMain().agents.length, 1);
    assert.strictEqual(Math.max(...samples.threeLevels().agents.map((a) => a.depth)), 3);
    const closed = samples.closedRows().agents.map((a) => a.access);
    assert.ok(closed.includes("excluded") && closed.includes("denied"));
    assert.ok(samples.allFailing().agents.every((a) => a.errors.length && a.checks.every((c) => c.ok === false)));
    assert.ok(samples.noChecks().agents.every((a) => !a.checks.length));
    assert.strictEqual(samples.thousandFiles().agents[1].files.length, 1000);
    assert.strictEqual(samples.hugeNumbers().agents[0].tools[0].calls, 1000000);
    const text = samples.hostileStrings().notices.join("");
    for (const code of [0x1b, 0x9b, 0x00, 0x202e, 0xd83d, 0x1f468])
        assert.ok(text.includes(String.fromCodePoint(code)), code.toString(16));
});

// [kind of mistake, sample to break, the break, what the checker says]
const BROKEN = [
    ["an extra key", "onlyMain", (o) => { o.agents[0].file = "/x"; }, /keys/],
    ["a missing key", "onlyMain", (o) => { delete o.agents[0].report; }, /keys/],
    ["a wrong type", "onlyMain", (o) => { o.agents[0].steps = "12"; }, /steps: "12"/],
    ["a value outside the list", "onlyMain", (o) => { o.agents[0].status = "done"; }, /status: "done"/],
    ["a time without milliseconds", "onlyMain", (o) => { o.timeline.start = "2026-01-05T09:00:00Z"; }, /timeline\.start/],
    ["main not first", "threeLevels", (o) => { o.agents.reverse(); }, /strictly deep-equal/],
    ["two agents with one ID", "closedRows", (o) => { o.agents.push({ ...o.agents[1] }); }, /not unique/],
    ["a parent loop", "threeLevels", (o) => { o.agents[1].parentId = "a3"; }, /parent loop/],
    ["a wrong depth", "threeLevels", (o) => { o.agents[2].depth = 1; }, /a2/],
    ["siblings out of order", "closedRows", (o) => { o.agents.splice(1, 2, o.agents[2], o.agents[1]); }, /siblings under main/],
    ["a running agent that ended", "sixtyAgents",
        (o) => { o.agents.find((a) => a.status === "running" && a.id !== "main").durationMs = 1; }, /is running/],
    ["session.running unlike main", "onlyMain", (o) => { o.session.running = true; }, /session\.running/],
    ["a short longestPath", "threeLevels", (o) => { o.timeline.longestPath.pop(); }, /ended last/],
    ["an open agent without a status", "onlyMain", (o) => { o.agents[0].status = null; }, /without status/],
    ["an unknown type while excluded", "closedRows", (o) => { o.agents[1].type = null; }, /while excluded/],
    ["text in a closed row", "closedRows",
        (o) => { o.agents.find((a) => a.access === "denied").description = "secret"; }, /closed row/],
    ["a child of an excluded agent that is not excluded", "closedRows",
        (o) => { o.agents.find((a) => a.id === "x-child").access = "denied"; }, /started by an excluded agent/],
    ["fewer errors than failed calls", "allFailing", (o) => { o.agents[0].errors.pop(); }, /too few errors/],
    ["a claim on a closed agent", "closedRows",
        (o) => { o.claims.push({ agentId: "n-main", kind: "test", verdict: "not found", stepNs: [] }); }, /no open agent/],
    ["a conflict of one agent", "allFailing", (o) => { o.conflicts[0].agents.splice(1); }, /conflict src/],
    ["a duration without an end", "everythingUnknown", (o) => { o.agents[0].durationMs = 5; }, /durationMs/],
    ["a step past the last one", "allFailing", (o) => { o.agents[0].errors[0].n = 12; }, /step 12 of 12/],
    ["steps for a claim not found", "noChecks", (o) => { o.claims[0].stepNs = [1]; }, /not found/],
    ["a missing span", "onlyMain", (o) => { o.timeline.spans = []; }, /spans/],
    ["a wrong timeline end", "onlyMain", (o) => { o.timeline.end = null; }, /timeline\.end/],
    ["a parent that is not there", "threeLevels", (o) => { o.agents[1].parentId = "gone"; }, /no agent gone/],
    ["unknown parents out of ID order", "everythingUnknown",
        (o) => { o.agents.push(...o.agents.splice(o.agents.findIndex((a) => a.id === "Z-lost"), 1)); }, /order of agents/],
    ["an unknown parent called logged", "everythingUnknown",
        (o) => { o.agents.find((a) => a.id === "Z-lost").linkLabel = "logged"; }, /Z-lost/],
    ["a space in an ID", "threeLevels", (o) => { o.agents.find((a) => a.id === "d1shut").id = "d1 shut"; }, /agent ID/],
    ["a type on main", "onlyMain", (o) => { o.agents[0].type = "Explore"; }, /main has no meta/],
    ["more calls than steps", "onlyMain", (o) => { o.agents[0].tools[0].calls = 11; }, /13 calls in 12 steps/],
    ["a parent without an Agent call", "threeLevels",
        (o) => { const a = o.agents.find((x) => x.id === "a1"); a.tools = a.tools.filter((t) => t.name !== "Agent"); },
        /a1: a parent without/],
    ["an edit without a tool that edits", "onlyMain",
        (o) => { o.agents[0].tools = [{ name: "Read", calls: 1, errors: 0, denials: 0 }]; }, /edit without a tool/],
    ["a logged edit by the shell alone", "onlyMain",
        (o) => { o.agents[0].tools = [{ name: "Bash", calls: 1, errors: 0, denials: 0 }]; }, /logged edit/],
    ["a skill listed twice", "onlyMain", (o) => { o.agents[0].skills = ["a", "a"]; }, /a skill twice/],
];

// The shape check catches an extra key first, so this rule is tried alone.
test("the checker refuses a file key", () => {
    const overview = samples.onlyMain();
    overview.agents[0].file = "/x";
    assert.throws(() => RULES.noFileKey(overview), { code: "ERR_ASSERTION", message: /a file key/ });
});

for (const [kind, name, spoil, says] of BROKEN)
    test(`the checker refuses ${kind}`, () => {
        const overview = samples[name]();
        spoil(overview);
        assert.throws(() => checkOverview(overview), { code: "ERR_ASSERTION", message: says });
    });
