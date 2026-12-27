"use strict";
// `trace <session> <other session>`: two made-up sessions, each in its own project, through the real command and server.
const test = require("node:test");
const assert = require("node:assert");
const http = require("http");
const fs = require("fs");
const net = require("net");
const path = require("path");
const { mkTemp, rmTemp } = require("./_setup.js");
const f = require("./_traceFixture.js");
const { runTrace } = require("../dist/trace/cli.js");
const { startServer } = require("../dist/trace/server.js");
const demo = require("../dist/chip/demo.json");

const IDS = { a: "aaaaaaaa-0000-4000-8000-000000000001", b: "bbbbbbbb-0000-4000-8000-000000000002" };
const CHANGED = "Your settings or names changed. The session is being read again.";
const OTHER = "/api/other/overview";
const T = Date.parse("2026-12-20T10:00:00.000Z");

let planted = 0;
const secrets = [];
// Letters no made-up fact uses, so a piece of one in an answer can only come from the logs.
function secret() {
    const made = `QXZJ${String(++planted).padStart(4, "0")}VWKY`;
    secrets[secrets.length] = made;
    return made;
}
function assertNoSecret(text, where) {
    assert.ok(!/qxzj|vwky/i.test(text), `${where} shows a planted secret`);
}

// One session in its own project: main, a shown agent, an excluded and a denied one, and a child of each of those.
function session(top, key) {
    const at = (...names) => path.join(top, ...names);
    const cwd = at(`repo-${key}`);
    const dir = at("home/.claude/projects", `-repo-${key}`);
    const main = path.join(dir, `${IDS[key]}.jsonl`);
    const file = (raw) => path.join(dir, IDS[key], "subagents", `agent-${raw}.jsonl`);
    const raw = Object.fromEntries(["keep", "cross", "out", "den", "outkid", "denkid"].map((name) => [name, secret().toLowerCase()]));
    const hidden = ["out", "den", "outkid", "denkid"].map((name) => file(raw[name]));
    for (const sub of [".git", ".claude/agents", "src"])
        fs.mkdirSync(path.join(cwd, sub), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".git/HEAD"), "ref: refs/heads/main\n");
    // Own names of this project: one is shown, the others belong to hidden agents.
    for (const name of [`only-${key}`, `outkid-${key}`, `denkid-${key}`])
        fs.writeFileSync(path.join(cwd, ".claude/agents", `${name}.md`), secret());
    const settings = path.join(cwd, ".claude/settings.json");
    const deny = (...files) => fs.writeFileSync(settings,
        JSON.stringify({ permissions: { deny: [file(raw.den), ...files].map((one) => `Read(/${one})`) } }));
    deny();

    let n = 0;
    const row = (ms, value) => ({ ...value, sessionId: IDS[key], cwd, gitBranch: secret(),
        timestamp: new Date(T + ms).toISOString() });
    const say = (ms, content, tokens, stop) => {
        const made = f.assistant(content, { requestRef: `${key}${++n}`, id: `m-${key}${n}`,
            usage: { input_tokens: tokens, output_tokens: tokens } });
        made.message.model = "claude-opus-5-6";
        made.message.stop_reason = stop;
        return row(ms, made);
    };
    const edit = (id) => f.toolUse(id, "Edit",
        { file_path: path.join(cwd, "src/shared.js"), old_string: secret(), new_string: secret() });
    const agent = (id, type) => f.toolUse(id, "Agent", { subagent_type: type, prompt: secret(), description: secret() });
    const done = (ms, id, more) => row(ms, f.toolResult(id, secret(), more));
    const log = (to, rows) => {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
    };
    const ids = { keep: `t-${key}-keep`, cross: `t-${key}-cross`, out: `t-${key}-out`, den: `t-${key}-den` };
    log(main, [
        row(0, f.prompt(secret())),
        say(1000, [{ type: "thinking", thinking: secret() }, f.text(secret()), edit("e0"),
            f.toolUse("c0", "Bash", { command: secret(), description: secret() }), f.toolUse("s0", "Skill", { skill: secret() }),
            f.toolUse("w0", "WebFetch", { url: `https://${secret()}.test/` }), f.toolUse("u0", secret(), { value: secret() }),
            agent(ids.keep, `only-${key}`), agent(ids.out, "left-out"),
            agent(ids.cross, `only-${key === "a" ? "b" : "a"}`),
            agent(ids.den, "Explore")], 100),
        ...["e0", "c0", "s0", "w0", "u0"].map((id) => done(2000, id, { toolUseResult: { content: secret() } })),
        { type: "summary", summary: secret(), leafUuid: secret() },
        done(60000, ids.keep, { toolUseResult: { agentId: raw.keep } }),
        done(60500, ids.cross, { toolUseResult: { agentId: raw.cross } }),
        done(61000, ids.out, { toolUseResult: { agentId: raw.out } }),
        done(62000, ids.den, { toolUseResult: { agentId: raw.den } }),
        say(70000, [f.text(secret())], 100, "end_turn"),
    ]);
    const sub = (name, meta, start, tokens, edits) => {
        const calls = Array.from({ length: edits }, (_, i) => `${name}${i}`);
        log(file(raw[name]), [row(start, f.prompt(secret())), say(start + 100, calls.map(edit), tokens),
            ...calls.map((id) => done(start + 200, id)), say(start + 300, [f.text(secret())], tokens, "end_turn")]);
        fs.writeFileSync(file(raw[name]).replace(/jsonl$/, "meta.json"),
            JSON.stringify({ spawnDepth: 1, finished: true, description: secret(), ...meta }));
    };
    sub("keep", { agentType: `only-${key}`, toolUseId: ids.keep }, 3000, 100, 1);
    sub("cross", { agentType: `only-${key === "a" ? "b" : "a"}`, toolUseId: ids.cross }, 3500, 100, 1);
    // What hidden agents did is large, so that any of it in a sum would show.
    sub("out", { agentType: "left-out", toolUseId: ids.out }, 4000, 777777, 7);
    sub("den", { agentType: "Explore", toolUseId: ids.den }, 5000, 777777, 7);
    sub("outkid", { agentType: `outkid-${key}`, parentAgentId: raw.out, spawnDepth: 2 }, 6000, 777777, 7);
    // Placed only by a call in the denied log, which is never read, so its parent can't be found.
    sub("denkid", { agentType: `denkid-${key}`, toolUseId: `t-${key}-in-den`, spawnDepth: 2 }, 7000, 777777, 7);
    // A child that its info file places under the denied agent.
    const childOfDenied = () => sub("denkid", { agentType: `denkid-${key}`, parentAgentId: raw.den, spawnDepth: 2 },
        7000, 777777, 7);
    return { id: IDS[key], main, keep: file(raw.keep), child: file(raw.denkid), hidden, deny, childOfDenied };
}

function world() {
    const top = mkTemp("mm-compare-");
    const at = (...names) => path.join(top, ...names);
    for (const dir of ["home/.claude/projects", "data", "plugin"])
        fs.mkdirSync(at(dir), { recursive: true });
    const config = (exclude = {}) => fs.writeFileSync(at("data/config.jsonc"),
        JSON.stringify({ trace: { exclude: { agents: ["left-out"], ...exclude } } }));
    config();
    return { top, config, a: session(top, "a"), b: session(top, "b"),
        env: { HOME: at("home"), CLAUDE_CONFIG_DIR: at("home/.claude") },
        roots: { dataRoot: at("data"), pluginRoot: at("plugin"), claudeRoot: at("home/.claude") } };
}

const freePort = () => new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
        const { port } = server.address();
        server.close(() => resolve(port));
    });
});

function call(server, url, { host, token = server.token, method = "GET" } = {}) {
    const headers = { Host: host ?? `localhost:${server.port}` };
    if (token !== null)
        headers.Authorization = `Bearer ${token}`;
    return new Promise((resolve, reject) => {
        http.request({ host: "127.0.0.1", port: server.port, path: url, method, headers, agent: false }, (res) => {
            let body = "";
            res.on("data", (chunk) => { body += chunk; });
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
        }).on("error", reject).end();
    });
}

// Records every file opened to be read, by any of the two ways the reader has.
async function opening(run) {
    const opened = new Set();
    const real = { open: fs.promises.open, openSync: fs.openSync };
    fs.promises.open = (file, ...rest) => (opened.add(String(file)), real.open.call(fs.promises, file, ...rest));
    fs.openSync = (file, ...rest) => (opened.add(String(file)), real.openSync.call(fs, file, ...rest));
    try {
        return await run(opened);
    }
    finally {
        Object.assign(fs.promises, { open: real.open });
        fs.openSync = real.openSync;
    }
}

// The real command in this process. args(box): what follows `trace`; get(url): one answer, checked for secrets.
async function command(box, args, run) {
    const before = { env: {}, log: console.log, error: console.error,
        on: ["SIGINT", "SIGTERM"].map((signal) => [signal, process.listeners(signal)]) };
    for (const [name, value] of Object.entries(box.env)) {
        before.env[name] = process.env[name];
        process.env[name] = value;
    }
    let printed = "";
    console.log = console.error = (line) => { printed += `${line}\n`; };
    try {
        const port = await freePort();
        await runTrace([...args, "--port", String(port)], box.roots);
        const server = { port, token: printed.match(/#token=([0-9a-f]+)/)[1] };
        await run(async (url) => {
            const res = await call(server, url);
            assertNoSecret(res.body, url);
            return { status: res.status, ...JSON.parse(res.body) };
        });
    }
    finally {
        [console.log, console.error] = [before.log, before.error];
        for (const [signal, listeners] of before.on) {
            for (const stop of process.listeners(signal).filter((l) => !listeners.includes(l))) {
                process.removeListener(signal, stop);
                await stop();
            }
        }
        for (const [name, value] of Object.entries(before.env)) {
            if (value === undefined)
                delete process.env[name];
            else
                process.env[name] = value;
        }
        assertNoSecret(printed, "the terminal");
    }
}

async function inWorld(run) {
    const box = world();
    try {
        await run(box);
    }
    finally {
        rmTemp(box.top);
    }
}

// Only main and the shown agent: hidden ones add no row, type, call, token or edit.
function assertOnlyShown(overview, key) {
    const text = JSON.stringify(overview);
    assert.deepStrictEqual(overview.agents.map((a) => a.agentType), [null, `only-${key}`, null]);
    assert.strictEqual(overview.hidden, 4);
    assert.ok(!/left-out|outkid|denkid|777777/.test(text), "nothing of a hidden agent");
    assert.deepStrictEqual(overview.agents.map((a) => a.tokens.input), [200, 200, 200]);
    assert.deepStrictEqual(overview.agents.map((a) => a.files.map((file) => file.edited)), [[1], [1], [1]]);
    assert.ok(!text.includes(`only-${key === "a" ? "b" : "a"}`), "no name of the other project");
}

test("two sessions: each shows its own agents only, and a hidden agent's log is never opened", () => inWorld((box) =>
    opening(async (opened) => {
        await command(box, [box.a.main, box.b.id], async (get) => {
            const first = await get("/api/overview");
            const second = await get(OTHER);
            assert.deepStrictEqual([first.status, second.status], [200, 200]);
            assertOnlyShown(first.data, "a");
            assertOnlyShown(second.data, "b");
            const ping = (await get("/api/ping")).data;
            assert.deepStrictEqual(ping.other, { revision: 1, reason: null, retrying: false });
            await get("/api/flame");
            for (const { id } of first.data.agents)
                assert.strictEqual((await get(`/api/agents/${id}/trace`)).status, 200, id);
            for (const url of ["/api/other/flame", "/api/other/agents/main/trace"])
                assert.strictEqual((await get(url)).status, 404, url);
        });
        for (const one of [box.a, box.b]) {
            assert.ok(opened.has(one.keep), "the spy sees the logs that are read");
            assert.deepStrictEqual(one.hidden.filter((file) => opened.has(file)), []);
        }
    })));

// A deny rule covers one log. What the denied agent started has a log of its own, which the rule doesn't name: it is
// shown without a parent, and says nothing of it. Only an exclusion takes the started agents along (contract, "Excluded agents").
test("a child of a denied agent is shown without its parent, and the denied log is not opened", () => inWorld((box) =>
    opening(async (opened) => {
        box.a.childOfDenied();
        box.b.childOfDenied();
        await command(box, [box.a.main, box.b.main], async (get) => {
            for (const [url, key] of [["/api/overview", "a"], [OTHER, "b"]]) {
                const { data } = await get(url);
                const child = data.agents.find((a) => a.agentType === `denkid-${key}`);
                assert.deepStrictEqual([child.parentId, child.depth, child.startedBy], [null, null, null]);
                assert.strictEqual(data.agents.length, 4, "main, the shown agent, the one of an unknown type and the child");
            }
        });
        const denied = [box.a, box.b].flatMap((one) => one.hidden).filter((file) => ![box.a.child, box.b.child].includes(file));
        assert.deepStrictEqual(denied.filter((file) => opened.has(file)), []);
    })));

// change(box) is made while both are being followed.
const lost = async (box, change, key, status, error) => {
    await command(box, [box.a.main, box.b.main], async (get) => {
        const [gone, kept, name] = key === "b" ? [OTHER, "/api/overview", "a"] : ["/api/overview", OTHER, "b"];
        assert.strictEqual((await get(gone)).status, 200);
        change(box);
        const answer = await get(gone);
        assert.deepStrictEqual(answer, { status, success: false, error });
        const ping = (await get("/api/ping")).data;
        assert.ok((key === "b" ? ping.other : ping).revision > 1, "the page is told");
        const still = await get(kept);
        assert.strictEqual(still.status, 200, "the other session goes on");
        assertOnlyShown(still.data, name);
    });
};

test("the second session excluded while running: 403, and the first goes on", () => inWorld((box) =>
    lost(box, () => box.config({ sessions: [box.b.id] }), "b", 403, "You exclude this session.")));

test("the first session excluded while running: the second still answers on its route", () => inWorld((box) =>
    lost(box, () => box.config({ sessions: [box.a.id] }), "a", 403, "You exclude this session.")));

test("a deny rule of the second session's own project closes it, and only it", () => inWorld((box) =>
    lost(box, () => box.b.deny(box.b.main), "b", 403, "Your permission rules, or links to this session, do not let metamorph open it.")));

test("changed limits of the second session: 409 before the next answer", () => inWorld((box) =>
    lost(box, () => box.b.deny(box.b.keep), "b", 409, CHANGED)));

test("the second session's log deleted: 403", () => inWorld((box) =>
    lost(box, () => fs.rmSync(box.b.main), "b", 403, "There is no session log that can be read.")));

test("the same log twice, a third session and a second one that can't be opened stop the start", () => inWorld(async (box) => {
    // Not the default port: another test file may hold it.
    const start = async (...args) => runTrace([...args, "--port", String(await freePort())], box.roots);
    const before = process.env.HOME;
    process.env.HOME = box.env.HOME;
    try {
        await assert.rejects(start(box.a.main, box.a.main), { message: "Pass two different sessions." });
        await assert.rejects(start(box.a.id, box.a.main), { message: "Pass two different sessions." });
        await assert.rejects(start(box.a.main, box.b.main, box.a.id), /^Error: Unexpected argument "aaaaaaaa-/);
        await assert.rejects(start(box.a.main, "cccccccc"), { message: 'No session starts with "cccccccc"' });
        await assert.rejects(start(box.a.main, "abc"), /"abc" is too short/);
        box.config({ sessions: [box.b.id] });
        await assert.rejects(start(box.a.main, box.b.main), { message: "You exclude this session." });
    }
    finally {
        process.env.HOME = before;
    }
}));

test("the same log under a second name is refused as the same log", () => inWorld(async (box) => {
    const again = path.join(path.dirname(box.a.main), "cccccccc-0000-4000-8000-000000000003.jsonl");
    fs.linkSync(box.a.main, again);
    await assert.rejects(command(box, [box.a.main, again], async () => {}), { message: "Pass two different sessions." });
}));

// ---- the server alone ----

const names = { agents: new Set(demo.names.agents), skills: new Set(demo.names.skills) };
const fake = (more = {}) => {
    const held = { ...structuredClone(demo.snapshot), names };
    return { snapshot: () => held, check: () => null, revision: () => 7,
        poll: () => ({ revision: 7, reason: null, retrying: false }), ...more };
};

async function served(live, other, run) {
    const server = await startServer(live, { port: 0, other });
    try {
        await run(server, async (url, options) => {
            const res = await call(server, url, options);
            return { status: res.status, headers: res.headers, body: JSON.parse(res.body) };
        });
    }
    finally {
        await server.close();
    }
}

test("without a second session its route is not there and the ping says null", () => served(fake(), undefined,
    async (server, get) => {
        assert.strictEqual((await get(OTHER)).status, 404);
        assert.strictEqual((await get(OTHER, { method: "POST" })).status, 404);
        assert.deepStrictEqual((await get("/api/ping")).body.data,
            { revision: 7, reason: null, retrying: false, other: null });
    }));

test("the second session's route has the host, token, method and header rules of all routes", () => served(fake(), fake(),
    async (server, get) => {
        const answer = await get(OTHER);
        assert.strictEqual(answer.status, 200);
        assert.strictEqual(answer.headers["cache-control"], "no-store");
        assert.match(answer.headers["content-security-policy"], /default-src 'none'/);
        assert.strictEqual((await get(OTHER, { token: null })).status, 401);
        assert.strictEqual((await get(OTHER, { token: "0".repeat(64) })).status, 401);
        assert.strictEqual((await get(OTHER, { host: "example.test" })).status, 403);
        assert.strictEqual((await get(OTHER, { method: "POST" })).status, 405);
    }));

test("the second session is checked before it answers, with its own names, never the first one's", async () => {
    const order = [];
    const refusing = fake({ check: () => ({ status: 409, error: CHANGED }),
        snapshot: () => { order.push("read"); return null; } });
    await served(fake(), refusing, async (server, get) => {
        assert.deepStrictEqual((await get(OTHER)).body, { success: false, error: CHANGED });
        assert.deepStrictEqual(order, []);
    });
    const held = { ...structuredClone(demo.snapshot), names: { agents: new Set(), skills: new Set() } };
    held.overview.agents[1].agentType = "only-in-the-first";
    const first = fake();
    first.snapshot().names = { agents: new Set([...names.agents, "only-in-the-first"]), skills: names.skills };
    await served(first, fake({ snapshot: () => held }), async (server, get) => {
        const answer = await get(OTHER);
        assert.deepStrictEqual([answer.status, answer.body], [500, { success: false, error: "Internal error" }]);
    });
});

test("a fault in one session's ping leaves the other one's answer", async () => {
    const broken = () => fake({ poll: () => { throw new Error("private detail"); } });
    const fault = { revision: 7, reason: "the log or the settings can't be read", retrying: true };
    const fine = { revision: 7, reason: null, retrying: false };
    await served(fake(), broken(), async (server, get) => {
        assert.deepStrictEqual((await get("/api/ping")).body.data, { ...fine, other: fault });
    });
    await served(broken(), fake(), async (server, get) => {
        assert.deepStrictEqual((await get("/api/ping")).body.data, { ...fault, other: fine });
    });
});
