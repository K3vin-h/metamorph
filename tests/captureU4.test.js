"use strict";
// U4 capture hardening: privacy scrubbing, deny globs, cache fingerprints, Codex tool calls, locking.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { filterTranscriptEvent } = require("../dist/privacy.js");
const { parseTranscript } = require("../dist/capture/transcriptParser.js");
const { normalizeTranscriptLine } = require("../dist/capture/transcriptLine.js");
const { updateCache, readProfileCache } = require("../dist/capture/incrementalCache.js");
const { mkTemp, rmTemp } = require("./_setup.js");

const DIST = path.join(__dirname, "..", "dist");
// Secret-shaped fixtures are built at runtime so no literal secret sits in the source
const secret = () => "sk-" + "A1b2".repeat(6);

function assistant(blocks) {
  return { type: "assistant", role: "assistant", content: blocks, timestamp: "2026-01-01T00:00:00Z" };
}
function toolUse(name, input) {
  return { type: "tool_use", id: "t1", name, input };
}

// ---- item 1: nested scrubbing -------------------------------------------------------------
test("full mode scrubs secrets nested in objects and arrays", () => {
  const input = { file_path: "/root/a.ts", opts: { env: { K: secret() } }, list: [{ v: secret() }, secret()] };
  const [ev] = filterTranscriptEvent(assistant([toolUse("Edit", input)]), "s", "full", [], "/root");
  assert.ok(!JSON.stringify(ev.toolInput).includes(secret()));
});

test("full mode scrubbing survives cycles and deep nesting", () => {
  const input = { file_path: "/root/a.ts" };
  input.self = input;
  let deep = { v: secret() };
  for (let i = 0; i < 20; i++) deep = { n: deep };
  input.deep = deep;
  const [ev] = filterTranscriptEvent(assistant([toolUse("Edit", input)]), "s", "full", [], "/root");
  assert.ok(!JSON.stringify(ev.toolInput).includes(secret()));
});

test("full mode caps total scrubbed size", () => {
  const input = { file_path: "/root/a.ts", big: Array.from({ length: 5000 }, () => "x".repeat(100)) };
  const [ev] = filterTranscriptEvent(assistant([toolUse("Edit", input)]), "s", "full", [], "/root");
  assert.ok(JSON.stringify(ev.toolInput).length < 200000);
});

// ---- item 2: skill reads honour deny globs ------------------------------------------------
test("denyGlob suppresses a Read of a skill path", () => {
  const root = "/home/u/.claude";
  const p = path.join(root, "skills", "private", "SKILL.md");
  const line = assistant([toolUse("Read", { file_path: p })]);
  assert.equal(filterTranscriptEvent(line, "s", "redacted", ["skills/private/**"], root).length, 0);
  const ok = filterTranscriptEvent(line, "s", "redacted", [], root);
  assert.equal(ok.length, 1);
  assert.equal(ok[0].skillId, "private");
});

test("denyGlob also applies to skill paths outside the claude root", () => {
  const line = assistant([toolUse("Read", { file_path: "/work/proj/.cursor/skills/foo/SKILL.md" })]);
  assert.equal(filterTranscriptEvent(line, "s", "redacted", ["**/skills/foo/**"], "/home/u/.claude").length, 0);
  assert.equal(filterTranscriptEvent(line, "s", "redacted", [], "/home/u/.claude").length, 1);
});

// ---- item 5: non-object content blocks ----------------------------------------------------
test("null and primitive content blocks are skipped and counted", async () => {
  const dir = mkTemp("mm-u4-");
  try {
    const file = path.join(dir, "t.jsonl");
    const line = { type: "assistant", message: { role: "assistant", content: [null, 5, "x", toolUse("Bash", { command: "git status" })] } };
    fs.writeFileSync(file, JSON.stringify(line) + "\n", "utf8");
    const profile = await parseTranscript(file, "s1", "redacted", [], dir);
    assert.equal(profile.toolCalls.length, 1);
    assert.equal(profile.skippedLines, 3);
  } finally {
    rmTemp(dir);
  }
});

// ---- item 4: Codex native function calls --------------------------------------------------
function codexLine(payload) {
  return { timestamp: "2026-01-01T00:00:00Z", type: "response_item", payload };
}
test("Codex function_call and output normalize to canonical tool events", async () => {
  const call = codexLine({ type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["git", "status"] }), call_id: "c1" });
  const out = codexLine({ type: "function_call_output", call_id: "c1", output: "ok" });
  const n = normalizeTranscriptLine(call);
  assert.equal(n.role, "assistant");
  assert.equal(n.content[0].type, "tool_use");
  assert.equal(n.content[0].name, "shell");
  assert.deepEqual(n.content[0].input, { command: ["git", "status"] });
  const o = normalizeTranscriptLine(out);
  assert.equal(o.content[0].type, "tool_result");
  assert.equal(o.content[0].tool_use_id, "c1");

  const dir = mkTemp("mm-u4-");
  try {
    const file = path.join(dir, "rollout.jsonl");
    fs.writeFileSync(file, [call, out].map((l) => JSON.stringify(l)).join("\n") + "\n", "utf8");
    const profile = await parseTranscript(file, "codex-x", "redacted", [], dir);
    assert.equal(profile.toolCalls.length, 1);
    assert.equal(profile.toolCalls[0].toolName, "shell");
  } finally {
    rmTemp(dir);
  }
});

test("malformed Codex function_call shapes do not throw", () => {
  const shapes = [
    { type: "function_call" },
    { type: "function_call", name: 5, arguments: {} },
    { type: "function_call", name: "shell", arguments: "{not json", call_id: 7 },
    { type: "function_call", name: "shell", arguments: "[1,2]" },
    { type: "function_call_output" },
    { type: "function_call_output", call_id: null, output: { a: 1 } },
  ];
  for (const p of shapes) assert.doesNotThrow(() => normalizeTranscriptLine(codexLine(p)));
});

// ---- cache helpers ------------------------------------------------------------------------
function setupCache(cfg) {
  const base = mkTemp("mm-u4c-");
  const pluginRoot = path.join(base, "plugin");
  const claudeRoot = path.join(base, "claude");
  fs.mkdirSync(pluginRoot, { recursive: true });
  fs.mkdirSync(path.join(claudeRoot, "projects", "p1"), { recursive: true });
  const read = { trackCursor: false, trackCodex: false, mistakeTracking: false, ...cfg };
  fs.writeFileSync(path.join(pluginRoot, "config.jsonc"), JSON.stringify({ read }), "utf8");
  const prevHome = process.env.HOME;
  process.env.HOME = base;
  return {
    base, pluginRoot, claudeRoot,
    dir: path.join(claudeRoot, "projects", "p1"),
    setRead(c) { fs.writeFileSync(path.join(pluginRoot, "config.jsonc"), JSON.stringify({ read: { ...read, ...c } }), "utf8"); },
    restore() {
      if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
      rmTemp(base);
    },
  };
}
function txLine(cmd) {
  return JSON.stringify({ type: "assistant", message: { role: "assistant", content: [toolUse("Bash", { command: cmd })] } }) + "\n";
}

// ---- item 3: privacy header ---------------------------------------------------------------
test("cache is rebuilt when transcripts mode changes full -> redacted -> off", async () => {
  const s = setupCache({ transcripts: "full" });
  try {
    fs.writeFileSync(path.join(s.dir, "a.jsonl"), txLine("echo " + secret()), "utf8");
    await updateCache(s.pluginRoot, s.claudeRoot);
    assert.ok(readProfileCache(s.pluginRoot).sessions.a.toolCalls[0].toolInput);
    s.setRead({ transcripts: "redacted" });
    await updateCache(s.pluginRoot, s.claudeRoot);
    let p = readProfileCache(s.pluginRoot).sessions.a;
    assert.equal(p.readMode, "redacted");
    assert.equal(p.toolCalls[0].toolInput, undefined);
    s.setRead({ transcripts: "off" });
    await updateCache(s.pluginRoot, s.claudeRoot);
    p = readProfileCache(s.pluginRoot).sessions.a;
    assert.deepEqual(p ? p.toolCalls : [], []);
  } finally {
    s.restore();
  }
});

test("a cache built before the deny rules were read more strictly is rebuilt", async () => {
  const s = setupCache({ transcripts: "redacted", denyGlobs: ["notes/**"] });
  try {
    fs.writeFileSync(path.join(s.dir, "a.jsonl"), txLine("echo hi"), "utf8");
    await updateCache(s.pluginRoot, s.claudeRoot);
    const file = path.join(s.pluginRoot, "data", "profile.json");
    const cache = JSON.parse(fs.readFileSync(file, "utf8"));
    cache.privacy.denyHash = require("crypto").createHash("sha256").update(JSON.stringify(["notes/**"])).digest("hex");
    cache.sessions.a.toolCalls = [];
    fs.writeFileSync(file, JSON.stringify(cache), "utf8");
    await updateCache(s.pluginRoot, s.claudeRoot);
    assert.equal(readProfileCache(s.pluginRoot).sessions.a.toolCalls.length, 1);
  } finally {
    s.restore();
  }
});

test("cache is rebuilt when denyGlobs change", async () => {
  const s = setupCache({ transcripts: "redacted", denyGlobs: [] });
  try {
    const target = path.join(s.claudeRoot, "notes", "x.md");
    const l = JSON.stringify({ type: "assistant", message: { role: "assistant", content: [toolUse("Read", { file_path: target })] } }) + "\n";
    fs.writeFileSync(path.join(s.dir, "a.jsonl"), l, "utf8");
    await updateCache(s.pluginRoot, s.claudeRoot);
    assert.equal(readProfileCache(s.pluginRoot).sessions.a.toolCalls.length, 1);
    s.setRead({ denyGlobs: ["notes/**"] });
    await updateCache(s.pluginRoot, s.claudeRoot);
    assert.equal(readProfileCache(s.pluginRoot).sessions.a.toolCalls.length, 0);
  } finally {
    s.restore();
  }
});

// ---- item 6: fingerprints and window ------------------------------------------------------
test("unchanged transcripts are not reparsed; a grown one is reparsed alone", async () => {
  const s = setupCache({ transcripts: "redacted" });
  try {
    for (let i = 0; i < 600; i++) {
      const f = path.join(s.dir, `s${i}.jsonl`);
      fs.writeFileSync(f, txLine("git status"), "utf8");
      const t = new Date(Date.now() - (600 - i) * 1000);
      fs.utimesSync(f, t, t);
    }
    assert.equal(await updateCache(s.pluginRoot, s.claudeRoot), 500);
    assert.equal(Object.keys(readProfileCache(s.pluginRoot).sessions).length, 500);
    assert.equal(await updateCache(s.pluginRoot, s.claudeRoot), 0);
    const newest = path.join(s.dir, "s599.jsonl");
    fs.appendFileSync(newest, txLine("npm test"), "utf8");
    assert.equal(await updateCache(s.pluginRoot, s.claudeRoot), 1);
    assert.equal(readProfileCache(s.pluginRoot).sessions.s599.toolCalls.length, 2);
  } finally {
    s.restore();
  }
});

test("a legacy cache without fingerprints is rebuilt once", async () => {
  const s = setupCache({ transcripts: "redacted" });
  try {
    fs.writeFileSync(path.join(s.dir, "a.jsonl"), txLine("git status"), "utf8");
    fs.mkdirSync(path.join(s.pluginRoot, "data"), { recursive: true });
    const stale = { sessions: { a: { sessionId: "a", capturedAt: "2020-01-01T00:00:00Z", toolCalls: [] } }, failedSessions: {} };
    fs.writeFileSync(path.join(s.pluginRoot, "data", "profile.json"), JSON.stringify(stale), "utf8");
    assert.equal(await updateCache(s.pluginRoot, s.claudeRoot), 1);
    assert.equal(readProfileCache(s.pluginRoot).sessions.a.toolCalls.length, 1);
    assert.equal(await updateCache(s.pluginRoot, s.claudeRoot), 0);
  } finally {
    s.restore();
  }
});

// ---- item 5b: failedSessions persisted ----------------------------------------------------
test("failedSessions changes are persisted even with no new sessions", async () => {
  const s = setupCache({ transcripts: "redacted" });
  try {
    // A directory named *.jsonl cannot be read as a stream: parse fails, no session is added
    fs.mkdirSync(path.join(s.dir, "bad.jsonl"));
    await updateCache(s.pluginRoot, s.claudeRoot);
    assert.ok(readProfileCache(s.pluginRoot).failedSessions.bad);
  } finally {
    s.restore();
  }
});

// ---- item 7: locking ----------------------------------------------------------------------
test("two processes incrementing the counter lose no updates", () => {
  const base = mkTemp("mm-u4l-");
  try {
    const script = path.join(base, "child.js");
    fs.writeFileSync(
      script,
      `const { increment } = require(${JSON.stringify(path.join(DIST, "capture", "sessionCounter.js"))});
const [root, tag] = process.argv.slice(2);
for (let i = 0; i < 20; i++) increment(root, tag + i);`,
      "utf8",
    );
    const root = path.join(base, "plugin");
    const { spawn } = require("child_process");
    const run = (tag) => new Promise((res) => spawn(process.execPath, [script, root, tag], { stdio: "inherit" }).on("exit", res));
    return Promise.all([run("a"), run("b")]).then((codes) => {
      assert.deepEqual(codes, [0, 0]);
      const { getCount } = require("../dist/capture/sessionCounter.js");
      assert.equal(getCount(root), 40);
    }).finally(() => rmTemp(base));
  } catch (e) {
    rmTemp(base);
    throw e;
  }
});

test("withLock breaks a stale lock and releases afterwards", () => {
  const { withLock } = require("../dist/fileLock.js");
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
  const { withLock } = require("../dist/fileLock.js");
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

// ======================= review round 2 (H1, M1-M7, LOW) ====================================
const { isSkillReadDenied } = require("../dist/privacy.js");
const { updateCacheDetailed } = require("../dist/capture/incrementalCache.js");

// ---- H1: Codex apply_patch / shell ---------------------------------------------------------
function codexEvents(payload, deny = ["**/.env", "**/*.env*"]) {
  const n = normalizeTranscriptLine(codexLine(payload));
  if (!n) return [];
  return filterTranscriptEvent({ role: "assistant", content: n.content }, "s", "full", deny, "/home/u/.claude");
}
const patchOf = (file) => "*** Begin Patch\n*** Add File: " + file + "\n+KEY=" + secret() + "\n*** End Patch";
const applyPatchCall = (patch) => ({ type: "function_call", name: "apply_patch", call_id: "c", arguments: JSON.stringify({ input: patch }) });

test("Codex apply_patch to a denied path stores nothing; allowed path is stored", () => {
  assert.equal(codexEvents(applyPatchCall(patchOf("/proj/.env"))).length, 0);
  const ok = codexEvents(applyPatchCall(patchOf("/home/u/.claude/agents/a.md")));
  assert.equal(ok.length, 1);
  assert.ok(!JSON.stringify(ok[0].toolInput).includes(secret()));
});

test("Codex apply_patch checks Update, Delete and Move to headers and drops unparseable patches", () => {
  const mv = "*** Begin Patch\n*** Update File: /proj/a.ts\n*** Move to: /proj/.env\n*** End Patch";
  assert.equal(codexEvents(applyPatchCall(mv)).length, 0);
  assert.equal(codexEvents(applyPatchCall("*** Begin Patch\n*** Delete File: /proj/.env\n*** End Patch")).length, 0);
  assert.equal(codexEvents(applyPatchCall("garbage without headers")).length, 0);
  assert.equal(codexEvents({ type: "function_call", name: "apply_patch", arguments: "{}" }).length, 0);
});

test("Codex custom_tool_call apply_patch is handled like function_call", () => {
  assert.equal(codexEvents({ type: "custom_tool_call", name: "apply_patch", call_id: "c", input: patchOf("/proj/.env") }).length, 0);
  assert.equal(codexEvents({ type: "custom_tool_call", name: "apply_patch", call_id: "c", input: patchOf("/home/u/.claude/agents/ok.md") }).length, 1);
});

test("Codex shell command text is scrubbed in full mode", () => {
  const [ev] = codexEvents({ type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["bash", "-lc", "echo " + secret()] }) });
  assert.ok(!JSON.stringify(ev.toolInput).includes(secret()));
});

// ---- M1: skill path deny normalization -----------------------------------------------------
test("skill deny check resolves .. segments and fails closed on names containing ..", () => {
  const root = "/home/u/.claude";
  const deny = ["Users/me/client/**"];
  assert.equal(isSkillReadDenied("/Users/me/x/../client/skills/foo/SKILL.md", deny, root, "linux"), true);
  assert.equal(isSkillReadDenied("/Users/me/ok/skills/foo/SKILL.md", deny, root, "linux"), false);
  // matchGlob refuses any ".." substring, so a my..dir path cannot be matched: denied rather than fail open
  assert.equal(isSkillReadDenied("/Users/me/my..dir/skills/foo/SKILL.md", deny, root, "linux"), true);
});

test("skill deny check handles win32 paths and case-insensitive platforms", () => {
  const root = "/home/u/.claude";
  assert.equal(isSkillReadDenied("C:\\Users\\me\\private\\skills\\foo\\SKILL.md", ["**/private/**"], root, "win32"), true);
  assert.equal(isSkillReadDenied("/Users/me/PRIVATE/skills/foo/SKILL.md", ["**/private/**"], root, "darwin"), true);
  assert.equal(isSkillReadDenied("/Users/me/PRIVATE/skills/foo/SKILL.md", ["**/private/**"], root, "linux"), false);
  assert.equal(isSkillReadDenied("/Users/me/ok/skills/foo/SKILL.md", ["**/private/**"], root, "darwin"), false);
});

// ---- M2 / M3 / LOW: scrubbing order, sensitive keys, __proto__ ------------------------------
test("a token straddling the size budget is scrubbed before truncation", () => {
  const tok = "ghp_" + "A".repeat(30) + "B".repeat(6);
  const cmd = "x".repeat(20000 - 30) + " " + tok;
  const [ev] = filterTranscriptEvent(assistant([toolUse("Bash", { command: cmd })]), "s", "full", [], "/root");
  assert.ok(!ev.toolInput.command.includes("ghp_"));
  assert.ok(!ev.toolInput.command.includes("AAAAAAAA"));
});

test("sensitive keys redact their values and secret-shaped keys are scrubbed", () => {
  const input = {
    env: { API_KEY: "plainvalue123456", nested: { Password: { a: 1 } } },
    headers: { Authorization: "Basic abcdef", Cookie: "sid=12345678" },
  };
  input.env[secret()] = "1";
  const [ev] = filterTranscriptEvent(assistant([toolUse("X", input)]), "s", "full", [], "/root");
  const out = JSON.stringify(ev.toolInput);
  assert.ok(!out.includes("plainvalue123456"));
  assert.ok(!out.includes("Basic abcdef"));
  assert.ok(!out.includes("sid=12345678"));
  assert.ok(!out.includes(secret()));
  assert.ok(!out.includes('"a":1'));
});

test("a __proto__ key in tool input cannot replace the output prototype", () => {
  const input = JSON.parse('{"__proto__":{"command":"hello"},"x":"y"}');
  const [ev] = filterTranscriptEvent(assistant([toolUse("Bash", input)]), "s", "full", [], "/root");
  assert.equal(Object.getPrototypeOf(ev.toolInput), Object.prototype);
  assert.equal(ev.toolInput.command, undefined);
  assert.equal(ev.toolInput.x, "y");
});

// ---- M4: header fields, purge, changed flag ------------------------------------------------
test("turning mistakeTracking off purges cached mistakes, derived files, and reports a change", async () => {
  const s = setupCache({ transcripts: "redacted", mistakeTracking: true });
  try {
    const user = (t) => JSON.stringify({ type: "user", message: { role: "user", content: t } }) + "\n";
    const result = JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } }) + "\n";
    const call = JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "rm -rf build" } }] } }) + "\n";
    const pii = "jane.doe" + "@example.com";
    fs.writeFileSync(path.join(s.dir, "a.jsonl"),
      call + result + user("No, that's wrong. Don't delete build, my email is " + pii + ", use npm run clean instead"), "utf8");
    await updateCache(s.pluginRoot, s.claudeRoot);
    // The mistake (with its correction text) must really be captured before the toggle
    const before = readProfileCache(s.pluginRoot).sessions.a.mistakeEvents;
    assert.ok(before.length > 0, "fixture must produce a mistake event");
    assert.equal(before[0].kind, "user-correction", JSON.stringify(before));
    const data = path.join(s.pluginRoot, "data");
    const seeded = ["improve-context-r1-x.json", "improve-context-r1-x.txt", "profile.json.corrupt", ".profile.json.deadbeef.tmp"].map((f) => path.join(data, f));
    for (const f of seeded) fs.writeFileSync(f, "{}", "utf8");
    s.setRead({ mistakeTracking: false });
    const r = await updateCacheDetailed(s.pluginRoot, s.claudeRoot);
    assert.equal(r.changed, true);
    const p = readProfileCache(s.pluginRoot).sessions.a;
    assert.deepEqual(p.mistakeEvents ?? [], []);
    for (const f of seeded) assert.ok(!fs.existsSync(f), f);
    assert.ok(!JSON.stringify(readProfileCache(s.pluginRoot)).includes("jane.doe"));
    assert.ok(!JSON.stringify(readProfileCache(s.pluginRoot)).includes("npm run clean"));
    const again = await updateCacheDetailed(s.pluginRoot, s.claudeRoot);
    assert.equal(again.changed, false);
  } finally {
    s.restore();
  }
});

test("sessionEnd reruns analysis when the cache changed with zero new sessions", () => {
  const src = fs.readFileSync(path.join(DIST, "hooks", "sessionEnd.js"), "utf8");
  assert.ok(/updateCacheDetailed/.test(src));
  assert.ok(!/if \(newSessions > 0\)/.test(src));
});

// ---- M7: history preserved, eviction by cap -------------------------------------------------
test("a session whose transcript vanished stays cached; the 501st newest evicts the oldest", async () => {
  const s = setupCache({ transcripts: "redacted" });
  try {
    for (let i = 0; i < 3; i++) fs.writeFileSync(path.join(s.dir, `s${i}.jsonl`), txLine("git status"), "utf8");
    await updateCache(s.pluginRoot, s.claudeRoot);
    fs.unlinkSync(path.join(s.dir, "s0.jsonl"));
    await updateCache(s.pluginRoot, s.claudeRoot);
    assert.ok(readProfileCache(s.pluginRoot).sessions.s0);
    for (let i = 0; i < 501; i++) {
      const f = path.join(s.dir, `n${i}.jsonl`);
      fs.writeFileSync(f, txLine("git status"), "utf8");
      const t = new Date(Date.now() - (600 - i) * 1000);
      fs.utimesSync(f, t, t);
    }
    await updateCache(s.pluginRoot, s.claudeRoot);
    const ids = Object.keys(readProfileCache(s.pluginRoot).sessions);
    assert.equal(ids.length, 500);
    assert.ok(!ids.includes("n0"));
    assert.ok(ids.includes("n500"));
  } finally {
    s.restore();
  }
});

// ---- M5 / M6: lock races, live holder, timeouts ---------------------------------------------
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
  const { withLock } = require("../dist/fileLock.js");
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
  const { withLock } = require("../dist/fileLock.js");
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
  const { withLock } = require("../dist/fileLock.js");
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

test("updateCache skips quietly when the cache lock is held", async () => {
  const s = setupCache({ transcripts: "redacted" });
  const child = require("child_process").spawn(process.execPath, ["-e", "setTimeout(()=>{},30000)"], { stdio: "ignore" });
  try {
    fs.writeFileSync(path.join(s.dir, "a.jsonl"), txLine("git status"), "utf8");
    fs.mkdirSync(path.join(s.pluginRoot, "data"), { recursive: true });
    fs.writeFileSync(path.join(s.pluginRoot, "data", "profile.json.lock"), JSON.stringify({ pid: child.pid, ts: Date.now(), nonce: "n" }), "utf8");
    const r = await updateCacheDetailed(s.pluginRoot, s.claudeRoot, { lockTimeoutMs: 150 });
    assert.deepEqual(r, { newSessions: 0, changed: false });
  } finally {
    child.kill();
    s.restore();
  }
});

// ---- LOW: failed-session fingerprints -------------------------------------------------------
test("trimming failedSessions also drops their fingerprints", async () => {
  const s = setupCache({ transcripts: "redacted" });
  try {
    for (let i = 0; i < 205; i++) fs.mkdirSync(path.join(s.dir, `f${i}.jsonl`));
    await updateCache(s.pluginRoot, s.claudeRoot);
    const c = readProfileCache(s.pluginRoot);
    assert.equal(Object.keys(c.failedSessions).length, 200);
    for (const id of Object.keys(c.fingerprints)) assert.ok(c.sessions[id] || c.failedSessions[id], id);
  } finally {
    s.restore();
  }
});

// ======================= review round 3 ====================================================
const ROOT = "/home/u/.claude";
const bashCall = (cmd) => assistant([toolUse("Bash", { command: cmd })]);
const run = (block, deny = ["**/.env", "**/*.env*"]) =>
  filterTranscriptEvent({ role: "assistant", content: [block] }, "s", "full", deny, ROOT);
const heredoc = (body) => "apply_patch <<'EOF'\n" + body + "\nEOF";
const okPatch = "*** Begin Patch\n*** Add File: " + ROOT + "/agents/ok.md\n+hi\n*** End Patch";

test("patches are detected by content in shell heredocs, shell_command strings and Bash", () => {
  const dotenv = "*** Begin Patch\n*** Add File: " + ROOT + "/.env\n+DB_PASSWORD=" + secret() + "\n*** End Patch";
  assert.equal(run(toolUse("shell", { command: ["bash", "-lc", heredoc(dotenv)] })).length, 0);
  assert.equal(run(toolUse("shell_command", { command: heredoc(dotenv) })).length, 0);
  assert.equal(run(toolUse("Bash", { command: heredoc(dotenv) })).length, 0);
  // other tools keep the event but the patch text is redacted
  const other = run(toolUse("Whatever", { nested: { deep: [heredoc(dotenv)] } }));
  assert.equal(other.length, 1);
  assert.ok(!JSON.stringify(other[0].toolInput).includes(".env"));
  assert.equal(run({ type: "tool_use", name: "apply_patch", input: { input: dotenv } }).length, 0);
  // an allowed patch inside a heredoc is kept (and scrubbed)
  assert.equal(run(toolUse("Bash", { command: heredoc(okPatch) })).length, 1);
  // a Begin Patch with no parseable header is dropped
  assert.equal(run(toolUse("Bash", { command: heredoc("*** Begin Patch\n*** End Patch") })).length, 0);
});

test("malformed patch headers fail closed", () => {
  const bad = [" *** Add File: " + ROOT + "/.env", "***  Add File: " + ROOT + "/.env", "*** Add File:\t" + ROOT + "/.env", "*** Add Fil: " + ROOT + "/.env"];
  for (const h of bad) {
    const patch = "*** Begin Patch\n*** Add File: " + ROOT + "/agents/ok.md\n+x\n" + h + "\n+KEY=1\n*** End Patch";
    assert.equal(codexEvents(applyPatchCall(patch)).length, 0, JSON.stringify(h));
  }
  // End of File markers inside a valid patch are not headers
  const eof = "*** Begin Patch\n*** Update File: " + ROOT + "/agents/ok.md\n@@\n-a\n+b\n*** End of File\n*** End Patch";
  assert.equal(codexEvents(applyPatchCall(eof)).length, 1);
});

test("patch targets get the same confinement as Claude Edit: relative and outside-root paths are dropped", () => {
  assert.equal(codexEvents(applyPatchCall(patchOf("src/a.ts"))).length, 0);
  assert.equal(codexEvents(applyPatchCall(patchOf("/proj/src/a.ts"))).length, 0);
  assert.equal(codexEvents(applyPatchCall(patchOf(ROOT + "/agents/a.md"))).length, 1);
});

test("sensitive key matching is anchored to key segments", () => {
  const yes = ["password", "API_KEY", "access_token", "x-auth-token", "Authorization", "cookie", "client_secret", "passwd", "private_key"];
  const no = ["author", "max_tokens", "bypass", "compass", "isPrivate", "command"];
  const input = {};
  for (const k of [...yes, ...no]) input[k] = "val-" + k;
  const [ev] = filterTranscriptEvent(assistant([toolUse("X", input)]), "s", "full", [], "/root");
  for (const k of yes) assert.equal(ev.toolInput[k], "[REDACTED]", k);
  for (const k of no) assert.equal(ev.toolInput[k], "val-" + k, k);
});

test("sessionEnd recomputes analysis and drops mistake text when mistakeTracking is turned off", async () => {
  const s = setupCache({ transcripts: "full", mistakeTracking: true });
  const prevSession = process.env.CLAUDE_SESSION_ID;
  process.env.CLAUDE_SESSION_ID = "cur";
  const log = console.log;
  try {
    fs.mkdirSync(path.join(s.claudeRoot, "agents"), { recursive: true });
    fs.writeFileSync(path.join(s.claudeRoot, "agents", "rev.md"), "---\nname: rev\ntools: Read\n---\n# Rev\nReview code.\n", "utf8");
    const L = (o) => JSON.stringify(o) + "\n";
    const pii = "123-45" + "-6789";
    fs.writeFileSync(path.join(s.dir, "a.jsonl"),
      L({ type: "assistant", message: { role: "assistant", content: [toolUse("Agent", { subagent_type: "rev", prompt: "x" })] } }) +
      L({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "done" }] } }) +
      L({ type: "user", message: { role: "user", content: "No, that's wrong. Don't do that, my SSN is " + pii + ", use the other approach instead" } }), "utf8");
    const { sessionEnd } = require("../dist/hooks/sessionEnd.js");
    const analysisPath = path.join(s.pluginRoot, "data", "analysis.json");
    const mentions = () => fs.existsSync(analysisPath) && fs.readFileSync(analysisPath, "utf8").includes(pii);
    console.log = () => {};
    await sessionEnd(s.pluginRoot, s.claudeRoot);
    assert.equal(mentions(), true, "fixture must surface the text in analysis before the toggle");
    s.setRead({ mistakeTracking: false });
    await sessionEnd(s.pluginRoot, s.claudeRoot);
    assert.equal(mentions(), false);
  } finally {
    console.log = log;
    if (prevSession === undefined) delete process.env.CLAUDE_SESSION_ID; else process.env.CLAUDE_SESSION_ID = prevSession;
    s.restore();
  }
});

// ======================= review round 4 ====================================================
test("camelCase sensitive keys are redacted; look-alike keys are not", () => {
  const yes = ["accessToken", "clientSecret", "refreshToken", "dbPassword", "sessionToken", "apiKey", "privateKey"];
  const no = ["author", "max_tokens", "bypass", "compass", "isPrivate", "command", "maxTokens"];
  const input = {};
  for (const k of [...yes, ...no]) input[k] = "val-" + k;
  const [ev] = filterTranscriptEvent(assistant([toolUse("X", input)]), "s", "full", [], "/root");
  for (const k of yes) assert.equal(ev.toolInput[k], "[REDACTED]", k);
  for (const k of no) assert.equal(ev.toolInput[k], "val-" + k, k);
});

test("a patch hidden after the string-count cap is still dropped for patch-capable tools", () => {
  const dotenv = "*** Begin Patch\n*** Add File: " + ROOT + "/.env\n+K=" + secret() + "\n*** End Patch";
  const strings = Array.from({ length: 2100 }, () => "x");
  assert.equal(run(toolUse("Bash", { parts: [...strings, dotenv] })).length, 0);
  assert.equal(run(toolUse("shell", { command: ["bash", ...strings, dotenv] })).length, 0);
});

test("non-patch tools keep their event, with patch-looking strings redacted", () => {
  const prompt = "*** Update the README file";
  const [ev] = run(toolUse("Agent", { subagent_type: "rev", prompt }));
  assert.equal(ev.agentId, "rev");
  assert.ok(!JSON.stringify(ev.toolInput).includes("README"));
  const quoted = "*** Begin Patch\n*** Add File: " + ROOT + "/.env\n+K=" + secret() + "\n*** End Patch";
  const [ev2] = run(toolUse("Task", { subagent_type: "rev", prompt: "apply this:\n" + quoted }));
  assert.equal(ev2.agentId, "rev");
  assert.ok(!JSON.stringify(ev2.toolInput).includes(".env"));
  const [ev3] = run(toolUse("Write", { file_path: ROOT + "/agents/n.md", content: "***Add tests first***\nbody" }));
  assert.ok(!JSON.stringify(ev3.toolInput).includes("tests first"));
  assert.equal(ev3.toolInput.file_path, ROOT + "/agents/n.md");
  // redacted mode stores no content at all but keeps the metadata
  const [ev4] = filterTranscriptEvent({ role: "assistant", content: [toolUse("Agent", { subagent_type: "rev", prompt })] }, "s", "redacted", [], ROOT);
  assert.equal(ev4.agentId, "rev");
  assert.equal(ev4.toolInput, undefined);
});
