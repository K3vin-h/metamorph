"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { writeWithBackup, readManifest } = require("../dist/rollback/writer.js");
const { rollbackFile, rollbackList, rollbackRun } = require("../dist/rollback/rollback.js");
const { atomicWrite } = require("../dist/atomicWrite.js");
const { sha256 } = require("../dist/security.js");
const { mkTemp, rmTemp, setupProjectClaudeMd, CLAUDEMD_CFG, mkPluginRoot } = require("./_setup.js");

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}
const baks = (root) => walk(path.join(root, "backups")).filter((p) => p.endsWith(".metamorph-bak"));

async function withEnv(fn) {
  const project = setupProjectClaudeMd("ORIGINAL\n");
  const pluginRoot = mkPluginRoot();
  try {
    await fn(project, pluginRoot);
  } finally {
    rmTemp(pluginRoot);
    project.restore();
  }
}

test("failed manifest write restores the target (ok:false means no change) and retry keeps ORIGINAL restorable", async () => {
  await withEnv(async (project, pluginRoot) => {
    const orig = fs.renameSync;
    let res;
    fs.renameSync = (a, b) => {
      if (String(b).endsWith("manifest.json")) throw new Error("boom");
      return orig(a, b);
    };
    try {
      res = await writeWithBackup(project.target, "NEW\n", "run-1", CLAUDEMD_CFG, pluginRoot);
    } finally {
      fs.renameSync = orig;
    }
    assert.equal(res.ok, false);
    assert.equal(fs.readFileSync(project.target, "utf8"), "ORIGINAL\n");
    const retry = await writeWithBackup(project.target, "NEW\n", "run-2", CLAUDEMD_CFG, pluginRoot);
    assert.ok(retry.ok, retry.error);
    assert.ok((await rollbackFile(pluginRoot, project.target)).ok);
    assert.equal(fs.readFileSync(project.target, "utf8"), "ORIGINAL\n");
  });
});

test("quarantine then retry never overwrites backups the quarantined manifest references", async () => {
  await withEnv(async (project, pluginRoot) => {
    assert.ok((await writeWithBackup(project.target, "V2\n", "run-1", CLAUDEMD_CFG, pluginRoot)).ok);
    const mp = path.join(pluginRoot, "backups", "manifest.json");
    const m = JSON.parse(fs.readFileSync(mp, "utf8"));
    const [firstBak] = Object.values(m.entries).map((e) => e.backupPath);
    m.entries.bad = { originalPath: 1 };
    fs.writeFileSync(mp, JSON.stringify(m));
    assert.equal((await writeWithBackup(project.target, "V3\n", "run-2", CLAUDEMD_CFG, pluginRoot)).ok, false);
    assert.ok((await writeWithBackup(project.target, "V3\n", "run-3", CLAUDEMD_CFG, pluginRoot)).ok);
    assert.equal(fs.readFileSync(firstBak, "utf8"), "ORIGINAL\n");
  });
});

test("a no-op write (same content) creates no backup and no manifest entry", async () => {
  await withEnv(async (project, pluginRoot) => {
    const res = await writeWithBackup(project.target, "ORIGINAL\n", "run-1", CLAUDEMD_CFG, pluginRoot);
    assert.ok(res.ok, res.error);
    assert.equal(fs.existsSync(path.join(pluginRoot, "backups")) ? baks(pluginRoot).length : 0, 0);
    assert.deepEqual(readManifest(pluginRoot).entries, {});
  });
});

test("superseded backup is pruned after a successful write; each write has a unique backup", async () => {
  await withEnv(async (project, pluginRoot) => {
    assert.ok((await writeWithBackup(project.target, "V2\n", "run-1", CLAUDEMD_CFG, pluginRoot)).ok);
    assert.ok((await writeWithBackup(project.target, "V3\n", "run-2", CLAUDEMD_CFG, pluginRoot)).ok);
    const files = baks(pluginRoot);
    assert.equal(files.length, 1);
    assert.equal(fs.readFileSync(files[0], "utf8"), "V2\n");
  });
});

test("rollback refuses a tampered manifest whose backupPath points outside backups/", async () => {
  await withEnv(async (project, pluginRoot) => {
    const cfg = path.join(pluginRoot, "config.jsonc");
    const dir = path.join(pluginRoot, "backups");
    fs.mkdirSync(dir, { recursive: true });
    const entry = { originalPath: project.target, backupPath: cfg, runId: "r", timestamp: "2020-01-01T00:00:00Z", writtenChecksum: sha256(fs.readFileSync(project.target)) };
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ entries: { k: entry } }));
    const before = fs.readFileSync(project.target, "utf8");
    const res = await rollbackFile(pluginRoot, "k");
    assert.equal(res.ok, false);
    assert.equal(fs.readFileSync(project.target, "utf8"), before);
    assert.match(await rollbackRun(pluginRoot, "r"), /FAIL k .*backup path is not/);
    // inside backups/ but wrong suffix is refused too
    const wrong = path.join(dir, "x.txt");
    fs.writeFileSync(wrong, "evil\n");
    entry.backupPath = wrong;
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ entries: { k: entry } }));
    assert.equal((await rollbackFile(pluginRoot, "k")).ok, false);
    assert.equal(fs.readFileSync(project.target, "utf8"), before);
  });
});

test("writing over a legacy-keyed entry migrates it to the new key", async () => {
  await withEnv(async (project, pluginRoot) => {
    const dir = path.join(pluginRoot, "backups", ".claude");
    fs.mkdirSync(dir, { recursive: true });
    const bak = path.join(dir, "CLAUDE.md.metamorph-bak");
    fs.writeFileSync(bak, "OLD\n");
    const entry = { originalPath: project.target, backupPath: bak, runId: "r0", timestamp: "2020-01-01T00:00:00Z", writtenChecksum: "x" };
    fs.writeFileSync(path.join(pluginRoot, "backups", "manifest.json"), JSON.stringify({ entries: { [project.relPath]: entry } }));
    assert.ok((await writeWithBackup(project.target, "NEW\n", "run-1", CLAUDEMD_CFG, pluginRoot)).ok);
    const keys = Object.keys(readManifest(pluginRoot).entries);
    assert.equal(keys.length, 1);
    assert.ok(keys[0].startsWith("project-"));
  });
});

test("rollbackFile picks the newest entry when several share an originalPath, and matches via symlinked path", async () => {
  await withEnv(async (project, pluginRoot) => {
    const dir = path.join(pluginRoot, "backups");
    fs.mkdirSync(dir, { recursive: true });
    const mk = (name, body, ts) => {
      const p = path.join(dir, name + ".metamorph-bak");
      fs.writeFileSync(p, body);
      return { originalPath: project.target, backupPath: p, runId: name, timestamp: ts, writtenChecksum: sha256(fs.readFileSync(project.target)) };
    };
    const manifest = { entries: { a: mk("a", "OLDER\n", "2020-01-01T00:00:00Z"), b: mk("b", "NEWEST\n", "2024-01-01T00:00:00Z") } };
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
    const link = path.join(project.projectRoot, "link.md");
    fs.symlinkSync(project.target, link);
    const res = await rollbackFile(pluginRoot, link);
    assert.ok(res.ok, res.error);
    assert.equal(fs.readFileSync(project.target, "utf8"), "NEWEST\n");
  });
});

test("atomicWrite honors the umask for new files but keeps an existing file's mode", () => {
  const dir = mkTemp("mm-umask-");
  const prev = process.umask(0o077);
  try {
    const fresh = path.join(dir, "n.txt");
    atomicWrite(fresh, "x");
    assert.equal(fs.statSync(fresh).mode & 0o777, 0o600);
    const old = path.join(dir, "o.txt");
    fs.writeFileSync(old, "a");
    fs.chmodSync(old, 0o644);
    atomicWrite(old, "b");
    assert.equal(fs.statSync(old).mode & 0o777, 0o644);
  } finally {
    process.umask(prev);
    rmTemp(dir);
  }
});

test("an unreadable (non-corrupt) manifest fails closed without being renamed", async () => {
  await withEnv(async (project, pluginRoot) => {
    const dir = path.join(pluginRoot, "backups");
    fs.mkdirSync(path.join(dir, "manifest.json"), { recursive: true }); // EISDIR on read
    const res = await writeWithBackup(project.target, "NEW\n", "run-1", CLAUDEMD_CFG, pluginRoot);
    assert.equal(res.ok, false);
    assert.ok(fs.statSync(path.join(dir, "manifest.json")).isDirectory());
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes("corrupt")), []);
    assert.equal(fs.readFileSync(project.target, "utf8"), "ORIGINAL\n");
  });
});

test("rollbackList shows project entries as restorable (not ORIGINAL NOT FOUND)", async () => {
  await withEnv(async (project, pluginRoot) => {
    assert.ok((await writeWithBackup(project.target, "V2\n", "run-1", CLAUDEMD_CFG, pluginRoot)).ok);
    const out = rollbackList(pluginRoot);
    assert.ok(!/ORIGINAL NOT FOUND/.test(out), out);
    assert.match(out, /clean/);
  });
});

const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

test("atomicWrite basic modes: existing preserved, new honors umask, opts.mode overrides", () => {
  const dir = mkTemp("mm-aw-");
  const prev = process.umask(0o022);
  try {
    const f = path.join(dir, "a.txt");
    atomicWrite(f, "one");
    assert.equal(fs.readFileSync(f, "utf8"), "one");
    assert.equal(fs.statSync(f).mode & 0o777, 0o644);
    fs.chmodSync(f, 0o640);
    atomicWrite(f, "two");
    assert.equal(fs.statSync(f).mode & 0o777, 0o640);
    const g = path.join(dir, "b.txt");
    atomicWrite(g, "x", { mode: 0o600 });
    assert.equal(fs.statSync(g).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["a.txt", "b.txt"]);
  } finally {
    process.umask(prev);
    rmTemp(dir);
  }
});

test("concurrent atomicWrite calls to one path do not throw and leave no temp files", async () => {
  const dir = mkTemp("mm-aw-");
  try {
    const f = path.join(dir, "c.txt");
    await Promise.all(Array.from({ length: 20 }, (_, i) => Promise.resolve().then(() => atomicWrite(f, "v" + i))));
    assert.match(fs.readFileSync(f, "utf8"), /^v\d+$/);
    assert.deepEqual(fs.readdirSync(dir), ["c.txt"]);
  } finally {
    rmTemp(dir);
  }
});

test("writeWithBackup never follows a symlink planted at the old predictable temp name", async () => {
  await withEnv(async (project, pluginRoot) => {
    const victimDir = mkTemp("mm-victim-");
    try {
      const victim = path.join(victimDir, "victim.txt");
      fs.writeFileSync(victim, "PRECIOUS");
      fs.symlinkSync(victim, project.target + ".metamorph-tmp");
      const res = await writeWithBackup(project.target, "IMPROVED\n", "run-1", CLAUDEMD_CFG, pluginRoot);
      assert.ok(res.ok, res.error);
      assert.equal(fs.readFileSync(victim, "utf8"), "PRECIOUS");
      assert.equal(fs.readFileSync(project.target, "utf8"), "IMPROVED\n");
    } finally {
      rmTemp(victimDir);
    }
  });
});

test("writeWithBackup aborts when the existing target is a directory (EISDIR)", async () => {
  const project = setupProjectClaudeMd();
  const pluginRoot = mkPluginRoot();
  try {
    fs.mkdirSync(project.target);
    const res = await writeWithBackup(project.target, "NEW\n", "run-1", CLAUDEMD_CFG, pluginRoot);
    assert.equal(res.ok, false);
    assert.ok(fs.statSync(project.target).isDirectory());
    assert.deepEqual(readManifest(pluginRoot).entries, {});
  } finally {
    rmTemp(pluginRoot);
    project.restore();
  }
});

test("writeWithBackup aborts on an unreadable file and leaves it untouched", { skip: isRoot }, async () => {
  await withEnv(async (project, pluginRoot) => {
    fs.writeFileSync(project.target, "SECRET\n");
    fs.chmodSync(project.target, 0o000);
    const res = await writeWithBackup(project.target, "NEW\n", "run-1", CLAUDEMD_CFG, pluginRoot);
    fs.chmodSync(project.target, 0o644);
    assert.equal(res.ok, false);
    assert.equal(fs.readFileSync(project.target, "utf8"), "SECRET\n");
  });
});

test("two projects' .claude/CLAUDE.md get independent manifest entries and backups", async () => {
  const pluginRoot = mkPluginRoot();
  const a = setupProjectClaudeMd("AAA\n");
  const prev = process.env.CLAUDE_PROJECT_DIR;
  let b;
  try {
    assert.ok((await writeWithBackup(a.target, "A2\n", "run-a", CLAUDEMD_CFG, pluginRoot)).ok);
    b = setupProjectClaudeMd("BBB\n");
    assert.ok((await writeWithBackup(b.target, "B2\n", "run-b", CLAUDEMD_CFG, pluginRoot)).ok);
    const entries = Object.values(readManifest(pluginRoot).entries);
    assert.equal(entries.length, 2);
    assert.notEqual(entries[0].backupPath, entries[1].backupPath);
    process.env.CLAUDE_PROJECT_DIR = b.projectRoot;
    assert.ok((await rollbackFile(pluginRoot, b.target)).ok);
    assert.equal(fs.readFileSync(b.target, "utf8"), "BBB\n");
    process.env.CLAUDE_PROJECT_DIR = a.projectRoot;
    assert.ok((await rollbackFile(pluginRoot, a.target)).ok);
    assert.equal(fs.readFileSync(a.target, "utf8"), "AAA\n");
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_PROJECT_DIR;
    else process.env.CLAUDE_PROJECT_DIR = prev;
    if (b) b.restore();
    a.restore();
    rmTemp(pluginRoot);
  }
});

test("legacy manifest entries (project-relative key, no `existed`) still list and restore", async () => {
  await withEnv(async (project, pluginRoot) => {
    const backupPath = path.join(pluginRoot, "backups", ".claude", "CLAUDE.md.metamorph-bak");
    fs.mkdirSync(path.dirname(backupPath), { recursive: true });
    fs.writeFileSync(backupPath, "OLD\n");
    fs.writeFileSync(project.target, "NEWER\n");
    const manifest = { entries: { [project.relPath]: { originalPath: project.target, backupPath, runId: "r", timestamp: "t", writtenChecksum: sha256("NEWER\n") } } };
    fs.writeFileSync(path.join(pluginRoot, "backups", "manifest.json"), JSON.stringify(manifest));
    assert.match(rollbackList(pluginRoot), /CLAUDE\.md/);
    assert.ok((await rollbackFile(pluginRoot, project.relPath)).ok);
    assert.equal(fs.readFileSync(project.target, "utf8"), "OLD\n");
  });
});

test("an existing empty file is backed up and restorable", async () => {
  await withEnv(async (project, pluginRoot) => {
    fs.writeFileSync(project.target, "");
    assert.ok((await writeWithBackup(project.target, "FILLED\n", "run-1", CLAUDEMD_CFG, pluginRoot)).ok);
    const [entry] = Object.values(readManifest(pluginRoot).entries);
    assert.ok(entry.backupPath, "empty original must get a backup");
    assert.equal(entry.existed, true);
    assert.ok((await rollbackFile(pluginRoot, project.target)).ok);
    assert.equal(fs.readFileSync(project.target, "utf8"), "");
  });
});

test("a first write of a missing file stays a NEW FILE entry", async () => {
  const project = setupProjectClaudeMd();
  const pluginRoot = mkPluginRoot();
  try {
    assert.ok((await writeWithBackup(project.target, "FRESH\n", "run-1", CLAUDEMD_CFG, pluginRoot)).ok);
    const [entry] = Object.values(readManifest(pluginRoot).entries);
    assert.equal(entry.backupPath, null);
    assert.equal(entry.existed, false);
    assert.match(rollbackList(pluginRoot), /NEW FILE/);
  } finally {
    rmTemp(pluginRoot);
    project.restore();
  }
});

for (const [label, body] of [["array", "[]"], ["entries string", '{"entries":"x"}'], ["bad entry", '{"entries":{"k":{"originalPath":1}}}']]) {
  test(`a structurally invalid manifest (${label}) fails the write closed and is preserved`, async () => {
    await withEnv(async (project, pluginRoot) => {
      const dir = path.join(pluginRoot, "backups");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "manifest.json"), body);
      assert.deepEqual(readManifest(pluginRoot), { entries: {} });
      const res = await writeWithBackup(project.target, "NEW\n", "run-1", CLAUDEMD_CFG, pluginRoot);
      assert.equal(res.ok, false);
      assert.match(res.error, /manifest/i);
      assert.equal(fs.readFileSync(project.target, "utf8"), "ORIGINAL\n");
      const kept = fs.readdirSync(dir).filter((n) => n.startsWith("manifest.json.corrupt-"));
      assert.equal(kept.length, 1);
      assert.equal(fs.readFileSync(path.join(dir, kept[0]), "utf8"), body);
    });
  });
}

test("a successful restore removes the now-unreferenced backup file", async () => {
  await withEnv(async (project, pluginRoot) => {
    assert.ok((await writeWithBackup(project.target, "V2\n", "run-1", CLAUDEMD_CFG, pluginRoot)).ok);
    const [bak] = baks(pluginRoot);
    assert.ok((await rollbackFile(pluginRoot, project.target)).ok);
    assert.equal(fs.existsSync(bak), false);
    assert.equal(fs.readFileSync(project.target, "utf8"), "ORIGINAL\n");
  });
});

test("rollbackFile orders by timestamp with a missing timestamp treated as oldest", async () => {
  await withEnv(async (project, pluginRoot) => {
    const dir = path.join(pluginRoot, "backups");
    fs.mkdirSync(dir, { recursive: true });
    const mk = (name, body, ts) => {
      const p = path.join(dir, name + ".metamorph-bak");
      fs.writeFileSync(p, body);
      const e = { originalPath: project.target, backupPath: p, runId: name, writtenChecksum: sha256(fs.readFileSync(project.target)) };
      if (ts) e.timestamp = ts;
      return e;
    };
    // missing-timestamp entry listed FIRST so a NaN comparator would leave it first
    const manifest = { entries: { undated: mk("undated", "UNDATED\n"), dated: mk("dated", "DATED\n", "2024-01-01T00:00:00Z") } };
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
    assert.ok((await rollbackFile(pluginRoot, project.target)).ok);
    assert.equal(fs.readFileSync(project.target, "utf8"), "DATED\n");
  });
});

test("rollbackList and rollbackRun report a corrupt manifest instead of 'No backups'", async () => {
  await withEnv(async (project, pluginRoot) => {
    const dir = path.join(pluginRoot, "backups");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "manifest.json"), "{nope");
    assert.match(rollbackList(pluginRoot), /corrupt/i);
    assert.match(await rollbackRun(pluginRoot, "r"), /corrupt/i);
  });
});
