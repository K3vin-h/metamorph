"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { answerOf, BASE } = require("../dist/chip/scene.js");

const load = (file) => {
    const made = require(file);
    return { ...made.snapshot, policy: "p", ticking: false,
        names: { agents: new Set(made.names.agents), skills: new Set(made.names.skills) } };
};
const demo = load("../dist/chip/demo.json");
const one = load("./fixtures/flame-1.json");
const many = load("./fixtures/flame-60.json");
const SIZE = { columns: 60, rows: 16 };
const at = (snapshot, state, size = SIZE) => answerOf(snapshot, { ...BASE, ...state }, size);
const mine = (snapshot, id) => snapshot.traces.find((t) => t.agent === id);
const joined = (line) => line.map((s) => s.text).join("");

test("all agents: five rows and the link below a chip of every agent, and the next six by `down`", () => {
    const answer = at(demo, {});
    assert.strictEqual(answer.title, "8 agents");
    assert.deepStrictEqual(answer.rows.map((r) => r.key), [...demo.overview.agents.slice(0, 5).map((a) => a.id), "files"]);
    assert.deepStrictEqual(answer.more, { at: 0, shown: 5, total: 8 });
    assert.strictEqual(answer.up, null);
    const next = at(demo, answer.down);
    assert.deepStrictEqual(next.rows.map((r) => r.key), demo.overview.agents.slice(5).map((a) => a.id));
    assert.strictEqual(next.down, null);
    assert.strictEqual(next.up.at, 0);
    assert.strictEqual(answer.chip.blocks.length, 8);
    assert.deepStrictEqual(answer.chip.blocks[0].go, { ...BASE, agent: "main" });
    assert.strictEqual(answer.lines, null);
});

test("every one of 60 agents is reached through the rows", () => {
    let answer = at(many, {});
    const seen = [];
    for (;;) {
        assert.ok(answer.rows.length <= 6);
        seen.splice(seen.length, 0, ...answer.rows.filter((r) => r.key !== "files").map((r) => r.go.agent));
        if (!answer.down) break;
        answer = at(many, answer.down);
    }
    assert.deepStrictEqual(seen, many.overview.agents.map((a) => a.id));
});

test("a shared block opens to its own agents, and Back returns", () => {
    const small = { columns: 36, rows: 10 };
    const shared = at(many, {}, small).chip.blocks.find((b) => b.go.part);
    const open = at(many, shared.go, small);
    assert.strictEqual(open.gone, "");
    assert.strictEqual(open.title, shared.label);
    assert.deepStrictEqual(open.back, BASE);
    assert.ok(open.chip.blocks.length > 1);
});

test("one agent: six parts as blocks and rows, and a part lights its block", () => {
    const answer = at(demo, { agent: "main" });
    assert.deepStrictEqual(answer.rows.map((r) => r.key), ["Tools", "Context", "Files", "Skills", "Errors", "Checks"]);
    assert.deepStrictEqual(answer.chip.blocks.map((b) => b.key), answer.rows.map((r) => r.key));
    const tools = at(demo, answer.rows[0].go);
    assert.strictEqual(tools.title, "Tools");
    assert.strictEqual(tools.chip.selected, "Tools");
    assert.ok(tools.chip.words.some((w) => w.tone === "dim"));
});

test("Context has a line of its growth", () => {
    const answer = at(demo, { agent: "main", part: "Context" });
    assert.match(answer.lines[0][0].text, /[▁▂▃▄▅▆▇█]/);
});

test("Flame: rows with bars are the graph, without a chip, and tokens count tokens", () => {
    const answer = at(demo, { view: "flame" });
    assert.strictEqual(answer.chip, null);
    assert.ok(answer.rows.length <= 8 && answer.rows.every((r) => r.bar !== undefined));
    const box = at(demo, answer.rows[0].go);
    assert.strictEqual(box.title, answer.rows[0].label);
    assert.deepStrictEqual(box.back, { ...BASE, view: "flame" });
    assert.strictEqual(at(demo, { view: "flame", measure: "tokens" }).nums[0].label, "new tokens");
});

test("one agent's list past eight goes on in its Steps", () => {
    const lists = [];
    for (const [snapshot, state] of [[demo, { view: "flame", part: "main/Bash" }], [demo, { view: "flame", part: "main/model" }],
        [one, { view: "flame", part: "main/model" }]]) {
        let last = at(snapshot, state);
        if (!/more in Steps\./.test(last.note)) continue;
        while (last.down && last.down.view === "flame") last = at(snapshot, last.down);
        lists.push(last.down.view);
    }
    assert.ok(lists.length > 0, "a sample holds a list past eight");
    assert.deepStrictEqual([...new Set(lists)], ["steps"]);
});

test("Timeline: a line for each shown agent, at most eight, then the axis", () => {
    const answer = at(many, { view: "timeline" });
    assert.strictEqual(answer.rows.length, 8);
    const text = answer.lines.map(joined);
    assert.ok(text[0].startsWith("main"));
    assert.ok(text.every((l) => l.length <= SIZE.columns));
    assert.match(text.slice(0, 8).join(""), /[─━]/);
    assert.match(text[8], /start/);
    assert.ok(joined(at(many, answer.down).lines[0]).trim().startsWith(many.overview.agents[8].name));
});

test("Timeline: an agent lists its bars, and a bar lists its steps", () => {
    const agent = at(demo, at(demo, { view: "timeline" }).rows[0].go);
    assert.ok(agent.rows[0].key.startsWith("main@"));
    const bar = at(demo, agent.rows[0].go);
    assert.match(bar.sub, /^At the same time: /);
    assert.strictEqual(bar.rows[0].go.view, "steps");
    assert.deepStrictEqual(bar.back, { ...BASE, view: "timeline", agent: "main" });
});

test("Steps: eight at a time, and an open step shows its sentences and links", () => {
    const steps = mine(demo, "main").steps;
    const answer = at(demo, { view: "steps" });
    assert.strictEqual(answer.rows.length, 8);
    assert.strictEqual(answer.more.total, steps.length);
    const last = steps[steps.length - 1].n;
    const open = at(demo, { view: "steps", step: last });
    const row = open.rows.find((r) => r.key === `main/${last}`);
    assert.ok(row.detail.length > 0, "the open step has sentences");
    assert.strictEqual(row.go.step, 0);
    assert.ok(open.rows.length <= 8);
    assert.deepStrictEqual(open.back, { ...open.state, step: 0 });
    const started = steps.find((s) => s.type === "subagent" && s.agent && s.agent !== "hidden");
    const links = at(demo, { view: "steps", step: started.n }).rows.filter((r) => r.key.startsWith("link "));
    assert.ok(links.some((r) => r.go.agent === started.agent));
    assert.ok(at(demo, answer.down).rows.some((r) => r.head === "Turn 2"), "turns are named");
});

test("what is not there is said to be gone", () => {
    for (const state of [{ agent: "agent-99" }, { view: "flame", part: "agent-99/Bash" },
        { view: "steps", step: 9999 }, { view: "timeline", part: "main@9999" }, { part: "group:agent-99" }]) {
        const answer = at(demo, state);
        assert.strictEqual(answer.gone, "What you opened is no longer in the session.", JSON.stringify(state));
        assert.strictEqual(answer.state.step, 0);
        assert.strictEqual(answer.state.part, "");
    }
    assert.strictEqual(at(demo, {}).gone, "");
});

test("the smallest room the program takes still gives an answer", () => {
    for (const state of [{}, { agent: "main" }])
        assert.ok(at(many, state, { columns: 8, rows: 8 }).rows.length);
});

test("a timeline in a very narrow room still draws", () => {
    for (let columns = 1; columns <= 12; columns++)
        for (const state of [{ view: "timeline" }, { view: "timeline", agent: "main" }])
            assert.ok(at(many, state, { columns, rows: 0 }).lines.length, `${columns}`);
});

test("an opened group stays open in a room without a chip", () => {
    const size = { columns: 36, rows: 10 };
    const shared = at(many, {}, size).chip.blocks.find((b) => b.go.part);
    for (const smaller of [{ columns: 30, rows: 10 }, { columns: 30, rows: 0 }, { columns: 120, rows: 60 }]) {
        const open = at(many, shared.go, smaller);
        assert.strictEqual(open.gone, "", JSON.stringify(smaller));
        assert.strictEqual(open.title, shared.label);
    }
});

test("Steps says whether something failed, for the All / Failed switch", () => {
    assert.strictEqual(at(demo, { view: "steps" }).hasFailed, false);
    assert.strictEqual(at(demo, { view: "steps", agent: "agent-7" }).hasFailed, true);
});

test("the switch stays while only failed steps are asked for, so that it can be turned back", () => {
    assert.strictEqual(at(demo, { view: "steps", only: "failed" }).hasFailed, true);
});

test("a box chosen in Flame chooses its agent, so that Steps opens that agent's", () => {
    for (const [part, agent] of [["agent-7", "agent-7"], ["agent-7/model", "agent-7"], ["main/Bash", "main"], ["all/Bash", null], ["", null]])
        assert.strictEqual(at(demo, { view: "flame", part, agent: "agent-1" }).state.agent, agent, part);
});

// The snapshot a moment ago: the same, with one step less for this agent.
const earlier = (snapshot, id) => ({ ...snapshot.overview,
    agents: snapshot.overview.agents.map((a) => a.id === id ? { ...a, steps: a.steps - 1 } : a) });
const running = { ...demo, overview: { ...demo.overview, session: { ...demo.overview.session, running: true } } };
const lit = (answer) => answer.chip.places.filter((b) => b.isLit).map((b) => b.key);

test("an agent of a running session with a new step has its block lit", () => {
    const before = earlier(running, "agent-7");
    assert.deepStrictEqual(lit(answerOf(running, BASE, SIZE, before)), ["agent-7"]);
    assert.strictEqual(answerOf(running, BASE, SIZE, before).chip.isLit, true);
    assert.strictEqual(answerOf(running, BASE, SIZE).chip.isLit, false);
    assert.ok(answerOf(running, BASE, SIZE, before).chip.words.every((w) => w.tone === "name" || w.tone === "value"));
    assert.deepStrictEqual(lit(answerOf(running, BASE, SIZE, running.overview)), []);
    assert.deepStrictEqual(lit(answerOf(running, BASE, SIZE)), []);
    assert.deepStrictEqual(lit(answerOf(demo, BASE, SIZE, earlier(demo, "agent-7"))), [], "not running");
});

// Every agent of the demo with `each` replies back to back, and how often a property of theirs was read.
function counting(each, agents) {
    const snapshot = { ...structuredClone({ ...demo, names: null }), names: demo.names };
    const count = { reads: 0 };
    const watch = (object, key) => {
        const value = object[key];
        Object.defineProperty(object, key, { enumerable: true, get: () => (count.reads++, value) });
    };
    snapshot.flame.agents.slice(0, agents).forEach((a) => {
        a.segments = Array.from({ length: each }, (_, i) => ({ doing: "model", tool: null, start: i * 1000, ms: 1000, own: 1000,
            n: i + 1, failed: false, end: "known" }));
        a.segments.forEach((s) => watch(s, "n"));
    });
    snapshot.flame.agents = snapshot.flame.agents.slice(0, agents);
    snapshot.overview.agents.forEach((a) => watch(a, "id"));
    return { snapshot, count };
}

test("a shared box of thousands of rows is built once: names are looked up, not searched for", () => {
    const { snapshot, count } = counting(400, 8);
    const answer = at(snapshot, { view: "flame", part: "all/model", at: 8 });
    assert.strictEqual(answer.more.total, 3200);
    assert.ok(count.reads < 3200 * 40, `${count.reads} reads`);
});

test("a timeline bar of thousands of steps reads each step a few times, not once per step", () => {
    const { snapshot, count } = counting(2000, 2);
    const line = at(snapshot, { view: "timeline", agent: "main" });
    count.reads = 0;
    at(snapshot, { view: "timeline", agent: "main", part: line.rows[0].key });
    assert.ok(count.reads < 2000 * 20, `${count.reads} reads`);
});

test("the rows of a shared box are the pages of words.js, one after another", () => {
    const words = require("../dist/chip/words.js");
    assert.strictEqual(words.PAGE, 8);
    const state = { view: "flame", part: "all/model", at: 0 };
    const whole = at(many, state);
    const data = { flame: many.flame, overview: many.overview, trace: null,
        box: require("../dist/chip/flame.js").totalsOf(many.flame, many.overview, "time") };
    const paged = [];
    for (let from = 0; from < whole.more.total; from += words.PAGE)
        paged.splice(paged.length, 0, ...words.detailsOf(data, { ...BASE, ...state, at: from }).rows);
    const seen = [];
    for (let answer = whole; answer; answer = answer.down && at(many, answer.down))
        seen.splice(seen.length, 0, ...answer.rows.map((r) => ({ ...r, detail: undefined })));
    assert.deepStrictEqual(seen, paged.map((r) => ({ ...r, detail: undefined })));
});

test("a long name keeps its trailing number wherever it is cut", () => {
    const snapshot = { ...demo, overview: { ...demo.overview,
        agents: demo.overview.agents.map((a, i) => i ? { ...a, name: `general-purpose ${i}` } : a) } };
    const size = { columns: 40, rows: 40 };
    const lines = at(snapshot, { view: "timeline" }, size).lines.map(joined);
    assert.match(lines[1], /^ *gener\w*-?\w*\.\. 1 /);
    const { screenOf } = require("../dist/chip/flameCells.js");
    const answer = at(snapshot, {}, { columns: 30, rows: 0 });
    answer.head = "";
    const screen = screenOf(answer, { columns: 30, rows: 60 }).map((row) => row.map((c) => c.ch ?? c[0]).join("")).join("\n");
    assert.match(screen, /gene[\w-]*\.\. 1 /);
});

test("a row's number is written as its key, and nothing of the row is lost to it", () => {
    const { screenOf, chipSize } = require("../dist/chip/flameCells.js");
    for (const columns of [30, 36, 40])
        for (const view of ["agents", "flame", "steps", "timeline"]) {
            const size = chipSize(columns, 60, view);
            const answer = at(demo, { view, agent: view === "steps" ? "main" : null }, { ...size, rows: 0 });
            const lines = screenOf(answer, { columns, rows: 60, cursor: 0 })
                .map((row) => row.map((c) => c.ch ?? c[0]).join("").trimEnd());
            const keyed = lines.filter((l) => /^[ >]\d\) /.test(l));
            assert.strictEqual(keyed.length, answer.rows.length, `${view} ${columns}: ${lines.join("\n")}`);
            if (view === "timeline")
                for (const [i, line] of answer.lines.entries()) {
                    const text = line.map((s) => s.text).join("").trimEnd();
                    assert.ok(lines.some((l) => l.slice(4) === text), `${columns} line ${i}: ${text}`);
                }
            else
                for (const [i, row] of answer.rows.entries())
                    assert.ok(keyed[i].endsWith(row.end) || keyed[i].endsWith(".."), `${view} ${columns}: ${keyed[i]} / ${row.end}`);
        }
});

// ---- files edited by more than one agent ----

const LINK = "2 files edited by more than one agent";
const unshared = (snapshot) => ({ ...snapshot, overview: { ...snapshot.overview,
    agents: snapshot.overview.agents.map((a) => ({ ...a, files: a.files && [] })) } });

test("shared files: a link row under the first page of All agents, which holds one row less", () => {
    const answer = at(demo, {});
    assert.deepStrictEqual(answer.rows.map((r) => r.key), [...demo.overview.agents.slice(0, 5).map((a) => a.id), "files"]);
    assert.deepStrictEqual(answer.rows[5], { key: "files", label: LINK, text: "", end: "", bar: null, tone: "plain",
        go: { ...BASE, part: "files" }, detail: [] });
    assert.deepStrictEqual(answer.more, { at: 0, shown: 5, total: 8 });
    const next = at(demo, answer.down);
    assert.deepStrictEqual(next.rows.map((r) => r.key), demo.overview.agents.slice(5).map((a) => a.id));
    assert.strictEqual(next.up.at, 0);
    assert.strictEqual(at(many, at(many, at(many, {}).down).down).up.at, 5);
});

test("shared files: none, so no link and six rows", () => {
    const answer = at(unshared(demo), {});
    assert.deepStrictEqual(answer.rows.map((r) => r.key), demo.overview.agents.slice(0, 6).map((a) => a.id));
    assert.deepStrictEqual(at(unshared(demo), { part: "files" }).state, BASE);
});

test("shared files: the two pages are drawn with the chip of all agents, and Back leads up", () => {
    const list = at(demo, at(demo, {}).rows[5].go);
    assert.strictEqual(list.gone, "");
    assert.strictEqual(list.title, "Files edited by more than one agent");
    assert.deepStrictEqual(list.rows.map((r) => r.label), ["file 12", "file 13"]);
    assert.deepStrictEqual(list.back, BASE);
    assert.deepStrictEqual(list.chip.blocks, at(demo, {}).chip.blocks);
    const file = at(demo, list.rows[0].go);
    assert.strictEqual(file.title, "file 12");
    assert.deepStrictEqual(file.rows.map((r) => r.key), ["main", "agent-6", "agent-7"]);
    assert.deepStrictEqual(file.back, { ...BASE, part: "files" });
    assert.strictEqual(file.rows[0].go.view, "steps");
    assert.deepStrictEqual(file.chip.blocks, list.chip.blocks);
});

test("shared files: a list longer than a page pages", () => {
    const rows = (files) => files.map((file) => ({ file, read: 0, edited: 1, first: 1, label: null }));
    const files = rows([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const long = { ...demo, overview: { ...demo.overview,
        agents: demo.overview.agents.map((a, i) => ({ ...a, files: i < 2 ? files : [] })) } };
    const first = at(long, { part: "files" });
    assert.deepStrictEqual(first.more, { at: 0, shown: 6, total: 9 });
    assert.strictEqual(at(long, first.down).rows.length, 3);
});

test("shared files: from a file page a block leads where it leads from the start page", () => {
    const small = { columns: 36, rows: 10 };
    const start = at(many, {}, small).chip.blocks;
    assert.ok(start.some((b) => b.go.part));
    assert.deepStrictEqual(at(many, { part: "files/11" }, small).chip.blocks, start);
});

test("shared files: malformed parts and files that are not shared", () => {
    for (const part of ["files/", "files/0", "files/x", "files/12/agent-1"]) {
        const answer = at(demo, { part });
        assert.strictEqual(answer.state.part, "", part);
        assert.strictEqual(answer.title, "8 agents", part);
    }
    const stale = at(demo, { part: "files/99" });
    assert.deepStrictEqual([stale.state.part, stale.gone !== ""], ["files", true]);
});
