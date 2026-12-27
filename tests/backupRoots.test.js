"use strict";
// v1 kept everything under ~/.claude. CLAUDE_CONFIG_DIR may now point elsewhere: neither folder's
// backups may be lost or replaced by the other's, and v1 data stays usable.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { mkTemp, rmTemp, mkPluginRoot, CLAUDEMD_CFG } = require("./_setup.js");
const { writeWithBackup, readManifest } = require("../dist/rollback/writer.js");
const { rollbackFile, rollbackList, rollbackRun } = require("../dist/rollback/rollback.js");

const ENTRY = path.join(__dirname, "..", "dist", "index.js");
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const doc = (body) => `---\nname: rev\ndescription: d\n---\n${body}\n`;
// CRLF and non-ASCII: a restore must give these bytes back exactly
const V1_ORIGINAL = Buffer.from("---\r\nname: rev\r\ndescription: d\r\n---\r\ncafé v0\r\n", "utf8");

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

// A temp HOME with ~/.claude and a second config folder. CLAUDE_CONFIG_DIR starts unset.
async function sandbox(fn) {
  const home = fs.realpathSync(mkTemp("mm-roots-home-"));
  const project = fs.realpathSync(mkTemp("mm-roots-proj-"));
  const pluginRoot = mkPluginRoot();
  const prev = { HOME: process.env.HOME, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR };
  process.env.HOME = home;
  process.env.CLAUDE_PROJECT_DIR = project;
  const oldRoot = path.join(home, ".claude");
  const newRoot = path.join(home, "other");
  fs.mkdirSync(oldRoot);
  fs.mkdirSync(newRoot);
  const move = (on) => {
    if (on) process.env.CLAUDE_CONFIG_DIR = newRoot;
    else delete process.env.CLAUDE_CONFIG_DIR;
  };
  try {
    await fn({ home, project, pluginRoot, oldRoot, newRoot, move });
  } finally {
    move(false);
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmTemp(home);
    rmTemp(project);
    rmTemp(pluginRoot);
  }
}

// What v1 left behind after it edited `target`: a relative key and a backup named after the file.
function v1Edit(box, rel = "agents/rev.md") {
  const written = doc("v1 edit");
  const target = write(path.join(box.oldRoot, rel), written);
  const backup = write(path.join(box.pluginRoot, "backups", `${rel}.metamorph-bak`), V1_ORIGINAL);
  write(path.join(box.pluginRoot, "backups", "manifest.json"), JSON.stringify({ entries: {
    [rel]: { originalPath: target, backupPath: backup, existed: true, runId: "v1-run",
      timestamp: "2026-01-01T00:00:00.000Z", writtenChecksum: sha(written) },
  } }));
  return { target, backup, entry: readManifest(box.pluginRoot).entries[rel] };
}

const newWrite = async (box, file, body, runId) => {
  const res = await writeWithBackup(file, doc(body), runId, CLAUDEMD_CFG, box.pluginRoot);
  assert.ok(res.ok, res.error);
};

test("a write under another config folder leaves the v1 entry and its backup alone", () => sandbox(async (box) => {
  const v1 = v1Edit(box);
  box.move(true);
  const other = write(path.join(box.newRoot, "agents", "rev.md"), doc("other v0"));
  await newWrite(box, other, "other v1", "r1");
  await newWrite(box, other, "other v2", "r2"); // replaces its own backup only

  const entries = readManifest(box.pluginRoot).entries;
  assert.deepEqual(entries["agents/rev.md"], v1.entry);
  const added = Object.keys(entries).filter((k) => k !== "agents/rev.md");
  assert.equal(added.length, 1);
  assert.match(added[0], /^config-[0-9a-f]{12}[\\/]agents[\\/]rev\.md$/);
  assert.ok(fs.readFileSync(v1.backup).equals(V1_ORIGINAL));

  const restored = await rollbackFile(box.pluginRoot, v1.target);
  assert.ok(restored.ok, restored.error);
  assert.ok(fs.readFileSync(v1.target).equals(V1_ORIGINAL));
  assert.equal(fs.readFileSync(other, "utf8"), doc("other v2"));
  assert.ok((await rollbackFile(box.pluginRoot, other)).ok);
  assert.equal(fs.readFileSync(other, "utf8"), doc("other v1"));
}));

test("the other order: a ~/.claude rewrite of a v1 file after a write elsewhere", () => sandbox(async (box) => {
  const v1 = v1Edit(box);
  box.move(true);
  const other = write(path.join(box.newRoot, "agents", "rev.md"), doc("other v0"));
  await newWrite(box, other, "other v1", "r1");
  assert.deepEqual(readManifest(box.pluginRoot).entries["agents/rev.md"], v1.entry);
  assert.ok(fs.readFileSync(v1.backup).equals(V1_ORIGINAL));
  box.move(false);
  await newWrite(box, v1.target, "mine v2", "r2"); // the same file: its own backup is superseded

  const entries = Object.values(readManifest(box.pluginRoot).entries);
  assert.equal(entries.length, 2);
  for (const e of entries) assert.ok(fs.existsSync(e.backupPath), e.originalPath);
  for (const [file, before, on] of [[v1.target, doc("v1 edit"), false], [other, doc("other v0"), true]]) {
    box.move(on);
    const res = await rollbackFile(box.pluginRoot, file);
    assert.ok(res.ok, res.error);
    assert.equal(fs.readFileSync(file, "utf8"), before);
  }
}));

test("a key already held by another file is never taken over, whichever folder came first", () => sandbox(async (box) => {
  // the plain key belongs to a file of the other folder
  const other = write(path.join(box.newRoot, "agents", "rev.md"), doc("other v1"));
  const backup = write(path.join(box.pluginRoot, "backups", "agents", "rev.md.metamorph-bak"), V1_ORIGINAL);
  const held = { originalPath: other, backupPath: backup, existed: true, runId: "x",
    timestamp: "2026-01-01T00:00:00.000Z", writtenChecksum: sha(doc("other v1")) };
  write(path.join(box.pluginRoot, "backups", "manifest.json"), JSON.stringify({ entries: { "agents/rev.md": held } }));
  const mine = write(path.join(box.oldRoot, "agents", "rev.md"), doc("mine v0"));
  await newWrite(box, mine, "mine v1", "r1");
  await newWrite(box, mine, "mine v2", "r2");

  const entries = readManifest(box.pluginRoot).entries;
  assert.deepEqual(entries["agents/rev.md"], held);
  assert.equal(Object.keys(entries).length, 2);
  assert.ok(fs.readFileSync(backup).equals(V1_ORIGINAL));
  box.move(true);
  // version 1 only knew ~/.claude, so a plain key never names a file in another config folder
  const res = await rollbackFile(box.pluginRoot, other);
  assert.match(res.error, /do not belong together/);
  assert.equal(fs.readFileSync(other, "utf8"), doc("other v1"));
  assert.ok(fs.readFileSync(backup).equals(V1_ORIGINAL));
}));

test("a v1 backup is listed and restored by run while the config folder is elsewhere", () => sandbox(async (box) => {
  const v1 = v1Edit(box);
  box.move(true);
  assert.match(rollbackList(box.pluginRoot), /agents\/rev\.md\n.*v1-run.*\n\s+Status: clean/);
  assert.match(await rollbackRun(box.pluginRoot, "v1-run"), /OK {3}agents\/rev\.md/);
  assert.ok(fs.readFileSync(v1.target).equals(V1_ORIGINAL));
}));

test("a v1 entry is still confined: a link leading out of ~/.claude is refused", () => sandbox(async (box) => {
  const v1 = v1Edit(box);
  const outside = write(path.join(box.newRoot, "agents", "rev.md"), "keep me\n");
  fs.unlinkSync(v1.target);
  fs.symlinkSync(outside, v1.target);
  box.move(true);
  const res = await rollbackFile(box.pluginRoot, "agents/rev.md");
  assert.equal(res.ok, false);
  assert.equal(fs.readFileSync(outside, "utf8"), "keep me\n");
}));

test("a new write may not reach ~/.claude while the config folder is elsewhere", () => sandbox(async (box) => {
  const mine = write(path.join(box.oldRoot, "agents", "rev.md"), doc("mine v0"));
  box.move(true);
  const res = await writeWithBackup(mine, doc("x"), "r1", CLAUDEMD_CFG, box.pluginRoot);
  assert.equal(res.ok, false);
  assert.match(res.error, /outside allowed roots/);
  assert.equal(fs.readFileSync(mine, "utf8"), doc("mine v0"));
}));

// What a v1 prepare left: analysis.json, a record and the model's patch.
function pending(box, targetId, target, profile) {
  const id = `run-1-2-${targetId}`;
  write(path.join(box.pluginRoot, "data", "analysis.json"),
    JSON.stringify({ agents: profile ? [profile] : [], skills: [], feedback: [] }));
  write(path.join(box.pluginRoot, "suggestions", `${id}.record.json`), JSON.stringify({
    suggestionId: id, target: targetId, targetPath: target, baseHash: sha(fs.readFileSync(target)),
  }));
  write(path.join(box.pluginRoot, "data", `patch-${id}.json`), JSON.stringify({
    suggestionId: id, target: targetId, rationale: "r", edits: [{ old: "v0", new: "v1" }],
  }));
  return id;
}

function cli(box, args) {
  return spawnSync(process.execPath, [ENTRY, ...args], {
    env: { ...process.env, HOME: box.home, CLAUDE_PLUGIN_ROOT: box.pluginRoot, CLAUDE_PLUGIN_DATA: box.pluginRoot },
    encoding: "utf8",
    timeout: 20000,
  });
}

test("a v1 suggestion for an agent is reviewed and approved while the config folder is elsewhere", () => sandbox(async (box) => {
  const rel = "agents/rev.md";
  const target = write(path.join(box.oldRoot, rel), doc("v0"));
  const twin = write(path.join(box.newRoot, rel), doc("v0"));
  const id = pending(box, "rev", target, { id: "rev", path: rel, absPath: target });
  box.move(true);
  const review = cli(box, ["improve-review", id]);
  assert.equal(review.status, 0, review.stderr);
  assert.match(review.stdout, /^\+v1$/m);
  assert.ok(review.stdout.includes(`# target: ${target}\n`), review.stdout);
  const approve = cli(box, ["improve-approve", id]);
  assert.equal(approve.status, 0, approve.stderr);
  assert.equal(fs.readFileSync(target, "utf8"), doc("v1"));
  assert.equal(fs.readFileSync(twin, "utf8"), doc("v0"));
  assert.deepEqual(Object.keys(readManifest(box.pluginRoot).entries), [rel]);
}));

test("a failing improve-review says why", () => sandbox(async (box) => {
  const res = cli(box, ["improve-review", "run-1-2-gone"]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /Suggestion record missing or unreadable/);
}));

test("a file that became a link is not restored through it", () => sandbox(async (box) => {
  const v1 = v1Edit(box);
  const other = write(path.join(box.oldRoot, "agents", "z.md"), doc("precious"));
  fs.unlinkSync(v1.target);
  fs.symlinkSync(other, v1.target);
  const res = await rollbackFile(box.pluginRoot, "agents/rev.md");
  assert.equal(res.ok, false);
  assert.match(res.error, /now leads to another file/);
  assert.equal(fs.readFileSync(other, "utf8"), doc("precious"));
  assert.ok(fs.existsSync(v1.backup));
  assert.deepEqual(readManifest(box.pluginRoot).entries["agents/rev.md"], v1.entry);
}));

test("v1 backups stay usable when CLAUDE_CONFIG_DIR is a link to ~/.claude", () => sandbox(async (box) => {
  const v1 = v1Edit(box);
  const link = path.join(box.home, "cfg");
  fs.symlinkSync(box.oldRoot, link);
  process.env.CLAUDE_CONFIG_DIR = link;
  const res = await rollbackFile(box.pluginRoot, v1.target);
  assert.ok(res.ok, res.error);
  assert.deepEqual(fs.readFileSync(v1.target), V1_ORIGINAL);
}));

test("a file metamorph created can be written again", () => sandbox(async (box) => {
  const file = path.join(box.oldRoot, "agents", "new.md");
  fs.mkdirSync(path.dirname(file));
  await newWrite(box, file, "one", "run-1-1");
  await newWrite(box, file, "two", "run-2-1");
  assert.equal(fs.readFileSync(file, "utf8"), doc("two"));
}));

test("a write never takes over a key that belongs to another file", () => sandbox(async (box) => {
  const file = write(path.join(box.oldRoot, "agents", "rev.md"), doc("one"));
  const held = (name) => ({
    originalPath: write(path.join(box.oldRoot, "agents", `${name}.md`), doc(name)),
    backupPath: write(path.join(box.pluginRoot, "backups", `${name}.metamorph-bak`), doc(`${name} v0`)),
    existed: true, runId: "v1-run", timestamp: "2026-01-01T00:00:00.000Z", writtenChecksum: "",
  });
  const entries = { "agents/rev.md": held("x"), [`file-${sha(file).slice(0, 12)}/agents/rev.md`]: held("y") };
  write(path.join(box.pluginRoot, "backups", "manifest.json"), JSON.stringify({ entries }));
  await newWrite(box, file, "two", "run-1-1");
  const after = readManifest(box.pluginRoot).entries;
  for (const [key, entry] of Object.entries(entries)) {
    assert.deepEqual(after[key], entry);
    assert.ok(fs.existsSync(entry.backupPath));
  }
  assert.equal(Object.keys(after).length, 3);
}));
