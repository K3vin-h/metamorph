"use strict";
// The parked text filter handles log text and secrets. The programs that show facts must not load any of it.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const net = require("net");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const { mkTemp, rmTemp } = require("./_setup.js");
const f = require("./_traceFixture.js");

const DIST = path.join(__dirname, "..", "dist");
const PARKED = /^(?:trace|findings|skills|history|classify|safeText|sensitive|learned|removals|pieces|textForms|commonWords|passwordShape|keyShape|secret.*|privacy)\.js$/;

// A home with a session, one agent, and an agent and a skill of the user's own. loaded(): what the last run had loaded.
function box() {
    const top = mkTemp("mm-loaded-");
    const at = (...names) => path.join(top, ...names);
    const write = (file, text) => {
        fs.mkdirSync(path.dirname(at(file)), { recursive: true });
        fs.writeFileSync(at(file), text);
    };
    ["repo/.git/HEAD", "data"].forEach((dir) => fs.mkdirSync(at(dir), { recursive: true }));
    write("home/.claude/agents/my-helper.md", "");
    write("home/.claude/skills/my-skill/SKILL.md", "");
    const here = (row) => ({ ...row, cwd: at("repo") });
    const log = f.writeSession(at("home/.claude/projects"), [f.prompt("go"),
        f.assistant([f.toolUse("c1", "Agent", { subagent_type: "my-helper", prompt: "x" })]), f.toolResult("c1", "done")].map(here));
    const agent = path.join(path.relative(top, log.slice(0, -".jsonl".length)), "subagents", "agent-a1");
    write(`${agent}.jsonl`, `${JSON.stringify({ ...here(f.prompt("x")), isSidechain: true, agentId: "a1" })}\n`);
    write(`${agent}.meta.json`, JSON.stringify({ agentType: "my-helper", toolUseId: "c1" }));
    write("report.js", `process.on("exit", () => require("fs").writeFileSync(${JSON.stringify(at("loaded.json"))},
        JSON.stringify(Object.keys(require.cache))));`);
    const env = { PATH: process.env.PATH, HOME: at("home"), USERPROFILE: at("home"), CLAUDE_CONFIG_DIR: at("home/.claude"),
        CLAUDE_PLUGIN_ROOT: path.join(DIST, ".."), CLAUDE_PLUGIN_DATA: at("data") };
    return { top, log, env, args: (program, ...rest) => ["-r", at("report.js"), path.join(DIST, program), ...rest],
        loaded: () => {
            const files = JSON.parse(fs.readFileSync(at("loaded.json"), "utf8")).map((file) => path.basename(file));
            fs.rmSync(at("loaded.json"));
            return files;
        } };
}
const assertClean = (files, needed, what) => {
    assert.ok(files.includes(needed), `${what}: ${needed} is loaded`);
    assert.deepStrictEqual(files.filter((file) => PARKED.test(file)), [], what);
};
const freePort = () => new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
        const { port } = server.address();
        server.close(() => resolve(port));
    });
});

test("the pane's program loads none of the parked text filter", { timeout: 60000 }, () => {
    const b = box();
    try {
        const run = (input, ...rest) => spawnSync(process.execPath, b.args("chip/session.js", ...rest),
            { env: b.env, input: JSON.stringify(input), encoding: "utf8", timeout: 20000 });
        run({}, "--what");
        assertClean(b.loaded(), "facts.js", "loading alone");
        const live = { rules: [], directories: [] };
        const size = ["--columns", "72", "--rows", "30", "--pixels", "512x256"];
        let held;
        for (const view of ["agents", "flame", "timeline", "steps"]) {
            const { stdout } = run({ live, held }, "--json", "--log", b.log, "--view", view, ...size, "--keep");
            const answer = JSON.parse(stdout);
            assert.strictEqual(answer.reason, undefined, view);
            // The name is one from the disk, so the deny rules were asked.
            if (view === "agents")
                assert.ok(stdout.includes("my-helper"));
            assertClean(b.loaded(), "facts.js", view);
            held ??= answer.held;
        }
        run({}, "--show", "--log", b.log);
        assertClean(b.loaded(), "terminal.js", "--show");
    }
    finally {
        rmTemp(b.top);
    }
});

test("`trace` loads none of the parked text filter", { timeout: 60000 }, async () => {
    const b = box();
    let child;
    try {
        spawnSync(process.execPath, b.args("index.js", "trace"), { env: b.env, timeout: 20000 });
        assertClean(b.loaded(), "facts.js", "loading alone");
        child = spawn(process.execPath, b.args("index.js", "trace", b.log, "--port", String(await freePort())), { env: b.env });
        const ended = new Promise((resolve) => child.on("exit", resolve));
        const url = await new Promise((resolve, reject) => {
            let printed = "";
            child.stdout.on("data", (chunk) => {
                printed += chunk;
                const ready = /http:\S+#token=[0-9a-f]+/.exec(printed);
                if (ready)
                    resolve(new URL(ready[0]));
            });
            child.on("exit", () => reject(new Error("the server did not start")));
        });
        const get = async (part) => {
            const res = await fetch(new URL(part, url), { headers: { Authorization: `Bearer ${url.hash.slice("#token=".length)}` } });
            assert.strictEqual(res.status, 200, part);
            return res.text();
        };
        assert.ok((await get("/api/overview")).includes("my-helper"));
        await get("/api/flame");
        await get("/api/agents/main/trace");
        child.kill("SIGTERM");
        await ended;
        assertClean(b.loaded(), "server.js", "trace");
    }
    finally {
        child?.kill("SIGKILL");
        rmTemp(b.top);
    }
});
