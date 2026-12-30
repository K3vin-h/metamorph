"use strict";
// Made-up homes in temp folders only.
const { mkTemp, rmTemp } = require("./_setup.js");
const test = require("node:test");
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { buildFacts, buildFactsTrace, buildSnapshot, checkFacts, stillAllowed, FactsError } = require("../dist/trace/facts.js");
const { checksOf } = require("../dist/trace/factsLog.js");
const { REASONS } = require("../dist/trace/factsCheck.js");
const { findSession, sessionFolders, mayOpenByEveryName, linkScan } = require("../dist/trace/findSession.js");
const { saveLiveRules } = require("../dist/trace/limits.js");
const f = require("./_traceFixture.js");

const { world } = f;

const ID = f.SESSION_ID;
const LATER = () => Date.now() + 1e9;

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
        f.toolResult(id, "ok", { isSidechain: true, cwd: repo })])]
    // After main's rows, as an agent that main started would be.
    .map((row, i) => ({ ...row, timestamp: `2026-12-20T10:00:${20 + i}.000Z` }));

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
    assert.strictEqual(overview.version, 2);
    assert.strictEqual(overview.factsOnly, true);
    assert.deepStrictEqual(overview.session, { id: ID, running: false });
    const [main, a, b, c] = overview.agents;
    assert.deepStrictEqual(overview.agents.map((x) => [x.id, x.parentId, x.depth, x.status, x.agentType, x.name]), [
        ["main", null, 0, "unknown", null, "main"],
        ["agent-1", "main", 1, "finished", "Explore", "Explore 1"],
        ["agent-2", "agent-1", 2, "stopped", null, "custom agent"],
        ["agent-3", null, null, "unknown", "Explore", "Explore 2"]]);
    // A result makes no step.
    assert.strictEqual(main.steps, 12);
    assert.strictEqual(main.requests, 3);
    assert.deepStrictEqual(main.tokens, { input: 13, cacheRead: 600, cacheWrite: 9, output: 36 });
    assert.deepStrictEqual([main.context, main.contexts], [306, [115, 201, 306]]);
    assert.deepStrictEqual(main.tools.map((t) => [t.tool, t.calls, t.failed, t.denied]).sort(), [["Agent", 1, 0, 0],
        ["Bash", 3, 1, 1], ["Edit", 1, 0, 0], ["MCP tools", 1, 0, 0], ["Read", 1, 0, 0]]);
    assert.deepStrictEqual(main.errors.map((e) => [e.n, e.tool]), [[5, "Bash"], [12, null]]);
    assert.deepStrictEqual(main.checks.map((c) => [c.n, c.kind, c.same, c.ok]), [[5, "test", 1, false],
        [9, "lint", 2, true]]);
    assert.deepStrictEqual(main.files, [{ file: 1, read: 1, edited: 1, first: 3, label: "logged" }]);
    assert.deepStrictEqual(a.files.map((x) => [x.file, x.read, x.edited]), [[1, 1, 0], [2, 1, 0]]);
    assert.strictEqual(a.model, "claude-haiku-4-5");
    assert.strictEqual(main.model, null);
    assert.strictEqual(overview.startedAt, "2026-12-20T10:00:00.000Z");
    assert.strictEqual(main.time.work + main.time.waitingForYou + main.time.waitingForAgents + main.time.unknown, 16000);
    assert.deepStrictEqual([b.requests, c.requests, c.tokens, c.context], [1, 0, null, null]);
}));

// Counts how often the user's settings are opened while run() builds, with a clock that moves on by step at each look.
async function settingsReads(w, step, run) {
    const { openSync } = fs;
    let reads = 0;
    let clock = 0;
    fs.openSync = (file, ...rest) => {
        reads += file === w.at("home/.claude/settings.json") ? 1 : 0;
        return openSync(file, ...rest);
    };
    // An assignment is refused on Node 18.
    const was = Object.getOwnPropertyDescriptor(performance, "now");
    Object.defineProperty(performance, "now", { configurable: true, value: () => clock += step });
    try {
        await run();
    }
    finally {
        fs.openSync = openSync;
        delete performance.now;
        if (was)
            Object.defineProperty(performance, "now", was);
    }
    return reads;
}

test("the rules are read again for the next agent only when a moment has passed", () => world(async (w) => {
    handSession(w);
    w.settings({ permissions: { deny: ["Read(/srv/x)"] } });
    for (let i = 0; i < 30; i++)
        w.log(w.agent(`x${i}`), agentRows(w.at("repo")));
    const quick = await settingsReads(w, 0, () => w.snapshot());
    assert.ok(quick < 10, `${quick} reads`);
    // Two looks at 33 agents each: the info file and the log.
    const slow = await settingsReads(w, 21, () => w.snapshot());
    assert.ok(slow >= 60, `${slow} reads`);
}));

test("a rule that comes while the logs are read closes the next ones, and the build is not answered from", () => world(async (w) => {
    handSession(w);
    const opened = new Set();
    const { open } = fs.promises;
    fs.promises.open = async (file, ...rest) => {
        const name = path.basename(String(file));
        opened.add(name);
        if (name === "agent-aaa.jsonl") {
            w.settings({ permissions: { deny: ["Read(~/.claude/projects/**)"] } });
            await new Promise((resolve) => setTimeout(resolve, 40));
        }
        return open(file, ...rest);
    };
    try {
        const kept = await w.snapshot();
        assert.deepStrictEqual([opened.has("agent-aaa.jsonl"), opened.has("agent-bbb.jsonl")], [true, false]);
        assert.strictEqual(stillAllowed(kept), "blocked");
    }
    finally {
        fs.promises.open = open;
    }
}));

test("skills that are not yours are counted, never named", () => world(async (w) => {
    const body = (name) => `Base directory for this skill: /skills/${name}\n\ntext`;
    w.log(w.main, [f.assistant([f.toolUse("s1", "Skill", { skill: "plugin:one" })]), f.toolResult("s1", "ok"),
        f.user(body("one")), f.user(body("two")),
        f.assistant([f.toolUse("s2", "Skill", { skill: "three" })]), f.toolResult("s2", "no", { isError: true })]);
    const [main] = (await w.build()).agents;
    // The plugin's skill is not the one its folder alone names; every use counts.
    assert.deepStrictEqual(main.skills.map((x) => [x.skill, x.uses]), Array(4).fill(["name not shown", 1]));
}));

test("a running session is said to run", () => world(async (w) => {
    handSession(w);
    const overview = await w.build();
    assert.deepStrictEqual([overview.session.running, overview.agents[0].status], [true, "running"]);
}));

test("main alone has a trace, and an unknown agent has none", () => world(async (w) => {
    handSession(w);
    const trace = await w.trace({ now: LATER() });
    assert.deepStrictEqual([trace.agent, trace.steps.length], ["main", 12]);
    assert.strictEqual((await w.trace({ agent: "agent-1", now: LATER() })).agent, "agent-1");
    await assert.rejects(w.trace({ agent: "agent-9" }), { reason: "no-agent" });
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
    const a = overview.agents.find((x) => x.agentType === "Explore" && x.parentId === "main");
    assert.deepStrictEqual([a.steps, a.tokens, a.tools, a.files, a.checks], [null, null, null, null, null]);
    assert.ok(overview.notices.includes("A log could not be read in full, so its numbers are unknown."));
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
    w.config({ trace: { exclude: { sessions: [ID.slice(0, 8)] } } });
    await refused(w, "excluded", []);
}));

test("an excluded project's session is read for its folders only", () => world(async (w) => {
    handSession(w);
    w.config({ trace: { exclude: { projects: [w.at("repo")] } } });
    await refused(w, "excluded", [MAIN]);
}));

test("the log of an excluded project is not read past the row that names it", () => world(async (w) => {
    w.log(w.main, [f.user("a", { cwd: w.at("repo") }), ...Array(8).fill({ type: "mode", x: "z".repeat(1e6) })]);
    w.config({ trace: { exclude: { projects: [w.at("repo")] } } });
    const handle = await fs.promises.open(__filename);
    const proto = Object.getPrototypeOf(handle);
    await handle.close();
    const real = proto.read;
    let bytes = 0;
    proto.read = async function read(...args) {
        const result = await real.apply(this, args);
        bytes += result.bytesRead;
        return result;
    };
    try {
        await refused(w, "excluded", [MAIN]);
    }
    finally {
        proto.read = real;
    }
    assert.ok(bytes > 0 && bytes < 4e6, `${bytes} bytes in two builds`);
}));

test("a session that also ran in an excluded project is excluded", () => world(async (w) => {
    const [repo, client] = [w.at("repo"), w.at("client")];
    fs.mkdirSync(path.join(client, ".git/HEAD"), { recursive: true });
    w.log(w.main, [f.user("a", { cwd: repo }), f.user("b", { cwd: client }), f.user("c", { cwd: repo })]);
    const kept = await w.snapshot();
    assert.strictEqual(stillAllowed(kept), "same");
    w.config({ trace: { exclude: { projects: [client] } } });
    assert.strictEqual(stillAllowed(kept), "excluded");
    await refused(w, "excluded", [MAIN]);
    w.config({ trace: { exclude: { projects: [w.at("other")] } } });
    assert.strictEqual((await w.build()).agents.length, 1);
    // No folder at all is an unknown one.
    w.log(w.main, [f.user("a")]);
    await refused(w, "excluded", [MAIN]);
}));

test("a folder added after the folders were read is asked about before anything is shown", () => world(async (w) => {
    const [repo, client] = [w.at("repo"), w.at("client")];
    fs.mkdirSync(path.join(client, ".git/HEAD"), { recursive: true });
    w.log(w.main, [f.user("a", { cwd: repo })]);
    w.config({ trace: { exclude: { projects: [client] } } });
    const { open } = fs.promises;
    const add = (row) => {
        let opens = 0;
        fs.promises.open = (file, ...rest) => {
            if (file === w.main && ++opens === 2)
                fs.appendFileSync(w.main, `${JSON.stringify(row)}\n`);
            return open(file, ...rest);
        };
    };
    try {
        add(f.user("b", { cwd: repo }));
        assert.strictEqual((await w.snapshot()).overview.agents.length, 1);
        add(f.user("c", { cwd: client }));
        await assert.rejects(w.snapshot(), { reason: "changed" });
        await assert.rejects(w.snapshot(), { reason: "excluded" });
    }
    finally {
        fs.promises.open = open;
    }
}));

test("a session with more folders than can be asked about is not shown", () => world(async (w) => {
    const [repo, client] = [w.at("repo"), w.at("client")];
    fs.mkdirSync(path.join(client, ".git/HEAD"), { recursive: true });
    // One folder in many spellings, which count as one once they are resolved.
    w.log(w.main, [...Array.from({ length: 501 }, (_, i) => f.user("a", { cwd: repo + "/".repeat(i) })), f.user("b", { cwd: client })]);
    w.config({ trace: { exclude: { projects: [client] } } });
    await assert.rejects(w.snapshot(), { reason: "blocked" });
}));

test("settings that change while the folders are read never leave a list of some of them in use", () => world(async (w) => {
    const repo = w.at("repo");
    w.log(w.main, [f.user("a", { cwd: repo }), f.user("b", { cwd: w.at("repo/src") })]);
    w.config({ trace: { exclude: { projects: [repo] } } });
    const { open } = fs.promises;
    fs.promises.open = (...args) => {
        w.config({});
        return open(...args);
    };
    try {
        await assert.rejects(w.snapshot(), (err) => err instanceof FactsError && err.reason === "excluded");
    }
    finally {
        fs.promises.open = open;
    }
}));

const OTHER = "99999999-2222-4333-8444-555555555555";

test("an excluded session ID counts under every name of the log", () => world(async (w) => {
    // The log has another ID now, and a link stands under the excluded one.
    const real = path.join(path.dirname(w.main), `${OTHER}.jsonl`);
    w.log(real, [f.user("a", { cwd: w.at("repo") })]);
    fs.symlinkSync(real, w.main);
    const { snapshot } = w;
    const build = () => buildSnapshot(findSession(OTHER, w.projects), w.projects, w.options);
    const kept = await build();
    w.config({ trace: { exclude: { sessions: [ID] } } });
    assert.strictEqual(stillAllowed(kept), "excluded");
    // By the ID of the file itself, then by the excluded one.
    await refused({ ...w, build, trace: snapshot }, "excluded", []);
    assert.strictEqual(findSession(ID, w.projects), fs.realpathSync(real));
    await refused({ ...w, build, trace: snapshot }, "excluded", []);
    w.config({ trace: { exclude: { sessions: ["77777777"] } } });
    assert.strictEqual((await build()).overview.agents.length, 1);
    // More names than can be asked about: closed, but nobody excluded this session.
    for (let i = 0; i < 64; i++)
        fs.symlinkSync(real, path.join(path.dirname(w.main), `link${i}`));
    await assert.rejects(build(), (err) => err.reason === "blocked");
    w.config({});
    assert.strictEqual((await build()).overview.agents.length, 1);
}));

test("with reading off or unusable settings nothing is opened",() => world(async (w) => {
    handSession(w);
    w.config({ read: { transcripts: false } });
    await refused(w, "settings", []);
    w.config("{");
    await refused(w, "settings", []);
    fs.rmSync(w.at("data", "config.jsonc"));
    w.settings("{");
    await refused(w, "blocked", []);
    w.settings({ permissions: { deny: [`Read(/${w.main})`] } });
    await refused(w, "blocked", []);
}));

test("an excluded agent, its children and unplaced agents are never opened", () => world(async (w) => {
    handSession(w);
    w.config({ trace: { exclude: { agents: ["agent-aaa"] } } });
    const { result, seen } = await opened(w, () => w.build());
    // ccc has a type but no parent that can be found.
    assert.deepStrictEqual(inAgents(seen), []);
    assert.deepStrictEqual([result.hidden, result.agents.map((a) => [a.id, a.steps])], [3, [["main", 12]]]);
}));

test("excluding a type leaves the other agents open", () => world(async (w) => {
    handSession(w);
    w.write(w.agent("aaa", "meta.json"), metaOf({ agentType: "general-purpose", toolUseId: "c6" }));
    w.config({ trace: { exclude: { agents: ["my-own-agent"] } } });
    const { seen } = await opened(w, () => w.build());
    assert.deepStrictEqual(inAgents(seen), ["agent-aaa.jsonl"]);
}));

test("a denied log is not opened", () => world(async (w) => {
    handSession(w);
    w.settings({ permissions: { deny: [`Read(/${w.agent("aaa")})`] } });
    const { result, seen } = await opened(w, () => w.build());
    assert.ok(!inAgents(seen).includes("agent-aaa.jsonl"));
    assert.strictEqual(result.hidden, 1);
    // Its child is shown, without a parent.
    assert.deepStrictEqual(result.agents.map((a) => [a.parentId, a.depth]), [[null, 0], [null, null], [null, null]]);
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
        message: { id: s(), role: s(), model: `claude-${s()}-4`, stop_reason: s(), usage: bad(), content }, ...extra });
    const call = (id, name, input) => assistant([{ type: "tool_use", id, name, input, [s()]: s() }]);
    const answer = () => ({ agentId: s(), type: s(), content: `${s()}\n${s()}`, structuredPatch: [{ lines: [`+${s()}`] }],
        file: { numLines: s(), filePath: s() }, backgroundTaskId: s(), [s()]: s() });
    const result = (id, extra = {}, isError = false) => ({ type: "user", ...stamp(),
        toolUseResult: { ...answer(), backgroundTaskId: undefined }, ...extra,
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: s(), is_error: isError }] } });
    const pair = (name, input, extra, isError) => {
        const id = s();
        return [call(id, name, input), result(id, extra, isError)];
    };
    const body = (folder) => ({ type: "user", ...stamp(), message: { content: `Base directory for this skill: ${folder}\n${s()}` } });
    const rows = (damaged) => [
        // The first folder is a real one, so that names may be read.
        { ...f.user(s()), cwd: repo, timestamp: "2026-12-20T09:59:59.000Z" },
        { type: "user", ...stamp(), promptSource: "typed", origin: { kind: "human" }, message: { role: s(), content: s() } },
        ...pair(s(), { [s()]: s() }),
        ...pair(`mcp__${s()}__${s()}`, { [s()]: s() }, {}, true),
        ...pair("Read", { file_path: `/${s()}/${s()}` }, { toolUseResult: answer() }),
        ...pair("Write", { file_path: s(), content: s() }),
        ...pair("Bash", { command: `npm test ${s()}`, description: s() }),
        ...pair("Bash", { command: `${s()} --${s()} ${s()}` }),
        ...pair("Bash", { command: `cat ${s()} && ${s()} run build` }),
        ...pair("Skill", { skill: `${s()}:${s()}` }),
        ...pair("Skill", { skill: s() }),
        ...pair("Skill", { skill: "shown-plugin:shown-skill", args: s() }),
        ...pair("Agent", { prompt: s(), subagent_type: s(), name: s() }),
        ...pair("Edit", { file_path: s() }, { toolDenialKind: s() }),
        assistant([{ type: "text", text: s() }]),
        assistant([{ type: s(), text: s() }], { isApiErrorMessage: true, apiErrorType: s(), error: s() }),
        { type: "system", subtype: "compact_boundary", ...stamp(), compactMetadata: { preTokens: digits() } },
        { type: "attachment", ...stamp(), attachment: { type: "queued_command", prompt: s(), origin: { kind: s() } } },
        body(`/${s()}/${s()}`),
        body(`/${s()}/plugins/cache/${s()}/${s()}/${s()}/skills/${s()}`),
        { type: "ai-title", aiTitle: s() },
        { type: s(), [s()]: s() },
        // The only rows with a usable folder and time.
        { ...f.user(s()), cwd: repo, timestamp: "2026-12-20T10:00:00.000Z" },
        { ...f.assistant([f.toolUse(s(), "Bash", { command: `npm run ${s()}` })], { usage: usage(1, 2, 3, 4) }), cwd: repo,
            timestamp: "2026-12-20T10:00:09.000Z" },
        ...(damaged ? [`{"type":"user","${s()}":`, s(), `"${s()}"`] : []),
    ];
    w.log(main, rows(false));
    const dir = path.join(main.slice(0, -".jsonl".length), "subagents");
    const agent = (folder, meta, damaged) => {
        const raw = s();
        w.log(path.join(folder, `agent-${raw}.jsonl`), rows(damaged));
        w.write(path.join(folder, `agent-${raw}.meta.json`), meta);
    };
    const texts = () => ({ description: s(), toolUseId: s(), parentAgentId: s(), model: s(), name: s(), [s()]: s() });
    agent(dir, { ...texts(), agentType: s() }, true);
    agent(dir, { ...texts(), agentType: "Explore", model: `claude-opus-${s()}`, parentAgentId: "main", spawnDepth: digits() }, true);
    // The logs of these are whole, so that their numbers leave too.
    agent(dir, { agentType: "Plan", model: `claude-sonnet-4-${digits(8)}`, parentAgentId: "main" });
    agent(dir, { ...texts(), agentType: "shown-agent", parentAgentId: "main" });
    agent(path.join(dir, "workflows", s()), { ...texts(), parentAgentId: undefined, agentType: s() });
    agent(path.join(dir, s()), texts());
    w.log(path.join(dir, `agent-${s()}.jsonl`), [s()]);
    w.write(path.join(dir, `agent-${s()}.meta.json`), s());
    w.log(path.join(dir, `agent-${s()} ${s()}.jsonl`), []);
    w.write(path.join(dir, s()), s());
    // Names that are on the disk may be shown; files that are not names may not.
    for (const file of ["agents/shown-agent.md", "skills/shown-skill/SKILL.md", `agents/${s()}.txt`, `agents/${s()}.md`,
        `skills/${s()}`])
        w.write(w.at("home/.claude", file), s());
    w.write(w.at("home/.claude/plugins/cache", s(), "shown-plugin", s(), "skills/shown-skill/SKILL.md"), s());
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
    // A fixed time and revision: numbers that change from run to run could spell six digits of a secret by chance.
    const options = { ...w.options, now: Date.parse("2026-12-20T10:00:10.000Z"), revision: 1 };
    const snapshot = await buildSnapshot(main, w.projects, { ...options, held: null });
    const { overview, flame, traces } = snapshot;
    // The session was really read.
    assert.strictEqual(overview.agents.length, 7);
    assert.ok(overview.agents.some((a) => a.model === "claude-sonnet-4"), "the dated model was not read");
    assert.ok(overview.agents.some((a) => a.agentType === "shown-agent"), "the name from the disk was not used");
    assert.ok(overview.agents[0].steps > 15 && overview.agents[0].files.length > 0, "main was not read");
    assert.ok(overview.agents[0].skills.some((x) => x.skill === "shown-plugin:shown-skill"));
    assert.deepStrictEqual([overview.session.id, overview.agents[0].tokens], ["session", null]);
    const held = { revision: snapshot.revision, policy: 1, overview, flame, traces };
    assertClean(JSON.stringify(held), planted, "the snapshot");
    // It never leaves, and holds hashes, in which six digits in a row can be those of a secret by chance.
    assertClean(snapshot.policy, planted.filter((one) => !/^\d+$/.test(one)), "the policy");

    // What a failure says, and what a process that builds it prints.
    const child = `const f = require(${JSON.stringify(require.resolve("../dist/trace/facts.js"))});
        const [main, projects, options] = JSON.parse(process.argv[1]);
        f.buildFacts(main, projects, options).then((o) => console.log(JSON.stringify(o)));`;
    const out = spawnSync(process.execPath, ["-e", child, JSON.stringify([main, w.projects, options])],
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
    w.config({ trace: { exclude: { agents: ["agent-ddd"] } } });
    const snapshot = await w.snapshot({ now: LATER() });
    for (const tree of [snapshot.overview, snapshot.flame, ...snapshot.traces]) {
        let places = 0;
        for (const place of planted(tree)) {
            places += 1;
            assert.throws(() => checkFacts(tree, snapshot.names),
                (err) => err instanceof FactsError && !err.message.includes(PLANTED), place);
        }
        assert.ok(places > 20);
        checkFacts(tree, snapshot.names);
    }
}));

test("checkFacts refuses what only looks like its words", () => {
    const bad = [{ model: "claude-opus-4-20250101" }, { model: "claude-opus-123" }, { file: "file 1" },
        { path: "/etc/passwd" }, { name: "Explore 0" }, { name: "my-agent" }, { agentType: "my-agent" },
        { skill: "my-skill" }, { tool: "mcp__a__b" }, { tool: "constructor" }, { command: "npm test" },
        { program: "constructor" }, { startedAt: "2019-01-01T00:00:00.000Z" }, { startedAt: "2026-01-01" }, { steps: -1 },
        { steps: 1.5 }, { steps: NaN }, { steps: undefined }, { goal: "Bash" }, { id: "agent 1" }, { agent: "agent-0" },
        { parentId: ID }, { type: "denial" }, JSON.parse('{"__proto__": 1}'), { constructor: 1 },
        { notices: ["1 agent file was skipped. x"] }, { toJSON: () => PLANTED }, { steps: new Date() }];
    for (const tree of bad)
        assert.throws(() => checkFacts(tree), FactsError, JSON.stringify(Object.keys(tree)));
    assert.throws(() => checkFacts("main"), FactsError);
    const names = { agents: new Set(["my-agent"]), skills: new Set(["my-skill"]) };
    for (const tree of [{ name: "my-agent 2" }, { name: "custom agent 3" }, { name: "custom agent" }, { name: "main" },
        { agentType: "my-agent" }, { skill: "my-skill" }, { skill: "name not shown" }])
        assert.strictEqual(checkFacts(tree, names), tree);
    // A name is accepted only where names go.
    for (const tree of [{ tool: "my-agent" }, { agentType: "my-skill" }, { skill: "my-agent" }, { "my-agent": 1 }])
        assert.throws(() => checkFacts(tree, names), FactsError);
});

test("cmake --build takes no option for its folder", () => {
    assert.deepStrictEqual(checksOf("cmake --build -n").map((c) => [c.passes, c.fails]), [[false, false]]);
    assert.deepStrictEqual(checksOf("cmake --build .").map((c) => c.passes), [true]);
});

test("a long chain of commands is judged at once", () => {
    const chain = "npm test && ".repeat(800);
    const started = process.hrtime.bigint();
    for (let i = 0; i < 20; i++)
        checksOf(`${chain}npm test`);
    assert.ok(process.hrtime.bigint() - started < 1_500_000_000n);
    assert.deepStrictEqual(checksOf("npm test && npm run lint; npm run build || true").map((c) => c.passes),
        [false, false, false]);
});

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
    assert.deepStrictEqual([main.steps, main.requests, main.context], [2, 1, 115]);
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
    assert.deepStrictEqual([main.steps, main.start, main.time], [3, null, null]);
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
    assert.deepStrictEqual([a.parentId, a.steps, a.requests, a.tools, a.errors, a.checks],
        ["main", null, null, null, null, null]);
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
    assert.deepStrictEqual(main.tools.map((t) => [t.tool, t.calls, t.failed, t.denied]), [["Bash", 1, 1, 0]]);
    assert.deepStrictEqual([main.checks.map((c) => c.ok), main.errors.map((e) => e.tool)], [[false], ["Bash"]]);
}));

test("a damaged row before the first folder leaves that folder unknown", () => world(async (w) => {
    handSession(w);
    const rows = fs.readFileSync(w.main, "utf8");
    fs.writeFileSync(w.main, `{"cwd":"cut\n${JSON.stringify(f.user("a", { cwd: "/elsewhere" }))}\n${rows}`);
    assert.strictEqual((await sessionFolders(w.main))[0], undefined);
    w.config({ trace: { exclude: { projects: [w.at("repo")] } } });
    await refused(w, "excluded", [MAIN]);
    fs.rmSync(w.at("data", "config.jsonc"));
    // Without an exclusion it opens as before; the damage only leaves main's numbers unknown.
    assert.strictEqual((await w.build()).hidden, 0);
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
    // The calls that never ran have no check at all.
    assert.deepStrictEqual(main.checks.map((c) => c.ok), [false, null, null, null]);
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
    assert.strictEqual(main.errors.length, 1);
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
        w.config({ trace: { exclude: { agents: [name] } } });
        const { hidden, agents } = await w.build();
        return [hidden, agents.map((a) => a.id)];
    };
    // As for a name no agent has: only the one of an unknown type is closed.
    assert.deepStrictEqual(await access("agent 1"), await access("no-such-agent"));
}));

test("a damaged last line that is complete is excused only while the log is recent", () => world(async (w) => {
    w.log(w.main, [f.prompt("a"), "{broken"]);
    assert.strictEqual((await w.build()).agents[0].steps, null);
}));

test("silent options of npm and make keep a command a known check", () => {
    const of = (command) => checksOf(command).map((c) => [c.kind, c.passes, c.fails]);
    for (const [command, kind] of [["npm -s run test", "test"], ["npm --silent run -s lint", "lint"],
        ["make -s", "build"], ["make -s test", "test"], ["make -s build -s", "build"]])
        assert.deepStrictEqual(of(command), [[kind, true, true]], command);
});

test("a long row of silent options is judged at once", () => {
    const flags = " -s".repeat(3300);
    // Processor time, so that a busy machine does not count against the code.
    const started = process.cpuUsage();
    for (let i = 0; i < 10; i++) {
        for (const command of ["npm", "pnpm", "make", "make build"])
            checksOf(`${command}${flags} x`);
    }
    // 40 commands: seconds when two repeated groups stand side by side, about 0.2 s otherwise.
    const { user, system } = process.cpuUsage(started);
    assert.ok(user + system < 1_500_000, `${(user + system) / 1000} ms of processor time`);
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
    // Workflow agents are read; a log in any other folder is not.
    w.log(w.flow("wf_1", "eee"), agentRows(w.at("repo")));
    assert.strictEqual(await said(), false, "a workflow run");
    w.log(path.join(path.dirname(w.agent("aaa")), "other", "agent-o.jsonl"), []);
    assert.strictEqual(await said(), true, "a subfolder");
}));

// ---- a silent log with an open call

const MINUTE = 60000;
const clock = (second) => `2026-12-20T10:00:${String(second).padStart(2, "0")}.000Z`;
const at = (second, row, repo) => ({ ...row, cwd: repo, timestamp: clock(second) });
const calling = (second, repo, id, name = "Bash") => at(second, f.assistant([f.toolUse(id, name, { command: "sleep" })],
    { requestRef: `r${id}`, usage: usage(1, 1, 1, 1) }), repo);
const age = (file, minutes) => {
    const then = new Date(Date.now() - minutes * MINUTE);
    fs.utimesSync(file, then, then);
};
const CURRENT = { isCurrent: true, live: { rules: [], directories: [] } };
const statuses = async (w, more) => (await w.build(more)).agents.map((a) => a.status);

test("main with an open call runs for 15 minutes without a change, and in the pane for longer", () => world(async (w) => {
    const repo = w.at("repo");
    w.log(w.main, [at(0, f.prompt("go"), repo), calling(1, repo, "a")]);
    age(w.main, 8);
    const overview = await w.build();
    assert.deepStrictEqual([overview.session.running, overview.agents[0].status], [true, "running"]);
    age(w.main, 20);
    assert.deepStrictEqual(await statuses(w), ["unknown"]);
    assert.deepStrictEqual(await statuses(w, CURRENT), ["running"]);
}));

test("an unanswered question in the pane keeps waiting for you", () => world(async (w) => {
    const repo = w.at("repo");
    w.log(w.main, [at(0, f.prompt("go"), repo), calling(1, repo, "a", "AskUserQuestion")]);
    age(w.main, 20);
    const { flame } = await w.snapshot(CURRENT);
    assert.strictEqual(flame.agents[0].segments.at(-1).end, "running");
    assert.strictEqual(flame.agents[0].segments.at(-1).doing, "waiting for you");
}));

test("a call that was interrupted keeps nothing running", () => world(async (w) => {
    const repo = w.at("repo");
    w.log(w.main, [at(0, f.prompt("go"), repo), calling(1, repo, "a"),
        at(2, f.user("[Request interrupted by user]"), repo)]);
    age(w.main, 8);
    assert.deepStrictEqual(await statuses(w, CURRENT), ["unknown"]);
}));

test("an agent with an open call runs for 15 minutes, and main while an agent below it runs", () => world(async (w) => {
    const repo = w.at("repo");
    w.log(w.main, [at(0, f.prompt("go"), repo), calling(1, repo, "c", "Agent")]);
    w.log(w.agent("aaa"), [at(2, f.user("go", { isSidechain: true }), repo), calling(3, repo, "d", "Agent")]);
    w.write(w.agent("aaa", "meta.json"), { agentType: "Explore", toolUseId: "c" });
    w.log(w.agent("bbb"), [at(4, f.user("go", { isSidechain: true }), repo), calling(5, repo, "e")]);
    w.write(w.agent("bbb", "meta.json"), { agentType: "Explore", toolUseId: "d" });
    age(w.main, 20);
    age(w.agent("aaa"), 20);
    age(w.agent("bbb"), 8);
    assert.deepStrictEqual(await statuses(w), ["running", "running", "running"]);
    age(w.agent("bbb"), 20);
    assert.deepStrictEqual(await statuses(w), ["unknown", "unknown", "unknown"]);
}));

test("the pane is told when an open call passes 15 minutes", () => world(async (w) => {
    const repo = w.at("repo");
    // A damaged line: nothing ticks, so only the files can say that something changed.
    w.log(w.main, [at(0, f.prompt("go"), repo), "{", calling(1, repo, "a")]);
    age(w.main, 8);
    const first = await w.snapshot({ have: 1 });
    assert.strictEqual((await w.snapshot({ have: first.revision })).same, true);
    const later = await w.snapshot({ have: first.revision, now: Date.now() + 10 * MINUTE });
    assert.strictEqual(later.overview.agents[0].status, "unknown");
}));

test("an agent of a built-in type is called by it, whatever the user's names and settings", () => world(async (w) => {
    const repo = w.at("repo");
    w.log(w.main, [at(0, f.prompt("go"), repo)]);
    for (const type of ["claude-code-guide", "workflow-subagent", "web-fetch"]) {
        for (const id of ["aaa", "bbb"]) {
            w.log(w.agent(id), agentRows(repo));
            w.write(w.agent(id, "meta.json"), metaOf({ agentType: type }));
        }
        const names = async () => (await w.build()).agents.slice(1).map((a) => [a.name, a.agentType]);
        const both = [[`${type} 1`, type], [`${type} 2`, type]];
        w.config({});
        assert.deepStrictEqual(await names(), both);
        w.config({ trace: { names: false } });
        assert.deepStrictEqual(await names(), both, "names off");
        const own = w.at("home/.claude/agents", `${type}.md`);
        w.write(own, "mine");
        w.config({});
        assert.deepStrictEqual(await names(), both, "a user's file of the same name");
        fs.rmSync(own);
        w.config({ trace: { exclude: { agents: [type] } } });
        const overview = await w.build();
        assert.deepStrictEqual([overview.agents.length, overview.hidden], [1, 2], "excluded");
    }
}));

// ---- a config folder behind a link

// ~/.claude is a link to ~/dotclaude, with one agent in the session and one in a workflow.
function linkedSession(w) {
    fs.renameSync(w.at("home/.claude"), w.at("home/dotclaude"));
    fs.symlinkSync("dotclaude", w.at("home/.claude"));
    const repo = w.at("repo");
    w.log(w.main, [at(0, f.prompt("go"), repo)]);
    w.log(w.agent("aaa"), agentRows(repo));
    w.write(w.agent("aaa", "meta.json"), metaOf({}));
    w.log(w.flow("run1", "bbb"), agentRows(repo));
}

test("a deny rule that names the linked config folder closes the logs", () => world(async (w) => {
    linkedSession(w);
    assert.strictEqual((await w.build()).agents.length, 3);
    for (const rule of ["Read(//**/.claude/projects/**)", "Read(//**/.claude/**)", "Read(~/.c*/projects/**)",
        "Read(//**/dotclaude/**)"]) {
        w.settings({ permissions: { deny: [rule] } });
        await assert.rejects(w.build(), { reason: "blocked" }, rule);
    }
}));

test("a deny rule by the linked name hides an agent's log, a workflow's and an info file", () => world(async (w) => {
    linkedSession(w);
    const kept = await w.snapshot();
    for (const [rule, hidden] of [["agent-aaa.jsonl", 1], ["agent-bbb.jsonl", 1], ["agent-aaa.meta.json", 0]]) {
        w.settings({ permissions: { deny: [`Read(//**/.claude/**/${rule})`] } });
        assert.strictEqual(stillAllowed(kept), "changed", rule);
        const overview = await w.build();
        assert.strictEqual(overview.hidden, hidden, rule);
        if (rule.endsWith("meta.json"))
            assert.ok(!overview.agents.some((a) => a.agentType === "Explore"), "the info file is not read");
    }
    w.settings({ permissions: { deny: ["Read(//**/.claude/projects/**)"] } });
    assert.strictEqual(stillAllowed(kept), "blocked");
}));

test("a config folder link that goes away closes the logs", () => world(async (w) => {
    linkedSession(w);
    const kept = await w.snapshot();
    fs.rmSync(w.at("home/.claude"));
    assert.notStrictEqual(stillAllowed(kept), "same");
}));

// ---- the path as given

const given = (w, arg) => buildSnapshot(findSession(arg, w.projects), w.projects, w.options);

test("a rule on the name of a link inside projects/ covers the path given through it", () => world(async (w) => {
    const repo = w.at("repo");
    w.log(w.main, [at(0, f.prompt("go"), repo)]);
    w.log(w.agent("aaa"), agentRows(repo));
    w.write(w.agent("aaa", "meta.json"), metaOf({}));
    fs.symlinkSync("-repo", path.join(w.projects, "-secret-app"));
    const through = path.join(w.projects, "-secret-app", `${ID}.jsonl`);
    const file = path.join(w.projects, "-repo", "secret.jsonl");
    fs.symlinkSync(`${ID}.jsonl`, file);
    const kept = await given(w, through);
    assert.strictEqual(stillAllowed(kept), "same");
    w.settings({ permissions: { deny: ["Read(//**/-secret-*/**/agent-*.jsonl)"] } });
    assert.strictEqual(stillAllowed(kept), "changed");
    assert.strictEqual((await given(w, through)).overview.hidden, 1);
    w.settings({ permissions: { deny: ["Read(//**/-secret-*/**)"] } });
    assert.strictEqual(stillAllowed(kept), "blocked");
    await assert.rejects(given(w, through), { reason: "blocked" });
    // The same process follows the session by the real path it was given back.
    await assert.rejects(given(w, w.main), { reason: "blocked" });
    w.settings({ permissions: { deny: ["Read(//**/secret*.jsonl)"] } });
    await assert.rejects(given(w, file), { reason: "blocked" });
}));

// ---- a lookup by ID judges the name of every link in projects/ that leads to the log

const SECRET = "Read(~/.claude/projects/*secret*/**)";
const link = (w, target, ...name) => {
    fs.mkdirSync(path.dirname(path.join(w.projects, ...name)), { recursive: true });
    fs.symlinkSync(target, path.join(w.projects, ...name));
};
const oneSession = (w) => {
    const repo = w.at("repo");
    w.log(w.main, [at(0, f.prompt("go"), repo)]);
    w.log(w.agent("aaa"), agentRows(repo));
    w.write(w.agent("aaa", "meta.json"), metaOf({}));
};

for (const [what, links] of [
    ["a link to its folder", (w) => link(w, "-repo", "-secret-client")],
    ["the second of two links", (w) => { link(w, "-repo", "-plain"); link(w, "-repo", "-secret-client"); }],
    ["a chain of links", (w) => { link(w, "-repo", "-middle"); link(w, "-middle", "-secret-client"); }],
    ["a chain that leaves projects/", (w) => {
        fs.symlinkSync(path.join(w.projects, "-repo"), w.at("hop"));
        link(w, w.at("hop"), "-secret-client");
    }],
    ["a link to projects/ itself", (w) => link(w, ".", "-secret-client")],
    ["a linked log in another folder", (w) => link(w, `../-repo/${ID}.jsonl`, "-secret-client", "other.jsonl")],
    ["a linked session folder", (w) => link(w, `../-repo/${ID}`, "-secret-client", ID)],
]) {
    test(`a lookup by ID asks the rules about ${what}`, () => world(async (w) => {
        oneSession(w);
        links(w);
        const isFolderOnly = what === "a linked session folder";
        w.settings({ permissions: { deny: [SECRET] } });
        if (isFolderOnly)
            assert.strictEqual((await given(w, ID)).overview.hidden, 1);
        else
            await assert.rejects(given(w, ID), { reason: "blocked" });
    }));
}

// The rule names agent logs only, so the answer shows that the files below the log's folder were judged.
for (const [what, linkName, target] of [
    ["a linked folder", ["-secret-client"], "-repo"],
    ["a linked log in another folder", ["-secret-client", "other.jsonl"], `../-repo/${ID}.jsonl`],
    ["a link in projects/ that is the log itself", ["-secret-client.jsonl"], `-repo/${ID}.jsonl`],
]) {
    test(`by ID, agent files are judged as by the path through ${what}`, () => world(async (w) => {
        oneSession(w);
        link(w, target, ...linkName);
        w.settings({ permissions: { deny: ["Read(~/.claude/projects/*secret*/**/agent-*.jsonl)"] } });
        assert.strictEqual((await given(w, ID)).overview.hidden, 1);
        // Only after the lookup by ID: a path that was given is remembered.
        const through = path.join(w.projects, ...linkName, ...(what === "a linked folder" ? [`${ID}.jsonl`] : []));
        assert.strictEqual((await given(w, through)).overview.hidden, 1);
    }));
}

test("a log that only a link gives a second folder is not found by ID, and is judged by its path", () => world(async (w) => {
    const file = path.join(w.projects, "-repo", "nested", `${ID}.jsonl`);
    w.log(file, [at(0, f.prompt("go"), w.at("repo"))]);
    link(w, "-repo/nested", "-secret-client");
    w.settings({ permissions: { deny: [SECRET] } });
    assert.throws(() => findSession(ID, w.projects), /No session starts with/);
    await assert.rejects(given(w, path.join(w.projects, "-secret-client", `${ID}.jsonl`)), { reason: "blocked" });
}));

test("a link with the log's own name in a second folder still makes the ID ambiguous", () => world(async (w) => {
    oneSession(w);
    link(w, `../-repo/${ID}.jsonl`, "-other", `${ID}.jsonl`);
    assert.throws(() => findSession(ID, w.projects), /matches 2 sessions/);
}));

test("a link added after a session was opened is judged before the next answer",() => world(async (w) => {
    oneSession(w);
    w.settings({ permissions: { deny: [SECRET] } });
    const kept = await given(w, ID);
    assert.strictEqual(kept.overview.hidden, 0);
    link(w, "-repo", "-secret-client");
    assert.strictEqual(stillAllowed(kept), "blocked");
    await assert.rejects(given(w, w.main), { reason: "blocked" });
}));

test("a link added to folders already listed is still judged", { timeout: 30000 }, () => world(async (w) => {
    oneSession(w);
    fs.mkdirSync(path.join(w.projects, "-other"));
    w.settings({ permissions: { deny: [SECRET] } });
    // Old enough for the listings to be kept.
    await new Promise((done) => setTimeout(done, 3200));
    const kept = await given(w, ID);
    assert.strictEqual(stillAllowed(kept), "same");
    link(w, `../-repo/${ID}.jsonl`, "-other", "secret.jsonl");
    assert.strictEqual(stillAllowed(kept), "same", "the rule is about folder names");
    link(w, "-repo", "-secret-client");
    assert.strictEqual(stillAllowed(kept), "blocked");
}));

test("a project folder that can't be listed does not close other sessions", () => world(async (w) => {
    oneSession(w);
    fs.mkdirSync(path.join(w.projects, "-locked"), { mode: 0 });
    w.settings(ANY_RULE);
    try {
        assert.strictEqual((await given(w, ID)).overview.hidden, 0);
    }
    finally {
        fs.chmodSync(path.join(w.projects, "-locked"), 0o700);
    }
}));

test("links that lead elsewhere or nowhere change nothing",() => world(async (w) => {
    oneSession(w);
    link(w, "-secret-loop", "-secret-loop");
    link(w, "-gone", "-secret-gone");
    fs.mkdirSync(w.at("outside"));
    w.write(w.at("outside", "other.jsonl"), "");
    link(w, w.at("outside"), "-secret-outside");
    w.settings({ permissions: { deny: [SECRET] } });
    assert.strictEqual((await given(w, ID)).overview.hidden, 0);
    // Without a rule about the name, a linked folder stays as open as it was.
    link(w, "-repo", "-plain");
    assert.strictEqual((await given(w, ID)).overview.hidden, 0);
    // A log that is only reachable out of projects/ is still not readable.
    const other = "11111111-2222-3333-4444-555555555555";
    w.write(w.at("outside", `${other}.jsonl`), "");
    assert.throws(() => findSession(other, w.projects), /No session starts with/);
    assert.throws(() => findSession(path.join(w.projects, "-secret-outside", `${other}.jsonl`), w.projects),
        /inside Claude Code's projects folder/);
}));

test("New terminal by ID refuses a log that a rule names through a link", () => world(async (w) => {
    oneSession(w);
    const show = () => spawnSync(process.execPath,
        [path.join(__dirname, "..", "dist", "chip", "session.js"), "--show", "--session", ID],
        { encoding: "utf8", timeout: 20000, env: { ...process.env, CLAUDE_PLUGIN_ROOT: w.at("plugin") } }).stdout;
    link(w, "-repo", "-secret-client");
    const open = show();
    w.settings({ permissions: { deny: [SECRET] } });
    const shut = show();
    assert.ok(shut.includes(REASONS.blocked), "refused");
    assert.ok(open.length > 200 && !open.includes(REASONS.blocked), "and it opened before the rule");
}));

// How often projects/ is listed while `run` works.
async function listings(w, run) {
    const real = fs.readdirSync;
    let n = 0;
    fs.readdirSync = (dir, ...rest) => {
        n += String(dir) === w.projects ? 1 : 0;
        return real(dir, ...rest);
    };
    try {
        await run();
    }
    finally {
        fs.readdirSync = real;
    }
    return n;
}

test("links to projects/ or above are not listed, and still name the log", () => world(async (w) => {
    oneSession(w);
    for (let i = 0; i < 6; i++)
        link(w, ".", `-self${i}`);
    link(w, "..", "-up");
    w.settings(ANY_RULE);
    assert.ok(await listings(w, () => given(w, ID)) <= 3);
    w.settings({ permissions: { deny: ["Read(~/.claude/projects/-self3/**)"] } });
    await assert.rejects(given(w, ID), { reason: "blocked" });
}));

// A rule that names no link: it only makes the links be looked at.
const ANY_RULE = { permissions: { deny: [SECRET] } };

test("a log with more link names than the cap, or projects/ with too many links, is not opened", () => world(async (w) => {
    oneSession(w);
    w.settings(ANY_RULE);
    for (let i = 0; i < 64; i++)
        link(w, "-repo", `-l${i}`);
    await given(w, ID);
    link(w, "-repo", "-one-more");
    await assert.rejects(given(w, ID), { reason: "blocked" });
    for (let i = 0; i < 64; i++)
        fs.rmSync(path.join(w.projects, `-l${i}`));
    fs.mkdirSync(w.at("empty"));
    for (let i = 0; i < 1999; i++)
        link(w, w.at("empty"), `-e${i}`);
    await given(w, ID);
    link(w, w.at("empty"), "-e1999");
    await assert.rejects(given(w, ID), { reason: "blocked" });
}));

// More than every cap, and a folder that can be entered but not listed.
const unknowable = (w) => {
    for (let i = 0; i < 65; i++)
        link(w, "-repo", `-l${i}`);
    for (let i = 0; i < 2001; i++)
        link(w, "-gone", `-d${i}`);
    fs.mkdirSync(path.join(w.projects, "-shut"), { mode: 0o300 });
};

for (const [what, settings] of [["no rules", null], ["only rules about edits",
    { permissions: { deny: ["Edit(~/secret/**)"], allow: ["Read(~/secret/**)"] } }]]) {
    test(`with ${what}, links are not looked at and refuse nothing`, () => world(async (w) => {
        oneSession(w);
        unknowable(w);
        if (settings)
            w.settings(settings);
        try {
            // Once, to find the session by its ID.
            assert.strictEqual(await listings(w, async () => {
                const kept = await given(w, ID);
                assert.strictEqual(stillAllowed(kept), "same");
            }), 1);
        }
        finally {
            fs.chmodSync(path.join(w.projects, "-shut"), 0o700);
        }
    }));
}

test("with no rules but a session folder that is gone, the links are still looked at", () => world(async (w) => {
    oneSession(w);
    for (let i = 0; i < 2001; i++)
        link(w, "-gone", `-d${i}`);
    fs.rmSync(w.at("repo"), { recursive: true });
    await assert.rejects(given(w, ID), { reason: "blocked" });
}));

test("an ask rule about reading makes the links be looked at", () => world(async (w) => {
    oneSession(w);
    link(w, "-repo", "-secret-client");
    w.settings({ permissions: { ask: [SECRET] } });
    await assert.rejects(given(w, ID), { reason: "blocked" });
}));

for (const mode of [0o300, 0o100]) {
    test(`a folder that can be entered but not listed closes the log (${mode.toString(8)})`, () => world(async (w) => {
        oneSession(w);
        link(w, `../-repo/${ID}.jsonl`, "-secret-client", "x.jsonl");
        fs.chmodSync(path.join(w.projects, "-secret-client"), mode);
        w.settings({ permissions: { deny: [SECRET] } });
        try {
            await assert.rejects(given(w, ID), { reason: "blocked" });
        }
        finally {
            fs.chmodSync(path.join(w.projects, "-secret-client"), 0o700);
        }
    }));
}

// A path with one byte that no UTF-8 name has. macOS refuses to make one.
const odd = (...parts) => Buffer.concat([Buffer.from(path.join(...parts)), Buffer.from([0xff])]);
for (const [what, make] of [
    ["a link", (w) => fs.symlinkSync("-repo", odd(w.projects, "-secret-"))],
    ["a link in a folder", (w) => {
        fs.mkdirSync(path.join(w.projects, "-other"));
        fs.symlinkSync(`../-repo/${ID}.jsonl`, odd(w.projects, "-other", "secret"));
    }],
    ["the folder a link is in", (w) => {
        fs.mkdirSync(odd(w.projects, "-secret-"));
        fs.symlinkSync(`../-repo/${ID}.jsonl`, Buffer.concat([odd(w.projects, "-secret-"), Buffer.from("/x.jsonl")]));
    }],
]) {
    test(`a name that is not UTF-8 closes the log it names: ${what}`, { skip: process.platform === "darwin" }, () =>
        world(async (w) => {
            oneSession(w);
            make(w);
            w.settings(ANY_RULE);
            await assert.rejects(given(w, ID), { reason: "blocked" });
        }));
}

test("a name that is not UTF-8 and leads elsewhere closes nothing", { skip: process.platform === "darwin" }, () =>
    world(async (w) => {
        oneSession(w);
        w.settings(ANY_RULE);
        fs.mkdirSync(w.at("empty"));
        fs.symlinkSync(w.at("empty"), odd(w.projects, "-elsewhere"));
        fs.mkdirSync(odd(w.projects, "-folder"));
        fs.symlinkSync(w.at("empty"), Buffer.concat([odd(w.projects, "-folder"), Buffer.from("/x")]));
        link(w, "-repo", "-real-\ufffd");
        assert.strictEqual((await given(w, ID)).overview.hidden, 0);
    }));

test("a listing is not kept when the folder changed while it was read", { timeout: 30000 }, () => world(async (w) => {
    oneSession(w);
    fs.mkdirSync(w.at("empty"));
    fs.mkdirSync(w.at("full"));
    fs.symlinkSync(w.main, w.at("full", "x.jsonl"));
    link(w, w.at("empty"), "-secret-client");
    const name = path.join(w.projects, "-secret-client");
    const point = (to) => {
        fs.rmSync(name);
        fs.symlinkSync(to, name);
    };
    w.settings({ permissions: { deny: [SECRET] } });
    // The folder it leads to when listed is old enough to be kept, and is swapped under the reader.
    point(w.at("full"));
    await new Promise((done) => setTimeout(done, 3200));
    const real = fs.readdirSync;
    fs.readdirSync = (dir, ...rest) => {
        if (String(dir) !== name)
            return real(dir, ...rest);
        fs.readdirSync = real;
        point(w.at("empty"));
        return real(dir, ...rest);
    };
    const ask = () => mayOpenByEveryName((n) => !n.includes("secret"), w.projects)(fs.realpathSync(w.main));
    try {
        ask();
    }
    finally {
        fs.readdirSync = real;
    }
    point(w.at("full"));
    assert.strictEqual(ask(), false);
}));

test("one build looks at the links once, and each check before an answer looks again", () => world(async (w) => {
    oneSession(w);
    // Each look follows it once; a listing may be kept, so listings say nothing.
    link(w, "..", "-up");
    w.settings(ANY_RULE);
    const up = path.join(w.projects, "-up");
    const looks = async (run) => {
        const real = fs.statSync;
        let n = 0;
        fs.statSync = (file, ...rest) => {
            n += String(file) === up ? 1 : 0;
            return real(file, ...rest);
        };
        try {
            await run();
        }
        finally {
            fs.statSync = real;
        }
        return n;
    };
    let kept;
    // Once before the log is read for its folders, once for the rest of the build.
    assert.strictEqual(await looks(async () => { kept = await w.snapshot(); }), 2);
    assert.strictEqual(await looks(() => stillAllowed(kept)), 1);
}));

test("links that lead nowhere count towards the cap", () => world(async (w) => {
    oneSession(w);
    w.settings(ANY_RULE);
    for (let i = 0; i < 2001; i++)
        link(w, "-gone", `-d${i}`);
    await assert.rejects(given(w, ID), { reason: "blocked" });
}));

test("a shared look at the links that failed stays failed", () => world(async (w) => {
    oneSession(w);
    const scan = linkScan(w.projects);
    const ask = () => mayOpenByEveryName(() => true, w.projects, scan)(fs.realpathSync(w.main));
    const real = fs.readdirSync;
    fs.readdirSync = () => {
        throw Object.assign(new Error("made up"), { code: "EIO" });
    };
    try {
        assert.strictEqual(ask(), false);
    }
    finally {
        fs.readdirSync = real;
    }
    assert.strictEqual(ask(), false);
}));

test("unusable saved rules are named, and saving them again helps", () => world(async (w) => {
    w.log(w.main, [at(0, f.prompt("go"), w.at("repo"))]);
    const kept = await w.snapshot();
    w.write(w.at("data/data/limits", `${ID}.json`), "{");
    assert.strictEqual(stillAllowed(kept), "saved");
    await assert.rejects(w.build(), { reason: "saved", message: REASONS.saved });
    assert.match(REASONS.saved, /saved rules.*\/metamorph/);
    saveLiveRules(w.at("data"), ID, CURRENT.live);
    await w.build();
}));

// ---- known small faults

const done = (row) => ({ ...row, message: { ...row.message, stop_reason: "end_turn" } });
const answered = (second, repo, text = "ok") => at(second, done(f.assistant([f.text(text)],
    { requestRef: `r${second}`, usage: usage(1, 1, 1, 1) })), repo);
const slash = (second, repo, name) => at(second, f.user(`<command-name>/${name}</command-name>\n`
    + `<command-message>${name}</command-message>\n<command-args></command-args>`), repo);
const printed = (second, repo) => at(second, f.user("<local-command-stdout>Set</local-command-stdout>"), repo);
const doings = async (w) => (await w.snapshot()).flame.agents[0].segments.map((s) => [s.doing, s.end]);

test("a local command owes no reply", () => world(async (w) => {
    const repo = w.at("repo");
    const before = [at(0, f.prompt("go"), repo), answered(1, repo), slash(5, repo, "model"), printed(8, repo)];
    w.log(w.main, before);
    assert.deepStrictEqual(await doings(w), [["model", "known"], ["waiting for you", "known"]]);
    w.log(w.main, [...before, at(9, f.prompt("next"), repo), answered(10, repo)]);
    assert.deepStrictEqual(await doings(w), [["model", "known"], ["waiting for you", "known"], ["model", "known"]]);
    // As the first thing of a session.
    w.log(w.main, [slash(0, repo, "model"), printed(0, repo)]);
    assert.deepStrictEqual(await doings(w), []);
}));

test("after main was interrupted, a local command still owes no reply", () => world(async (w) => {
    const repo = w.at("repo");
    w.log(w.main, [at(0, f.prompt("go"), repo), calling(1, repo, "a"), at(2, f.user("[Request interrupted by user]"), repo),
        slash(5, repo, "model"), printed(8, repo)]);
    const { segments } = (await w.snapshot()).flame.agents[0];
    assert.strictEqual(segments.at(-1).doing, "waiting for you", "the command is not taken for a reply that is still coming");
}));

test("an agent type of the user's own that reads main is no type", () => world(async (w) => {
    const repo = w.at("repo");
    w.write(w.at("repo/.claude/agents/main.md"), "made up");
    w.log(w.main, [at(0, f.prompt("go"), repo), calling(1, repo, "c", "Agent")]);
    w.log(w.agent("aaa"), [at(2, f.user("go", { isSidechain: true }), repo)]);
    w.write(w.agent("aaa", "meta.json"), { agentType: "main", toolUseId: "c" });
    const { overview } = await w.snapshot();
    assert.deepStrictEqual(overview.agents.map((a) => a.agentType), [null, null]);
}));

test("a local command's output in a system row owes no reply either", () => world(async (w) => {
    const repo = w.at("repo");
    const system = (second) => at(second, { type: "system", subtype: "local_command", uuid: `s${second}`,
        content: "<local-command-stdout>Set</local-command-stdout>" }, repo);
    const start = [at(0, f.prompt("go"), repo), answered(1, repo)];
    const waited = [["model", "known"], ["waiting for you", "known"], ["model", "known"]];
    w.log(w.main, [...start, slash(5, repo, "model"), system(8)]);
    assert.deepStrictEqual(await doings(w), waited.slice(0, 2));
    w.log(w.main, [...start, slash(5, repo, "model"), system(8), at(9, f.prompt("next"), repo), answered(10, repo)]);
    assert.deepStrictEqual(await doings(w), waited);
    // Without the command's own row there is nothing to take back, and the wait stays a wait.
    w.log(w.main, [...start, system(8), at(9, f.prompt("next"), repo), answered(10, repo)]);
    assert.deepStrictEqual(await doings(w), waited);
    // Not while a prompt is unanswered.
    w.log(w.main, [at(0, f.prompt("go"), repo), slash(1, repo, "status"), system(2)]);
    assert.deepStrictEqual((await doings(w)).at(-1), ["model", "running"]);
}));

test("a command with a reply, and output while a prompt is unanswered, keep the model's time", () => world(async (w) => {
    const repo = w.at("repo");
    w.log(w.main, [at(0, f.prompt("go"), repo), answered(1, repo), slash(5, repo, "review")]);
    assert.deepStrictEqual((await doings(w)).at(-1), ["model", "running"]);
    w.log(w.main, [at(0, f.prompt("go"), repo), slash(1, repo, "status"), printed(2, repo)]);
    assert.deepStrictEqual((await doings(w)).at(-1), ["model", "running"]);
}));

// Counted, not timed: the calls to path.resolve and the characters each is given.
async function resolved(run) {
    const before = path.resolve;
    const seen = { calls: 0, longest: 0, total: 0 };
    path.resolve = (...args) => {
        seen.calls += 1;
        const { length } = args.join("");
        seen.longest = Math.max(seen.longest, length);
        seen.total += length;
        return before(...args);
    };
    try {
        await run();
    }
    finally {
        path.resolve = before;
    }
    return seen;
}

test("a search result that lists many files costs no work for each of them", () => world(async (w) => {
    const repo = w.at("repo");
    const work = async (filenames) => {
        w.log(w.main, [f.assistant([f.toolUse("a", "Grep", { pattern: "x", path: `${repo}/a.js` })]),
            f.toolResult("a", "ok", { toolUseResult: { mode: "files_with_matches", filenames } })]
            .map((row, i) => at(i, row, repo)));
        return (await resolved(() => w.build())).calls;
    };
    await work([]); // the first build also resolves what is then kept
    assert.strictEqual(await work(Array(1000).fill("a.js")), await work([]));
}));

test("a folder longer than any real one is not resolved against for each path of a command", () => world(async (w) => {
    const rows = [f.assistant([f.toolUse("a", "Bash", { command: "cat one two three" })]), f.toolResult("a", "ok")];
    // Only the main log's folders are checked before a log is read, so an agent's log can name any folder.
    w.log(w.main, [at(0, f.prompt("x"), w.at("repo"))]);
    w.log(w.agent("bbb"), rows.map((row, i) => at(i + 1, row, `/${"d".repeat(100000)}`)));
    const { longest } = await resolved(() => w.build());
    assert.ok(longest < 10000, `${longest} characters were resolved at once`);
}));

test("the commands of one log stop being read when their paths have cost too much", () => world(async (w) => {
    const command = `cat ${Array.from({ length: 1000 }, (_, i) => `f${i}`).join(" ")}`;
    const folder = `/${"d".repeat(4000)}`;
    w.log(w.main, [at(0, f.prompt("x"), w.at("repo"))]);
    w.log(w.agent("bbb"), Array.from({ length: 40 }, (_, i) => at(i + 1,
        f.assistant([f.toolUse(`a${i}`, "Bash", { command })], { requestRef: `r${i}` }), folder)));
    const { total } = await resolved(() => w.build()); // 160 million without a limit
    assert.ok(total < 90e6, `${total} characters were resolved`);
}));

test("a searched folder is not counted as a file", () => world(async (w) => {
    const repo = w.at("repo");
    const search = (id, name, path, toolUseResult) => [
        f.assistant([f.toolUse(id, name, { pattern: "x", path })], { requestRef: `r${id}`, usage: usage(1, 1, 1, 1) }),
        f.toolResult(id, "ok", { toolUseResult })];
    const files = async (...rows) => {
        w.log(w.main, rows.flat().map((row, i) => at(i, row, repo)));
        return (await w.build()).agents[0].files.length;
    };
    const found = (filenames) => ({ mode: "files_with_matches", filenames, numFiles: filenames.length });
    const content = (text) => ({ mode: "content", filenames: [], numFiles: 0, content: text });
    assert.strictEqual(await files(search("a", "Grep", `${repo}/src`, found(["src/a.js"]))), 0);
    assert.strictEqual(await files(search("b", "Glob", `${repo}/src`, { filenames: ["src/a.js"], numFiles: 1 })), 0);
    assert.strictEqual(await files(search("c", "Grep", `${repo}/src`, content("a.js:1:x"))), 0);
    assert.strictEqual(await files(search("d", "Grep", `${repo}/src`, undefined)), 0);
    assert.strictEqual(await files(search("e", "Grep", `${repo}/a.js`, found(["a.js"]))), 1);
    assert.strictEqual(await files(search("f", "Grep", `${repo}/a.js`, content("1:x\n9:x"))), 1);
    assert.strictEqual(await files(search("g", "Grep", `${repo}/src`, content("001-init.sql:x"))), 0);
}));

test("a check after exit, or in a command bash can't read, never ran", () => {
    for (const command of ["exit 0; npm test", "cd a\nexit\nnpm run build", "npm test (", "if true; then\nnpm run lint"])
        assert.deepStrictEqual(checksOf(command), [], command);
    for (const command of ["npm test; exit 1", "cd a || exit 1; npm test", "exit | cat; npm test", "exit |& cat; npm test", "(exit 1); npm test",
        "if x; then\nexit 1\nfi; npm test"])
        assert.strictEqual(checksOf(command).length, 1, command);
});

// main's Agent call started "aaa", which stopped in the middle of a call.
function deadChild(w, result, ...later) {
    const repo = w.at("repo");
    w.log(w.main, [at(0, f.prompt("go"), repo), calling(1, repo, "c", "Agent"), ...(result ? [at(6,
        f.toolResult("c", "report", result), repo)] : [])]);
    w.log(w.agent("aaa"), [at(2, f.user("go", { isSidechain: true }), repo), calling(3, repo, "d"), ...later]);
    w.write(w.agent("aaa", "meta.json"), { agentType: "Explore", toolUseId: "c" });
    // Quiet for longer than a recent log, and for less than an open call is given.
    age(w.agent("aaa"), 8);
}
const childStatus = async (w) => (await statuses(w))[1];
const COMPLETED = { toolUseResult: { status: "completed", agentId: "aaa" } };

test("a child whose call main has the end of is not running", () => world(async (w) => {
    deadChild(w, COMPLETED);
    assert.strictEqual(await childStatus(w), "finished");
    // Even when it was written to a moment ago.
    age(w.agent("aaa"), 0);
    assert.strictEqual(await childStatus(w), "finished");
    deadChild(w, { isError: true, toolUseResult: "Error" });
    assert.strictEqual(await childStatus(w), "unknown");
    deadChild(w, { toolUseResult: { agentId: "aaa" } });
    assert.strictEqual(await childStatus(w), "unknown");
}));

test("a child that main's log says nothing final about keeps running", () => world(async (w) => {
    deadChild(w);
    assert.strictEqual(await childStatus(w), "running");
    age(w.agent("aaa"), 20);
    assert.strictEqual(await childStatus(w), "unknown");
    deadChild(w, { toolUseResult: { status: "async_launched", isAsync: true, agentId: "aaa" } });
    assert.strictEqual(await childStatus(w), "running");
    // Started again after its result.
    deadChild(w, COMPLETED, calling(30, w.at("repo"), "e"));
    assert.strictEqual(await childStatus(w), "running");
}));

test("a log is read up to 200 MB and no further", (t) => world(async (w) => {
    const repo = w.at("repo");
    w.log(w.main, [at(0, f.prompt("go"), repo)]);
    w.log(w.agent("aaa"), agentRows(repo, ["d1", "Read", { file_path: `${repo}/b.js` }]));
    const open = fs.promises.open;
    let target = w.agent("aaa");
    let size = 200 * 1024 * 1024;
    t.mock.method(fs.promises, "open", async (file, ...rest) => {
        const handle = await open(file, ...rest);
        if (file === fs.realpathSync(target)) {
            const stat = handle.stat.bind(handle);
            handle.stat = async () => Object.assign(await stat(), { size });
        }
        return handle;
    });
    assert.strictEqual((await w.build()).agents[1].steps, 3);
    size += 1;
    const over = await w.build();
    assert.deepStrictEqual([over.agents[0].steps, over.agents[1].steps], [1, null]);
    assert.ok(over.notices.includes("A log could not be read in full, so its numbers are unknown."));
    target = w.main;
    await assert.rejects(w.build(), { reason: "too-large" });
}));
