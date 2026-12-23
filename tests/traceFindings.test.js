"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { mkTemp, rmTemp } = require("./_setup.js");
const f = require("./_traceFixture.js");
const { buildTrace } = require("../dist/trace/trace.js");
const { buildFindings } = require("../dist/trace/findings.js");
const { presentName, presentTitle } = require("../dist/trace/privacy.js");
const { canonicalizer } = require("../dist/trace/skills.js");
const { buildSteps } = require("../dist/trace/steps.js");
const { createClassifier } = require("../dist/trace/classify.js");
const { loadHistory } = require("../dist/trace/history.js");
const { updateCache } = require("../dist/capture/incrementalCache.js");

const part = (kind, size, title = kind, id = "e.0") => ({ kind, size, title, id });
const defs = (size) => part("tools", size, "2 tool definitions", "shape-x.tools");
const list = (size) => part("skills", size, "Skill list");
const rest = (size) => part("conversation", size);
const tool = (name, chars) => ({ name, description: "x".repeat(chars - JSON.stringify({ name, description: "" }).length) });
const addedDefinition = (name, extra = {}) => ({ type: "tool_addition",
    tool: { type: "tool_definition", definition: { name, input_schema: { type: "object" }, ...extra } } });
const addedReference = (name) => ({ type: "tool_addition", tool: { type: "tool_reference", name } });
const checkpoint = (parts, extra = {}) => ({ row: 100, unknown: false, parts, tools: [], added: [], ...extra });
const numbered = (steps) => steps.map((s, n) => ({ n, row: n, linkTo: null, ...s }));
const run = (input) => buildFindings({ steps: [], requests: 10, last: checkpoint([rest(100)]), before: [], listings: [],
    own: new Set(["own"]), history: null, ...input, ...(input.steps ? { steps: numbered(input.steps) } : {}) });
const card = (result, id) => result.findings.find((c) => c.id === id);

const call = (name, extra) => ({ type: "tool", tool: name, ...extra });
const error = (name, linkTo) => ({ type: "error", tool: name, linkTo });
const denial = (name, kind, linkTo) => ({ type: "denial", tool: name, denialKind: kind, linkTo });

test("denied: the same kind and tool twice, not once, and never automode-unavailable", () => {
    const steps = [call("Bash"), denial("Bash", "user-rejected", 0), call("Bash"), denial("Bash", "user-rejected", 2),
        call("Read"), denial("Read", "user-rejected", 4), call("Edit"), denial("Edit", "automode-unavailable", 6),
        call("Edit"), denial("Edit", "automode-unavailable", 8), denial("Bash", "hook", 0)];
    const cards = run({ steps }).findings;
    assert.equal(cards.length, 1);
    assert.deepEqual([cards[0].id, cards[0].label, cards[0].steps, cards[0].items, cards[0].more],
        ["denied", "logged", [1, 3], [], 0]);
    assert.match(cards[0].fact, /Bash .*2 times.*user-rejected/);
    assert.equal(cards[0].title, "One tool was denied more than once");
    assert.equal(cards[0].advice, "Open the steps to see what was blocked, then tell the agent what to do instead. "
        + "The block may be right: repeated denials alone are no reason to allow it.");
});

test("denied: two result rows of one call are one denial", () => {
    const one = [call("Bash"), denial("Bash", "user-rejected", 0), denial("Bash", "user-rejected", 0)];
    assert.equal(card(run({ steps: one }), "denied"), undefined);
    const two = card(run({ steps: [...one, call("Bash"), denial("Bash", "user-rejected", 3)] }), "denied");
    assert.match(two.fact, /2 times/);
    assert.deepEqual(two.steps, [1, 2, 4]);
});

test("denied: a kind that does not look like one is not shown, but still groups", () => {
    for (const kind of ["/home/u/secret/file.txt", "Blocked because the user keeps plans here", "a".repeat(41), "x_y"]) {
        const steps = [denial("Bash", kind, 0), denial("Bash", kind, 1), denial("Bash", "other prose here", 2)];
        const cards = run({ steps }).findings;
        assert.equal(cards.length, 1, kind);
        assert.equal(cards[0].fact, "Bash was denied 2 times (unfamiliar reason).");
    }
});

test("failing: five failed calls of one tool, not four; denials, API errors and unlinked results do not count", () => {
    const fails = (n) => Array.from({ length: n }, (_, i) => [call("Bash"), error("Bash", i * 2)]).flat();
    const noise = [{ type: "error" }, { type: "error", unlinked: true }, call("Bash"), denial("Bash", "x", 0)];
    assert.equal(card(run({ steps: [...fails(4), ...noise] }), "failing"), undefined);
    const five = card(run({ steps: [...fails(5), call("Bash"), call("Bash")] }), "failing");
    assert.equal(five.fact, "Bash: 5 of 7 calls failed.");
    assert.deepEqual([five.label, five.steps], ["logged", [1, 3, 5, 7, 9]]);
});

test("summary: one card with the three largest blocks before the largest summary", () => {
    const before = [checkpoint([rest(100)]), checkpoint([part("results", 600), part("files", 250), rest(100),
        part("system", 50)])];
    const found = card(run({ steps: [{ type: "summary" }, call("Read"), { type: "summary" }], before }), "summary");
    assert.deepEqual([found.label, found.steps], ["inferred", [0, 2]]);
    assert.match(found.fact, /summarized 2 times/);
    assert.deepEqual(found.items, [{ name: "Tool results", chars: 600, note: "60% of the context" },
        { name: "Files", chars: 250, note: "25% of the context" },
        { name: "Conversation", chars: 100, note: "10% of the context" }]);
    const unknown = card(run({ steps: [{ type: "summary" }], before: [checkpoint([rest(1)], { unknown: true })] }),
        "summary");
    assert.match(unknown.fact, /of the known text/);
    assert.equal(unknown.items[0].note, "100% of the known text");
    const none = card(run({ steps: [{ type: "summary" }] }), "summary");
    assert.deepEqual([none.items, none.more, none.steps], [[], 0, [0]]);
    assert.match(none.fact, /summarized once/);
});

const toolsInput = (unusedChars, extra = {}) => ({ steps: [call("Read")],
    last: checkpoint([defs(1000), rest(9000)], { tools: [tool("Read", 100), tool("WebFetch", unusedChars)] }), ...extra });

test("tools: unused definitions at 20% and ten requests, silent just below either", () => {
    const found = card(run(toolsInput(2000)), "tools");
    assert.deepEqual([found.label, found.steps, found.items, found.more], ["inferred", [],
        [{ name: "WebFetch", chars: 2000, note: null }], 0]);
    assert.match(found.fact, /1 tool was not called by the main agent.*20% of the context/);
    assert.match(found.advice, /permissions\.deny/);
    assert.doesNotMatch(found.advice, /new session/);
    assert.match(found.advice, /\/context/);
    // 19.9% rounds to 20 but is below it.
    assert.equal(card(run(toolsInput(1990)), "tools"), undefined);
    assert.equal(card(run(toolsInput(2000, { requests: 9 })), "tools"), undefined);
    for (const failed of [error("WebFetch", 0), denial("WebFetch", "x", 0)])
        assert.equal(card(run(toolsInput(2000, { steps: [call("WebFetch"), failed] })), "tools"), undefined);
});

test("tools: an unused MCP server is one item, a used server keeps its unused tools apart", () => {
    const tools = [tool("mcp__off__a", 1000), tool("mcp__off__b", 1000), tool("mcp__on__c", 500),
        tool("mcp__on__d", 500)];
    // One defined and also referenced is one tool; malformed blocks count for nothing.
    const added = [addedDefinition("mcp__off__e"), addedReference("mcp__off__e"), { type: "tool_addition" },
        { type: "tool_addition", tool: null }, { type: "tool_addition", tool: { definition: 7 } },
        { type: "tool_addition", tool: { name: 5 } }, { type: "tool_addition", name: "mcp__off__f" }];
    const found = card(run({ steps: [call("mcp__on__c")], last: checkpoint([defs(3000)], { tools, added }) }), "tools");
    assert.deepEqual(found.items.map((i) => i.name), ["mcp: off", "mcp__on__d"]);
    assert.equal(found.items[0].chars, 2000 + JSON.stringify(added[0]).length + JSON.stringify(added[1]).length);
    assert.match(found.fact, /^4 tools were/);
});

const skillNames = (n) => Array.from({ length: n }, (_, i) => `kit:s${i}`);
const listingOf = (names, index = 0) => ({ index, names,
    content: names.map((n, i) => `- ${n}: ${"d".repeat(i)}`).join("\n") });
const skillInput = (names, size, extra = {}) => ({ listings: [listingOf(names)],
    last: checkpoint([list(size), rest(10000 - size)]), ...extra });

test("skills: list at 15% with 20 unused, silent just below either", () => {
    const found = card(run(skillInput(skillNames(20), 1500)), "skills");
    assert.equal(found.title, "Skill list is large and mostly unused");
    assert.equal(found.fact, "20 of 20 listed skills were not used. The list is 15% of the context.");
    assert.deepEqual([found.label, found.steps, found.items.length, found.more], ["inferred", [], 10, 10]);
    assert.deepEqual(found.items[0], { name: "kit:s19", chars: "- kit:s19: ".length + 19, note: null });
    for (const word of ["skillOverrides", "claude plugin disable", "--scope local", "marketplace plugin skills", "/context",
        "/skill-doctor", "not called by the main agent"])
        assert.ok(found.advice.includes(word), word);
    assert.doesNotMatch(found.advice, /delete|useless|new session/i);
    assert.equal(card(run(skillInput(skillNames(20), 1499)), "skills"), undefined);
    // Used by a call, a command (folder name) or a tag.
    for (const step of [{ type: "skill", skill: "kit:s0", tool: "Skill" }, { type: "skill", skill: "s0" },
        { type: "reply", skillTag: "s0" }])
        assert.equal(card(run(skillInput(skillNames(20), 1500, { steps: [step] })), "skills"), undefined);
});

test("skills: measured where the list is largest, with the names listed by then", () => {
    const before = [checkpoint([list(3000), rest(7000)], { row: 5 })];
    const found = card(run({ listings: [listingOf(skillNames(20)), listingOf(["late"], 50)], before,
        last: checkpoint([list(10), rest(90)]) }), "skills");
    assert.match(found.fact, /^20 of 20 .* 30% of/);
});

test("skills: only lists still in the measured context are counted, or all when none can be matched", () => {
    const [old, now] = [listingOf(skillNames(20)), listingOf(["late"], 50)];
    const input = (text) => ({ listings: [old, now], last: checkpoint([{ ...list(2000), text }, rest(100)]) });
    assert.equal(card(run(input(`${now.content}\n`)), "skills"), undefined);
    assert.match(card(run(input(old.content)), "skills").fact, /^20 of 20 /);
    assert.match(card(run(input("something else")), "skills").fact, /^21 of 21 /);
});

test("skills: of two equally large lists, the one in the fuller context is measured", () => {
    const before = [checkpoint([list(2000), rest(1000)], { row: 5 }), checkpoint([list(2000), rest(8000)], { row: 6 })];
    for (const [first, last] of [[before[0], before[1]], [before[1], before[0]]]) {
        const found = card(run({ listings: [listingOf(skillNames(20))], before: [first], last }), "skills");
        assert.match(found.fact, /20% of the context/);
    }
});

test("tools and skills facts say when some of the context is unknown", () => {
    const tools = toolsInput(2000);
    assert.match(card(run({ ...tools, last: { ...tools.last, unknown: true } }), "tools").fact, /of the known text\.$/);
    const skills = skillInput(skillNames(20), 1500);
    assert.match(card(run({ ...skills, last: { ...skills.last, unknown: true } }), "skills").fact, /of the known text\.$/);
});

test("order: denied, failing, summary, tools, skills, then most steps first", () => {
    const twice = (name) => [denial(name, "k", 0), denial(name, "k", 1)];
    const steps = [{ type: "summary" }, ...Array.from({ length: 25 }, (_, i) => [call("Bash"), error("Bash", i * 2 + 1)])
        .flat(), ...twice("A"), ...twice("B"), denial("B", "k", 2)];
    const last = checkpoint([defs(5000), list(2000), rest(1000)], { tools: [tool("X", 4000)] });
    const result = run({ steps, last, listings: [listingOf(skillNames(20))] });
    assert.deepEqual(result.findings.map((c) => c.id), ["denied", "denied", "failing", "summary", "tools", "skills"]);
    assert.match(result.findings[0].fact, /^B /);
    assert.equal(result.findings[2].steps.length, 20);
});

test("overhead: what is always loaded at the last request", () => {
    const parts = [part("system", 100, "System prompt", "shape-x.system"), defs(200), part("tools", 50, "Tool added"),
        part("tools", 70, "Deferred tools"), list(100), part("skills", 80, "Skill · a"), part("instructions", 100),
        part("memory", 100), part("system", 90, "System note"), rest(110)];
    const { overhead } = run({ last: checkpoint(parts) });
    assert.deepEqual([overhead.label, overhead.complete], ["inferred", true]);
    assert.deepEqual(overhead.items.map((i) => [i.kind, i.name, i.chars, i.percent]), [
        ["tools", "Tool definitions", 250, 25], ["skills", "Skill list", 100, 10],
        ["instructions", "Instructions", 100, 10], ["memory", "Memory", 100, 10],
        ["system", "System prompt", 100, 10]]);
    assert.equal(run({ last: checkpoint(parts, { unknown: true }) }).overhead.complete, false);
});

test("notChecked: no requests, missing shape, and history only when it would matter", () => {
    assert.deepEqual(run({ last: null, requests: 0 }),
        { overhead: null, findings: [], notChecked: ["Context size, tools and skills: this session has no request records."] });
    assert.deepEqual(run({ last: checkpoint([rest(1)], { tools: null, unknown: true }) }).notChecked,
        ["Tools: the definitions sent are not in the log."]);
    assert.deepEqual(run({ last: null, requests: 0, recorded: 3 }).notChecked,
        ["Context size, tools and skills: no request could be matched to the main conversation."]);
    assert.deepEqual(run({ capped: 20 }).notChecked, ["Earlier summaries: only the latest 20 were measured."]);
    const history = "Other sessions: no saved history of them could be read.";
    assert.deepEqual(run(toolsInput(2000)).notChecked, [history]);
    assert.deepEqual(run(skillInput(skillNames(20), 1500)).notChecked, [history]);
    // A history that only holds the viewed session says nothing about other sessions.
    const own = { skills: new Map(), tools: new Map(), ids: new Set(["own"]) };
    assert.deepEqual(run(toolsInput(2000, { history: own })).notChecked, [history]);
});

test("history: noted, own session not counted, plugin skill by suffix, used elsewhere sorts last", () => {
    const history = { ids: new Set(["own", "a", "b"]), skills: new Map([["s19", new Set(["a"])],
        ["kit:s19", new Set(["a", "b"])], ["kit:s18", new Set(["own"])]]),
        tools: new Map([["mcp__db__q", new Set(["a", "own"])], ["WebFetch", new Set(["own"])]]) };
    const skills = card(run(skillInput(skillNames(20), 1500, { history })), "skills");
    assert.equal(skills.items[0].name, "kit:s18");
    assert.equal(skills.items[0].note, null);
    assert.equal(skills.items.find((i) => i.name === "kit:s19"), undefined);
    const tools = card(run(toolsInput(2000, { history, last: checkpoint([defs(9000)],
        { tools: [tool("WebFetch", 100), tool("mcp__db__z", 5000)] }) })), "tools");
    assert.deepEqual(tools.items.map((i) => [i.name, i.note]),
        [["WebFetch", null], ["mcp: db", "used in 1 other saved session"]]);
    const all = card(run(skillInput(["kit:s19", ...skillNames(19)], 1500, { history })), "skills");
    assert.equal(all.more, 10);
});

test("secrets in tool, server, skill and denial names are scrubbed", () => {
    const secret = "sk-ant-api03-AbCdEf0123456789AbCdEf0123456789";
    const steps = [denial(secret, `password=${secret}`, 0), denial(secret, `password=${secret}`, 1)];
    const result = run({ steps, listings: [listingOf([...skillNames(19), `kit:${secret}`])],
        last: checkpoint([defs(5000), list(2000)], { tools: [tool(`mcp__${secret}__a`, 1000), tool(secret, 1000),
            tool(`mcp__x__token=${secret}`, 1000)] }) });
    assert.equal(result.findings.length, 3);
    assert.ok(!JSON.stringify(result).includes(secret.slice(10)));
    assert.ok(!JSON.stringify(result).includes("undefined"));
    // Scrubbing can swallow the "__" the server name is cut at.
    const swallowed = card(run({ last: checkpoint([defs(5000)], { tools: [tool("mcp__password=hunter2abc__a", 2000)] }) }),
        "tools");
    assert.match(swallowed.items[0].name, /^mcp: /);
    assert.doesNotMatch(swallowed.items[0].name, /undefined|hunter2/);
});

test("__proto__ and constructor are ordinary tool, skill and session names", () => {
    const names = ["__proto__", "constructor", ...skillNames(18)];
    const history = { ids: new Set(["__proto__"]), skills: new Map([["constructor", new Set(["__proto__"])]]),
        tools: new Map([["__proto__", new Set(["__proto__"])]]) };
    const steps = [denial("constructor", "__proto__", 0), denial("constructor", "__proto__", 1),
        ...Array.from({ length: 5 }, (_, i) => error("valueOf", i))];
    const result = run({ steps, history, listings: [listingOf(names)],
        last: checkpoint([defs(5000), list(2000)], { tools: [tool("__proto__", 3000), tool("toString", 1000)] }) });
    assert.deepEqual(result.findings.map((c) => c.id), ["denied", "failing", "tools", "skills"]);
    assert.equal(card(result, "tools").items.find((i) => i.name === "__proto__").note, "used in 1 other saved session");
    assert.match(card(result, "skills").fact, /^20 of 20/);
});

const HOSTILE = 200000;
// Wide for a loaded two-core machine; quadratic work over this many items takes minutes.
const LIMIT_MS = 30000;
const inTime = (input) => {
    // Numbering the steps is the test's own work.
    const steps = numbered(input.steps ?? []);
    const start = Date.now();
    const result = buildFindings({ requests: 10, before: [], listings: [], own: new Set(["own"]), history: null,
        last: null, ...input, steps });
    assert.ok(Date.now() - start < LIMIT_MS, `took ${Date.now() - start} ms`);
    return result;
};

test("200,000 tool names and steps finish in time", () => {
    const tools = Array.from({ length: HOSTILE }, (_, i) => ({ name: `mcp__s${i % 5000}__t${i}` }));
    const steps = Array.from({ length: HOSTILE }, (_, i) => i % 3 === 0 ? call(`t${i}`)
        : i % 3 === 1 ? error(`t${i - 1}`, i - 1) : denial(`t${i}`, `k${i}`, 0));
    const history = { ids: new Set(["a"]), skills: new Map(),
        tools: new Map(tools.map((t) => [t.name, new Set(["a"])])) };
    const result = inTime({ steps, history, last: checkpoint([defs(9e6)], { tools }) });
    assert.equal(card(result, "tools").items.length, 10);
});

test("200,000 listed skills finish in time", () => {
    const names = Array.from({ length: HOSTILE }, (_, i) => `kit:s${i}`);
    const history = { ids: new Set(["a"]), tools: new Map(), skills: new Map(names.map((n) => [n, new Set(["a"])])) };
    const listings = [{ index: 1, names, content: names.map((n) => `- ${n}: d`).join("\n") }];
    const result = inTime({ history, listings, last: checkpoint([list(5e6)]) });
    assert.equal(card(result, "skills").more, HOSTILE - 10);
});

async function traceOf(rows, options) {
    const root = mkTemp("mm-find-");
    try {
        return await buildTrace(f.writeSession(root, rows), { denyGlobs: [], claudeRoot: root }, options);
    }
    finally {
        rmTemp(root);
    }
}

test("a traced log with 200,000 tool definitions gives its findings in time", async () => {
    const tools = Array.from({ length: HOSTILE }, (_, i) => ({ name: `mcp__s${i % 5000}__t${i}` }));
    const trace = await traceOf(f.heavySession({ tools }));
    const start = Date.now();
    const result = trace.findings();
    assert.ok(Date.now() - start < LIMIT_MS, `took ${Date.now() - start} ms`);
    assert.equal(card(result, "tools").items.length, 10);
});

test("tools added mid-session, by definition and by reference, are part of the unused definitions", async () => {
    const added = f.blob("system", [addedDefinition("LateTool", { description: "z".repeat(3000) }),
        addedReference("NamedTool"), addedReference("LateTool")]);
    const rows = [...f.heavySession(), added.row, f.request("late", [added.hash], { keep: 1 }),
        f.assistant([f.text("ok")], { requestRef: "late" })];
    const found = card((await traceOf(rows)).findings(), "tools");
    assert.ok(found.items.find((i) => i.name === "LateTool").chars > 3000);
    assert.equal(found.items.filter((i) => i.name === "LateTool").length, 1);
    assert.ok(found.items.some((i) => i.name === "NamedTool"));
});

test("a traced session: findings from real rows, computed once", async () => {
    const calls = [0, 1].flatMap((i) => [f.assistant([f.toolUse(`d${i}`, "Bash", { command: "secretcommand" })]),
        f.toolResult(`d${i}`, "no", { isError: true, toolDenialKind: "user-rejected" })]);
    const trace = await traceOf([...f.heavySession(), ...calls, f.summaryBoundary(10, 5)]);
    const result = trace.findings();
    assert.equal(trace.findings(), result);
    assert.deepEqual(result.findings.map((c) => c.id), ["denied", "summary", "tools", "skills"]);
    assert.deepEqual(result.findings[0].steps, [11, 13]);
    assert.deepEqual(card(result, "tools").items.map((i) => i.name), ["WebFetch", "mcp: db", "Read"]);
    assert.equal(card(result, "skills").items[0].chars > 0, true);
    assert.ok(result.overhead.items.some((i) => i.kind === "skills"));
    assert.ok(!JSON.stringify(result).includes("secretcommand"));
    assert.deepEqual(trace.steps.filter((s) => "denialKind" in s), []);
});

test("the viewed session is not another session; unfamiliar rows do not throw", async () => {
    const history = { ids: new Set([f.SESSION_ID]), skills: new Map(),
        tools: new Map([["WebFetch", new Set([f.SESSION_ID])]]) };
    const rows = [...f.heavySession({ tools: [null, 7, { name: 5 }, { name: "WebFetch", d: "x".repeat(3000) }] }),
        { type: "attachment", attachment: { type: "skill_listing", names: [null, 3], content: 9 } },
        { type: "user", toolDenialKind: {}, message: { content: [{ type: "tool_result", tool_use_id: {} }] } }];
    const result = (await traceOf(rows, { history })).findings();
    assert.equal(card(result, "tools").items[0].note, null);
    const bare = (await traceOf([f.prompt("hi"), { type: "api-request", tail: 4 }])).findings();
    assert.deepEqual([bare.overhead, bare.findings.length, bare.notChecked.length], [null, 0, 1]);
});

const TOKENS = [`ghp_${"A".repeat(36)}`, `sk-ant-api03-${"b1".repeat(16)}`, `AKIA${"ABCD".repeat(4)}`];

test("a token after __, _ or : in a tool, server or skill name is scrubbed everywhere a name is shown", async () => {
    for (const token of TOKENS) {
        const names = [`mcp__db__${token}`, `mcp__${token}__query`, `run_${token}`, `kit:x_${token}`, `mcp__${token}_x`];
        const calls = names.flatMap((name, i) => [
            f.assistant([f.toolUse(`a${i}`, name, {})], { attributionSkill: `kit:s__${token}` }),
            f.toolResult(`a${i}`, "no", { isError: true, toolDenialKind: "user-rejected" }),
            f.assistant([f.toolUse(`b${i}`, name, {})]),
            f.toolResult(`b${i}`, "no", { isError: true, toolDenialKind: "user-rejected" })]);
        const trace = await traceOf([...f.heavySession({ tools: names.map((name) => ({ name: `${name}_u` })) }), ...calls,
            f.assistant([f.toolUse("s", "Skill", { skill: `kit:y_${token}` })])]);
        const result = trace.findings();
        assert.equal(card(result, "tools").items.length > 0, true);
        const shown = JSON.stringify([result, trace.summary, trace.steps.map((s) => s.title), trace.step(10).skillTag]);
        assert.equal(trace.step(10).skillTag, "[withheld]", token);
        assert.ok(!shown.includes(token.slice(8)), token);
    }
});

test("a secret split by : or __, or a name of too many pieces, is withheld from every shown name", async () => {
    const split = [`ghp_${"AbCd".repeat(4)}:${"EfGh".repeat(5)}`, "AKIAIOSFODNN__7EXAMPLE",
        `mcp__db__ghp_${"A".repeat(36)}`, "a:".repeat(16) + "z"];
    for (const name of split) {
        const trace = await traceOf([...f.heavySession({ tools: [{ name, d: "x".repeat(3000) }] }),
            f.assistant([f.toolUse("t", name, {})], { attributionSkill: name }),
            f.toolResult("t", "no", { isError: true }),
            f.assistant([f.toolUse("s", "Skill", { skill: name })], { requestRef: "h9" }),
            f.assistant([f.toolUse("u", "Skill", { skill: "plain" })], { attributionSkill: name })]);
        const shown = JSON.stringify([trace.summary.usedSkills, trace.summary.stepSkills, trace.steps,
            trace.step(10), trace.context(trace.steps.length - 1).skills]);
        assert.ok(!shown.includes(name), name);
        assert.ok(shown.includes("[withheld]"), name);
        const unused = await traceOf(f.heavySession({ tools: [{ name, d: "x".repeat(3000) }] }));
        assert.deepEqual(card(unused.findings(), "tools").items.map((i) => i.name.replace(/^mcp: /, "")),
            ["[withheld]"], name);
    }
});

test("a withheld name takes the rest of its title with it", async () => {
    const pass = "Zq8vLw3kTn5r";
    const name = "secret-manager-integration:mysql";
    const trace = await traceOf([f.assistant([f.toolUse("t", name, { command: `run -p${pass} now` })]),
        f.toolResult("t", "no", { isError: true }), f.assistant([f.toolUse("u", "Bash", { command: "ls -la" })])]);
    const titles = trace.steps.map((s) => s.title);
    assert.ok(!titles.join().includes(pass), titles.join());
    assert.deepEqual(titles.slice(0, 2), ["[withheld] · [withheld]", "[withheld] · [withheld]"]);
    assert.match(titles[2], /^Bash · ls -la/);
});

test("a split secret in a name is withheld from error titles and the context panel", async () => {
    const secret = `ghp_${"AbCd".repeat(4)}:${"EfGh".repeat(5)}`;
    const sent = [["t", secret, {}], ["s", "Skill", { skill: secret }]].map(([id, name, input]) =>
        [f.blob("assistant", [f.toolUse(id, name, input)]), f.blob("user", [f.toolResultBlock(id, "no", true)])]).flat();
    const trace = await traceOf([
        f.assistant([f.toolUse("t", secret, {})]), f.toolResult("t", "no", { isError: true }),
        f.assistant([f.toolUse("s", "Skill", { skill: secret })]), f.toolResult("s", "no", { isError: true }),
        ...sent.map((b) => b.row), f.request("q", sent.map((b) => b.hash)),
        f.assistant([f.text("ok")], { requestRef: "q" })]);
    const context = trace.context(trace.steps.length - 1);
    assert.equal(context.parts.length, 4);
    const shown = JSON.stringify([trace.steps, context.parts.map((p) => [p.title, trace.entry(p.id).title])]);
    assert.ok(!shown.includes(secret), shown);
});

test("ordinary names stay readable, and a title is not treated as a name", async () => {
    const names = ["mcp__1password__get_item", "kit:api-key-rotation"];
    const trace = await traceOf([...f.heavySession({ tools: names.map((name) => ({ name, d: "x".repeat(3000) })) }),
        f.prompt(`see ${"a: ".repeat(20)}end`)]);
    assert.deepEqual(card(trace.findings(), "tools").items.map((i) => i.name).sort(),
        ["kit:api-key-rotation", "mcp: 1password"]);
    assert.equal(trace.steps.at(-1).title, `see ${"a: ".repeat(20)}end`);
    for (const name of names)
        assert.equal(presentName(name), name);
});

test("a skill name of more than 8 colons stores no suffixes", () => {
    const listed = (colons) => canonicalizer(new Set([`${"a:".repeat(colons)}x`]))("x");
    assert.equal(listed(8), `${"a:".repeat(8)}x`);
    assert.equal(listed(9), "x");
});

test("names that only look a little like tokens are shown whole", () => {
    for (const name of ["mcp__plugin_context7__complete_authentication", "kit:do_pk_migration_for_the_users_table",
        "mcp__db__npm_config_registry", "find_ghp_docs", "sort_sk-up"])
        assert.equal(presentTitle(name), name);
});

test("more than 20 summaries: the line says only the latest were measured", async () => {
    const rows = (n) => Array.from({ length: n }, (_, i) => {
        const sent = f.blob("user", [f.text(`turn ${i}`)]);
        return [sent.row, f.request(`q${i}`, [sent.hash]), f.assistant([f.text("ok")], { requestRef: `q${i}` }),
            f.summaryBoundary(10, 5)];
    }).flat();
    const line = "Earlier summaries: only the latest 20 were measured.";
    assert.ok(!(await traceOf(rows(20))).findings().notChecked.includes(line));
    assert.ok((await traceOf(rows(21))).findings().notChecked.includes(line));
});

test("only main requests count: before each summary, at the end, and towards ten", async () => {
    const tools = [{ name: "BigTool", description: "x".repeat(5000) }];
    const send = (id, size, extra) => {
        const sent = f.blob("user", [f.text(id.padEnd(size, "."))]);
        return [sent.row, f.request(id, [sent.hash], extra)];
    };
    const main = (id, size) => [...send(id, size), f.assistant([f.text("ok")], { requestRef: id })];
    const rows = [f.shape("shape1", ["sys"], tools), f.shape("side", ["a much longer side system prompt"], tools),
        ...main("first", 100), ...main("before", 700), f.summaryBoundary(10, 5),
        ...Array.from({ length: 7 }, (_, i) => main(`after${i}`, 300 + i)).flat(),
        ...send("side1", 90000, { querySource: "side", shapeHash: "side" }),
        ...send("side2", 90000, { querySource: "side", shapeHash: "side" })];
    const trace = await traceOf(rows);
    const result = trace.findings();
    const summary = card(result, "summary");
    assert.equal(summary.items.find((i) => i.name === "Conversation" || i.name === "Unknown source").chars, 700);
    // Nine main requests of eleven: too few for the tools card.
    assert.equal(card(result, "tools"), undefined);
    assert.equal(result.overhead.items.find((i) => i.kind === "system").chars, 3);
});

function withProfile(content, check) {
    const root = mkTemp("mm-hist-");
    try {
        fs.mkdirSync(path.join(root, "data"));
        const file = path.join(root, "data", "profile.json");
        if (content !== undefined)
            fs.writeFileSync(file, content);
        check(loadHistory(root), file, root);
    }
    finally {
        rmTemp(root);
    }
}

test("loadHistory reads names per session and skips sub- sessions and bad entries", () => {
    // Raw JSON: an object literal would swallow "__proto__".
    withProfile(`{"sessions":{
        "a":{"skillLoads":{"kit:test":2,"__proto__":1},"toolCalls":[{"toolName":"Read"},{"toolName":5},null]},
        "__proto__":{"skillLoads":{},"toolCalls":[{"toolName":"constructor"}]},
        "sub-x":{"skillLoads":{"other":1},"toolCalls":[{"toolName":"Bash"}]},
        "bad":null,"worse":{"skillLoads":[1],"toolCalls":"no"}}}`, (history) => {
        assert.deepEqual([...history.skills.keys()], ["kit:test", "__proto__"]);
        assert.deepEqual([...history.tools.keys()], ["Read", "constructor"]);
        assert.deepEqual([...history.tools.get("constructor")], ["__proto__"]);
        assert.equal(history.sessions, 3);
    });
});

test("loadHistory reads what the capture code really saves", async () => {
    const root = mkTemp("mm-real-");
    try {
        const projects = path.join(root, "projects");
        // Without this the capture code would read the real Cursor and Codex logs.
        fs.writeFileSync(path.join(root, "config.jsonc"), JSON.stringify({ read: { trackCursor: false, trackCodex: false } }));
        f.writeSession(projects, [f.prompt("go"), f.assistant([f.toolUse("a", "WebFetch", { url: "https://example.com" }),
            f.toolUse("b", "Skill", { skill: "kit:test" })]), f.toolResult("a", "x"), f.toolResult("b", "x")]);
        await updateCache(root, root);
        const history = loadHistory(root);
        assert.deepEqual([...history.ids], [f.SESSION_ID]);
        assert.deepEqual([...history.tools.keys()], ["WebFetch", "Skill"]);
        assert.deepEqual([...history.skills.keys()], ["kit:test"]);
    }
    finally {
        rmTemp(root);
    }
});

test("loadHistory gives null and changes nothing when the file is missing, corrupt, odd, large or a link", () => {
    withProfile(undefined, (history, file, root) => {
        assert.equal(history, null);
        assert.deepEqual(fs.readdirSync(path.join(root, "data")), []);
    });
    for (const content of ["{not json", "[]", "null", '{"sessions":[]}', '{"other":1}']) {
        withProfile(content, (history, file, root) => {
            assert.equal(history, null, content);
            assert.equal(fs.readFileSync(file, "utf8"), content);
            assert.deepEqual(fs.readdirSync(path.join(root, "data")), ["profile.json"]);
        });
    }
    withProfile('{"sessions":{}}', (history, file, root) => {
        fs.truncateSync(file, 64 * 1024 * 1024 + 1);
        assert.equal(loadHistory(root), null);
        fs.renameSync(file, `${file}.real`);
        fs.writeFileSync(`${file}.real`, '{"sessions":{}}');
        fs.symlinkSync(`${file}.real`, file);
        assert.equal(loadHistory(root), null);
        fs.rmSync(file);
        fs.mkdirSync(file);
        assert.equal(loadHistory(root), null);
    });
});

// Obviously fake, and built from pieces so no contiguous literal sits in the file.
const SHAPES = [`ghp_${"AbCd".repeat(9)}`, `AKIA${"FAKE".repeat(4)}`, `sk-ant-api03-${"b1".repeat(16)}`,
    `xoxb-${"1".repeat(12)}`, `AIza${"Fake0".repeat(7)}`, `eyJ${"a".repeat(12)}.${"b".repeat(12)}.${"c".repeat(12)}`,
    `github_pat_${"Fa4e".repeat(8)}`];

test("a token shape split anywhere in a name, by __ or :, is withheld", () => {
    for (const token of SHAPES) {
        for (const at of [1, Math.floor(token.length / 2), token.length - 2]) {
            const [a, b] = [token.slice(0, at), token.slice(at)];
            for (const name of [`mcp__db__${a}__${b}__query`, `kit:${a}:${b}:run`, `run_${a}__${b}`])
                assert.equal(presentName(name), "[withheld]", name);
        }
    }
});

test("ordinary names are not withheld for what their pieces spell when joined", () => {
    for (const name of ["mcp__auth__list_all_user_sessions", "mcp__auth0__list_all_user_sessions",
        "mcp__supabase-auth__list_all_user_sessions", "mcp__token__get_balance_for_wallet",
        "mcp__apikey__rotate_all_the_things", "mcp__desk-tools__list_all_the_things"])
        assert.equal(presentName(name), name);
    // One piece, or an unsplit name, is still judged as strictly as before.
    for (const name of ["mcp__x__auth_list_all_user_sessions", "token_get_balance_for_wallet"])
        assert.notEqual(presentName(name), name);
    assert.equal(presentName("kit:password:hunter2abc"), "kit:password:[REDACTED]");
});

test("a split secret in a skill name is withheld from skill part titles and the slash-command step", async () => {
    const name = `AKIA${"FAKE".repeat(2)}__${"FAKE".repeat(2)}`;
    const content = "Do the planned thing carefully, step by step.";
    const body = `Base directory for this skill: /skills/${name}\n\n${content}`;
    const sources = {
        "skill body": [body, f.user([f.text(body)], { isMeta: true })],
        "invoked_skills": [content, f.attachment({ type: "invoked_skills", skills: [{ name, content }] })],
    };
    for (const [source, [text, row]] of Object.entries(sources)) {
        const sent = f.blob("user", [f.text(text)]);
        const trace = await traceOf([row, sent.row, f.request("q", [sent.hash]),
            f.assistant([f.text("ok")], { requestRef: "q" })]);
        const titles = trace.context(trace.steps.length - 1).parts.flatMap((p) => [p.title, trace.entry(p.id).title]);
        assert.deepEqual(titles, ["Skill \u00b7 [withheld]", "Skill \u00b7 [withheld]"], source);
    }
    const typed = (command) => traceOf([f.prompt(`<command-name>/kit:${command}</command-name>`)]);
    assert.equal((await typed(name)).steps[0].title, "[withheld]");
    assert.equal((await typed("planner")).steps[0].title, "kit:planner");
});

test("a skill list that quotes a denied file names no skill in the card or the panel", async () => {
    const names = Array.from({ length: 25 }, (_, i) => `hush:skill${i}`);
    const content = `${names.map((n) => `- ${n}: Does one thing`).join("\n")}\nContents of /work/proj/.env (copied):\nA=1`;
    const sent = f.blob("user", [f.text(content)]);
    const trace = await traceOf([f.attachment({ type: "skill_listing", content, names }),
        f.shape("shape1", ["sys"], []), sent.row, f.request("q", [sent.hash]),
        f.assistant([f.text("ok")], { requestRef: "q" })]);
    assert.equal(card(trace.findings(), "skills"), undefined);
    const shown = JSON.stringify([trace.findings(), trace.context(trace.steps.length - 1).skills, trace.summary]);
    assert.ok(!shown.includes("hush:"), shown.slice(0, 200));
});

test("skills: a call that ended in an error or a denial did not use the skill", () => {
    const skillCall = { type: "skill", skill: "kit:s0", tool: "Skill" };
    for (const failed of [error("Skill", 0), denial("Skill", "x", 0)]) {
        const found = card(run(skillInput(skillNames(20), 1500, { steps: [skillCall, failed] })), "skills");
        assert.match(found.fact, /^20 of 20 /);
    }
    const tagged = [skillCall, error("Skill", 0), { type: "reply", skillTag: "kit:s0" }];
    assert.equal(card(run(skillInput(skillNames(20), 1500, { steps: tagged })), "skills"), undefined);
});

const big = (name, extra) => ({ name, description: "x".repeat(3000), ...extra });
const later = (name) => big(name, { defer_loading: true });
// Ten requests, each carrying the same messages: extra system blocks and tool search results.
async function deferredTrace(tools, blocks = [], results = []) {
    const sent = [["system", blocks], ["user", results]].filter(([, content]) => content.length > 0)
        .map(([role, content]) => f.blob(role, content));
    const rows = [...(results.length ? [f.assistant([f.toolUse("s", "ToolSearch", {})])] : []),
        f.shape("shape1", ["sys"], tools), ...sent.map((b) => b.row)];
    for (let i = 0; i < 10; i++)
        rows.push(f.request(`d${i}`, sent.map((b) => b.hash)), f.assistant([f.text("ok")], { requestRef: `d${i}` }));
    return traceOf(rows);
}
const toolsChars = (result) => result.overhead.items.find((i) => i.kind === "tools")?.chars;

test("tools: a deferred definition counts only once a tool reference loads it", async () => {
    const tools = [big("Plain"), later("Waiting")];
    const unloaded = await deferredTrace(tools);
    assert.deepEqual(card(unloaded.findings(), "tools").items.map((i) => i.name), ["Plain"]);
    assert.equal(toolsChars(unloaded.findings()), JSON.stringify([tools[0]]).length);
    // The panel still shows what was logged.
    const part = unloaded.context(unloaded.steps.length - 1).parts.find((p) => p.title === "2 tool definitions");
    assert.match(unloaded.entry(part.id).text, /Waiting/);

    // By a system reference, sent twice, with the same name defined again mid-session.
    const reference = addedReference("Waiting");
    const trace = await deferredTrace(tools, [reference, reference, addedDefinition("Waiting", later("Waiting"))]);
    const found = card(trace.findings(), "tools").items;
    assert.deepEqual(found.map((i) => i.name).sort(), ["Plain", "Waiting"]);
    const references = 2 * JSON.stringify(reference).length;
    assert.equal(found.find((i) => i.name === "Waiting").chars, JSON.stringify(tools[1]).length + references);
    assert.equal(toolsChars(trace.findings()), JSON.stringify(tools).length + references);

    // By a tool search result.
    const searched = await deferredTrace(tools, [], [f.toolResultBlock("s",
        [{ type: "tool_reference", tool_name: "Waiting" }])]);
    assert.ok(card(searched.findings(), "tools").items.some((i) => i.name === "Waiting"));
});

test("tools: a definition added mid-session as deferred is not loaded either", async () => {
    const trace = await deferredTrace([big("Plain")], [addedDefinition("Late", later("Late"))]);
    assert.deepEqual(card(trace.findings(), "tools").items.map((i) => i.name), ["Plain"]);
    assert.equal(toolsChars(trace.findings()), JSON.stringify([big("Plain")]).length);
});

test("tools: a loaded definition repeated mid-session without the deferred flag counts once", async () => {
    const tools = [big("Plain"), later("Waiting")];
    const reference = addedReference("Waiting");
    const trace = await deferredTrace(tools, [reference, addedDefinition("Waiting", big("Waiting"))]);
    assert.equal(toolsChars(trace.findings()), JSON.stringify(tools).length + JSON.stringify(reference).length);
});

test("a huge name is withheld without being scanned", () => {
    // Long enough to overflow the stack inside one of the token patterns.
    assert.equal(presentName("-----BEGIN PRIVATE KEY-----" + "a".repeat(9e6)), "[withheld]");
    assert.equal(presentName("a".repeat(2001)), "[withheld]");
    assert.notEqual(presentName("a-b ".repeat(500)), "[withheld]");
});

test("step buttons past 20 are counted, not silently dropped", () => {
    const steps = Array.from({ length: 25 }, (_, i) => [call("Bash"), error("Bash", i * 2)]).flat();
    const found = card(run({ steps }), "failing");
    assert.deepEqual([found.steps.length, found.moreSteps], [20, 5]);
});

test("a token that itself holds __ is still withheld", () => {
    for (const token of [`AIza${"A".repeat(15)}__${"B".repeat(18)}`, `glpat-${"a".repeat(9)}__${"b".repeat(9)}`]) {
        assert.equal(presentName(token), "[withheld]", token);
        assert.equal(presentName(`mcp__db__${token}`), "[withheld]", token);
    }
});

test("a traced Skill call that failed or was denied did not use the skill", async () => {
    for (const extra of [{ isError: true }, { isError: true, toolDenialKind: "user-rejected" }]) {
        const trace = await traceOf([...f.heavySession(),
            f.assistant([f.toolUse("s", "Skill", { skill: "kit:skill0" })]), f.toolResult("s", "no", extra)]);
        assert.match(card(trace.findings(), "skills").fact, /^25 of 25 /);
    }
});

test("a split secret is withheld from the title of a body loaded by a Skill call", async () => {
    const name = `kit:AKIA${"FAKE".repeat(2)}:${"FAKE".repeat(2)}`;
    const body = "Base directory for this skill: /skills/plain\n\nDo the planned thing.";
    const sent = f.blob("user", [f.text(body)]);
    const trace = await traceOf([f.assistant([f.toolUse("s", "Skill", { skill: name })]),
        f.toolResult("s", "Launching skill"), f.user([f.text(body)], { isMeta: true, sourceToolUseID: "s" }), sent.row,
        f.request("q", [sent.hash]), f.assistant([f.text("ok")], { requestRef: "q" })]);
    const [part] = trace.context(trace.steps.length - 1).parts;
    assert.deepEqual([part.title, trace.entry(part.id).title], ["Skill \u00b7 [withheld]", "Skill \u00b7 [withheld]"]);
});

// Traces rows with one function replaced by a spy. trace.js takes its imports when it loads, so it and privacy.js
// are loaded again around the spy.
async function spied(module, name, spy, run) {
    const modules = ["privacy", "trace"].map((m) => require.resolve(`../dist/trace/${m}.js`));
    const unload = () => modules.forEach((m) => delete require.cache[m]);
    unload();
    const target = require(`../dist/trace/${module}.js`);
    const real = target[name];
    target[name] = spy(real);
    const root = mkTemp("mm-cost-");
    try {
        const { buildTrace: counted } = require(modules[1]);
        await run((rows) => counted(f.writeSession(root, rows), { denyGlobs: [], claudeRoot: root }));
    }
    finally {
        target[name] = real;
        unload();
        rmTemp(root);
    }
}

test("a long call title is scrubbed a fixed number of times, however many results it has", async () => {
    const command = "a-b ".repeat(1000);
    let scrubbed = 0;
    const spy = (real) => (value) => {
        scrubbed += String(value).includes(command) ? 1 : 0;
        return real(value);
    };
    await spied("sensitive", "scrubStrict", spy, async (open) => {
        // One kind repeated, then a new kind on every result: neither may scan the title once per result.
        for (const kind of [() => undefined, () => "user-rejected", (i) => `kind-${i}`]) {
            scrubbed = 0;
            const trace = await open([f.assistant([f.toolUse("t", "Bash", { command })]), ...Array.from({ length: 100 },
                (_, i) => f.toolResult("t", "no", { isError: true, toolDenialKind: kind(i) }))]);
            assert.ok(scrubbed <= 20, `scrubbed ${scrubbed} times`);
            assert.equal(trace.steps.length, 101);
            assert.ok(trace.steps.slice(1).every((s) => s.title.includes("Bash")));
        }
        // Opening a context: the call's title is in the title of every result part.
        const sent = f.blob("user", Array.from({ length: 100 }, () => f.toolResultBlock("t", "no")));
        const trace = await open([f.assistant([f.toolUse("t", "Bash", { command })]), sent.row,
            f.request("q", [sent.hash]), f.assistant([f.text("ok")], { requestRef: "q" })]);
        scrubbed = 0;
        const { parts } = trace.context(trace.steps.length - 1);
        assert.ok(scrubbed <= 5, `scrubbed ${scrubbed} times`);
        assert.equal(parts.length, 100);
        assert.ok(parts.every((p) => p.title.startsWith("Result: Bash")));
    });
});

test("a notice of many long command names is checked only up to a budget", async () => {
    let checked = 0;
    const spy = (real) => (name) => {
        checked += name.length;
        return real(name);
    };
    const tags = Array.from({ length: 1000 }, (_, i) => `<command-name>${i}-${"a-b ".repeat(480)}</command-name>`);
    await spied("privacy", "presentName", spy, async (open) => {
        const trace = await open([f.user(tags.join(" "), { promptSource: "system" })]);
        assert.ok(checked <= 1e6, `checked ${checked} characters`);
        assert.equal(trace.steps[0].title, "[withheld]");
        checked = 0;
        const next = await open([f.user("<command-name>/kit:plan</command-name>", { promptSource: "typed" })]);
        assert.equal(next.steps[0].title, "kit:plan");
    });
});

test("a split token in a type, a denial kind or an API error is withheld from titles", async () => {
    const token = `AKIA${"FAKE".repeat(2)}__${"FAKE".repeat(2)}`;
    const note = "A long attachment note, more than 24 chars here.";
    const open = async (attachmentType, blockType, denial, apiError, rowType) => {
        const sent = f.blob("user", [f.text(note), { type: blockType }]);
        const trace = await traceOf([f.attachment({ type: attachmentType, content: note }), sent.row,
            f.request("q", [sent.hash]), f.assistant([f.toolUse("t", "Bash", { command: "ls" })], { requestRef: "q" }),
            f.toolResult("t", "no", { isError: true, toolDenialKind: denial }),
            { ...f.assistant([f.text("x")]), isApiErrorMessage: true, apiErrorType: apiError, apiErrorStatus: 429 },
            { type: rowType }]);
        const { parts } = trace.context(0);
        return [trace.steps.map((s) => s.title), parts.flatMap((p) => [p.title, trace.entry(p.id).title]),
            Object.keys(trace.summary.unknownTypes)];
    };
    assert.ok(!JSON.stringify(await open(token, token, token, token, token)).includes("FAKEFAKE"));
    const [steps, parts, unknown] = await open("critical_system_reminder", "document", "user-rejected",
        "rate_limit_error", "some-new-row");
    assert.deepEqual(steps, ["Bash · ls", "user-rejected · Bash · ls", "API error · rate_limit_error · 429"]);
    assert.ok(parts.includes("critical_system_reminder") && parts.includes("document"), parts.join());
    assert.deepEqual(unknown, ["some-new-row"]);
    // Without a separator nothing is split: the title is scrubbed as before and not withheld whole.
    for (const [error, shown] of [["authentication_error", "[REDACTED]"], ["overloaded_error", "overloaded_error"]]) {
        const trace = await traceOf([{ ...f.assistant([f.text("x")]), isApiErrorMessage: true, error }]);
        assert.equal(trace.steps[0].title, `API error \u00b7 ${shown}`);
    }
});

test("command names with attributes or capitals, and every name in a prompt, are checked", async () => {
    const token = `AKIA${"FAKE".repeat(2)}__${"FAKE".repeat(2)}`;
    const trace = await traceOf([
        f.user(`<command-name x="1">/${token}</command-name>`, { promptSource: "system" }),
        f.user(`<COMMAND-NAME>/${token}</COMMAND-NAME>`, { promptSource: "system" }),
        f.prompt(`<command-name>/kit:plan</command-name> <command-name>/${token}</command-name>`)]);
    assert.deepEqual(trace.steps.map((s) => s.title), Array(3).fill("[withheld]"));
});

test("a skill list quoting a denied file in any string of its content names no skill", async () => {
    const quote = "Contents of /work/proj/.env (copied):\nA=1";
    const deep = Array.from({ length: 20000 }).reduce((inner) => `[${inner}]`, JSON.stringify(quote));
    const contents = [[{ type: "x", content: [quote] }], [[[quote]]], [{ type: "text", text: "ok", content: quote }],
        [{ type: "x", body: quote }]].map((content) => JSON.stringify(content));
    for (const [i, content] of [...contents, deep].entries()) {
        // Spliced in as text: Node 18 and 20 cannot stringify the deepest one.
        const row = JSON.stringify(f.attachment({ type: "skill_listing", content: 0, names: ["hush:s0"] }));
        const trace = await traceOf([row.replace('"content":0', () => `"content":${content}`), f.prompt("go")]);
        assert.ok(!JSON.stringify([trace.context(0).skills, trace.summary, trace.findings()]).includes("hush"), `${i}`);
    }
});

test("a withheld shell command lists no paths; a withheld file tool keeps its path", async () => {
    const trace = await traceOf([f.assistant([f.toolUse("b", "Bash", { command: "cat /work/proj/.env /work/proj/hush.txt" })]),
        f.toolResult("b", "no", { isError: true }),
        f.assistant([f.toolUse("r", "Read", { file_path: "/work/proj/.env" })]), f.toolResult("r", "A=1")]);
    assert.deepEqual(trace.steps.map((s) => trace.step(s.n).paths.map((p) => p.path)),
        [[], [], ["/work/proj/.env"]]);
});

test("a split secret in a hook name is withheld from the part title; ordinary hook names stay", async () => {
    const note = "A hook note long enough to be matched here.";
    const titles = async (hookName) => {
        const sent = f.blob("user", [f.text(note)]);
        const trace = await traceOf([f.attachment({ type: "hook_success", hookName, content: note }), sent.row,
            f.request("q", [sent.hash]), f.assistant([f.text("ok")], { requestRef: "q" })]);
        return trace.context(trace.steps.length - 1).parts.flatMap((p) => [p.title, trace.entry(p.id).title]);
    };
    for (const sep of ["__", ":"]) {
        const name = `PreToolUse:mcp__db__AKIA${"FAKE".repeat(2)}${sep}${"FAKE".repeat(2)}`;
        assert.deepEqual(await titles(name), ["[withheld]", "[withheld]"], sep);
    }
    for (const name of ["PreToolUse:Bash", "PreToolUse:mcp__auth__list_all_user_sessions"])
        assert.deepEqual(await titles(name), [name, name]);
});

test("a split secret in a command name is withheld from a notice title", async () => {
    const tag = (name) => `<command-name>/kit:${name}</command-name>`;
    const notice = (value) => [f.user(value, { promptSource: "system" }),
        f.attachment({ type: "queued_command", prompt: value, commandMode: "task-notification" })];
    for (const sep of ["__", ":"]) {
        const name = `AKIA${"FAKE".repeat(2)}${sep}${"FAKE".repeat(2)}`;
        const trace = await traceOf([...notice(tag(name)), ...notice(`ran ${tag(name)}`)]);
        assert.deepEqual(trace.steps.map((s) => [s.type, s.title]), Array(4).fill(["notice", "[withheld]"]), sep);
    }
    const second = await traceOf(notice(`ran ${tag("plan")} ${tag(`AKIA${"FAKE".repeat(2)}__${"FAKE".repeat(2)}`)}`));
    assert.deepEqual(second.steps.map((s) => s.title), ["[withheld]", "[withheld]"]);
    const plain = await traceOf(notice(tag("planner")));
    assert.deepEqual(plain.steps.map((s) => s.title), ["/kit:planner", "/kit:planner"]);
});

test("a skill list of content blocks that quotes a denied file names no skill in the panel", async () => {
    const names = Array.from({ length: 25 }, (_, i) => `hush:skill${i}`);
    const content = `${names.map((n) => `- ${n}: Does one thing`).join("\n")}\nContents of /work/proj/.env (copied):\nA=1`;
    const sent = f.blob("user", [f.text(content)]);
    const trace = await traceOf([f.attachment({ type: "skill_listing", content: [{ type: "text", text: content }], names }),
        f.shape("shape1", ["sys"], []), sent.row, f.request("q", [sent.hash]),
        f.assistant([f.text("ok")], { requestRef: "q" })]);
    const shown = JSON.stringify([trace.findings(), trace.context(trace.steps.length - 1).skills, trace.summary]);
    assert.ok(!shown.includes("hush:"), shown.slice(0, 200));
});

test("a token split with a stray _, or holding __ and also split, is withheld", () => {
    const names = [
        `AKIA${"FAKE".repeat(2)}_:${"FAKE".repeat(2)}`,
        `AKIA${"FAKE".repeat(2)}:_${"FAKE".repeat(2)}`,
        `npm_${"Fa4e".repeat(5)}___${"Fa4e".repeat(4)}`,
        `glpat-${"a".repeat(2)}__${"b".repeat(2)}:${"c".repeat(14)}`,
        `AIza${"A".repeat(15)}__${"B".repeat(18)}__run`,
    ];
    for (const token of names) {
        for (const name of [token, `mcp__db__${token}`, `kit:${token}`])
            assert.equal(presentName(name), "[withheld]", name);
    }
    for (const name of ["mcp__auth__list_all_user_sessions", "mcp__supabase-auth__list_all_user_sessions",
        "mcp__token__get_balance_for_wallet", "mcp__1password__get_item", "kit:api-key-rotation",
        "mcp__db___query_", "kit:run_:all_", "PreToolUse:mcp__auth__list_all_user_sessions", "my_tool_",
        "mcp__sk__search_all_documents", "mcp__pk__get_primary_key_list",
        "PreToolUse:mcp__sk__search_all_documents", "mcp__sk_core__write_file", "mcp__pk_lookup__sessions",
        "mcp__sk-learn__sk_core_", "SessionStart:startup", "SubagentStop:security-reviewer",
        "PreToolUse:mcp__plugin_context-mode_context-mode__ctx_execute", "mcp__hf__searchModelsDatasetsAndSpacesNow",
        "mcp__npm__getPackageDownloadsForTheLastCalendarMonth"])
        assert.equal(presentName(name), name);
});

test("a stray _ beside a token's own _, or a split after sk_live_, is withheld", () => {
    const body = "Fa4eB7".repeat(8);
    const tokens = [["npm_", 36], ["github_pat_", 22], ["hf_", 30], ["whsec_", 24], ["lin_api_", 32], ["sbp_", 32],
        ["rk_live_", 20], ["sk_live_", 24], ["pk_live_", 24]];
    for (const [head, length] of tokens) {
        const rest = body.slice(0, length);
        for (const sep of ["__", ":", "_:", ":_", "___"]) {
            for (const name of [`${head}${sep}${rest}`, `mcp__db__${head.slice(0, -1)}${sep}_${rest}`])
                assert.equal(presentName(name), "[withheld]", name);
        }
    }
});

test("the result parts of one call share one title string", () => {
    const rows = [f.assistant([f.toolUse("t", "Bash", { command: "ls" })])];
    const { steps, calls } = buildSteps(rows);
    const { title } = calls.get("t");
    let read = 0;
    // Strings have no identity to compare, so count how often the call's title is read to build a part title.
    Object.defineProperty(calls.get("t"), "title", { get: () => (read += 1, title) });
    const parts = createClassifier(rows, steps, calls)({ role: "user",
        blocks: Array.from({ length: 100 }, () => f.toolResultBlock("t", "no")) });
    assert.deepEqual([parts.length, parts[99].title, read], [100, "Result: Bash · ls", 1]);
});

test("a part without paths never takes the cached title of one with them", async () => {
    const result = f.toolResultBlock("t", "A=1");
    const odd = { type: "Result: Read · /work/proj/.env", id: "t" };
    for (const blocks of [[result, odd], [odd, result]]) {
        const sent = f.blob("user", blocks);
        const trace = await traceOf([f.assistant([f.toolUse("t", "Read", { file_path: "/work/proj/.env" })]), sent.row,
            f.request("q", [sent.hash]), f.assistant([f.text("ok")], { requestRef: "q" })]);
        const titles = trace.context(1).parts.map((p) => p.title);
        assert.deepEqual(blocks[0] === result ? titles : titles.reverse(),
            ["Result: Read · /work/proj/.env", "Result: Read · [withheld]"]);
    }
});

test("one huge name does not spend the budget for the names after it", async () => {
    const trace = await traceOf([f.assistant([f.toolUse("h", "T".repeat(2e6), {}), f.toolUse("b", "Bash", { command: "ls" })])]);
    assert.equal(trace.steps[1].title, "Bash · ls");
});
