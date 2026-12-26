"use strict";
// Static rules for the page, plus runs of its scripts against a stand-in DOM and a stand-in server that answers with
// the made-up sessions. Not a browser test: places, fonts and colors are looked at by eye.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const PUBLIC = path.join(ROOT, "dist", "trace", "public");
const read = (name) => fs.readFileSync(name.startsWith("chip/") ? path.join(ROOT, "dist", name) : path.join(PUBLIC, name), "utf8");
// In the order the page loads them, so a script that is missing or out of order fails here too.
const SCRIPTS = [...read("index.html").matchAll(/<script src="\/([\w./-]+)"><\/script>/g)].map((match) => match[1]);
const session = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), "utf8")).snapshot;
const SESSIONS = { 1: "tests/fixtures/flame-1.json", 8: "dist/chip/demo.json", 60: "tests/fixtures/flame-60.json" };

// ---- a stand-in for the browser ----

let page; // the one under test
class Node {
    constructor(tag) {
        Object.assign(this, { tag, children: [], attrs: {}, dataset: {}, style: {}, className: "", own: "", parentNode: null,
            hidden: false, scrollTop: 0, clientWidth: 1096, offsetLeft: 0, offsetWidth: 60, tabIndex: 0 });
        this.classList = { toggle: (name, isOn) => {
            const names = new Set(this.className.split(" ").filter(Boolean));
            if (isOn ?? !names.has(name))
                names.add(name);
            else
                names.delete(name);
            this.className = [...names].join(" ");
        } };
        this.classList.remove = (...names) => names.forEach((name) => this.classList.toggle(name, false));
    }
    get firstChild() { return this.children[0] ?? null; }
    set textContent(value) { this.replaceChildren(String(value)); }
    get textContent() { return this.own + this.children.map((c) => c.textContent).join(""); }
    append(...nodes) {
        for (const node of nodes) {
            const child = typeof node === "object" ? node : Object.assign(new Node("#text"), { own: String(node) });
            child.remove();
            child.parentNode = this;
            this.children.push(child);
        }
    }
    replaceChildren(...nodes) {
        for (const child of this.children)
            child.parentNode = null;
        this.children = [];
        this.append(...nodes);
    }
    replaceWith(node) {
        const { parentNode } = this;
        node.parentNode = parentNode;
        parentNode.children[parentNode.children.indexOf(this)] = node;
        this.parentNode = null;
    }
    remove() {
        if (this.parentNode)
            this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
        this.parentNode = null;
    }
    setAttribute(name, value) { this.attrs[name] = String(value); }
    getAttribute(name) { return this.attrs[name] ?? null; }
    removeAttribute(name) { delete this.attrs[name]; }
    all() { return [this, ...this.children.flatMap((c) => c.all())]; }
    querySelectorAll(selector) {
        const [, tag, name, data] = /^(\w+)?(?:\.([\w-]+))?(?:\[data-(\w+)\])?$/.exec(selector);
        return this.all().slice(1).filter((n) => (!tag || n.tag === tag) && (!name || n.className.split(" ").includes(name))
            && (!data || n.dataset[data] !== undefined));
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    contains(node) { return this.all().includes(node); }
    get isShown() { return !this.hidden && (!this.parentNode || this.parentNode.isShown); }
    focus() {
        page.active = this;
        this.onfocus?.();
    }
    click() { this.onclick?.(); }
    animate(frames, options) {
        const move = { frames, options, cancel: () => {} };
        page.moves.push(move);
        return move;
    }
    getAnimations() { return []; }
    scrollIntoView() {}
    getBoundingClientRect() { return { top: 100, bottom: 140 }; }
}

const settle = (ms = 5) => new Promise((resolve) => { setTimeout(resolve, ms); });
const copy = (value) => JSON.parse(JSON.stringify(value));

// Opens the page on a session. `server` can be changed at any time; `ping` is the page's own timer.
async function open(which = 8, { isReduced = false, hash = "#token=abc", server = {} } = {}) {
    const body = new Node("body"), ids = new Map(), listeners = {};
    for (const [, tag, attrs] of read("index.html").matchAll(/<(\w+)\s([^>]*)>/g)) {
        const id = /\bid="([\w-]+)"/.exec(attrs)?.[1];
        if (!id)
            continue;
        const node = Object.assign(new Node(tag), { hidden: /\shidden\b/.test(` ${attrs}`) });
        ids.set(id, node);
        (["info", "stage"].includes(id) ? ids.get("main") : body).append(node);
    }
    page = { ids, body, moves: [], calls: [], active: body, ping: null,
        server: { revision: 1, snapshot: session(SESSIONS[which]), refuse: null, answer: null, isDown: false, ...server } };
    const mine = page;
    const answer = (url) => {
        const { snapshot, revision, refuse } = mine.server;
        if (url === "/api/ping")
            return [200, { revision, reason: null, running: true, retrying: false }];
        if (refuse)
            return [refuse, refuse === 409 ? "Your settings or names changed. The session is being read again." : "This session is excluded."];
        const data = url === "/api/overview" ? snapshot.overview : url === "/api/flame" ? snapshot.flame
            : snapshot.traces.find((t) => url === `/api/agents/${t.agent}/trace`);
        return data ? [200, { ...copy(data), revision }] : [404, "Not found"];
    };
    const context = vm.createContext({ URLSearchParams, AbortController, setTimeout, clearTimeout, performance,
        document: { body, getElementById: (id) => ids.get(id), createElement: (tag) => new Node(tag), createElementNS: (_, tag) => new Node(tag),
            get activeElement() { return mine.active && body.contains(mine.active) ? mine.active : body; } },
        location: { hash, pathname: "/", reload() {} }, history: { replaceState() {} }, innerWidth: 1280, innerHeight: 860, scrollTo() {},
        addEventListener: (type, run) => { (listeners[type] ??= []).push(run); },
        matchMedia: () => ({ matches: isReduced }), requestAnimationFrame: () => 1, cancelAnimationFrame() {},
        setInterval: (run) => { mine.ping = run; },
        fetch: async (url, { headers }) => {
            assert.equal(headers.Authorization, "Bearer abc");
            mine.calls.push(url);
            if (mine.server.isDown)
                throw new Error("gone");
            const [status, data] = await mine.server.answer?.(url, answer) ?? answer(url);
            return { status, json: async () => status === 200 ? { success: true, data } : { success: false, error: data } };
        } });
    for (const name of SCRIPTS)
        vm.runInContext(read(name), context, { filename: name });
    await settle();
    const find = (key) => body.all().find((n) => n.dataset.key === key && n.isShown);
    const press = (key) => listeners.keydown.forEach((run) => run({ key }));
    return Object.assign(page, { find, press, text: (id) => ids.get(id).textContent, title: () => ids.get("info").querySelectorAll("h1")[0]?.textContent,
        $: (selector) => body.querySelectorAll(selector).filter((n) => n.isShown),
        click: async (...keys) => {
            listeners.pointerdown.forEach((run) => run({}));
            for (const key of keys) {
                assert.ok(find(key), `nothing to click: ${key}`);
                find(key).click();
                await settle();
            }
        } });
}
const rowsOf = (p) => p.$(".r").map((r) => r.dataset.ref);

// ---- static rules ----

test("the page has nothing the policy would block and never makes HTML from data", () => {
    const html = read("index.html"), code = SCRIPTS.map(read).join("\n");
    assert.ok(!/\sstyle=|\son\w+=|<script(?![^>]*\ssrc=)|<style|https?:/i.test(html));
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|cssText|setAttribute\("style"/.test(code));
    assert.ok(!/@import|url\(/.test(read("style.css")));
});

test("the page loads the shared files first and leaves nothing of the old page behind", () => {
    assert.deepEqual(SCRIPTS, ["chip/flame.js", "chip/words.js", "chip/layout.js", "chip/pattern.js", "api.js", "motion.js", "info.js",
        "chip.js", "timeline.js", "steps.js", "app.js"]);
    assert.deepEqual(fs.readdirSync(PUBLIC).sort(), [...SCRIPTS.filter((s) => !s.includes("/")), "index.html", "style.css"].sort());
    assert.ok(!/improve|inspector|legend"|findings|goal/i.test(read("index.html")));
});

// ---- the four views ----

for (const which of [1, 8, 60]) {
    test(`with ${which} agents every view opens, and every agent is one click away`, async () => {
        const p = await open(which);
        const { agents } = p.server.snapshot.overview;
        assert.equal(p.title(), which === 1 ? "1 agent" : `${which} agents`);
        assert.deepEqual(rowsOf(p), agents.map((a) => a.id));
        assert.equal(p.$(".layer").length, 1);
        for (const { id, name } of [agents[0], agents.at(-1)]) {
            await p.click(`row ${id}`);
            assert.equal(p.title(), name);
            assert.deepEqual(rowsOf(p), ["Tools", "Context", "Files", "Skills", "Errors", "Checks"]);
            for (const part of rowsOf(p)) {
                await p.click(`block ${part}`);
                assert.equal(p.title(), part);
                assert.equal(p.find("back").textContent, `‹ ${name}`);
            }
            await p.click("back", "back");
        }
        await p.click("view flame");
        assert.equal(p.title(), "Flame graph");
        await p.click("view timeline");
        assert.equal(p.title(), "Timeline");
        assert.equal(p.$(".lane").length, agents.length);
        await p.click("view steps");
        assert.equal(p.title(), "Steps of main");
        assert.equal(p.$(".s").length, p.server.snapshot.traces[0].steps.length);
        const said = p.body.all().flatMap((n) => [n.own, n.attrs["aria-label"], n.title]).join("\n");
        assert.ok(!/agent-\d/.test(said), "an id is on the page or in its words for screen readers");
    });
}

test("a shared block opens its members, and Back closes it", async () => {
    const p = await open(60);
    const key = p.$(".hit").map((n) => n.dataset.key).find((k) => k.startsWith("block group:"));
    const label = p.find(key).attrs["aria-label"];
    await p.click(key);
    assert.ok(label.startsWith(p.title()));
    assert.equal(rowsOf(p).length, Number(p.title().split("×")[1]));
    await p.click("back");
    assert.equal(p.title(), "60 agents");
});

test("pointing at a row lights its block, and at a block its row", async () => {
    const p = await open(8);
    const row = p.find("row agent-7"), block = p.find("block agent-7");
    row.onmouseenter();
    assert.ok(block.className.includes("on"));
    row.onmouseleave();
    assert.ok(!block.className.includes("on"));
    block.onmouseenter();
    assert.ok(row.className.includes("on"));
    assert.match(p.$(".under")[0].textContent, /^tester, 24 min/);
});

test("a box in Flame chooses its agent for Steps, and t switches to tokens and back", async () => {
    const p = await open(8);
    await p.click("view flame", "block agent-7/Bash");
    assert.equal(p.title(), "Bash");
    p.press("t");
    await settle();
    assert.equal(p.title(), "tester"); // tokens aren't split by tool
    assert.equal(p.find("measure tokens").attrs["aria-pressed"], "true");
    p.press("Escape");
    await settle();
    assert.equal(p.title(), "Flame graph");
    p.press("t");
    await settle();
    await p.click("block agent-7", "view steps");
    assert.equal(p.title(), "Steps of tester");
});

test("a line in Timeline lists its steps, and a second click closes it", async () => {
    const p = await open(8);
    await p.click("view timeline");
    const bar = p.$(".b").find((n) => n.attrs["aria-label"].startsWith("tester, 8 min of Bash"));
    assert.match(bar.attrs["aria-label"], /3 calls, 1 failed/);
    bar.onmouseenter();
    assert.equal(p.$(".now")[0].textContent, bar.attrs["aria-label"]);
    await p.click(bar.dataset.key);
    assert.deepEqual(rowsOf(p), ["agent-7/4", "agent-7/5", "agent-7/6"]);
    assert.equal(p.$(".b").filter((n) => n.className.includes("off")).length, p.$(".b").length - 1);
    await p.click(bar.dataset.key);
    assert.deepEqual(rowsOf(p), []);
    assert.equal(p.$(".wait").length, 1);
    assert.equal(p.$(".dot").length, 2);
});

test("a step opens in place, one at a time, and leads to Timeline", async () => {
    const p = await open(8);
    await p.click("view steps");
    assert.ok(!p.find("only failed"), "nothing failed, so there is no switch");
    const who = p.find("who");
    who.value = "agent-7";
    who.onchange();
    await settle();
    await p.click("row agent-7/5");
    assert.match(p.$(".open-step")[0].textContent, /^It tried again in step 8, which failed too\./);
    await p.click("row agent-7/8");
    assert.equal(p.$(".open-step").length, 1);
    await p.click("row agent-7/8");
    assert.equal(p.$(".open-step").length, 0);
    await p.click("only failed");
    assert.deepEqual(p.$(".s").map((n) => n.dataset.key), ["row agent-7/5", "row agent-7/8"]);
    await p.click("row agent-7/5", "link See it in Timeline");
    assert.equal(p.$(".b").filter((n) => n.className.includes("open")).length, 1);
    p.press("Escape");
    await settle();
    assert.equal(p.$(".b").filter((n) => n.className.includes("open")).length, 0);
});

test("the i is there only when there is something to say, and Escape closes it first", async () => {
    assert.ok((await open(8)).ids.get("why").hidden);
    const p = await open(60);
    await p.click("row main");
    p.ids.get("why").click();
    assert.match(p.text("notes"), /2 agents are hidden by your settings\./);
    p.press("Escape");
    assert.ok(p.ids.get("notes").hidden);
    assert.equal(p.title(), "main");
});

test("screen readers get the agents under their parents", async () => {
    const p = await open(60);
    const { agents } = p.server.snapshot.overview, child = agents.find((a) => a.depth === 2);
    const parent = agents.find((a) => a.id === child.parentId);
    const item = p.$("li").find((n) => n.children[0].own.startsWith(`${parent.name}, `));
    assert.ok(item.querySelectorAll("li").some((n) => n.children[0].own.startsWith(`${child.name}, `)));
    assert.equal(p.$("li").length, 60);
});

// ---- motion ----

test("only opacity, transform and clip-path move, and never with ease-in", async () => {
    const p = await open(8);
    await p.click("block main", "row Context", "back", "back", "view flame", "block main", "view timeline", "bar main@0", "view steps", "row main/3");
    const names = new Set(p.moves.flatMap((m) => m.frames.flatMap(Object.keys)));
    assert.deepEqual([...names].sort(), ["clipPath", "opacity", "transform"]);
    assert.deepEqual([...new Set(p.moves.map((m) => m.options.easing))].sort(), ["cubic-bezier(.23,1,.32,1)", "cubic-bezier(.77,0,.175,1)"]);
    assert.ok(!/ease-in\b(?!-out)/.test(read("style.css")));
});

test("twelve quick clicks leave one drawing and the right agent", async () => {
    const p = await open(8);
    for (let i = 0; i < 6; i++) {
        p.find(i % 2 ? "block main" : "block agent-7").click();
        p.find("back").click();
    }
    p.find("block agent-7").click();
    const leaving = p.moves.filter((m) => m.onfinish);
    assert.ok(p.$(".layer").length <= 2);
    leaving.forEach((m) => m.onfinish());
    assert.equal(p.$(".layer").length, 1);
    assert.equal(p.title(), "tester");
    await settle();
    assert.equal(p.title(), "tester");
});

test("the first load ends within a second, also with many blocks", async () => {
    const p = await open(60);
    const ends = p.moves.map(({ options }) => options.duration + options.delay);
    assert.ok(p.moves.length > 26);
    assert.ok(Math.max(...ends) <= 1000, String(Math.max(...ends)));
});

test("with the keyboard nothing moves, and the focus stays with what was opened", async () => {
    const p = await open(8);
    p.moves.length = 0;
    p.press("Enter");
    p.find("block agent-7").focus();
    for (const key of ["block agent-7", "back", "view flame", "view timeline", "view steps"]) {
        p.find(key).click();
        await settle();
        if (key === "block agent-7")
            assert.equal(p.active.dataset.key, "block Tools");
    }
    assert.equal(p.moves.length, 0);
});

test("with reduced motion everything is a fade of 150 ms", async () => {
    const p = await open(8, { isReduced: true });
    await p.click("block main", "row Context", "back", "back", "view flame", "view timeline", "view steps");
    assert.ok(p.moves.length > 0);
    for (const { frames, options } of p.moves) {
        assert.ok(frames.every((f) => Object.keys(f).join() === "opacity"));
        assert.equal(options.duration, 150);
    }
});

// ---- one snapshot at a time ----

const grow = (p) => {
    p.server.revision++;
    p.calls.length = 0;
    p.moves.length = 0;
    return p.ping();
};

test("overview and flame of two revisions are never drawn together", async () => {
    let asked = 0;
    const p = await open(8, { server: { answer: (url, answer) => {
        const [status, data] = answer(url);
        return [status, url === "/api/flame" && ++asked < 2 ? { ...data, revision: 0 } : data];
    } } });
    assert.deepEqual(p.calls, ["/api/overview", "/api/flame", "/api/overview", "/api/flame"]);
    assert.equal(p.title(), "8 agents");

    const never = await open(8, { server: { answer: (url, answer) => {
        const [status, data] = answer(url);
        return [status, url === "/api/flame" ? { ...data, revision: 7 } : data];
    } } });
    assert.equal(never.calls.length, 4, "it asks twice and then waits for a ping");
    assert.equal(never.title(), undefined);
});

test("an older trace is asked for again, a newer one starts over", async () => {
    const p = await open(8);
    let olds = 0;
    p.calls.length = 0;
    p.server.answer = (url, answer) => {
        const [status, data] = answer(url);
        return [status, /trace/.test(url) && !olds++ ? { ...data, revision: 0 } : data];
    };
    await p.click("view steps");
    assert.deepEqual(p.calls, ["/api/agents/main/trace", "/api/agents/main/trace"]);
    assert.equal(p.$(".s").length, 36);

    p.server.answer = null;
    p.server.revision = 2; // the session went on, and no ping told so yet
    p.calls.length = 0;
    const who = p.find("who");
    who.value = "agent-7";
    who.onchange();
    await settle();
    assert.deepEqual(p.calls, ["/api/agents/agent-7/trace", "/api/overview", "/api/flame", "/api/agents/agent-7/trace"]);
    assert.equal(p.title(), "Steps of tester");
    assert.equal(p.$(".s").length, 9);
});

test("a late answer for another agent is not drawn", async () => {
    const p = await open(8);
    let release;
    p.server.answer = (url, answer) => /trace/.test(url) ? new Promise((resolve) => { release = () => resolve(answer(url)); }) : answer(url);
    await p.click("view steps", "view agents");
    const block = p.find("block main");
    release();
    await settle();
    assert.equal(p.find("block main"), block, "nobody wants these steps any more, so nothing is drawn again");
    p.server.answer = (url, answer) => url === "/api/agents/main/trace" ? new Promise((resolve) => { release = () => resolve(answer(url)); }) : answer(url);
    await p.click("view steps");
    p.find("view agents").click();
    p.find("row agent-7").click();
    await p.click("view steps");
    release();
    await settle(200);
    assert.equal(p.title(), "Steps of tester");
    assert.equal(p.$(".s").length, 9);
});

test("a rebuild keeps the open step under its new number, without motion", async () => {
    const p = await open(8);
    await p.click("view steps", "row main/11");
    p.find("row main/11").focus();
    // A late row turned up in front: every step moves by one.
    const { overview, flame, traces } = p.server.snapshot;
    traces[0].steps.splice(1, 0, { ...copy(traces[0].steps[0]), type: "notice", start: 1 });
    traces[0].steps.forEach((s, i) => { s.n = i + 1; });
    flame.agents[0].segments.forEach((s) => { s.n = s.n && s.n + 1; });
    overview.agents[0].steps++;
    await grow(p);
    assert.equal(p.$(".s").find((n) => n.attrs["aria-expanded"] === "true").dataset.key, "row main/12");
    assert.equal(p.$(".s").length, 37);
    assert.equal(p.moves.length, 0);
    assert.ok(p.ids.get("tell").hidden);
});

test("what is gone after a rebuild is said once, one level up", async () => {
    const p = await open(8);
    await p.click("row agent-7", "row Tools");
    const { overview, flame, traces } = p.server.snapshot;
    for (const list of [overview.agents, flame.agents, traces])
        list.splice(7, 1);
    await grow(p);
    assert.equal(p.title(), "7 agents");
    assert.equal(p.text("tell"), "What you opened is no longer in the session.");
    assert.equal(p.text("say"), "What you opened is no longer in the session.");
    await p.click("row main");
    assert.ok(p.ids.get("tell").hidden);
});

test("an agent with a new step brightens once, and nothing else moves", async () => {
    const p = await open(8);
    p.server.snapshot.overview.agents[7].steps++;
    await grow(p);
    assert.deepEqual(p.moves.map((m) => m.options.duration), [600]);
    await grow(p);
    assert.equal(p.moves.length, 0);
});

for (const status of [403, 409]) {
    test(`${status} takes everything off the page, and asks again only when the server has something else`, async () => {
        const p = await open(8);
        await p.click("view steps", "row main/11");
        p.server.refuse = status;
        await grow(p);
        const sentence = p.text("say");
        assert.match(sentence, status === 409 ? /being read again/ : /excluded/);
        assert.equal(p.text("main"), sentence);
        for (const kind of [".r", ".s", ".b", ".hit", ".layer", "option", "li"])
            assert.equal(p.body.querySelectorAll(kind).length, 0, kind);
        assert.equal(p.text("status"), "");
        p.calls.length = 0;
        await p.ping();
        assert.deepEqual(p.calls, ["/api/ping"]);
        p.server.refuse = null;
        await grow(p);
        assert.equal(p.title(), "Steps of main");
        assert.equal(p.$(".open-step").length, 0, "the step is forgotten");
    });
}

test("steps the server doesn't have are asked for again with each ping, never in a loop", async () => {
    const p = await open(8);
    p.server.answer = (url, answer) => /trace/.test(url) ? [404, "Not found"] : answer(url);
    p.calls.length = 0;
    await p.click("row agent-7");
    assert.equal(p.title(), "tester");
    assert.deepEqual(p.calls, ["/api/agents/agent-7/trace"]);
    await p.ping();
    assert.deepEqual(p.calls.slice(1), ["/api/ping", "/api/agents/agent-7/trace"]);
    assert.equal(p.title(), "tester");
    p.server.answer = null;
    await p.click("view steps");
    assert.equal(p.$(".s").length, 9);
});

test("a first load that fails says so and goes on", async () => {
    const p = await open(8, { server: { answer: (url, answer) => url === "/api/ping" ? answer(url) : [500, "Internal error"] } });
    assert.equal(p.text("main"), "The session can't be shown right now. Trying again.");
    p.server.answer = null;
    await p.ping();
    assert.equal(p.title(), "8 agents");
});

test("without a connection the page says so, keeps what it has and goes on", async () => {
    const p = await open(8);
    p.server.isDown = true;
    await p.ping();
    assert.match(p.text("tell"), /^Disconnected/);
    assert.equal(p.title(), "8 agents");
    p.server.isDown = false;
    await p.ping();
    assert.ok(p.ids.get("tell").hidden);
});

test("an address without its token, or with a wrong one, says what to open", async () => {
    const p = await open(8, { hash: "" });
    assert.match(p.text("tell"), /^Open the full URL/);
    assert.equal(p.calls.length, 0);
    const wrong = await open(8, { server: { answer: () => [401, "Missing or wrong token"] } });
    assert.match(wrong.text("tell"), /^Open the full URL/);
});
