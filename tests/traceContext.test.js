"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const { mkTemp, rmTemp } = require("./_setup.js");
const f = require("./_traceFixture.js");
const { buildTrace } = require("../dist/trace/trace.js");

async function traceOf(rows, prepare = () => {}) {
    const root = mkTemp("mm-ctx-");
    try {
        const file = f.writeSession(root, rows);
        prepare(file);
        return await buildTrace(file, { denyGlobs: [], claudeRoot: root });
    }
    finally {
        rmTemp(root);
    }
}
const skill = (context, name) => context.skills.find((s) => s.name === name);
const kinds = (context) => context.parts.map((p) => p.kind);

test("splits a combined block into inferred sources and keeps wrapper tags out of unknown", async () => {
    const trace = await traceOf(f.skillSession());
    const context = trace.context(1);
    assert.deepEqual(kinds(context), ["system", "tools", "instructions", "instructions", "conversation"]);
    const rule = context.parts[3];
    assert.equal(rule.label, "inferred");
    assert.equal(trace.entry(rule.id).text, f.RULE);
    assert.equal(context.parts[1].title, "2 tool definitions");
    assert.equal(trace.entry(context.parts[0].id).text, "You are a coding agent.");
    assert.equal(context.unresolved, 0);
    // Input, cache read and cache creation tokens, summed.
    assert.equal(context.totalTokens, 100);
});

test("basis: before uses the step's request, next skips side requests, and says why when unknown", async () => {
    const trace = await traceOf(f.skillSession());
    assert.equal(trace.context(1).basis, "before");
    assert.equal(trace.context(0).basis, "next");
    // Step 4 is the summary; the title-generation request after it is not the main conversation.
    const summary = trace.context(4);
    assert.equal(summary.basis, "next");
    assert.equal(summary.totalTokens, null);
    assert.ok(!kinds(summary).includes("skills"));
    assert.deepEqual(trace.context(6).reason, "unknown: no later request");
    assert.equal(trace.context(6).basis, "unknown");
    assert.equal(trace.context(99), null);

    const unlinked = await traceOf([f.request("r", []), f.assistant([f.text("hi")])]);
    assert.equal(unlinked.context(0).reason, "unknown: this step isn't linked to a request");
    const bare = await traceOf([f.prompt("hi")]);
    assert.equal(bare.context(0).reason, "unknown: this session has no request records");
});

const marks = (context, name) => {
    const s = skill(context, name);
    return s && [s.available, s.loaded, s.used, s.current];
};
const block = (context, kind) => context.blocks.find((b) => b.kind === kind);
const listing = (...names) => f.attachment({ type: "skill_listing", content: "not parsed: - fake: x", names });
const KINDS = ["instructions", "memory", "hooks", "files", "results", "conversation", "skills", "tools", "system",
    "unknown"];
const bodyOf = (name) => `Base directory for this skill: /skills/${name}\n\nThe ${name} instructions.`;
// One request made of the given blocks, answered by one reply (the only step).
const oneRequest = (content, { shaped = true, extra = [], ...options } = {}) => {
    const sent = f.blob("user", content);
    return [...(shaped ? [f.shape("shape1", ["sys"], [])] : []), sent.row,
        f.request("r", [sent.hash, ...extra], options),
        f.assistant([f.text("ok")], { requestRef: "r", usage: { input_tokens: 1000 } })];
};

test("skill marks: available, loaded and used are independent, before, after and after a summary", async () => {
    const trace = await traceOf(f.skillSession());
    assert.deepEqual(marks(trace.context(1), "planner"), ["yes", "no", false, false]);
    assert.deepEqual(skill(trace.context(1), "kit:test"), { name: "kit:test", nameLabel: "logged", available: "yes",
        loaded: "no", loadedLabel: "logged", used: false, current: false });
    assert.deepEqual(marks(trace.context(2), "planner"), ["yes", "yes", true, true]);
    assert.equal(skill(trace.context(2), "planner").loadedLabel, "logged");
    // Text of unknown source must not hide that the body is gone: the context is still complete.
    assert.ok(kinds(trace.context(5)).includes("unknown"));
    assert.equal(trace.context(5).unresolved, 0);
    assert.deepEqual(marks(trace.context(5), "planner"), ["yes", "no", true, false]);
});

test("a gap or an unlinked step makes loaded unknown, not no", async () => {
    const gap = f.skillSession().map((r) => r.id === "r2" ? { ...r, tail: [r.tail[0], "f".repeat(64)] } : r);
    const context = (await traceOf(gap)).context(2);
    assert.equal(context.unresolved, 1);
    assert.deepEqual([skill(context, "planner").loaded, skill(context, "planner").loadedLabel], ["unknown", "unknown"]);
    const unlinked = await traceOf([listing("a"), f.request("r", []),
        f.assistant([f.text("hi")], { attributionSkill: "a" })]);
    assert.deepEqual(marks(unlinked.context(0), "a"), ["yes", "unknown", true, true]);
});

test("slash commands: the one listed name that ends with the folder, else the folder name as inferred", async () => {
    const run = async (names) => {
        const body = f.blob("user", [f.text(bodyOf("review"))]);
        const rows = [...(names.length ? [listing(...names)] : []), f.shape("shape1", ["sys"], []), body.row,
            f.user([f.text(bodyOf("review"))], { isMeta: true }), f.request("r", [body.hash]),
            f.assistant([f.text("ok")], { requestRef: "r" })];
        return (await traceOf(rows)).context(0).skills;
    };
    const one = await run(["kit:review", "other"]);
    assert.deepEqual(one.map((s) => [s.name, s.nameLabel, s.available, s.loaded, s.loadedLabel]),
        [["kit:review", "logged", "yes", "yes", "logged"], ["other", "logged", "yes", "no", "logged"]]);
    const two = await run(["a:review", "b:review"]);
    assert.deepEqual(two.filter((s) => s.loaded === "yes").map((s) => [s.name, s.nameLabel, s.available]),
        [["review", "inferred", "unknown"]]);
    assert.equal(two.length, 3);
    assert.deepEqual((await run([])).map((s) => [s.name, s.nameLabel, s.available]), [["review", "inferred", "unknown"]]);
});

test("a re-attached skill text is loaded as inferred", async () => {
    const content = "Re-attached instructions of the planner skill, long enough to match.";
    const trace = await traceOf([f.attachment({ type: "invoked_skills", skills: [{ name: "kit:planner", content }] }),
        ...oneRequest([f.text(content)])]);
    assert.deepEqual(trace.context(0).skills, [{ name: "kit:planner", nameLabel: "logged", available: "unknown",
        loaded: "yes", loadedLabel: "inferred", used: false, current: false }]);
});

test("a failed or denied Skill call creates no row, at its own step or later", async () => {
    for (const extra of [{ isError: true }, { isError: true, toolDenialKind: "user-rejected" }]) {
        const trace = await traceOf([f.assistant([f.toolUse("s", "Skill", { skill: "nope" })]),
            f.toolResult("s", "Unknown skill", extra), ...oneRequest([f.text("go")])]);
        for (const n of [0, 1, 2])
            assert.deepEqual(trace.context(n).skills, [], `step ${n}`);
    }
});

test("a tagged call that fails still marks the skill used; a missing shape keeps loaded at no", async () => {
    const sent = f.blob("user", [f.text("go")]);
    const trace = await traceOf([sent.row, f.request("r", [sent.hash], { shapeHash: "nope" }),
        f.assistant([f.toolUse("t", "Bash", { command: "x" })], { requestRef: "r", attributionSkill: "a" }),
        f.toolResult("t", "boom", { isError: true }), listing("late")]);
    assert.deepEqual(marks(trace.context(0), "a"), ["unknown", "no", true, true]);
    // A list logged after the step says nothing about that step.
    assert.equal(skill(trace.context(0), "late"), undefined);
});

test("a shell read is filed as inferred but its size is logged", async () => {
    const call = [f.toolUse("t", "Bash", { command: "cat /a/b.txt" })];
    const sent = f.blob("assistant", call);
    const result = f.blob("user", [f.toolResultBlock("t", "file text")]);
    const context = (await traceOf([f.shape("shape1", [], []), f.assistant(call), f.toolResult("t", "file text"),
        sent.row, result.row, f.request("r", [sent.hash, result.hash]),
        f.assistant([f.text("ok")], { requestRef: "r" })])).context(1);
    assert.equal(context.parts.find((p) => p.kind === "files").label, "inferred");
    assert.equal(block(context, "files").charsLabel, "logged");
});

test("gaps beyond the listed cap are still counted as unresolved", async () => {
    const context = (await traceOf(oneRequest([f.text("go")], { keep: 1500 }))).context(0);
    assert.equal(context.unresolved, 1500);
});

test("placeholders have no size and take no token share", async () => {
    const context = (await traceOf(oneRequest([f.text("a real sentence"), { type: "image", source: {} },
        { type: "thinking", thinking: "" }]))).context(0);
    const placeholders = context.parts.filter((p) => p.placeholder);
    assert.deepEqual(placeholders.map((p) => p.chars), [null, null]);
    assert.equal(context.blocks.reduce((sum, b) => sum + (b.tokens ?? 0), 0), 1000);
    assert.deepEqual([block(context, "conversation").charsLabel, block(context, "conversation").tokens],
        ["unknown", null]);
});

test("token shares follow characters, and all ten blocks are returned", async () => {
    const small = f.blob("user", [f.text("x".repeat(10))]);
    const context = (await traceOf([f.shape("shape1", ["y".repeat(990)], []), small.row,
        f.request("r", [small.hash]),
        f.assistant([f.text("ok")], { requestRef: "r", usage: { input_tokens: 500 } })])).context(0);
    assert.deepEqual(context.parts.map((p) => p.chars), [990, 10]);
    assert.equal(block(context, "system").tokens, 495);
    assert.ok(context.parts.every((p) => !("tokens" in p)));
    assert.deepEqual(context.blocks.map((b) => b.kind), KINDS);
    // What is in the Unknown block is unknown, though its size was measured.
    assert.deepEqual(block(context, "unknown"), { kind: "unknown", count: 1, chars: 10, charsLabel: "unknown",
        tokens: 5, complete: true });
    assert.deepEqual(block(context, "memory"), { kind: "memory", count: 0, chars: 0, charsLabel: "logged", tokens: 0,
        complete: true });
});

test("sizes of tool inputs and definitions come from compact JSON", async () => {
    const tools = [{ name: "Read", input_schema: { type: "object", properties: { a: { type: "string" } } } }];
    const input = { file_path: "/a", limit: 3 };
    const call = f.blob("assistant", [f.toolUse("t", "Read", input)]);
    const trace = await traceOf([f.shape("shape1", [], tools), call.row, f.request("r", [call.hash]),
        f.assistant([f.text("ok")], { requestRef: "r" })]);
    const [definitions, used] = trace.context(0).parts;
    assert.equal(definitions.chars, JSON.stringify(tools).length);
    assert.equal(used.chars, JSON.stringify(input).length);
});

test("unknown content leaves no token shares; the total stays logged", async () => {
    const cases = { "missing shape": [{ shaped: false }, 0], "unresolved entry": [{ extra: ["f".repeat(64)] }, 1],
        "invalid keep": [{ keep: -1 }, null] };
    for (const [what, [options, unresolved]] of Object.entries(cases)) {
        const context = (await traceOf(oneRequest([f.text("go")], options))).context(0);
        assert.equal(context.unresolved, unresolved, what);
        assert.equal(context.totalTokens, 1000, what);
        assert.ok(context.blocks.every((b) => b.tokens === null && b.complete === false), what);
        assert.equal(block(context, "memory").charsLabel, "unknown", what);
    }
});

test("with only side requests, next is unknown and never a side request", async () => {
    const sent = f.blob("user", [f.text("go")]);
    const context = (await traceOf([f.prompt("go"), sent.row,
        f.request("title", [sent.hash], { querySource: "generate_session_title" })])).context(0);
    assert.deepEqual([context.basis, context.reason, context.parts.length, context.unresolved, context.totalTokens],
        ["unknown", "unknown: no later request", 0, null, null]);
    assert.equal(context.blocks.length, 10);
});

test("error and denial steps show the next request", async () => {
    for (const extra of [{ isError: true }, { isError: true, toolDenialKind: "permission-rule" }]) {
        const sent = f.blob("user", [f.text("go")]);
        const trace = await traceOf([sent.row, f.request("r1", [sent.hash]),
            f.assistant([f.toolUse("t", "Bash", { command: "x" })], { requestRef: "r1" }),
            f.toolResult("t", "boom", extra), f.request("r2", [sent.hash]),
            f.assistant([f.text("ok")], { requestRef: "r2" })]);
        assert.ok(["error", "denial"].includes(trace.steps[1].type));
        assert.equal(trace.context(1).basis, "next");
        assert.equal(trace.context(0).basis, "before");
    }
});

test("secrets in a prompt and in tool output never reach step()", async () => {
    const secret = ["sk", "a1B2c3D4".repeat(4)].join("-");
    const trace = await traceOf([f.prompt(`use ${secret}`), f.assistant([f.toolUse("t", "Bash", { command: "env" })]),
        f.toolResult("t", `key: ${secret}`)]);
    for (const n of [0, 1])
        assert.ok(!JSON.stringify(trace.step(n)).includes(secret), `step ${n}`);
    assert.equal(trace.step(0).input.redacted, true);
    assert.equal(trace.step(1).result.redacted, true);
});

test("a step whose type was inferred is labelled", async () => {
    const trace = await traceOf([f.user("no origin field"), f.prompt("typed")]);
    assert.equal(trace.steps[0].label, "inferred");
    assert.equal(trace.step(0).label, "inferred");
    assert.equal(trace.steps[1].label, "logged");
});

test("an API error row's zeroed usage is not the request's token total", async () => {
    const sent = f.blob("user", [f.text("go")]);
    const reply = (usage, extra) => f.assistant([f.text("x")], { requestRef: "r", usage: { input_tokens: usage }, ...extra });
    const trace = await traceOf([sent.row, f.request("r", [sent.hash]), reply(0, { isApiErrorMessage: true }), reply(70)]);
    assert.equal(trace.context(1).totalTokens, 70);
});

test("rows of an unfamiliar shape count as skipped", async () => {
    const trace = await traceOf([f.prompt("go"), f.assistant([{ type: "text", text: 7 }])]);
    assert.equal(trace.summary.skipped, 1);
});

test("the raw tool input kept for the privacy step never leaves through the API", async () => {
    const call = [f.toolUse("t", "Bash", { command: "x" })];
    const sent = f.blob("assistant", call);
    const trace = await traceOf([f.shape("shape1", [], []), f.assistant(call), f.toolResult("t", "boom", { isError: true }),
        sent.row, f.request("r", [sent.hash]), f.assistant([f.text("ok")], { requestRef: "r" })]);
    const seen = [trace.summary, trace.steps, trace.steps.map((s) => [trace.step(s.n), trace.context(s.n)]),
        trace.context(2).parts.map((p) => trace.entry(p.id))];
    assert.doesNotMatch(JSON.stringify(seen), /"(rawInput|toolUseId|unlinked|requestId)":/);
});

test("steps, entries, summary and the running flag", async () => {
    const rows = [...f.skillSession(), f.assistant([f.toolUse("z", "Read", { file_path: "/a" })]),
        { type: "ai-title", aiTitle: "Planning the thing" }];
    const fresh = await traceOf(rows);
    assert.equal(fresh.summary.maybeRunning, true);
    assert.equal(fresh.summary.title, "Planning the thing");
    assert.equal(fresh.summary.sessionId, f.SESSION_ID);
    assert.equal(fresh.summary.counts.prompt, 3);
    assert.deepEqual(fresh.step(7).result, { text: "Result unavailable: not in the log", label: "unknown",
        redacted: false, withheld: false, truncated: false, length: 0 });
    assert.equal(fresh.step(0).result, null);
    assert.equal(fresh.step(-1), null);
    for (const bad of ["nope", `${"a".repeat(64)}.0`, `shape-${"a".repeat(64)}.system`])
        assert.equal(fresh.entry(bad), null);
    const id = fresh.context(1).parts[2].id;
    assert.equal(fresh.entry(id.replace(/\d+$/, "999")), null);

    const old = await traceOf(rows, (file) => fs.utimesSync(file, new Date(0), new Date(0)));
    assert.equal(old.summary.maybeRunning, false);
});

test("the summary lists skills tagged, counts files opened or edited, and reveals no withheld name", async () => {
    const call = (id, name, input, opt) => [f.assistant([f.toolUse(id, name, input)]), f.toolResult(id, "done", opt)];
    const listed = f.attachment({ type: "skill_listing", content: "- kit:test: x", names: ["kit:test"] });
    const trace = await traceOf([listed, f.prompt("go"),
        f.assistant([f.text("one")], { attributionSkill: "test" }),
        ...call("a", "Read", { file_path: "/p/a.js" }), ...call("b", "Edit", { file_path: "/p/a.js" }),
        ...call("c", "Write", { file_path: "/p/b.js" }), ...call("d", "Grep", { pattern: "x", path: "/p/src" }),
        ...call("e", "Read", { file_path: "/p/.env" }), ...call("g", "Read", { file_path: "/p/gone.js" }, { isError: true }),
        f.assistant([f.text("two")], { attributionSkill: "sk-ant-api03-fake0000000000000000000000" })]);
    assert.ok(trace.summary.usedSkills.includes("kit:test"));
    assert.equal(trace.summary.fileCount, 3);
    assert.equal(trace.summary.stepSkills[1], "kit:test");
    assert.equal(trace.step(1).skillTag, "kit:test");
    assert.doesNotMatch(JSON.stringify(trace.summary), /sk-ant|\.env|a\.js/);
});

test("a task notification's title is its summary, not tags", async () => {
    const note = "<task-notification><task-id>x1</task-id><summary>Agent finished the review</summary></task-notification>";
    const out = "<local-command-stdout>Compacted</local-command-stdout>";
    const bare = "<task-notification>Background task finished</task-notification>";
    const trace = await traceOf([f.user(note, { turnOrigin: { kind: "task-notification" } }), f.user(out),
        f.user(bare, { turnOrigin: { kind: "task-notification" } }),
        f.user("<task-notification><task-id>x2</task-id></task-notification>", { turnOrigin: { kind: "task-notification" } })]);
    assert.deepEqual(trace.steps.map((s) => s.title), ["Agent finished the review", "Compacted", "Background task finished", "Background task notification"]);
});

test("one tool definition is singular", async () => {
    const sent = f.blob("user", [f.text("go")]);
    const trace = await traceOf([f.shape("shape1", [], [{ name: "Bash" }]), sent.row, f.request("r", [sent.hash]),
        f.assistant([f.text("x")], { requestRef: "r" })]);
    assert.equal(trace.context(0).parts.find((p) => p.kind === "tools").title, "1 tool definition");
});

test("final 4: text left unchecked by the match budget makes an unseen skill unknown, not absent", async () => {
    const line = `${"a".repeat(49)}\n`;
    const block = line.repeat(20000);
    const sent = f.blob("user", [f.text(block)]);
    const trace = await traceOf([f.attachment({ type: "hook_success", content: `${block}b` }),
        f.attachment({ type: "skill_listing", content: "x", names: ["planner"] }), f.shape("shape1", ["s"], []), sent.row,
        f.request("r", [sent.hash]), f.assistant([f.text("hi")], { requestRef: "r" })]);
    const context = trace.context(0);
    assert.equal(context.unresolved, 0);
    assert.ok(context.parts.some((p) => p.kind === "unknown"));
    assert.equal(skill(context, "planner").loaded, "unknown");
});

test("final 5: a denied file named past the shell parser's limit is still withheld", async () => {
    const list = Array.from({ length: 20000 }, (_, i) => `f${i}`).join(" ");
    for (const [command, withheld] of [[`cat ${list} .env`, true], [`cd /w && cat ${list} .env`, true],
        [`cat ${list} plain`, false]]) {
        const root = mkTemp("mm-limit-");
        try {
            const file = f.writeSession(root, [f.assistant([f.toolUse("t", "Bash", { command })]),
                f.toolResult("t", "TOPSECRET")]);
            const trace = await buildTrace(file, { denyGlobs: ["**/.env"], claudeRoot: root });
            const step = trace.step(0);
            assert.ok(!step.paths.some((p) => p.path.endsWith("/.env")));
            assert.deepEqual([step.input.withheld, step.result.withheld], [withheld, withheld]);
            assert.equal(step.result.text.includes("TOPSECRET"), !withheld);
        }
        finally {
            rmTemp(root);
        }
    }
});

test("a notice title is its first tag body that says something", async () => {
    const notice = (text) => f.user(text, { turnOrigin: { kind: "task-notification" } });
    const trace = await traceOf([f.user("<local-command-stdout></local-command-stdout>"),
        f.user("<bash-stdout></bash-stdout><bash-stderr>npm ERR! boom</bash-stderr>"),
        f.user("<bash-stdout>ok</bash-stdout><bash-stderr></bash-stderr>"),
        notice('<cross-session-message from="x">\nhello peer\n</cross-session-message>'),
        notice("A message:\n<command-name>/foo</command-name>")]);
    assert.deepEqual(trace.steps.map((s) => s.title),
        ["Command output (empty)", "npm ERR! boom", "ok", "hello peer", "A message:"]);
});

test("blocks opened after the match budget is spent are still matched when they are small", async () => {
    const lines = `${"a".repeat(49)}\n`.repeat(450);
    const note = "A small hook note that is quite ordinary.";
    const blobs = [0, 1, 2, 3].map((i) => f.blob("user", [f.text(`p${i}\n${lines}`)]))
        .concat(f.blob("user", [f.text(`q\n${note}`)]));
    const trace = await traceOf([f.attachment({ type: "hook_success", content: `${lines}b` }),
        f.attachment({ type: "hook_success", content: note }), f.shape("shape1", ["s"], []), ...blobs.map((b) => b.row),
        f.request("r", blobs.map((b) => b.hash)), f.assistant([f.text("hi")], { requestRef: "r" })]);
    const parts = trace.context(0).parts;
    const unchecked = parts.findIndex((p) => p.title === "Unmatched text");
    // the cap is for the session, not for each block: each of these fits it alone
    assert.ok(unchecked > 0, "the session budget runs out");
    assert.ok(parts.slice(unchecked).some((p) => p.kind === "hooks"), "the small block is still read");
});

test("a Skill step shows the instructions that were loaded", async () => {
    const load = (id, opt) => [f.assistant([f.toolUse(id, "Skill", { skill: "planner" })]),
        f.user([f.toolResultBlock(id, "Launching skill: planner", opt)]),
        { ...f.user([f.text("Base directory for this skill: /s/planner\n\nBODY of " + id)]), isMeta: true, sourceToolUseID: id }];
    const trace = await traceOf([f.prompt("go"), ...load("t1"), ...load("t2", { isError: true })]);
    assert.deepEqual(trace.steps.map((s) => s.type), ["prompt", "skill", "skill", "error"]);
    assert.match(trace.step(1).result.text, /^Launching skill: planner\n\nBase directory[\s\S]*BODY of t1$/);
    assert.equal(trace.step(2).result.text, "Launching skill: planner");
});

test("a loaded skill body that quotes a denied file is not shown", async () => {
    const line = "TOPSECRET line of the denied file";
    const trace = await traceOf([f.attachment({ type: "file", filename: "/w/.env", content: line }),
        f.assistant([f.toolUse("t1", "Skill", { skill: "planner" })]), f.user([f.toolResultBlock("t1", "Launching")]),
        { ...f.user([f.text(`Base directory for this skill: /s/planner\n\n${line}`)]), isMeta: true, sourceToolUseID: "t1" }]);
    assert.ok(!JSON.stringify(trace.step(0)).includes("TOPSECRET"));
});
