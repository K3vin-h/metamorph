"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const { mkTemp, rmTemp } = require("./_setup.js");
const f = require("./_traceFixture.js");
const { buildTrace } = require("../dist/trace/trace.js");
const { followTrace } = require("../dist/trace/live.js");
const { startServer } = require("../dist/trace/server.js");
const { FactsError, REASONS } = require("../dist/trace/factsCheck.js");

const append = (file, ...rows) => fs.appendFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));

// A followed log in a temp folder, with a clock the test moves. took: how long each build seems to last.
async function following(run, { build, took = 0, clock } = {}) {
    const root = mkTemp("mm-live-");
    try {
        const file = f.writeSession(root, [f.prompt("one")]);
        let at = Date.now();
        const count = { builds: 0 };
        const logged = [];
        clock?.((ms) => { at += ms; });
        const live = await followTrace(file, async () => {
            count.builds += 1;
            at += took;
            return build ? build(count.builds, file) : buildTrace(file, { denyGlobs: [], claudeRoot: root });
        }, { now: () => at, wall: () => at, log: (line) => logged.push(line) });
        const wait = (ms) => { at += ms; };
        // A poll after the pause, and the rebuild it may start.
        const later = async (ms = 60000) => {
            wait(ms);
            live.poll();
            await live.idle();
            return live.poll();
        };
        await run({ live, file, wait, count, later, logged });
    }
    finally {
        rmTemp(root);
    }
}

test("a grown log gives a new trace and version; an unchanged one is not read again", () =>
    following(async ({ live, file, count, later }) => {
        assert.deepEqual([live.version(), live.trace().steps.length], [1, 1]);
        await later();
        assert.equal(count.builds, 1);
        append(file, f.prompt("two"), f.assistant([f.text("three")]));
        assert.equal((await later()).version, 2);
        assert.deepEqual(live.trace().steps.map((s) => s.title), ["one", "two", "three"]);
        await later();
        assert.equal(count.builds, 2);
    }));

test("polls wait for the pause: five times a slow build", () =>
    following(async ({ file, count, later }) => {
        append(file, f.prompt("two"));
        await later(4900);
        assert.equal(count.builds, 1);
        await later(200);
        assert.equal(count.builds, 2);
    }, { took: 1000 }));

test("polls wait for the pause: at least 2 seconds", () =>
    following(async ({ file, count, later }) => {
        append(file, f.prompt("two"));
        await later(1900);
        assert.equal(count.builds, 1);
        await later(200);
        assert.equal(count.builds, 2);
    }));

test("polls during a rebuild start no second one", () => {
    let finish;
    return following(async ({ live, file, wait, count }) => {
        append(file, f.prompt("two"));
        wait(60000);
        live.poll();
        live.poll();
        wait(60000);
        assert.equal(live.poll().version, 1);
        assert.equal(count.builds, 2);
        const done = live.idle();
        finish({});
        await done;
        assert.equal(live.version(), 2);
    }, { build: (n) => n === 1 ? {} : new Promise((resolve) => { finish = resolve; }) });
});

test("a row added during a rebuild is found by the next poll", () =>
    following(async ({ file, later }) => {
        append(file, f.prompt("two"));
        assert.equal((await later()).version, 2);
        assert.equal((await later()).version, 3);
    }, { build: async (n, file) => {
        if (n === 2)
            append(file, f.prompt("three"));
        return {};
    } }));

test("a failed rebuild keeps the last trace and is not repeated before the pause", () =>
    following(async ({ live, file, count, later }) => {
        const before = live.trace();
        append(file, f.prompt("two"));
        const state = await later();
        assert.deepEqual([state.version, state.reason], [1, "the log or the settings can't be read"]);
        assert.equal(live.trace(), before);
        await later(1000);
        assert.equal(count.builds, 2);
    }, { build: async (n) => {
        if (n > 1)
            throw new Error("/secret/path");
        return {};
    } }));

test("a missing log keeps the last trace, and is followed again once it is back", () =>
    following(async ({ live, file, later }) => {
        fs.renameSync(file, `${file}.away`);
        const state = await later();
        assert.deepEqual([state.reason, state.retrying], ["the log can't be read", true]);
        assert.equal(live.trace().steps.length, 1);
        fs.renameSync(`${file}.away`, file);
        const back = await later();
        assert.deepEqual([back.reason, back.version], [null, 2]);
    }));

test("after a failure the rebuild runs again, log unchanged, with a pause that grows to a minute", () => {
    let broken = false;
    return following(async ({ file, count, later, logged }) => {
        broken = true;
        append(file, f.prompt("two"));
        await later();
        for (const [i, pause] of [2000, 4000, 8000, 16000, 32000, 60000, 60000].entries()) {
            await later(pause - 100);
            assert.equal(count.builds, 2 + i, `early at ${pause}`);
            await later(200);
            assert.equal(count.builds, 3 + i, `late at ${pause}`);
        }
        assert.deepEqual(logged, ["trace: a refresh failed (EBUSY); the last version is still shown"]);
        broken = false;
        const state = await later();
        assert.deepEqual([state.reason, state.version, state.retrying], [null, 2, false]);
        broken = true;
        append(file, f.prompt("three"));
        await later();
        assert.equal(logged.length, 2, "once for each streak");
    }, { build: async () => {
        if (broken)
            throw Object.assign(new Error("/secret/path"), { code: "EBUSY" });
        return {};
    } });
});

test("an error without a code is logged by its class, and settings turned off are named", () => {
    let fail = null;
    return following(async ({ file, later, logged }) => {
        fail = new SyntaxError("secret log text");
        append(file, f.prompt("two"));
        await later();
        fail = null;
        await later();
        fail = Object.assign(new Error("/secret/config"), { code: "READING_OFF" });
        append(file, f.prompt("three"));
        assert.equal((await later()).reason, "reading transcripts is turned off in the settings");
        assert.deepEqual(logged, ["SyntaxError", "READING_OFF"]
            .map((what) => `trace: a refresh failed (${what}); the last version is still shown`));
    }, { build: async () => {
        if (fail)
            throw fail;
        return {};
    } });
});

test("one slow build is still followed; two in a row are not", () => {
    let slow;
    const took = [5000, 10, 5000, 5000];
    return following(async ({ file, count, later }) => {
        for (let n = 2; n <= 4; n++) {
            append(file, f.prompt(`row ${n}`));
            const state = await later();
            assert.equal(count.builds, n);
            assert.equal(state.reason, n < 4 ? null : "this log is too large to follow");
            assert.equal(state.retrying, false);
        }
        append(file, f.prompt("more"));
        await later();
        assert.equal(count.builds, 4);
    }, { build: async (n) => {
        slow(took[n - 1]);
        return {};
    }, clock: (wait) => { slow = wait; } });
});

test("builds are timed by a clock that a change of the system time does not move", async () => {
    const root = mkTemp("mm-live-");
    const [date, perf] = [Date.now, performance];
    try {
        const file = f.writeSession(root, [f.prompt("one")]);
        let [jumped, waited] = [0, 0];
        Date.now = () => date() + jumped;
        // The whole object: Node 18 does not let its now() be replaced.
        globalThis.performance = { now: () => perf.now() + waited };
        const live = await followTrace(file, async () => {
            jumped += 3600000; // The system time jumps during each build.
            return {};
        });
        append(file, f.prompt("two"));
        waited += 2100;
        live.poll();
        await live.idle();
        const state = live.poll();
        assert.deepEqual([state.version, state.reason], [2, null]);
    }
    finally {
        [Date.now, globalThis.performance] = [date, perf];
        rmTemp(root);
    }
});

test("running: the log changed in the last 5 minutes", () =>
    following(async ({ live, wait }) => {
        assert.equal(live.poll().running, true);
        wait(5 * 60 * 1000 + 5000);
        assert.equal(live.poll().running, false);
    }));

test("a deny rule added later withholds an earlier step", async () => {
    const root = mkTemp("mm-live-");
    try {
        const file = f.writeSession(root, [f.assistant([f.toolUse("a", "Bash", { command: "cat notes.txt" })])]);
        let privacy = { denyGlobs: [], claudeRoot: root };
        let at = Date.now();
        const live = await followTrace(file, () => buildTrace(file, privacy), { now: () => at, wall: () => at });
        assert.match(live.trace().steps[0].title, /notes\.txt/);
        privacy = { denyGlobs: ["**/notes.txt"], claudeRoot: root };
        append(file, f.toolResult("a", "private"));
        at += 60000;
        live.poll();
        await live.idle();
        assert.doesNotMatch(live.trace().steps[0].title, /notes\.txt/);
        assert.equal(live.trace().step(0).result.withheld, true);
    }
    finally {
        rmTemp(root);
    }
});

test("over HTTP: a ping without the token starts nothing; with it, the new version is served", () =>
    following(async ({ live, file, wait, count }) => {
        const server = await startServer(live, { port: 0 });
        const get = async (url, token = server.token) => {
            const res = await fetch(`http://127.0.0.1:${server.port}${url}`, { headers: { Authorization: `Bearer ${token}` } });
            return { status: res.status, ...await res.json() };
        };
        try {
            append(file, f.prompt("two"));
            wait(60000);
            assert.equal((await get("/api/ping", "wrong")).status, 401);
            assert.equal(count.builds, 1);
            assert.equal((await get("/api/ping")).data.version, 1);
            await live.idle();
            assert.equal((await get("/api/ping")).data.version, 2);
            const { data } = await get("/api/trace");
            assert.deepEqual([data.version, data.steps.length], [2, 2]);
        }
        finally {
            await server.close();
        }
    }));

test("a watched file that grows, and a watched log going quiet, each rebuild once", async () => {
    const root = mkTemp("mm-live-");
    try {
        const file = f.writeSession(root, [f.prompt("one")]);
        const other = f.writeSession(root, [f.prompt("two")], { id: "other" });
        let at = Date.now();
        let builds = 0;
        const live = await followTrace(file, async () => ++builds,
            { now: () => at, wall: () => at, watch: () => [other, `${other}.missing`] });
        const later = async (ms) => {
            at += ms;
            live.poll();
            await live.idle();
        };
        await later(3000);
        assert.equal(builds, 1);
        append(other, f.prompt("three"));
        await later(3000);
        assert.equal(builds, 2);
        await later(10 * 60000);
        await later(3000);
        assert.equal(builds, 3);
    }
    finally {
        rmTemp(root);
    }
});

test("the main log going quiet rebuilds once, so that nothing in it stays running", () =>
    following(async ({ count, later }) => {
        await later(10 * 60000);
        await later();
        assert.equal(count.builds, 2);
    }));

test("a changed refusal replaces the first one, also when nothing is held any more", () =>
    (async () => {
        const facts = { overview: { version: 1 }, steps: { version: 1 } };
        let reason = null;
        await following(async ({ live, file, later }) => {
            reason = "settings";
            append(file, f.prompt("two"));
            const first = await later();
            assert.equal(live.refusal(), REASONS.settings);
            reason = "excluded";
            const second = await later();
            assert.equal(live.refusal(), REASONS.excluded);
            assert.equal(second.version, first.version + 1);
            assert.equal((await later()).version, second.version);
        }, { build: () => {
            if (reason)
                throw new FactsError(reason);
            return facts;
        } });
    })());

test("a session that may no longer be shown loses its held facts, and the data routes say why", () =>
    (async () => {
        const facts = { overview: { version: 1 }, steps: { version: 1 } };
        for (const reason of ["excluded", "blocked", "settings", "too-large", "failed"]) {
            let refuse = false;
            const closes = ["excluded", "blocked", "settings"].includes(reason);
            await following(async ({ live, file, later }) => {
                const server = await startServer(live, { port: 0, facts: true });
                const get = async (route) => {
                    const res = await fetch(`http://127.0.0.1:${server.port}${route}`,
                        { headers: { Authorization: `Bearer ${server.token}` } });
                    return [res.status, await res.json()];
                };
                try {
                    refuse = true;
                    append(file, f.prompt("two"));
                    const state = await later();
                    assert.deepEqual([state.version, live.trace()], closes ? [2, null] : [1, facts], reason);
                    assert.equal((await later()).version, state.version, "dropped once");
                    assert.equal((await get("/api/ping"))[0], 200);
                    if (closes) {
                        for (const route of ["/api/overview", "/api/trace"])
                            assert.deepEqual(await get(route), [403, { success: false, error: REASONS[reason] }]);
                    }
                    refuse = false;
                    assert.equal((await later()).version, state.version + 1);
                    assert.equal(live.trace(), facts);
                }
                finally {
                    await server.close();
                }
            }, { build: () => {
                if (refuse)
                    throw new FactsError(reason);
                return facts;
            } });
        }
    })());
