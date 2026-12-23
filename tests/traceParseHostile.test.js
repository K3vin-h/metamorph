"use strict";
const { buildTrace } = require("../dist/trace/trace.js");
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { mkTemp, rmTemp } = require("./_setup.js");
const f = require("./_traceFixture.js");
const { findSession, TraceError } = require("../dist/trace/findSession.js");
const { readSession } = require("../dist/trace/readSession.js");
const { buildRequests, hashMessage } = require("../dist/trace/requests.js");
const { buildSteps } = require("../dist/trace/steps.js");
const { createClassifier } = require("../dist/trace/classify.js");
const { shellFiles } = require("../dist/trace/shellFiles.js");

const files = (command) => shellFiles(command);
const types = (steps) => steps.map((s) => s.type);
const queued = (prompt, extra) => f.attachment({ type: "queued_command", prompt, ...extra });
const classifierOf = (rows) => {
    const { steps, calls } = buildSteps(rows);
    const classify = createClassifier(rows, steps, calls);
    return (role, ...blocks) => classify({ role, blocks });
};
const timed = (run, limit = 3000) => {
    const start = Date.now();
    const out = run();
    assert.ok(Date.now() - start < limit, `took ${Date.now() - start} ms`);
    return out;
};
async function withDir(run) {
    const root = mkTemp("mm-host-");
    try {
        await run(root);
    }
    finally {
        rmTemp(root);
    }
}

test("item 1: quoted operators, heredoc bodies and quoted text invent no paths", () => {
    assert.deepEqual(files("echo 'x; cat secret' && cat 'a b.md' \"c\"'d'.js"), ["a b.md", "cd.js"]);
    assert.deepEqual(files("cat <<'EOF' > out\ncat inside\nEOF\ncat after"), ["after"]);
    assert.deepEqual(files("cat <<-A <<B\n\tcat one\n\tA\ncat two\nB\nhead real"), ["real"]);
    assert.deepEqual(files("git commit -m \"$(cat <<'EOF'\ncat nope\nEOF\n)\" && cat yes"), ["yes"]);
    assert.deepEqual(files("cat 'lit$x' 'a*b'"), ["lit$x", "a*b"]);
    for (const command of ["cat \"$HOME/x\"", "cat a{1,2}", "cat \"`pwd`/x\"", "cat <(sort b)", "echo \"cat x", "(( 1 << 2 ))"])
        assert.deepEqual(files(command), [], command);
});

test("item 2: a static cd moves relative paths and a dynamic cd drops them", () => {
    assert.deepEqual(files("cd sub && cat a; cd ../other; cat b /abs/c"), ["sub/a", "other/b", "/abs/c"]);
    assert.deepEqual(files("cd /r && cd x && cat a"), ["/r/x/a"]);
    assert.deepEqual(files("cd \"$D\" && cat a /b ~/c; cd /z && cat d"), ["/b", "~/c", "/z/d"]);
    assert.deepEqual(files("(cd sub; cat a); cat b"), ["sub/a", "b"]);
    assert.deepEqual(files("cd sub | cat a; cd x & cat b"), ["a", "b"]);
    assert.deepEqual(files("cd - && cat a"), []);
    const { steps } = buildSteps([f.assistant([f.toolUse("t", "Bash", { command: "cd sub && cat a; cat ~/k" })])]);
    assert.deepEqual(steps[0].paths.map((p) => p.path), ["/work/proj/sub/a", "~/k"]);
});

test("item 3: reader names, prefixes, sed forms, option values, comments and redirects", () => {
    const cases = [
        ["/bin/cat a; /usr/bin/head b", ["a", "b"]],
        ["LC_ALL=C X=\"$y\" cat a", ["a"]],
        ["(cat a) && { cat b; }", ["a", "b"]],
        ["sed -nE '1p' a; sed -E -n p b; sed --quiet p c; sed s/x/y/ d", ["a", "b", "c", "d"]],
        ["sed -n -e 1p -e 2p a; sed -f prog.sed b; sed --expression=1p c", ["a", "b", "c"]],
        ["head -n 5 a; head --lines 5 b; head -qn 5 c; head -n5 d; tail -c 9 -s 1 e; head --lines=2 g", ["a", "b", "c", "d", "e", "g"]],
        ["cat a # cat b", ["a"]],
        ["cat a#1", ["a#1"]],
        ["cat a>out 2>/dev/null; cat <in b 2>&1; cat c &>log; if true; then cat d; fi", ["a", "b", "c", "d"]],
        ["less -p pat +G a", ["a"]],
        ["sed -i.bak s/a/b/ c; sed -ni p d; sed --in-place p e", []],
    ];
    for (const [command, want] of cases)
        assert.deepEqual(files(command), want, command);
});

test("item 4: a huge command does not overflow", () => {
    const command = `cat ${Array.from({ length: 300000 }, (_, i) => `f${i}`).join(" ")}`;
    // Only the first 10,000 words and operators of a command are read.
    assert.equal(timed(() => files(command), 3000).length, 9999);
});

test("item 5: Grep, Glob and MultiEdit paths", () => {
    const { steps } = buildSteps([f.assistant([f.toolUse("a", "Grep", { pattern: "x", path: "src" }),
        f.toolUse("b", "Glob", { pattern: "*", path: "/q" }), f.toolUse("c", "MultiEdit", { file_path: "m" })])]);
    assert.deepEqual(steps.map((s) => s.paths.map((p) => p.path)), [["/work/proj/src"], ["/q"], ["/work/proj/m"]]);
});

test("item 6: every queued command is its own prompt or notice step", () => {
    const { steps } = buildSteps([
        queued("stop that", { origin: { kind: "human" }, humanTurn: true }),
        queued([f.text("peer says")], { origin: { kind: "peer" } }),
        queued("job done", { commandMode: "task-notification" }),
        f.prompt("twice"),
        queued("twice", { origin: { kind: "human" } }),
    ]);
    assert.deepEqual(types(steps), ["prompt", "notice", "notice", "prompt", "prompt"]);
    assert.equal(steps[1].input, "peer says");
});

test("item 7: an API error is an error step, never a reply", () => {
    const { steps } = buildSteps([f.assistant([f.text("You hit your limit")], { isApiErrorMessage: true,
        apiErrorType: "rate_limit", apiErrorStatus: 429, requestRef: "r" })]);
    assert.deepEqual(types(steps), ["error"]);
    assert.equal(steps[0].title, "API error · rate_limit · 429");
    assert.equal(steps[0].result, "You hit your limit");
    assert.equal(steps[0].basis, "next");
});

test("item 8: the summary step carries the summary text, classified as logged conversation", () => {
    const rows = [f.summaryBoundary(9, 1), f.user("The recap of everything before.", { isCompactSummary: true })];
    const { steps } = buildSteps(rows);
    assert.equal(steps[0].result, "The recap of everything before.");
    const [part] = classifierOf(rows)("user", f.text("The recap of everything before."));
    assert.deepEqual([part.kind, part.label, part.title], ["conversation", "logged", "Context summary"]);
});

test("item 9: server tool results stay readable and error objects are errors", () => {
    const use = (id) => ({ type: "server_tool_use", id, name: "web_search", input: { query: "q" } });
    const { steps } = buildSteps([f.assistant([use("s1"),
        { type: "web_search_tool_result", tool_use_id: "s1", content: [{ type: "web_search_result", title: "Docs", url: "https://e.x/d" }] },
        use("s2"),
        { type: "web_search_tool_result", tool_use_id: "s2", content: { type: "web_search_tool_result_error", error_code: "max_uses_exceeded" } },
    ])]);
    assert.deepEqual(types(steps), ["tool", "tool", "error"]);
    assert.equal(steps[0].result, "Docs\nhttps://e.x/d");
    assert.match(steps[2].result, /max_uses_exceeded/);
});

test("item 10: bad ids, interrupts, local output and inferred prompts", () => {
    const rows = [
        f.assistant([f.toolUse("d", "Read", { file_path: "/a" })]),
        f.assistant([f.toolUse("d", "Read", { file_path: "/b" }), f.toolUse(7, "Read", { file_path: "/c" })]),
        f.toolResult("d", "x", { isError: true }),
        f.toolResult(7, "y", { isError: true }),
        f.user("[Request interrupted by user for tool use]"),
        f.user("<local-command-stdout>ok</local-command-stdout>"),
        f.user("old row"),
        f.prompt("typed"),
    ];
    const { steps, calls, malformed } = buildSteps(rows);
    assert.deepEqual(types(steps), ["tool", "tool", "tool", "error", "error", "notice", "notice", "prompt", "prompt"]);
    for (const step of steps.slice(3, 5)) {
        assert.deepEqual([step.linkTo, step.paths, step.unlinked], [null, [], true]);
    }
    assert.equal(calls.size, 0);
    assert.ok(malformed >= 1);
    assert.deepEqual(steps.slice(7).map((s) => s.promptLabel), ["inferred", "logged"]);
});

test("item 12: notices, shell files, file attachments and Contents headers", () => {
    const rows = [
        f.user("task finished", { turnOrigin: { kind: "task-notification" } }),
        f.assistant([f.toolUse("t", "Bash", { command: "cat a" })]),
        f.attachment({ type: "file", filename: "/p/one.md", content: "The first attached file body text." }),
        f.attachment({ type: "file", filename: "/p/two.md", content: { type: "text", file: { content: "The second attached file body text." } } }),
    ];
    const classify = classifierOf(rows);
    assert.equal(classify("user", f.text("task finished"))[0].title, "Notice");
    assert.equal(classify("user", f.toolResultBlock("t", "body"))[0].label, "inferred");
    for (const name of ["one.md|first", "two.md|second"]) {
        const [file, word] = name.split("|");
        const [part] = classify("user", f.text(`The ${word} attached file body text.`));
        assert.deepEqual([part.kind, part.path], ["files", `/p/${file}`]);
    }
    const combined = "<system-reminder>\nContents of /a b/x (1)/CLAUDE.md (user's rules (all)):\n\nbe brief\n"
        + "Contents of /h/memory/MEMORY.md:\n\nnote\nContents of /p (2).txt:\nz\n</system-reminder>";
    assert.deepEqual(classify("user", f.text(combined)).map((p) => [p.kind, p.path]),
        [["instructions", "/a b/x (1)/CLAUDE.md"], ["memory", "/h/memory/MEMORY.md"], ["instructions", "/p (2).txt"]]);
});

test("item 13: placeholders are marked and text is always a string", () => {
    const classify = classifierOf([f.assistant([f.toolUse("t", "Read", { file_path: "/a.png" })])]);
    const parts = classify("user", { type: "image" }, { type: "thinking", thinking: "" }, { type: "thinking", thinking: 5 },
        { type: "text", text: 9 }, f.toolResultBlock("t", [{ type: "image" }]), f.text("real"));
    assert.deepEqual(parts.map((p) => p.placeholder === true), [true, true, true, true, true, false]);
    assert.ok(parts.every((p) => typeof p.text === "string"));
});

test("item 14: bad tails become unknowns, gaps are capped per session, lists are built on demand", () => {
    const { byId } = buildRequests([f.request("a", ["x", 5, null]), f.request("b", "no"),
        f.request("c", ["y"], { keep: 1e9 }), f.request("d", ["z"], { keep: 1e9 + 1 }),
        f.request("e", [], { keep: -1, querySource: "other" }), f.request("g", [], { keep: 50, querySource: "other" })]);
    assert.deepEqual(byId.get("a").expand().hashes, ["x", null, null]);
    assert.deepEqual(byId.get("b").expand().hashes, [null]);
    const c = byId.get("c").expand();
    assert.deepEqual([c.hashes.length, c.missing, c.omitted], [1002, 1e9 - 1, 1e9 - 1001]);
    const d = byId.get("d").expand();
    assert.deepEqual([d.hashes.length, d.hashes.at(-1), d.missing], [1003, "z", 1e9 - 1]);
    assert.deepEqual([byId.get("e").expand().missing, byId.get("g").expand().missing], [null, null]);
    assert.equal(byId.get("g").expand().hashes.length, 1);

    const many = Array.from({ length: 8000 }, (_, i) => f.request(`r${i}`, [`h${i}`], { keep: i }));
    const built = timed(() => buildRequests(many));
    const last = built.byId.get("r7999");
    const lists = last.expand();
    assert.ok(last.tail.length === 1 && !Object.values(last).some((v) => Array.isArray(v) && v.length > 1));
    assert.deepEqual([lists.hashes.length, lists.hashes[0], lists.hashes[7999]], [8000, "h0", "h7999"]);
});

test("item 15: id-less assistant rows never merge and large inputs stay linear", () => {
    const idless = (t) => ({ type: "assistant", message: { role: "assistant", content: [f.text(t)] } });
    const one = hashMessage("assistant", [f.text("one")]);
    assert.ok(buildRequests([idless("one"), idless("two"), f.request("r", [one])]).entries.has(one));

    const same = Array.from({ length: 40000 }, () => f.assistant([f.text("x")], { id: "m" }));
    timed(() => buildRequests([...same, f.request("r", ["0".repeat(64)])].filter((r) => r.type !== "user")));

    const prefix = "The same long opening for every attachment ";
    const rows = Array.from({ length: 30000 }, (_, i) => f.attachment({ type: "hook_success", content: `${prefix}${i} end` }));
    timed(() => {
        const classify = classifierOf(rows);
        const parts = classify("user", f.text(`${prefix}29999 end\n${prefix}nothing\n${prefix}5 end`));
        assert.deepEqual(parts.map((p) => p.kind), ["hooks", "unknown", "hooks"]);
    });
});

test("item 16: malformed rows are counted and never throw", async () => {
    let deep = {};
    for (let i = 0; i < 20000; i++)
        deep = { a: deep };
    const hostile = { toString: null, valueOf: null };
    const rows = [
        f.assistant([{ type: "text", text: 4 }, f.toolUse("n", hostile, { skill: 3 }), { type: hostile }]),
        f.toolResult("n", [{ type: hostile }], { isError: true, toolDenialKind: hostile }),
        f.user([{ type: "text", text: hostile }]),
        f.attachment({ type: hostile, content: "long enough attachment text to index" }),
        f.attachment({ type: "hook_success", hookName: hostile, content: "another long attachment text here" }),
        f.attachment({ type: "invoked_skills", skills: [{ name: hostile, content: "skill content long enough to index" }] }),
        f.request("r", [], { shapeHash: hostile }),
    ];
    const built = buildSteps(rows);
    assert.ok(built.malformed >= 2);
    assert.deepEqual(types(built.steps), ["tool", "denial"]);
    assert.equal(buildRequests(rows).list[0].shapeHash, null);
    const classify = createClassifier(rows, built.steps, built.calls);
    assert.ok(classify({ role: "user", blocks: [{ type: hostile }, ...rows[1].message.content] }).length > 0);
    const nested = [f.assistant([f.toolUse("d", "Bash", deep)]), f.request("r", ["0".repeat(64)])];
    assert.doesNotThrow(() => buildRequests(nested));
    assert.ok(buildSteps(nested).malformed >= 1);

    await withDir(async (root) => {
        const line = `{"type":"user","message":{"content":${"[".repeat(20000)}${"]".repeat(20000)}}}`;
        const file = f.writeSession(root, [line, { type: "constructor" }, { type: "__proto__" }, { type: "constructor" }]);
        const { rows: read, stats } = await readSession(file);
        assert.deepEqual([read.length, stats.skipped], [0, 1]);
        assert.deepEqual(Object.entries(stats.unknownTypes), [["constructor", 2], ["__proto__", 1]]);
    });
});

test("item 17: readSession accepts only a bounded regular file", async () => {
    await withDir(async (root) => {
        const real = f.writeSession(root, [f.prompt("a\u2028b")]);
        assert.equal((await readSession(real)).rows.length, 1);
        const link = path.join(root, "link.jsonl");
        fs.symlinkSync(real, link);
        const fifo = path.join(root, "fifo.jsonl");
        execFileSync("mkfifo", [fifo]);
        const sparse = (name, size) => {
            const file = path.join(root, name);
            fs.writeFileSync(file, "");
            fs.truncateSync(file, size);
            return file;
        };
        for (const bad of [link, fifo, root, sparse("big.jsonl", 200 * 1024 * 1024 + 1), sparse("line.jsonl", 51 * 1024 * 1024)])
            await assert.rejects(readSession(bad), TraceError, bad);
    });
});

test("item 17: findSession skips unreadable folders and strips control characters", { skip: process.getuid?.() === 0 }, async () => {
    await withDir(async (root) => {
        const file = f.writeSession(root, [f.prompt("hi")]);
        const locked = path.join(root, "locked");
        fs.mkdirSync(locked, { mode: 0o000 });
        try {
            assert.equal(findSession(f.SESSION_ID.slice(0, 8), root), file);
        }
        finally {
            fs.chmodSync(locked, 0o700);
        }
        assert.throws(() => findSession("\u001b[31mnope\u0007.jsonl", `${root}\u001b`), (err) => !/[\x00-\x09\x0b-\x1f]/.test(err.message));
        assert.throws(() => findSession("ffffffff", `${root}/\u001bgone`), (err) => !err.message.includes("\u001b"));
    });
});

test("repeated text, colon-packed skill names and endless cd chains stay fast", async () => {
    const root = mkTemp("mm-hang-");
    try {
        const blob = f.blob("user", [f.text("a\n".repeat(100000) + "c")]);
        const file = f.writeSession(root, [
            f.attachment({ type: "hook_success", content: "a\n".repeat(50000) + "b" }),
            f.attachment({ type: "skill_listing", content: "x", names: ["a:".repeat(100000) + "z", "kit:ok"] }),
            blob.row, f.request("r", [blob.hash]), f.assistant([f.text("ok")], { requestRef: "r" })]);
        const trace = await buildTrace(file, { denyGlobs: [], claudeRoot: root });
        const context = timed(() => trace.context(0));
        assert.deepEqual(context.skills.map((s) => s.name), ["kit:ok"]);
        // Past its budget the matcher stops, and what it did not check is not shown.
        const rest = context.parts.at(-1);
        assert.deepEqual([rest.kind, rest.title, rest.withheld], ["unknown", "Unmatched text", true]);
    }
    finally {
        rmTemp(root);
    }
    timed(() => shellFiles("cd abcdefgh;".repeat(20000) + "cat x"));
});

test("final 2: a skill folder with a space keeps its whole name", () => {
    const body = "Base directory for this skill: /Users/k/My Skills/my planner \r\n\nPlan first.";
    const rows = [f.user([f.text(body)], { isMeta: true })];
    assert.equal(buildSteps(rows).steps[0].skill, "my planner");
    assert.equal(classifierOf(rows)("user", f.text(body))[0].skill, "my planner");
});

test("final 3: a request without a string id stays in the chain but not in the results", () => {
    const { list, byId } = buildRequests([f.request("a", ["h1", "h2"]), f.request(7, ["h3", "h4", "h5"], { keep: 1 }),
        f.request("c", ["h6"], { keep: 3 })]);
    assert.deepEqual(list.map((r) => r.id), ["a", "c"]);
    assert.deepEqual(byId.get("c").expand(), { hashes: ["h1", "h3", "h4", "h6"], missing: 0, omitted: 0 });
});

test("final 5: the work per command is bounded", () => {
    const list = Array.from({ length: 100000 }, (_, i) => `f${i}`).join(" ");
    for (const command of [`cd /${"d/".repeat(2000)} && cat ${list}`,
        `cd /${"d/".repeat(2000)}; ${"cd a; cd ..; ".repeat(40000)}cat x`])
        assert.ok(timed(() => files(command), 3000).length <= 10000);
});

test("a folder too long to be real is not joined onto", () => {
    assert.deepEqual(shellFiles(`cd ${"a".repeat(600)}; cat x`), []);
});
