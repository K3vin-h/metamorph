"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { mkTemp, rmTemp } = require("./_setup.js");
const f = require("./_traceFixture.js");
const { loadPrivacy, present, presentTitle } = require("../dist/trace/privacy.js");
const { isDeniedPath } = require("../dist/trace/privacySettings.js");
const { buildTrace } = require("../dist/trace/trace.js");
const { DEFAULTS } = require("../dist/config.js");

const PRIVACY = { denyGlobs: ["**/.env"], claudeRoot: "/nowhere/.claude" };

function withRoots(run) {
    const root = mkTemp("mm-priv-");
    const data = path.join(root, "data");
    const plugin = path.join(root, "plugin");
    fs.mkdirSync(data);
    fs.mkdirSync(plugin);
    try {
        run(data, plugin, () => loadPrivacy(data, plugin, "/c"));
    }
    finally {
        rmTemp(root);
    }
}

test("config comes from the data folder, then the plugin, then defaults", () => {
    withRoots((data, plugin, load) => {
        assert.deepEqual(load(), { denyGlobs: DEFAULTS.read.denyGlobs, claudeRoot: "/c" });
        fs.writeFileSync(path.join(plugin, "config.jsonc"), '{"read":{"denyGlobs":["plugin"]}}');
        assert.deepEqual(load().denyGlobs, ["plugin"]);
        fs.writeFileSync(path.join(data, "config.jsonc"), '// note\n{"read":{"transcripts":"full","denyGlobs":["data"]}}');
        assert.deepEqual(load().denyGlobs, ["data"]);
    });
});

test("a broken or off privacy config stops the command and names the file", () => {
    withRoots((data, plugin, load) => {
        const file = path.join(data, "config.jsonc");
        const cases = ["{", "[]", "null", '{"read":1}', '{"read":{"transcripts":"none"}}', '{"read":{"transcripts":null}}',
            '{"read":{"denyGlobs":"x"}}', '{"read":{"denyGlobs":[""]}}', '{"read":{"denyGlobs":[1]}}',
            JSON.stringify({ read: { denyGlobs: ["x".repeat(257)] } }),
            JSON.stringify({ read: { denyGlobs: Array(101).fill("x") } })];
        for (const bad of cases) {
            fs.writeFileSync(file, bad);
            assert.throws(load, (err) => err.message.includes(file), bad);
        }
        fs.writeFileSync(file, '{"read":{"transcripts":"off"}}');
        assert.throws(load, /Set read\.transcripts to "redacted"/);
        fs.rmSync(file);
        fs.mkdirSync(file);
        assert.throws(load, /Can't read privacy config/);
    });
});

test("secrets are scrubbed before the cut, and length is the original", () => {
    const secret = `ghp_${"a".repeat(36)}`;
    const text = `${"x ".repeat(99995)}${secret} tail`;
    const shown = present({ text });
    assert.equal(shown.length, text.length);
    assert.ok(shown.redacted && shown.truncated && !shown.withheld);
    assert.equal(shown.text.length, 200000);
    assert.ok(!shown.text.includes("ghp_"));
});

test("titles are one clipped line; a denied path name may show but a denied command may not", () => {
    assert.equal(presentTitle(`a\nb ${"c".repeat(300)}`).length, 200);
    assert.equal(presentTitle("a\n\nb"), "a b");
    assert.equal(presentTitle("Bash · API_KEY=abcdefgh12345"), "Bash · API_KEY=[REDACTED]");
    const read = { denied: true, head: "Read", paths: [{ path: "/p/.env", label: "logged" }] };
    // Built from the path, whatever the hint said.
    assert.equal(presentTitle("Read · read the TOPSECRET", read), "Read · /p/.env");
    assert.equal(presentTitle("permission-rule · Bash · cat .env", { denied: true, head: "permission-rule · Bash" }),
        "permission-rule · Bash · [withheld]");
    assert.equal(presentTitle("cat .env", { denied: true }), "[withheld]");
    // Scrubbed whole: a quoted value may contain the separator.
    assert.ok(!presentTitle('Bash · export PASSWORD="ab · Quiet7Harbor"').includes("Quiet7Harbor"));
});

test("a config link that points nowhere stops the command", () => {
    withRoots((data, plugin, load) => {
        fs.symlinkSync(path.join(data, "gone"), path.join(data, "config.jsonc"));
        assert.throws(load, /Can't read privacy config/);
    });
});

// Runs calls through a whole session and returns everything the API can send, plus the trace.
async function serve(calls, results, extra = []) {
    const sent = f.blob("assistant", calls);
    const back = f.blob("user", results);
    const root = mkTemp("mm-serve-");
    try {
        const file = f.writeSession(root, [f.prompt("go"), f.assistant(calls), sent.row,
            ...results.map((r) => f.user([r])), ...extra, back.row, f.request("r", [sent.hash, back.hash]),
            f.assistant([f.text("done")], { requestRef: "r" })]);
        const trace = await buildTrace(file, { denyGlobs: [], claudeRoot: root });
        const context = trace.context(trace.steps.length - 1);
        return { trace, context, all: JSON.stringify([trace.summary, trace.steps,
            trace.steps.map((s) => [trace.step(s.n), trace.context(s.n)]), context.parts.map((p) => trace.entry(p.id))]) };
    }
    finally {
        rmTemp(root);
    }
}

test("the built-in deny list covers every way a call can name a file, in all copies", async () => {
    const inputs = [["Bash", { command: "cat 'a|b/.env'" }], ["Bash", { command: "/bin/cat .env" }],
        ["Bash", { command: "cd $X && cat .env" }], ["Bash", { command: "cat .e\"n\"v" }],
        ["Bash", { command: "cd ~/.ssh && cat id_rsa" }], ["Bash", { command: "base64 < server.pem" }],
        ["Grep", { pattern: "x", path: "/work/proj/.env", output_mode: "content" }],
        ["MultiEdit", { file_path: "/work/proj/.env", edits: [{ old_string: "TOPSECRET", new_string: "y" }] }],
        ["mcp__fs__read", { path: "/work/proj/.ENV" }]];
    for (const [name, input] of inputs) {
        const { all, context } = await serve([f.toolUse("t1", name, input)], [f.toolResultBlock("t1", "TOPSECRET value")]);
        assert.ok(!all.includes("TOPSECRET"), JSON.stringify(input));
        assert.ok(context.parts.every((p) => p.withheld), JSON.stringify(input));
    }
});

test("search output from a denied file withholds its call; an ordinary call stays readable", async () => {
    const { all, trace } = await serve([f.toolUse("t1", "Bash", { command: "grep -rn KEY ." }), f.toolUse("t2", "Bash", { command: "npm test" })],
        [f.toolResultBlock("t1", "./app/.env:3:TOPSECRET"), f.toolResultBlock("t2", "42 passing")]);
    assert.ok(!all.includes("TOPSECRET"));
    assert.equal(trace.step(1).input.withheld, true);
    assert.equal(trace.step(2).result.text, "42 passing");
});

test("a result without its call is withheld in the step and the chip", async () => {
    const { all, context } = await serve([f.toolUse("t1", "Bash", { command: "ls" })],
        [f.toolResultBlock("other", "TOPSECRET", true)]);
    assert.ok(!all.includes("TOPSECRET"));
    assert.equal(context.parts.filter((p) => p.withheld).length, 1);
});

test("tool input is scrubbed by key name in both copies", async () => {
    const { all, trace } = await serve([f.toolUse("t1", "mcp__db__open", { host: "db1", password: "hunter2" })],
        [f.toolResultBlock("t1", "password: hunter2")]);
    assert.ok(!all.includes("hunter2"));
    assert.ok(trace.step(1).input.text.includes("db1") && trace.step(1).input.redacted);
});

test("a denied call is withheld in the step, the chip, every combined entry and the linked steps", async () => {
    const calls = [f.toolUse("t1", "Read", { file_path: "/work/proj/.env" }),
        f.toolUse("t2", "Bash", { command: "cat .env", description: "show TOPSECRET config" }),
        f.toolUse("t3", "Bash", { command: "head .env" })];
    const results = [f.toolResultBlock("t1", "TOPSECRET file"), f.toolResultBlock("t2", "TOPSECRET error", true),
        f.toolResultBlock("t3", "TOPSECRET denied", true)];
    const sent = f.blob("assistant", calls);
    const back = f.blob("user", results);
    const root = mkTemp("mm-deny-");
    try {
        const file = f.writeSession(root, [f.prompt("read it"), f.assistant(calls), sent.row,
            f.user([results[0]]), f.user([results[1]]), f.user([results[2]], { toolDenialKind: "permission-rule" }),
            f.attachment({ type: "nested_memory", content: { path: "/work/proj/.env", content: "TOPSECRET attached value" } }),
            back.row, f.blob("user", [f.text("TOPSECRET attached value")]).row,
            f.request("r", [sent.hash, back.hash, f.blob("user", [f.text("TOPSECRET attached value")]).hash]),
            f.assistant([f.text("done")], { requestRef: "r" })]);
        const trace = await buildTrace(file, { denyGlobs: ["**/.env"], claudeRoot: root });
        assert.deepEqual(trace.steps.map((s) => s.type), ["prompt", "tool", "tool", "tool", "error", "denial", "reply"]);
        const context = trace.context(6);
        const everything = JSON.stringify([trace.summary, trace.steps, trace.steps.map((s) => trace.step(s.n)),
            context, context.parts.map((p) => trace.entry(p.id))]);
        assert.ok(!everything.includes("TOPSECRET"), everything.match(/.{60}TOPSECRET.{20}/)?.[0]);
        assert.ok(!/(cat|head) \.env/.test(everything));
        assert.equal(context.parts.length, 7);
        assert.ok(context.parts.every((p) => p.withheld));
        for (const n of [1, 2, 3]) {
            assert.equal(trace.step(n).input.withheld, true);
        }
        assert.equal(trace.step(4).result.withheld, true);
        assert.equal(trace.step(5).result.withheld, true);
        assert.equal(trace.step(5).title, "permission-rule · Bash · [withheld]");
    }
    finally {
        rmTemp(root);
    }
});

const MARK = "Quiet7Harbor"; // looks like ordinary text, so only withholding can hide it

// Everything the API can send for a session, as one string, with the trace.
async function everything(rows, denyGlobs = ["**/private/**"]) {
    const root = mkTemp("mm-leak-");
    try {
        const trace = await buildTrace(f.writeSession(root, rows), { denyGlobs, claudeRoot: "/home/u/.claude" });
        const seen = [trace.summary, trace.steps];
        for (const { n } of trace.steps) {
            const context = trace.context(n);
            seen.push(trace.step(n), context, context.parts.map((p) => trace.entry(p.id)));
        }
        return { trace, all: JSON.stringify(seen) };
    }
    finally {
        rmTemp(root);
    }
}
// Rows: what happened, then a request carrying the given messages, answered by a reply.
const sending = (before, messages) => {
    const blobs = messages.map(([role, content]) => f.blob(role, content));
    return [...before, ...blobs.map((b) => b.row), f.request("r", blobs.map((b) => b.hash)),
        f.assistant([f.text("ok")], { requestRef: "r" })];
};
const call = (input, id = "a", name = "Bash") => f.assistant([f.toolUse(id, name, input)]);
const back = (content, id = "a") => f.toolResultBlock(id, content);
const attached = (filename, content) => f.attachment({ type: "file", filename, content: { type: "text", file: { content } } });
const BODY_LINES = `${MARK} is the first line of the file\nand a second line that is long enough`;
const numbered = (text, gap) => text.split("\n").map((l, i) => `     ${i + 1}${gap}${l}`).join("\n");

// Each case takes the folder: "private" must hide the marker, "public" must show it.
const CASES = {
    "a denied first result under a later harmless one": (d) => sending([call({ command: "grep -rn x ." }),
        f.toolResult("a", `${d}/n:3:x`), f.toolResult("a", MARK)], [["user", [back(MARK)]]]),
    "a result only in the blob": (d) => sending([call({ command: "grep -rn x ." })],
        [["user", [back(`${d}/n:3:${MARK}`)]]]),
    "a blob input that differs from the transcript": (d) => sending([call({ command: "ls" }), f.toolResult("a", "x")],
        [["assistant", [f.toolUse("a", "Bash", { command: `cat ${d}/n # ${MARK}` })]]]),
    "a line-numbered copy of an attached file": (d) => sending([attached(`/w/${d}/n`, BODY_LINES)],
        [["user", [f.text(`Result of calling the Read tool:\n${numbered(BODY_LINES, "\u2192")}`)]]]),
    "a short attached file": (d) => sending([attached(`/w/${d}/n`, MARK)], [["user", [f.text(`x\n${MARK}`)]]]),
    "a file attached under an allowed name first": (d) => sending([attached("/w/pub/n", BODY_LINES),
        attached(`/w/${d}/n`, BODY_LINES)], [["user", [f.text(BODY_LINES)]]]),
    "a short file attached under an allowed name first": (d) => sending([attached("/w/pub/n", `${MARK}\n`.repeat(1) + "a\n".repeat(12)),
        attached(`/w/${d}/n`, `${MARK}\n` + "a\n".repeat(12))], [["user", [f.text(`${MARK}\n` + "a\n".repeat(12))]]]),
    "a numbered snippet of an edited file": (d) => sending([f.attachment({ type: "edited_text_file",
        filename: `/w/${d}/n`, snippet: `1\t${MARK} is the first line` })], [["user", [f.text(`Now: ${MARK} is the first line`)]]]),
    "a header section cut by another match": (d) => sending([f.attachment({ type: "hook_success",
        content: "Shared banner line, forty characters long" })],
        [["user", [f.text(`Contents of /w/${d}/CLAUDE.md:\n\nShared banner line, forty characters long\n${MARK}`)]]]),
    "a queued prompt quoting an attached file": (d) => [attached(`/w/${d}/n`, BODY_LINES), f.prompt(BODY_LINES)],
    "shell mode": (d) => sending([f.user(`<bash-input>cat ${d}/x</bash-input>`),
        f.user(`<bash-stdout>${MARK}</bash-stdout><bash-stderr></bash-stderr>`)],
        [["user", [f.text(`<bash-stdout>${MARK}</bash-stdout><bash-stderr></bash-stderr>`)]]]),
    "a denied command's description": (d) => [call({ command: `cat ${d}/x`, description: `Show ${MARK}` })],
    "a denied file tool's description": (d) => [call({ file_path: `/w/${d}/x`, description: MARK }, "a", "Read")],
    "a denied edit's query": (d) => [call({ path: `/w/${d}/x`, query: MARK }, "a", "Edit")],
};

for (const [name, rows] of Object.entries(CASES)) {
    test(`denied content appears nowhere: ${name}`, async () => {
        const { all } = await everything(rows("private"));
        assert.ok(!all.includes(MARK), all.match(new RegExp(`.{0,80}${MARK}.{0,20}`))?.[0]);
        assert.ok((await everything(rows("public"))).all.includes(MARK), "the allowed control must show it");
    });
}

// No line is long enough for the line rule, so only the path of the matched text can hide it.
test("of two equal attached texts the denied path wins, even when every line is short", async () => {
    const short = `Qz7Hbr\n${"a1\n".repeat(12)}`;
    const rows = (d) => sending([attached("/w/pub/n", short), attached(`/w/${d}/n`, short)], [["user", [f.text(short)]]]);
    const chip = async (d) => {
        const { trace } = await everything(rows(d));
        return trace.context(0).parts.map((p) => trace.entry(p.id).text).join();
    };
    assert.ok(!(await chip("private")).includes("Qz7Hbr"));
    assert.ok((await chip("public")).includes("Qz7Hbr"));
});

test("a secret that crosses a split is withheld with its part", async () => {
    const hook = (content) => f.attachment({ type: "hook_success", content });
    const token = `${MARK}${MARK}XY`;
    const key = "Zq8Rt5Wn2Lp9Xc4Vb7Mk3Jh6Gf1Ds0Ay5Tu8Io";
    const middle = `AAAA${key}${key}`;
    const pem = ["-----BEGIN" + " PRIVATE KEY-----", key + key, middle, `BBBB${key}`, "-----END" + " PRIVATE KEY-----"].join("\n");
    for (const [attachment, text, secret] of [[token, `token: ${token}`, MARK], [token, `password: |\n  ${token}`, MARK],
        [middle, pem, key]]) {
        const { all } = await everything(sending([hook(attachment)], [["user", [f.text(text)]]]));
        assert.ok(!all.includes(secret), text.slice(0, 20));
        assert.match(all, /could not be redacted/);
    }
});

test("a withheld result says why: a deny rule, or no call in the log", async () => {
    const { trace } = await everything([f.toolResult("gone", "x", { isError: true }), call({ command: "cat private/x" }, "b"),
        f.toolResult("b", "y")]);
    assert.equal(trace.step(0).result.text, "[withheld: its tool call is not in the log]");
    assert.equal(trace.step(1).result.text, "[withheld: matches a deny rule]");
});

test("inputs that name a file under other keys, or hide it behind many folders, are withheld", async () => {
    const inputs = [["mcp__fs__read_many", { file_paths: ["/work/proj/.env"] }], ["mcp__x__run", { args: ["-n", "/work/proj/.env"] }],
        ["mcp__x__sh", { shell_command: "cat /work/proj/.env" }],
        ["Bash", { command: `${"cd a; ".repeat(9)}cd ../.ssh && cat x` }]];
    for (const [name, input] of inputs) {
        const { all } = await serve([f.toolUse("t1", name, input)], [f.toolResultBlock("t1", "TOPSECRET value")]);
        assert.ok(!all.includes("TOPSECRET"), JSON.stringify(input));
    }
});

test("a text block cannot borrow the decision of an allowed call by carrying its id", async () => {
    const root = mkTemp("mm-borrow-");
    try {
        const line = "TOPSECRET line of the denied file";
        const call = [f.toolUse("t1", "Bash", { command: "ls" })];
        const sent = f.blob("user", [{ type: "text", text: `note\n${line}`, id: "t1" }]);
        const file = f.writeSession(root, [f.prompt("go"), f.assistant(call), f.user([f.toolResultBlock("t1", "ok")]),
            f.attachment({ type: "file", filename: "/work/proj/.env", content: line }), sent.row,
            f.request("r", [sent.hash]), f.assistant([f.text("done")], { requestRef: "r" })]);
        const trace = await buildTrace(file, { denyGlobs: [], claudeRoot: root });
        const context = trace.context(trace.steps.length - 1);
        assert.equal(context.parts.length > 0, true);
        assert.ok(!JSON.stringify(context.parts.map((p) => trace.entry(p.id))).includes("TOPSECRET"));
    }
    finally {
        rmTemp(root);
    }
});

test("a title comes from the scrubbed text, not from its uncut first line", async () => {
    const value = "Quiet7Harbor";
    const text = `value: ${value}\nname: db_password`;
    const root = mkTemp("mm-priv-");
    try {
        const trace = await buildTrace(f.writeSession(root, [f.prompt(text), f.assistant([f.text(text)])]),
            { denyGlobs: [], claudeRoot: root });
        assert.equal(trace.steps.length, 2);
        for (const step of trace.steps)
            assert.equal(step.title, "value: [REDACTED]");
    }
    finally {
        rmTemp(root);
    }
});

test("a call with no folder of its own is judged in the session folder, in the step too", async () => {
    const root = mkTemp("mm-priv-");
    try {
        const rows = [f.prompt("go", { cwd: "/work/private" }), { ...f.assistant([f.toolUse("a", "Bash", { command: "cat x" })]), cwd: undefined },
            { ...f.toolResult("a", "Quiet7Harbor"), cwd: undefined }];
        rows[0] = { ...rows[0], cwd: "/work/private" };
        const trace = await buildTrace(f.writeSession(root, rows), { denyGlobs: ["**/private/**"], claudeRoot: root });
        const step = trace.step(1);
        assert.equal(step.input.withheld, true);
        assert.equal(step.result.withheld, true);
    }
    finally {
        rmTemp(root);
    }
});

test("a notice or command title is picked from the scrubbed text", async () => {
    const value = "Quiet7Harbor";
    const root = mkTemp("mm-priv-");
    try {
        const rows = [`<password>${value}</password>`,
            `<task-notification>\npassword: <summary>${value}</summary>\n</task-notification>`,
            `password: <command-name>${value}</command-name>`];
        const trace = await buildTrace(f.writeSession(root, rows.map((text) => f.prompt(text))), { denyGlobs: [], claudeRoot: root });
        assert.equal(trace.steps.length, 3);
        for (const step of trace.steps)
            assert.ok(!step.title.includes(value) && !trace.step(step.n).input.text.includes(value), step.title);
    }
    finally {
        rmTemp(root);
    }
});

test("a repeat of denied shell output is withheld too", async () => {
    const value = "Quiet7Harbor";
    const root = mkTemp("mm-priv-");
    try {
        const output = f.user(`<bash-stdout>${value}</bash-stdout><bash-stderr></bash-stderr>`);
        const rows = [f.user("<bash-input>cat private/x</bash-input>"), output,
            f.user(`<bash-stdout>${value}</bash-stdout><bash-stderr></bash-stderr>`)];
        const trace = await buildTrace(f.writeSession(root, rows), { denyGlobs: ["**/private/**"], claudeRoot: root });
        assert.equal(trace.steps.length, 3);
        for (const step of trace.steps)
            assert.ok(!JSON.stringify([step, trace.step(step.n)]).includes(value), step.title);
    }
    finally {
        rmTemp(root);
    }
});

// A denied attachment, then replies that quote from it.
async function replies(content, texts) {
    const root = mkTemp("mm-quote-");
    try {
        const file = f.writeSession(root, [f.prompt("go"),
            f.attachment({ type: "file", filename: "/work/proj/.env", content }),
            ...texts.map((t) => f.user(t, { turnOrigin: { kind: "task-notification" } }))]);
        const trace = await buildTrace(file, { denyGlobs: [], claudeRoot: root });
        return texts.map((_, i) => trace.step(i + 1).input.withheld);
    }
    finally {
        rmTemp(root);
    }
}

test("only the first 200 characters of a denied line are needed to know a quote", async () => {
    const line = Array.from({ length: 80 }, (_, i) => `v${i}`).join(" ");
    assert.deepEqual(await replies(line, [`see ${line.slice(0, 220)}`]), [true]);
});

test("each line compared costs more than its length, and a later small text is still checked", async () => {
    const content = Array.from({ length: 100 }, (_, i) => `abcdefgh${i}x`).join("\n");
    assert.deepEqual(await replies(content, ["abcdefgh ".repeat(8000), "abcdefgh and nothing else"]), [true, false]);
});

test("every output row of a denied ! command is withheld, until something else is said", async () => {
    const root = mkTemp("mm-bang-");
    try {
        const sent = ["<bash-input>cat .env >&2</bash-input>", "<bash-stdout>x</bash-stdout>",
            "<bash-stderr>plain body line here</bash-stderr>", "<bash-stderr>second error line</bash-stderr>"];
        const blob = f.blob("user", sent.map((t) => f.text(t)));
        const file = f.writeSession(root, [...sent.map((t) => f.prompt(t)), blob.row, f.request("r", [blob.hash]),
            f.assistant([f.text("done")], { requestRef: "r" }), f.prompt("<bash-stderr>unrelated words</bash-stderr>")]);
        const trace = await buildTrace(file, { denyGlobs: ["**/.env"], claudeRoot: root });
        const all = JSON.stringify([trace.steps, trace.steps.map((s) => trace.step(s.n)),
            trace.context(4).parts.map((p) => trace.entry(p.id))]);
        assert.ok(!all.includes("plain body line here") && !all.includes("second error line"));
        assert.ok(all.includes("unrelated words"));
    }
    finally {
        rmTemp(root);
    }
});

test("the empty output of a denied ! command does not withhold other empty outputs", async () => {
    const root = mkTemp("mm-bang-");
    try {
        const empty = "<bash-stdout></bash-stdout><bash-stderr></bash-stderr>";
        const file = f.writeSession(root, [f.prompt("<bash-input>source .env</bash-input>"), f.prompt(empty),
            f.prompt("<bash-input>mkdir build</bash-input>"), f.prompt(empty)]);
        const trace = await buildTrace(file, { denyGlobs: ["**/.env"], claudeRoot: root });
        assert.equal(trace.step(3).input.withheld, false);
        assert.equal(trace.steps[3].title, "Command output (empty)");
    }
    finally {
        rmTemp(root);
    }
});

test("messages between a denied ! command and its output do not end the decision", async () => {
    const root = mkTemp("mm-bang-");
    try {
        const between = [f.prompt("something else"), f.assistant([f.text("a reply")]), f.assistant([f.toolUse("t1", "Bash", { command: "ls" })]),
            f.attachment({ type: "queued_command", prompt: "queued words", origin: { kind: "human" } })];
        for (const row of between) {
            const file = f.writeSession(root, [f.prompt("<bash-input>cat .env</bash-input>"), row,
                f.prompt("<bash-stdout>plain body line here</bash-stdout>"), f.prompt("a notice"),
                f.prompt("<bash-stderr>second error line</bash-stderr>")]);
            const trace = await buildTrace(file, { denyGlobs: ["**/.env"], claudeRoot: root });
            const all = JSON.stringify([trace.steps, trace.steps.map((s) => trace.step(s.n))]);
            assert.ok(!all.includes("plain body line here") && !all.includes("second error line"), row.type);
        }
    }
    finally {
        rmTemp(root);
    }
});

test("a secret file, a denied path and what can't be read are denied, however the path is spelled", () => {
    const home = os.homedir();
    const privacy = { denyGlobs: ["/work/keys/**", "~/private/**", "agents/*.md"], claudeRoot: "/c/.claude" };
    const starts = ["", "/", "/work/", "/c/.claude/", "/C/.CLAUDE/", "~/", "$HOME/", "/x/${HOME}/", `${home}/`, "C:\\work\\", "./", "/work//./"];
    const under = (names) => starts.flatMap((start) => names.map((name) => start + name));
    for (const file of [...under([".env", ".env.local/x", "secrets", "secrets.yaml", "x/credentials.json", ".ssh/id_rsa", "server.PEM", ".npmrc",
        ".docker/config.json", ".zsh_history"]), "/proc/1/environ", "/work/keys/a", "C:\\work\\keys\\a", "/work/x/../keys/a", "~/private/a.md",
    "$HOME/private/a.md", `${home}/private/a.md`, "/c/.claude/agents/me.md", "/c/.claude", "/", 7, {}])
        assert.strictEqual(isDeniedPath(file, privacy), true, JSON.stringify(file));
    for (const file of [...under(["secrets.ts", "sealed-secrets.yaml", "src/app.js", "skills/one"]), "/work/keys", "/work/private/a.md",
        "/work/agents/me.md", undefined, null])
        assert.strictEqual(isDeniedPath(file, privacy), false, JSON.stringify(file));
    for (const broken of [{}, { denyGlobs: 7, claudeRoot: "/c" }, null])
        assert.strictEqual(isDeniedPath("src/app.js", broken), true, JSON.stringify(broken));
});
