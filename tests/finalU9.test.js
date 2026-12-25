"use strict";
// U9: manifest lock, migrated-backup rebase, privacy extension shape, legacy suggestions, privacy purge.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { writeWithBackup, readManifest } = require("../dist/rollback/writer.js");
const { rollbackFile } = require("../dist/rollback/rollback.js");
const { ensurePersistentData } = require("../dist/runtime.js");
const { filterTranscriptEvent } = require("../dist/privacy.js");
const { listImprovements, approveImprovement, rejectImprovement } = require("../dist/improve/improver.js");
const { updateCache } = require("../dist/capture/incrementalCache.js");
const { sha256 } = require("../dist/security.js");
const { mkTemp, rmTemp, setupProjectClaudeMd, CLAUDEMD_CFG, mkPluginRoot } = require("./_setup.js");

const ROOT = path.resolve(__dirname, "..");

function runChild(env, file, content, runId) {
  const code = `
    const { writeWithBackup } = require(${JSON.stringify(path.join(ROOT, "dist/rollback/writer.js"))});
    const cfg = ${JSON.stringify(CLAUDEMD_CFG)};
    writeWithBackup(process.argv[1], process.argv[2], process.argv[3], cfg, process.env.MM_PLUGIN)
      .then((r) => { console.log(JSON.stringify(r)); });`;
  return new Promise((resolve) => {
    const c = spawn(process.execPath, ["-e", code, file, content, runId], { env: { ...process.env, ...env } });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.on("close", () => resolve(JSON.parse(out.trim().split("\n").pop())));
  });
}

// ---- 1: manifest lock ----------------------------------------------------------------------
test("concurrent writeWithBackup processes keep every manifest entry and restorable backup", async () => {
  const project = setupProjectClaudeMd("ORIG\n");
  const pluginRoot = mkPluginRoot();
  const home = mkTemp("mm-u9home-");
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const files = [];
    for (let i = 0; i < 6; i++) {
      const f = path.join(home, ".claude", "agents", `a${i}.md`);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, `---\nname: a${i}\ndescription: d\n---\nold${i}\n`);
      files.push(f);
    }
    const env = { HOME: home, CLAUDE_PROJECT_DIR: project.projectRoot, MM_PLUGIN: pluginRoot };
    const results = await Promise.all(files.map((f, i) =>
      runChild(env, f, `---\nname: a${i}\ndescription: d\n---\nnew${i}\n`, `run-${i}`)));
    for (const r of results) assert.ok(r.ok, JSON.stringify(r));
    const entries = Object.values(readManifest(pluginRoot).entries);
    assert.equal(entries.length, 6);
    for (let i = 0; i < 6; i++) {
      const res = await rollbackFile(pluginRoot, files[i]);
      assert.ok(res.ok, res.error);
      assert.match(fs.readFileSync(files[i], "utf8"), new RegExp(`old${i}`));
    }
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    rmTemp(home);
    rmTemp(pluginRoot);
    project.restore();
  }
});

test("a held manifest lock makes writeWithBackup and rollbackFile return ok:false without writing", async () => {
  const project = setupProjectClaudeMd("ORIG\n");
  const pluginRoot = mkPluginRoot();
  try {
    const first = await writeWithBackup(project.target, "ONE\n", "r1", CLAUDEMD_CFG, pluginRoot);
    assert.ok(first.ok, first.error);
    const lock = path.join(pluginRoot, "backups", ".manifest.lock");
    // Fresh lock owned by a live pid (this process, different nonce): must time out, not be broken
    fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid, ts: Date.now(), nonce: "x" }));
    const t0 = Date.now();
    const w = await writeWithBackup(project.target, "TWO\n", "r2", CLAUDEMD_CFG, pluginRoot);
    assert.equal(w.ok, false);
    assert.match(w.error, /manifest/i);
    assert.ok(Date.now() - t0 < 20000);
    assert.equal(fs.readFileSync(project.target, "utf8"), "ONE\n");
    const rb = await rollbackFile(pluginRoot, project.relPath);
    assert.equal(rb.ok, false);
    assert.equal(fs.readFileSync(project.target, "utf8"), "ONE\n");
    fs.unlinkSync(lock);
    assert.ok((await rollbackFile(pluginRoot, project.relPath)).ok);
  } finally {
    rmTemp(pluginRoot);
    project.restore();
  }
});

// ---- 2: migration rebases backup paths -----------------------------------------------------
test("migrated manifest entries are rebased and rollback works after the old version dir is removed", async () => {
  const project = setupProjectClaudeMd("ORIG\n");
  const base = mkTemp("mm-u9mig-");
  try {
    const parent = path.join(base, "cache", "pub", "metamorph");
    const oldRoot = path.join(parent, "1.0.0");
    const newRoot = path.join(parent, "1.1.0");
    for (const r of [oldRoot, newRoot]) {
      fs.mkdirSync(path.join(r, ".claude-plugin"), { recursive: true });
      fs.writeFileSync(path.join(r, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "metamorph" }));
    }
    fs.writeFileSync(path.join(oldRoot, "config.jsonc"), JSON.stringify(CLAUDEMD_CFG));
    const w = await writeWithBackup(project.target, "NEW\n", "run-m", CLAUDEMD_CFG, oldRoot);
    assert.ok(w.ok, w.error);
    const dataRoot = path.join(base, "data", "pub-metamorph");
    ensurePersistentData(newRoot, dataRoot);
    const [entry] = Object.values(readManifest(dataRoot).entries);
    assert.ok(entry.backupPath.startsWith(path.join(dataRoot, "backups")), entry.backupPath);
    fs.rmSync(oldRoot, { recursive: true, force: true });
    fs.writeFileSync(path.join(dataRoot, "config.jsonc"), JSON.stringify(CLAUDEMD_CFG));
    const r = await rollbackFile(dataRoot, project.relPath);
    assert.ok(r.ok, r.error);
    assert.equal(fs.readFileSync(project.target, "utf8"), "ORIG\n");
  } finally {
    rmTemp(base);
    project.restore();
  }
});

test("a missing backup fails closed and never borrows or deletes another entry's same-named backup", async () => {
  const project = setupProjectClaudeMd("PROJECT-CURRENT\n");
  const pluginRoot = mkPluginRoot();
  const home = mkTemp("mm-u9home2-");
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  try {
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
    const globalFile = path.join(home, ".claude", "CLAUDE.md");
    fs.writeFileSync(globalFile, "GLOBAL-NOW\n");
    const gBak = path.join(pluginRoot, "backups", "CLAUDE.md.metamorph-bak");
    fs.mkdirSync(path.dirname(gBak), { recursive: true });
    fs.writeFileSync(gBak, "GLOBAL-PERSONAL\n");
    const target = fs.realpathSync(project.target);
    fs.writeFileSync(path.join(pluginRoot, "backups", "manifest.json"), JSON.stringify({ entries: {
      "CLAUDE.md": { originalPath: globalFile, backupPath: gBak, runId: "g", timestamp: "2026-01-01T00:00:00Z", writtenChecksum: sha256("GLOBAL-NOW\n") },
      ".claude/CLAUDE.md": { originalPath: target, backupPath: "/gone/old-version/backups/.claude/CLAUDE.md.metamorph-bak", runId: "p", timestamp: "2026-01-02T00:00:00Z", writtenChecksum: "y" },
    } }));
    const r = await rollbackFile(pluginRoot, ".claude/CLAUDE.md");
    assert.equal(r.ok, false);
    assert.equal(fs.readFileSync(target, "utf8"), "PROJECT-CURRENT\n");
    assert.ok(fs.existsSync(gBak));
    const g = await rollbackFile(pluginRoot, "CLAUDE.md");
    assert.ok(g.ok, g.error);
    assert.equal(fs.readFileSync(globalFile, "utf8"), "GLOBAL-PERSONAL\n");
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    rmTemp(home);
    rmTemp(pluginRoot);
    project.restore();
  }
});

test("restoring never unlinks a backup another entry references via a different spelling", async () => {
  const project = setupProjectClaudeMd("ORIG\n");
  const pluginRoot = mkPluginRoot();
  try {
    assert.ok((await writeWithBackup(project.target, "NEW\n", "r", CLAUDEMD_CFG, pluginRoot)).ok);
    const m = readManifest(pluginRoot);
    const [[key, e]] = Object.entries(m.entries);
    m.entries["alias"] = { ...e, backupPath: path.dirname(e.backupPath) + path.sep + "." + path.sep + path.basename(e.backupPath) };
    fs.writeFileSync(path.join(pluginRoot, "backups", "manifest.json"), JSON.stringify(m));
    assert.ok((await rollbackFile(pluginRoot, key)).ok);
    assert.ok(fs.existsSync(e.backupPath));
  } finally {
    rmTemp(pluginRoot);
    project.restore();
  }
});

test("an ELOCKTIMEOUT thrown inside the locked section is not reported as 'nothing was written'", () => {
  const pluginRoot = mkTemp("mm-u9lk-");
  try {
    const { withManifestLock } = require("../dist/rollback/writer.js");
    assert.throws(() => withManifestLock(pluginRoot, () => {
      const err = new Error("inner");
      err.code = "ELOCKTIMEOUT";
      throw err;
    }), /inner/);
  } finally {
    rmTemp(pluginRoot);
  }
});

// ---- 3: privacy extension shape ------------------------------------------------------------
test("redacted mode stores no token fragment as a file extension", () => {
  const token = "sk" + "-" + "live" + "abcdef1234567890";
  const mk = (name, input) => ({ role: "assistant", content: [{ type: "tool_use", name, input }] });
  const run = (name, input) => filterTranscriptEvent(mk(name, input), "s", "redacted", [], "/tmp/none")[0];
  const curl = run("Bash", { command: `curl https://example.com -H Authorization:Bearer_${token}` });
  assert.equal(JSON.stringify(curl).includes(token), false);
  assert.deepEqual(curl.fileExtensions, []);
  assert.deepEqual(run("Bash", { command: "cat src/app.ts" }).fileExtensions, [".ts"]);
  assert.deepEqual(run("Read", { file_path: "/tmp/none/a/b.test.js" }).fileExtensions, [".js"]);
  assert.deepEqual(run("Read", { file_path: "/tmp/none/a/weird.not an ext!" }).fileExtensions, []);
});

// ---- 4: legacy suggestions -----------------------------------------------------------------
test("legacy .diff suggestions are listed, rejectable, and approve fails with a regenerate message", async () => {
  const root = mkTemp("mm-u9leg-");
  try {
    const dir = path.join(root, "suggestions");
    fs.mkdirSync(dir, { recursive: true });
    const id = "run-2026-01-01-agent1";
    fs.writeFileSync(path.join(dir, `${id}.diff`), "old diff");
    assert.match(listImprovements(root), /legacy suggestion \(old format\): re-run prepare/);
    await assert.rejects(approveImprovement(root, path.join(root, "claude"), id), /old format[\s\S]*re-run prepare/);
    assert.ok(fs.existsSync(path.join(dir, `${id}.diff`)));
    await rejectImprovement(root, id);
    assert.equal(fs.existsSync(path.join(dir, `${id}.diff`)), false);
    assert.match(listImprovements(root), /No pending suggestions/);
  } finally {
    rmTemp(root);
  }
});

// ---- 5: privacy change purges proposals ----------------------------------------------------
test("a privacy mode change removes patches, legacy proposals and pending suggestions", async () => {
  const base = mkTemp("mm-u9pur-");
  const prevHome = process.env.HOME;
  try {
    const pluginRoot = path.join(base, "plugin");
    const claudeRoot = path.join(base, "claude");
    fs.mkdirSync(pluginRoot, { recursive: true });
    fs.mkdirSync(path.join(claudeRoot, "projects", "p1"), { recursive: true });
    const cfg = (t) => JSON.stringify({ read: { trackCursor: false, trackCodex: false, mistakeTracking: false, transcripts: t } });
    process.env.HOME = base;
    fs.writeFileSync(path.join(pluginRoot, "config.jsonc"), cfg("full"));
    await updateCache(pluginRoot, claudeRoot);
    const seeded = [
      ["data", "patch-run-1-a.json"], ["data", "proposed-run-1-a.md"],
      ["suggestions", "run-1-a.record.json"], ["suggestions", "run-1-a.diff"],
    ].map(([d, n]) => path.join(pluginRoot, d, n));
    for (const f of seeded) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, "x");
    }
    fs.writeFileSync(path.join(pluginRoot, "config.jsonc"), cfg("redacted"));
    await updateCache(pluginRoot, claudeRoot);
    for (const f of seeded) assert.equal(fs.existsSync(f), false, f);
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    rmTemp(base);
  }
});

test("secret-looking command tokens store no extension; common extensions still work", () => {
  const run = (command) => filterTranscriptEvent({ role: "assistant", content: [{ type: "tool_use", name: "Bash", input: { command } }] }, "s", "redacted", [], "/tmp/none")[0].fileExtensions;
  assert.deepEqual(run("echo " + "ghp" + "_abcdEFGH.ABCDEFGHIJ"), []);
  assert.deepEqual(run("echo secretpass.Q9z8"), []);
  assert.deepEqual(run("cat a.ts b.json c.mjs d.md e.py f.gz g.yml h.php").sort(), [".gz", ".json", ".md", ".mjs", ".php", ".py", ".ts", ".yml"]);
});
