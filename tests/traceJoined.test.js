"use strict";
// End to end: one made-up home, the real server, the pane's program and the program for a terminal, each a process of
// its own. Nothing here comes from a real log.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const net = require("net");
const path = require("path");
const zlib = require("zlib");
const { spawn, spawnSync } = require("child_process");
const { mkTemp, rmTemp } = require("./_setup.js");
const f = require("./_traceFixture.js");
const words = require("../dist/chip/words.js");
const flameApi = require("../dist/chip/flame.js");

const T = Date.parse("2026-12-20T10:00:00.000Z");
const SIZE = ["--columns", "100", "--rows", "60", "--pixels", "400x400"];
const LIVE = { rules: [] };

// Text that must never leave: each field has its own, and no 6 characters of any of them may be seen anywhere.
const secrets = [];
function secret() {
    const letters = "QXZJKVWY0123456789";
    let n = secrets.length * 7919 + 104729;
    let made = "";
    for (let i = 0; i < 12; i++) {
        n = (n * 48271) % 2147483647;
        // A letter in every six: a revision or a time could hold six digits of a secret by chance.
        made += letters[n % (i % 6 === 5 ? 8 : letters.length)];
    }
    secrets[secrets.length] = made;
    return made;
}
function assertNoSecret(text, where) {
    // Some are planted in lower case, and a leak may change the case too.
    const seen = text.toLowerCase();
    for (const one of secrets) {
        for (let i = 0; i + 6 <= one.length; i++)
            assert.ok(!seen.includes(one.toLowerCase().slice(i, i + 6)), `${where} shows a piece of secret ${secrets.indexOf(one)}`);
    }
}

function rows(cwd, extra = {}) {
    const at = (ms, row) => ({ ...row, cwd, gitBranch: secret(), ...extra, timestamp: new Date(T + ms).toISOString() });
    const say = (ms, request, content, { stop, model = "claude-opus-5-6" } = {}) => {
        const row = f.assistant(content, { requestRef: request, id: `m-${request}`,
            usage: { input_tokens: 100, cache_read_input_tokens: 2000, cache_creation_input_tokens: 30, output_tokens: 40 } });
        row.message.model = model;
        row.message.stop_reason = stop;
        return at(ms, row);
    };
    return {
        at, say,
        prompt: (ms) => at(ms, f.prompt(secret())),
        use: (ms, request, ...calls) => say(ms, request, [{ type: "thinking", thinking: secret() }, f.text(secret()),
            ...calls.map(([id, name, input]) => f.toolUse(id, name, input))]),
        end: (ms, request) => say(ms, request, [f.text(secret())], { stop: "end_turn" }),
        result: (ms, id, more) => at(ms, f.toolResult(id, secret(), more)),
    };
}

function home() {
    const top = mkTemp("mm-joined-");
    const at = (...names) => path.join(top, ...names);
    for (const dir of ["home/.claude/projects/-repo", "repo/.git", "repo/src", "data", "plugin"])
        fs.mkdirSync(at(dir), { recursive: true });
    fs.writeFileSync(at("repo/.git/HEAD"), "ref: refs/heads/main\n");
    const write = (file, value) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
    };
    const log = (file, list) => write(file, list.map((r) => JSON.stringify(r)).join("\n") + "\n");
    const main = at("home/.claude/projects/-repo", `${f.SESSION_ID}.jsonl`);
    const under = (...names) => at("home/.claude/projects/-repo", f.SESSION_ID, "subagents", ...names);
    // The program runs from the plugin folder, as installed.
    fs.cpSync(path.join(__dirname, "..", "dist"), at("plugin/dist"), { recursive: true });
    const env = { PATH: process.env.PATH, HOME: at("home"), CLAUDE_CONFIG_DIR: at("home/.claude"),
        CLAUDE_PLUGIN_ROOT: at("plugin"), CLAUDE_PLUGIN_DATA: at("data") };

    write(at("home/.claude/agents/my-reviewer.md"), secret());
    write(at("home/.claude/skills/my-notes/SKILL.md"), secret());
    const denied = secret().toLowerCase();
    write(at("home/.claude/settings.json"),
        { permissions: { deny: [`Read(/${under(`agent-${denied}.jsonl`)})`] } });
    const config = at("data/config.jsonc");
    write(config, { trace: { exclude: { agents: ["left-out"] } } });

    const cwd = at("repo");
    const r = rows(cwd);
    const call = (name, input) => ["", name, input];
    const ids = ["own", "nest", "hid", "den", "odd", "flow"].map(() => `toolu_${secret()}`);
    const agent = (id, more = {}) => [id, "Agent", { prompt: secret(), description: secret(), ...more }];
    const [bash, read, skill, other, odd, write1, grep, fetch] = Array.from({ length: 8 }, () => `toolu_${secret()}`);
    const rawOwn = secret().toLowerCase();
    const raw = { own: rawOwn, nest: secret().toLowerCase(), flow: secret().toLowerCase(), hid: secret().toLowerCase(),
        den: denied, unknown: secret().toLowerCase() };
    log(main, [
        r.prompt(0),
        r.use(4000, "q1", [bash, "Bash", { command: `npm test -- ${secret()}`, description: secret() }],
            [read, "Read", { file_path: at(`repo/src/${secret()}.js`) }], [skill, "Skill", { skill: "my-notes" }],
            [other, "Skill", { skill: secret().toLowerCase() }], [odd, secret(), { value: secret() }]),
        r.result(9000, bash, { isError: true }),
        r.result(9500, read),
        r.result(9600, skill),
        r.result(9700, other),
        r.result(9800, odd),
        r.use(12000, "q2", agent(ids[0], { subagent_type: "my-reviewer" }), agent(ids[2], { subagent_type: "left-out" }),
            agent(ids[3], { subagent_type: "Explore" }),
            agent(ids[4], { subagent_type: secret().toLowerCase() }), [ids[5], "Workflow", { script: secret() }]),
        r.result(60000, ids[0], { toolUseResult: { agentId: raw.own } }),
        r.result(61000, ids[2], { toolUseResult: { agentId: raw.hid } }),
        r.result(62000, ids[3], { toolUseResult: { agentId: raw.den } }),
        r.result(63000, ids[4], { toolUseResult: { agentId: raw.unknown } }),
        r.result(64000, ids[5], { toolUseResult: { runId: "wf_1" } }),
        r.say(65000, "q3", [f.toolUse(write1, "Write", { file_path: at("repo/src/a.js"), content: secret() }),
            f.toolUse(grep, "Grep", { pattern: secret() }), f.toolUse(fetch, "WebFetch", { url: `https://${secret()}.test/` })],
        { model: secret() }),
        r.result(66000, write1, { toolUseResult: { type: "create", content: secret(), structuredPatch: [] } }),
        r.result(67000, grep),
        r.result(68000, fetch, { isError: true }),
        r.say(70000, "q4", [f.text(secret())], { model: "<synthetic>" }),
        { type: "summary", summary: secret(), leafUuid: secret() },
        r.end(72000, "q5"),
    ]);

    const s = rows(cwd, { isSidechain: true });
    const sub = (file, start, more = []) => log(file, [s.prompt(start), ...more,
        s.use(start + 3000, `r${start}`, [`x${start}`, "Bash", { command: `git status ${secret()}` }]),
        s.result(start + 5000, `x${start}`), s.end(start + 7000, `e${start}`)]);
    const meta = (file, value) => write(file.replace(/jsonl$/, "meta.json"),
        { spawnDepth: 1, finished: true, description: secret(), ...value });
    const file = (id) => under(`agent-${raw[id]}.jsonl`);
    sub(file("own"), 13000, [s.use(14000, "n1", agent(ids[1], { subagent_type: "Explore" })),
        s.result(15000, ids[1], { toolUseResult: { agentId: raw.nest } })]);
    meta(file("own"), { agentType: "my-reviewer", toolUseId: ids[0] });
    sub(file("nest"), 20000);
    meta(file("nest"), { agentType: "Explore", toolUseId: ids[1] });
    const flow = under("workflows", "wf_1", `agent-${raw.flow}.jsonl`);
    sub(flow, 30000);
    // While agents are excluded, one whose type isn't known is hidden too.
    meta(flow, { agentType: "Plan" });
    sub(file("hid"), 16000);
    meta(file("hid"), { agentType: "left-out", toolUseId: ids[2] });
    sub(file("den"), 17000);
    meta(file("den"), { agentType: "Explore", toolUseId: ids[3] });
    sub(file("unknown"), 40000);
    meta(file("unknown"), { agentType: secret().toLowerCase(), toolUseId: ids[4] });

    // A new agent whose first row is older than all others but main's.
    const addAgent = () => {
        const added = under(`agent-${secret().toLowerCase()}.jsonl`);
        meta(added, { agentType: "general-purpose", parentAgentId: "main" });
        sub(added, 1000);
    };
    const addSteps = () => fs.appendFileSync(file("nest"), [s.use(90000, "late", ["late1", "Bash", { command: secret() }]),
        s.result(91000, "late1"), s.end(92000, "late2")].map((row) => `${JSON.stringify(row)}\n`).join(""));
    // Claude Code replaces the info file once, when the agent has ended.
    const finish = () => {
        const info = file("own").replace(/jsonl$/, "meta.json");
        write(`${info}.tmp`, { ...JSON.parse(fs.readFileSync(info, "utf8")), finished: true });
        fs.renameSync(`${info}.tmp`, info);
    };
    const unfinished = () => meta(file("own"), { agentType: "my-reviewer", toolUseId: ids[0], finished: undefined });
    return { top, main, env, config, write, addAgent, addSteps, finish, unfinished,
        program: (name) => at("plugin/dist", ...name.split("/")) };
}

const freePort = () => new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
        const { port } = server.address();
        server.close(() => resolve(port));
    });
});

// The real command. get(url) -> { status, success, data, error }; until() pings and asks until done.
async function serve(box, more, run) {
    const port = await freePort();
    const child = spawn(process.execPath, [box.program("index.js"), "trace", box.main, "--port", String(port)],
        { env: { ...box.env, ...more } });
    let printed = "";
    try {
        const token = await new Promise((resolve, reject) => {
            const read = (chunk) => {
                printed += chunk;
                if (printed.includes("Ctrl+C"))
                    resolve(printed.match(/#token=([0-9a-f]+)/)[1]);
            };
            child.stdout.on("data", read);
            child.stderr.on("data", read);
            child.on("close", () => reject(new Error("the server stopped")));
        });
        const get = async (url) => {
            // Not reused: this process stands still in spawnSync long enough for the server to drop an idle connection.
            const res = await fetch(`http://127.0.0.1:${port}${url}`,
                { headers: { Authorization: `Bearer ${token}`, Connection: "close" } });
            const body = await res.text();
            assertNoSecret(body, url);
            return { status: res.status, ...JSON.parse(body) };
        };
        const until = async (url, done) => {
            const end = Date.now() + 20000;
            for (;;) {
                await get("/api/ping");
                const answer = await get(url);
                if (done(answer))
                    return answer;
                assert.ok(Date.now() < end, `${url}: ${answer.status} ${answer.error}`);
                await new Promise((resolve) => setTimeout(resolve, 200));
            }
        };
        await run({ get, until });
    }
    finally {
        child.kill("SIGKILL");
        assertNoSecret(printed, "the server's output");
    }
}

async function facts(get) {
    const [overview, flame] = [(await get("/api/overview")).data, (await get("/api/flame")).data];
    const traces = [];
    for (const agent of overview.agents)
        traces[traces.length] = (await get(`/api/agents/${agent.id}/trace`)).data;
    return { overview, flame, traces };
}

// The pane's program, as the pane runs it.
function pane(box, args, held = null) {
    const res = spawnSync(process.execPath, [box.program("chip/session.js"), "--json", "--log", box.main, ...SIZE, ...args],
        { env: box.env, input: JSON.stringify({ live: LIVE, held }), encoding: "utf8", timeout: 20000,
            maxBuffer: 16 * 1024 * 1024 });
    assert.strictEqual(res.status, 0, res.stderr);
    const answer = JSON.parse(res.stdout);
    const kept = answer.held ? zlib.gunzipSync(Buffer.from(answer.held, "base64")).toString("utf8") : "";
    // The chip's picture and packed cells are bytes, not text; its words and blocks are checked.
    const shown = { ...answer, held: null, chip: answer.chip && { ...answer.chip, cells: null, png: null } };
    assertNoSecret(JSON.stringify(shown) + kept + res.stderr, `pane ${args.join(" ")}`);
    return answer;
}

// What the page shows on its left side, from the server's answers.
function pageDetails({ overview, flame, traces }, state) {
    const trace = traces.find((t) => t.agent === (state.agent || "main"));
    return words.detailsOf({ overview, flame, trace, most: Infinity,
        line: flameApi.inOrder(flame, overview, { width: 80, smallest: 1, gap: 3 }),
        box: state.view === "flame" ? flameApi.totalsOf(flame, overview, "time") : null },
    { part: "", step: 0, measure: "time", only: "", at: 0, ...state });
}

test("page, pane and terminal show one made-up session with the same numbers and none of its text",
    { timeout: 90000 }, async () => {
        const box = home();
        try {
            await serve(box, {}, async ({ get }) => {
                // The check itself sees what was planted, in either case.
                const logs = fs.readdirSync(path.join(box.main.slice(0, -".jsonl".length), "subagents"));
                for (const planted of [fs.readFileSync(box.main, "utf8"), logs.join(" ")])
                    assert.throws(() => assertNoSecret(planted, "planted"), /shows a piece of secret/);
                const data = await facts(get);
                const { agents, hidden } = data.overview;
                assert.strictEqual(hidden, 2, "the excluded and the denied agent");
                assert.deepStrictEqual(agents.map((a) => a.name).sort(),
                    ["Explore", "Plan", "custom agent", "main", "my-reviewer"]);
                const own = agents.find((a) => a.name === "my-reviewer");
                const nested = agents.find((a) => a.name === "Explore");
                assert.deepStrictEqual([own.parentId, nested.parentId, nested.depth], ["main", own.id, 2]);
                assert.ok(agents[0].skills.some((s) => s.skill === "my-notes"));

                for (const view of ["agents", "flame", "timeline", "steps"]) {
                    for (const agent of [null, own.id]) {
                        const where = `${view} ${agent ?? "all"}`;
                        const shown = pane(box, ["--view", view, "--keep", "--picture", ...agent ? ["--agent", agent] : []]);
                        const page = pageDetails(data, { view, agent });
                        assert.deepStrictEqual(shown.nums, page.nums, where);
                        assert.strictEqual(shown.title, view === "timeline" && agent ? own.name : page.title, where);
                        assert.ok(page.nums.length > 0 || view === "steps" || view === "timeline", where);
                        if (view !== "timeline") {
                            const texts = (list) => list.map((row) => [row.label, row.text, row.end]);
                            assert.deepStrictEqual(texts(shown.rows), texts(page.rows.slice(0, shown.rows.length)), where);
                            assert.ok(shown.rows.length > 0, where);
                        }
                    }
                }

                // Handed back, the kept snapshot gives the same numbers and isn't sent again.
                const first = pane(box, ["--view", "agents", "--keep"]);
                const again = pane(box, ["--view", "agents", "--keep"], first.held);
                assert.deepStrictEqual([again.held, again.revision, again.nums], [null, first.revision, first.nums]);

                const res = spawnSync(process.execPath, [box.program("chip/session.js"), "--show", "--log", box.main],
                    { env: box.env, encoding: "utf8", timeout: 20000 });
                assert.strictEqual(res.status, 0, res.stderr);
                assertNoSecret(res.stdout + res.stderr, "the terminal");
                for (const { value, label } of pageDetails(data, { view: "agents", agent: null }).nums)
                    assert.ok(res.stdout.includes(value) && res.stdout.includes(label), `${value} ${label}\n${res.stdout}`);
                assert.ok(res.stdout.includes("my-reviewer"), res.stdout);
            });
        }
        finally {
            rmTemp(box.top);
        }
    });

test("a running server: new steps of a subagent, numbers that stay, and an exclusion that takes all away",
    { timeout: 90000 }, async () => {
        const box = home();
        try {
            await serve(box, {}, async ({ get, until }) => {
                const before = (await get("/api/overview")).data;
                const nested = before.agents.find((a) => a.name === "Explore");
                const route = `/api/agents/${nested.id}/trace`;
                const steps = (await get(route)).data.steps.length;
                const main = fs.statSync(box.main).mtimeMs;

                box.addSteps();
                await until(route, (a) => a.status === 200 && a.data.steps.length > steps);
                assert.strictEqual(fs.statSync(box.main).mtimeMs, main, "main's log was not touched");

                box.addAgent();
                const after = (await until("/api/overview",
                    (a) => a.status === 200 && a.data.agents.length > before.agents.length)).data;
                const startOf = (list, id) => {
                    const row = list.agents.find((a) => a.id === id);
                    return [row.name.replace(/ \d+$/, ""), Date.parse(list.startedAt) + row.start];
                };
                for (const { id } of before.agents)
                    assert.deepStrictEqual(startOf(after, id), startOf(before, id), id);

                const first = pane(box, ["--view", "agents", "--keep"]);
                assert.ok(first.held);
                box.write(box.config, { trace: { exclude: { sessions: [f.SESSION_ID] } } });
                assert.deepStrictEqual(pane(box, ["--view", "agents", "--keep"], first.held), { reason: "excluded" });
                assert.deepStrictEqual(pane(box, ["--view", "agents", "--have", String(first.revision)], first.held),
                    { reason: "excluded" });
                for (const url of ["/api/overview", "/api/flame", route])
                    assert.notStrictEqual((await get(url)).status, 200, url);
                const gone = await until("/api/overview", (a) => a.status === 403);
                assert.strictEqual(gone.error, "You exclude this session.");
            });
        }
        finally {
            rmTemp(box.top);
        }
    });

test("an info file replaced when its agent ends does not make the session read as changed", { timeout: 60000 },
    async () => {
        const box = home();
        try {
            box.unfinished();
            await serve(box, {}, async ({ get, until }) => {
                const { revision } = (await get("/api/overview")).data;
                box.finish();
                for (const url of ["/api/overview", "/api/flame", "/api/agents/agent-1/trace"])
                    assert.strictEqual((await get(url)).status, 200, url);
                const seen = [];
                await until("/api/overview", (a) => {
                    seen[seen.length] = a.status;
                    return a.status === 200 && a.data.revision > revision;
                });
                assert.deepStrictEqual([...new Set(seen)], [200]);
            });
        }
        finally {
            rmTemp(box.top);
        }
    });

test("METAMORPH_UNFINISHED_TRACE and the old routes change nothing", { timeout: 60000 }, async () => {
    const box = home();
    try {
        const seen = [];
        for (const more of [{}, { METAMORPH_UNFINISHED_TRACE: "1" }]) {
            await serve(box, more, async ({ get }) => {
                seen[seen.length] = await facts(get);
                for (const url of ["/api/trace", "/api/findings", "/api/steps/0", "/api/steps/1/context",
                    `/api/entries/${"a".repeat(64)}.1`])
                    assert.strictEqual((await get(url)).status, 404, url);
            });
        }
        assert.deepStrictEqual(seen[1], seen[0]);
    }
    finally {
        rmTemp(box.top);
    }
});

const NO_LOG = "There is no session log that can be read.";

// What New terminal reads and checks with, taken from the pane's program as --show hands it over.
async function newTerminal(box, run) {
    const before = Object.fromEntries(Object.keys(box.env).map((name) => [name, process.env[name]]));
    Object.assign(process.env, box.env);
    try {
        let source;
        await require(box.program("chip/session.js")).main(["--show", "--log", box.main],
            { terminal: async (given) => { source = given; } });
        await run(source);
    }
    finally {
        for (const [name, value] of Object.entries(before)) {
            if (value === undefined)
                delete process.env[name];
            else
                process.env[name] = value;
        }
    }
}

test("a main log that was deleted is gone everywhere; one that can't be opened keeps the last facts",
    { timeout: 60000 }, async () => {
        const box = home();
        try {
            await serve(box, {}, async ({ get, until }) => newTerminal(box, async ({ build, check }) => {
                const snapshot = await build({ have: 0 });
                assert.strictEqual(check(snapshot), "same");
                if (process.getuid?.() !== 0) {
                    fs.chmodSync(box.main, 0);
                    for (let i = 0; i < 12; i++) {
                        await get("/api/ping");
                        assert.strictEqual((await get("/api/overview")).status, 200);
                        await new Promise((resolve) => setTimeout(resolve, 250));
                    }
                    assert.strictEqual(check(snapshot), "same");
                    fs.chmodSync(box.main, 0o600);
                }
                const first = pane(box, ["--view", "agents", "--keep"]);
                fs.renameSync(box.main, `${box.main}.away`);
                const gone = await get("/api/overview");
                assert.deepStrictEqual([gone.status, gone.error], [403, NO_LOG]);
                assert.strictEqual(check(snapshot), "no-log");
                assert.deepStrictEqual(pane(box, ["--view", "agents", "--keep"], first.held), { reason: "no-log" });
                for (let i = 0; i < 3; i++)
                    assert.strictEqual((await get("/api/ping")).data.reason, NO_LOG.slice(0, -1));
                assert.strictEqual((await get("/api/overview")).error, NO_LOG);
                fs.renameSync(`${box.main}.away`, box.main);
                await until("/api/overview", (a) => a.status === 200);
            }));
        }
        finally {
            rmTemp(box.top);
        }
    });

test("New terminal shows nothing once the config it was started with is gone", { timeout: 60000 }, async () => {
    const box = home();
    try {
        await newTerminal(box, async ({ build, check }) => {
            const snapshot = await build({ have: 0 });
            assert.strictEqual(check(snapshot), "same");
            fs.rmSync(box.config);
            assert.strictEqual(check(snapshot), "settings");
            await assert.rejects(build({ have: 0 }), { reason: "settings" });
        });
    }
    finally {
        rmTemp(box.top);
    }
});

test("the made-up session through the pane's program and the program for a terminal", () => {
    const box = home();
    try {
        const run = (...args) => spawnSync(process.execPath, [box.program("chip/session.js"), ...args],
            { env: box.env, encoding: "utf8", timeout: 20000, maxBuffer: 16 * 1024 * 1024 });
        for (const view of ["agents", "flame", "timeline", "steps"]) {
            const res = run("--json", "--demo", "--view", view, ...SIZE);
            const answer = JSON.parse(res.stdout);
            assert.deepStrictEqual([res.status, answer.head, answer.state.view], [0, "Made-up data", view]);
        }
        const shown = run("--show", "--demo");
        assert.strictEqual(shown.status, 0, shown.stderr);
        assert.match(shown.stdout, /tester/);
    }
    finally {
        rmTemp(box.top);
    }
});
