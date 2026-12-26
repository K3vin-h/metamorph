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
        for (const url of ["/api/overview", "/api/flame", "/api/agents/main/trace"]) {
            const body = await (await get(url)).text();
            assert.equal(JSON.parse(body).success, true, url);
            printed += body;
        }
        for (const url of ["/api/trace", "/api/findings", "/api/steps/0", "/api/steps/0/context", `/api/entries/${"a".repeat(64)}.1`])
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
            [[box.file, "extra", "more"], /Unexpected argument "more"/], [[__filename], /must be a \.jsonl file inside/],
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

test("an error that is not one of our own is told in fixed words, without its text", () => {
    const box = sandbox();
    try {
        const marker = "Zq7vKx2mWp9t";
        // With no config a notice would be printed first.
        fs.writeFileSync(path.join(box.data, "config.jsonc"), "{}");
        fs.writeFileSync(path.join(path.dirname(box.entry), "trace", "live.js"),
            `module.exports = { followTrace: async () => { throw new Error("${marker} /made-up/path"); } };\n`);
        const res = spawnSync(process.execPath, [box.entry, "trace", box.file], { env: box.env, encoding: "utf8", timeout: 10000 });
        assert.deepEqual([res.status, res.stdout, res.stderr], [1, "", "The trace could not start.\n"]);
        assert.ok(!`${res.stdout}${res.stderr}`.includes(marker));
    }
    finally {
        rmTemp(box.root);
    }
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
            const res = await fetch(`http://127.0.0.1:${port}/api/agents/main/trace`,
                { headers: { Authorization: `Bearer ${token}` } });
            assert.ok((await res.json()).data.steps.length > 0);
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

// The real command over HTTP. until(): pings until the data route answers as wanted.
async function followed(run) {
    const box = sandbox();
    let child;
    try {
        const port = await freePort();
        child = spawn(process.execPath, [box.entry, "trace", box.file, "--port", String(port)], { env: box.env });
        let errors = "";
        child.stderr.on("data", (chunk) => { errors += chunk; });
        const token = (await started(child)).match(/#token=([0-9a-f]+)/)[1];
        const get = async (url) => {
            const res = await fetch(`http://127.0.0.1:${port}${url}`, { headers: { Authorization: `Bearer ${token}` } });
            return { status: res.status, ...await res.json() };
        };
        const until = async (done, url = "/api/overview") => {
            const end = Date.now() + 30000;
            for (;;) {
                await get("/api/ping");
                const answer = await get(url);
                if (done(answer))
                    return answer;
                assert.ok(Date.now() < end, JSON.stringify(answer));
                await new Promise((resolve) => setTimeout(resolve, 200));
            }
        };
        const says = (sentence) => (answer) => answer.status === 403 && answer.error === sentence;
        const append = (row) => fs.appendFileSync(box.file, `${JSON.stringify(row)}\n`);
        const config = path.join(box.data, "config.jsonc");
        await run({ box, get, until, says, append, config, errors: () => withoutNote(errors) });
    }
    finally {
        child?.kill("SIGKILL");
        rmTemp(box.root);
    }
}
const callRow = () => f.assistant([f.toolUse("z", "Bash", { command: "cat private-notes.txt" })]);
const DENY = '{"read":{"denyGlobs":["**/private-notes.txt"]}}';
// A build that has the row appended after a config was written has read that config too.
async function readAgain(get, until, change) {
    const steps = (answer) => answer.data?.steps.length ?? 0;
    const before = steps(await get("/api/agents/main/trace"));
    change();
    await until((a) => steps(a) > before, "/api/agents/main/trace");
}
const exclude = JSON.stringify({ trace: { exclude: { sessions: [f.SESSION_ID] } } });
const shows = (count) => (answer) => answer.status === 200 && answer.data.agents.length === count;

test("following: an exclusion written during the run closes the facts before the next answer", { timeout: 30000 }, () =>
    followed(async ({ get, until, says, config }) => {
        fs.writeFileSync(config, exclude);
        // No ping and no change to the log: nothing may be answered from the old facts.
        for (const url of ["/api/overview", "/api/flame", "/api/agents/main/trace"])
            assert.notEqual((await get(url)).status, 200, url);
        await until(says("You exclude this session."));
        assert.equal((await get("/api/ping")).data.reason, "You exclude this session");
    }));

test("following: a subagent log or an exclusion changes while the main log does not", { timeout: 40000 }, () =>
    followed(async ({ box, until, says, config }) => {
        const dir = path.join(box.file.slice(0, -".jsonl".length), "subagents");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "agent-x.jsonl"), `${JSON.stringify(f.prompt("sub", { isSidechain: true }))}\n`);
        await until(shows(2));
        fs.writeFileSync(config, exclude);
        await until(says("You exclude this session."));
    }));

test("following: a deny rule added to Claude Code's settings alone closes the facts", { timeout: 30000 }, () =>
    followed(async ({ box, until, says }) => {
        const root = box.env.CLAUDE_CONFIG_DIR;
        fs.writeFileSync(path.join(root, "settings.json"),
            JSON.stringify({ permissions: { deny: [`Read(/${root}/projects/**)`] } }));
        await until(says("Your permission rules, or links to this session, do not let metamorph open it."));
    }));

const OFF = "Reading transcripts is off, or metamorph's settings can't be used.";

test("following: a removed data config closes the facts rather than dropping its deny rules", { timeout: 40000 }, () =>
    followed(async ({ get, until, says, append, config, errors }) => {
        await readAgain(get, until, () => {
            fs.writeFileSync(config, DENY);
            append(callRow());
        });
        fs.rmSync(config);
        append(f.prompt("after"));
        await until(says(OFF));
        // Put back, it is followed again without a change to the log.
        fs.writeFileSync(config, DENY);
        await until((a) => a.status === 200);
        assert.match(errors(), /^trace: a refresh failed \(SETTINGS_GONE\); nothing is shown\n$/);
    }));

test("following: reading turned off closes the facts and says so", { timeout: 30000 }, () =>
    followed(async ({ until, says, config, errors }) => {
        fs.writeFileSync(config, '{"read":{"transcripts":"off"}}');
        await until((a) => says(OFF)(a) && errors() !== ""); // the terminal's line comes by another way
        assert.equal(errors(), "trace: a refresh failed (READING_OFF); nothing is shown\n");
    }));

test("following: a project folder swapped for a link out of projects is not read", { timeout: 30000 }, () =>
    followed(async ({ box, get, errors }) => {
        const before = (await get("/api/agents/main/trace")).data.steps.length;
        const project = path.dirname(box.file);
        const outside = path.join(box.root, "outside");
        fs.renameSync(project, outside);
        fs.appendFileSync(path.join(outside, path.basename(box.file)), `${JSON.stringify(f.prompt("from outside"))}\n`);
        fs.symlinkSync(outside, project);
        const end = Date.now() + 15000;
        while (errors() === "" && Date.now() < end) {
            await get("/api/ping");
            await new Promise((resolve) => setTimeout(resolve, 200));
        }
        assert.match(errors(), /^trace: a refresh failed/);
        const after = await get("/api/agents/main/trace");
        assert.ok(after.status !== 200 || after.data.steps.length === before, JSON.stringify(after));
    }));

test("following: a removed plugin config, the one in use, closes the facts", { timeout: 40000 }, () =>
    followed(async ({ box, get, until, says, append }) => {
        const config = path.join(box.env.CLAUDE_PLUGIN_ROOT, "config.jsonc");
        await readAgain(get, until, () => {
            fs.writeFileSync(config, DENY);
            append(callRow());
        });
        fs.rmSync(config);
        append(f.prompt("after"));
        await until(says(OFF));
    }));

const { followedPrivacy, runTrace } = require("../dist/trace/cli.js");
const facts = require("../dist/trace/facts.js");

// The command in this process, so that the reader can be watched. built(n): after the n-th reading. started(): what
// runTrace() prints, and how to stop it.
async function inProcess({ port, built = () => {} }, run) {
    const box = sandbox();
    const before = { env: {}, log: console.log, error: console.error, build: facts.buildSnapshot,
        on: ["SIGINT", "SIGTERM"].map((signal) => [signal, process.listeners(signal)]) };
    const printed = { out: "", err: "" };
    const count = { builds: 0 };
    for (const name of Object.keys(box.env)) {
        before.env[name] = process.env[name];
        process.env[name] = box.env[name];
    }
    console.log = (line) => { printed.out += `${line}\n`; };
    console.error = (line) => { printed.err += `${line}\n`; };
    facts.buildSnapshot = async (...args) => {
        count.builds += 1;
        const snapshot = await before.build(...args);
        built(count.builds, box);
        return snapshot;
    };
    try {
        const start = async (more = {}) => runTrace([box.file, "--port", String(port ?? await freePort())],
            { dataRoot: box.data, pluginRoot: box.env.CLAUDE_PLUGIN_ROOT, claudeRoot: box.env.CLAUDE_CONFIG_DIR, ...more });
        await run({ box, start, printed, count });
    }
    finally {
        [console.log, console.error, facts.buildSnapshot] = [before.log, before.error, before.build];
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
        rmTemp(box.root);
    }
}

test("a busy port is said before anything is read", async () => {
    const busy = net.createServer().listen(0, "127.0.0.1");
    await new Promise((resolve) => busy.once("listening", resolve));
    try {
        await inProcess({ port: busy.address().port }, async ({ start, count }) => {
            await assert.rejects(start(), /is in use. Pick another with --port N/);
            assert.equal(count.builds, 0);
        });
    }
    finally {
        busy.close();
    }
});

test("a config that goes away while the session is read stops the start", () => {
    const config = (box) => path.join(box.data, "config.jsonc");
    return inProcess({ built: (n, box) => fs.rmSync(config(box)) }, async ({ box, start, printed }) => {
        fs.writeFileSync(config(box), DENY);
        await assert.rejects(start(), /settings file is gone/);
        assert.equal(printed.out, "");
    });
});

test("a followed log that has become a link out of projects never reaches the reader", { timeout: 30000 }, () =>
    inProcess({}, async ({ box, start, printed, count }) => {
        await start();
        const [, url, token] = printed.out.match(/(http:\/\/127\.0\.0\.1:\d+)\/#token=([0-9a-f]+)/);
        const project = path.dirname(box.file);
        const outside = path.join(box.root, "outside");
        fs.renameSync(project, outside);
        fs.appendFileSync(path.join(outside, path.basename(box.file)), `${JSON.stringify(f.prompt("from outside"))}\n`);
        fs.symlinkSync(outside, project);
        const end = Date.now() + 20000;
        while (printed.err === "" && count.builds === 1 && Date.now() < end) {
            await (await fetch(`${url}/api/ping`, { headers: { Authorization: `Bearer ${token}` } })).text();
            await new Promise((resolve) => setTimeout(resolve, 200));
        }
        assert.match(printed.err, /^trace: a refresh failed/);
        assert.equal(count.builds, 1);
    }));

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
        const usage = `Usage: node '${box.entry}' trace <session-id | path> [<other session>] [--port N]`;
        for (const args of [[], ["--nope"]])
            assert.ok(spawnSync(process.execPath, [box.entry, "trace", ...args], { env: box.env, encoding: "utf8" }).stderr.includes(usage.replace("node ", `CLAUDE_PLUGIN_DATA='${box.env.CLAUDE_PLUGIN_DATA}' node `)));
        assert.throws(() => require("../dist/trace/findSession.js").findSession(undefined, box.root), { message: usage.replace(box.entry, ENTRY) });
    }
    finally {
        rmTemp(box.root);
    }
});

// An excluded agent's log must not come back as a session of its own.
test("a subagent's log is not taken for a session, however it is reached", () => {
    const box = sandbox();
    try {
        const projects = path.join(box.env.CLAUDE_CONFIG_DIR, "projects");
        const dir = path.join(box.file.slice(0, -".jsonl".length), "subagents");
        const deep = path.join(dir, "workflows", "wf_1");
        fs.mkdirSync(deep, { recursive: true });
        const [sub, nested] = [dir, deep].map((folder) => path.join(folder, "agent-x.jsonl"));
        [sub, nested].forEach((file) => fs.writeFileSync(file, `${JSON.stringify(f.prompt("sub", { isSidechain: true }))}\n`));
        const link = path.join(path.dirname(box.file), "dddddddd-0000-4000-8000-000000000004.jsonl");
        fs.symlinkSync(sub, link);
        const message = "A subagent's log can't be opened as a session.";
        const { findSession } = require("../dist/trace/findSession.js");
        for (const file of [sub, nested, link])
            assert.throws(() => findSession(file, projects), { message }, file);
        for (const args of [["trace", sub], ["trace", box.file, sub]]) {
            const res = spawnSync(process.execPath, [box.entry, ...args], { env: box.env, encoding: "utf8", timeout: 10000 });
            assert.deepEqual([res.status, res.stdout], [1, ""]);
            assert.ok(res.stderr.endsWith(`${message}\n`) && !res.stderr.includes("agent-x"), res.stderr);
        }
        const chip = path.join(path.dirname(box.entry), "chip", "session.js");
        const res = spawnSync(process.execPath, [chip, "--show", "--log", sub], { env: box.env, encoding: "utf8", timeout: 10000 });
        assert.ok((res.stdout + res.stderr).includes("There is no session log that can be read."), res.stdout + res.stderr);
    }
    finally {
        rmTemp(box.root);
    }
});
