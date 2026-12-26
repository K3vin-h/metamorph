"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { mkTemp, rmTemp } = require("./_setup.js");
const f = require("./_traceFixture.js");
const { followTrace } = require("../dist/trace/live.js");
const { FactsError, REASONS } = require("../dist/trace/factsCheck.js");

const CHANGED = "Your settings or names changed. The session is being read again.";
const append = (file, ...rows) => fs.appendFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));

// A followed log in a temp folder, with a clock the test moves. took: how long each build seems to last.
// world.said: what stillAllowed() answers. world.made: what build() was given.
async function following(run, { build, took = 0, clock, watch, snapshot } = {}) {
    const root = mkTemp("mm-live-");
    try {
        const file = f.writeSession(root, [f.prompt("one")]);
        let at = Date.now();
        const world = { said: () => "same", made: [] };
        const count = { builds: 0 };
        const logged = [];
        clock?.((ms) => { at += ms; });
        const live = await followTrace(file, async (given) => {
            count.builds += 1;
            world.made.push(given);
            at += took;
            const own = await build?.(count.builds, file, given);
            return own ?? { revision: given.revision, n: count.builds, ...snapshot };
        }, { now: () => at, wall: () => at, log: (line) => logged.push(line), stillAllowed: (s) => world.said(s),
            ...watch && { watch: () => watch(root) } });
        const wait = (ms) => { at += ms; };
        // A poll after the pause, and the rebuild it may start.
        const later = async (ms = 60000) => {
            wait(ms);
            live.poll();
            await live.idle();
            return live.poll();
        };
        await run({ live, file, root, wait, count, later, logged, world });
    }
    finally {
        rmTemp(root);
    }
}

test("a grown log gives a new snapshot and revision; an unchanged one is not read again", () =>
    following(async ({ live, file, count, later, world }) => {
        assert.deepEqual([live.revision(), live.snapshot().n, live.check()], [1, 1, null]);
        await later();
        assert.equal(count.builds, 1);
        append(file, f.prompt("two"));
        assert.equal((await later()).revision, 2);
        assert.deepEqual([live.snapshot().n, live.snapshot().revision], [2, 2]);
        await later();
        assert.equal(count.builds, 2);
        assert.deepEqual(world.made.map((g) => g.revision), [1, 2]);
        assert.deepEqual(world.made[0].numbers, world.made[1].numbers, "kept while nothing is dropped");
    }));

test("a first build that finds the session changed is followed by a second; any other failure ends it", async () => {
    const build = (reason) => (n) => {
        if (n === 1)
            throw new FactsError(reason);
    };
    await following(async ({ live, count, later }) => {
        assert.deepEqual([live.snapshot(), live.check()], [null, { status: 409, error: CHANGED }]);
        await later(2000);
        assert.deepEqual([count.builds, live.snapshot().n, live.check()], [2, 2, null]);
    }, { build: build("changed") });
    await assert.rejects(following(() => {}, { build: build("excluded") }), { reason: "excluded" });
});

test("numbers are kept from a result that is used, and not from one that is thrown away", async () => {
    const given = [];
    // As buildSnapshot does: each build numbers one more file in the maps it is given.
    const build = (n, file, { numbers }) => {
        given.push([...numbers.files.values()]);
        numbers.files.set(`file${n}`, numbers.files.size + 1);
    };
    await following(async ({ file, later, world }) => {
        world.said = (snapshot) => snapshot.n === 2 ? "changed" : "same";
        append(file, f.prompt("two"));
        await later(); // thrown away, the first is still held
        await later();
        append(file, f.prompt("three"));
        await later();
        assert.deepEqual(given, [[], [1], [1], [1, 2]]);
    }, { build });
});

test("polls wait for the pause: five times a slow build, and at least 2 seconds", async () => {
    for (const [took, pause] of [[1000, 5000], [0, 2000]]) {
        await following(async ({ file, count, later }) => {
            append(file, f.prompt("two"));
            await later(pause - 100);
            assert.equal(count.builds, 1);
            await later(200);
            assert.equal(count.builds, 2);
        }, { took });
    }
});

test("polls during a rebuild start no second one", () => {
    let finish;
    return following(async ({ live, file, wait, count }) => {
        append(file, f.prompt("two"));
        wait(60000);
        live.poll();
        live.poll();
        wait(60000);
        assert.equal(live.poll().revision, 1);
        assert.equal(count.builds, 2);
        const done = live.idle();
        finish({});
        await done;
        assert.equal(live.revision(), 2);
    }, { build: (n) => n === 1 ? undefined : new Promise((resolve) => { finish = resolve; }) });
});

test("a row added during a rebuild is found by the next poll", () =>
    following(async ({ file, later }) => {
        append(file, f.prompt("two"));
        assert.equal((await later()).revision, 2);
        assert.equal((await later()).revision, 3);
    }, { build: (n, file) => {
        if (n === 2)
            append(file, f.prompt("three"));
    } }));

test("a file watched for the first time and written during that build is read again", async () => {
    const root = mkTemp("mm-live-");
    try {
        const file = f.writeSession(root, [f.prompt("one")]);
        const other = path.join(root, "names");
        let at = Date.now();
        let builds = 0;
        const live = await followTrace(file, async () => {
            if (++builds === 1)
                fs.writeFileSync(other, "x");
            return { watch: [other] };
        }, { now: () => at, wall: () => at, stillAllowed: () => "same" });
        for (let i = 0; i < 2; i++) {
            at += 3000;
            live.poll();
            await live.idle();
        }
        assert.equal(builds, 2);
    }
    finally {
        rmTemp(root);
    }
});

test("a failed rebuild keeps the last snapshot and is not repeated before the pause", () =>
    following(async ({ live, file, count, later }) => {
        const before = live.snapshot();
        append(file, f.prompt("two"));
        const state = await later();
        assert.deepEqual([state.revision, state.reason], [1, "the log or the settings can't be read"]);
        assert.equal(live.snapshot(), before);
        await later(1000);
        assert.equal(count.builds, 2);
    }, { build: (n) => {
        if (n > 1)
            throw new Error("/secret/path");
    } }));

test("a log that can't be looked at, while the check still says same, keeps the last snapshot until it is back", () =>
    following(async ({ live, file, later }) => {
        fs.renameSync(file, `${file}.away`);
        const state = await later();
        assert.deepEqual([state.reason, state.retrying], ["the log can't be read", true]);
        assert.equal(live.snapshot().n, 1);
        fs.renameSync(`${file}.away`, file);
        const back = await later();
        assert.deepEqual([back.reason, back.revision], [null, 2]);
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
        assert.deepEqual([state.reason, state.revision, state.retrying], [null, 2, false]);
        broken = true;
        append(file, f.prompt("three"));
        await later();
        assert.equal(logged.length, 2, "once for each streak");
    }, { build: () => {
        if (broken)
            throw Object.assign(new Error("/secret/path"), { code: "EBUSY" });
    } });
});

test("slow builds never end the following: each is waited for five times as long as it took", () => {
    let slow;
    return following(async ({ file, count, later, logged }) => {
        for (let n = 2; n <= 5; n++) {
            append(file, f.prompt(`row ${n}`));
            await later(24900);
            assert.equal(count.builds, n - 1);
            const state = await later(200);
            assert.equal(count.builds, n);
            assert.deepEqual([state.reason, state.retrying], [null, false]);
        }
        assert.deepEqual(logged, []);
    }, { build: () => { slow(5000); }, clock: (wait) => { slow = wait; } });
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
        }, { stillAllowed: () => "same" });
        append(file, f.prompt("two"));
        waited += 2100;
        live.poll();
        await live.idle();
        const state = live.poll();
        assert.deepEqual([state.revision, state.reason], [2, null]);
    }
    finally {
        [Date.now, globalThis.performance] = [date, perf];
        rmTemp(root);
    }
});

test("what the ping says in each state: following, reading again, refused, log gone, slow", () => {
    let slow;
    let took = 0;
    let error = null;
    return following(async ({ live, file, wait, later, world }) => {
        const says = () => {
            const { reason, retrying, ...rest } = live.poll();
            assert.deepEqual(Object.keys(rest), ["revision"]);
            return [reason, retrying];
        };
        assert.deepEqual(says(), [null, false], "following");
        world.said = (s) => s.n === 1 ? "changed" : "same";
        assert.deepEqual(says(), [null, true], "reading again");
        await live.idle();
        assert.deepEqual(says(), [null, false]);
        // The first ping after an exclusion.
        world.said = () => "excluded";
        error = new FactsError("excluded");
        assert.deepEqual(says(), ["You exclude this session", true], "refused, and watched");
        await live.idle();
        assert.deepEqual(says(), ["You exclude this session", true]);
        world.said = () => "same";
        error = null;
        await later();
        fs.renameSync(file, `${file}.away`);
        wait(60000);
        assert.deepEqual(says(), ["the log can't be read", true], "log gone");
        fs.renameSync(`${file}.away`, file);
        await later();
        took = 5000;
        for (const row of ["two", "three"]) {
            append(file, f.prompt(row));
            await later();
        }
        assert.deepEqual(says(), [null, false], "slow builds are followed like any other");
    }, { build: () => {
        slow(took);
        if (error)
            throw error;
    }, clock: (wait) => { slow = wait; } });
});

test("a watched file that grows, and a watched file going quiet, each rebuild once", () => {
    let other;
    return following(async ({ count, later }) => {
        await later(3000);
        assert.equal(count.builds, 1);
        fs.appendFileSync(other, "more");
        await later(3000);
        assert.equal(count.builds, 2);
        await later(10 * 60000);
        await later(3000);
        assert.equal(count.builds, 3);
    }, { watch: (root) => {
        if (!other) {
            other = path.join(root, "other");
            fs.writeFileSync(other, "one");
            fs.utimesSync(other, new Date(Date.now() - 1000), new Date(Date.now() - 1000));
        }
        return [other, `${other}.missing`];
    } });
});

test("the main log going quiet rebuilds once, so that nothing in it stays running", () =>
    following(async ({ count, later }) => {
        await later(10 * 60000);
        await later();
        assert.equal(count.builds, 2);
    }));

test("a ticking snapshot is rebuilt 10 seconds after the last build began", () =>
    following(async ({ count, later }) => {
        await later(9900);
        assert.equal(count.builds, 1);
        await later(200);
        assert.equal(count.builds, 2);
    }, { snapshot: { ticking: true } }));

test("a ticking snapshot that is slow to build waits for the pause, not for the 10 seconds", () => {
    let slow;
    return following(async ({ count, later }) => {
        for (let n = 2; n <= 4; n++) {
            await later(24900);
            assert.equal(count.builds, n - 1);
            await later(200);
            assert.equal(count.builds, n);
        }
    }, { snapshot: { ticking: true }, build: () => { slow(5000); }, clock: (wait) => { slow = wait; } });
});

test("changed limits or names: dropped with the numbers before any answer, and built again at once", () =>
    following(async ({ live, count, world }) => {
        world.said = (s) => s.n === 1 ? "changed" : "same";
        // No ping and no pause: the check before an answer is enough.
        assert.deepEqual(live.check(), { status: 409, error: CHANGED });
        assert.deepEqual([live.snapshot(), live.revision(), count.builds], [null, 2, 2]);
        assert.notEqual(world.made[1].numbers, world.made[0].numbers);
        assert.equal(world.made[1].revision, 3);
        assert.deepEqual(live.check(), { status: 409, error: CHANGED }, "not counted again");
        assert.equal(live.revision(), 2);
        await live.idle();
        assert.deepEqual([live.check(), live.snapshot().n, live.revision()], [null, 2, 3]);
    }));

test("facts that may not be shown: dropped, with the sentence, also from the ping", async () => {
    for (const reason of ["settings", "blocked", "saved", "excluded"]) {
        await following(async ({ live, world, later }) => {
            world.said = () => reason;
            const state = live.poll();
            assert.deepEqual([live.snapshot(), state.revision, state.reason, state.retrying],
                [null, 2, REASONS[reason].slice(0, -1), true]);
            assert.deepEqual(live.check(), { status: 403, error: REASONS[reason] });
            await live.idle();
            await later();
            assert.equal(live.revision(), 2, "the same sentence again");
            assert.deepEqual(live.check(), { status: 403, error: REASONS[reason] });
            world.said = () => "same";
            assert.equal((await later()).revision, 3);
            assert.equal(live.check(), null);
        }, { build: () => {
            // build() rejects as long as the session may not be shown.
        } });
    }
});

test("a check that itself fails closes the facts", () =>
    following(async ({ live, world }) => {
        world.said = () => { throw new Error("/secret/path"); };
        assert.deepEqual(live.check(), { status: 403, error: REASONS.failed });
        assert.equal(live.snapshot(), null);
        await live.idle();
    }));

test("a build from before a drop is never used; the next one waits for the usual pause", () => {
    let finish;
    return following(async ({ live, file, wait, count, later, world }) => {
        append(file, f.prompt("two"));
        wait(60000);
        live.poll();
        const old = live.idle();
        world.said = () => "changed";
        assert.equal(live.check().status, 409);
        assert.equal(count.builds, 2, "never two at once");
        world.said = () => "same";
        finish({ old: true });
        await old;
        assert.deepEqual([live.snapshot(), live.revision()], [null, 2]);
        await later(1900);
        assert.equal(count.builds, 2);
        await later(200);
        assert.deepEqual([count.builds, live.snapshot().n, live.revision()], [3, 3, 3]);
    }, { build: (n) => n === 2 ? new Promise((resolve) => { finish = resolve; }) : undefined });
});

test("a build that is already out of date is thrown away", () =>
    following(async ({ live, file, later, world, count }) => {
        world.said = (s) => s.n === 2 ? "changed" : "same";
        append(file, f.prompt("two"));
        const state = await later();
        assert.deepEqual([state.revision, live.snapshot().n], [1, 1]);
        assert.equal((await later()).revision, 2);
        assert.equal(count.builds, 3);
    }));

test("a first build that is already out of date is not shown", async () => {
    const root = mkTemp("mm-live-");
    try {
        const live = await followTrace(f.writeSession(root, [f.prompt("one")]), async () => ({}),
            { stillAllowed: () => "changed" });
        assert.deepEqual([live.snapshot(), live.check()], [null, { status: 409, error: CHANGED }]);
    }
    finally {
        rmTemp(root);
    }
});

test("a failed rebuild after a drop leaves nothing on show, and is tried again", () => {
    let error = null;
    return following(async ({ live, world, later, logged, count }) => {
        world.said = () => "changed";
        error = new Error("/secret/path");
        live.check();
        await live.idle();
        world.said = () => "same";
        assert.deepEqual(live.check(), { status: 403, error: REASONS.failed });
        assert.deepEqual([live.revision(), live.poll().retrying], [3, true]);
        assert.deepEqual(logged, ["trace: a refresh failed (Error); nothing is shown"]);
        error = new FactsError("too-large");
        await later(2100);
        assert.deepEqual([live.check().error, live.revision(), count.builds], [REASONS["too-large"], 4, 3]);
        error = null;
        await later();
        assert.deepEqual([live.check(), live.revision()], [null, 5]);
    }, { build: () => {
        if (error)
            throw error;
    } });
});

test("a held snapshot stays when the log can't be read or worked out, and goes when it may not be shown", async () => {
    for (const reason of ["no-log", "too-large", "failed", "excluded", "blocked", "saved", "settings", "closes"]) {
        const closes = ["excluded", "blocked", "saved", "settings", "closes"].includes(reason);
        let refuse = false;
        await following(async ({ live, file, later }) => {
            refuse = true;
            append(file, f.prompt("two"));
            const state = await later();
            const sentence = REASONS[reason === "closes" ? "settings" : reason];
            assert.deepEqual([state.revision, live.snapshot()?.n ?? null], closes ? [2, null] : [1, 1], reason);
            assert.deepEqual(live.check(), closes ? { status: 403, error: sentence } : null, reason);
            assert.equal((await later()).revision, state.revision, "dropped once");
            refuse = false;
            assert.equal((await later()).revision, state.revision + 1);
        }, { build: () => {
            if (refuse)
                throw reason === "closes" ? Object.assign(new Error("x"), { closes: true }) : new FactsError(reason);
        } });
    }
});

test("a changed sentence replaces the first one, also when nothing is held any more", () => {
    let reason = null;
    return following(async ({ live, file, later }) => {
        reason = "settings";
        append(file, f.prompt("two"));
        const first = await later();
        assert.equal(live.check().error, REASONS.settings);
        reason = "excluded";
        const second = await later();
        assert.equal(live.check().error, REASONS.excluded);
        assert.equal(second.revision, first.revision + 1);
        assert.equal((await later()).revision, second.revision);
    }, { build: () => {
        if (reason)
            throw new FactsError(reason);
    } });
});

test("with slow builds, changed limits take the facts away at once: between builds and during one", () => {
    let slow, finish;
    let isHeldUp = false;
    return following(async ({ live, file, wait, later, world, count }) => {
        for (const row of ["two", "three"]) {
            append(file, f.prompt(row));
            await later();
        }
        // Between builds: the pause is running, and the next build starts all the same.
        world.said = (s) => s.n < 4 ? "excluded" : "same";
        assert.equal(live.check().error, REASONS.excluded);
        assert.equal(live.snapshot(), null);
        await live.idle();
        assert.deepEqual([count.builds, live.snapshot().n], [4, 4]);
        // During a build: its result was made under the old limits and is never shown.
        isHeldUp = true;
        append(file, f.prompt("four"));
        wait(60000);
        live.poll();
        world.said = () => "changed";
        assert.deepEqual(live.check(), { status: 409, error: CHANGED });
        assert.equal(live.snapshot(), null);
        world.said = () => "same";
        finish();
        await live.idle();
        assert.deepEqual([live.snapshot(), live.check()], [null, { status: 409, error: CHANGED }]);
        isHeldUp = false;
        await later();
        assert.equal(live.snapshot().n, 6);
    }, { build: () => {
        slow(5000);
        return isHeldUp ? new Promise((resolve) => { finish = () => resolve({ n: 5 }); }) : undefined;
    }, clock: (advance) => { slow = advance; } });
});

test("with nothing held, each thrown away result in a row is waited for longer: 2 seconds up to the usual pause", () => {
    let slow;
    let isChanging = false;
    return following(async ({ live, later, world, count }) => {
        world.said = () => isChanging ? "changed" : "same";
        const drop = async () => {
            isChanging = true;
            assert.deepEqual(live.check(), { status: 409, error: CHANGED });
            await live.idle();
        };
        const waits = async (pauses) => {
            for (const pause of pauses) {
                const before = count.builds;
                await later(pause - 100);
                assert.equal(count.builds, before, `not before ${pause}`);
                await later(200);
                assert.equal(count.builds, before + 1, `after ${pause}`);
                assert.equal(live.snapshot(), null);
                // Numbers a thrown away result has used would leave gaps that tell of what may not be shown.
                assert.notEqual(world.made.at(-1).numbers, world.made.at(-2).numbers);
            }
        };
        await drop();
        await waits([2000, 4000, 8000, 16000, 25000, 25000]);
        isChanging = false;
        await later();
        assert.equal(live.snapshot().n, count.builds);
        await drop();
        await waits([2000]);
    }, { build: () => { slow(5000); }, clock: (wait) => { slow = wait; } });
});

test("a build from before a drop that fails is not reported, and the next one does not wait out its length", () => {
    let break_, slow;
    return following(async ({ live, file, wait, later, logged, world, count }) => {
        append(file, f.prompt("two"));
        wait(60000);
        live.poll();
        const old = live.idle();
        world.said = () => "changed";
        live.check();
        world.said = () => "same";
        break_(new Error("/secret/path"));
        await old;
        assert.deepEqual([live.check(), live.revision(), logged], [{ status: 409, error: CHANGED }, 2, []]);
        await later(1900);
        assert.equal(count.builds, 2);
        await later(200);
        assert.deepEqual([count.builds, live.snapshot().n], [3, 3]);
    }, { build: (n) => {
        slow(5000);
        return n === 2 ? new Promise((_, reject) => { break_ = reject; }) : undefined;
    }, clock: (advance) => { slow = advance; } });
});

test("a watched file that can't be looked at after a build leaves the last snapshot whole", () => {
    let loop;
    return following(async ({ live, file, root, later }) => {
        loop = path.join(root, "loop");
        fs.symlinkSync(loop, loop);
        append(file, f.prompt("two"));
        const state = await later();
        assert.deepEqual([state.revision, live.snapshot().n, state.retrying], [1, 1, true]);
    }, { watch: () => loop ? [loop] : [] });
});

test("a log that grew too large to read: changed limits still take the facts away", () => {
    let large = false;
    return following(async ({ live, file, later, world }) => {
        large = true;
        append(file, f.prompt("two"));
        await later();
        assert.equal(live.snapshot().n, 1);
        world.said = () => "changed";
        assert.equal(live.check().status, 409);
        await live.idle();
        assert.deepEqual(live.check(), { status: 403, error: REASONS["too-large"] });
    }, { build: () => {
        if (large)
            throw new FactsError("too-large");
    } });
});

test("the main log rebuilds again at 15 minutes, when an open call stops counting", () =>
    following(async ({ count, later }) => {
        await later(10 * 60000);
        await later(6 * 60000);
        await later();
        assert.equal(count.builds, 3);
    }));

test("saved rules that can't be used take the facts away", () =>
    following(async ({ live, world }) => {
        world.said = () => "saved";
        assert.deepEqual(live.check(), { status: 403, error: REASONS.saved });
        assert.equal(live.snapshot(), null);
    }));
