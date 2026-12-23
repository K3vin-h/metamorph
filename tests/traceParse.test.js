"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { mkTemp, rmTemp } = require("./_setup.js");
const f = require("./_traceFixture.js");
const { findSession, TraceError } = require("../dist/trace/findSession.js");
const { readSession } = require("../dist/trace/readSession.js");
const { buildRequests, hashOf, hashMessage } = require("../dist/trace/requests.js");
const { buildSteps } = require("../dist/trace/steps.js");
const { shellFiles } = require("../dist/trace/shellFiles.js");

test("findSession resolves an id or a path and refuses everything else", () => {
    const root = mkTemp("mm-find-");
    try {
        const projects = path.join(root, "projects");
        const file = f.writeSession(projects, [f.prompt("hi")]);
        assert.equal(findSession(f.SESSION_ID.slice(0, 8), projects), file);
        assert.equal(findSession(file, projects), file);
        assert.throws(() => findSession("ffffffff", projects), /No session starts with/);
        assert.throws(() => findSession(undefined, projects), /Usage/);
        const outside = path.join(root, "out.jsonl");
        fs.writeFileSync(outside, "{}\n");
        fs.symlinkSync(outside, path.join(projects, "-work-proj", "link.jsonl"));
        for (const bad of [outside, path.join(projects, "-work-proj", "link.jsonl"), path.join(projects, "-work-proj"),
            `${projects}/../out.jsonl`, path.join(projects, "missing.jsonl")])
            assert.throws(() => findSession(bad, projects), TraceError, bad);
        f.writeSession(projects, [], `${f.SESSION_ID.slice(0, -1)}2`);
        assert.throws(() => findSession(f.SESSION_ID.slice(0, 8), projects), /matches 2 sessions/);
    }
    finally {
        rmTemp(root);
    }
});

test("readSession counts damaged and unknown rows", async () => {
    const root = mkTemp("mm-read-");
    try {
        const file = f.writeSession(root, [f.prompt("hi"), "{half a li", { type: "user" }, { type: "brand-new" }, ""]);
        const { rows, stats } = await readSession(file);
        assert.equal(rows.length, 1);
        assert.equal(stats.skipped, 2);
        assert.deepEqual({ ...stats.unknownTypes }, { "brand-new": 1 });
    }
    finally {
        rmTemp(root);
    }
});

test("requests follow the keep/tail chain (spec example A/B)", () => {
    const [h1, h2, h3] = ["one", "two", "three"].map((t) => f.blob("user", [f.text(t)]));
    const { byId, entries } = buildRequests([h1.row, h2.row, h3.row,
        f.request("A", [h1.hash, h2.hash]), f.request("B", [h3.hash], { keep: 1 })]);
    assert.deepEqual(byId.get("B").expand().hashes, [h1.hash, h3.hash]);
    assert.equal(entries.size, 3);
});

test("requests resolve merged assistant rows and interleaved user runs; gaps stay unknown", () => {
    const calls = [f.toolUse("a", "Read", { file_path: "/x" }), f.toolUse("b", "Read", { file_path: "/y" })];
    const merged = hashMessage("assistant", calls);
    const run = hashMessage("user", [f.toolResultBlock("a", "A"), f.toolResultBlock("b", "B")]);
    const gone = "0".repeat(64);
    const { byId, entries } = buildRequests([
        f.assistant([calls[0]], { id: "m1" }), f.assistant([calls[1]], { id: "m1" }),
        f.toolResult("a", "A"), f.assistant([f.text("between")], { id: "m2" }), f.toolResult("b", "B"),
        f.request("r", [merged, run, gone]), f.request("broken", [run], { keep: 9 }),
    ]);
    assert.equal(entries.get(merged).blocks.length, 2);
    assert.equal(entries.get(run).blocks.length, 2);
    assert.ok(!entries.has(gone));
    const broken = byId.get("broken").expand().hashes;
    assert.equal(broken.length, 10);
    assert.equal(broken.filter((h) => h === null).length, 6);
});

test("shellFiles reads simple commands and refuses the rest", () => {
    assert.deepEqual(shellFiles("cat a.md && head -n 5 b.md | tail -20; sed -n '1,9p' c.js"), ["a.md", "b.md", "c.js"]);
    for (const command of ["cat *.md", "cat $FILE", "cat `which x`", "cat $(ls)", "cat <in",
        "sed -i s/a/b/ c.js", "grep x y", undefined])
        assert.deepEqual(shellFiles(command), [], String(command));
    // "~/" is kept as written: it is a certain name, only the home folder is unknown.
    assert.deepEqual(shellFiles("cat ~/x"), ["~/x"]);
});

test("steps cover every type, a denial is not an error, a missing result stays null", () => {
    const { steps } = buildSteps([
        f.prompt("do it"),
        f.user("task finished", { turnOrigin: { kind: "task-notification" } }),
        f.assistant([f.text("on it"), f.toolUse("t1", "Bash", { command: "false" }),
            f.toolUse("t2", "Skill", { skill: "planner" }), f.toolUse("t3", "Agent", { description: "dig" }),
            f.toolUse("t4", "Bash", { command: "rm x" }), f.toolUse("t5", "Read", { file_path: "/a" })]),
        f.toolResult("t1", "boom", { isError: true }),
        f.toolResult("t4", "no", { isError: true, toolDenialKind: "permission-rule" }),
        f.summaryBoundary(10, 2),
    ]);
    assert.deepEqual(steps.map((s) => s.type),
        ["prompt", "notice", "reply", "tool", "skill", "subagent", "tool", "tool", "error", "denial", "summary"]);
    assert.equal(steps[8].linkTo, 3);
    assert.match(steps[9].title, /^permission-rule · /);
    assert.equal(steps[7].result, null);
    assert.equal(steps[10].title, "Context summarized: 10 to 2 tokens");
});

test("a stored blob counts only when its content hashes to the claimed hash", () => {
    const real = f.blob("user", [f.text("hello")]);
    const forged = "a".repeat(64);
    const { entries } = buildRequests([real.row, { ...real.row, hash: forged }, { ...real.row, hash: "ghp_abc" },
        f.request("r", [real.hash, forged, "ghp_abc"])]);
    assert.deepEqual([...entries.keys()], [real.hash]);
});

test("a blob hashed as stored or as normalized both resolve", () => {
    const cached = [{ type: "text", text: "hi", cache_control: { type: "ephemeral" } }];
    const rows = [f.blob("user", "plain string"), f.blob("user", cached),
        { ...f.blob("user", [f.text("normalized")]), row: { type: "api-request-blob",
            hash: hashMessage("user", [f.text("normalized")]), message: { role: "user", content: "normalized" } } }];
    const { entries } = buildRequests([...rows.map((b) => b.row), f.request("r", rows.map((b) => b.hash))]);
    assert.equal(entries.size, 3);
    assert.ok([...entries.values()].every((e) => Array.isArray(e.blocks) && e.blocks.length === 1));
});

test("a system blob's hash covers its output_config, as in real logs", () => {
    const stored = { role: "system", content: "rules", output_config: { effort: "low" } };
    const listed = { ...stored, content: [f.text("rules")] };
    for (const hash of [hashOf(stored), hashOf(listed)]) {
        const { entries } = buildRequests([{ type: "api-request-blob", hash, message: stored }, f.request("r", [hash])]);
        assert.equal(entries.get(hash)?.role, "system");
    }
});

test("Grep and Glob titles carry the pattern", () => {
    const { steps } = buildSteps([f.assistant([f.toolUse("a", "Grep", { pattern: "needle", path: "src" }),
        f.toolUse("b", "Glob", { pattern: "**/*.js" })])]);
    assert.deepEqual(steps.map((s) => s.title), ["Grep · needle", "Glob · **/*.js"]);
});
