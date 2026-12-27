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
    get isShown() { return !this.hidden && !this.inert && (!this.parentNode || this.parentNode.isShown); }
    focus() {
        page.active = this;
        this.onfocus?.();
    }
    click() { this.onclick?.(); }
    animate(frames, options) {
        const move = { node: this, frames, options, isCancelled: false, cancel: () => { move.isCancelled = true; } };
        page.moves.push(move);
        return move;
    }
    getAnimations() { return page.moves.filter((m) => !m.isCancelled && this.contains(m.node)); }
    scrollIntoView(options) { page.scrolled.push([this.dataset.key, options.block]); }
    closest(selector) {
        assert.equal(selector, "[inert]"); // the only one the page asks for
        return this.inert ? this : this.parentNode && this.parentNode.closest(selector);
    }
    after(node) {
        const list = this.parentNode.children;
        node.remove();
        node.parentNode = this.parentNode;
        list.splice(list.indexOf(this) + 1, 0, node);
    }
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
    page = { ids, body, moves: [], calls: [], signals: [], scrolled: [], frames: [], stopped: [], active: body, ping: null,
        server: { revision: 1, snapshot: session(SESSIONS[which]), refuse: null, answer: null, isDown: false, ...server } };
    const mine = page;
    const answer = (url) => {
        const { snapshot, revision, refuse } = mine.server;
        const { other, reason = null } = mine.server;
        if (url === "/api/ping") {
            const second = other ? { revision: other.revision, reason: other.reason ?? null, retrying: false } : null;
            return [200, { revision, reason, running: true, retrying: false, other: second }];
        }
        if (url === "/api/other/overview") {
            if (!other)
                return [404, "Not found"];
            return other.refuse ? [other.refuse, "This session is excluded."] : [200, { ...copy(other.overview), revision: other.revision }];
        }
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
        matchMedia: () => ({ matches: isReduced }), requestAnimationFrame: (run) => mine.frames.push(run), cancelAnimationFrame: (n) => { mine.stopped.push(n); },
        setInterval: (run) => { mine.ping = run; },
        fetch: async (url, { headers, signal }) => {
            assert.equal(headers.Authorization, "Bearer abc");
            mine.calls.push(url);
            mine.signals.push(signal);
            if (mine.server.isDown)
                throw new Error("gone");
            const [status, data] = await mine.server.answer?.(url, answer) ?? answer(url);
            return { status, json: async () => status === 200 ? { success: true, data } : { success: false, error: data } };
        } });
    for (const name of SCRIPTS)
        vm.runInContext(read(name), context, { filename: name });
    await settle();
    const find = (key) => body.all().find((n) => n.dataset.key === key && n.isShown);
    const press = (key, extra) => listeners.keydown.forEach((run) => run({ key, ...extra }));
    return Object.assign(page, { find, press, context, fire: (type) => listeners[type].forEach((run) => run({})), text: (id) => ids.get(id).textContent, title: () => ids.get("info").querySelectorAll("h1")[0]?.textContent,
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
    assert.deepEqual(SCRIPTS, ["chip/flame.js", "chip/words.js", "chip/sessions.js", "chip/layout.js", "chip/pattern.js", "api.js",
        "motion.js", "info.js", "chip.js", "timeline.js", "steps.js", "compare.js", "app.js"]);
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

test("a small box in Flame has no words, and says its count and time when pointed at or clicked", async () => {
    const p = await open(60);
    await p.click("view flame");
    const smalls = () => p.$(".hit").filter((n) => /\d+ small/.test(n.attrs["aria-label"]));
    const drawn = p.$(".layer")[0].querySelectorAll("text").map((n) => n.textContent);
    assert.ok(smalls().length, "no small box to try");
    assert.deepStrictEqual(drawn.filter((text) => /small|^\+\d/.test(text)), [], "a count is drawn on the graph");
    const under = () => p.$(".under")[0].textContent;
    for (const key of smalls().map((n) => n.dataset.key)) {
        const block = p.find(key), said = block.attrs["aria-label"], [count] = /\d+ small/.exec(said);
        block.onmouseenter();
        assert.ok(under().startsWith(said), "pointing");
        block.onmouseleave();
        p.press("Tab");
        block.onfocus();
        assert.ok(under().startsWith(said), "keyboard focus");
        await p.click(key);
        assert.equal(p.title(), count);
        assert.match(p.text("info"), /in total/);
        for (let up = 0; up < 9 && p.title() !== "Flame graph"; up++) {
            p.press("Escape");
            await settle();
        }
    }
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

test("passing through Flame keeps the agent that was open, also after Back there", async () => {
    for (const way of [["view flame"], ["view flame", "row all/Bash", "back"], ["view flame", "view timeline"]]) {
        const p = await open(8);
        await p.click("row agent-7", ...way, "view steps");
        assert.equal(p.title(), "Steps of tester", way.join());
    }
    const p = await open(8);
    await p.click("row agent-7", "view flame", "block main", "back", "view steps");
    assert.equal(p.title(), "Steps of main", "the box that was chosen last counts");
});

test("a row without a bar has nothing in its place where the bar goes under the words", async () => {
    const p = await open(60);
    const row = p.$(".share").find((n) => /unknown$/.test(n.textContent)), [, gap, end] = row.children;
    assert.equal(gap.children.length, 0);
    assert.equal(end.textContent, "unknown");
    const narrow = read("style.css").split("@container").slice(1).map((part) => part.slice(0, part.indexOf("\n}")));
    assert.equal(narrow.length, 2);
    assert.ok(narrow.every((rules) => /\.r>span:empty\{display:none\}/.test(rules)));
});

test("a line in Timeline lists its steps, and a second click closes it", async () => {
    const p = await open(8);
    await p.click("view timeline");
    const bar = p.$(".b").find((n) => n.attrs["aria-label"].startsWith("tester, 6 min of Bash"));
    assert.match(bar.attrs["aria-label"], /2 calls, 1 failed/);
    bar.onmouseenter();
    assert.equal(p.$(".now")[0].textContent, bar.attrs["aria-label"]);
    await p.click(bar.dataset.key);
    assert.deepEqual(rowsOf(p), ["agent-7/8", "agent-7/9"]);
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
    assert.equal(p.text("tell"), "");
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
    assert.equal(p.text("tell"), "");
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
    assert.ok(p.ids.get("stage").children.every((n) => n.hidden), "no empty frame and no empty list");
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
    assert.equal(p.text("tell"), "");
});

test("why the session isn't followed is said as long as the server gives a reason", async () => {
    const p = await open(8);
    p.server.answer = (url, answer) => url === "/api/ping"
        ? [200, { revision: 1, reason: "the log can't be read", retrying: true }] : answer(url);
    await p.ping();
    assert.equal(p.text("tell"), "Not following: the log can't be read. Trying again.");
    p.server.answer = null;
    await p.ping();
    assert.equal(p.text("tell"), "");
});

test("an address without its token, or with a wrong one, says what to open", async () => {
    const p = await open(8, { hash: "" });
    assert.match(p.text("tell"), /^Open the full URL/);
    assert.equal(p.calls.length, 0);
    const wrong = await open(8, { server: { answer: () => [401, "Missing or wrong token"] } });
    assert.match(wrong.text("tell"), /^Open the full URL/);
    assert.equal(wrong.text("main"), "");
});

test("a link of an earlier start takes the facts away and says so", async () => {
    const p = await open(8);
    await p.click("view steps", "row main/11");
    p.server.answer = () => [401, "Missing or wrong token"];
    await p.ping();
    assert.match(p.text("tell"), /^Disconnected\. Open the new URL/);
    assert.equal(p.text("main"), "");
    assert.equal(p.text("status"), "");
    assert.equal(p.text("say"), "");
});

test("a rebuild whose steps fail is shown all the same, and an open step is said to be gone", async () => {
    for (const bad of [() => [404, "Not found"], () => [500, "Internal error"], (data) => [200, { ...data, revision: 0 }]]) {
        const p = await open(8);
        await p.click("row agent-7");
        p.server.answer = (url, answer) => /trace/.test(url) ? bad(answer(url)[1]) : answer(url);
        p.server.snapshot.overview.agents.splice(5, 1);
        p.server.snapshot.flame.agents.splice(5, 1);
        await grow(p);
        assert.equal(p.title(), "tester");
        assert.equal(p.text("status"), "not running, 7 agents");
        assert.equal(p.text("tell"), "");
        p.calls.length = 0;
        await p.ping();
        assert.ok(!p.calls.includes("/api/overview"), "the overview is not asked for again");
    }
    const p = await open(8);
    await p.click("view steps", "row main/11");
    p.server.answer = (url, answer) => /trace/.test(url) ? [404, "Not found"] : answer(url);
    await grow(p);
    assert.equal(p.title(), "Steps of main");
    assert.equal(p.$(".open-step").length, 0);
    assert.equal(p.text("tell"), "What you opened is no longer in the session.");
});

test("steps that fail for one ping keep an open step, and the next ping goes on", async () => {
    for (const bad of [() => [500, "Internal error"], (data) => [200, { ...data, revision: 0 }]]) {
        const p = await open(8);
        await p.click("view steps", "row main/11");
        p.server.answer = (url, answer) => /trace/.test(url) ? bad(answer(url)[1]) : answer(url);
        await grow(p);
        assert.equal(p.$(".open-step").length, 1);
        assert.equal(p.text("tell"), "");
        assert.ok(p.calls.filter((url) => /trace/.test(url)).length <= 2, "not asked in a loop");
        p.server.answer = null;
        await p.ping();
        assert.equal(p.$(".s").find((n) => n.attrs["aria-expanded"] === "true").dataset.key, "row main/11");
        assert.equal(p.text("tell"), "");
        p.calls.length = 0;
        await p.ping();
        assert.deepEqual(p.calls, ["/api/ping"], "the newer session is on the page now");
    }
});

test("a step that the new steps don't have is gone", async () => {
    const p = await open(8);
    await p.click("view steps", "row main/36");
    p.server.snapshot.traces[0].steps.pop();
    await grow(p);
    assert.equal(p.$(".open-step").length, 0);
    assert.equal(p.text("tell"), "What you opened is no longer in the session.");
});

test("an answer that was on its way when the facts were taken away brings nothing back", async () => {
    const p = await open(8);
    const waiting = [];
    p.server.answer = (url, answer) => /overview|flame/.test(url) ? new Promise((resolve) => { waiting.push(() => resolve(answer(url))); })
        : /trace/.test(url) ? [403, "This session is excluded."] : answer(url);
    const ping = grow(p);
    await settle();
    assert.equal(waiting.length, 2);
    p.find("row agent-7").click();
    await settle();
    assert.equal(p.text("main"), "This session is excluded.");
    waiting.forEach((release) => release());
    await ping;
    await settle();
    assert.equal(p.text("main"), "This session is excluded.");
});

test("steps that were on their way when the facts were taken away bring nothing back either", async () => {
    const p = await open(8);
    await p.click("row agent-7", "view steps");
    await settle(330); // the zoom has ended
    let release;
    p.server.answer = (url, answer) => /agent-7.trace/.test(url) ? new Promise((resolve) => { release = () => resolve(answer(url)); })
        : /trace/.test(url) ? [403, "This session is excluded."] : answer(url);
    const ping = grow(p);
    await settle();
    const who = p.find("who");
    who.value = "main";
    who.onchange();
    await settle();
    p.calls.length = 0;
    release();
    await ping;
    await settle();
    assert.deepEqual(p.calls, []);
    assert.equal(p.text("main"), "This session is excluded.");
});

test("a new question stops the older one, and its late answer doesn't count", async () => {
    const p = await open(8);
    const waiting = [];
    p.server.answer = (url, answer) => url === "/api/agents/main/trace" ? new Promise((resolve) => { waiting.push(() => resolve(answer(url))); }) : answer(url);
    p.calls.length = p.signals.length = 0;
    await p.click("view steps", "view agents");
    assert.ok(!p.signals[0].aborted);
    await p.click("row agent-7", "back", "view steps");
    assert.deepEqual(p.calls.map((url) => url.split("/")[3]), ["main", "agent-7", "main"]);
    assert.ok(p.signals[0].aborted);
    await settle(200); // the page shows what it has: numbers and times
    assert.equal(p.$(".turn").length, 0);
    waiting[0]();
    await settle();
    assert.equal(p.$(".turn").length, 0);
    waiting[1]();
    await settle();
    assert.equal(p.$(".turn").length, 7);
});

// ---- moves, answers and clicks that cross ----

test("the zoom into an agent is still there when its steps arrive, also after a rebuild", async () => {
    const p = await open(8);
    for (let i = 0; i < 2; i++) {
        p.moves.length = 0;
        await p.click("block agent-7");
        const layer = p.$(".layer")[0], zoom = p.moves.find((m) => m.node === layer);
        assert.match(zoom.frames[0].transform, /^translate/);
        assert.ok(!zoom.isCancelled);
        assert.equal(p.calls.at(-1), "/api/agents/agent-7/trace");
        assert.equal(p.moves.filter((m) => m.onfinish).length, 1, "the old drawing is still on its way out");
        await p.click("back");
        await grow(p);
    }
});

test("a rebuild waits for the end of a zoom", async () => {
    const p = await open(8);
    await p.click("block agent-7");
    const layer = p.$(".layer")[0];
    const ping = grow(p);
    await settle(50);
    assert.equal(p.$(".layer")[0], layer);
    await ping;
    assert.notEqual(p.$(".layer")[0], layer);
});

test("a zoom that starts while a rebuild is on its way isn't cut off either", async () => {
    for (const [held, isOpen] of [[/overview/, false], [/overview/, true], [/agent-7.trace/, true]]) {
        const p = await open(8);
        if (isOpen)
            await p.click("row agent-7");
        let release;
        p.server.answer = (url, answer) => held.test(url) ? new Promise((resolve) => { release = () => resolve(answer(url)); }) : answer(url);
        const ping = grow(p);
        await settle(330); // the first zoom has ended
        p.server.answer = null;
        await p.click(p.find("back") ? "back" : "block agent-7");
        const layer = p.$(".layer")[0];
        release();
        await settle(50);
        assert.equal(p.$(".layer")[0], layer);
        await ping;
        assert.notEqual(p.$(".layer")[0], layer);
        assert.equal(p.text("tell"), "");
    }
});

test("a rebuild that waits for a zoom brings nothing back when the facts are taken away meanwhile", async () => {
    const p = await open(8);
    let release;
    p.server.answer = (url, answer) => /overview/.test(url) ? new Promise((resolve) => { release = () => resolve(answer(url)); }) : answer(url);
    const ping = grow(p);
    await settle();
    p.server.answer = null;
    await p.click("block agent-7");
    release();
    await settle();
    p.server.refuse = 403;
    await p.click("row Context");
    assert.equal(p.text("main"), "This session is excluded.");
    await ping;
    assert.equal(p.text("main"), "This session is excluded.");
});

test("steps that arrive late still fill the part that shows them", async () => {
    const p = await open(8);
    let release;
    p.server.answer = (url, answer) => /trace/.test(url) ? new Promise((resolve) => { release = () => resolve(answer(url)); }) : answer(url);
    await p.click("row agent-7");
    p.find("row Tools").click();
    await settle(200);
    assert.ok(!p.find("row Bash"), "no step to open yet");
    release();
    await settle();
    assert.ok(p.find("row Bash"));
});

test("a drawing that leaves can't be clicked, and gives its focus to the new one", async () => {
    const p = await open(8);
    p.find("block agent-7").focus();
    await p.click("block agent-7");
    const [old, fresh] = p.body.querySelectorAll(".layer");
    assert.equal(old.inert, true);
    assert.ok(!fresh.inert);
    assert.ok(fresh.contains(p.active));
    assert.equal(p.active.dataset.key, "block Tools");
});

test("a click during a zoom stops it", async () => {
    const p = await open(8);
    p.find("block agent-7").click();
    const zoom = p.moves.find((m) => m.node === p.$(".layer")[0]);
    p.find("back").click();
    assert.ok(zoom.isCancelled);
    assert.equal(p.title(), "8 agents");
});

test("Back to a long list brings the row that was left into view, a rebuild doesn't", async () => {
    const p = await open(60);
    const { id } = p.server.snapshot.overview.agents[50];
    p.press("Enter");
    p.find(`row ${id}`).focus();
    p.find(`row ${id}`).click();
    await settle();
    p.press("Escape");
    await settle();
    assert.equal(p.active.dataset.key, `row ${id}`);
    assert.deepEqual(p.scrolled.at(-1), [`row ${id}`, "nearest"]);
    p.scrolled.length = 0;
    p.$(".rows")[0].scrollTop = 900;
    await grow(p);
    assert.equal(p.active.dataset.key, `row ${id}`);
    assert.deepEqual(p.scrolled, []);
    assert.equal(p.$(".rows")[0].scrollTop, 900, "the list stays where it was");
});

test("a tap never scrolls the page to the row it leaves the focus on", async () => {
    const p = await open(8);
    p.find("row agent-7").focus();
    await p.click("row agent-7", "back");
    assert.equal(p.active.dataset.key, "row agent-7");
    assert.deepEqual(p.scrolled, []);
});

test("paging by keyboard goes on in one direction and never turns round by itself", async () => {
    const p = await open(60);
    await p.click("view flame");
    p.press("Enter");
    const seen = [];
    p.$(".note").find((n) => n.textContent.startsWith("Next")).focus();
    for (let i = 0; i < 6 && /Next/.test(p.active.textContent); i++) {
        p.active.click();
        await settle();
        seen.push(rowsOf(p)[0]);
    }
    assert.ok(seen.length > 0 && new Set(seen).size === seen.length, seen.join());
    assert.match(p.active.dataset.key, /^row /, "at the end the focus goes to the rows");
});

test("after a key press only what the key did stays still", async () => {
    const p = await open(8);
    p.press("Shift");
    p.server.snapshot.overview.agents[7].steps++;
    await grow(p);
    assert.deepEqual(p.moves.map((m) => m.options.duration), [600]);
});

// ---- keys, Play and size ----

test("arrow keys go round the blocks, and the block in focus is named", async () => {
    const p = await open(8);
    p.press("Tab");
    const arrow = (key) => p.active.onkeydown({ key, preventDefault() {} });
    p.find("block main").focus();
    arrow("ArrowRight");
    assert.equal(p.active.dataset.key, "block agent-1");
    assert.equal(p.$(".under")[0].children[0].textContent, "Explore 1, 8 min");
    arrow("ArrowUp");
    arrow("ArrowLeft");
    assert.equal(p.active.dataset.key, "block agent-7");
});

test("Timeline is one stop for Tab, and the arrow keys go along and to the next agent", async () => {
    const p = await open(8);
    await p.click("view timeline");
    const stops = () => p.$(".b").filter((n) => n.tabIndex === 0).map((n) => n.dataset.key);
    const arrow = (key) => p.active.onkeydown({ key, preventDefault() {} });
    assert.deepEqual(stops(), ["bar main@0"]);
    p.press("Tab");
    p.find("bar main@0").focus();
    arrow("ArrowRight");
    assert.match(p.active.attrs["aria-label"], /^main, 5 min of Bash/);
    assert.equal(p.$(".now")[0].textContent, p.active.attrs["aria-label"]);
    arrow("ArrowDown");
    assert.match(p.active.attrs["aria-label"], /^Explore 1, /);
    assert.deepEqual(stops(), [p.active.dataset.key]);
    arrow("ArrowUp");
    assert.match(p.active.attrs["aria-label"], /^main, /);
});

// Runs Play to the end in frames of 50 ms. Returns the places where its line stood.
function playOut(p) {
    const begun = p.context.performance.now(), places = new Set();
    for (let at = 0; at < 10000 && p.frames.length; at += 50) {
        p.frames.splice(0).forEach((run) => run(begun + at));
        if (!p.body.querySelector(".head").hidden)
            places.add(p.body.querySelector(".head").style.transform);
    }
    return places;
}

test("Play sweeps, also when a key started it, and with reduced motion it goes in steps", async () => {
    const p = await open(8);
    await p.click("view timeline");
    p.press("Enter");
    p.find("play").click();
    assert.equal(p.find("play").textContent, "Stop");
    assert.ok(playOut(p).size > 100);
    assert.equal(p.find("play").textContent, "Play");

    const calm = await open(8, { isReduced: true });
    await calm.click("view timeline", "play");
    const places = playOut(calm).size;
    assert.ok(places > 10 && places <= 21, String(places));
});

test("Play ends when its view goes", async () => {
    const p = await open(8);
    await p.click("view timeline", "play");
    const { length } = p.stopped;
    await p.click("view agents");
    assert.equal(p.stopped.length, length + 1);
});

test("Timeline and Steps are drawn again when the window has another width, and only then", async () => {
    const p = await open(8);
    await p.click("view timeline");
    const bar = p.find("bar main@0"), wide = bar.style.width;
    p.fire("resize");
    await settle(150);
    assert.equal(p.find("bar main@0"), bar);
    p.context.innerWidth = 600;
    p.ids.get("stage").clientWidth = 560;
    p.fire("resize");
    await settle(150);
    assert.ok(parseFloat(p.find("bar main@0").style.width) < parseFloat(wide));
});

test("opening a step changes only its row and the one that was open", async () => {
    const p = await open(8);
    await p.click("view steps", "row main/11");
    const rows = p.$(".s");
    await p.click("row main/12");
    assert.deepEqual(p.$(".s"), rows);
    assert.deepEqual(p.$(".s").filter((n) => n.attrs["aria-expanded"] === "true").map((n) => n.dataset.key), ["row main/12"]);
    assert.equal(p.$(".open-step").length, 1);
    const list = rows[0].parentNode.children;
    assert.equal(list[list.indexOf(p.find("row main/12")) + 1], p.$(".open-step")[0]);
    assert.equal(p.$("rect").filter((n) => n.attrs.height === "4").length, 1, "one thick piece in the line");
    await p.click("row main/12");
    assert.equal(p.$(".open-step").length, 0);
    assert.equal(p.$("rect").filter((n) => n.attrs.height === "4").length, 0);
});

test("scrolling to a focused thing leaves room for the header, two rows on a narrow screen, and the foot", () => {
    const css = read("style.css");
    const [wide, narrow] = css.split("@media(max-width:820px)");
    const [, top, bottom] = /\nhtml\{scroll-padding:(\d+)px 0 (\d+)px\}/.exec(wide) || [];
    assert.ok(Number(top) > 58 && Number(bottom) >= 74, `${top} ${bottom}`);
    const two = /html\{scroll-padding:(\d+)px 0 (\d+)px\}/.exec(narrow);
    assert.ok(two && Number(two[1]) > Number(top) && Number(two[2]) > Number(bottom), "the header and the foot wrap");
    assert.ok(!/scroll-margin/.test(css), "a margin would be added to the padding");
});

test("a row with only API errors has the same red words as one with failed calls", async () => {
    const snapshot = session(SESSIONS[8]);
    const api = { n: 1, tool: null, start: 1000 };
    snapshot.overview.agents[1].errors = [api];
    snapshot.overview.agents[2].errors = [api, { n: 2, tool: "Read", start: 2000 }];
    const p = await open(8, { server: { snapshot } });
    const red = (id) => p.find(`row ${id}`).querySelectorAll("span.bad").map((n) => n.textContent);
    assert.deepEqual([red("agent-1"), red("agent-2")], [["1 API error"], ["1 API error, 1 failed"]]);
});

test("a long name in a list is shortened before its number, which stays", async () => {
    const snapshot = session(SESSIONS[8]);
    snapshot.overview.agents[1].name = "general-purpose 1";
    const p = await open(8, { server: { snapshot } });
    const name = p.find("row agent-1").querySelectorAll("span.c")[0];
    assert.equal(name.textContent, "general-purpose 1");
    assert.deepEqual(name.children.map((n) => [n.className, n.textContent]), [["stem", "general-purpose"], ["digits", " 1"]]);
    const css = read("style.css");
    assert.match(css, /\.c\.numbered \.stem\{[^}]*max-width:calc\(100% - 4ch\)[^}]*text-overflow:ellipsis/);
    assert.match(css, /\.c \.digits\{[^}]*white-space:pre/);
});

// ---- files that more than one agent edited ----

const sharedOf = (p) => p.context.metamorphWords.sharedEdits(p.server.snapshot.overview);
const LINK = "2 files edited by more than one agent";
const linkTo = (p) => p.$(".note").find((n) => n.textContent === LINK);
const openFiles = async (p) => {
    linkTo(p).click();
    await settle();
};

test("All agents leads to the shared files and to each one, and Back and Escape go up again", async () => {
    const p = await open(8);
    await openFiles(p);
    assert.equal(p.title(), "Files edited by more than one agent");
    const [first] = sharedOf(p);
    assert.deepEqual(rowsOf(p), sharedOf(p).map((s) => `file ${s.file}`));
    await p.click(`row file ${first.file}`);
    assert.equal(p.title(), `file ${first.file}`);
    assert.deepEqual(rowsOf(p), first.by.map((b) => b.agent));
    const row = p.find(`row ${first.by[0].agent}`), block = p.find(`block ${first.by[0].agent}`);
    row.onmouseenter();
    assert.ok(block.className.includes("on"));
    block.onmouseenter();
    assert.ok(row.className.includes("on"));
    row.focus();
    p.press("Escape");
    await settle();
    assert.equal(p.title(), "Files edited by more than one agent");
    assert.equal(p.context.document.activeElement.dataset.key, `row file ${first.file}`, "the focus is on the file that was open");
    await p.click("back");
    assert.equal(p.title(), "8 agents");
});

test("from a file page the blocks lead where they lead on the start page", async () => {
    const p = await open(60);
    const group = p.$(".hit").map((n) => n.dataset.key).find((k) => k.startsWith("block group:"));
    await p.click(group);
    const [title, rows] = [p.title(), rowsOf(p)];
    await p.click("back");
    await openFiles(p);
    await p.click(`row file ${sharedOf(p)[0].file}`, group);
    assert.equal(p.title(), title);
    assert.deepEqual(rowsOf(p), rows);
    await p.click("back");
    assert.equal(p.title(), "60 agents");
});

test("a part that only looks like a file page shows All agents", async () => {
    const p = await open(8);
    const blocks = p.$(".hit").map((n) => n.dataset.key);
    for (const part of ["files/", "files/0", "files/x", "files/12/agent-1"]) {
        p.context.tracePage.go({ part });
        await settle();
        assert.equal(p.title(), "8 agents", part);
        assert.deepEqual(p.$(".hit").map((n) => n.dataset.key), blocks, part);
    }
});

test("a file page survives a rebuild, and gives way when its file is no longer shared", async () => {
    const p = await open(8);
    await openFiles(p);
    const [first] = sharedOf(p);
    await p.click(`row file ${first.file}`);
    const rebuild = async (edit) => {
        const snapshot = copy(p.server.snapshot);
        edit(snapshot.overview.agents);
        Object.assign(p.server, { snapshot, revision: p.server.revision + 1 });
        await p.ping();
        await settle();
    };
    await rebuild(() => {});
    assert.equal(p.title(), `file ${first.file}`);
    assert.equal(p.text("tell"), "");
    const unshare = (agents, file) => agents.forEach((a) => a.files?.filter((f) => f.file === file).forEach((f) => { f.edited = 0; }));
    await rebuild((agents) => unshare(agents, first.file));
    assert.equal(p.title(), "Files edited by more than one agent");
    assert.equal(p.text("tell"), "What you opened is no longer in the session.");
    await rebuild((agents) => agents.forEach((a) => a.files?.forEach((f) => { f.edited = 0; })));
    assert.equal(p.title(), "8 agents");
});

test("Back and Escape from the shared files put the focus back on their link", async () => {
    const p = await open(8);
    for (const up of [() => p.find("back").click(), () => p.press("Escape")]) {
        linkTo(p).focus();
        await openFiles(p);
        p.$(".r")[0].focus();
        up();
        await settle();
        assert.equal(p.context.document.activeElement, linkTo(p));
    }
});

test("the narrow table hides its corner cell from the eye only, so every row keeps three cells", async () => {
    assert.match(read("style.css"), /\.cmp thead td\{[^}]*clip-path:inset\(50%\)/);
    assert.ok(!/\.cmp thead td\{[^}]*display:none/.test(read("style.css")));
    const p = await compare();
    assert.equal(p.$("table")[0].querySelectorAll("td")[0].attrs.role, "cell");
});

test("that the second session is being read is announced, and so is its table", async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const p = await compare({ answer: async (url) => {
        if (url === "/api/other/overview")
            await gate;
    } });
    assert.equal(p.text("say"), "Two sessions. The second session is being read.");
    release();
    await settle();
    assert.equal(p.text("say"), "Two sessions. The same facts for both, side by side.");
});

test("a second session that keeps failing is not said to be read for ever", async () => {
    const p = await compare({ answer: (url) => url === "/api/other/overview" ? [500, "Internal error"] : undefined });
    const sentence = "The second session can't be shown right now. Trying again.";
    assert.equal(p.text("info"), `Two sessions${sentence}`);
    assert.equal(p.text("say"), `Two sessions. ${sentence}`);
    const asked = otherCalls(p);
    await beat(p);
    assert.equal(otherCalls(p), asked + 1, "asked again with each ping");
    p.server.answer = null;
    await beat(p);
    assert.equal(p.$("table").length, 1);
});

test("a second session refused as unauthorized clears the whole page", async () => {
    const p = await compare();
    Object.assign(p.server.other, { revision: 2, refuse: 401 });
    await beat(p);
    assert.equal(p.$("table").length, 0);
    assert.equal(p.title(), undefined);
    assert.equal(p.$(".note").length, 0);
});

test("a ping does not cut short the steps an earlier ping asked for", async () => {
    const p = await open(8);
    const release = [];
    p.server.answer = async (url, answer) => {
        if (!url.endsWith("/trace"))
            return undefined;
        await new Promise((resolve) => { release[release.length] = resolve; });
        return answer(url);
    };
    p.find("view steps").click();
    await settle(200);
    await beat(p);
    await beat(p);
    assert.equal(release.length, 2, "the click's request and one of the pings");
    release[1]();
    await settle();
    assert.ok(p.$(".s").length > 0);
});

// ---- two sessions ----

const second = (over = {}) => ({ revision: 1, overview: session(SESSIONS[60]).overview, ...over });
const beat = async (p) => {
    p.ping();
    await settle();
};
// Opened, pinged once so that the second session is known, and on Compare.
async function compare(server = {}) {
    const p = await open(8, { server: { other: second(), ...server } });
    await beat(p);
    await p.click("view compare");
    return p;
}
const everything = (p) => p.body.all().flatMap((n) => [n.own, n.attrs["aria-label"], n.title]).join("\n");
const expected = (p) => p.context.metamorphSessions.compareOf(p.server.snapshot.overview, p.server.other.overview);
const otherCalls = (p) => p.calls.filter((url) => url === "/api/other/overview").length;

test("without a second session there is no Compare and nothing more is asked", async () => {
    const p = await open(8);
    await beat(p);
    assert.ok(!p.find("view compare"));
    assert.equal(otherCalls(p), 0);
    assert.ok(!p.ids.get("nav").className.includes("five"));
});

test("Compare is a real table of both sessions, with its notes under it", async () => {
    const p = await compare();
    const data = expected(p), [table] = p.$("table");
    assert.equal(p.title(), "Two sessions");
    assert.ok(p.ids.get("nav").className.includes("five"));
    const heads = table.querySelectorAll("th").filter((n) => n.attrs.scope === "col").map((n) => n.textContent);
    assert.deepEqual(heads, data.heads);
    const rows = table.querySelectorAll("tr").map((tr) => tr.children.map((c) => c.textContent));
    for (const { label, rows: of } of data.groups) {
        assert.ok(rows.some((r) => r.length === 1 && r[0] === label), label);
        for (const row of of)
            assert.ok(rows.some((r) => r.join("|") === [row.label, ...row.values].join("|")), row.label);
    }
    assert.equal(table.querySelectorAll("th").filter((n) => n.attrs.scope === "row").length, data.groups.flatMap((g) => g.rows).length);
    assert.equal(table.querySelectorAll("td.bad").length, data.groups.flatMap((g) => g.rows).flatMap((r) => r.bad).filter(Boolean).length);
    for (const note of data.notes)
        assert.ok(p.text("stage").includes(note), note);
    assert.equal(p.$(".layer").length, 0);
    await beat(p);
    assert.equal(otherCalls(p), 1, "the same revision is asked once");
    await p.click("view agents");
    assert.equal(p.$("table").length, 0);
});

test("until the second session is there, Compare says that it is being read and shows no unknown values", async () => {
    const p = await open(8, { server: { other: second() } });
    let release;
    p.server.answer = (url, answer) => url === "/api/other/overview" ? new Promise((resolve) => { release = () => resolve(answer(url)); }) : answer(url);
    await beat(p);
    await p.click("view compare");
    assert.equal(p.text("info"), "Two sessionsThe second session is being read.");
    assert.deepEqual([p.$("table").length, p.text("stage").includes("unknown")], [0, false]);
    release();
    await settle();
    assert.equal(p.$("table").length, 1);
    assert.ok(p.text("info").includes("side by side"));
});

test("a newer second session is asked for again, and its reason and notices are said under the table", async () => {
    const p = await compare();
    const overview = { ...second().overview, notices: ["A made-up notice."] };
    p.server.other = second({ revision: 2, overview });
    await beat(p);
    assert.equal(otherCalls(p), 2);
    assert.ok(p.text("stage").includes("Session 2: A made-up notice."));
    p.server.other.reason = "the log can't be read";
    await beat(p);
    assert.equal(otherCalls(p), 2);
    assert.ok(p.text("stage").includes("Session 2: Not following: the log can't be read. Trying again."));
    p.server.reason = "the log can't be read";
    await beat(p);
    assert.ok(p.text("stage").includes("Session 1: Not following"));
});

test("a refused second session leaves nothing of it, only its sentence, and the other views stay", async () => {
    const p = await compare();
    const [, head] = expected(p).heads;
    Object.assign(p.server.other, { revision: 2, refuse: 403 });
    await beat(p);
    assert.equal(p.$("table").length, 0);
    assert.equal(p.text("info"), "This session is excluded.");
    assert.equal(p.text("say"), "This session is excluded.");
    assert.ok(!everything(p).includes(head) && !everything(p).includes("Two sessions"));
    assert.equal(p.text("stage").includes("Session 2"), false);
    assert.equal(p.$(".note").length, 0);
    await beat(p);
    assert.equal(otherCalls(p), 2, "not asked again for the refused revision");
    await p.click("view agents");
    assert.equal(p.title(), "8 agents");
    await p.click("view compare");
    assert.equal(p.text("info"), "This session is excluded.");
    Object.assign(p.server.other, { revision: 3, refuse: null });
    await beat(p);
    assert.equal(p.$("table").length, 1);
    assert.equal(p.text("say"), "Two sessions. The same facts for both, side by side.");
});

test("a refused first session clears the second too, and it is asked for again afterwards", async () => {
    const p = await compare();
    const [, head] = expected(p).heads;
    Object.assign(p.server, { revision: 2, refuse: 409 });
    await beat(p);
    assert.equal(p.$("table").length, 0);
    assert.ok(!everything(p).includes(head));
    assert.equal(otherCalls(p), 1, "not asked while the first is refused");
    Object.assign(p.server, { revision: 3, refuse: null });
    await beat(p);
    await beat(p);
    assert.equal(otherCalls(p), 2);
    assert.equal(p.$("table").length, 1);
});

test("an answer of the second session from before a refusal is cancelled and thrown away", async () => {
    const p = await compare();
    let release, signal;
    p.server.answer = async (url, answer) => {
        if (url !== "/api/other/overview" || release)
            return undefined;
        signal = p.signals.at(-1);
        const early = answer(url);
        await new Promise((resolve) => { release = resolve; });
        return early;
    };
    const noticed = (text) => ({ ...second().overview, notices: [text] });
    Object.assign(p.server.other, { revision: 2, overview: noticed("Old made-up notice.") });
    await beat(p);
    Object.assign(p.server, { revision: 2, refuse: 403 });
    await beat(p);
    assert.ok(signal.aborted);
    release();
    await settle();
    // The same revision of the second session, with other facts: a stale answer that was kept would never give way.
    p.server.other.overview = noticed("New made-up notice.");
    Object.assign(p.server, { revision: 3, refuse: null });
    await beat(p);
    await beat(p);
    assert.ok(p.text("stage").includes("New made-up notice."));
    assert.ok(!everything(p).includes("Old made-up notice."));
});

test("the end of a cancelled request doesn't pass for the end of the one after it", async () => {
    const p = await compare();
    const release = [];
    p.server.answer = async (url, answer) => {
        if (url !== "/api/other/overview")
            return undefined;
        await new Promise((resolve) => { release[release.length] = resolve; });
        return answer(url);
    };
    p.server.other.revision = 2;
    await beat(p);
    Object.assign(p.server, { revision: 2, refuse: 403 });
    await beat(p);
    Object.assign(p.server, { revision: 3, refuse: null });
    await beat(p);
    await beat(p);
    assert.equal(release.length, 2, "one cancelled, one still on its way");
    release[0]();
    await settle();
    const asked = otherCalls(p);
    await beat(p);
    assert.equal(otherCalls(p), asked);
});

test("a stuck request of the first session doesn't delay clearing the second", async () => {
    const p = await compare();
    p.server.answer = (url) => url === "/api/overview" ? new Promise(() => {}) : undefined;
    p.server.revision = 2;
    await beat(p);
    Object.assign(p.server.other, { revision: 2, refuse: 403 });
    await beat(p);
    assert.equal(p.text("info"), "This session is excluded.");
    assert.equal(p.$("table").length, 0);
});

test("when the second session goes away, Compare gives way to Agents", async () => {
    const p = await compare();
    p.server.other = null;
    await beat(p);
    assert.equal(p.title(), "8 agents");
    assert.ok(!p.find("view compare"));
    assert.equal(p.$("table").length, 0);
});

test("the nav with five items is tighter on small screens, and the table stacks its labels", () => {
    const css = read("style.css");
    assert.match(css, /@media\(max-width:380px\)\{[^@]*nav\.five\{[^}]*font-size:13px/);
    assert.match(css, /@media\(max-width:480px\)\{[^@]*\.cmp th\[scope=row\]\{grid-column:1\/-1/);
});

// ---- small faults ----

const contrast = (color, alpha = 1) => {
    const [r, g, b] = color.match(/\w\w/g).map((hex) => Math.round(parseInt(hex, 16) * alpha) / 255)
        .map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) / 0.05;
};

test("faint text and the words of dimmed blocks have a contrast of 4.5 to 1", async () => {
    assert.ok(contrast(/--faint:#(\w{6})/.exec(read("style.css"))[1]) >= 4.5);
    const p = await open(8);
    await p.click("row agent-7", "block Tools");
    const [art] = p.$(".layer")[0].children;
    const dimmed = art.children.flatMap((g) => g.children).filter((g) => g.children[0]?.tag === "text" && g.attrs.opacity !== "1");
    assert.ok(dimmed.length, "no dimmed words to look at");
    for (const group of dimmed) {
        for (const text of group.children)
            assert.ok(contrast(text.attrs.fill.length === 4 ? "ffffff" : text.attrs.fill.slice(1), Number(group.attrs.opacity)) >= 4.5);
    }
});

test("focus on a block shows in high-contrast mode, and a name is one piece of text when copied", () => {
    const css = read("style.css");
    assert.match(css, /@media\(forced-colors:active\)\{[^@]*\.hit:focus-visible[^{]*\{outline:2px solid/);
    for (const [rule] of css.matchAll(/[^{}]*\.numbered\{[^}]*\}/g))
        assert.ok(!/display:(flex|grid)/.test(rule), rule);
});

test("the line above the page is there before its first words, so they are announced", async () => {
    assert.ok(!/id="tell"[^>]*\shidden/.test(read("index.html")));
    const p = await open(8);
    assert.ok(!p.ids.get("tell").hidden);
});

test("t acts only in Flame, never while typing or with a modifier", async () => {
    const p = await open(8);
    await p.click("view flame");
    const isTime = () => p.find("measure time").attrs["aria-pressed"] === "true";
    for (const extra of [{ target: { tagName: "INPUT" } }, { target: { tagName: "TEXTAREA" } }, { target: { isContentEditable: true } },
        { shiftKey: true }, { ctrlKey: true }]) {
        p.press("t", extra);
        await settle();
        assert.ok(isTime(), JSON.stringify(extra));
    }
    p.press("t");
    await settle();
    assert.ok(!isTime());
});

test("a step opened from a file page is scrolled to, also when its steps arrive late", async () => {
    const p = await open(8);
    const measure = Node.prototype.getBoundingClientRect;
    Node.prototype.getBoundingClientRect = () => ({ top: 2000, bottom: 2040 });
    try {
        await openFiles(p);
        const [{ file, by: [first] }] = sharedOf(p);
        await p.click(`row file ${file}`);
        p.server.answer = async (url) => {
            if (url.endsWith("/trace"))
                await settle(250);
        };
        p.find(`row ${first.agent}`).click();
        await settle(400);
        assert.deepEqual(p.scrolled.at(-1), [`row ${first.agent}/${first.first}`, "center"]);
        const count = p.scrolled.length;
        p.server.revision = 2;
        await beat(p);
        assert.equal(p.scrolled.length, count, "a later rebuild doesn't scroll again");
    }
    finally {
        Node.prototype.getBoundingClientRect = measure;
    }
});
