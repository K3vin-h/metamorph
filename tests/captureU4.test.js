"use strict";
// U4 hardening: cross-process file locking.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { withLock } = require("../dist/fileLock.js");
const { mkTemp, rmTemp } = require("./_setup.js");

const DIST = path.join(__dirname, "..", "dist");

test("withLock breaks a stale lock and releases afterwards", () => {
  const base = mkTemp("mm-u4k-");
  try {
    const lock = path.join(base, "x.lock");
    fs.writeFileSync(lock, JSON.stringify({ pid: 999999999, ts: 1 }), "utf8");
    const old = new Date(Date.now() - 60000);
    fs.utimesSync(lock, old, old);
    const r = withLock(lock, () => 42, { timeoutMs: 2000, staleMs: 1000 });
    assert.equal(r, 42);
    assert.ok(!fs.existsSync(lock));
    assert.throws(() => withLock(lock, () => { throw new Error("boom"); }), /boom/);
    assert.ok(!fs.existsSync(lock));
  } finally {
    rmTemp(base);
  }
});

test("withLock times out on a fresh lock held by a live process", () => {
  const base = mkTemp("mm-u4k-");
  // Held by ANOTHER live process (not the caller), so the pid-is-self branch is not exercised
  const child = require("child_process").spawn(process.execPath, ["-e", "setTimeout(()=>{},30000)"], { stdio: "ignore" });
  try {
    const lock = path.join(base, "y.lock");
    fs.writeFileSync(lock, JSON.stringify({ pid: child.pid, ts: Date.now(), nonce: "n" }), "utf8");
    assert.throws(() => withLock(lock, () => 1, { timeoutMs: 200, staleMs: 60000 }), /lock/i);
    assert.ok(fs.existsSync(lock));
  } finally {
    child.kill();
    rmTemp(base);
  }
});

test("many processes racing over a stale lock never overlap", async () => {
  const { spawn } = require("child_process");
  const base = mkTemp("mm-u4r-");
  try {
    const worker = path.join(base, "w.js");
    fs.writeFileSync(worker, `
const fs = require("fs");
const { withLock } = require(${JSON.stringify(path.join(DIST, "fileLock.js"))});
const [lock, sentinel] = process.argv.slice(2);
withLock(lock, () => {
  const fd = fs.openSync(sentinel, "wx"); fs.closeSync(fd);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  fs.unlinkSync(sentinel);
}, { timeoutMs: 8000, staleMs: 1000 });`, "utf8");
    for (let round = 0; round < 4; round++) {
      const lock = path.join(base, `r${round}.lock`);
      fs.writeFileSync(lock, JSON.stringify({ pid: 999999999, ts: 1, nonce: "dead" }), "utf8");
      const old = new Date(Date.now() - 60000);
      fs.utimesSync(lock, old, old);
      const codes = await Promise.all(Array.from({ length: 8 }, () =>
        new Promise((res) => spawn(process.execPath, [worker, lock, path.join(base, `r${round}.sentinel`)], { stdio: "inherit" }).on("exit", res))));
      assert.deepEqual(codes, Array(8).fill(0));
      assert.ok(!fs.existsSync(lock));
    }
  } finally {
    rmTemp(base);
  }
});

test("withLock waits out a lock held by another live process", () => {
  const base = mkTemp("mm-u4k-");
  const child = require("child_process").spawn(process.execPath, ["-e", "setTimeout(()=>{},30000)"], { stdio: "ignore" });
  try {
    const lock = path.join(base, "z.lock");
    fs.writeFileSync(lock, JSON.stringify({ pid: child.pid, ts: Date.now(), nonce: "n" }), "utf8");
    assert.throws(() => withLock(lock, () => 1, { timeoutMs: 200, staleMs: 60000 }), (e) => e.code === "ELOCKTIMEOUT");
    assert.ok(fs.existsSync(lock));
  } finally {
    child.kill();
    rmTemp(base);
  }
});

test("release does not remove a lock re-taken by someone else", () => {
  const base = mkTemp("mm-u4k-");
  try {
    const lock = path.join(base, "q.lock");
    withLock(lock, () => fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, ts: Date.now(), nonce: "other" })));
    assert.ok(fs.existsSync(lock));
  } finally {
    rmTemp(base);
  }
});

test("an empty old lock file is treated as stale", () => {
  const base = mkTemp("mm-u4k-");
  try {
    const lock = path.join(base, "e.lock");
    fs.writeFileSync(lock, "", "utf8");
    const old = new Date(Date.now() - 10000);
    fs.utimesSync(lock, old, old);
    assert.equal(withLock(lock, () => 7, { timeoutMs: 1000, staleMs: 60000 }), 7);
  } finally {
    rmTemp(base);
  }
});
