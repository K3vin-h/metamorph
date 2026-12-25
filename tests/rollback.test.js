"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { writeWithBackup, readManifest } = require("../dist/rollback/writer.js");
const { rollbackFile, rollbackRun, rollbackList } = require("../dist/rollback/rollback.js");
const { mkTemp, rmTemp, setupAgent, CLAUDEMD_CFG, mkPluginRoot } = require("./_setup.js");

// An agent file is inside the allowed write roots, so these exercise the real write/restore path.

test("writeWithBackup then rollbackFile restores the prior content and clears the manifest entry", async () => {
  const project = setupAgent("ORIGINAL\n");
  const pluginRoot = mkPluginRoot();
  try {
    const write = await writeWithBackup(project.target, "IMPROVED\n", "run-1", CLAUDEMD_CFG, pluginRoot);
    assert.ok(write.ok, write.error);
    assert.equal(fs.readFileSync(project.target, "utf8"), "IMPROVED\n");

    const restore = await rollbackFile(pluginRoot, project.relPath);
    assert.ok(restore.ok, restore.error);
    assert.equal(fs.readFileSync(project.target, "utf8"), "ORIGINAL\n");
    assert.deepEqual(readManifest(pluginRoot).entries, {});
  } finally {
    rmTemp(pluginRoot);
    project.restore();
  }
});

test("rollback of an unknown path fails cleanly", async () => {
  const pluginRoot = mkPluginRoot();
  try {
    const res = await rollbackFile(pluginRoot, "/no/such/path");
    assert.equal(res.ok, false);
    assert.match(res.error, /No backup found/);
  } finally {
    rmTemp(pluginRoot);
  }
});

test("a corrupted manifest.json is recovered as empty without throwing", () => {
  const pluginRoot = mkPluginRoot();
  try {
    const backupsDir = path.join(pluginRoot, "backups");
    fs.mkdirSync(backupsDir, { recursive: true });
    fs.writeFileSync(path.join(backupsDir, "manifest.json"), "{not valid json", "utf8");
    assert.deepEqual(readManifest(pluginRoot), { entries: {} });
  } finally {
    rmTemp(pluginRoot);
  }
});

test("oversize proposed content (>1MB) is rejected before any write", async () => {
  const project = setupAgent("ORIGINAL\n");
  const pluginRoot = mkPluginRoot();
  try {
    const huge = "x".repeat(1024 * 1024 + 1);
    const res = await writeWithBackup(project.target, huge, "run-1", CLAUDEMD_CFG, pluginRoot);
    assert.equal(res.ok, false);
    assert.match(res.error, /exceeds/);
    assert.equal(fs.readFileSync(project.target, "utf8"), "ORIGINAL\n");
  } finally {
    rmTemp(pluginRoot);
    project.restore();
  }
});

test("a metamorph-created file (no backup) refuses restore", async () => {
  const pluginRoot = mkPluginRoot();
  try {
    const backupsDir = path.join(pluginRoot, "backups");
    fs.mkdirSync(backupsDir, { recursive: true });
    const manifest = {
      entries: {
        "agents/new.md": {
          originalPath: path.join(pluginRoot, "agents", "new.md"),
          backupPath: null,
          runId: "run-x",
          timestamp: new Date().toISOString(),
          writtenChecksum: "abc",
        },
      },
    };
    fs.writeFileSync(path.join(backupsDir, "manifest.json"), JSON.stringify(manifest), "utf8");

    const res = await rollbackFile(pluginRoot, "agents/new.md");
    assert.equal(res.ok, false);
    assert.match(res.error, /No backup/);
  } finally {
    rmTemp(pluginRoot);
  }
});

// An agent written by metamorph, then handed to `body` with its record's backup.
async function withWritten(body) {
  const project = setupAgent("ORIGINAL\n");
  const pluginRoot = mkPluginRoot();
  try {
    const write = await writeWithBackup(project.target, "IMPROVED\n", "run-1", CLAUDEMD_CFG, pluginRoot);
    assert.ok(write.ok, write.error);
    const [entry] = Object.values(readManifest(pluginRoot).entries);
    await body({ project, pluginRoot, backup: entry.backupPath });
  } finally {
    rmTemp(pluginRoot);
    project.restore();
  }
}

async function assertKept({ project, pluginRoot, backup }, asked, now) {
  const res = await rollbackFile(pluginRoot, asked);
  assert.equal(res.ok, false);
  assert.match(res.error, /changed since/);
  assert.ok(res.error.includes(backup), res.error);
  if (now === null) assert.ok(!fs.existsSync(project.target));
  else assert.equal(fs.readFileSync(project.target, "utf8"), now);
  assert.equal(fs.readFileSync(backup, "utf8"), "ORIGINAL\n");
  assert.equal(Object.keys(readManifest(pluginRoot).entries).length, 1);
}

test("undo refuses a file the user changed since, by every name, and keeps the backup", () => withWritten(async (box) => {
  const mine = "IMPROVED\nmy own line\n";
  fs.writeFileSync(box.project.target, mine);
  await assertKept(box, box.project.relPath, mine);
  await assertKept(box, box.project.target, mine);
}));

test("undo refuses a file the user deleted since", () => withWritten(async (box) => {
  fs.unlinkSync(box.project.target);
  await assertKept(box, box.project.relPath, null);
}));

test("undo refuses when the record has no usable checksum", () => withWritten(async (box) => {
  const file = path.join(box.pluginRoot, "backups", "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const e of Object.values(manifest.entries)) delete e.writtenChecksum;
  fs.writeFileSync(file, JSON.stringify(manifest));
  await assertKept(box, box.project.relPath, "IMPROVED\n");
}));

test("rollback-run treats each file by itself", () => withWritten(async ({ project, pluginRoot }) => {
  const other = path.join(path.dirname(project.target), "b.md");
  fs.writeFileSync(other, "B\n");
  assert.ok((await writeWithBackup(other, "B2\n", "run-1", CLAUDEMD_CFG, pluginRoot)).ok);
  fs.writeFileSync(project.target, "mine\n");
  const out = await rollbackRun(pluginRoot, "run-1");
  assert.match(out, /FAIL agents[\\/]a\.md .*changed since/);
  assert.match(out, /OK +agents[\\/]b\.md/);
  assert.equal(fs.readFileSync(other, "utf8"), "B\n");
  assert.equal(fs.readFileSync(project.target, "utf8"), "mine\n");
}));

test("a backup with an odd number of code fences is restored byte for byte", async () => {
  const original = "```js\nunclosed\n";
  const project = setupAgent(original);
  const pluginRoot = mkPluginRoot();
  try {
    assert.ok((await writeWithBackup(project.target, "closed\n", "run-1", CLAUDEMD_CFG, pluginRoot)).ok);
    const res = await rollbackFile(pluginRoot, project.relPath);
    assert.ok(res.ok, res.error);
    assert.equal(fs.readFileSync(project.target, "utf8"), original);
  } finally {
    rmTemp(pluginRoot);
    project.restore();
  }
});

test("undo still works with a broken config", () => withWritten(async ({ project, pluginRoot }) => {
  fs.writeFileSync(path.join(pluginRoot, "config.jsonc"), "{,");
  const res = await rollbackFile(pluginRoot, project.relPath);
  assert.ok(res.ok, res.error);
  assert.equal(fs.readFileSync(project.target, "utf8"), "ORIGINAL\n");
}));

// The command line, in a sandbox of its own.
function cli(pluginRoot, ...args) {
  const env = { ...process.env, CLAUDE_PLUGIN_DATA: pluginRoot, CLAUDE_PLUGIN_ROOT: pluginRoot };
  return spawnSync(process.execPath, [path.join(__dirname, "..", "dist", "index.js"), ...args], { env, cwd: env.CLAUDE_PROJECT_DIR, encoding: "utf8" });
}

function assertFails(run, message) {
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout + run.stderr, message);
}

test("a failed or incomplete command exits 1 and says why", () => withWritten(async ({ project, pluginRoot }) => {
  for (const command of ["rollback-file", "rollback-run", "improve-review", "improve-approve", "improve-reject"]) {
    assertFails(cli(pluginRoot, command), command.startsWith("improve-") ? /Missing suggestion id/ : new RegExp(`Usage: ${command} <`));
  }
  assertFails(cli(pluginRoot, "rollback-file", "nope.md"), /No backup found/);
  assertFails(cli(pluginRoot, "rollback-run", "nope"), /No backups found for run/);
  fs.writeFileSync(project.target, "mine\n");
  assertFails(cli(pluginRoot, "rollback-run", "run-1"), /FAIL .*changed since/);
  fs.writeFileSync(project.target, "IMPROVED\n");
  assert.equal(cli(pluginRoot, "rollback-run", "run-1").status, 0);
}));

test("a new file and a file outside this project are not reported as not found", async () => {
  const project = setupAgent();
  const pluginRoot = mkPluginRoot();
  const elsewhere = mkTemp("mm-other-");
  try {
    assert.ok((await writeWithBackup(project.target, "FRESH\n", "run-1", CLAUDEMD_CFG, pluginRoot)).ok);
    const run = cli(pluginRoot, "rollback-run", "run-1");
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /SKIP .*new file, nothing to restore/);
    const file = path.join(pluginRoot, "backups", "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    manifest.entries.far = { originalPath: path.join(elsewhere, ".claude", "agents", "f.md"), backupPath: path.join(pluginRoot, "backups", "far.metamorph-bak"), runId: "run-2", timestamp: "t" };
    fs.writeFileSync(manifest.entries.far.backupPath, "x\n");
    fs.writeFileSync(file, JSON.stringify(manifest));
    assert.match(rollbackList(pluginRoot), /far \[OUTSIDE THIS PROJECT/);
    assertFails(cli(pluginRoot, "rollback-run", "run-2"), /FAIL far .*outside this project/);
    fs.unlinkSync(manifest.entries.far.backupPath);
    assertFails(cli(pluginRoot, "rollback-run", "run-2"), /SKIP far .*backup not found/);
  } finally {
    rmTemp(elsewhere);
    rmTemp(pluginRoot);
    project.restore();
  }
});

test("a record for a file that is not an agent or skill is refused and names the backup", async () => {
  const project = setupAgent("ORIGINAL\n");
  const pluginRoot = mkPluginRoot();
  try {
    assert.ok((await writeWithBackup(project.target, "IMPROVED\n", "run-1", CLAUDEMD_CFG, pluginRoot)).ok);
    // Version 1 could record such a file under a widened write.allow.
    const rule = path.join(path.dirname(path.dirname(project.target)), "rules", "r.md");
    fs.mkdirSync(path.dirname(rule));
    fs.writeFileSync(rule, "mine\n");
    const file = path.join(pluginRoot, "backups", "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    const backup = path.join(pluginRoot, "backups", "r.md.metamorph-bak");
    fs.writeFileSync(backup, "old\n");
    manifest.entries["rules/r.md"] = { originalPath: rule, backupPath: backup, runId: "run-2", timestamp: "t" };
    fs.writeFileSync(file, JSON.stringify(manifest));
    const refused = async (reason) => {
      const res = await rollbackFile(pluginRoot, "rules/r.md");
      assert.ok(!res.ok);
      assert.match(res.error, reason);
      assert.ok(res.error.includes(backup), res.error);
      assert.equal(fs.readFileSync(rule, "utf8"), "mine\n");
    };
    await refused(/allow-glob-missing/);
    fs.writeFileSync(path.join(pluginRoot, "config.jsonc"), '{"write":{"allow":["agents/**","rules/**"]}}');
    await refused(/only edits agent and skill files/);
    const report = await rollbackRun(pluginRoot, "run-2");
    assert.match(report, /FAIL rules\/r\.md .*only edits agent and skill files/);
    assert.ok(report.includes(backup), report);
  } finally {
    rmTemp(pluginRoot);
    project.restore();
  }
});

test("names from backup records cannot add lines or control the terminal", () => withWritten(async ({ pluginRoot }) => {
  const file = path.join(pluginRoot, "backups", "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  const odd = "a.md\n  OK   fake\u001b[2J\u202e";
  const [entry] = Object.values(manifest.entries);
  manifest.entries = {
    [odd]: { ...entry, runId: odd, timestamp: odd },
    [`new ${odd}`]: { ...entry, runId: odd, backupPath: null },
    [`gone ${odd}`]: { ...entry, runId: odd, backupPath: `/nowhere/${odd}` },
  };
  fs.writeFileSync(file, JSON.stringify(manifest));
  const outputs = [rollbackList(pluginRoot), await rollbackRun(pluginRoot, odd), await rollbackRun(pluginRoot, `no ${odd}`)];
  for (const key of [odd, `new ${odd}`, `gone ${odd}`, `no ${odd}`]) outputs[outputs.length] = (await rollbackFile(pluginRoot, key)).error;
  for (const out of outputs) {
    assert.doesNotMatch(out, /[\u001b\u202e]/, out);
    assert.doesNotMatch(out, /^ {2}OK {3}fake/m, out);
  }
}));

test("a file replaced by a link names the backup only when there is one", () => withWritten(async ({ project, pluginRoot }) => {
  const other = path.join(path.dirname(project.target), "other.md");
  fs.writeFileSync(other, "other\n");
  fs.unlinkSync(project.target);
  fs.symlinkSync(other, project.target);
  const backup = readManifest(pluginRoot).entries[project.relPath].backupPath;
  const kept = await rollbackFile(pluginRoot, project.relPath);
  assert.match(kept.error, /leads to another file/);
  assert.ok(kept.error.includes(backup), kept.error);
  fs.unlinkSync(backup);
  const gone = await rollbackFile(pluginRoot, project.relPath);
  assert.match(gone.error, /leads to another file/);
  assert.ok(!gone.error.includes(backup), gone.error);
}));

test("a broken config does not narrow undo to the default allow list", async () => {
  const project = setupAgent("ORIGINAL\n");
  const pluginRoot = mkPluginRoot();
  try {
    const nested = path.join(path.dirname(project.target), "sub", "a.md");
    fs.mkdirSync(path.dirname(nested));
    fs.writeFileSync(nested, "mine\n");
    const wide = { ...CLAUDEMD_CFG, write: { ...CLAUDEMD_CFG.write, allow: ["agents/**"] } };
    assert.ok((await writeWithBackup(nested, "theirs\n", "run-1", wide, pluginRoot)).ok);
    fs.writeFileSync(path.join(pluginRoot, "config.jsonc"), '{"write":{"allow":["agents/**"]},}');
    const res = await rollbackFile(pluginRoot, "agents/sub/a.md");
    assert.ok(res.ok, res.error);
    assert.equal(fs.readFileSync(nested, "utf8"), "mine\n");
  } finally {
    rmTemp(pluginRoot);
    project.restore();
  }
});
