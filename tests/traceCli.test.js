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
        CLAUDE_PLUGIN_DATA: data };
    return { root, data, file, env };
}
const listing = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? [full, ...listing(full)] : [`${full} ${fs.statSync(full).mtimeMs}`];
}).sort();

test("errors go to stderr with exit 1 and write nothing", () => {
    const box = sandbox();
    try {
        const before = listing(box.root);
        const run = (...args) => spawnSync(process.execPath, [ENTRY, "trace", ...args], { env: box.env, encoding: "utf8" });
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
        const run = (...args) => spawnSync(process.execPath, [ENTRY, "trace", ...args], { env: box.env, encoding: "utf8" });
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
            child = spawn(process.execPath, [ENTRY, "trace", f.SESSION_ID.slice(0, 8), "--port", String(port)],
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

test("findings read the saved history and leave it as it was", { timeout: 20000 }, async () => {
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
        child = spawn(process.execPath, [ENTRY, "trace", box.file, "--port", String(port)], { env: box.env });
        const token = (await started(child)).match(/#token=([0-9a-f]+)/)[1];
        const res = await fetch(`http://127.0.0.1:${port}/api/findings`, { headers: { Authorization: `Bearer ${token}` } });
        const { data } = await res.json();
        const tools = data.findings.find((c) => c.id === "tools");
        assert.equal(tools.items.find((i) => i.name === "WebFetch").note, "used in 1 other saved session");
        assert.equal(data.findings.find((c) => c.id === "skills").more, 15);
        assert.deepEqual(data.notChecked, []);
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
        child = spawn(process.execPath, [ENTRY, "trace", box.file], { env: box.env });
        // A busy 4870 on this machine is reported by number, which proves the default just as well.
        const output = await started(child).catch((err) => err.message);
        assert.match(output, /127\.0\.0\.1:4870\/#token=|Port 4870 is in use/);
    }
    finally {
        child?.kill("SIGKILL");
        rmTemp(box.root);
    }
});
