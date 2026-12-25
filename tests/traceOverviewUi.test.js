"use strict";
// The whole page's scripts, with the web view, against a stand-in DOM. Not a browser test.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const http = require("http");
const { spawn, spawnSync } = require("child_process");
const { mkTemp, rmTemp } = require("./_setup.js");
const samples = require("./_overviewSamples.js");
const { startServer } = require("../dist/trace/server.js");

const DIST = path.join(__dirname, "..", "dist");
const PUBLIC = path.join(DIST, "trace", "public");
const read = (file) => fs.readFileSync(file, "utf8");
const FIXTURE = JSON.parse(read(path.join(__dirname, "fixtures", "overview.json")));
const HTML = read(path.join(PUBLIC, "index.html"));
// In the page's own order.
const SCRIPTS = [...HTML.matchAll(/<script src="\/([\w./-]+)"><\/script>/g)]
    .map((match) => match[1].startsWith("chip/") ? path.join(DIST, match[1]) : path.join(PUBLIC, match[1]));
const VIEW = SCRIPTS.filter((file) => !/(api|app|context|steps)\.js$/.test(file));

class Node {
    constructor(tag, doc) {
        Object.assign(this, { tag, doc, children: [], attrs: {}, listeners: {}, dataset: {}, style: {}, className: "",
            own: "", hidden: false, scrollTop: 0, parent: null });
    }
    set textContent(value) { this.own = String(value); this.children = []; }
    get textContent() { return this.own + this.children.map((c) => c.textContent).join(" "); }
    append(...nodes) {
        const made = nodes.map((node) => typeof node === "string"
            ? Object.assign(new Node("#text", this.doc), { own: node }) : node);
        made.forEach((node) => { node.parent = this; });
        this.children = this.children.concat(made);
    }
    replaceChildren(...nodes) { this.children = []; this.own = ""; this.append(...nodes); }
    before(node) { this.doc.inserted[this.doc.inserted.length] = node; }
    remove() { this.doc.inserted = this.doc.inserted.filter((n) => n !== this); }
    setAttribute(name, value) { this.attrs[name] = String(value); }
    removeAttribute(name) { delete this.attrs[name]; }
    addEventListener(type, listener) { this.listeners[type] = listener; }
    fire(type, event = {}) { this.listeners[type]({ target: this, preventDefault: () => {}, ...event }); }
    click() { this.fire("click"); }
    all() { return [this, ...this.children.flatMap((c) => c.all())]; }
    querySelectorAll(selector) { return this.all().slice(1).filter((n) => has(n, selector.slice(1))); }
    contains(node) { return this.all().includes(node); }
    focus() { this.doc.active = this; }
    blur() { if (this.doc.active === this) this.doc.active = null; }
    scrollIntoView() {}
    getBoundingClientRect() { return { top: 0, bottom: 0 }; }
}
const has = (node, name) => (node.attrs.class ?? node.className).split(" ").includes(name);
const find = (root, name) => root.all().filter((n) => has(n, name));
const shown = (node) => node.hidden ? "" : node.own + node.children.map(shown).join(" ");
const press = (root, label) => root.all().find((n) => n.tag === "button" && n.textContent === label).click();
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

const STEPS = [0, 1, 2].map((n) => ({ n, type: "reply", title: `Step ${n}`, time: "2026-01-01T00:00:00Z", linkTo: null }));

function fakeDocument() {
    const doc = { inserted: [], active: null };
    const ids = new Map();
    const blocks = [];
    for (const [, tag, attrs] of HTML.matchAll(/<(\w+)\s([^>]*)>/g)) {
        const id = attrs.match(/\bid="([\w-]+)"/)?.[1];
        const kind = attrs.match(/data-kind="(\w+)"/)?.[1];
        const node = new Node(tag, doc);
        if (id)
            ids.set(id, node);
        if (kind)
            blocks[blocks.length] = Object.assign(node, { className: "block", dataset: { kind } });
    }
    const body = new Node("body", doc);
    Object.assign(doc, { body, getElementById: (id) => ids.get(id) ?? doc.inserted.find((n) => n.id === id), createElement: (tag) => new Node(tag, doc),
        createElementNS: (_, tag) => new Node(tag, doc), querySelectorAll: () => blocks });
    Object.defineProperty(doc, "activeElement", { get: () => doc.active ?? body });
    return { doc, ids };
}

// overview, status: what /api/overview answers. All of `state` can be changed while the page runs.
async function load(overview, status = 200, options = {}) {
    const { doc, ids } = fakeDocument();
    const state = { overview, status, version: 1, steps: STEPS, calls: [], down: false, hold: false, held: null,
        ping: null, ...options };
    const data = (url) => {
        if (url === "/api/trace") {
            return state.trace ?? { version: state.version, steps: state.steps, summary: { sessionId: "s", title: "A title", counts: {},
                usedSkills: [], fileCount: 0, stepSkills: {}, skipped: 0, unknownTypes: {} } };
        }
        if (url === "/api/ping")
            return { version: state.version, reason: null, running: true };
        if (url === "/api/findings")
            return { overhead: null, findings: [], notChecked: [] };
        if (url.endsWith("/context"))
            return { basis: "unknown", reason: "unknown", unresolved: null, totalTokens: null, blocks: [], parts: [], skills: [] };
        return { ...STEPS[0], skillTag: null, paths: [], input: null, result: null };
    };
    const answer = (url) => {
        const code = state.refused && url !== "/api/ping" ? 403 : url === "/api/overview" ? state.status : 200;
        const body = code === 200 ? { success: true, data: url === "/api/overview" ? state.overview : data(url) }
            : { success: false, error: code === 403 ? state.refused : (code === 404 ? "Not found" : "Internal error") };
        return { status: code, json: async () => body };
    };
    const page = vm.createContext({
        document: doc, URLSearchParams, AbortController, setTimeout, clearTimeout,
        location: { hash: "#token=abc", pathname: "/" }, history: { replaceState: () => {} }, addEventListener: () => {},
        matchMedia: () => ({ matches: false, addEventListener: () => {} }),
        setInterval: (run) => { state.ping = run; },
        fetch: (url) => {
            state.calls[state.calls.length] = url;
            if (url === "/api/overview" && state.down)
                return Promise.reject(new Error("gone"));
            if (url === "/api/overview" && state.hold)
                return new Promise((resolve) => { state.held = () => resolve(answer(url)); });
            return Promise.resolve(answer(url));
        },
    });
    for (const file of SCRIPTS)
        vm.runInContext(read(file), page, { filename: file });
    await settle();
    const list = ids.get("steps");
    const root = () => doc.inserted[0];
    const one = (name) => find(root(), name)[0];
    const agent = (label) => find(root(), "ov-agent").find((b) => b.textContent.startsWith(label));
    const cell = (name) => find(root(), "ov-cell").find((b) => b.dataset.block === name);
    const callout = () => one("ov-callout");
    const asked = () => state.calls.filter((url) => url === "/api/overview").length;
    const ping = async (times = 1) => {
        for (let i = 0; i < times; i++) {
            state.ping();
            await settle();
        }
    };
    return { context: page, doc, ids, state, list, body: doc.body, root, one, agent, cell, callout, asked, ping };
}

test("a 404 leaves the page as it was, is asked once, and the step list keeps the focus", async () => {
    for (const [data, status] of [[null, 404], [{ id: "x", title: "Rules" }, 200], [{ version: 1, agents: [] }, 200],
        [{ ...FIXTURE, version: 2 }, 200]]) {
        const page = await load(data, status);
        assert.equal(page.root(), undefined);
        assert.equal(page.body.className, "");
        assert.ok(page.state.calls.indexOf("/api/trace") < page.state.calls.indexOf("/api/overview"));
        await page.ping(4);
        assert.equal(page.asked(), 1);
        assert.equal(page.doc.activeElement, page.list);
        page.list.fire("keydown", { key: "ArrowDown" });
        assert.equal(page.list.attrs["aria-activedescendant"], "step-1");
    }
});

test("a refused token says nothing here and is not asked again", async () => {
    const page = await load(null, 401);
    await page.ping(4);
    assert.equal(page.root(), undefined);
    assert.equal(page.asked(), 1);
});

test("another failure is said in words, then asked again until it works", async () => {
    for (const failing of [{ status: 500 }, { down: true }]) {
        const page = await load(FIXTURE, failing.status ?? 200, failing);
        assert.match(page.root().textContent, /Could not load the overview: (Internal error|no answer)/);
        assert.equal(page.doc.activeElement, page.list, "a one-line alert leaves the list on screen");
        const alert = page.root().children[0];
        await page.ping();
        assert.equal(page.asked(), 2);
        assert.equal(page.root().children[0], alert, "the same words are not said twice");
        Object.assign(page.state, { status: 200, down: false });
        await page.ping(2);
        assert.equal(page.asked(), 3);
        assert.doesNotMatch(page.root().textContent, /Could not load/);
        assert.equal(page.doc.inserted.length, 1);
        assert.ok(page.one("ov-die"));
    }
});

test("a failed overview is asked again when the trace moves on", async () => {
    const page = await load(FIXTURE, 500);
    Object.assign(page.state, { status: 200, version: 2 });
    await page.ping();
    assert.ok(page.one("ov-die"));
});

test("an alert goes away when a later answer says there is no overview", async () => {
    const page = await load(FIXTURE, 500);
    page.state.status = 404;
    await page.ping();
    assert.equal(page.root(), undefined);
});

test("a late answer takes the focus off the step list, which it moves off the screen", async () => {
    const page = await load(FIXTURE, 200, { hold: true });
    assert.equal(page.doc.activeElement, page.list);
    page.list.fire("keydown", { key: "ArrowDown" });
    page.state.held();
    await settle();
    assert.ok(page.one("ov-die"));
    // On the section, so that Tab goes on from there and not from the list.
    assert.equal(page.doc.activeElement, page.root());
    assert.equal(page.root().attrs.tabindex, "-1");
    assert.equal(page.list.attrs["aria-activedescendant"], "step-1");
});

test("a trace update leaves the mounted overview alone", async () => {
    const page = await load(FIXTURE, 200, { steps: [] });
    page.agent("Fix the limiter tests").click();
    const die = page.one("ov-die");
    Object.assign(page.state, { steps: STEPS, version: 2 });
    await page.ping();
    assert.equal(page.list.children.length, 3);
    assert.equal(page.one("ov-die"), die);
    assert.equal(page.asked(), 1);
    // The first steps arrive below the overview, so they don't pull the focus down there.
    assert.equal(page.doc.activeElement, page.body);
});

test("goal bar, agents, chip and callout are drawn from the fixture, main and GOAL first", async () => {
    const page = await load(FIXTURE);
    const { one, agent, cell, callout } = page;
    assert.equal(page.root().id, "overview");
    assert.equal(page.body.className, "ov-on");
    assert.match(one("ov-goal").textContent, /Add rate limiting to the sample API\.[^]*running[^]*12 agents/);
    assert.match(page.root().textContent, /command line/);
    assert.equal(agent("main").tag, "button");
    assert.equal(agent("main").attrs["aria-current"], "true");
    assert.match(agent("Fix the limiter tests").textContent, /finished[^]*warnings/);
    assert.match(agent("a7777777777777777").textContent, /Hidden by you/);
    assert.match(agent("a8888888888888888").textContent, /Blocked by your permission rules/);
    assert.deepEqual(find(page.root(), "ov-cell").map((b) => b.dataset.block),
        ["goal", "context", "skills", "tools", "files", "errors", "result"]);
    assert.equal(cell("tools").style.left, "34%");
    assert.equal(cell("tools").style.width, "29%");
    assert.equal(cell("goal").attrs["aria-pressed"], "true");
    // The name a screen reader or voice control hears starts with the words on the button.
    assert.match(cell("tools").attrs["aria-label"], /^TOOLS 23\. /);
    assert.match(cell("context").attrs["aria-label"], /^CONTEXT 18k \(18,000\)\. /);
    assert.match(callout().textContent, /GOAL[^]*40\s+steps[^]*Add rate limiting/);
    cell("skills").click();
    assert.match(callout().textContent, /1\s+skill\s+planner/);
});

test("a session that is not known to be running is not called stopped", async () => {
    const { one } = await load(samples.onlyMain());
    assert.match(one("ov-goal").textContent, /status unknown/);
    assert.doesNotMatch(one("ov-goal").textContent, /not running/);
});

test("a failed mark is broken in two, others are one piece, in words too", async () => {
    const { cell, callout } = await load(FIXTURE);
    cell("errors").click();
    const rects = cell("errors").all().filter((n) => n.tag === "rect");
    assert.equal(rects.length, 2);
    assert.ok(rects.every((r) => has(r, "ov-tone-failed")));
    assert.equal(cell("goal").all().filter((n) => n.tag === "rect").length, 40);
    assert.equal(cell("errors").attrs["aria-pressed"], "true");
    assert.equal(cell("goal").attrs["aria-pressed"], "false");
    assert.match(callout().textContent, /ERRORS[^]*1[^]*Bash 1/);
});

test("picking redraws chip and callout from the top; closed agents have words and no numbers", async () => {
    const { agent, cell, callout } = await load(FIXTURE);
    callout().scrollTop = 40;
    cell("context").click();
    assert.equal(callout().scrollTop, 0);
    assert.match(callout().textContent, /18,000[^]*tokens in the last request/);
    agent("a7777777777777777").click();
    assert.equal(agent("a7777777777777777").attrs["aria-current"], "true");
    assert.equal(agent("main").attrs["aria-current"], "false");
    assert.equal(cell("context").attrs["aria-label"], "CONTEXT unknown. Hidden by you");
    assert.equal(cell("context").attrs["aria-pressed"], "true");
    assert.match(callout().textContent, /unknown[^]*Hidden by you/);
    cell("files").click();
    assert.doesNotMatch(callout().textContent, /incomplete/);
});

test("the file list says it may be incomplete and is capped", async () => {
    const { agent, cell, callout } = await load(FIXTURE);
    agent("Add the rate limiter").click();
    cell("files").click();
    assert.match(callout().textContent, /may be incomplete[^]*src\/limit\.js[^]*edited[^]*src\/app\.js[^]*read/);
    const many = await load(samples.thousandFiles());
    many.agent("Task of a1").click();
    many.cell("files").click();
    assert.equal(find(many.callout(), "ov-file").length, 100);
    assert.match(many.callout().textContent, /900 more/);
});

test("main's RESULT has its warnings and report, and a line per subagent with theirs", async () => {
    const { cell, callout } = await load(FIXTURE);
    cell("result").click();
    const [own] = find(callout(), "ov-own");
    assert.match(own.textContent, /Error: Bash · npm test/);
    assert.doesNotMatch(shown(own), /The limiter is in place/);
    press(own, "Show report");
    assert.match(shown(own), /reported by the agent[^]*The limiter is in place/);

    const lines = find(callout(), "ov-line");
    assert.equal(lines.length, 11);
    const line = lines.find((l) => l.textContent.startsWith("Fix the limiter tests"));
    assert.match(line.textContent, /Fix the limiter tests\. Report[^]*finished[^]*2 files[^]*1 commit[^]*4 warnings/);
    assert.match(line.textContent, /Error: Bash · npm run build/);
    assert.match(line.textContent, /Conflict: src\/limit\.js/);
    assert.match(line.textContent, /Contradicted claim: test/);
    assert.equal(find(line, "ov-warning").length, 4);
    // A claim that was not contradicted is no warning.
    assert.doesNotMatch(lines.find((l) => l.textContent.startsWith("Find the config loader")).textContent, /claim/);
    assert.doesNotMatch(shown(line), /All tests pass|reported by the agent/);
    press(line, "Show report");
    assert.match(shown(line), /reported by the agent[^]*All tests pass\./);
    press(line, "Hide report");
    assert.doesNotMatch(shown(line), /All tests pass/);
    assert.match(lines.find((l) => l.textContent.startsWith("a7777777777777777")).textContent, /Hidden by you/);
});

test("many warnings are cut with their count; unknown lists are not zero; marks say what they count", async () => {
    const huge = await load(samples.hugeNumbers());
    huge.cell("result").click();
    const [own] = find(huge.callout(), "ov-own");
    assert.equal(find(own, "ov-warning").length, 20);
    assert.match(own.textContent, /480 more/);
    const data = structuredClone(FIXTURE);
    Object.assign(data.agents[1], { files: null, commits: null });
    const unknown = await load(data);
    unknown.cell("result").click();
    assert.match(find(unknown.callout(), "ov-line")[0].textContent, /files unknown · commits unknown/);
    const sixty = await load(samples.sixtyAgents());
    sixty.cell("result").click();
    assert.doesNotMatch(sixty.callout().textContent, /stands for/);
    const many = structuredClone(FIXTURE);
    many.agents = many.agents.concat(Array.from({ length: 60 }, (_, i) => ({ ...many.agents[1], id: `b${i}` })));
    const grouped = await load(many);
    grouped.cell("result").click();
    assert.match(grouped.callout().textContent, /stands for 2 subagents/);
});

test("a long goal or report says how much of it is shown; the GOAL callout keeps the words", async () => {
    const data = structuredClone(FIXTURE);
    const goal = `first line\n${"word ".repeat(100)}the end`;
    data.session.goal = goal;
    data.agents[0].goal = goal;
    data.agents[0].report = "x".repeat(5000);
    const { one, cell, callout } = await load(data);
    assert.match(one("ov-goal").textContent, /Showing first 300 of 518 characters\./);
    assert.match(callout().textContent, /first line\nword [^]*the end/);
    assert.doesNotMatch(callout().textContent, /Showing first/);
    cell("result").click();
    // The report is built when asked for.
    press(callout(), "Show report");
    assert.match(callout().textContent, /Showing first 4,000 of 5,000 characters\./);
});

test("groups open and close", async () => {
    const { root } = await load(samples.sixtyAgents());
    const group = find(root(), "ov-group").find((b) => b.textContent.startsWith("Explore"));
    assert.match(group.textContent, /Explore[^]*× 20/);
    const list = find(root(), "ov-members")[0];
    assert.equal(group.attrs["aria-expanded"], "false");
    assert.equal(list.hidden, true);
    group.click();
    assert.equal(group.attrs["aria-expanded"], "true");
    assert.equal(list.hidden, false);
    group.click();
    assert.equal(list.hidden, true);
});

test("the timeline says it is an estimate; closed agents have words and no bar", async () => {
    const { one } = await load(FIXTURE);
    const timeline = one("ov-timeline");
    assert.match(timeline.textContent, /estimate/);
    // The rows scroll and a phone shows no scrollbar, so the number is said.
    assert.match(timeline.textContent, /12 agents/);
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

test("an hour and more is said in hours", async () => {
    const huge = await load(samples.hugeNumbers());
    assert.match(huge.one("ov-timeline").textContent, /10,000 h(?! \d)/);
    const data = structuredClone(FIXTURE);
    data.timeline.spans[1].end = "2026-01-05T10:32:00.000Z";
    const { one } = await load(data);
    assert.match(one("ov-timeline").textContent, /1 h 30 min/);
});

// The fixture with many more subagents, each a copy of one.
function crowd(count, fields = {}) {
    const data = structuredClone(FIXTURE);
    const like = data.agents[1];
    data.agents = data.agents.concat(Array.from({ length: count },
        (_, i) => ({ ...like, id: `b${i}`, type: null, description: `Crowd ${i}`, ...fields })));
    return data;
}
const lines = (node) => node.own.split("\n").length;

test("RESULT lists at most 100 subagents, cuts long texts and builds a report only when asked", async () => {
    const long = "word\n".repeat(700);
    const { cell, callout } = await load(crowd(150, { goal: long, report: long }));
    cell("result").click();
    assert.equal(find(callout(), "ov-line").length, 100);
    assert.match(callout().textContent, /\d+ more not listed\./);
    assert.equal(find(callout(), "ov-report").length, 0, "no report before it is asked for");
    assert.ok(callout().all().every((n) => lines(n) <= 100));
    assert.match(callout().textContent, /Showing first 100 lines\./);
    const last = find(callout(), "ov-line").at(-1);
    press(last, "Show report");
    assert.equal(find(callout(), "ov-report").length, 1);
    assert.match(shown(last), /reported by the agent[^]*word/);
    press(last, "Hide report");
    assert.doesNotMatch(shown(last), /reported by the agent/);
});

test("a huge overview draws, with the rows it leaves out said", async () => {
    const data = crowd(600);
    data.notices = Array(130000).fill("made-up notice");
    const { root, one } = await load(data);
    // 500 in one list, and the few under them.
    assert.ok(find(root(), "ov-agent").length <= 510);
    assert.equal(find(one("ov-rows"), "ov-span").length, 500);
    assert.equal(find(root(), "ov-notice").length, 100);
    for (const box of ["ov-agents", "ov-timeline", "ov-goal"])
        assert.ok(one(box), box);
    assert.match(one("ov-agents").textContent, /\d+ more not listed\./);
    assert.match(one("ov-timeline").textContent, /\d+ more not listed\./);
    assert.match(root().textContent, /129,900 more not listed\./);
});

test("a fault while drawing is shown once and not asked again", async () => {
    const page = await load(FIXTURE, 500);
    page.context.metamorphChip.sceneOf = () => { throw new Error("made-up drawing fault"); };
    page.state.status = 200;
    await page.ping(10);
    const asked = page.asked();
    await page.ping(80);
    assert.equal(page.asked(), asked);
    assert.match(page.root().textContent, /Could not load the overview: made-up drawing fault/);
});

test("a running agent's bar reaches the end of the axis", async () => {
    const { root } = await load(FIXTURE);
    const bars = find(root(), "ov-open");
    assert.equal(bars.length, 2);
    for (const bar of bars)
        assert.ok(Math.abs(parseFloat(bar.style.left) + parseFloat(bar.style.width) - 100) < 0.2,
            `${bar.style.left} + ${bar.style.width}`);
});

// In the 240px callout, "unknown" in bold DejaVu is 5.124em and a classic scrollbar leaves 219px: 42px at most.
test("below 1200px the big number is small enough for the word unknown", () => {
    const css = read(path.join(PUBLIC, "overview.css"));
    const narrow = css.slice(css.indexOf("@media (max-width: 1199px)"));
    assert.deepStrictEqual([...narrow.matchAll(/\.ov-number \{ font-size: (\d+)px; \}/g)].map((m) => m[1]), ["42"]);
});

test("the chip's blocks are a group with the agent's name", async () => {
    const { one } = await load(FIXTURE);
    assert.equal(one("ov-die").attrs.role, "group");
    assert.equal(one("ov-die").attrs["aria-label"], "Chip of main");
});

test("unknown warnings and agents left out are said", async () => {
    const data = structuredClone(FIXTURE);
    data.agents[1].errors = null;
    data.agents = data.agents.concat({ ...data.agents[1], id: `${data.agents[1].id}\u200b` });
    const { root, cell, callout, agent } = await load(data);
    assert.match(agent("List the routes").textContent, /warnings unknown/);
    cell("result").click();
    assert.match(callout().textContent, /List the routes[^]*warnings unknown/);
    assert.match(root().textContent, /1 agent left out: its ID reads the same as another agent's or can't be read\./);
});

test("the agent list and the timeline scroll by keyboard and show that they scroll", async () => {
    const { one } = await load(FIXTURE);
    for (const box of ["ov-agents", "ov-rows"]) {
        assert.equal(one(box).attrs.tabindex, "0", box);
        assert.ok(one(box).attrs["aria-label"], box);
    }
    const css = read(path.join(PUBLIC, "overview.css"));
    assert.match(css, /\.ov-agents, \.ov-rows \{[^}]*radial-gradient[^}]*background-attachment: local, local, scroll, scroll/);
    assert.match(css, /#overview:focus \{[^}]*outline: 2px solid/);
});

test("boxes that scroll are named regions around their lists, and there is none without content", async () => {
    const { root, one } = await load(FIXTURE);
    for (const region of root().all().filter((n) => n.attrs.role === "region")) {
        assert.notEqual(region.tag, "ul");
        assert.equal(region.attrs.tabindex, "0");
        assert.ok(region.attrs["aria-label"]);
    }
    assert.equal(one("ov-notices").attrs.role, "region");
    assert.equal(one("ov-rows").attrs.role, "region");
    assert.equal(one("ov-callout").attrs.role, "region");
    const quiet = await load(samples.onlyMain());
    assert.equal(quiet.one("ov-notices"), undefined);
});

test("every sample draws, every agent can be picked, and no control characters reach the page", async () => {
    for (const { name, make } of samples.SAMPLES) {
        const { root, cell } = await load(make());
        assert.ok(root(), name);
        const check = () => {
            const text = root().all().map((n) => [n.own, ...Object.values(n.attrs)].join(" ")).join(" ");
            // The one pair the scene adds around a name with right-to-left letters.
            assert.doesNotMatch(text.replace(/\u2068([^\u2066-\u2069]*)\u2069/g, "$1").replace(/\n/g, ""),
                /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/, name);
            assert.doesNotMatch(text, /NaN|\[object/, name);
        };
        // The main agent last, so its line per subagent is checked with every report open.
        for (const button of find(root(), "ov-agent").reverse()) {
            button.click();
            for (const block of ["goal", "files", "result"]) {
                cell(block).click();
                for (const report of root().all().filter((n) => n.tag === "button" && n.textContent === "Show report"))
                    report.click();
                check();
            }
        }
    }
});

test("a right-to-left tool name keeps its pair of isolates, and nothing else passes", async () => {
    const data = structuredClone(FIXTURE);
    data.agents[0].tools[1].name = "\u202e\u05d0\u05d1";
    const { cell, callout } = await load(data);
    cell("tools").click();
    assert.ok(callout().textContent.includes("\u2068\u05d0\u05d1\u2069 14"));
});

test("a claim by an ID that only reads as main is not listed under main", async () => {
    const data = structuredClone(FIXTURE);
    data.claims[0] = { agentId: "main\u200b", kind: "lint", verdict: "contradicted", stepNs: [1] };
    data.conflicts = [{ path: "made/up.js", agents: ["main\u200b"] }];
    const { cell, callout } = await load(data);
    cell("result").click();
    assert.doesNotMatch(callout().textContent, /Contradicted claim: lint|Conflict: made\/up\.js/);
});

test("warnings are found for an agent whose ID is long", async () => {
    const data = structuredClone(FIXTURE);
    const id = `a${"7".repeat(120)}`;
    data.agents[1].id = id;
    data.claims[0] = { agentId: id, kind: "lint", verdict: "contradicted", stepNs: [1] };
    const { cell, callout } = await load(data);
    cell("result").click();
    assert.match(find(callout(), "ov-line")[0].textContent, /1 warning[^]*Contradicted claim: lint/);
    const span = structuredClone(FIXTURE);
    span.agents[1].id = id;
    span.timeline.spans.find((s) => s.agentId === FIXTURE.agents[1].id).agentId = id;
    const timed = await load(span);
    assert.doesNotMatch(timed.one("ov-timeline").textContent, /time not known/);
});

test("the three looks of a block: known, unknown, closed", async () => {
    const { agent, cell } = await load(samples.everythingUnknown());
    assert.ok(has(cell("goal"), "ov-block-unknown"));
    assert.ok(has(cell("skills"), "ov-block-known"));
    const fixture = await load(FIXTURE);
    fixture.agent("a7777777777777777").click();
    assert.ok(has(fixture.cell("goal"), "ov-block-closed"));
    const css = read(path.join(PUBLIC, "overview.css"));
    assert.match(css, /\.ov-block-unknown \{[^}]*border-style: dashed/);
    assert.match(css, /\.ov-block-closed \{[^}]*repeating-linear-gradient/);
});

test("main's RESULT says that its marks are subagents, and has no number without a check", async () => {
    const { cell, callout } = await load(FIXTURE);
    cell("result").click();
    assert.match(callout().textContent, /unknown[^]*no checks logged; \d+ of 11 subagents have warnings/);
    assert.match(callout().textContent, /marks in this block are subagents, not check results/i);
    const alone = await load(samples.onlyMain());
    alone.cell("result").click();
    assert.doesNotMatch(alone.callout().textContent, /are subagents/);
});

test("a group of agents typed main can't be taken for the main agent", async () => {
    const data = structuredClone(FIXTURE);
    data.agents.filter((a) => a.id !== "main" && a.access === "open").slice(0, 3).forEach((a) => {
        a.type = "main";
        a.parentId = "main";
    });
    const { root } = await load(data);
    const [group] = find(root(), "ov-group").filter((b) => b.textContent.startsWith("main"));
    assert.match(group.textContent, /^main\s+× 3/);
    assert.equal(find(root(), "ov-agent").filter((b) => find(b, "ov-name")[0].textContent === "main").length, 1);
});

test("the page takes its short numbers and closed words from the chip", async () => {
    const page = await load(FIXTURE);
    assert.equal(page.context.tracePage.short(999950), "1M");
    assert.equal(page.context.tracePage.short(null), "unknown");
    page.context.metamorphChip.NOTES.excluded = "Gone";
    assert.equal(page.context.tracePage.stateWords({ access: "excluded" }), "Gone");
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

test("a chain far deeper than any real one is drawn without recursion", async () => {
    const page = await load(FIXTURE, 200, { hold: true });
    let chain = [];
    for (let i = 20000; i > 0; i--) {
        chain = [{ kind: "agent", id: `a${i}`, label: `a${i}`, status: "finished", access: "open", warnings: 0,
            children: chain }];
    }
    page.context.metamorphChip.treeOf = () => chain;
    page.state.held();
    await settle();
    // An alert would be its only child.
    assert.ok(page.root().children.length > 1, page.root().children[0].textContent);
});

test("main's RESULT reads the warnings once, not once for every agent", async () => {
    const page = await load(samples.sixtyAgents(), 200, { hold: true });
    let reads = 0;
    const calls = new Map();
    const chip = page.context.metamorphChip;
    const real = chip.warningsOf;
    chip.warningsOf = (overview, a) => {
        calls.set(a.id, (calls.get(a.id) ?? 0) + 1);
        return 0;
    };
    const data = samples.sixtyAgents();
    const conflicts = data.conflicts;
    Object.defineProperty(data, "conflicts", { get: () => { reads += 1; return conflicts; } });
    page.state.overview = data;
    page.state.held();
    await settle();
    calls.clear();
    reads = 0;
    page.cell("result").click();
    assert.ok(typeof real === "function");
    assert.ok([...calls.values()].every((n) => n === 1), "warningsOf once per agent at most");
    // Once by sceneOf, once by the callout.
    assert.ok(reads <= 2, `conflicts read ${reads} times`);
});

test("closed rows look like notices in more than words and colour", async () => {
    const { agent, one, cell, callout } = await load(FIXTURE);
    assert.ok(has(agent("a7777777777777777"), "ov-is-excluded"));
    assert.ok(has(agent("a8888888888888888"), "ov-is-denied"));
    const rows = find(one("ov-timeline"), "ov-span");
    assert.deepEqual(rows.filter((r) => has(r, "ov-shut")).map((r) => r.textContent.split(" ")[0]),
        ["a7777777777777777", "a8888888888888888"]);
    cell("result").click();
    assert.equal(find(callout(), "ov-line").filter((line) => has(line, "ov-shut")).length, 2);
    const css = read(path.join(PUBLIC, "overview.css"));
    assert.match(css, /\.ov-is-excluded[^{]*\.ov-is-denied[^{]*\{[^}]*border-style: dashed/);
    assert.match(css, /\.ov-is-excluded \.ov-state[^{]*\.ov-shut[^{]*\{[^}]*font-style: italic/);
    assert.match(css, /\.ov-shut \.ov-track[^{]*\{[^}]*dashed/);
});

// Starts the sample server and gives its address and token.
async function serving(args) {
    const script = path.join(__dirname, "..", "scripts", "serve-sample.mjs");
    const child = spawn(process.execPath, [script, ...args]);
    const line = await new Promise((resolve, reject) => {
        child.stdout.once("data", (chunk) => resolve(String(chunk).trim()));
        child.once("exit", () => reject(new Error("the sample server did not start")));
    });
    const [, port, token] = line.match(/:(\d+)\/#token=([0-9a-f]+)$/);
    const call = (url, { method = "GET", host = `127.0.0.1:${port}`, auth = token } = {}) => new Promise((resolve, reject) => {
        const headers = { Host: host, Authorization: `Bearer ${auth}` };
        const req = http.request({ host: "127.0.0.1", port, path: url, method, headers }, (res) => {
            let body = "";
            res.on("data", (chunk) => { body += chunk; });
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
        });
        req.on("error", reject);
        req.end();
    });
    return { call, stop: () => child.kill() };
}

test("the sample server guards /api/overview as the real server guards its routes", async () => {
    const server = await serving(["onlyMain"]);
    try {
        const good = await server.call("/api/overview");
        assert.equal(good.status, 200);
        assert.equal(JSON.parse(good.body).data.version, 1);
        const real = await server.call("/api/ping");
        for (const name of ["content-security-policy", "x-content-type-options", "cache-control", "referrer-policy",
            "cross-origin-resource-policy", "content-type"])
            assert.equal(good.headers[name], real.headers[name], name);
        assert.ok(good.headers["content-security-policy"]);
        assert.equal((await server.call("/api/overview", { host: "evil.example" })).status, 403);
        assert.equal((await server.call("/api/overview", { auth: "0" })).status, 401);
        const posted = await server.call("/api/overview", { method: "POST" });
        assert.ok(posted.status !== 200 && !posted.body.includes("agents"));
    }
    finally {
        server.stop();
    }
});

test("the sample server judges a link by where it leads, and says what --port needs", () => {
    const root = mkTemp("mm-ov-");
    try {
        const script = path.join(__dirname, "..", "scripts", "serve-sample.mjs");
        const target = path.join(root, "log.jsonl");
        fs.writeFileSync(target, JSON.stringify(FIXTURE));
        const link = path.join(root, "nice.json");
        fs.symlinkSync(target, link);
        const run = (args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 20000 });
        const linked = run([link]);
        assert.equal(linked.status, 1);
        assert.match(linked.stderr, /^Not a sample name[^\n]*\n$/);
        for (const args of [["--port"], ["--port", "onlyMain"], ["--port", "70000"]]) {
            const bad = run(args);
            assert.equal(bad.status, 1, args.join(" "));
            assert.equal(bad.stdout, "");
            assert.equal(bad.stderr, "--port needs a number from 0 to 65535.\n", args.join(" "));
        }
    }
    finally {
        rmTemp(root);
    }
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
        const scripts = VIEW.map((file) => read(file)).join("\n");
        assert.doesNotMatch(scripts, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|setAttribute\("style"/);
        assert.doesNotMatch(read(path.join(PUBLIC, "overview.css")), /@import|url\(/);
    }
    finally {
        await server.close();
        rmTemp(root);
    }
});

test("the parts stand in the order of the look: goal, agents, callout, chip, timeline", async () => {
    const { root, one } = await load(FIXTURE);
    const classes = (node) => node.children.map((child) => child.className);
    assert.deepEqual(classes(root()).filter((name) => ["ov-goal", "ov-grid", "ov-timeline"].includes(name)),
        ["ov-goal", "ov-grid", "ov-timeline"]);
    assert.deepEqual(classes(one("ov-grid")), ["ov-agents", "ov-callout", "ov-stage"]);
});

// What the command serves for a real session.
const agentOf = (id, parentId, fields) => ({ id, parentId, depth: parentId ? 1 : 0, type: null, description: null,
    model: null, toolUseId: null, status: "finished", linkLabel: "logged", access: "open", goal: null, report: null,
    startedAt: null, endedAt: null, steps: 3, requests: 1, durationMs: null, tokens: null, context: null,
    tools: [{ name: "Bash", calls: 1, errors: 0, denials: 0 }], skills: ["name not shown"], files: [], commits: [],
    errors: [], checks: [], ...fields });
const factsOverview = (steps = 3) => ({ version: 1, factsOnly: true,
    session: { id: "session", title: null, goal: null, running: true },
    agents: [agentOf("main", null, { steps }), agentOf("agent 1", "main", { type: "Explore" })], conflicts: [],
    claims: [], timeline: { start: null, end: null, spans: [], longestPath: [] }, notices: [] });
const factsTrace = (steps) => ({ version: 1, factsOnly: true, session: { id: "session", running: true }, notices: [],
    steps: steps && steps.map((type, n) => ({ n, type, time: null, tool: type === "reply" ? null : "Bash",
        failed: type === "error" })) });

test("facts only: says so, asks for no text, and shows nothing as none that is not worked out", async () => {
    const trace = factsTrace(["reply", "tool", "error"]);
    const page = await load(factsOverview(), 200, { trace });
    assert.equal(page.ids.get("session").textContent, "Facts only: text from the log is not shown.");
    for (const id of ["chip", "inspector", "improve"])
        assert.equal(page.ids.get(id).hidden, true, id);
    assert.equal(page.ids.get("main").hidden, false);
    assert.match(page.list.textContent, /Bash +failed/);
    page.list.fire("click");
    page.list.fire("keydown", { key: "ArrowDown" });
    page.list.fire("keydown", { key: "Enter" });
    page.cell("result").click();
    const text = shown(page.root());
    assert.match(text, /Goal +not shown/);
    assert.match(text, /Goal not shown/);
    assert.match(text, /Report not shown/);
    assert.match(text, /Timeline, conflicts and claims are not shown/);
    assert.doesNotMatch(text, /commit|No report|Goal unknown|time not known/);
    assert.match(text, /0 errors/);
    assert.doesNotMatch(text, /\d warning/);

    // The log grew: both are asked again, and what was picked stays picked.
    page.agent("Explore").click();
    page.cell("skills").click();
    Object.assign(page.state, { version: 2, overview: factsOverview(9) });
    await page.ping(3);
    assert.equal(page.agent("Explore").attrs["aria-current"], "true");
    assert.equal(page.cell("skills").attrs["aria-pressed"], "true");
    assert.match(page.callout().textContent, /1 used; names are not shown/);
    assert.equal(page.asked(), 2);
    assert.deepEqual([...new Set(page.state.calls)].sort(), ["/api/overview", "/api/ping", "/api/trace"]);
});

test("facts only: steps that are not known read unknown, never none", async () => {
    const page = await load(factsOverview(), 200, { trace: factsTrace(null) });
    assert.equal(page.ids.get("counts").textContent, "steps unknown");
    assert.equal(page.ids.get("status").textContent, "The log could not be read in full, so its steps are unknown.");
});

test("reduced motion turns off the one transition of the overview", () => {
    const css = read(path.join(PUBLIC, "overview.css"));
    assert.deepEqual(css.match(/transition:[^;}]*|animation[\w-]*:[^;}]*/g),
        ["transition: outline-color .15s", "transition: none"]);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.ov-cell \{ transition: none; \}/);
});

test("facts only: subagents that were not read are not said to be none", async () => {
    for (const notice of ["The subagent logs could not be listed.", "2 agent files were skipped.",
        "Some subagents have no log that could be read.", null]) {
        const overview = factsOverview();
        overview.agents.splice(1);
        overview.notices = notice ? [notice] : [];
        const page = await load(overview, 200, { trace: factsTrace(["reply"]) });
        page.cell("result").click();
        assert.match(shown(page.root()), notice ? /Subagents not shown\./ : /No subagents\./);
    }
});

test("facts only: every view says errors, and a count of agents that were not all read says so", async () => {
    const overview = factsOverview();
    overview.agents[1].errors = null;
    overview.agents.push(agentOf("agent 2", "main", { errors: [{ n: 0, title: "Bash failed" }] }));
    overview.notices = ["1 agent file was skipped."];
    const page = await load(overview, 200, { trace: factsTrace(["reply"]) });
    page.cell("result").click();
    const text = shown(page.root());
    assert.match(text, /3 agents +\(incomplete\)/);
    assert.match(text, /errors unknown/);
    assert.match(text, /! 1 error/);
    assert.match(text, /a broken one has errors/);
    assert.doesNotMatch(text, /warning/i);
    const whole = await load(factsOverview(), 200, { trace: factsTrace(["reply"]) });
    assert.doesNotMatch(shown(whole.root()), /incomplete/);
});

test("facts only: a refused session leaves none of its facts on the page", async () => {
    const page = await load(factsOverview(), 200, { trace: factsTrace(["reply", "tool"]) });
    assert.match(page.list.textContent, /Bash/);
    Object.assign(page.state, { version: 2, refused: "You exclude this session." });
    await page.ping(3);
    assert.equal(page.ids.get("main").hidden, true);
    assert.equal(page.list.textContent, "");
    assert.equal(page.ids.get("counts").textContent, "");
    assert.match(page.ids.get("status").textContent, /You exclude this session\./);
    assert.doesNotMatch(shown(page.root()) ?? "", /Explore/);
    Object.assign(page.state, { version: 3, refused: undefined });
    await page.ping(5);
    assert.match(page.list.textContent, /Bash/);
    assert.match(shown(page.root()), /Explore/);
    Object.assign(page.state, { version: 4, refused: "You exclude this session." });
    await page.ping(3);
    assert.doesNotMatch(shown(page.root()) ?? "", /Explore/);
    assert.match(shown(page.root()), /You exclude this session\./);
});

test("facts only: a redraw keeps open groups, scroll positions and focus", async () => {
    const overview = (steps) => {
        const data = factsOverview(steps);
        data.agents.splice(1, 1, ...[1, 2, 3].map((i) => agentOf(`agent ${i}`, "main", { type: "Explore" })));
        data.notices = ["1 log line could not be read."];
        return data;
    };
    const page = await load(overview(3), 200, { trace: factsTrace(["reply"]) });
    const second = () => find(page.root(), "ov-agent")[2]; // all three read "Explore"
    const toggle = () => page.one("ov-group");
    const members = () => page.one("ov-members");
    const boxes = () => ["ov-callout", "ov-agents", "ov-notices"].map(page.one);
    let version = 1;
    const grow = async () => {
        version += 1;
        Object.assign(page.state, { version, overview: overview(version + 3) });
        await page.ping(3);
    };
    toggle().click();
    second().click();
    boxes().forEach((box, i) => { box.scrollTop = 120 + i; });
    toggle().focus();
    const before = toggle();
    await grow();
    assert.notStrictEqual(toggle(), before, "drawn again");
    assert.equal(members().hidden, false);
    assert.equal(toggle().attrs["aria-expanded"], "true");
    assert.equal(second().attrs["aria-current"], "true");
    assert.deepEqual(boxes().map((box) => box.scrollTop), [120, 121, 122]);
    assert.equal(page.doc.activeElement, toggle());
    boxes()[0].focus();
    await grow();
    assert.equal(page.doc.activeElement, boxes()[0]);
    // A group the user closed stays closed, the picked agent in it or not.
    toggle().click();
    await grow();
    assert.equal(members().hidden, true);
});

test("facts only: a group that forms around the picked agent is open", async () => {
    const overview = (count) => {
        const data = factsOverview();
        data.agents.splice(1, 1, ...Array.from({ length: count }, (_, i) =>
            agentOf(`agent ${i + 1}`, "main", { type: "Explore" })));
        return data;
    };
    const page = await load(overview(2), 200, { trace: factsTrace(["reply"]) });
    const second = () => find(page.root(), "ov-agent")[2];
    second().click();
    Object.assign(page.state, { version: 2, overview: overview(3) });
    await page.ping(3);
    assert.equal(page.one("ov-members").hidden, false);
});

test("a failure after the overview was taken away is said again, in the same words", async () => {
    // Facts only asks for the overview again with every new version, so a 404 can come between two failures.
    const page = await load(factsOverview(), 500, { trace: factsTrace(["reply"]) });
    for (const [status, version] of [[404, 2], [500, 3]]) {
        Object.assign(page.state, { status, version });
        await page.ping(3);
    }
    assert.match(page.root().textContent, /Could not load the overview/);
});
