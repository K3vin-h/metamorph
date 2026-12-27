"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.withLock = withLock;
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const sleeper = new Int32Array(new SharedArrayBuffer(4));
function sleepMs(ms) {
    Atomics.wait(sleeper, 0, 0, ms);
}
function isAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (err) {
        return err.code === "EPERM";
    }
}
const BREAK_EXPIRY_MS = 5000;
const UNPARSEABLE_STALE_MS = 2000;
function readRaw(lockPath) {
    try {
        return fs.readFileSync(lockPath, "utf8");
    }
    catch {
        return null;
    }
}
function readOwner(lockPath) {
    try {
        return JSON.parse(readRaw(lockPath));
    }
    catch {
        return null;
    }
}
// Stale: older than staleMs; empty/unparseable and older than ~2s; or its owner pid is gone.
function isStale(lockPath, staleMs) {
    let age;
    try {
        age = Date.now() - fs.statSync(lockPath).mtimeMs;
    }
    catch {
        return false; // vanished: just retry
    }
    if (age > staleMs)
        return true;
    const owner = readOwner(lockPath);
    if (!owner || typeof owner !== "object")
        return age > UNPARSEABLE_STALE_MS;
    return typeof owner.pid === "number" && owner.pid !== process.pid && !isAlive(owner.pid);
}
// Stale-breaking is serialized through <lock>.break so two breakers cannot unlink each other's fresh lock.
function breakStale(lockPath, staleMs) {
    const breakPath = lockPath + ".break";
    let fd;
    try {
        fd = fs.openSync(breakPath, "wx", 0o600);
    }
    catch (err) {
        if (err.code === "EEXIST") {
            try {
                if (Date.now() - fs.statSync(breakPath).mtimeMs > BREAK_EXPIRY_MS)
                    fs.unlinkSync(breakPath);
            }
            catch { /* raced */ }
        }
        return;
    }
    try {
        fs.closeSync(fd);
        const before = readRaw(lockPath);
        if (isStale(lockPath, staleMs) && readRaw(lockPath) === before) {
            try {
                fs.unlinkSync(lockPath);
            }
            catch { /* already gone */ }
        }
    }
    finally {
        try {
            fs.unlinkSync(breakPath);
        }
        catch { /* ignore */ }
    }
}
function acquire(lockPath, timeoutMs, staleMs) {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
    const deadline = Date.now() + timeoutMs;
    const nonce = crypto.randomBytes(12).toString("hex");
    for (;;) {
        try {
            const fd = fs.openSync(lockPath, "wx", 0o600);
            try {
                fs.writeSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now(), nonce }));
            }
            catch (writeErr) {
                // Never leave an empty lock behind (it would block others until it goes stale)
                try {
                    fs.unlinkSync(lockPath);
                }
                catch { /* ignore */ }
                throw writeErr;
            }
            finally {
                fs.closeSync(fd);
            }
            return nonce;
        }
        catch (err) {
            if (err.code !== "EEXIST")
                throw err;
        }
        if (isStale(lockPath, staleMs)) {
            breakStale(lockPath, staleMs);
            continue;
        }
        if (Date.now() >= deadline) {
            const err = new Error(`Timed out waiting for lock ${lockPath}`);
            err.code = "ELOCKTIMEOUT";
            throw err;
        }
        sleepMs(5 + Math.floor(Math.random() * 15));
    }
}
// Unlink only if the lock is still ours (it may have been broken as stale and re-taken).
function release(lockPath, nonce) {
    if (readOwner(lockPath)?.nonce !== nonce)
        return;
    try {
        fs.unlinkSync(lockPath);
    }
    catch { /* already gone */ }
}
// Cross-process mutex. Do not call withLock concurrently within one process: acquisition blocks (Atomics.wait).
// Acquisition is synchronous (Atomics.wait); fn may be sync or async.
// Throws an error with code "ELOCKTIMEOUT" when the lock cannot be taken in time.
// ponytail: a tiny window remains between the last staleness re-check and unlink; fine for one user's commands.
function withLock(lockPath, fn, { timeoutMs = 10000, staleMs = 60000 } = {}) {
    const nonce = acquire(lockPath, timeoutMs, staleMs);
    let result;
    try {
        result = fn();
    }
    catch (err) {
        release(lockPath, nonce);
        throw err;
    }
    if (result && typeof result.then === "function") {
        return result.finally(() => release(lockPath, nonce));
    }
    release(lockPath, nonce);
    return result;
}
