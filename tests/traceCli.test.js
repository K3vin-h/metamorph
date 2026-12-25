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
    const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_ROOT: plugin,
        CLAUDE_PLUGIN_DATA: data, METAMORPH_UNFINISHED_TRACE: "1" };
    // The program runs from the plugin folder, as installed: any other folder named there is ignored.
    fs.cpSync(path.join(__dirname, "..", "dist"), path.join(plugin, "dist"), { recursive: true });
    return { root, data, file, env, entry: path.join(plugin, "dist", "index.js") };
}
const listing = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? [full, ...listing(full)] : [`${full} ${fs.statSync(full).mtimeMs}`];
}).sort();

test("trace is switched off until the text filter passes: exit 1, one line, nothing read", () => {
    const box = sandbox();
    try {
        const before = listing(box.root);
        for (const value of [undefined, "", "0", "true"]) {
            const env = { ...box.env, METAMORPH_UNFINISHED_TRACE: value };
            if (value === undefined) delete env.METAMORPH_UNFINISHED_TRACE;
            for (const args of [[box.file], ["ffffffff"], []]) {
                const res = spawnSync(process.execPath, [box.entry, "trace", ...args], { env, encoding: "utf8", timeout: 10000 });
                assert.equal(res.status, 1, res.stdout + res.stderr);
                assert.equal(res.stdout, "");
                assert.match(withoutNote(res.stderr), /^Session trace is switched off in this development version until the text filter has passed its tests\. The `main` branch still has it\.\n$/);
            }
        }
        assert.deepEqual(listing(box.root), before);
    } finally {
        fs.rmSync(box.root, { recursive: true, force: true });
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

test("TraceError messages print in full, without control characters", () => {
    const box = sandbox();
    try {
        // A folder name the secret rules would hide.
        const dir = path.join(box.env.HOME, ".claude", "projects", "-home-u-code-auth-service-worktrees-fix");
        fs.mkdirSync(dir);
        const files = ["1111", "2222"].map((end) => path.join(dir, `abcdef01-${end}.jsonl`));
        files.forEach((file) => fs.writeFileSync(file, ""));
        const run = (...args) => spawnSync(process.execPath, [box.entry, "trace", ...args], { env: box.env, encoding: "utf8" });
        const many = run("abcdef01").stderr;
        for (const file of files)
            assert.ok(many.includes(`\n${file}`), many);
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

test("findings ignore a v1 saved history and leave it as it was", { timeout: 20000 }, async () => {
    const box = sandbox();
    let child;
    try {
        f.writeSession(path.join(box.env.HOME, ".claude", "projects"), f.heavySession());
        fs.mkdirSync(path.join(box.data, "data"));
        const profile = path.join(box.data, "data", "profile.json");
        const saved = JSON.stringify({ sessions: { other: { skillLoads: { "kit:skill3": 1 },
            toolCalls: [{ toolName: "WebFetch" }] } } });
        fs.writeFileSync(profile, saved);
        const before = listing(box.root);
        const port = await freePort();
        child = spawn(process.execPath, [box.entry, "trace", box.file, "--port", String(port)], { env: box.env });
        const token = (await started(child)).match(/#token=([0-9a-f]+)/)[1];
        const res = await fetch(`http://127.0.0.1:${port}/api/findings`, { headers: { Authorization: `Bearer ${token}` } });
        const { data } = await res.json();
        const tools = data.findings.find((c) => c.id === "tools");
        assert.equal(tools.items.find((i) => i.name === "WebFetch").note, null);
        assert.equal(data.findings.find((c) => c.id === "skills").more, 15);
        assert.deepEqual(data.notChecked, ["Other sessions: no saved history of them could be read."]);
        assert.equal(fs.readFileSync(profile, "utf8"), saved);
        assert.deepEqual(listing(box.root), before);
    }
    finally {
        child?.kill("SIGKILL");
        rmTemp(box.root);
    }
});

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

test("following: a deny rule written during the run withholds an earlier step", { timeout: 30000 }, () =>
    followed(async ({ get, until, append, config }) => {
        append(callRow());
        await until((s) => s.version === 2);
        const { steps } = await get("/api/trace");
        const n = steps.length - 1;
        assert.match(steps[n].title, /private-notes/);
        fs.writeFileSync(config, DENY);
        append(f.prompt("after"));
        await until((s) => s.version === 3);
        assert.doesNotMatch((await get("/api/trace")).steps[n].title, /private-notes/);
        assert.equal((await get(`/api/steps/${n}`)).input.withheld, true);
    }));

test("following: a removed data config keeps the last trace rather than dropping its deny rules", { timeout: 40000 }, () =>
    followed(async ({ get, until, append, config, errors }) => {
        fs.writeFileSync(config, DENY);
        append(callRow());
        await until((s) => s.version === 2);
        fs.rmSync(config);
        append(f.prompt("after"));
        const state = await until((s) => s.version > 2 || s.reason !== null);
        assert.deepEqual([state.version, state.reason], [2, "the log or the settings can't be read"]);
        const { steps } = await get("/api/trace");
        assert.ok(!JSON.stringify(steps).includes("private-notes"));
        // Put back, it is followed again without a change to the log.
        fs.writeFileSync(config, DENY);
        await until((s) => s.reason === null && s.version === 3);
        assert.match(errors(), /^trace: a refresh failed \(SETTINGS_GONE\); the last version is still shown\n$/);
    }));

test("following: reading turned off keeps the last trace and says so", { timeout: 30000 }, () =>
    followed(async ({ get, until, append, config, errors }) => {
        fs.writeFileSync(config, '{"read":{"transcripts":"off"}}');
        append(f.prompt("after"));
        const state = await until((s) => s.reason !== null);
        assert.deepEqual([state.version, state.reason], [1, "reading transcripts is turned off in the settings"]);
        assert.equal((await get("/api/trace")).steps.length, 7);
        assert.equal(errors(), "trace: a refresh failed (READING_OFF); the last version is still shown\n");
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
        assert.ok(!JSON.stringify((await get("/api/trace")).steps).includes("from outside"));
    }));

test("following: a removed plugin config, the one in use, keeps the last trace", { timeout: 40000 }, () =>
    followed(async ({ box, get, until, append }) => {
        const config = path.join(box.env.CLAUDE_PLUGIN_ROOT, "config.jsonc");
        fs.writeFileSync(config, DENY);
        append(callRow());
        await until((s) => s.version === 2);
        fs.rmSync(config);
        append(f.prompt("after"));
        const state = await until((s) => s.version > 2 || s.reason !== null);
        assert.equal(state.version, 2);
        assert.ok(!JSON.stringify((await get("/api/trace")).steps).includes("private-notes"));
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
