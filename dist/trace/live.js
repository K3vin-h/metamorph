"use strict";
const fs = require("fs");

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

function look(file) {
    const { size, mtimeMs } = fs.lstatSync(file);
    return { stamp: `${size}:${mtimeMs}`, mtimeMs };
}

// The trace of a log that may still grow. Nothing runs by itself: poll(), called by the page's ping, looks for a
// change and starts a rebuild. build(): a new trace of the file, or a rejection. The last good trace is always kept.
// now() times builds and pauses; wall() is compared with the log's modification time.
async function followTrace(file, build,
    { now = () => performance.now(), wall = Date.now, log = console.error } = {}) {
    let seen = look(file);
    let started = now();
    let trace = await build();
    let version = 1;
    let reason = null;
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
        // Once for each run of failures, and never the message.
        if (failures === 0) {
            const what = /^[A-Z0-9_]{1,40}$/.test(err?.code) ? err.code : err?.constructor?.name ?? "Error";
            log(`trace: a refresh failed (${what}); the last version is still shown`);
        }
        next = now() + Math.max(pause, took * PAUSE_FACTOR, Math.min(MAX_RETRY_MS, MIN_PAUSE_MS * 2 ** failures));
        failures += 1;
        reason = REASONS[err?.code] ?? sentence;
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
                const found = look(file);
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

    return { trace: () => trace, poll, version: () => version, idle: () => building };
}

module.exports = { followTrace };
