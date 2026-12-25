"use strict";
// Holds tests/fixtures/overview.json to the shared shapes in docs/contracts.md.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { mkTemp, rmTemp } = require("./_setup.js");
const { writeAgentsSession, makeRecent } = require("./_agentsFixture.js");
const fs = require("fs");
const { check, parentsEnd, REF, RULES } = require("./_overviewCheck.js");
const overview = require(path.join(__dirname, "fixtures", "overview.json"));

test("exact keys, types and allowed values", () => RULES.shape(overview));

test("the sample is varied enough to draw every state", () => {
    const all = (key) => new Set(overview.agents.map((a) => a[key]));
    assert.strictEqual(overview.agents.length, 12);
    for (const status of ["running", "finished", "stopped", "unknown"])
        assert.ok(all("status").has(status), status);
    for (const access of ["open", "excluded", "denied"])
        assert.ok(all("access").has(access), access);
    assert.strictEqual(new Set(overview.claims.map((c) => c.verdict)).size, 3);
    assert.strictEqual(new Set(overview.agents.flatMap((a) => a.checks.map((c) => c.ok))).size, 3);
    assert.ok(overview.agents.some((a) => a.errors.length) && overview.conflicts.length && overview.notices.length);
    assert.ok(overview.timeline.longestPath.length);
    assert.ok(overview.agents.some((a) => a.access !== "open" && a.parentId === null));
});

test("main is first, IDs are unique, parents exist and never loop", () => RULES.parents(overview));

test("agents are listed depth first, siblings as they started, unknown parents last by ID", () => RULES.order(overview));

test("the session runs when main does, and what runs has not ended", () => RULES.running(overview));

test("longestPath is a parent chain from main to the open agent that ended last", () => {
    RULES.longestPath(overview);
    assert.strictEqual(overview.timeline.longestPath.length, 3);
});

test("an open agent always has a status and a link label", () => RULES.openRows(overview));

test("while a row is excluded, no open subagent has type or parentId null", () => {
    assert.ok(overview.agents.some((a) => a.access === "excluded"));
    RULES.whileExcluded(overview);
});

test("an excluded or denied row holds nothing else", () => {
    assert.strictEqual(overview.agents.filter((a) => a.access !== "open").length, 2);
    RULES.closedRows(overview);
});

test("errors has an entry for every failed call", () => RULES.errorCount(overview));

test("every reference names an open agent", () => RULES.references(overview));

test("no file key anywhere", () => RULES.noFileKey(overview));

test("the fixture session's agents use the contract's values and order", () => {
    const top = mkTemp("mm-contract-");
    try {
        const { refs, agents } = writeAgentsSession(top);
        assert.deepStrictEqual(refs.map((r) => r.id).sort(), Object.values(agents).map((a) => a.id).sort());
        for (const ref of refs)
            check(ref, REF, ref.id);
        parentsEnd(refs);
        const calls = (id) => fs.readFileSync(Object.values(agents).find((a) => a.id === id).file, "utf8").trim()
            .split("\n").map((line) => JSON.parse(line)).filter((r) => r.type === "assistant")
            .flatMap((r) => r.message.content).filter((c) => c.name === "Agent").map((c) => c.id);
        const walk = (id) => [id, ...calls(id).flatMap((call) =>
            refs.filter((r) => r.parentId === id && r.toolUseId === call).flatMap((r) => walk(r.id)))];
        // Depth first, siblings in the order of the calls that started them; then those without a known parent, by ID.
        const lost = refs.filter((r) => r.id !== "main" && r.parentId === null).map((r) => r.id).sort();
        assert.ok(lost.length);
        assert.deepStrictEqual(refs.map((r) => r.id), ["main", ...lost].flatMap(walk));
        for (const key of ["main", "noMeta"]) {
            const rows = fs.readFileSync(agents[key].file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
            const { model } = rows.filter((r) => r.type === "assistant").at(-1).message;
            assert.ok(model && refs.find((r) => r.id === agents[key].id).model === model, key);
        }
    }
    finally {
        rmTemp(top);
    }
});

test("every fixture log is old, until one is made recent", () => {
    const top = mkTemp("mm-recent-");
    try {
        const { agents } = writeAgentsSession(top);
        const age = (a) => Date.now() - fs.statSync(a.file).mtimeMs;
        const running = 5 * 60 * 1000; // RUNNING_MS
        assert.ok(Object.values(agents).every((a) => age(a) > running));
        makeRecent(agents.noMeta.file);
        assert.deepStrictEqual(Object.keys(agents).filter((k) => age(agents[k]) < running), ["noMeta"]);
    }
    finally {
        rmTemp(top);
    }
});
