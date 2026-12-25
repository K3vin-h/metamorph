"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const net = require("net");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const { mkTemp, rmTemp } = require("./_setup.js");
const f = require("./_traceFixture.js");

const ENTRY = path.join(__dirname, "..", "dist", "index.js");

// A fully pinned environment: the command can only see the temp folders.
function sandbox() {
    const root = mkTemp("mm-cli-");
    const [home, data, plugin] = ["home", "data", "plugin"].map((name) => path.join(root, name));
    [home, data, plugin].forEach((dir) => fs.mkdirSync(dir));
    const file = f.writeSession(path.join(home, ".claude", "projects"), f.skillSession());
    const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
        CLAUDE_PLUGIN_ROOT: plugin, CLAUDE_PLUGIN_DATA: data };
    // The program runs from the plugin folder, as installed: any other folder named there is ignored.
    fs.cpSync(path.join(__dirname, "..", "dist"), path.join(plugin, "dist"), { recursive: true });
    return { root, data, file, env, entry: path.join(plugin, "dist", "index.js") };
}
const listing = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? [full, ...listing(full)] : [`${full} ${fs.statSync(full).mtimeMs}`];
}).sort();

// The old switch is gone: setting it, as a project's settings could, changes nothing.
test("serves facts only: no text of the log, no text routes, whatever variable is set", { timeout: 30000 }, async () => {
    const box = sandbox();
    let child;
    try {
        const secret = "Zq7vKx2mWp9t";
        f.writeSession(path.join(box.env.HOME, ".claude", "projects"), [f.prompt(secret),
            f.assistant([f.text(secret), f.toolUse("s1", secret, { command: secret, file_path: `/${secret}` })]),
            f.toolResult("s1", secret, { isError: true }), "not a row"].map((row) => ({ ...row, cwd: `/${secret}` })));
        const before = listing(box.root);
        const port = await freePort();
        child = spawn(process.execPath, [box.entry, "trace", box.file, "--port", String(port)],
            { env: { ...box.env, METAMORPH_UNFINISHED_TRACE: "1" } });
        let printed = "";
        child.stdout.on("data", (chunk) => { printed += chunk; });
        child.stderr.on("data", (chunk) => { printed += chunk; });
        const token = (await started(child)).match(/#token=([0-9a-f]+)/)[1];
        const get = (url) => fetch(`http://127.0.0.1:${port}${url}`, { headers: { Authorization: `Bearer ${token}` } });
        for (const url of ["/api/overview", "/api/trace"]) {
            const body = await (await get(url)).text();
            assert.equal(JSON.parse(body).data.factsOnly, true, url);
            printed += body;
        }
        for (const url of ["/api/findings", "/api/steps/0", "/api/steps/0/context", `/api/entries/${"a".repeat(64)}.1`])
            assert.equal((await get(url)).status, 404, url);
        assert.ok(!printed.includes(secret.slice(0, 6)), printed);
        assert.deepEqual(listing(box.root), before);
    }
    finally {
        child?.kill("SIGKILL");
        rmTemp(box.root);
    }
});

test("an excluded session is refused in fixed words", () => {
    const box = sandbox();
    try {
        fs.writeFileSync(path.join(box.data, "config.jsonc"), JSON.stringify({ trace: { exclude: { sessions: [f.SESSION_ID] } } }));
        const res = spawnSync(process.execPath, [box.entry, "trace", box.file], { env: box.env, encoding: "utf8", timeout: 10000 });
        assert.deepEqual([res.status, res.stdout, res.stderr], [1, "", "You exclude this session.\n"]);
    }
    finally {
        rmTemp(box.root);
    }
});

test("errors go to stderr with exit 1 and write nothing", () => {
    const box = sandbox();
    try {
        const before = listing(box.root);
        const run = (...args) => spawnSync(process.execPath, [box.entry, "trace", ...args], { env: box.env, encoding: "utf8" });
        const cases = [[[], /Usage/], [["ffffffff"], /No session starts with/], [[box.file, "--port", "0"], /--port/],
            [[box.file, "--port", "x"], /--port/], [[box.file, "--port"], /--port/], [[box.file, "--nope"], /Unexpected/],
            [[box.file, "extra"], /Unexpected/], [[__filename], /must be a \.jsonl file inside/],
            [["0a1b2c3"], /at least 8 characters/], [["a"], /at least 8 characters/]];
        for (const [args, message] of cases) {
            const res = run(...args);
            assert.equal(res.status, 1, args.join(" "));
            assert.equal(res.stdout, "");
            assert.match(res.stderr, message);
            assert.ok(!res.stderr.includes("    at "), "stack trace printed");
        }
        assert.deepEqual(listing(box.root), before);
        fs.writeFileSync(path.join(box.data, "config.jsonc"), '{"read":{"transcripts":"off"}}');
        const off = listing(box.root);
        assert.match(run(box.file).stderr, /Transcript reading is off/);
        assert.deepEqual(listing(box.root), off);
    }
    finally {
        rmTemp(box.root);
    }
});

const freePort = () => new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
        const { port } = server.address();
        server.close(() => resolve(port));
    });
});

test("errors quote no folder or file name, and no control characters", () => {
    const box = sandbox();
    try {
        const dir = path.join(box.env.HOME, ".claude", "projects", "-home-u-code-planted");
        fs.mkdirSync(dir);
        ["1111", "2222"].forEach((end) => fs.writeFileSync(path.join(dir, `abcdef01-${end}.jsonl`), ""));
        const run = (...args) => spawnSync(process.execPath, [box.entry, "trace", ...args], { env: box.env, encoding: "utf8" });
        assert.equal(withoutNote(run("abcdef01").stderr), '"abcdef01" matches 2 sessions. Pass the path of one.\n');
        const hostile = run("--x\u001b]0;title\u0007\u009b31m\r").stderr;
        assert.match(hostile, /Unexpected argument "--x]0;title31m"/);
    }
    finally {
        rmTemp(box.root);
    }
});

// Resolves with everything printed once the command says how to stop, or rejects if it exits first.
function started(child) {
    return new Promise((resolve, reject) => {
        let out = "";
        let err = "";
        child.stderr.on("data", (chunk) => { err += chunk; });
        child.stdout.on("data", (chunk) => {
            out += chunk;
            if (out.includes("Ctrl+C"))
                resolve(out);
        });
        child.on("close", () => reject(new Error(`exited early: ${out}${err}`)));
    });
}
const exitOf = (child) => new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));

for (const signal of ["SIGTERM", "SIGINT"]) {
    test(`starts, answers, and stops cleanly on ${signal} without writing`, { timeout: 20000 }, async () => {
        const box = sandbox();
        let child;
        try {
            const before = listing(box.root);
            const port = await freePort();
            child = spawn(process.execPath, [box.entry, "trace", f.SESSION_ID.slice(0, 8), "--port", String(port)],
                { env: box.env });
            const exited = exitOf(child);
            let printed = "";
            child.stdout.on("data", (chunk) => { printed += chunk; });
            const output = await started(child);
            assert.ok(output.includes(`Trace ready: http://127.0.0.1:${port}/#token=`), output);
            assert.ok(output.includes(`ssh -L ${port}:127.0.0.1:${port} <this-machine>`), output);
            assert.match(output, /link stops working when this command stops/);
            assert.ok(!output.includes("localhost"), output);
            const token = output.match(/#token=([0-9a-f]+)/)[1];
            const res = await fetch(`http://127.0.0.1:${port}/api/trace`,
                { headers: { Authorization: `Bearer ${token}` } });
            assert.equal((await res.json()).data.steps.length, 7);
            child.kill(signal);
            assert.deepEqual(await exited, { code: 0, signal: null });
            assert.equal(printed.match(/^Server stopped\.$/gm)?.length, 1, printed);
            assert.deepEqual(listing(box.root), before);
        }
        finally {
            child?.kill("SIGKILL");
            rmTemp(box.root);
        }
    });
}

test("the default port is 4870", { timeout: 20000 }, async () => {
    const box = sandbox();
    let child;
    try {
        child = spawn(process.execPath, [box.entry, "trace", box.file], { env: box.env });
        // A busy 4870 on this machine is reported by number, which proves the default just as well.
        const output = await started(child).catch((err) => err.message);
        assert.match(output, /127\.0\.0\.1:4870\/#token=|Port 4870 is in use/);
    }
    finally {
        child?.kill("SIGKILL");
        rmTemp(box.root);
    }
});

// A named data folder that holds no config.jsonc adds this line; these tests are about what else is said.
const withoutNote = (text) => text.replace(/^metamorph: no config\.jsonc in .*\n/gm, "");

// The real command over HTTP. until(): pings until the state matches, within the pause between rebuilds.
async function followed(run) {
    const box = sandbox();
    let child;
    try {
        const port = await freePort();
        child = spawn(process.execPath, [box.entry, "trace", box.file, "--port", String(port)], { env: box.env });
        let errors = "";
        child.stderr.on("data", (chunk) => { errors += chunk; });
        const token = (await started(child)).match(/#token=([0-9a-f]+)/)[1];
        const get = async (url) => (await (await fetch(`http://127.0.0.1:${port}${url}`,
            { headers: { Authorization: `Bearer ${token}` } })).json()).data;
        const until = async (done) => {
            const end = Date.now() + 15000;
            for (;;) {
                const state = await get("/api/ping");
                if (done(state))
                    return state;
                assert.ok(Date.now() < end, JSON.stringify(state));
                await new Promise((resolve) => setTimeout(resolve, 200));
            }
        };
        const append = (row) => fs.appendFileSync(box.file, `${JSON.stringify(row)}\n`);
        const config = path.join(box.data, "config.jsonc");
        await run({ box, get, until, append, config, errors: () => withoutNote(errors) });
    }
    finally {
        child?.kill("SIGKILL");
        rmTemp(box.root);
    }
}
const callRow = () => f.assistant([f.toolUse("z", "Bash", { command: "cat private-notes.txt" })]);
const DENY = '{"read":{"denyGlobs":["**/private-notes.txt"]}}';

test("following: an exclusion written during the run closes the facts at the next change", { timeout: 30000 }, () =>
    followed(async ({ get, until, append, config, errors }) => {
        fs.writeFileSync(config, JSON.stringify({ trace: { exclude: { sessions: [f.SESSION_ID] } } }));
        append(f.prompt("after"));
        const state = await until((s) => s.reason !== null);
        assert.deepEqual([state.version, state.reason], [2, "You exclude this session"]);
        assert.equal(await get("/api/trace"), undefined);
        assert.equal(errors(), "trace: a refresh failed (FactsError); nothing is shown\n");
    }));

test("following: a subagent log or an exclusion changes while the main log does not", { timeout: 40000 }, () =>
    followed(async ({ box, get, until, config }) => {
        const dir = path.join(box.file.slice(0, -".jsonl".length), "subagents");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "agent-x.jsonl"), `${JSON.stringify(f.prompt("sub", { isSidechain: true }))}\n`);
        await until((s) => s.version === 2);
        assert.equal((await get("/api/overview")).agents.length, 2);
        fs.writeFileSync(config, JSON.stringify({ trace: { exclude: { sessions: [f.SESSION_ID] } } }));
        assert.equal((await until((s) => s.reason !== null)).reason, "You exclude this session");
    }));

test("following: a deny rule added to Claude Code's settings alone closes the facts", { timeout: 30000 }, () =>
    followed(async ({ box, get, until }) => {
        const root = box.env.CLAUDE_CONFIG_DIR;
        fs.writeFileSync(path.join(root, "settings.json"),
            JSON.stringify({ permissions: { deny: [`Read(/${root}/projects/**)`] } }));
        assert.equal((await until((s) => s.reason !== null)).version, 2);
        assert.equal(await get("/api/trace"), undefined);
    }));

test("following: an agent keeps its number when one is added", { timeout: 40000 }, () =>
    followed(async ({ box, get, until }) => {
        const dir = path.join(box.file.slice(0, -".jsonl".length), "subagents");
        const add = (raw) => fs.writeFileSync(path.join(dir, `agent-${raw}.jsonl`),
            `${JSON.stringify(f.prompt("sub", { isSidechain: true }))}\n`);
        const ids = async () => (await get("/api/overview")).agents.map((a) => a.id);
        fs.mkdirSync(dir, { recursive: true });
        add("x");
        await until((s) => s.version === 2);
        // Listed ahead of the one that was there first.
        add("a");
        await until((s) => s.version === 3);
        assert.deepEqual(await ids(), ["main", "agent 2", "agent 1"]);
    }));

test("following: a removed data config closes the facts rather than dropping its deny rules", { timeout: 40000 }, () =>
    followed(async ({ get, until, append, config, errors }) => {
        fs.writeFileSync(config, DENY);
        append(callRow());
        await until((s) => s.version === 2);
        fs.rmSync(config);
        append(f.prompt("after"));
        const state = await until((s) => s.version > 2 || s.reason !== null);
        assert.deepEqual([state.version, state.reason], [3, "the log or the settings can't be read"]);
        assert.equal(await get("/api/trace"), undefined);
        // Put back, it is followed again without a change to the log.
        fs.writeFileSync(config, DENY);
        await until((s) => s.reason === null && s.version === 4);
        assert.match(errors(), /^trace: a refresh failed \(SETTINGS_GONE\); nothing is shown\n$/);
    }));

test("following: reading turned off closes the facts and says so", { timeout: 30000 }, () =>
    followed(async ({ get, until, append, config, errors }) => {
        fs.writeFileSync(config, '{"read":{"transcripts":"off"}}');
        append(f.prompt("after"));
        const state = await until((s) => s.reason !== null);
        assert.deepEqual([state.version, state.reason], [2, "reading transcripts is turned off in the settings"]);
        assert.equal(await get("/api/trace"), undefined);
        assert.equal(errors(), "trace: a refresh failed (READING_OFF); nothing is shown\n");
    }));

test("following: a project folder swapped for a link out of projects is not read", { timeout: 30000 }, () =>
    followed(async ({ box, get, until }) => {
        const project = path.dirname(box.file);
        const outside = path.join(box.root, "outside");
        fs.renameSync(project, outside);
        fs.appendFileSync(path.join(outside, path.basename(box.file)), `${JSON.stringify(f.prompt("from outside"))}\n`);
        fs.symlinkSync(outside, project);
        const state = await until((s) => s.version > 1 || s.reason !== null);
        assert.equal(state.version, 1);
        assert.equal((await get("/api/trace")).steps.length, 7);
    }));

test("following: a removed plugin config, the one in use, closes the facts", { timeout: 40000 }, () =>
    followed(async ({ box, get, until, append }) => {
        const config = path.join(box.env.CLAUDE_PLUGIN_ROOT, "config.jsonc");
        fs.writeFileSync(config, DENY);
        append(callRow());
        await until((s) => s.version === 2);
        fs.rmSync(config);
        append(f.prompt("after"));
        const state = await until((s) => s.version > 2 || s.reason !== null);
        assert.equal(state.version, 3);
        assert.equal(await get("/api/trace"), undefined);
    }));

const { followedPrivacy } = require("../dist/trace/cli.js");

// A data config with a deny rule over a plugin copy without one. during(): runs as the data config is read.
async function reading(run) {
    const box = sandbox();
    const read = fs.readFileSync;
    try {
        const plugin = box.env.CLAUDE_PLUGIN_ROOT;
        const config = path.join(box.data, "config.jsonc");
        fs.writeFileSync(path.join(plugin, "config.jsonc"), '{"read":{"denyGlobs":[]}}');
        const during = (file, swap) => {
            fs.readFileSync = (target, ...rest) => {
                if (target === file)
                    swap();
                return read(target, ...rest);
            };
        };
        const privacy = () => followedPrivacy(box.data, plugin, box.root);
        // Past the granularity of file times.
        const settled = () => new Promise((resolve) => setTimeout(resolve, 50));
        await run({ box, plugin, config, during, privacy, settled });
    }
    finally {
        fs.readFileSync = read;
        rmTemp(box.root);
    }
}

test("settings: a link's target changing during the read is a failure", () =>
    reading(async ({ box, config, during, privacy, settled }) => {
        const target = path.join(box.root, "real.jsonc");
        fs.writeFileSync(target, DENY);
        fs.symlinkSync(target, config);
        const load = privacy();
        assert.deepEqual(load().denyGlobs, ["**/private-notes.txt"]);
        await settled();
        during(config, () => fs.writeFileSync(target, "{}"));
        assert.throws(load, { code: "SETTINGS_GONE" });
    }));

test("settings: a config renamed away and back during one read is a failure", () =>
    reading(async ({ plugin, config, during, privacy, settled }) => {
        fs.writeFileSync(config, DENY);
        const load = privacy();
        await settled();
        fs.readFileSync = ((read) => (target, ...rest) => {
            if (target === config)
                fs.renameSync(config, `${config}.away`);
            // Back once the reader has moved on to the plugin's copy.
            if (target === path.join(plugin, "config.jsonc"))
                fs.renameSync(`${config}.away`, config);
            return read(target, ...rest);
        })(fs.readFileSync);
        assert.throws(load, { code: "SETTINGS_GONE" });
    }));

test("settings: a broken link or a link loop stops startup with the usual message", { timeout: 20000 }, () => {
    for (const [target, code] of [["nowhere.jsonc", "ENOENT"], ["config.jsonc", "ELOOP"]]) {
        const box = sandbox();
        try {
            const config = path.join(box.data, "config.jsonc");
            fs.symlinkSync(path.join(box.data, target), config);
            const res = spawnSync(process.execPath, [box.entry, "trace", box.file], { env: box.env, encoding: "utf8" });
            assert.equal(res.status, 1);
            assert.ok(res.stderr.includes(`Can't read privacy config ${config} (${code})`), res.stderr);
        }
        finally {
            rmTemp(box.root);
        }
    }
});

test("usage names the script by its full path", () => {
    const box = sandbox();
    try {
        const usage = `Usage: node '${box.entry}' trace <session-id | path> [--port N]`;
        for (const args of [[], ["--nope"]])
            assert.ok(spawnSync(process.execPath, [box.entry, "trace", ...args], { env: box.env, encoding: "utf8" }).stderr.includes(usage.replace("node ", `CLAUDE_PLUGIN_DATA='${box.env.CLAUDE_PLUGIN_DATA}' node `)));
        assert.throws(() => require("../dist/trace/findSession.js").findSession(undefined, box.root), { message: usage.replace(box.entry, ENTRY) });
    }
    finally {
        rmTemp(box.root);
    }
});
