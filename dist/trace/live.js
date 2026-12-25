"use strict";
const fs = require("fs");
const { FactsError } = require("./factsCheck.js");

const MIN_PAUSE_MS = 2000;
// A rebuild blocks the server while it works, so the pause after one is five times its length. The suggestions,
// worked out when the page asks for them, are not counted.
const PAUSE_FACTOR = 5;
const MAX_RETRY_MS = 60000;
// Well under the page's 15 second limit, so following never looks like a lost connection.
const MAX_BUILD_MS = 4000;
const RUNNING_MS = 5 * 60 * 1000;
// Sentences for the errors that have their own; an error's message may quote a path or log text.
const REASONS = { READING_OFF: "reading transcripts is turned off in the settings" };

// A watched file's part of the stamp. It also changes once when the file has gone quiet, since what was running in it
// then no longer is.
function watched(file, wall) {
    try {
        const { size, mtimeMs } = fs.lstatSync(file);
        return `${file}:${size}:${mtimeMs}:${wall() - mtimeMs < RUNNING_MS}`;
    }
    catch {
        return "";
    }
}

function look(file, watch, wall) {
    const { size, mtimeMs } = fs.lstatSync(file);
    const others = watch().map((other) => watched(other, wall));
    return { stamp: [`${size}:${mtimeMs}:${wall() - mtimeMs < RUNNING_MS}`, ...others].join("|"), mtimeMs };
}

// Failures that mean the facts held so far may not be shown any more.
const CLOSING = new Set(["excluded", "blocked", "settings"]);

// The trace of a log that may still grow. Nothing runs by itself: poll(), called by the page's ping, looks for a
// change and starts a rebuild. build(): a new trace of the file, or a rejection. The last good trace is kept, unless the
// rejection says the session may no longer be shown: then trace() is null and refusal() says why.
// now() times builds and pauses; wall() is compared with the log's modification time. watch(): the other files the
// trace depends on, only looked at.
async function followTrace(file, build,
    { now = () => performance.now(), wall = Date.now, log = console.error, watch = () => [] } = {}) {
    let seen = look(file, watch, wall);
    let started = now();
    let trace = await build();
    let version = 1;
    let reason = null;
    let refusal = null;
    let building = null;
    let next = 0;
    let pause = 0;
    let failures = 0;
    let slow = 0; // Builds in a row over the limit; two end the following.
    const settle = () => {
        const took = now() - started;
        pause = Math.max(MIN_PAUSE_MS, took * PAUSE_FACTOR);
        next = now() + pause;
        failures = 0;
        slow = took > MAX_BUILD_MS ? slow + 1 : 0;
        reason = slow < 2 ? null : "this log is too large to follow";
    };
    settle();

    function fail(err, sentence, took = 0) {
        const closes = CLOSING.has(err?.reason) || err?.closes === true;
        // Once for each run of failures, and never the message.
        if (failures === 0) {
            const what = /^[A-Z0-9_]{1,40}$/.test(err?.code) ? err.code : err?.constructor?.name ?? "Error";
            log(`trace: a refresh failed (${what}); ${closes ? "nothing is shown" : "the last version is still shown"}`);
        }
        next = now() + Math.max(pause, took * PAUSE_FACTOR, Math.min(MAX_RETRY_MS, MIN_PAUSE_MS * 2 ** failures));
        failures += 1;
        // A FactsError is a fixed sentence; the page adds the full stop.
        reason = REASONS[err?.code] ?? (err instanceof FactsError ? err.message.slice(0, -1) : sentence);
        if (closes) {
            const said = err instanceof FactsError ? err.message : new FactsError("settings").message;
            if (trace !== null || said !== refusal)
                version += 1; // the page asks again, and takes away what it shows
            trace = null;
            refusal = said;
        }
    }

    async function rebuild(found) {
        started = now();
        try {
            trace = await build();
            seen = found;
            version += 1;
            settle();
        }
        catch (err) {
            fail(err, "the log or the settings can't be read", now() - started);
        }
    }

    function poll() {
        if (slow < 2 && !building && now() >= next) {
            try {
                // Looked at before the read, so a row added during it is found next time.
                const found = look(file, watch, wall);
                // After a failure the log may be unchanged: the settings may be what was fixed.
                if (failures > 0 || found.stamp !== seen.stamp)
                    building = rebuild(found).finally(() => { building = null; });
            }
            catch (err) {
                fail(err, "the log can't be read");
            }
        }
        return { version, reason, running: wall() - seen.mtimeMs < RUNNING_MS, retrying: failures > 0 };
    }

    return { trace: () => trace, refusal: () => refusal, poll, version: () => version, idle: () => building };
}

module.exports = { followTrace };
