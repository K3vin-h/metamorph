"use strict";
// The web view's scripts against a stand-in DOM. Not a browser test.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { spawnSync } = require("child_process");
const { mkTemp, rmTemp } = require("./_setup.js");
const samples = require("./_overviewSamples.js");
const { startServer } = require("../dist/trace/server.js");

const DIST = path.join(__dirname, "..", "dist");
const PUBLIC = path.join(DIST, "trace", "public");
const read = (file) => fs.readFileSync(file, "utf8");
const FIXTURE = JSON.parse(read(path.join(__dirname, "fixtures", "overview.json")));
// Every script the page loads for the view, in the page's own order.
const SCRIPTS = [...read(path.join(PUBLIC, "index.html")).matchAll(/<script src="\/([\w./-]+)"><\/script>/g)]
    .map((match) => match[1]).filter((name) => !["app.js", "context.js", "steps.js"].includes(name))
    .map((name) => name.startsWith("chip/") ? path.join(DIST, name) : path.join(PUBLIC, name));

class Node {
    constructor(tag) {
        Object.assign(this, { tag, children: [], attrs: {}, listeners: {}, dataset: {}, style: {}, className: "",
            own: "", hidden: false });
    }
    set textContent(value) { this.own = String(value); this.children = []; }
    get textContent() { return this.own + this.children.map((c) => c.textContent).join(" "); }
    append(...nodes) {
        this.children = this.children.concat(nodes.map((node) => typeof node === "string"
            ? Object.assign(new Node("#text"), { own: node }) : node));
    }
    replaceChildren(...nodes) { this.children = []; this.own = ""; this.append(...nodes); }
    setAttribute(name, value) { this.attrs[name] = String(value); }
    addEventListener(type, listener) { this.listeners[type] = listener; }
    click() { this.listeners.click({ target: this, preventDefault: () => {} }); }
    all() { return [this, ...this.children.flatMap((c) => c.all())]; }
}
const has = (node, name) => (node.attrs.class ?? node.className).split(" ").includes(name);
const find = (root, name) => root.all().filter((n) => has(n, name));
const shown = (node) => node.hidden ? "" : node.own + node.children.map(shown).join(" ");
const press = (root, label) => root.all().find((n) => n.tag === "button" && n.textContent === label).click();

async function view(overview, status = 200) {
    let root;
    const improve = Object.assign(new Node("details"), { before: (node) => { root = node; } });
    const ids = new Map([["disconnected", new Node("p")], ["improve", improve]]);
    const body = new Node("body");
    const document = { body, getElementById: (id) => ids.get(id), createElement: (tag) => new Node(tag),
        createElementNS: (_, tag) => new Node(tag) };
    const calls = [];
    const page = vm.createContext({
        document, URLSearchParams, AbortController, setTimeout, clearTimeout,
        location: { hash: "#token=abc", pathname: "/" }, history: { replaceState: () => {} }, addEventListener: () => {},
        fetch: async (url) => {
            calls[calls.length] = url;
            return { status, json: async () => status === 200 ? { success: true, data: overview }
                : { success: false, error: status === 404 ? "Not found" : "Internal error" } };
        },
    });
    for (const file of SCRIPTS)
        vm.runInContext(read(file), page, { filename: file });
    assert.deepEqual(calls, [], "nothing is asked before the trace is drawn");
    page.tracePage.overview();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const one = (name) => find(root, name)[0];
    const agent = (label) => find(root, "ov-agent").find((b) => b.textContent.startsWith(label));
    const cell = (name) => find(root, "ov-cell").find((b) => b.dataset.block === name);
    const callout = () => one("ov-callout");
    return { root, body, calls, one, agent, cell, callout };
}

test("a 404 leaves the page as it was; so does an answer that is no overview", async () => {
    for (const [data, status] of [[null, 404], [{ id: "x", title: "Rules" }, 200], [{ version: 1, agents: [] }, 200],
        [{ ...FIXTURE, version: 2 }, 200]]) {
        const { root, body, calls } = await view(data, status);
        assert.deepEqual(calls, ["/api/overview"]);
        assert.equal(root, undefined);
        assert.equal(body.className, "");
    }
});

test("another failure is said in words", async () => {
    const { root } = await view(null, 500);
    assert.match(root.textContent, /Could not load the overview: Internal error/);
});

test("goal bar, agents, chip and callout are drawn from the fixture, main and GOAL first", async () => {
    const { root, body, one, agent, cell, callout } = await view(FIXTURE);
    assert.equal(root.id, "overview");
    assert.equal(body.className, "ov-on");
    assert.match(one("ov-goal").textContent, /Add rate limiting to the sample API\.[^]*running[^]*12 agents/);
    assert.match(root.textContent, /command line/);
    assert.equal(agent("main").tag, "button");
    assert.equal(agent("main").attrs["aria-current"], "true");
    assert.match(agent("Fix the limiter tests").textContent, /finished[^]*warnings/);
    assert.match(agent("a7777777777777777").textContent, /Hidden by you/);
    assert.match(agent("a8888888888888888").textContent, /Blocked by your permission rules/);
    assert.deepEqual(find(root, "ov-cell").map((b) => b.dataset.block),
        ["goal", "context", "skills", "tools", "files", "errors", "result"]);
    assert.equal(cell("tools").style.left, "34%");
    assert.equal(cell("tools").style.width, "29%");
    assert.equal(cell("goal").attrs["aria-pressed"], "true");
    assert.match(cell("tools").attrs["aria-label"], /^TOOLS: 23\. /);
    assert.match(callout().textContent, /GOAL[^]*12\s+steps[^]*Add rate limiting/);
    cell("skills").click();
    assert.match(callout().textContent, /1\s+skill\s+planner/);
});

test("a failed mark is broken in two, others are one piece, in words too", async () => {
    const { cell, callout } = await view(FIXTURE);
    cell("errors").click();
    const rects = cell("errors").all().filter((n) => n.tag === "rect");
    assert.equal(rects.length, 2);
    assert.ok(rects.every((r) => has(r, "ov-tone-failed")));
    assert.equal(cell("goal").all().filter((n) => n.tag === "rect").length, 12);
    assert.equal(cell("errors").attrs["aria-pressed"], "true");
    assert.equal(cell("goal").attrs["aria-pressed"], "false");
    assert.match(callout().textContent, /ERRORS[^]*1[^]*Bash 1/);
});

test("picking an agent redraws chip and callout; closed agents have words and no numbers", async () => {
    const { agent, cell, callout } = await view(FIXTURE);
    cell("context").click();
    assert.match(callout().textContent, /18,000[^]*tokens in the last request/);
    agent("a7777777777777777").click();
    assert.equal(agent("a7777777777777777").attrs["aria-current"], "true");
    assert.equal(agent("main").attrs["aria-current"], "false");
    assert.equal(cell("context").attrs["aria-label"], "CONTEXT: unknown. Hidden by you");
    assert.equal(cell("context").attrs["aria-pressed"], "true");
    assert.match(callout().textContent, /unknown[^]*Hidden by you/);
    cell("files").click();
    assert.doesNotMatch(callout().textContent, /incomplete/);
});

test("the file list says it may be incomplete and is capped", async () => {
    const { agent, cell, callout } = await view(FIXTURE);
    agent("Add the rate limiter").click();
    cell("files").click();
    assert.match(callout().textContent, /may be incomplete[^]*src\/limit\.js[^]*edited[^]*src\/app\.js[^]*read/);
    const many = await view(samples.thousandFiles());
    many.agent("Task of a1").click();
    many.cell("files").click();
    assert.equal(find(many.callout(), "ov-file").length, 100);
    assert.match(many.callout().textContent, /900 more/);
});

test("main's RESULT has a line per subagent; a report shows only after its button", async () => {
    const { cell, callout } = await view(FIXTURE);
    cell("result").click();
    const lines = find(callout(), "ov-line");
    assert.equal(lines.length, 11);
    const line = lines.find((l) => l.textContent.startsWith("Fix the limiter tests"));
    assert.match(line.textContent, /Fix the limiter tests\. Report[^]*finished[^]*2 files[^]*1 commit[^]*warnings/);
    assert.doesNotMatch(shown(line), /All tests pass|reported by the agent/);
    press(line, "Show report");
    assert.match(shown(line), /reported by the agent[^]*All tests pass\./);
    press(line, "Hide report");
    assert.doesNotMatch(shown(line), /All tests pass/);
    assert.match(lines.find((l) => l.textContent.startsWith("a7777777777777777")).textContent, /Hidden by you/);
});

test("groups open and close", async () => {
    const { root } = await view(samples.sixtyAgents());
    const group = find(root, "ov-group").find((b) => b.textContent.startsWith("Explore"));
    assert.match(group.textContent, /Explore[^]*× 20/);
    const list = find(root, "ov-members")[0];
    assert.equal(group.attrs["aria-expanded"], "false");
    assert.equal(list.hidden, true);
    group.click();
    assert.equal(group.attrs["aria-expanded"], "true");
    assert.equal(list.hidden, false);
    group.click();
    assert.equal(list.hidden, true);
});

test("the timeline says it is an estimate; closed agents have words and no bar", async () => {
    const { one } = await view(FIXTURE);
    const timeline = one("ov-timeline");
    assert.match(timeline.textContent, /estimate/);
    const rows = find(timeline, "ov-span");
    assert.equal(rows.length, 12);
    const row = (label) => rows.find((r) => r.textContent.startsWith(label));
    assert.equal(find(row("a7777777777777777"), "ov-bar").length, 0);
    assert.match(row("a7777777777777777").textContent, /Hidden by you/);
    // 09:00 to 09:25, the last time known; 09:02 to 09:09 is at 8%, 28% wide.
    const [bar] = find(row("Add the rate limiter"), "ov-bar");
    assert.equal(bar.style.left, "8%");
    assert.equal(bar.style.width, "28%");
    assert.match(row("Add the rate limiter").textContent, /7 min/);
    assert.match(row("Review the limiter").textContent, /still running/);
});

test("every sample draws, every agent can be picked, and no control characters reach the page", async () => {
    for (const { name, make } of samples.SAMPLES) {
        const { root, cell } = await view(make());
        assert.ok(root, name);
        const check = () => {
            const text = root.all().map((n) => [n.own, ...Object.values(n.attrs)].join(" ")).join(" ");
            assert.doesNotMatch(text.replace(/\n/g, ""),
                /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/, name);
            assert.doesNotMatch(text, /NaN|\[object/, name);
        };
        // The main agent last, so its line per subagent is checked with every report open.
        for (const button of find(root, "ov-agent").reverse()) {
            button.click();
            for (const block of ["goal", "files", "result"]) {
                cell(block).click();
                for (const report of root.all().filter((n) => n.tag === "button" && n.textContent === "Show report"))
                    report.click();
                check();
            }
        }
    }
});

test("the sample server refuses what is no made-up overview, with one line", () => {
    const root = mkTemp("mm-ov-");
    try {
        const file = (name, text) => {
            fs.writeFileSync(path.join(root, name), text);
            return path.join(root, name);
        };
        const script = path.join(__dirname, "..", "scripts", "serve-sample.mjs");
        for (const arg of ["noSuchSample", file("other.json", "{\"version\":1}"), file("log.jsonl", JSON.stringify(FIXTURE))]) {
            // A server that started anyway would run until the time limit.
            const run = spawnSync(process.execPath, [script, arg], { encoding: "utf8", timeout: 20000 });
            assert.equal(run.status, 1, arg);
            assert.equal(run.stdout, "", arg);
            assert.match(run.stderr, /^Not a sample name or a made-up overview file\.[^\n]*\n$/, arg);
        }
    }
    finally {
        rmTemp(root);
    }
});

test("boxes that scroll can be reached by keyboard and have a name", async () => {
    const { root } = await view(FIXTURE);
    for (const name of ["ov-callout", "ov-notices"]) {
        const [box] = find(root, name);
        assert.equal(box.attrs.tabindex, "0", name);
        assert.ok(box.attrs["aria-label"], name);
    }
    assert.equal(find(find(root, "ov-timeline")[0], "ov-list")[0].attrs.tabindex, "0");
});

test("the page serves the view and the two chip files from fixed entries, under the same policy", async () => {
    const root = mkTemp("mm-ov-");
    const server = await startServer({}, { port: 0 });
    try {
        const base = `http://127.0.0.1:${server.port}`;
        for (const url of ["/chip/scene.js", "/chip/agentTree.js", "/tree.js", "/die.js", "/callout.js", "/overview.js",
            "/overview.css"]) {
            const res = await fetch(base + url);
            assert.equal(res.status, 200, url);
            assert.match(res.headers.get("content-security-policy"), /script-src 'self'; style-src 'self'/);
        }
        for (const url of ["/chip/demo.js", "/chip/..%2f..%2fconfig.js"])
            assert.equal((await fetch(base + url)).status, 401, url);
        const scripts = SCRIPTS.map((file) => read(file)).join("\n");
        assert.doesNotMatch(scripts, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|setAttribute\("style"/);
        assert.doesNotMatch(read(path.join(PUBLIC, "overview.css")), /@import|url\(/);
    }
    finally {
        await server.close();
        rmTemp(root);
    }
});
