"use strict";
const fs = require("fs");
// Read through the module when used.
const facts = require("./facts.js");
const { FactsError, REASONS } = require("./factsCheck.js");
const { RUNNING_MS, OPEN_CALL_MS } = require("./findSession.js");

const MIN_PAUSE_MS = 2000;
// A rebuild uses the thread that answers, so the pause after one is five times its length: rebuilds get at most a
// sixth of the time, however long one takes.
const PAUSE_FACTOR = 5;
const MAX_RETRY_MS = 60000;
// Running times go on when no file changes.
const TICK_MS = 10000;
// File times come from a coarser clock, which can be some milliseconds behind.
const CLOCK_MARGIN_MS = 50;
// Failures that mean the facts held so far may not be shown any more.
const CLOSING = new Set(["excluded", "blocked", "saved", "settings", "changed"]);

// A watched file's part of the stamp. It also changes when the file has gone quiet, and again when an open call in it
// stops counting, since what was running then no longer is.
function watched(file, wall) {
    try {
        const { size, mtimeMs } = fs.lstatSync(file);
        const age = wall() - mtimeMs;
        return `${size}:${mtimeMs}:${age < RUNNING_MS}:${age < OPEN_CALL_MS}`;
    }
    catch {
        return "";
    }
}

const pauseAfter = (took) => Math.max(MIN_PAUSE_MS, took * PAUSE_FACTOR);

// The snapshot of a log that may still grow. Nothing runs by itself: poll(), called by the page's ping, looks for a
// change and starts a rebuild, and check(), called before every answer, takes away what may no longer be shown.
// build({ revision, numbers }): a new snapshot, or a rejection. stillAllowed(snapshot): "same", "changed" or why not.
// now() times builds and pauses; wall() is compared with modification times. watch(snapshot): the files it depends on.
async function followTrace(file, build, { stillAllowed = (snapshot) => facts.stillAllowed(snapshot),
    watch = (snapshot) => snapshot.watch ?? [], now = () => performance.now(), wall = Date.now, log = console.error } = {}) {
    let held = null;
    let refused = null; // What is answered while nothing is held.
    let revision = 0;
    let numbers = facts.newNumbers();
    let drops = 0;
    let watching = [];
    let seen = new Map();
    let reason = null;
    let building = null;
    let started = 0;
    let next = 0;
    let pause = 0;
    let failures = 0;
    let discards = 0; // Results in a row that were thrown away with nothing held.

    // Throws when the log itself is gone.
    function look() {
        fs.lstatSync(file);
        return new Map([file, ...watching].map((one) => [one, watched(one, wall)]));
    }

    // Held facts go first, and the numbers with them, and what is kept of the logs with those.
    function refuse(status, error) {
        if (!held && refused?.status === status && refused.error === error)
            return;
        if (held) {
            held = null;
            numbers = facts.newNumbers();
            drops += 1;
        }
        refused = { status, error };
        revision += 1;
    }

    function fail(err, sentence, took = 0) {
        const gone = !held || CLOSING.has(err?.reason) || err?.closes === true;
        // Once for each run of failures, and never the message.
        if (failures === 0) {
            const what = /^[A-Z0-9_]{1,40}$/.test(err?.code) ? err.code : err?.constructor?.name ?? "Error";
            log(`trace: a refresh failed (${what}); ${gone ? "nothing is shown" : "the last version is still shown"}`);
        }
        next = now() + Math.max(pause, took * PAUSE_FACTOR, Math.min(MAX_RETRY_MS, MIN_PAUSE_MS * 2 ** failures));
        failures += 1;
        // A FactsError is a fixed sentence; the page adds the full stop.
        reason = err instanceof FactsError ? err.message.slice(0, -1) : sentence;
        if (!gone)
            return;
        if (err?.reason === "changed")
            refuse(409, REASONS.changed);
        else
            refuse(403, err instanceof FactsError ? err.message : REASONS[err?.closes ? "settings" : "failed"]);
    }

    // With nothing on show the next build comes soon, but less soon each time, so limits that keep changing don't loop.
    function discard(took) {
        const usual = pauseAfter(took);
        next = now() + (held ? usual : Math.min(usual, MIN_PAUSE_MS * 2 ** discards++));
    }

    async function rebuild(found) {
        const from = drops;
        const began = wall();
        started = now();
        // On copies: a result that is thrown away must not use up a number.
        const used = Object.fromEntries(Object.entries(numbers).map(([kind, map]) => [kind, new Map(map)]));
        const snapshot = await build({ revision: revision + 1, numbers: used });
        const took = now() - started;
        // A result from before a drop, or one that is already out of date, is never used.
        if (from !== drops || stillAllowed(snapshot) !== "same") {
            discard(took);
            if (!held && !refused)
                refuse(409, REASONS.changed);
            return;
        }
        // Worked out before anything is set, so that a file that can't be looked at leaves nothing half done.
        const files = watch(snapshot);
        // As looked at before the read. A file that is new in the list and was written during it counts as changed.
        const looked = new Map([file, ...files].map((one) => [one, found?.get(one)
            ?? (fs.statSync(one, { throwIfNoEntry: false })?.mtimeMs >= began - CLOCK_MARGIN_MS ? "new" : watched(one, wall))]));
        held = snapshot;
        numbers = used;
        refused = null;
        revision += 1;
        watching = files;
        seen = looked;
        pause = pauseAfter(took);
        next = now() + pause;
        failures = 0;
        discards = 0;
        reason = null;
    }

    function start(found) {
        const from = drops;
        building = rebuild(found).catch((err) => {
            if (from === drops)
                fail(err, "the log or the settings can't be read", now() - started);
            else
                discard(now() - started);
        }).finally(() => { building = null; });
    }

    // null when the snapshot may be answered from, else { status, error }.
    function check() {
        if (!held)
            return refused;
        let said;
        try {
            said = stillAllowed(held);
        }
        catch {
            said = "failed";
        }
        if (said === "same")
            return null;
        if (said === "changed")
            refuse(409, REASONS.changed);
        else
            refuse(403, REASONS[said] ?? REASONS.settings);
        failures = 0;
        // At once, whatever is left of the pause.
        if (!building) {
            let found = null;
            try {
                found = look();
            }
            catch {
                // The build says what is wrong.
            }
            start(found);
        }
        return refused;
    }

    function poll() {
        check();
        if (!building && now() >= next) {
            let found = null;
            let gone = null;
            try {
                found = look();
            }
            catch (err) {
                gone = err;
            }
            if (gone && held)
                fail(gone, "the log can't be read");
            // After a failure the log may be unchanged: the settings may be what was fixed.
            else if (!held || failures > 0 || [...found].some(([one, stamp]) => seen.get(one) !== stamp)
                || (held.ticking && now() - started >= TICK_MS))
                start(found);
        }
        if (held)
            return { revision, reason, retrying: failures > 0 };
        // Nothing held is always tried again. A change is only being read again, so there is nothing to say.
        return { revision, reason: refused.status === 409 ? null : refused.error.slice(0, -1), retrying: true };
    }

    seen = look();
    try {
        await rebuild(seen);
    }
    catch (err) {
        // The log named a new folder while it was read: the next build asks about it.
        if (err?.reason !== "changed")
            throw err;
        fail(err);
    }

    return { snapshot: () => held, check, poll, revision: () => revision, idle: () => building };
}

module.exports = { followTrace };
