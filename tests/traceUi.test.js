"use strict";
// Static rules for the page, plus runs of the page's scripts against a
// stand-in DOM and stubbed API data. Not a browser test.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

// The chip's scripts are served from beside the trace folder.
const read = (name) => fs.readFileSync(path.join(__dirname, "..", "dist",
    ...(name.startsWith("chip/") ? [name] : ["trace", "public", name])), "utf8");
// In the order the page loads them, so a script that is missing or out of order fails here too.
const SCRIPTS = [...read("index.html").matchAll(/<script src="\/([\w./-]+)"><\/script>/g)].map((match) => match[1]);

test("the page has nothing the CSP would block and never parses log text as HTML", () => {
    const html = read("index.html");
    assert.ok(!/\sstyle=|\son\w+=|<script(?![^>]*\ssrc=)|<style|https?:/i.test(html));
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|setAttribute\("style"/
        .test(SCRIPTS.map(read).join("\n")));
    assert.ok(!/@import|url\(|gradient/.test(read("style.css")));
});

let active;
class Node {
    constructor(tag, id) {
        Object.assign(this, { tag, id, children: [], attrs: {}, listeners: {}, dataset: {}, className: "", own: "",
            parentNode: null, hidden: false, scrollTop: 0 });
        this.style = {};
    }
    set textContent(value) { this.own = String(value); this.children = []; }
    get textContent() { return this.own + this.children.map((c) => c.textContent).join(" "); }
    append(...nodes) {
        for (const node of nodes) {
            const child = typeof node === "string" ? Object.assign(new Node("#text"), { own: node }) : node;
            child.parentNode = this;
            this.children.push(child);
        }
    }
    replaceChildren(...nodes) {
        this.children.forEach((c) => { c.parentNode = null; });
        this.children = [];
        this.own = "";
        this.scrollTop = 0; // As when the content is gone for a moment.
        this.append(...nodes);
    }
    setAttribute(name, value) { this.attrs[name] = String(value); }
    removeAttribute(name) { delete this.attrs[name]; }
    addEventListener(type, listener) { this.listeners[type] = listener; }
    fire(type, event = {}) { this.listeners[type]({ preventDefault: () => {}, target: this, ...event }); }
    all() { return [this, ...this.children.flatMap((c) => c.all())]; }
    querySelectorAll(selector) {
        return this.all().slice(1).filter((n) => n.className.split(" ").includes(selector.slice(1)));
    }
    contains(node) { return this.all().includes(node); }
    focus() { active = this; }
    scrollIntoView() { this.scrolled = true; }
    getBoundingClientRect() { return { top: 0, bottom: 0 }; }
    closest() { return this; }
}

function fakeDocument() {
    const ids = new Map();
    const blocks = [];
    for (const [, tag, attrs] of read("index.html").matchAll(/<(\w+)\s([^>]*)>/g)) {
        const id = attrs.match(/\bid="([\w-]+)"/)?.[1];
        const kind = attrs.match(/data-kind="(\w+)"/)?.[1];
        const node = new Node(tag, id);
        node.hidden = /\shidden\b/.test(` ${attrs}`);
        if (id)
            ids.set(id, node);
        if (kind)
            blocks.push(Object.assign(node, { className: "block", dataset: { kind } }));
    }
    const body = new Node("body");
    const document = { body, getElementById: (id) => ids.get(id), createElement: (tag) => new Node(tag),
        querySelectorAll: () => blocks, get activeElement() { return active ?? body; } };
    return { document, ids, block: (kind) => blocks.find((b) => b.dataset.kind === kind) };
}

const TITLES = [["prompt", "Fix it"], ["reply", "Planning now"], ["skill", "Skill · planner"],
    ["tool", "Read · /a.md"], ["error", "Bash · npm test"], ["summary", "Context summarized"]];
const STEPS = Array.from({ length: 30 }, (_, n) => {
    const [type, title] = TITLES[n % TITLES.length];
    return { n, type, title, time: "2026-01-01T00:00:00Z", linkTo: n === 4 ? 3 : null };
});
const value = (text, extra) => ({ text, label: "logged", redacted: false, withheld: false, truncated: false,
    length: text.length, ...extra });
function stepData(n) {
    const s = STEPS[n];
    const input = ["prompt", "reply"].includes(s.type) || s.type === "tool" ? value(`text of ${n}`) : null;
    const result = s.type === "summary" ? value("the summary") : s.type === "skill" ? value("body")
        : s.type === "tool" ? { text: "Result unavailable: not in the log", label: "unknown" }
        : s.type === "error" ? value("Withheld: couldn't be checked for secrets", { withheld: true }) : null;
    return { ...s, skillTag: null, paths: [], input, result };
}
const skill = (name, extra) => ({ name, nameLabel: "logged", available: "yes", loaded: "no", loadedLabel: "logged",
    used: false, current: false, ...extra });
function contextData(n) {
    if (n === 1) {
        return { basis: "unknown", reason: "unknown: this step isn't linked to a request", unresolved: null,
            totalTokens: null, blocks: [], parts: [],
            skills: [skill("planner", { loaded: "unknown", loadedLabel: "unknown", used: true })] };
    }
    const complete = n !== 2;
    return { basis: "next", unresolved: complete ? 0 : 2, totalTokens: 12900,
        blocks: [{ kind: "instructions", count: 1, chars: 1, charsLabel: "inferred", tokens: complete ? 12900 : null, complete },
            { kind: "memory", count: 0, chars: 0, charsLabel: complete ? "logged" : "unknown", tokens: complete ? 0 : null,
                complete }],
        parts: [{ id: "a.0", kind: "instructions", label: "inferred", title: "Rules", chars: 1, tokens: null, redacted: true }],
        skills: [skill("planner", { loaded: "yes", used: true }), skill("old", { used: true }), skill("kept", { loaded: "yes" }), skill("idle")] };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

async function load(options = {}) {
    active = undefined;
    const { document, ids, block } = fakeDocument();
    const state = { down: false, hold: false, ping: null, window: {}, small: options.small ?? false, calls: [],
        restarted: options.restarted, version: 1, timers: [], held: [] };
    const answer = (url) => {
        const [, kind, key, context] = url.match(/^\/api\/(\w+)(?:\/([^/]+))?(\/context)?$/);
        if (kind === "trace") {
            return { version: state.version, steps: state.steps ?? options.steps ?? STEPS, summary: { sessionId: "s", title: "A title", counts: { error: 1 }, usedSkills: [], fileCount: 0, stepSkills: {},
                skipped: 1, unknownTypes: {}, maybeRunning: true, ...options.summary } };
        }
        if (kind === "steps")
            return context ? contextData(Number(key)) : stepData(Number(key));
        if (kind === "findings")
            return options.findings ?? { overhead: null, findings: [], notChecked: [] };
        return kind === "ping" ? { version: state.version, reason: null, running: true, ...state.follow }
            : { id: key, title: "Rules", ...value("entry body"), ...state.entry };
    };
    const page = vm.createContext({
        document, URLSearchParams, AbortController,
        // The long request limits are fired by hand; the rest are real.
        setTimeout: (run, ms) => {
            if (ms < 5000)
                return setTimeout(run, ms);
            const timer = { run, live: true };
            state.timers.push(timer);
            return timer;
        },
        clearTimeout: (timer) => timer?.run ? timer.live = false : clearTimeout(timer),
        location: { hash: "#token=abc", pathname: "/", reload: () => { state.reloaded = true; } },
        history: { replaceState: (a, b, url) => { state.replaced = url; } },
        matchMedia: () => ({ get matches() { return state.small; }, addEventListener: (type, run) => { state.resized = run; } }),
        addEventListener: (type, run) => { (state.window[type] ??= []).push(run); },
        setInterval: (run) => { state.ping = run; },
        fetch: (url, { headers, signal }) => {
            assert.equal(headers.Authorization, "Bearer abc");
            state.calls.push(url);
            if (state.down)
                return Promise.reject(new Error("gone"));
            return new Promise((resolve, reject) => {
                if (!state.late)
                    signal.addEventListener("abort", () => reject(new Error("aborted")));
                const fails = state.fail?.test(url) || (state.failSteps && url.startsWith("/api/steps/"))
                    || (options.failFindings && url === "/api/findings");
                const answerNow = () => resolve(state.stall?.test(url)
                    ? { status: 200, json: () => new Promise((_, stop) => signal.addEventListener("abort", () => stop(new Error("aborted")))) }
                    : state.gone?.test(url)
                    ? { status: 404, json: async () => ({ success: false, error: "Not found" }) }
                    : fails
                    ? { status: 500, json: async () => ({ success: false, error: "Internal error" }) }
                    : { status: 200, json: async () => ({ success: true, data: answer(url) }) });
                if (options.holdFindings && url === "/api/findings")
                    state.release = answerNow;
                else if (state.holdUrl?.test(url))
                    state.held.push(answerNow); // Held, and lost if the request is aborted meanwhile.
                else if (state.late)
                    state.late.push(answerNow); // Answers even after an abort, as a response already received can.
                else if (!state.hold)
                    state.restarted
                        ? resolve({ status: 401, json: async () => ({ success: false, error: "Missing or wrong token" }) })
                        : answerNow();
            });
        },
    });
    for (const name of SCRIPTS)
        vm.runInContext(read(name), page, { filename: name });
    await settle();
    const $ = (id) => ids.get(id);
    const key = async (name) => {
        $("steps").fire("keydown", { key: name });
        await settle();
    };
    return { $, block, state, key };
}

test("steps render, keys move, and headings name what is shown", async () => {
    const { $, state, key } = await load();
    const list = $("steps");
    assert.equal(list.children.length, 30);
    assert.equal(list.children[0].attrs["aria-selected"], "true");
    assert.match($("basis").textContent, /after this step/);
    assert.match($("counts").textContent, /30 steps · 1 row skipped/);
    assert.match($("view").textContent, /Text\s+logged[^]*text of 0/);
    await key("PageDown");
    assert.equal(list.attrs["aria-activedescendant"], "step-10");
    await key("PageUp");
    await key("ArrowDown");
    await key("ArrowDown");
    assert.match($("view").textContent, /Skill text[^]*body/);
    await key("ArrowDown");
    assert.match($("view").textContent, /Input[^]*Result\s+unknown[^]*not in the log/);
    await key("ArrowDown");
    assert.match($("view").textContent, /withheld[^]*couldn't be checked for secrets/);
    $("view").children.flatMap((c) => c.all()).find((n) => n.tag === "button").fire("click");
    await settle();
    assert.equal(list.attrs["aria-activedescendant"], "step-3");
    assert.equal(active, list);
    await key("ArrowDown");
    await key("ArrowDown");
    assert.match($("view").textContent, /Summary\s+logged[^]*the summary/);
    assert.equal($("view").scrolled, undefined);
    assert.ok(!state.calls.some((url) => url.includes("entries")));
});

test("blocks, entries and Back share one inspector, and switching never leaves an old entry", async () => {
    const { $, block, key } = await load();
    assert.match(block("instructions").textContent, /Instructions ~12\.9k tokens\s+inferred 1 item · inferred/);
    assert.match(block("skills").textContent, /2 used · 1 loaded only · 4 available[^]*●\s+planner[^]*○\s+old[^]*◐\s+kept/);
    assert.match(block("skills").textContent, /used earlier, not in context now/);
    assert.equal(block("memory").textContent.replace(/\s+/g, " "), "Memory empty");
    assert.match(block("instructions").textContent, /tokens\s+inferred\s+1 item · inferred/);
    block("instructions").fire("click");
    assert.match($("shown").textContent, /Instructions at step 1 · 1 item$/);
    assert.match($("size").textContent, /1 character\s+inferred[^]*~12\.9k tokens\s+inferred/);
    assert.match($("view").textContent, /redacted/);
    assert.equal(block("instructions").attrs["aria-current"], "true");
    $("view").querySelectorAll(".entry")[0].fire("click");
    await settle();
    assert.match($("view").textContent, /entry body/);
    assert.equal(active, $("back"));
    $("back").fire("click");
    assert.equal(active, $("view").querySelectorAll(".entry")[0]);
    $("view").querySelectorAll(".entry")[0].fire("click");
    block("skills").fire("click");
    await settle();
    assert.doesNotMatch($("view").textContent, /entry body/);
    assert.match($("view").textContent, /old\s+logged available: yes[^]*used earlier, no longer in context/);
    assert.match($("view").textContent, /Items/);
    $("back").fire("click");
    assert.equal(active, block("skills"));
    block("skills").fire("click");
    await key("ArrowDown");
    assert.match($("shown").textContent, /^Step 2 of 30/);
    assert.equal($("back").hidden, true);
});

test("an answer that arrives after a newer selection is ignored", async () => {
    const { $, state, key } = await load();
    state.late = [];
    await key("ArrowDown");
    await key("ArrowDown");
    const [oldStep, oldContext, newStep, newContext] = state.late;
    newStep();
    newContext();
    await settle();
    oldStep();
    oldContext();
    await settle();
    assert.match($("shown").textContent, /^Step 3 of 30/);
    assert.match($("view").textContent, /Skill text/);
    assert.doesNotMatch($("view").textContent, /text of 1/);
    assert.match($("totals").textContent, /12,900/);
});

test("a failed step load says why", async () => {
    const { $, state, key } = await load();
    state.failSteps = true;
    await key("ArrowDown");
    assert.match($("view").textContent, /Could not load this step: Internal error/);
});

test("a row click selects, a modified arrow does not, Escape closes help, a new hash reloads", async () => {
    const { $, state } = await load();
    const list = $("steps");
    list.fire("click", { target: list.children[3] });
    await settle();
    assert.equal(list.attrs["aria-activedescendant"], "step-3");
    list.fire("keydown", { key: "ArrowDown", ctrlKey: true });
    await settle();
    assert.equal(list.attrs["aria-activedescendant"], "step-3");
    $("help").fire("click");
    assert.equal($("help-panel").hidden, false);
    state.window.keydown.forEach((run) => run({ key: "Escape" }));
    assert.equal($("help-panel").hidden, true);
    state.window.hashchange[0]();
    assert.equal(state.reloaded, true);
});

test("focus inside the details stays there when they are re-rendered", async () => {
    const { $, key } = await load();
    $("view").children[0].focus();
    await key("ArrowDown");
    assert.equal(active, $("view"));
});

test("unknown context and missing token counts are never shown as zero", async () => {
    const { $, block, key } = await load();
    await key("ArrowDown");
    assert.match(block("instructions").textContent, /Instructions – unknown/);
    assert.equal($("basis").textContent, "unknown: this step isn't linked to a request");
    assert.match(block("skills").textContent, /1 used · 1 available[^]*\?\s+planner[^]*context unknown/);
    block("skills").fire("click");
    assert.match($("view").textContent, /isn't linked[^]*loaded: unknown[^]*used: yes/);
    await key("ArrowDown");
    assert.match(block("instructions").textContent, /tokens unknown/);
    assert.doesNotMatch(block("instructions").textContent, /size unknown/);
    assert.equal(block("memory").textContent.replace(/\s+/g, " "), "Memory unknown");
    block("memory").fire("click");
    assert.match($("size").textContent, /^characters unknown\s+unknown$/);
    assert.match(block("unknown").textContent, /2 messages not in the log/);
    block("unknown").fire("click");
    assert.match($("view").textContent, /2 messages not in the log[^]*No items in this block/);
});

test("loading keeps the previous numbers, superseded requests abort, a failed request reports the loss", async () => {
    const { $, block, state, key } = await load();
    state.hold = true;
    await key("ArrowDown");
    await key("ArrowDown");
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal($("die").className, "die loading");
    assert.match($("chip-title").textContent, /context at step 3 · loading/);
    assert.match(block("instructions").textContent, /12\.9k/);
    assert.equal($("disconnected").hidden, true);
    state.hold = false;
    state.down = true;
    state.ping();
    await settle();
    assert.equal($("disconnected").hidden, false);
});

test("on a narrow screen Enter brings the inspector into view; an empty session says so", async () => {
    const small = await load();
    small.state.small = true;
    await small.key("ArrowDown");
    assert.equal(small.$("inspector").scrolled, undefined);
    await small.key("Enter");
    assert.equal(small.$("inspector").scrolled, true);
    assert.equal(active, small.$("view"));
    const empty = await load({ steps: [] });
    assert.match(empty.$("status").textContent, /no agent activity/);
    assert.equal(empty.$("main").hidden, true);
});

test("a restarted server's 401 keeps the banner and asks for the new URL", async () => {
    const { $, state, key } = await load();
    state.down = true;
    await key("ArrowDown");
    state.down = false;
    state.restarted = true;
    state.ping();
    await settle();
    assert.equal($("disconnected").hidden, false);
    assert.match($("disconnected").textContent, /new URL[^]*terminal/);
});

test("a session with no request records says so only on the chip", async () => {
    const original = contextData;
    contextData = () => ({ basis: "unknown", reason: "unknown: this session has no request records", unresolved: null,
        totalTokens: null, blocks: [], parts: [], skills: [] });
    try {
        const { $ } = await load();
        assert.equal($("status").textContent, "");
        assert.equal($("basis").textContent, "unknown: this session has no request records");
    }
    finally {
        contextData = original;
    }
});


test("U-token: the token leaves the address bar", async () => {
    assert.equal((await load()).state.replaced, "/");
});
test("U-truncated: cut content says so", async () => {
    const original = stepData;
    stepData = (n) => ({ ...original(n), input: value("abc", { truncated: true, length: 999 }) });
    try {
        assert.match((await load()).$("view").textContent, /Showing first 3 of 999/);
    }
    finally {
        stepData = original;
    }
});
test("U-header: totals, basis and running banner", async () => {
    const { $ } = await load();
    assert.match($("totals").textContent, /12,900 input tokens \(logged\) · window limit unknown/);
    assert.match($("basis").textContent, /after this step/);
    assert.equal($("running").hidden, false);
    const original = contextData;
    contextData = (n) => ({ ...original(n), basis: "before" });
    try {
        assert.match((await load()).$("basis").textContent, /when it chose this step/);
    }
    finally {
        contextData = original;
    }
});
test("U-labels: skill and entry labels are the ones sent", async () => {
    const original = contextData;
    contextData = (n) => ({ ...original(n), skills: [skill("p", { loaded: "yes", loadedLabel: "inferred", current: true, used: true })] });
    try {
        const { $, block } = await load();
        block("skills").fire("click");
        assert.match($("view").textContent, /loaded: yes\s+inferred/);
        assert.ok($("view").children.flatMap((c) => c.all()).some((n) => n.className === "skill current"));
        block("instructions").fire("click");
        assert.match($("view").querySelectorAll(".entry")[0].textContent, /inferred/);
    }
    finally {
        contextData = original;
    }
});

test("U-unknown-total: an unknown total is never a number", async () => {
    const { $, key } = await load();
    await key("ArrowDown");
    assert.equal($("totals").textContent, "Input tokens: unknown");
});

test("U-inferred-prompt: an inferred prompt is marked in the list and in the details", async () => {
    const steps = STEPS.map((s) => s.n === 0 ? { ...s, label: "inferred" } : s);
    const original = stepData;
    stepData = (n) => ({ ...original(n), label: steps[n].label });
    try {
        const { $ } = await load({ steps });
        assert.match($("steps").children[0].textContent, /inferred/);
        assert.match($("view").children[0].textContent, /inferred/);
    }
    finally {
        stepData = original;
    }
});

test("the session line names the skills used and counts files, errors and denials", async () => {
    const { $, block } = await load({ summary: { usedSkills: ["planner", "kit:test"], fileCount: 1 } });
    assert.equal($("session").textContent,
        "Skills used: planner, kit:test · 1 file opened or edited with file tools · 1 error · 0 denials");
    assert.match((await load()).$("session").textContent, /^no skill use logged · 0 files/);
    assert.doesNotMatch(block("skills").textContent, /empty/);
});

test("tagged steps carry the skill name, and a skill step says Skill once", async () => {
    const { $ } = await load({ summary: { stepSkills: { 1: "kit:test" } } });
    const rows = $("steps").children;
    assert.ok(rows[1].all().some((n) => n.className === "tag" && n.textContent === "kit:test"));
    assert.ok(!rows[0].all().some((n) => n.className === "tag"));
    assert.equal(rows[2].textContent.match(/Skill/g).length, 1);
});

test("an unsized unknown block says unknown once", async () => {
    const original = contextData;
    contextData = (n) => ({ ...original(n), unresolved: null, blocks: [
        { kind: "files", count: 0, chars: 0, charsLabel: "unknown", tokens: null, complete: false },
        { kind: "hooks", count: 2, chars: 0, charsLabel: "unknown", tokens: null, complete: false },
        { kind: "unknown", count: 2, chars: 0, charsLabel: "unknown", tokens: null, complete: false }] });
    try {
        const { $, block } = await load();
        assert.equal(block("files").textContent.replace(/\s+/g, " "), "Files unknown");
        assert.equal(block("hooks").textContent.replace(/\s+/g, " "), "Hooks unknown 2 items");
        // The Unknown block's name already says it.
        assert.equal(block("unknown").textContent.replace(/\s+/g, " "),
            "Unknown 2 items messages not in the log: unknown");
        block("files").fire("click");
        assert.match($("size").textContent, /^characters unknown\s+unknown$/);
        assert.doesNotMatch($("shown").textContent, /0 items/);
    }
    finally {
        contextData = original;
    }
});

test("on a narrow screen the step details come before the chip, and widening puts them back", async () => {
    const { $, state } = await load({ small: true });
    const order = () => $("main").children.slice(-2).map((n) => n.id);
    assert.deepEqual(order(), ["inspector", "chip"]);
    state.small = false;
    state.resized();
    assert.deepEqual(order(), ["chip", "inspector"]);
});

test("a wrong token on first load asks for the printed URL without saying Disconnected", async () => {
    const { $ } = await load({ restarted: true });
    assert.equal($("disconnected").hidden, true);
    assert.match($("status").textContent, /full URL printed in the terminal/);
    assert.doesNotMatch($("status").textContent, /Disconnected|Could not load/);
});

test("the opened skills list shows used first, then loaded, then the rest", async () => {
    const original = contextData;
    contextData = (n) => ({ ...original(n), skills: [skill("aaa"), skill("bbb", { loaded: "yes" }), skill("ccc", { used: true })] });
    try {
        const { $, block } = await load();
        block("skills").fire("click");
        assert.match($("view").textContent, /ccc[^]*bbb[^]*aaa/);
    }
    finally {
        contextData = original;
    }
});

test("large token counts read as millions, and unmeasured text is never zero characters", async () => {
    const original = contextData;
    contextData = (n) => ({ ...original(n), blocks: [
        { kind: "hooks", count: 1, chars: 0, charsLabel: "unknown", tokens: null, complete: true },
        { kind: "files", count: 1, chars: 9, charsLabel: "logged", tokens: 999950, complete: true }] });
    try {
        const { $, block } = await load();
        assert.match(block("files").textContent, /~1M tokens/);
        assert.equal(block("hooks").textContent.replace(/\s+/g, " "), "Hooks unknown 1 item");
        block("hooks").fire("click");
        assert.match($("size").textContent, /^characters unknown\s+unknown$/);
    }
    finally {
        contextData = original;
    }
});

test("skills with an unresolved loaded state get no loaded count, never zero", async () => {
    const original = contextData;
    contextData = (n) => ({ ...original(n), skills: [skill("a", { loaded: "unknown" }), skill("b")] });
    try {
        const { block } = await load();
        assert.match(block("skills").textContent, /0 used · 2 available/);
        assert.doesNotMatch(block("skills").textContent, /loaded only/);
    }
    finally {
        contextData = original;
    }
});

test("crossing 900px keeps focus and the details' scroll; an unchanged layout moves nothing", async () => {
    const { $, state } = await load();
    let moves = 0;
    const main = $("main");
    const append = main.append;
    // As a browser does, moving a node drops focus and scroll.
    main.append = (...nodes) => {
        moves += 1;
        active = undefined;
        $("view").scrollTop = 0;
        append.apply(main, nodes);
    };
    state.resized();
    assert.equal(moves, 0);
    $("view").focus();
    $("view").scrollTop = 40;
    state.small = true;
    state.resized();
    assert.equal(moves, 1);
    assert.equal(active, $("view"));
    assert.equal($("view").scrollTop, 40);
});

const card = (n, extra) => ({ id: "failing", title: `Finding ${n}`, fact: `${n} of 90 calls failed`, label: "logged",
    advice: `Advice ${n}`, items: [], more: 0, steps: [], ...extra });
const report = (extra) => ({ overhead: null, findings: [], notChecked: [], ...extra });
const nodes = (root, match) => root.all().filter(match);
const buttons = (root) => nodes(root, (n) => n.tag === "button");
const cards = (root) => nodes(root, (n) => n.className === "finding");

test("the findings row is closed above the trace, with its own capped scroll", () => {
    assert.match(read("index.html"), /<\/header>\s*<details id="improve" hidden>[^]*<\/details>\s*<main /);
    assert.match(read("style.css"), /#improve-body \{[^}]*max-height: 40dvh;[^}]*overflow: auto/);
});

test("findings show the strip, cards and unchecked lines, without inventing missing values", async () => {
    const { $ } = await load({ findings: report({
        overhead: { label: "inferred", complete: false,
            items: [{ kind: "tools", name: "Tool definitions", chars: 1234, percent: 24 }] },
        findings: [card(1, { label: "inferred", more: 28, items: [
            { name: "kit:test", chars: 1420, note: "used in 7 other saved sessions" },
            { name: "<b>plain</b>", chars: null, note: null }] }), card(2)],
        notChecked: ["Other sessions: no saved history of them could be read."] }) });
    assert.equal($("improve").hidden, false);
    assert.ok(!$("improve").open);
    assert.equal($("improve-title").textContent, "What to improve (2)");
    const text = $("improve-body").textContent.replace(/\s+/g, " ");
    assert.match(text, /Always loaded inferred Shares of the known text only\. Tool definitions 24%/);
    assert.match(text, /Finding 1 inferred 1 of 90 calls failed Advice 1 kit:test 1,420 characters used in 7 other saved sessions <b>plain<\/b> \+28 more/);
    assert.match(text, /Other sessions: no saved history of them could be read\.$/);
    assert.doesNotMatch(text, /null|\b0 characters|\+0|Could not|Show|Nothing/);
});

test("nothing to report says so, and keeps the unchecked lines", async () => {
    const { $ } = await load({ findings: report({ notChecked: ["Tools: the definitions sent are not in the log."] }) });
    assert.equal($("improve-title").textContent, "What to improve: nothing stood out");
    assert.match($("improve-body").textContent, /Nothing stood out in this session[^]*not in the log/);
    assert.doesNotMatch($("improve-body").textContent, /Always loaded/);
});

test("a step button selects the 0-based step and focuses the trace; narrow screens reveal it", async () => {
    const findings = report({ findings: [card(1, { steps: [4, 19] })] });
    const wide = await load({ findings });
    const [first, second] = buttons(wide.$("improve-body"));
    assert.equal(first.textContent, "Step 5");
    assert.equal(second.textContent, "Step 20");
    first.focus(); // As a real click does.
    first.fire("click");
    await settle();
    assert.equal(wide.$("steps").attrs["aria-activedescendant"], "step-4");
    assert.equal(active, wide.$("steps"));
    assert.equal(wide.$("inspector").scrolled, undefined);
    const small = await load({ findings, small: true });
    buttons(small.$("improve-body"))[0].fire("click");
    await settle();
    assert.equal(small.$("steps").attrs["aria-activedescendant"], "step-4");
    assert.equal(small.$("inspector").scrolled, true);
    assert.equal(active, small.$("view"));
});

test("three cards first; Show more reveals the rest and moves focus to the first of them", async () => {
    const { $ } = await load({ findings: report({ findings: [1, 2, 3, 4, 5].map((n) => card(n)) }) });
    const all = cards($("improve-body"));
    assert.deepEqual(all.map((c) => !!c.hidden), [false, false, false, true, true]);
    const [more] = buttons($("improve-body"));
    assert.equal(more.textContent, "Show 2 more");
    more.fire("click");
    assert.deepEqual(all.map((c) => !!c.hidden), [false, false, false, false, false]);
    assert.equal(more.hidden, true);
    assert.equal(active, all[3]);
    assert.equal(all[3].attrs.tabindex, "-1");
});

test("slow findings never hold up the trace, and arrowing does not cancel them", async () => {
    const { $, state, key } = await load({ holdFindings: true });
    assert.match($("view").textContent, /text of 0/);
    assert.match($("totals").textContent, /12,900/);
    assert.equal($("improve").hidden, true);
    await key("ArrowDown");
    await key("ArrowDown");
    state.release();
    await settle();
    assert.equal($("improve").hidden, false);
    assert.equal($("improve-title").textContent, "What to improve: nothing stood out");
});

test("failed findings say so on the row and leave the page working", async () => {
    const { $, key } = await load({ failFindings: true });
    assert.equal($("improve").hidden, false);
    assert.equal($("improve-title").textContent, "What to improve: could not load");
    assert.match($("improve-body").textContent, /Could not load suggestions: Internal error/);
    assert.equal($("disconnected").hidden, true);
    await key("ArrowDown");
    assert.equal($("steps").attrs["aria-activedescendant"], "step-1");
});

test("step buttons that were left out are counted", async () => {
    const { $ } = await load({ findings: report({ findings: [card(1, { steps: [4], moreSteps: 1234 })] }) });
    assert.match($("improve-body").textContent, /Step 5 \+1,234 more/);
});

test("the findings row is announced from a polite live region outside the closed list", async () => {
    assert.match(read("index.html").replace(/<details[^]*?<\/details>/g, ""),
        /<p id="improve-status" class="sr-only" role="status"><\/p>/);
    assert.match(read("style.css"), /\.sr-only \{[^}]*position: absolute;[^}]*clip-path/);
    const done = await load({ findings: report({ findings: [card(1)] }) });
    assert.equal(done.$("improve-status").textContent, "What to improve (1)");
    const failed = await load({ failFindings: true });
    assert.equal(failed.$("improve-status").textContent, "What to improve: could not load");
    assert.deepEqual(nodes(failed.$("improve-body"), (n) => n.attrs.role === "alert"), []);
});

const grown = (n) => [...STEPS, ...Array.from({ length: n }, (_, i) =>
    ({ n: 30 + i, type: "prompt", title: `More ${i}`, time: null, linkTo: null }))];
// The log grew to n more steps than STEPS, and the page's next ping finds out.
async function grow({ state }, n) {
    Object.assign(state, { version: state.version + 1, steps: grown(n) });
    await state.ping();
    await settle();
}
const withStepData = async (change, run) => {
    const original = stepData;
    const base = (n) => n < 30 ? original(n) : { n, type: "prompt", title: `More ${n - 30}`, linkTo: null, skillTag: null,
        paths: [], input: value(`text of ${n}`), result: null };
    stepData = (n) => ({ ...base(n), ...change() });
    try {
        await run();
    }
    finally {
        stepData = original;
    }
};

test("live: an earlier step stays selected, and a button leads to the new ones", () => withStepData(() => ({}), async () => {
    const page = await load();
    const { $, state, key } = page;
    await key("ArrowDown");
    $("steps").scrollTop = 40;
    await grow(page, 2);
    assert.equal($("steps").children.length, 32);
    assert.deepEqual([$("steps").attrs["aria-activedescendant"], $("steps").children[1].attrs["aria-selected"]], ["step-1", "true"]);
    assert.equal($("steps").scrollTop, 40);
    assert.match($("newest").textContent, /^2 new steps/);
    assert.equal($("fresh").textContent, "New steps have arrived.");
    const said = writes($("fresh"));
    await grow(page, 3);
    assert.match($("newest").textContent, /^3 new steps/);
    assert.equal(said.n, 0);
    $("newest").fire("click");
    await settle();
    assert.equal($("steps").attrs["aria-activedescendant"], "step-32");
    assert.deepEqual([$("newest").hidden, $("fresh").textContent], [true, ""]);
    assert.equal(state.calls.filter((c) => c === "/api/trace").length, 3);
}));

test("live: on the last step the page follows, but not while a block is being read", () => withStepData(() => ({}), async () => {
    const page = await load();
    await page.key("End");
    await grow(page, 1);
    assert.equal(page.$("steps").attrs["aria-activedescendant"], "step-30");
    page.block("instructions").fire("click");
    await grow(page, 2);
    assert.equal(page.$("steps").attrs["aria-activedescendant"], "step-30");
    assert.match(page.$("shown").textContent, /Instructions at step 31/);
    assert.match(page.$("newest").textContent, /^1 new step:/);
}));

test("live: the open step and item are drawn again only when they changed, in place", () => {
    let text = "first";
    return withStepData(() => ({ input: value(text) }), async () => {
        const page = await load();
        const { $, state } = page;
        const drawn = $("view").children[0];
        $("view").scrollTop = 25;
        await grow(page, 1);
        assert.equal($("view").children[0], drawn);
        text = "[withheld]";
        await grow(page, 2);
        assert.match($("view").textContent, /\[withheld\]/);
        assert.doesNotMatch($("view").textContent, /first/);
        assert.equal($("view").scrollTop, 25);
        page.block("instructions").fire("click");
        $("view").querySelectorAll(".entry")[0].fire("click");
        await settle();
        assert.match($("view").textContent, /entry body/);
        state.entry = { title: "[withheld]", ...value("[withheld: denied path]", { withheld: true }) };
        await grow(page, 3);
        assert.match($("view").textContent, /denied path/);
        assert.doesNotMatch($("view").textContent, /entry body|Rules/);
        assert.match($("shown").textContent, /item at step 1/);
    });
});

test("live: nothing is fetched while the log is unchanged, and the state is said in words", async () => {
    const { $, state } = await load();
    assert.equal($("running").textContent, "Live");
    const calls = state.calls.length;
    state.follow = { reason: "the log can't be read", retrying: true };
    await state.ping();
    assert.deepEqual(state.calls.slice(calls), ["/api/ping"]);
    assert.equal($("running").textContent, "Not following: the log can't be read. Trying again");
    state.follow = { reason: "this log is too large to follow", retrying: false };
    await state.ping();
    assert.equal($("running").textContent, "Not following: this log is too large to follow. Run the command again to update");
    state.follow = { running: false };
    await state.ping();
    assert.equal($("running").hidden, true);
});

test("live: a session that starts empty opens when its first steps arrive", async () => {
    const page = await load({ steps: [] });
    assert.equal(page.$("main").hidden, true);
    Object.assign(page.state, { version: 2, steps: STEPS });
    await page.state.ping();
    await settle();
    assert.equal(page.$("main").hidden, false);
    assert.equal(page.$("steps").children.length, 30);
    assert.equal(page.$("status").textContent, "");
});

test("live: opened suggestions stay open, and unchanged ones are not drawn again", async () => {
    const one = (i) => ({ id: "failing", title: `T${i}`, fact: "f", label: "logged", advice: "a", items: [], more: 0, steps: [] });
    const options = { findings: { overhead: null, findings: [1, 2, 3, 4].map(one), notChecked: [] } };
    const page = await load(options);
    const list = () => page.$("improve-body").children.find((c) => c.className === "findings");
    page.$("improve-body").children.find((c) => c.className === "more").fire("click");
    const before = list();
    await grow(page, 0);
    assert.equal(list(), before);
    options.findings = { ...options.findings, findings: [1, 2, 3, 4, 5].map(one) };
    await grow(page, 0);
    assert.notEqual(list(), before);
    assert.ok(list().children.every((c) => !c.hidden));
});

test("live: an item opened while the list is out of date shows the title it has now", async () => {
    const { $, block, state } = await load();
    block("instructions").fire("click");
    state.entry = { title: "[withheld]", ...value("[withheld: denied path]", { withheld: true }) };
    $("view").querySelectorAll(".entry")[0].fire("click");
    await settle();
    assert.match($("view").textContent, /\[withheld\][^]*denied path/);
    assert.doesNotMatch($("view").textContent, /Rules/);
});

test("live: a log replaced by an empty one leaves nothing of the old one on the page", async () => {
    const page = await load();
    const { $, state } = page;
    Object.assign(state, { version: 2, steps: [] });
    await state.ping();
    await settle();
    assert.deepEqual([$("main").hidden, $("improve").hidden, $("steps").children.length, $("view").textContent],
        [true, true, 0, ""]);
    assert.match($("status").textContent, /no agent activity yet/);
    Object.assign(state, { version: 3, steps: STEPS });
    await state.ping();
    await settle();
    assert.equal($("main").hidden, false);
    assert.equal($("steps").attrs["aria-activedescendant"], "step-0");
    assert.match($("view").textContent, /text of 0/);
});

test("live: a refresh that failed is tried again although the log is unchanged", async () => {
    const options = { findings: { overhead: null, findings: [], notChecked: ["A line"] } };
    const page = await load(options);
    const { $, state } = page;
    state.fail = /findings|steps\/\d+$/;
    await grow(page, 0);
    assert.match($("view").textContent, /Could not load this step/);
    assert.match($("improve-title").textContent, /could not load/);
    state.fail = null;
    await state.ping();
    await settle();
    assert.match($("view").textContent, /text of 0/);
    assert.match($("improve-body").textContent, /A line/);
    const calls = state.calls.length;
    await state.ping();
    assert.equal(state.calls.length, calls + 1);
});

test("live: focus stays on the button it was on, or goes to the box when the button is gone", async () => {
    const one = (fact, steps) => ({ overhead: null, notChecked: [], findings: [{ id: "failing", title: "T", fact, label: "logged",
        advice: "a", items: [], more: 0, steps }] });
    const options = { findings: one("5 failed", [3, 4]) };
    const page = await load(options);
    const jumps = () => page.$("improve-body").querySelectorAll(".jump");
    jumps()[1].focus();
    options.findings = one("6 failed", [3, 4, 9]);
    await grow(page, 0);
    assert.equal(active, jumps()[1]);
    options.findings = one("6 failed", [3]);
    await grow(page, 0);
    assert.equal(active, page.$("improve-body"));
});

// How often a node's text is written: a live region speaks again on a rewrite of the same words.
function writes(node) {
    const own = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), "textContent");
    const count = { n: 0 };
    Object.defineProperty(node, "textContent", { get: () => own.get.call(node),
        set: (text) => { count.n += 1; own.set.call(node, text); } });
    return count;
}

test("live: a redraw announces suggestions again only when their summary changed", async () => {
    const options = { findings: report({ findings: [card(1)] }) };
    const page = await load(options);
    const said = writes(page.$("improve-status"));
    await grow(page, 1);
    assert.equal(said.n, 0);
    options.findings = report({ findings: [card(1, { fact: "2 of 91 calls failed" })] });
    await grow(page, 2);
    assert.match(page.$("improve-body").textContent, /2 of 91/);
    assert.equal(said.n, 0);
    options.findings = report({ findings: [card(1), card(2)] });
    await grow(page, 3);
    assert.equal(said.n, 1);
    Object.assign(page.state, { version: 9, steps: [] });
    await page.state.ping();
    await settle();
    assert.equal(page.$("improve-status").textContent, "");
});

test("live: the heading counts new steps although the open step did not change", () => withStepData(() => ({}), async () => {
    const page = await load();
    await page.key("ArrowDown");
    await grow(page, 2);
    assert.match(page.$("shown").textContent, /^Step 2 of 32 /);
}));

test("live: an error that stays is retried without being drawn or announced again", async () => {
    const { $, state } = await load({ findings: report({ findings: [card(1)] }) });
    state.fail = /findings|steps\/\d+(\/context)?$/;
    await grow({ state }, 0);
    const drawn = () => [$("view").children[0], $("basis").children[0], $("improve-body").children[0], $("steps").children[0]];
    const before = drawn();
    const said = writes($("improve-status"));
    const calls = state.calls.length;
    await state.ping();
    await settle();
    assert.ok(state.calls.length > calls + 1);
    drawn().forEach((node, i) => assert.equal(node, before[i], `box ${i}`));
    assert.equal(said.n, 0);
});

test("live: an open item that stays gone is not drawn again", async () => {
    const { $, block, state } = await load();
    block("instructions").fire("click");
    $("view").querySelectorAll(".entry")[0].fire("click");
    await settle();
    state.fail = /entries/;
    await grow({ state }, 0);
    assert.match($("view").textContent, /Could not load the item/);
    assert.doesNotMatch($("view").textContent, /entry body/);
    const before = $("view").children[0];
    await state.ping();
    await settle();
    assert.equal($("view").children[0], before);
});

test("live: a newer trace that fails to load says so until one arrives", async () => {
    const { $, state } = await load();
    state.fail = /trace$/;
    await grow({ state }, 1);
    assert.equal($("status").textContent, "Could not load the latest steps: Internal error");
    state.fail = null;
    await state.ping();
    await settle();
    assert.equal($("status").textContent, "");
    assert.equal($("steps").children.length, 31);
});

test("live: of two buttons with the same words, focus stays on its own", async () => {
    const findings = (fact) => report({ findings: [card(1, { fact, steps: [4] }), card(2, { steps: [4] })] });
    const options = { findings: findings("a") };
    const page = await load(options);
    const jumps = () => page.$("improve-body").querySelectorAll(".jump");
    jumps()[1].focus();
    options.findings = findings("b");
    await grow(page, 0);
    assert.equal(active, jumps()[1]);
});

test("live: a failed refresh of the suggestions leaves focus on their box", async () => {
    const { $, state } = await load({ findings: report({ findings: [card(1, { steps: [4] })] }) });
    $("improve-body").querySelectorAll(".jump")[0].focus();
    state.fail = /findings/;
    await grow({ state }, 0);
    assert.equal(active, $("improve-body"));
});

test("live: an open item that failed twice still comes back with a later ping", async () => {
    const { $, block, state } = await load();
    block("instructions").fire("click");
    $("view").querySelectorAll(".entry")[0].fire("click");
    await settle();
    state.fail = /entries/;
    await grow({ state }, 0);
    await state.ping();
    await settle();
    state.fail = null;
    await pings({ state }, 2);
    assert.match($("view").textContent, /entry body/);
});

async function pings({ state }, n) {
    for (let i = 0; i < n; i++) {
        await state.ping();
        await settle();
    }
}
// Which of the next n pings asked for a matching URL.
async function askedAt(page, pattern, n) {
    const at = [];
    for (let i = 1; i <= n; i++) {
        const from = page.state.calls.length;
        await pings(page, 1);
        if (page.state.calls.slice(from).some((url) => pattern.test(url)))
            at.push(i);
    }
    return at;
}

test("live: a step or context that fails as the page follows is asked for again", () => withStepData(() => ({}), async () => {
    const page = await load();
    const { $, state } = page;
    await page.key("End");
    state.fail = /steps\/30/;
    await grow(page, 1);
    assert.equal($("steps").attrs["aria-activedescendant"], "step-30");
    assert.match($("view").textContent, /Could not load this step/);
    assert.match($("basis").textContent, /Could not load the context/);
    state.fail = null;
    await pings(page, 1);
    assert.match($("view").textContent, /text of 30/);
    assert.match($("basis").textContent, /after this step/);
}));

test("live: a step picked by hand that fails is asked for again", async () => {
    const page = await load();
    page.state.fail = /steps\/1$/;
    await page.key("ArrowDown");
    page.state.fail = null;
    await pings(page, 1);
    assert.doesNotMatch(page.$("view").textContent, /Could not load/);
});

test("live: only what failed is asked again, ever less often, up to every 30 seconds", async () => {
    const page = await load();
    page.state.fail = /findings/;
    await grow(page, 0);
    const from = page.state.calls.length;
    assert.deepEqual(await askedAt(page, /findings/, 45), [1, 3, 7, 15, 30, 45]);
    assert.deepEqual(page.state.calls.slice(from).filter((url) => !/ping|findings/.test(url)), []);
    // A success, or a new version, starts over.
    page.state.fail = null;
    await pings(page, 15);
    page.state.fail = /findings/;
    await grow(page, 0);
    assert.deepEqual(await askedAt(page, /findings/, 3), [1, 3]);
    await grow(page, 0);
    assert.deepEqual(await askedAt(page, /findings/, 3), [1, 3]);
});

test("live: a newer trace that keeps failing is asked for ever less often, and a still newer one at once", async () => {
    const page = await load();
    page.state.fail = /trace$/;
    await grow(page, 1);
    assert.deepEqual(await askedAt(page, /trace$/, 15), [1, 3, 7, 15]);
    const from = page.state.calls.length;
    await grow(page, 2);
    assert.ok(page.state.calls.slice(from).includes("/api/trace"));
});

test("live: an open item that is gone is not asked for again", async () => {
    const page = await load();
    const { $, block, state } = page;
    block("instructions").fire("click");
    $("view").querySelectorAll(".entry")[0].fire("click");
    await settle();
    state.gone = /entries/;
    await grow(page, 0);
    assert.match($("view").textContent, /Could not load the item: Not found/);
    assert.doesNotMatch($("view").textContent, /entry body/);
    assert.deepEqual(await askedAt(page, /entries|trace$/, 20), []);
});

test("live: that following stopped, or a load failed, is announced once", async () => {
    assert.match(read("index.html"), /<p id="follow-status" class="sr-only" role="status"><\/p>/);
    assert.match(read("index.html"), /<p id="load-status" class="sr-only" role="status"><\/p>/);
    const page = await load();
    const { $, state } = page;
    assert.equal($("follow-status").textContent, "");
    const [follow, loading] = [writes($("follow-status")), writes($("load-status"))];
    state.follow = { reason: "the log can't be read", retrying: true };
    await pings(page, 3);
    assert.equal($("follow-status").textContent, "Not following: the log can't be read. Trying again");
    assert.equal(follow.n, 1);
    state.follow = {};
    state.fail = /trace$/;
    await grow(page, 1);
    await pings(page, 3);
    assert.equal($("load-status").textContent, "Could not load the latest steps: Internal error");
    assert.equal(loading.n, 1);
    state.fail = null;
    await pings(page, 8);
    assert.equal($("load-status").textContent, "");
});

test("live: focus stays on Show more while there is still more", async () => {
    const five = (fact) => report({ findings: [1, 2, 3, 4, 5].map((n) => card(n, { fact })) });
    const options = { findings: five("a") };
    const page = await load(options);
    const more = () => buttons(page.$("improve-body")).find((b) => b.className === "more");
    const before = more();
    before.focus();
    options.findings = five("b");
    await grow(page, 0);
    assert.notEqual(more(), before);
    assert.equal(active, more());
});

test("live: first steps do not pull focus off a control the user is on", async () => {
    const first = await load();
    assert.equal(active, first.$("steps"));
    const held = await load({ steps: [] });
    held.$("help").focus();
    Object.assign(held.state, { version: 2, steps: STEPS });
    await pings(held, 1);
    assert.equal(held.$("steps").attrs["aria-activedescendant"], "step-0");
    assert.equal(active, held.$("help"));
    const idle = await load({ steps: [] });
    Object.assign(idle.state, { version: 2, steps: STEPS });
    await pings(idle, 1);
    assert.equal(active, idle.$("steps"));
});

test("live: an answer whose body never ends is given up, and pinging goes on", async () => {
    const page = await load();
    const { $, state } = page;
    state.stall = /ping/;
    const stuck = state.ping();
    await settle();
    state.timers.filter((t) => t.live).forEach((t) => t.run());
    await settle();
    assert.equal($("disconnected").hidden, false);
    state.stall = null;
    await pings(page, 1);
    assert.equal($("disconnected").hidden, true);
    await Promise.race([stuck, settle()]);
});

const giveUp = async ({ state }) => {
    state.timers.filter((t) => t.live).forEach((t) => t.run());
    await settle();
};

test("live: a step answer whose body never ends is given up and asked for again", async () => {
    const page = await load();
    const { $, state, key } = page;
    state.stall = /steps\/1$/;
    await key("ArrowDown");
    assert.match($("view").textContent, /Loading step/);
    await giveUp(page);
    assert.match($("view").textContent, /Could not load this step: no answer/);
    state.stall = null;
    await pings(page, 1);
    assert.match($("view").textContent, /text of 1/);
});

test("live: a retry left over from another item does not cancel the one now open", async () => {
    const original = contextData;
    contextData = (n) => {
        const data = original(n);
        return { ...data, parts: [...data.parts, { ...data.parts[0], id: "b.0", title: "Other" }] };
    };
    try {
        const page = await load();
        const { $, block, state } = page;
        block("instructions").fire("click");
        state.fail = /entries\/a/;
        $("view").querySelectorAll(".entry")[0].fire("click");
        await settle();
        $("back").fire("click");
        state.holdUrl = /entries\/b/;
        $("view").querySelectorAll(".entry")[1].fire("click");
        await pings(page, 3);
        state.held[0]();
        await settle();
        assert.match($("view").textContent, /entry body/);
    }
    finally {
        contextData = original;
    }
});

test("live: retries left over from another step do not cancel the one now selected", async () => {
    const page = await load();
    const { $, state, key } = page;
    state.fail = /steps\/1(\/context)?$/;
    await key("ArrowDown");
    state.fail = null;
    state.holdUrl = /steps\/2(\/context)?$/;
    await key("ArrowDown");
    await pings(page, 3);
    state.held.slice(0, 2).forEach((answer) => answer());
    await settle();
    assert.match($("view").textContent, /Skill text[^]*body/);
    assert.match($("basis").textContent, /after this step/);
});
