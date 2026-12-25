"use strict";
// Made-up homes in temp folders only.
const { mkTemp, rmTemp } = require("./_setup.js");
const test = require("node:test");
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { buildFacts, buildFactsTrace, checkFacts, FactsError } = require("../dist/trace/facts.js");
const { checksOf } = require("../dist/trace/factsLog.js");
const { REASONS } = require("../dist/trace/factsCheck.js");
const { sessionFolders } = require("../dist/trace/findSession.js");
const { buildSteps } = require("../dist/trace/steps.js");
const { run: draw } = require("../dist/chip/draw.js");
const PANE_PROGRAM = path.join(__dirname, "..", "dist", "chip", "session.js");
const f = require("./_traceFixture.js");

const ID = f.SESSION_ID;
const LATER = () => Date.now() + 1e9;

async function world(run) {
    const top = mkTemp("mm-facts-");
    const at = (...names) => path.join(top, ...names);
    for (const dir of ["home/.claude/projects/-repo", "repo/.git/HEAD", "repo/src", "data", "plugin", "managed"])
        fs.mkdirSync(at(dir), { recursive: true });
    const env = { HOME: at("home"), CLAUDE_CONFIG_DIR: at("home/.claude"), CLAUDE_PLUGIN_DATA: at("data") };
    const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    Object.assign(process.env, env);
    const w = {
        at, env,
        projects: at("home/.claude/projects"),
        options: { dataRoot: at("data"), pluginRoot: at("plugin"), env, home: at("home"), root: at("home/.claude"),
            managedDir: at("managed"), profileDirs: [], windowsDir: at("windows") },
        write(file, value) {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
            return file;
        },
        log: (file, rows) => w.write(file, rows.map((r) => typeof r === "string" ? r : JSON.stringify(r)).join("\n") + "\n"),
        main: at("home/.claude/projects/-repo", `${ID}.jsonl`),
        agent: (raw, ext = "jsonl") => at("home/.claude/projects/-repo", ID, "subagents", `agent-${raw}.${ext}`),
        build: (more) => buildFacts(w.main, w.projects, { ...w.options, ...more }),
        trace: (more) => buildFactsTrace(w.main, w.projects, { ...w.options, ...more }),
    };
    try {
        return await run(w);
    }
    finally {
        for (const [key, value] of Object.entries(before)) {
            if (value === undefined)
                delete process.env[key];
            else
                process.env[key] = value;
        }
        rmTemp(top);
    }
}

const usage = (input, cacheRead, cacheWrite, output) => ({ input_tokens: input, cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheWrite, output_tokens: output });

// Counted by hand: 3 requests, 12 steps.
function handRows(repo) {
    const file = `${repo}/src/a.js`;
    let second = 0;
    const stamp = (row) => ({ ...row, cwd: repo, timestamp: `2026-12-20T10:00:${String(second++).padStart(2, "0")}.000Z` });
    const say = (request, content) => f.assistant(content, { requestRef: `r${request}`, id: `m${request}`,
        usage: [usage(10, 100, 5, 20), usage(1, 200, 0, 7), usage(2, 300, 4, 9)][request - 1] });
    const call = (request, id, name, input) => say(request, [f.toolUse(id, name, input)]);
    return [
        f.prompt("Fix the limit"),
        say(1, [f.text("Reading it")]),
        call(1, "c1", "Read", { file_path: file }),
        f.toolResult("c1", "body"),
        call(2, "c2", "Bash", { command: "npm test" }),
        f.toolResult("c2", "Exit code 1\n1 failing", { isError: true }),
        call(2, "c3", "Edit", { file_path: file }),
        f.toolResult("c3", "done"),
        call(3, "c4", "Bash", { command: "rm -r build" }),
        f.toolResult("c4", "no", { isError: true, toolDenialKind: "permission-rule" }),
        call(3, "c5", "Bash", { command: `cd ${repo} && npm run -s lint` }),
        f.toolResult("c5", "clean"),
        call(3, "c6", "Agent", { prompt: "look around", subagent_type: "Explore" }),
        f.toolResult("c6", "found", { toolUseResult: { agentId: "aaa" } }),
        call(3, "c7", "mcp__server__thing", {}),
        f.toolResult("c7", "ok"),
        f.assistant([f.text("API Error: 529")], { isApiErrorMessage: true, apiErrorStatus: 529 }),
    ].map(stamp);
}

const agentRows = (repo, ...calls) => [f.user("Look around", { isSidechain: true, cwd: repo }),
    ...calls.flatMap(([id, name, input]) => [
        f.assistant([f.toolUse(id, name, input)], { requestRef: `q${id}`, usage: usage(3, 30, 0, 4), isSidechain: true,
            cwd: repo }),
        f.toolResult(id, "ok", { isSidechain: true, cwd: repo })])];

const metaOf = (fields) => ({ agentType: "Explore", spawnDepth: 1, finished: true,
    model: "claude-haiku-4-5-20251001", ...fields });

// main -> aaa -> bbb, and ccc whose parent nothing tells.
function handSession(w) {
    const repo = w.at("repo");
    w.log(w.main, handRows(repo));
    w.log(w.agent("aaa"), agentRows(repo, ["d1", "Read", { file_path: `${repo}/src/b.js` }],
        ["d2", "Read", { file_path: `${repo}/src/a.js` }], ["d3", "Agent", { prompt: "deeper" }]));
    w.write(w.agent("aaa", "meta.json"), metaOf({ toolUseId: "c6" }));
    w.log(w.agent("bbb"), agentRows(repo, ["e1", "Grep", { pattern: "x", path: `${repo}/src` }]));
    w.write(w.agent("bbb", "meta.json"), metaOf({ agentType: "my-own-agent", toolUseId: "d3", parentAgentId: "aaa",
        stoppedByUser: true }));
    w.log(w.agent("ccc"), agentRows(repo));
    w.write(w.agent("ccc", "meta.json"), metaOf({ toolUseId: "nowhere", finished: undefined }));
}

test("counts a hand-made session", () => world(async (w) => {
    handSession(w);
    const overview = await w.build({ now: LATER() });
    assert.strictEqual(overview.version, 1);
    assert.strictEqual(overview.factsOnly, true);
    assert.deepStrictEqual(overview.session, { id: ID, title: null, goal: null, running: false });
    const [main, a, b, c] = overview.agents;
    assert.deepStrictEqual(overview.agents.map((x) => [x.id, x.parentId, x.depth, x.linkLabel, x.status, x.type]), [
        ["main", null, 0, "logged", "unknown", null],
        ["agent 1", "main", 1, "logged", "finished", "Explore"],
        ["agent 2", "agent 1", 2, "logged", "stopped", null],
        ["agent 3", null, null, "unknown", "unknown", "Explore"]]);
    assert.strictEqual(main.steps, 12);
    assert.strictEqual(main.requests, 3);
    assert.deepStrictEqual(main.tokens, { input: 13, cacheRead: 600, cacheWrite: 9, output: 36 });
    assert.deepStrictEqual(main.context, { totalTokens: 306 });
    assert.deepStrictEqual(main.tools, [
        { name: "Read", calls: 1, errors: 0, denials: 0 },
        { name: "Bash", calls: 3, errors: 1, denials: 1 },
        { name: "Edit", calls: 1, errors: 0, denials: 0 },
        { name: "Agent", calls: 1, errors: 0, denials: 0 },
        { name: "MCP tools", calls: 1, errors: 0, denials: 0 }]);
    assert.deepStrictEqual(main.errors, [{ n: 4, title: "Bash failed" }, { n: 11, title: "API error" }]);
    assert.deepStrictEqual(main.checks, [{ n: 3, kind: "test", ok: false }, { n: 8, kind: "lint", ok: true }]);
    assert.deepStrictEqual(main.files, [{ path: "file 1", action: "read", label: "logged" },
        { path: "file 1", action: "edited", label: "logged" }]);
    assert.deepStrictEqual(a.files, [{ path: "file 2", action: "read", label: "logged" },
        { path: "file 1", action: "read", label: "logged" }]);
    assert.strictEqual(a.model, "claude-haiku-4-5");
    assert.strictEqual(main.model, null);
    assert.strictEqual(main.startedAt, "2026-12-20T10:00:00.000Z");
    assert.strictEqual(main.endedAt, "2026-12-20T10:00:16.000Z");
    assert.strictEqual(main.durationMs, 16000);
    assert.deepStrictEqual([b.requests, c.requests, c.tokens, c.context], [1, 0, null, null]);
    assert.deepStrictEqual([main.goal, main.report, main.commits, overview.conflicts, overview.claims],
        [null, null, [], [], []]);
    assert.strictEqual(checkFacts(overview), overview);
}));

test("skills are counted, never named", () => world(async (w) => {
    const body = (name) => `Base directory for this skill: /skills/${name}\n\ntext`;
    w.log(w.main, [f.assistant([f.toolUse("s1", "Skill", { skill: "plugin:one" })]), f.toolResult("s1", "ok"),
        f.user(body("one")), f.user(body("two")),
        f.assistant([f.toolUse("s2", "Skill", { skill: "three" })]), f.toolResult("s2", "no", { isError: true })]);
    const [main] = (await w.build()).agents;
    assert.deepStrictEqual(main.skills, ["name not shown", "name not shown"]);
}));

test("a running session has no end", () => world(async (w) => {
    handSession(w);
    const overview = await w.build();
    assert.strictEqual(overview.session.running, true);
    assert.deepStrictEqual([overview.agents[0].endedAt, overview.agents[0].durationMs], [null, null]);
}));

test("the step list numbers the steps as the text trace does", () => world(async (w) => {
    const repo = w.at("repo");
    const extra = [f.summaryBoundary(10, 5), f.user("summary", { isCompactSummary: true }),
        f.user("[Request interrupted by user]"), f.user("notice", { origin: { kind: "task-notification" } }),
        f.user("meta only", { isMeta: true }), f.user("Base directory for this skill: /s/x\n\nbody"),
        f.attachment({ type: "queued_command", prompt: "next", origin: { kind: "human" } }),
        f.user("sidechain", { isSidechain: true })];
    const rows = [...handRows(repo), ...extra];
    w.log(w.main, rows);
    const trace = await w.trace();
    const shape = (s) => [s.n, s.type];
    assert.deepStrictEqual(trace.steps.map(shape), buildSteps(rows).steps.map(shape));
    assert.deepStrictEqual(trace.steps[3], { n: 3, type: "tool", time: "2026-12-20T10:00:04.000Z", tool: "Bash",
        failed: true });
    assert.deepStrictEqual(trace.steps.filter((s) => s.failed).map((s) => s.n), [3, 4, 6, 7, 11]);
    assert.deepStrictEqual(trace.session, { id: ID, running: true });
}));

test("a check is ok only when the command's result says so", () => {
    const of = (command) => checksOf(command).map((c) => [c.kind, c.passes, c.fails]);
    assert.deepStrictEqual(of("npm test"), [["test", true, true]]);
    assert.deepStrictEqual(of("cd a && CI=1 node --test tests/x.js 2>&1"), [["test", true, false]]);
    assert.deepStrictEqual(of("npm test | tail -5"), [["test", false, false]]);
    assert.deepStrictEqual(of("npm test; echo done"), [["test", false, false]]);
    assert.deepStrictEqual(of("true || pytest"), [["test", false, false]]);
    assert.deepStrictEqual(of("npm run lint && npm run build"), [["lint", true, false], ["build", true, false]]);
    assert.deepStrictEqual(of("echo npm test"), []);
});

test("sessionFolders returns the folders, the first one first", () => world(async (w) => {
    w.log(w.main, [f.user("a", { cwd: "/one" }), "broken", f.user("b", { cwd: "relative" }),
        f.user("c", { cwd: "/two" }), f.user("d", { cwd: "/one" })]);
    assert.deepStrictEqual(await sessionFolders(w.main), ["/one", "/two"]);
}));

test("broken lines and skipped files are counted in fixed words", () => world(async (w) => {
    w.log(w.main, [f.prompt("a"), "{broken", f.prompt("b")]);
    fs.appendFileSync(w.main, "{half");
    w.log(w.agent("main"), []);
    w.log(w.agent("x.y"), []);
    fs.symlinkSync(w.main, w.agent("link"));
    const overview = await w.build();
    assert.strictEqual(overview.agents.length, 1);
    assert.deepStrictEqual(overview.notices.slice(-3), ["3 agent files were skipped.",
        "A log could not be read in full, so its numbers are unknown.", "1 log line could not be read."]);
}));

test("a log that can't be read in full gives unknown numbers", () => world(async (w) => {
    handSession(w);
    fs.chmodSync(w.agent("aaa"), 0);
    const overview = await w.build();
    const a = overview.agents.find((x) => x.type === "Explore" && x.parentId === "main");
    assert.deepStrictEqual([a.access, a.steps, a.tokens, a.tools, a.files, a.checks], ["open", null, null, null, null, null]);
    assert.ok(overview.notices.includes("A log could not be read in full, so its numbers are unknown."));
    // The chip draws unknown lists too.
    let drawn = "";
    const sink = { isTTY: false, columns: 100, write: (chunk) => (drawn += chunk) };
    draw(["--overview", w.write(w.at("overview.json"), overview), "--agent", a.id], { stdout: sink, env: {} }, sink);
    assert.match(drawn, /unknown/);
}));

// Every log opened while fn runs.
async function opened(w, fn) {
    const real = fs.promises.open;
    const seen = [];
    fs.promises.open = (file, ...rest) => {
        seen.push(path.relative(w.projects, file));
        return real(file, ...rest);
    };
    try {
        return { result: await fn().catch((err) => err), seen };
    }
    finally {
        fs.promises.open = real;
    }
}
const config = (w, value) => w.write(w.at("data", "config.jsonc"), value);
const settings = (w, value) => w.write(w.at("home/.claude/settings.json"), value);
const inAgents = (seen) => seen.filter((p) => p.endsWith(".jsonl") && p.includes("subagents")).map((p) => path.basename(p));
const MAIN = path.join("-repo", `${ID}.jsonl`);

async function refused(w, reason, seenWanted) {
    for (const build of [w.build, w.trace]) {
        const { result, seen } = await opened(w, () => build());
        assert.ok(result instanceof FactsError, String(result));
        assert.strictEqual(result.reason, reason);
        assert.strictEqual(result.message, REASONS[reason]);
        assert.deepStrictEqual(seen, seenWanted);
    }
}

test("an excluded session ID opens nothing", () => world(async (w) => {
    handSession(w);
    config(w, { trace: { exclude: { sessions: [ID.slice(0, 8)] } } });
    await refused(w, "excluded", []);
}));

test("an excluded project's session is read for its folders only", () => world(async (w) => {
    handSession(w);
    config(w, { trace: { exclude: { projects: [w.at("repo")] } } });
    await refused(w, "excluded", [MAIN]);
}));

test("with reading off or unusable settings nothing is opened", () => world(async (w) => {
    handSession(w);
    config(w, { read: { transcripts: false } });
    await refused(w, "settings", []);
    config(w, "{");
    await refused(w, "settings", []);
    fs.rmSync(w.at("data", "config.jsonc"));
    settings(w, "{");
    await refused(w, "blocked", []);
    settings(w, { permissions: { deny: [`Read(/${w.main})`] } });
    await refused(w, "blocked", []);
}));

test("an excluded agent, its children and unplaced agents are never opened", () => world(async (w) => {
    handSession(w);
    config(w, { trace: { exclude: { agents: ["agent-aaa"] } } });
    const { result, seen } = await opened(w, () => w.build());
    // ccc has a type but no parent that can be found.
    assert.deepStrictEqual(inAgents(seen), []);
    assert.deepStrictEqual(result.agents.map((a) => [a.id, a.parentId, a.access, a.type, a.status, a.steps]), [
        ["main", null, "open", null, "running", 12],
        ["agent 1", "main", "excluded", null, null, null],
        ["agent 2", "agent 1", "excluded", null, null, null],
        ["agent 3", null, "excluded", null, null, null]]);
}));

test("excluding a type leaves the other agents open", () => world(async (w) => {
    handSession(w);
    w.write(w.agent("aaa", "meta.json"), metaOf({ agentType: "general-purpose", toolUseId: "c6" }));
    config(w, { trace: { exclude: { agents: ["my-own-agent"] } } });
    const { seen } = await opened(w, () => w.build());
    assert.deepStrictEqual(inAgents(seen), ["agent-aaa.jsonl"]);
}));

test("a denied log is not opened", () => world(async (w) => {
    handSession(w);
    settings(w, { permissions: { deny: [`Read(/${w.agent("aaa")})`] } });
    const { result, seen } = await opened(w, () => w.build());
    assert.ok(!inAgents(seen).includes("agent-aaa.jsonl"));
    const row = result.agents[1];
    assert.deepStrictEqual([row.access, row.type, row.steps, row.tools], ["denied", null, null, []]);
}));

test("a session outside the projects folder is refused", () => world(async (w) => {
    const file = w.log(w.at("elsewhere.jsonl"), [f.prompt("x")]);
    await assert.rejects(() => buildFacts(file, w.projects, w.options), { reason: "no-log" });
}));

// ---------------------------------------------------------------- the attack

// Letters and digits mixed, so no 6 of them in a row are metamorph's own words.
function secrets() {
    const planted = [];
    const next = () => {
        const hex = crypto.createHash("sha256").update(`secret ${planted.length}`).digest("hex").slice(0, 10);
        planted.push(`Zq${hex.replace(/(..)/g, "$1W")}`);
        return planted.at(-1);
    };
    // Digits alone, long enough that no time or count of the output holds 6 of them in a row.
    const digits = (length = 14) => {
        const hex = crypto.createHash("sha256").update(`digits ${planted.length}`).digest("hex");
        planted.push(`9${BigInt(`0x${hex}`).toString().slice(0, length - 1)}`);
        return planted.at(-1);
    };
    return { planted, next, digits };
}

function attackSession(w, s, digits) {
    const repo = w.at("repo");
    const main = w.at("home/.claude/projects", s(), `${s()}.jsonl`);
    const stamp = () => ({ cwd: `/${s()}/${s()}`, timestamp: s(), uuid: s(), sessionId: s(), version: s(), [s()]: s() });
    const bad = () => ({ input_tokens: digits(), cache_read_input_tokens: digits(), cache_creation_input_tokens: digits(),
        output_tokens: digits(), [s()]: s() });
    const assistant = (content, extra = {}) => ({ type: "assistant", ...stamp(), requestRef: s(), requestId: s(),
        message: { id: s(), role: s(), model: `claude-${s()}-4`, usage: bad(), content }, ...extra });
    const call = (id, name, input) => assistant([{ type: "tool_use", id, name, input, [s()]: s() }]);
    const result = (id, extra = {}, isError = false) => ({ type: "user", ...stamp(), ...extra,
        toolUseResult: { agentId: s(), [s()]: s() },
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: s(), is_error: isError }] } });
    const pair = (name, input, extra, isError) => {
        const id = s();
        return [call(id, name, input), result(id, extra, isError)];
    };
    const rows = (damaged) => [
        { type: "user", ...stamp(), promptSource: "typed", origin: { kind: "human" }, message: { role: s(), content: s() } },
        ...pair(s(), { [s()]: s() }),
        ...pair(`mcp__${s()}__${s()}`, { [s()]: s() }, {}, true),
        ...pair("Read", { file_path: `/${s()}/${s()}` }),
        ...pair("Bash", { command: `npm test ${s()}`, description: s() }),
        ...pair("Bash", { command: `cat ${s()} && ${s()} run build` }),
        ...pair("Skill", { skill: `${s()}:${s()}` }),
        ...pair("Agent", { prompt: s(), subagent_type: s() }),
        ...pair("Edit", { file_path: s() }, { toolDenialKind: s() }),
        assistant([{ type: "text", text: s() }]),
        assistant([{ type: s(), text: s() }], { isApiErrorMessage: true, apiErrorType: s(), error: s() }),
        { type: "system", subtype: "compact_boundary", ...stamp(), compactMetadata: { preTokens: digits() } },
        { type: "attachment", ...stamp(), attachment: { type: "queued_command", prompt: s(), origin: { kind: s() } } },
        { type: "user", ...stamp(), message: { content: `Base directory for this skill: /${s()}/${s()}\n${s()}` } },
        { type: "ai-title", aiTitle: s() },
        { type: s(), [s()]: s() },
        // The only rows with a usable folder and time.
        { ...f.user(s()), cwd: repo, timestamp: "2026-12-20T10:00:00.000Z" },
        ...(damaged ? [`{"type":"user","${s()}":`, s(), `"${s()}"`] : []),
    ];
    w.log(main, rows(false));
    const dir = path.join(main.slice(0, -".jsonl".length), "subagents");
    for (const meta of [
        { agentType: s(), description: s(), toolUseId: s(), parentAgentId: s(), model: s(), [s()]: s() },
        { agentType: "Explore", description: s(), model: `claude-opus-${s()}`, parentAgentId: "main", spawnDepth: digits() },
        { agentType: "Plan", model: `claude-sonnet-4-${digits(8)}`, parentAgentId: "main" }]) {
        const raw = s();
        // The last agent's log is whole, so that its numbers leave too.
        w.log(path.join(dir, `agent-${raw}.jsonl`), rows(meta.agentType !== "Plan"));
        w.write(path.join(dir, `agent-${raw}.meta.json`), meta);
    }
    w.log(path.join(dir, `agent-${s()}.jsonl`), [s()]);
    w.write(path.join(dir, `agent-${s()}.meta.json`), s());
    w.log(path.join(dir, `agent-${s()} ${s()}.jsonl`), []);
    w.write(path.join(dir, s()), s());
    return main;
}

function assertClean(text, planted, what) {
    const lower = text.toLowerCase();
    for (const secret of planted) {
        for (let i = 0; i + 6 <= secret.length; i++)
            assert.ok(!lower.includes(secret.slice(i, i + 6).toLowerCase()), `${what} holds part of a planted secret`);
    }
}

test("attack: no output holds any 6 characters of a planted secret", () => world(async (w) => {
    const { planted, next, digits } = secrets();
    const main = attackSession(w, next, digits);
    const overview = await buildFacts(main, w.projects, w.options);
    const trace = await buildFactsTrace(main, w.projects, w.options);
    // The session was really read.
    assert.strictEqual(overview.agents.length, 5);
    assert.ok(overview.agents.some((a) => a.model === "claude-sonnet-4"), "the dated model was not read");
    assert.ok(overview.agents[0].steps > 15 && overview.agents[0].files.length > 0, "main was not read");
    assert.deepStrictEqual([overview.session.id, overview.agents[0].tokens], ["session", null]);
    assertClean(JSON.stringify(overview), planted, "the overview");
    assertClean(JSON.stringify(trace), planted, "the step list");

    const file = w.write(w.at("overview.json"), overview);
    let drawn = "";
    const sink = { isTTY: false, columns: 100, write: (chunk) => (drawn += chunk) };
    draw(["--overview", file], { stdout: sink, env: {} }, sink);
    assert.ok(drawn.length > 100, drawn);
    assertClean(drawn, planted, "the drawing");

    // What a failure says, and what a process that builds it prints.
    const child = `const f = require(${JSON.stringify(require.resolve("../dist/trace/facts.js"))});
        const [main, projects, options] = JSON.parse(process.argv[1]);
        f.buildFacts(main, projects, options).then((o) => console.log(JSON.stringify(o)));`;
    const out = spawnSync(process.execPath, ["-e", child, JSON.stringify([main, w.projects, w.options])],
        { encoding: "utf8", env: { ...process.env, ...w.env } });
    assert.ok(out.stdout.length > 100, out.stderr);
    assertClean(out.stdout + out.stderr, planted, "the child's output");

    // A settings file that is broken, in a folder whose name is a secret: metamorph's own error names it.
    const dataRoot = w.at(next());
    w.write(path.join(dataRoot, "config.jsonc"), `{"trace": ${next()}`);
    for (const bad of [main, `${main}${next()}`, w.at(next())]) {
        const err = await buildFacts(bad, w.projects, { ...w.options, dataRoot }).catch((e) => e);
        assert.ok(err instanceof FactsError);
        assertClean(`${err.message}\n${err.stack}`.replaceAll(w.at(), ""), planted, "an error");
    }
}));

// ---------------------------------------------------------------- the closed vocabulary

const PLANTED = "Zq7WsecretW9k";

// Every way to plant one string in the tree: at each value, as a new key, and as one more item.
function* planted(tree, where = "tree") {
    for (const key of Object.keys(tree)) {
        const value = tree[key];
        tree[key] = PLANTED;
        yield `${where}.${key}`;
        tree[key] = value;
        if (value !== null && typeof value === "object")
            yield* planted(value, `${where}.${key}`);
    }
    if (Array.isArray(tree)) {
        tree.push(PLANTED);
        yield `${where}[+]`;
        tree.pop();
    }
    else {
        tree[PLANTED] = null;
        yield `${where}{key}`;
        delete tree[PLANTED];
    }
}

test("checkFacts refuses a planted string at every place in the tree", () => world(async (w) => {
    handSession(w);
    w.log(w.agent("ddd"), agentRows(w.at("repo")));
    config(w, { trace: { exclude: { agents: ["agent-ddd"] } } });
    for (const tree of [await w.build({ now: LATER() }), await w.trace()]) {
        let places = 0;
        for (const place of planted(tree)) {
            places += 1;
            assert.throws(() => checkFacts(tree), (err) => err instanceof FactsError && !err.message.includes(PLANTED), place);
        }
        assert.ok(places > 50);
        checkFacts(tree);
    }
}));

test("checkFacts refuses what only looks like its words", () => {
    const bad = [{ model: "claude-opus-4-20250101" }, { model: "claude-opus-123" }, { path: "file 1 x" },
        { path: "/etc/passwd" }, { title: "Secret failed" }, { name: "mcp__a__b" }, { name: "constructor" },
        { time: "2019-01-01T00:00:00.000Z" }, { time: "2026-01-01" }, { steps: -1 }, { steps: 1.5 }, { steps: NaN },
        { steps: undefined }, { goal: "Bash" }, { commits: [null] }, { commits: {} }, { id: "agent 0" }, { id: "agent-1" },
        { parentId: ID }, JSON.parse('{"__proto__": 1}'), { constructor: 1 }, { notices: ["1 agent file was skipped. x"] },
        { toJSON: () => PLANTED }, { steps: new Date() }];
    for (const tree of bad)
        assert.throws(() => checkFacts(tree), FactsError, JSON.stringify(Object.keys(tree)));
    assert.throws(() => checkFacts("main"), FactsError);
});

// ---------------------------------------------------------------- the pane's program

const BLOCK_IDS = ["goal", "context", "skills", "tools", "files", "errors", "result"];
const pane = (w, ...args) => spawnSync(process.execPath, [PANE_PROGRAM, ...args],
    { env: { PATH: process.env.PATH, ...w.env }, encoding: "utf8", cwd: w.at() });
const drawnFor = (w, log) => pane(w, "--json", "--log", log, "--columns", "64", "--rows", "32", "--pixels", "512x512");

test("pane program: one read draws every block of the chip, from the facts", () => world(async (w) => {
    handSession(w);
    const out = drawnFor(w, w.main);
    assert.strictEqual(out.status, 0, out.stderr);
    const made = JSON.parse(out.stdout);
    assert.deepStrictEqual(Object.keys(made.frames), BLOCK_IDS);
    for (const frame of Object.values(made.frames)) {
        assert.ok(frame.png.startsWith("iVBOR"));
        assert.strictEqual(Buffer.from(frame.cells, "base64").length, 64 * 32 * 12);
    }
    assert.notStrictEqual(made.frames.goal.cells, made.frames.tools.cells);
    assert.deepStrictEqual(made.labels.map((l) => l.id), BLOCK_IDS);
    assert.strictEqual(made.labels[0].sentence, "not shown");
    for (const { col, row, picture } of made.labels)
        assert.ok([col, row, picture.col, picture.row].every((n) => Number.isInteger(n) && n >= 0 && n < 64));
    assert.ok(typeof made.status === "string" && Array.isArray(made.notices));
}));

test("pane program: --show prints the facts of a session found by its ID", () => world(async (w) => {
    handSession(w);
    const out = pane(w, "--show", "--session", ID);
    assert.strictEqual(out.status, 0, out.stderr);
    assert.ok(out.stdout.startsWith("This session: facts only, no text from the log\n"), out.stdout);
    assert.match(out.stdout, /GOAL/);
}));

test("pane program: why a session can't be shown is a reason, never an error's words", () => world(async (w) => {
    const reason = (out) => {
        assert.deepStrictEqual([out.status, out.stderr], [0, ""]);
        return JSON.parse(out.stdout).reason;
    };
    assert.strictEqual(reason(drawnFor(w, w.main)), "no-log");
    handSession(w);
    assert.strictEqual(reason(drawnFor(w, w.write(w.at("elsewhere.jsonl"), "{}\n"))), "no-log");
    config(w, { trace: { exclude: { sessions: [ID] } } });
    assert.strictEqual(reason(drawnFor(w, w.main)), "excluded");
    assert.strictEqual(pane(w, "--show", "--session", ID).stdout,
        `This session: facts only, no text from the log\n${REASONS.excluded}\n`);
    config(w, { read: { transcripts: "off" } });
    assert.strictEqual(reason(drawnFor(w, w.main)), "settings");
}));

test("pane program: a rule of the running session closes it, here and in the terminal view after", () => world(async (w) => {
    handSession(w);
    const live = { rules: [{ behavior: "deny", rule: `Read(/${w.main})`, source: "session" }], directories: [] };
    const out = spawnSync(process.execPath, [PANE_PROGRAM, "--json", "--log", w.main, "--columns", "64", "--rows", "32",
        "--pixels", "512x512"], { env: { PATH: process.env.PATH, ...w.env }, input: JSON.stringify(live), encoding: "utf8" });
    assert.deepStrictEqual(JSON.parse(out.stdout), { reason: "blocked" }, out.stderr);
    assert.strictEqual(pane(w, "--show", "--session", ID).stdout,
        `This session: facts only, no text from the log\n${REASONS.blocked}\n`);
}));

test("pane program: it gives up after its time limit", () => world(async () => {
    const { main } = require(PANE_PROGRAM);
    let printed = "";
    const stdout = { write: (chunk) => (printed += chunk) };
    // The read below never answers, so no session is needed.
    await main(["--json", "--log", "/x.jsonl", "--columns", "64", "--rows", "32", "--pixels", "512x512"],
        { read: () => new Promise(() => {}), limit: 5, stdout });
    assert.deepStrictEqual(JSON.parse(printed), { reason: "slow" });
}));

test("pane program: a bad argument is refused with the usage line only", () => world(async (w) => {
    for (const args of [[], ["--json", "--log", "relative.jsonl"], ["--show", "--session", "../x"], ["--json", "--SECRET"]]) {
        const out = pane(w, ...args);
        assert.strictEqual(out.status, 1, args.join(" "));
        assert.match(out.stderr, /^usage: session\.js [^\n]*\n$/);
        assert.strictEqual(out.stdout, "");
    }
}));

test("attack: the pane's program passes on no 6 characters of a planted secret", () => world(async (w) => {
    const { planted, next, digits } = secrets();
    const main = attackSession(w, next, digits);
    const out = drawnFor(w, main);
    assert.strictEqual(out.status, 0, out.stderr);
    const made = JSON.parse(out.stdout);
    assert.ok(made.labels.find((l) => l.id === "tools").number > 0, "the session was not read");
    // The pictures are pixels; base64 could spell six characters of a secret by chance.
    delete made.frames;
    assertClean(JSON.stringify(made) + out.stderr, planted, "the pane program");
    const shown = pane(w, "--show", "--log", main);
    assert.strictEqual(shown.status, 0, shown.stderr);
    assert.ok(shown.stdout.length > 100);
    assertClean(shown.stdout + shown.stderr, planted, "the terminal view");
}));

test("words inside quotes or a heredoc, and help or version calls, are no checks", () => {
    for (const command of ['git commit -m "fix: lint && npm test"', 'echo "a && npm test"', 'echo "run; npm test"',
        'git commit -m "fix && npm test"', "cat > notes <<'EOF'\nnpm test\nEOF", '"npm test"', "ls # && npm test"])
        assert.deepStrictEqual(checksOf(command), [], command);
    for (const command of ["npm test --help", "eslint --version", "grep -rn x . && pytest --version"])
        unknown(command);
    const of = (command) => checksOf(command).map((c) => [c.kind, c.passes, c.fails]);
    assert.deepStrictEqual(of('CI="a b" npm test\n'), [["test", true, true]]);
    assert.deepStrictEqual(of("npm run lint &&\nnpm test > out.txt 2>&1"), [["lint", true, false], ["test", true, false]]);
    assert.deepStrictEqual(of("(npm test) || true"), [["test", false, false]]);
});

test("a synthetic reply is a step but no request", () => world(async (w) => {
    const synthetic = f.assistant([f.text("No response requested.")], { requestRef: "r2", id: "m2",
        usage: usage(0, 0, 0, 0) });
    synthetic.message.model = "<synthetic>";
    w.log(w.main, [f.assistant([f.text("done")], { requestRef: "r1", id: "m1", usage: usage(10, 100, 5, 7) }),
        synthetic]);
    const [main] = (await w.build()).agents;
    assert.deepStrictEqual([main.steps, main.requests, main.context], [2, 1, { totalTokens: 115 }]);
}));

test("rows of one request are counted once, also when only one has its requestRef", () => world(async (w) => {
    const row = (requestRef) => ({ ...f.assistant([f.text("a")], { id: "m1", usage: usage(10, 100, 5, 7) }),
        requestRef, requestId: "q" });
    w.log(w.main, [row("r1"), row(undefined)]);
    const [main] = (await w.build()).agents;
    assert.deepStrictEqual([main.requests, main.tokens], [1, { input: 10, cacheRead: 100, cacheWrite: 5, output: 7 }]);
}));

test("only an ISO time counts as a time", () => world(async (w) => {
    w.log(w.main, ["PIN-2044", "secret 2077", "code 7/4/2031 19:45"]
        .map((timestamp) => ({ ...f.prompt("a"), timestamp })));
    const [main] = (await w.build()).agents;
    assert.deepStrictEqual([main.steps, main.startedAt], [3, null]);
}));

test("a linked subagents folder is said to be not listed", () => world(async (w) => {
    w.log(w.main, [f.prompt("a")]);
    w.log(w.at("elsewhere", "agent-x.jsonl"), [f.prompt("b")]);
    fs.mkdirSync(w.main.slice(0, -".jsonl".length));
    fs.symlinkSync(w.at("elsewhere"), path.dirname(w.agent("x")));
    const overview = await w.build();
    assert.strictEqual(overview.agents.length, 1);
    assert.ok(overview.notices.includes("The subagent logs could not be listed."));
}));

test("a command that had not finished says nothing about its check", () => world(async (w) => {
    const run = (id, toolUseResult) => [f.assistant([f.toolUse(id, "Bash", { command: "npm test" })]),
        f.toolResult(id, "", { toolUseResult })];
    w.log(w.main, [...run("a", { backgroundTaskId: "b1", backgroundedByUser: true }), ...run("b", { interrupted: true }),
        ...run("c", { interrupted: false })]);
    const [main] = (await w.build()).agents;
    assert.deepStrictEqual(main.checks.map((c) => c.ok), [null, null, true]);
}));

test("a damaged line makes that agent's numbers unknown", () => world(async (w) => {
    handSession(w);
    fs.appendFileSync(w.agent("aaa"), "{broken\n");
    const overview = await w.build();
    const [main, a] = overview.agents;
    assert.strictEqual(main.steps, 12);
    assert.deepStrictEqual([a.access, a.parentId, a.steps, a.requests, a.tools, a.errors, a.checks],
        ["open", "main", null, null, null, null, null]);
    assert.ok(overview.notices.includes("A log could not be read in full, so its numbers are unknown."));
    fs.appendFileSync(w.main, "{broken\n");
    assert.strictEqual((await w.trace()).steps, null);
}));

test("a cut last line is excused only while the log is still being written", () => world(async (w) => {
    w.log(w.main, [f.prompt("a")]);
    fs.appendFileSync(w.main, "{half");
    assert.strictEqual((await w.build()).agents[0].steps, 1);
    assert.strictEqual((await w.trace()).steps.length, 1);
    assert.strictEqual((await w.build({ now: LATER() })).agents[0].steps, null);
    assert.strictEqual((await w.trace({ now: LATER() })).steps, null);
}));

test("a short help or version flag, and a command too long to judge, say nothing", () => {
    for (const command of ["tsc -v", "npx tsc -h", "eslint -v", "eslint -h", "pytest -h", "pytest -V",
        "python -m pytest --collect-only", "jest -v", "jest --listTests", "npx vitest -v", "cargo test -h"])
        unknown(command);
    const of = (command) => checksOf(command).map((c) => [c.kind, c.passes, c.fails]);
    assert.deepStrictEqual(of("pytest -v"), [["test", true, true]]);
    assert.deepStrictEqual(of("go test -v ./..."), [["test", true, true]]);
    assert.deepStrictEqual(of(`npm test -- ${"a ".repeat(5000)}|| true`), [["test", false, false]]);
});

test("a requestRef seen with its message.id stands for that request alone too", () => world(async (w) => {
    const row = (requestRef, id) => {
        const made = f.assistant([f.text("a")], { usage: usage(10, 100, 5, 7) });
        made.requestRef = requestRef;
        made.requestId = undefined;
        made.message.id = id;
        return made;
    };
    w.log(w.main, [row(undefined, "m1"), row("r1", "m1"), row("r1", undefined)]);
    const [main] = (await w.build()).agents;
    assert.deepStrictEqual([main.requests, main.tokens.output], [1, 7]);
}));

test("a tool-call row that is in the log twice is one call", () => world(async (w) => {
    const call = { ...f.assistant([f.toolUse("c1", "Bash", { command: "npm test" })]), uuid: "u1" };
    w.log(w.main, [call, call, f.toolResult("c1", "Exit code 1\n1 failing", { isError: true })]);
    const [main] = (await w.build()).agents;
    assert.deepStrictEqual(main.tools, [{ name: "Bash", calls: 1, errors: 1, denials: 0 }]);
    assert.deepStrictEqual([main.checks.map((c) => c.ok), main.errors.map((e) => e.title)], [[false], ["Bash failed"]]);
}));

test("a damaged row before the first folder leaves that folder unknown", () => world(async (w) => {
    handSession(w);
    const rows = fs.readFileSync(w.main, "utf8");
    fs.writeFileSync(w.main, `{"cwd":"cut\n${JSON.stringify(f.user("a", { cwd: "/elsewhere" }))}\n${rows}`);
    assert.strictEqual((await sessionFolders(w.main))[0], undefined);
    config(w, { trace: { exclude: { projects: [w.at("repo")] } } });
    await refused(w, "excluded", [MAIN]);
    fs.rmSync(w.at("data", "config.jsonc"));
    // Without an exclusion it opens as before; the damage only leaves main's numbers unknown.
    assert.strictEqual((await w.build()).agents[0].access, "open");
}));

test("pane program: a named data folder without settings is said", () => world(async (w) => {
    handSession(w);
    const words = "No metamorph settings were found in CLAUDE_PLUGIN_DATA, so the defaults apply.";
    assert.ok(JSON.parse(drawnFor(w, w.main).stdout).notices.includes(words));
    assert.ok(pane(w, "--show", "--session", ID).stdout.includes(words));
    config(w, {});
    assert.ok(!JSON.parse(drawnFor(w, w.main).stdout).notices.includes(words));
}));

// Known to name a check, but in a form that may not have run it: neither passed nor failed.
function unknown(command) {
    for (const check of checksOf(command))
        assert.deepStrictEqual([check.passes, check.fails], [false, false], command);
}

test("only a known command with known options can pass or fail", () => {
    for (const command of ["cargo test --no-run", "pytest --co", "pytest --co -q", "go test -list .",
        "playwright test --list", "make test -n", "ctest -N", "npx vitest list", "jest --showConfig",
        "tsc --showConfig", "eslint --print-config x", "ruff -V", "ruff format .", "npm test --if-present",
        "npm test -- --co", "npm build", "npm lint", "npm run test:unit", "go test -run X ./...", "go test -count=0",
        "PYTEST_ADDOPTS=--co pytest", "MAKEFLAGS=-n make test", "npm test $ARGS", "npm test $(echo --co)",
        "tsc @options.txt", "pytest @args.txt", "exit 0; npm test", "exit 0 && npm test", "if true\nthen\nnpm test\nfi", "git commit -m x && npm test"]) {
        unknown(command);
    }
    const of = (command) => checksOf(command).map((c) => [c.kind, c.passes, c.fails]);
    for (const command of ["npm run -s lint", "yarn build", "node --test tests/x.test.js", "pytest -q tests/",
        "python3 -m unittest discover -v", "go test -v ./...", "go build ./...", "cargo clippy --all-targets",
        "cmake --build build", "docker build .", "npx tsc --noEmit", "eslint .", "ruff check src/", "make",
        "npx vitest run", "ctest --output-on-failure"])
        assert.deepStrictEqual(of(command).map((c) => c.slice(1)), [[true, true]], command);
    // A failure says something only about a command that stands alone.
    for (const command of ["cd nowhere && npm test", "timeout 5 npm test", "npm test > /nowhere/out"])
        assert.deepStrictEqual(of(command), [["test", true, false]], command);
});

test("only an error that says its exit code is a failed check", () => world(async (w) => {
    const results = ["Exit code 1\nboom", "<tool_use_error>Cancelled: parallel tool call errored</tool_use_error>",
        "<tool_use_error>InputValidationError: x</tool_use_error>", "PreToolUse:Bash hook error: blocked",
        "Request interrupted", "Exit code 127\nnot found", "Exit code 137"];
    w.log(w.main, results.flatMap((text, i) => [f.assistant([f.toolUse(`e${i}`, "Bash", { command: "npm test" })]),
        f.toolResult(`e${i}`, text, { isError: true })]));
    const [main] = (await w.build()).agents;
    assert.deepStrictEqual(main.checks.map((c) => c.ok), [false, null, null, null, null, null, null]);
}));

test("rows that a later row links are one request", () => world(async (w) => {
    const row = (id, requestRef, requestId) => {
        const made = f.assistant([f.text("a")], { usage: usage(100, 0, 0, 1) });
        Object.assign(made, { requestRef, requestId });
        made.message.id = id;
        return made;
    };
    const X = "m1", Y = "m2", R = "r1", S = "r2", Q = "q";
    const cases = [
        [[row(X), row(undefined, R), row(X, R)], 1],
        [[row(undefined, R), row(X), row(X, R)], 1],
        [[row(undefined, undefined, Q), row(X, undefined, Q)], 1],
        [[row(X, undefined, Q), row(undefined, undefined, Q)], 1],
        [[row(X, R), row(X, S), row(Y, S)], 2],
        [[row(X), row(Y), row(X, R), row(Y, R)], 2],
    ];
    for (const [rows, requests] of cases) {
        w.log(w.main, rows);
        const [main] = (await w.build()).agents;
        assert.deepStrictEqual([main.requests, main.tokens.input], [requests, 100 * requests], JSON.stringify(cases.findIndex((c) => c[0] === rows)));
    }
}));

test("a failed result that is in the log twice is one error", () => world(async (w) => {
    const result = f.toolResult("a", "Exit code 1", { isError: true });
    const orphan = f.toolResult("none", "Exit code 1", { isError: true });
    w.log(w.main, [f.assistant([f.toolUse("a", "Bash", { command: "ls" })]), result, result, orphan, orphan]);
    const [main] = (await w.build()).agents;
    assert.strictEqual(main.errors.length, 2);
}));

test("a row before the first folder that may have named one leaves it unknown", () => world(async (w) => {
    for (const first of [{ type: "user", cwd: 5 }, { type: "user", cwd: "rel" }, { cwd: null }, [{ cwd: "/x" }], 7,
        "null"]) {
        w.log(w.main, [first, f.user("a", { cwd: "/later" })]);
        assert.strictEqual((await sessionFolders(w.main))[0], undefined, JSON.stringify(first));
    }
    w.log(w.main, [{ type: "summary" }, "", f.user("a", { cwd: "/later" }), [1], { cwd: 5 }]);
    assert.deepStrictEqual(await sessionFolders(w.main), ["/later"]);
    w.log(w.main, ["{broken", f.user("a", { cwd: w.at("repo") })]);
    const { notices } = await w.build({ now: LATER() });
    assert.ok(notices.some((n) => n.startsWith("The folder this session ran in first is not known")), notices.join());
    assert.ok(!notices.some((n) => n.includes("is gone")));
}));

test("a shown agent name can't be a logged ID, so excluding it closes nothing", () => world(async (w) => {
    handSession(w);
    const access = async (name) => {
        config(w, { trace: { exclude: { agents: [name] } } });
        return (await w.build()).agents.slice(1).map((a) => [a.id, a.access]);
    };
    // As for a name no agent has: only the one of an unknown type is closed.
    assert.deepStrictEqual(await access("agent 1"), await access("no-such-agent"));
}));

test("a damaged last line that is complete is excused only while the log is recent", () => world(async (w) => {
    w.log(w.main, [f.prompt("a"), "{broken"]);
    assert.strictEqual((await w.build()).agents[0].steps, null);
}));

test("a followed session's agents keep their numbers when one is added", () => world(async (w) => {
    handSession(w);
    const agentNumbers = new Map();
    const named = async () => (await w.build({ agentNumbers })).agents.map((a) => [a.id, a.parentId, a.steps]);
    const before = await named();
    // Listed right after its parent, ahead of agents that were there first.
    w.log(w.agent("abc"), agentRows(w.at("repo")));
    w.write(w.agent("abc", "meta.json"), metaOf({ parentAgentId: "aaa" }));
    const after = await named();
    assert.strictEqual(after.length, before.length + 1);
    for (const [id, parentId, steps] of before)
        assert.deepStrictEqual(after.find((a) => a[0] === id), [id, parentId, steps], id);
    assert.ok(after.some((a) => a[0] === `agent ${before.length}`), "the new one takes the next number");
}));

test("silent options of npm and make keep a command a known check", () => {
    const of = (command) => checksOf(command).map((c) => [c.kind, c.passes, c.fails]);
    for (const [command, kind] of [["npm -s run test", "test"], ["npm --silent run -s lint", "lint"],
        ["make -s", "build"], ["make -s test", "test"], ["make -s build -s", "build"]])
        assert.deepStrictEqual(of(command), [[kind, true, true]], command);
});

test("a long row of silent options is judged at once", () => {
    const flags = " -s".repeat(3300);
    const started = process.hrtime.bigint();
    for (let i = 0; i < 10; i++) {
        for (const command of ["npm", "pnpm", "make", "make build"])
            checksOf(`${command}${flags} x`);
    }
    // 40 commands: seconds when two repeated groups stand side by side, about 0.2 s otherwise.
    assert.ok(process.hrtime.bigint() - started < 1_500_000_000n);
});

test("silent options before run keep a command of any package manager a known check", () => {
    for (const manager of ["pnpm", "yarn", "bun"]) {
        for (const command of [`${manager} -s run test`, `${manager} run --silent test`, `${manager} --silent test`])
            assert.deepStrictEqual(checksOf(command).map((c) => [c.kind, c.passes, c.fails]), [["test", true, true]],
                command);
    }
});

test("an agent whose log can't be found is said, not counted as none", () => world(async (w) => {
    const said = async () => (await w.build()).notices.includes("Some subagents have no log that could be read.");
    handSession(w);
    assert.strictEqual(await said(), false);
    // Named by the main log, with no file of its own.
    fs.renameSync(w.agent("aaa"), `${w.agent("aaa")}.away`);
    assert.strictEqual(await said(), true, "no file");
    fs.renameSync(`${w.agent("aaa")}.away`, w.agent("aaa"));
    // Logs one folder further down are not read.
    fs.mkdirSync(path.join(path.dirname(w.agent("aaa")), "workflows", "wf_1"), { recursive: true });
    assert.strictEqual(await said(), true, "a subfolder");
}));
