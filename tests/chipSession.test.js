"use strict";
// The pane's program, with a stand-in for the reader (dist/trace/facts.js as the contract says it) over the sample files.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { spawnSync } = require("node:child_process");
const { main } = require("../dist/chip/session.js");
const { FactsError } = require("../dist/trace/factsCheck.js");

const ROOT = path.join(__dirname, "..");
const ID = "0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d";
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "chip-session-"));
Object.assign(process.env, { HOME, CLAUDE_CONFIG_DIR: path.join(HOME, ".claude"), CLAUDE_PLUGIN_DATA: path.join(HOME, "data"),
    CLAUDE_PLUGIN_ROOT: ROOT });
const LOG = path.join(HOME, ".claude", "projects", "-made-up", `${ID}.jsonl`);
fs.mkdirSync(path.dirname(LOG), { recursive: true });
fs.writeFileSync(LOG, "");
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

const made = require("../dist/chip/demo.json");
const names = () => ({ agents: new Set(made.names.agents), skills: new Set(made.names.skills) });
const snapshot = (o = {}, edit = (x) => x) => {
    const copy = JSON.parse(edit(JSON.stringify(made.snapshot)));
    for (const part of [copy.overview, copy.flame, ...copy.traces]) part.session.id = ID;
    return { ...copy, names: names(), policy: "rules", ticking: false, watch: [], ...o };
};
const revised = (s, revision) => {
    for (const part of [s, s.overview, s.flame, ...s.traces]) part.revision = revision;
    return s;
};
// How the snapshot travels, both ways: gzip, then base64.
const pack = (value) => zlib.gzipSync(JSON.stringify(value)).toString("base64");
const unpack = (text) => JSON.parse(zlib.gunzipSync(Buffer.from(text, "base64")));
const policy = (text) => parseInt(crypto.createHash("sha256").update(text).digest("hex").slice(0, 12), 16);
const heldOf = (s, o = {}) => ({ revision: s.revision, policy: policy(s.policy), overview: s.overview, flame: s.flame,
    traces: s.traces, ...o });

function stand({ built = () => snapshot(), allowed = "same", check = () => {} } = {}) {
    const seen = { options: [], checked: [] };
    return {
        seen,
        facts: {
            FactsError,
            buildSnapshot: async (file, projects, options) => {
                seen.options.push(options);
                return built(options);
            },
            stillAllowed: () => allowed,
            checkFacts: (tree, list) => {
                seen.checked.push([tree, list]);
                check(tree);
                return tree;
            },
        },
    };
}

async function run(args, { stdin = { live: null, held: null }, ...rest } = {}) {
    let out = "";
    const sent = stdin && { ...stdin, held: stdin.held && typeof stdin.held === "object" ? pack(stdin.held) : stdin.held };
    await main(args, { stdin: () => JSON.stringify(sent), stdout: { write: (t) => { out += t; } }, ...rest });
    return out;
}
const SIZE = ["--columns", "60", "--rows", "30", "--pixels", "480x480"];
const ask = async (more, options) => JSON.parse(await run(["--json", "--log", LOG, "--view", "agents", ...SIZE, ...more], options));

test("the demo: the made-up session, marked as made up, without reading a log or stdin", async () => {
    const out = JSON.parse(await run(["--json", "--demo", "--view", "agents", ...SIZE],
        { stdin: undefined, facts: null }));
    assert.strictEqual(out.head, "Made-up data");
    assert.strictEqual(out.title, "8 agents");
    assert.strictEqual(out.held, null);
    assert.strictEqual(Buffer.from(out.chip.cells, "base64").length, 60 * 30 * 12);
    assert.strictEqual(out.chip.png, undefined);
    assert.strictEqual(out.chip.places, undefined);
});

test("one answer holds what is drawn, a picture only when asked, and the snapshot only with --keep", async () => {
    const { facts, seen } = stand();
    const kept = await ask(["--picture", "--keep"], { facts });
    assert.strictEqual(kept.head, "This session: facts only, no text from the log");
    assert.strictEqual(Buffer.from(kept.chip.png, "base64").subarray(1, 4).toString(), "PNG");
    assert.strictEqual(kept.chip.cells, undefined);
    assert.match(kept.held, /^H4sI[A-Za-z0-9+/]+=*$/);
    assert.deepStrictEqual(Object.keys(unpack(kept.held)).sort(), ["flame", "overview", "policy", "revision", "traces"]);
    assert.strictEqual(unpack(kept.held).policy, policy("rules"));
    assert.strictEqual((await ask([], { facts })).held, null);
    assert.strictEqual(seen.options[0].have, 0, "a first reading still counts its revision from the files");
    assert.strictEqual(seen.options[0].isCurrent, true);
});

test("a snapshot handed back is used for the question and not sent again", async () => {
    // As the reader does: what it used comes back as its own parts.
    const { facts, seen } = stand({ built: ({ held: h }) => snapshot({ overview: h.overview }) });
    const held = heldOf(snapshot());
    const out = await ask(["--keep", "--agent", "main"], { facts, stdin: { live: null, held } });
    assert.strictEqual(seen.options[0].held.revision, held.revision);
    assert.strictEqual(seen.options[0].have, undefined);
    assert.strictEqual(out.held, null);
    assert.strictEqual(out.title, "main");
});

test("--have answers `same`, and --fresh reads without the kept snapshot", async () => {
    const held = heldOf(snapshot());
    const same = stand({ built: () => ({ revision: held.revision, same: true }) });
    assert.deepStrictEqual(await ask(["--have", String(held.revision)], { facts: same.facts, stdin: { held } }),
        { revision: held.revision, same: true, settings: 1 });
    assert.strictEqual(same.seen.options[0].held, undefined);
    const fresh = stand({ built: () => revised(snapshot(), 7) });
    const out = await ask(["--fresh", "--keep"], { facts: fresh.facts, stdin: { held } });
    assert.strictEqual(fresh.seen.options[0].held, undefined);
    assert.strictEqual(fresh.seen.options[0].have, 0);
    assert.strictEqual(unpack(out.held).revision, 7);
});

test("after a rebuild an open agent is found under its new number", async () => {
    const renumbered = () => revised(snapshot({}, (t) => t.replaceAll('"agent-1"', '"agent-19"')), 9);
    const { facts } = stand({ built: renumbered });
    const out = await ask(["--agent", "agent-1", "--fresh"], { facts, stdin: { held: heldOf(snapshot()) } });
    assert.strictEqual(out.state.agent, "agent-19");
    assert.strictEqual(out.gone, "");
});

test("the kept snapshot says which agents have new steps", async () => {
    const running = () => revised(snapshot({}, (t) => t.replaceAll('"running":false', '"running":true')), 9);
    const before = heldOf(snapshot());
    before.overview.agents[0].steps -= 1;
    const { facts } = stand({ built: running });
    const out = await ask(["--fresh"], { facts, stdin: { held: before } });
    assert.strictEqual(out.chip.isLit, true);
});

test("a kept snapshot of other rules or of another session is thrown away", async () => {
    const other = heldOf(snapshot());
    other.overview = { ...other.overview, session: { ...other.overview.session, id: "11111111-2222-3333-4444-555555555555" } };
    for (const held of [heldOf(snapshot(), { policy: 1 }), other, { revision: 1 }, "text"]) {
        const { facts, seen } = stand({ built: () => revised(snapshot(), 9) });
        const out = await ask(["--agent", "agent-1"], { facts, stdin: { held } });
        assert.strictEqual(out.state.agent, null, JSON.stringify(held).slice(0, 80));
        assert.match(out.gone, /no longer in the session/);
        // The reader would take one of the same rules as it is: another log's never reaches it.
        if (held.policy !== 1)
            assert.strictEqual(seen.options[0].held, undefined);
    }
});

test("a snapshot that unpacks past 50 MB, or not at all, is thrown away", async () => {
    const bomb = pack({ ...heldOf(snapshot()), pad: "x".repeat(51 * 1024 * 1024) });
    for (const held of [bomb, "H4sIAAAA", "not packed", 7]) {
        const { facts, seen } = stand();
        const out = await ask(["--agent", "main"], { facts, stdin: { held } });
        assert.strictEqual(seen.options[0].held, undefined);
        assert.match(out.gone, /no longer in the session/);
    }
});

test("a kept snapshot that is not text is never unpacked", async (t) => {
    // { length: 2e9 } would keep Buffer.from busy for minutes, before the time limit can fire.
    const from = t.mock.method(Buffer, "from");
    for (const held of [{ length: 5 }, [1, 2], 7, true]) {
        const { facts, seen } = stand();
        let out = "";
        await main(["--json", "--log", LOG, "--view", "agents", ...SIZE, "--agent", "main"],
            { facts, stdin: () => JSON.stringify({ live: null, held }), stdout: { write: (text) => { out += text; } } });
        assert.strictEqual(seen.options[0].held, undefined);
        assert.match(JSON.parse(out).gone, /no longer in the session/);
    }
    assert.deepStrictEqual(from.mock.calls.map((c) => c.arguments).filter(([, encoding]) => encoding === "base64"), []);
});

test("a kept snapshot with a null trace is thrown away", async () => {
    const { facts } = stand({ built: () => revised(snapshot(), 9) });
    const held = heldOf(snapshot(), { traces: [null] });
    for (const view of ["agents", "flame", "timeline", "steps"]) {
        const args = ["--json", "--log", LOG, "--view", view, ...SIZE];
        const plain = JSON.parse(await run(args, { facts, stdin: { held } }));
        assert.deepStrictEqual([plain.reason, plain.gone], [undefined, ""], view);
        const open = JSON.parse(await run([...args, "--agent", "agent-1"], { facts, stdin: { held } }));
        assert.strictEqual(open.state.agent, null);
        assert.match(open.gone, /no longer in the session/);
    }
});

// Else every key press would read the logs again until the log changes.
test("a kept snapshot of the same revision that was not used is replaced", async () => {
    const held = heldOf(snapshot(), { policy: 1 });
    assert.ok(unpack((await ask(["--keep"], { facts: stand().facts, stdin: { held } })).held).traces.length > 0);
});

// Which config.jsonc would be read: 0 the data folder's, 1 the plugin's copy, 2 none. The pane keeps the number, so
// that a config that goes away is noticed by the next run, which is a new process.
test("the answer says which settings were found, the worse of before and after the reading", async () => {
    const config = path.join(HOME, "data", "config.jsonc");
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, "{}");
    try {
        const { facts } = stand();
        assert.strictEqual((await ask([], { facts })).settings, 0);
        const gone = stand({ built: () => { fs.rmSync(config); return snapshot(); } });
        assert.deepStrictEqual(await ask([], { facts: gone.facts }), { reason: "settings" });
        fs.writeFileSync(config, "{}");
        const same = stand({ built: () => { fs.rmSync(config); return { revision: 3, same: true }; } });
        assert.deepStrictEqual(await ask(["--have", "3"], { facts: same.facts }), { reason: "settings" });
        assert.strictEqual((await ask([], { facts })).settings, 1);
    }
    finally {
        fs.rmSync(config, { force: true });
    }
});

test("limits that no longer allow it: the reason alone", async () => {
    for (const allowed of ["changed", "settings", "blocked", "saved", "excluded"]) {
        const { facts } = stand({ allowed });
        assert.deepStrictEqual(await ask(["--keep"], { facts }), { reason: allowed });
    }
});

test("an unchanged session is checked too before it is said to be unchanged", async () => {
    for (const allowed of ["changed", "settings", "blocked", "saved", "excluded"]) {
        const { facts } = stand({ built: () => ({ revision: 3, same: true }), allowed });
        assert.deepStrictEqual(await ask(["--have", "3"], { facts }), { reason: allowed });
    }
});

test("after an exclusion New terminal numbers everything again, also when only `r` asks", async () => {
    const config = path.join(HOME, "data", "config.jsonc");
    const log = path.join(path.dirname(LOG), "aaaaaaaa-1111-4222-8333-444444444444.jsonl");
    const subagents = path.join(log.slice(0, -".jsonl".length), "subagents");
    fs.mkdirSync(subagents, { recursive: true });
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, "{}");
    let n = 0;
    const row = (type, content, more = {}) => JSON.stringify({ type, uuid: `u${++n}`, cwd: HOME,
        timestamp: new Date(Date.UTC(2026, 11, 20, 10, 0, n)).toISOString(), ...more,
        message: { role: type, id: `m${n}`, model: "claude-opus-4-1", content, usage: { input_tokens: 1, output_tokens: 1 } } });
    const read = (id, file) => [row("assistant", [{ type: "tool_use", id, name: "Read", input: { file_path: file } }]),
        row("user", [{ type: "tool_result", tool_use_id: id, content: "x" }])];
    const write = (file, rows) => fs.writeFileSync(file, `${rows.join("\n")}\n`);
    write(log, [row("user", "go"), ...["one", "two"].flatMap((k) => [
        row("assistant", [{ type: "tool_use", id: `c${k}`, name: "Agent", input: {} }]),
        row("user", [{ type: "tool_result", tool_use_id: `c${k}`, content: "d" }], { toolUseResult: { agentId: k } })])]);
    for (const [k, type] of [["one", "secret-client"], ["two", "helper"]]) {
        fs.writeFileSync(path.join(subagents, `agent-${k}.meta.json`), JSON.stringify({ agentType: type, toolUseId: `c${k}` }));
        write(path.join(subagents, `agent-${k}.jsonl`), [row("user", "g"), ...read(`${k}r`, `/made-up/${k}`)]);
    }
    const files = (s) => s.overview.agents.map((a) => [a.id, a.files.map((f) => f.file)]);
    try {
        let given;
        await run(["--show", "--log", log], { terminal: async (o) => { given = o; } });
        assert.deepStrictEqual(files(await given.build({ have: 0 })), [["main", []], ["agent-1", [1]], ["agent-2", [2]]]);
        fs.writeFileSync(config, JSON.stringify({ trace: { exclude: { agents: ["secret-client"] } } }));
        // As the `r` key does: no check before it.
        assert.deepStrictEqual(files(await given.build({ have: 0 })), [["main", []], ["agent-1", [1]]]);
    }
    finally {
        fs.rmSync(config, { force: true });
    }
});

test("every part is checked with the names, and an answer that fails prints no text of it", async () => {
    const { facts, seen } = stand();
    await ask([], { facts });
    assert.strictEqual(seen.checked.length, 2 + made.snapshot.traces.length);
    assert.ok(seen.checked.every(([, list]) => list.agents instanceof Set));
    const secret = stand({ check: () => { throw new FactsError("failed"); } });
    assert.deepStrictEqual(await ask([], { facts: secret.facts }), { reason: "failed" });
    const two = stand({ built: () => ({ ...snapshot(), flame: { ...made.snapshot.flame, revision: 99 } }) });
    assert.deepStrictEqual(await ask([], { facts: two.facts }), { reason: "failed" });
    const mixed = stand({ built: () => ({ ...snapshot(), traces: snapshot().traces.reverse() }) });
    assert.deepStrictEqual(await ask([], { facts: mixed.facts }), { reason: "failed" });
    const short = stand({ built: () => ({ ...snapshot(), traces: [] }) });
    assert.deepStrictEqual(await ask([], { facts: short.facts }), { reason: "failed" });
});

test("no error's words are printed, and a slow reading says so", async () => {
    const broken = stand({ built: () => { throw new Error("SECRET /home/x"); } });
    assert.strictEqual(await run(["--json", "--log", LOG, "--view", "agents", ...SIZE], { facts: broken.facts }),
        JSON.stringify({ reason: "failed" }));
    const slow = stand({ built: () => new Promise(() => {}) });
    assert.deepStrictEqual(await ask([], { facts: slow.facts, limit: 20 }), { reason: "slow" });
    assert.deepStrictEqual(JSON.parse(await run(["--json", "--log", `${LOG}x`, "--view", "agents", ...SIZE],
        { facts: broken.facts })), { reason: "no-log" });
});

test("arguments of another form are refused", async () => {
    const good = ["--json", "--demo", "--view", "agents", ...SIZE];
    for (const args of [good.slice(0, 2), [...good, "--part", "a\nb"], [...good, "--agent", "agent 1"], [...good, "--step", "x"],
        [...good, "--view", "other"], [...good, "--nope"], [...good, "--have", "1", "--fresh"], ["--json", "--log", "rel", ...good.slice(2)],
        [...good, "--measure", "time2"]])
        await assert.rejects(run(args), /^Error: usage/, args.join(" "));
});

test("--show hands the program for the terminal a build and a check", async () => {
    const { facts, seen } = stand();
    let given;
    await run(["--show", "--session", ID], { facts, terminal: async (o) => { given = o; } });
    const built = await given.build({ have: 0 });
    assert.strictEqual(built.policy, "rules");
    assert.strictEqual(seen.options[0].have, 0);
    assert.strictEqual(given.check(built), "same");
    await run(["--show", "--demo"], { facts, terminal: async (o) => { given = o; } });
    assert.strictEqual(given.check(await given.build({})), "same");
});

// stdin as it comes from the pane: a real pipe, far longer than one read of it.
test("a long snapshot on stdin arrives whole, and one past the cap is dropped", () => {
    const harness = `
        const { main } = require(${JSON.stringify(path.join(ROOT, "dist", "chip", "session.js"))});
        const facts = {
            FactsError: require(${JSON.stringify(path.join(ROOT, "dist", "trace", "factsCheck.js"))}).FactsError,
            buildSnapshot: async (file, projects, o) => {
                process.stderr.write(String(o.held ? o.held.pad.length : "none"));
                return { revision: 1, same: true };
            },
        };
        main(${JSON.stringify(["--json", "--log", LOG, "--view", "agents", ...SIZE])}, { facts });
    `;
    for (const [length, seen] of [[3 * 1024 * 1024, String(3 * 1024 * 1024)], [53 * 1024 * 1024, "none"]]) {
        const held = { revision: 1, policy: 1, overview: { agents: [], session: { id: ID } }, flame: { agents: [] }, traces: [],
            pad: "x".repeat(length) };
        // Padding that gzip can't shrink to nothing is not needed: stdin itself is padded past the cap.
        const input = JSON.stringify({ live: null, held: pack(held), rest: length > 52 * 1024 * 1024 ? "x".repeat(length) : "" });
        const child = spawnSync(process.execPath, ["-e", harness], { input, encoding: "utf8",
            timeout: 30000, maxBuffer: 1024 * 1024 });
        assert.strictEqual(child.stderr, seen, child.error && child.error.code);
    }
});

test("as a program: the demo answers and exits 0, a bad call exits 1 with the usage line", () => {
    const script = path.join(ROOT, "dist", "chip", "session.js");
    const good = spawnSync(process.execPath, [script, "--json", "--demo", "--view", "steps", ...SIZE], { encoding: "utf8", timeout: 20000 });
    assert.strictEqual(good.status, 0, good.stderr);
    assert.strictEqual(JSON.parse(good.stdout).title, "Steps of main");
    const bad = spawnSync(process.execPath, [script, "--what"], { encoding: "utf8", timeout: 20000 });
    assert.strictEqual(bad.status, 1);
    assert.match(bad.stderr, /^usage: /);
});

test("a part of a file page is taken as it is", async () => {
    const out = JSON.parse(await run(["--json", "--demo", "--view", "agents", ...SIZE, "--part", "files/12"]));
    assert.deepStrictEqual([out.title, out.state.part, out.back.part], ["file 12", "files/12", "files"]);
});

test("after a rebuild an open file page stays while the file is shared, else it goes up and says so", async () => {
    const shared = (files, revision = 2) => {
        const made = revised(snapshot(), revision);
        const agents = made.overview.agents.map((a, i) => ({ ...a, files: i < 2
            ? files.map((file) => ({ file, read: 0, edited: 1, first: 1, label: null })) : [] }));
        return { ...made, overview: { ...made.overview, agents } };
    };
    const held = heldOf(shared([3, 4], 1));
    const after = async (files) => {
        const { facts } = stand({ built: () => shared(files) });
        const out = await ask(["--part", "files/3"], { facts, stdin: { live: null, held } });
        return [out.state.part, Boolean(out.gone)];
    };
    assert.deepStrictEqual(await after([3, 4]), ["files/3", false]);
    assert.deepStrictEqual(await after([4]), ["files", true]);
    assert.deepStrictEqual(await after([]), ["", true]);
});

test("New terminal does not keep the numbers of a build that then fails", async () => {
    const given = [];
    let isBroken = false;
    const { facts } = stand({
        // As buildSnapshot does: each build numbers one more file in the maps it is given.
        built: ({ numbers }) => {
            given.push([...numbers.files.values()]);
            numbers.files.set(`file${given.length}`, numbers.files.size + 1);
            return snapshot();
        },
        check: () => {
            if (isBroken)
                throw new FactsError("failed");
        },
    });
    facts.newNumbers = () => ({ agents: new Map(), files: new Map() });
    let source;
    await main(["--show", "--log", LOG], { facts, terminal: async (made) => { source = made; } });
    await source.build({});
    isBroken = true;
    await assert.rejects(source.build({}));
    isBroken = false;
    await source.build({});
    await source.build({});
    assert.deepStrictEqual(given, [[], [1], [1], [1, 2]]);
});
