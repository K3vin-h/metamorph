"use strict";
// U10: whole-branch gate review fixes.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { writeWithBackup, readManifest } = require("../dist/rollback/writer.js");
const { rollbackFile } = require("../dist/rollback/rollback.js");
const { ensurePersistentData } = require("../dist/runtime.js");
const { isReadDenied, checkReadPermission } = require("../dist/permissions.js");
const { withLock } = require("../dist/fileLock.js");
const { mkTemp, rmTemp, setupProjectClaudeMd, setupAgent, seedV1, CLAUDEMD_CFG, mkPluginRoot } = require("./_setup.js");

function withHome(fn) {
  return async () => {
    const home = mkTemp("mm-u10home-");
    const prev = process.env.HOME;
    process.env.HOME = home;
    try {
      await fn(fs.realpathSync(home));
    } finally {
      if (prev === undefined) delete process.env.HOME; else process.env.HOME = prev;
      rmTemp(home);
    }
  };
}

// ---- H1: no basename fallback ---------------------------------------------------------------
test("rollback of a skill with no backup never restores another skill with the same basename", withHome(async (home) => {
  const pluginRoot = mkPluginRoot();
  try {
    const a = path.join(home, ".claude", "skills", "a", "SKILL.md");
    const c = path.join(home, ".claude", "skills", "c", "SKILL.md");
    for (const f of [a, c]) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, "orig\n"); }
    assert.ok((await writeWithBackup(a, "written\n", "r1", CLAUDEMD_CFG, pluginRoot)).ok);
    fs.writeFileSync(a, "my manual edit\n");
    const r = await rollbackFile(pluginRoot, "skills/c/SKILL.md");
    assert.equal(r.ok, false);
    assert.match(r.error, /No backup found/);
    assert.equal(fs.readFileSync(a, "utf8"), "my manual edit\n");
    assert.equal(fs.readFileSync(c, "utf8"), "orig\n");
    // a bare basename is only a hint, never a restore
    const h = await rollbackFile(pluginRoot, "SKILL.md");
    assert.equal(h.ok, false);
    assert.match(h.error, /skills[\\/]a[\\/]SKILL\.md/);
    assert.equal(fs.readFileSync(a, "utf8"), "my manual edit\n");
    // the exact key still restores, once the file is again what metamorph wrote
    fs.writeFileSync(a, "written\n");
    assert.ok((await rollbackFile(pluginRoot, "skills/a/SKILL.md")).ok);
    assert.equal(fs.readFileSync(a, "utf8"), "orig\n");
  } finally {
    rmTemp(pluginRoot);
  }
}));

// ---- rollbackRun: entry replaced between selection and restore ------------------------------
test("rollbackFile refuses an entry whose run or backup changed since it was selected", withHome(async (home) => {
  const pluginRoot = mkPluginRoot();
  try {
    const a = path.join(home, ".claude", "skills", "a", "SKILL.md");
    fs.mkdirSync(path.dirname(a), { recursive: true });
    fs.writeFileSync(a, "v0\n");
    assert.ok((await writeWithBackup(a, "v1\n", "run-old", CLAUDEMD_CFG, pluginRoot)).ok);
    const selected = Object.values(readManifest(pluginRoot).entries)[0];
    assert.ok((await writeWithBackup(a, "v2\n", "run-new", CLAUDEMD_CFG, pluginRoot)).ok);
    const r = await rollbackFile(pluginRoot, "skills/a/SKILL.md", { runId: selected.runId, backupPath: selected.backupPath });
    assert.equal(r.ok, false);
    assert.match(r.error, /entry changed during rollback/);
    assert.equal(fs.readFileSync(a, "utf8"), "v2\n");
  } finally {
    rmTemp(pluginRoot);
  }
}));

// ---- deny globs fail closed everywhere -----------------------------------------------------
const ROOT = "/Users/me/.claude";
const DENY = ["**/.env*", "**/credentials*", "agents/private*"];

test("isReadDenied fails closed on '..' names and folds case on case-insensitive platforms", () => {
  assert.equal(isReadDenied(ROOT + "/projects/x/.env..bak", DENY, ROOT, "linux"), true);
  assert.equal(isReadDenied(ROOT + "/projects/x/.ENV", DENY, ROOT, "darwin"), true);
  assert.equal(isReadDenied(ROOT + "/projects/x/Credentials.json", DENY, ROOT, "win32"), true);
  assert.equal(isReadDenied(ROOT + "/projects/x/Credentials.json", DENY, ROOT, "linux"), false);
  assert.equal(isReadDenied(ROOT + "/agents/architect.md", DENY, ROOT, "darwin"), false);
});

test("checkReadPermission denies '..' names but allows legit files and still rejects outside the root", () => {
  assert.equal(checkReadPermission(ROOT + "/projects/x/.env..bak", DENY, ROOT), false);
  assert.equal(checkReadPermission(ROOT + "/agents/architect.md", DENY, ROOT), true);
  assert.equal(checkReadPermission("/etc/passwd", DENY, ROOT), false);
});

// ---- backup referenced by another entry is not deleted on supersede -------------------------
test("a superseded backup that another entry still references is kept", withHome(async (home) => {
  const pluginRoot = mkPluginRoot();
  try {
    const a = path.join(home, ".claude", "skills", "a", "SKILL.md");
    fs.mkdirSync(path.dirname(a), { recursive: true });
    fs.writeFileSync(a, "v0\n");
    assert.ok((await writeWithBackup(a, "v1\n", "r1", CLAUDEMD_CFG, pluginRoot)).ok);
    const m = readManifest(pluginRoot);
    const [[key, e]] = Object.entries(m.entries);
    m.entries.other = { ...e, originalPath: path.join(home, ".claude", "skills", "o", "SKILL.md"), backupPath: path.dirname(e.backupPath) + path.sep + "." + path.sep + path.basename(e.backupPath) };
    fs.writeFileSync(path.join(pluginRoot, "backups", "manifest.json"), JSON.stringify(m));
    assert.ok((await writeWithBackup(a, "v2\n", "r2", CLAUDEMD_CFG, pluginRoot)).ok);
    assert.equal(readManifest(pluginRoot).entries[key].runId, "r2");
    assert.ok(fs.existsSync(e.backupPath));
  } finally {
    rmTemp(pluginRoot);
  }
}));

// ---- fileLock: failed owner write leaves no empty lock ---------------------------------------
test("withLock removes the lock file when writing its owner record fails", () => {
  const dir = mkTemp("mm-u10lk-");
  const lock = path.join(dir, "x.lock");
  const orig = fs.writeSync;
  fs.writeSync = () => { throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); };
  try {
    assert.throws(() => withLock(lock, () => 1), /disk full/);
  } finally {
    fs.writeSync = orig;
  }
  try {
    assert.equal(fs.existsSync(lock), false);
  } finally {
    rmTemp(dir);
  }
});

// ---- validate-manifests no longer swallows errors --------------------------------------------
test("validate-manifests does not contain an empty catch", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "scripts", "validate-manifests.mjs"), "utf8");
  assert.equal(/catch\s*\{\s*(\/\/[^\n]*\n\s*)?\}/.test(src), false);
});

// ---- M2: migration never repoints an entry at another file's same-named backup ------------
test("migration keeps an entry's own bytes when the data folder already has a backup of that name", withHome(async (home) => {
  const base = mkTemp("mm-u10m2-");
  try {
    const cur = path.join(base, "cache", "pub", "metamorph", "1.2.0");
    const dataRoot = path.join(base, "data", "pub-metamorph");
    const target = path.join(home, ".claude", "CLAUDE.md");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "CURRENT\n");
    for (const [dir, bytes] of [[cur, "OWN-BYTES\n"], [dataRoot, "OTHER-BYTES\n"]]) {
      fs.mkdirSync(path.join(dir, "backups"), { recursive: true });
      fs.writeFileSync(path.join(dir, "backups", "CLAUDE.md.metamorph-bak"), bytes);
    }
    fs.writeFileSync(path.join(cur, "backups", "manifest.json"), JSON.stringify({ entries: {
      "CLAUDE.md": { originalPath: target, backupPath: path.join(cur, "backups", "CLAUDE.md.metamorph-bak"), runId: "run-own",
        timestamp: "2026-01-01T00:00:00Z", writtenChecksum: require("../dist/security.js").sha256("CURRENT\n"), existed: true },
    } }));
    ensurePersistentData(cur, dataRoot);
    assert.equal(fs.readFileSync(path.join(dataRoot, "backups", "CLAUDE.md.metamorph-bak"), "utf8"), "OTHER-BYTES\n");
    fs.writeFileSync(path.join(dataRoot, "config.jsonc"), JSON.stringify(CLAUDEMD_CFG));
    const r = await rollbackFile(dataRoot, "CLAUDE.md");
    assert.ok(r.ok, r.error);
    assert.equal(fs.readFileSync(target, "utf8"), "OWN-BYTES\n");
  } finally {
    rmTemp(base);
  }
}));

// ---- relative rollback input prefers the project-resolved match ------------------------------
test("a relative rollback path matches the current project's entry before another project's bare key", async () => {
  const project = setupProjectClaudeMd("ORIG\n");
  const pluginRoot = mkPluginRoot();
  try {
    fs.writeFileSync(project.target, "NEW\n");
    const hash = require("crypto").createHash("sha256").update(project.projectRoot).digest("hex").slice(0, 12);
    seedV1(pluginRoot, `project-${hash}/.claude/CLAUDE.md`, project.target, "ORIG\n");
    const m = readManifest(pluginRoot);
    m.entries[".claude/CLAUDE.md"] = { originalPath: "/some/other/project/.claude/CLAUDE.md", backupPath: null, existed: false, runId: "other", timestamp: "2026-01-01T00:00:00Z", writtenChecksum: "z" };
    fs.writeFileSync(path.join(pluginRoot, "backups", "manifest.json"), JSON.stringify(m));
    const r = await rollbackFile(pluginRoot, ".claude/CLAUDE.md");
    assert.ok(r.ok, r.error);
    assert.equal(fs.readFileSync(project.target, "utf8"), "ORIG\n");
  } finally {
    rmTemp(pluginRoot);
    project.restore();
  }
});
