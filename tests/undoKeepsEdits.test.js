"use strict";
// Undo never overwrites a file that was edited after metamorph wrote it. Made-up homes only:
// everything runs in child processes whose HOME is a temp folder.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { mkTemp, rmTemp } = require("./_setup.js");

const DIST = path.join(__dirname, "..", "dist");
const OLD = "---\nname: a\ndescription: d\n---\nold text\n";
const NEW = OLD.replace("old text", "new text");

// One home with agents/a.md, written by metamorph in run r1. `before` is null when metamorph creates it.
function setup(t, before = OLD, written = NEW) {
  const home = mkTemp("mm-undo-");
  t.after(() => rmTemp(home));
  const data = path.join(home, "data");
  const file = path.join(home, ".claude", "agents", "a.md");
  const cwd = path.join(home, "proj");
  for (const dir of [data, cwd, path.dirname(file)]) fs.mkdirSync(dir, { recursive: true });
  if (before !== null) fs.writeFileSync(file, before);
  const env = { PATH: process.env.PATH, HOME: home, CLAUDE_PLUGIN_DATA: data, METAMORPH_DATA: data };
  const node = (args) => spawnSync(process.execPath, args, { cwd, env, encoding: "utf8", timeout: 20000 });
  const script = `
    const [dist, file, content, data] = process.argv.slice(1);
    const { writeWithBackup } = require(dist + "/rollback/writer.js");
    const { loadConfig } = require(dist + "/config.js");
    writeWithBackup(file, content, "r1", loadConfig(data), data).then((r) => { if (!r.ok) throw new Error(r.error); });`;
  const wrote = node(["-e", script, DIST, file, written, data]);
  assert.equal(wrote.status, 0, wrote.stderr);
  const manifestPath = path.join(data, "backups", "manifest.json");
  return {
    file,
    manifestPath,
    run: (...args) => node([path.join(DIST, "index.js"), ...args]),
    entries: () => JSON.parse(fs.readFileSync(manifestPath, "utf8")).entries,
    backups: () => fs.readdirSync(path.join(data, "backups"), { recursive: true })
      .map(String).filter((f) => f.endsWith(".metamorph-bak")).map((f) => path.join(data, "backups", f)),
  };
}

const COMMANDS = { "rollback-file": "agents/a.md", "rollback-run": "r1" };

// The file is refused: nothing changes, the backup and its record stay, and the terminal says why.
function assertKept(home, command, expected) {
  const entries = home.entries();
  const backups = home.backups();
  assert.equal(backups.length, 1);
  const r = home.run(command, COMMANDS[command]);
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  if (expected === null) assert.equal(fs.existsSync(home.file), false);
  else assert.deepEqual(fs.readFileSync(home.file), expected);
  assert.deepEqual(home.entries(), entries);
  assert.deepEqual(home.backups(), backups);
  const said = command === "rollback-file" ? r.stderr : r.stdout;
  assert.match(said, /Not restored/);
  assert.ok(said.includes(backups[0]), said);
}

const edits = {
  "one line added at the end": (s) => s + "my later rule\n",
  "one line added at the start": (s) => "mine\n" + s,
  "only a space added": (s) => s + " ",
  "only the last line end removed": (s) => s.replace(/\n$/, ""),
  "line ends changed to CRLF": (s) => s.replace(/\n/g, "\r\n"),
  "all replaced": () => "all mine\n",
  "emptied": () => "",
  "file replaced through a rename, as editors do": (s) => s + "x\n",
  "edited, with the old modification time put back": (s) => s + "y\n",
  "same size, other letters": (s) => s.replace("new", "NEW"),
  "an invalid byte added": (s) => Buffer.concat([Buffer.from(s), Buffer.from([0xff, 0xfe])]),
  "a byte order mark added": (s) => "\uFEFF" + s,
};

for (const command of Object.keys(COMMANDS)) {
  test(`${command}: nothing edited restores and exits 0`, (t) => {
    const home = setup(t);
    const r = home.run(command, COMMANDS[command]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(fs.readFileSync(home.file, "utf8"), OLD);
    assert.deepEqual(home.entries(), {});
  });

  for (const [name, edit] of Object.entries(edits)) {
    test(`${command}: ${name} is not overwritten`, (t) => {
      const home = setup(t);
      const next = Buffer.from(edit(NEW));
      const stat = fs.statSync(home.file);
      if (name.includes("rename")) {
        fs.writeFileSync(home.file + ".x", next);
        fs.renameSync(home.file + ".x", home.file);
      } else fs.writeFileSync(home.file, next);
      if (name.includes("modification time")) fs.utimesSync(home.file, stat.atime, stat.mtime);
      assertKept(home, command, next);
    });
  }

  test(`${command}: a deleted file is not brought back`, (t) => {
    const home = setup(t);
    fs.unlinkSync(home.file);
    assertKept(home, command, null);
  });

  test(`${command}: a record without a checksum is not restored`, (t) => {
    const home = setup(t);
    const manifest = JSON.parse(fs.readFileSync(home.manifestPath, "utf8"));
    for (const entry of Object.values(manifest.entries)) delete entry.writtenChecksum;
    fs.writeFileSync(home.manifestPath, JSON.stringify(manifest));
    assertKept(home, command, Buffer.from(NEW));
  });

  test(`${command}: an untouched file with a BOM and an invalid byte in its history restores`, (t) => {
    const before = Buffer.concat([Buffer.from("\uFEFF" + OLD), Buffer.from([0xff])]);
    const home = setup(t, before, "\uFEFF" + NEW);
    const r = home.run(command, COMMANDS[command]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(fs.readFileSync(home.file), before);
  });
}

test("rollback-file and rollback-run with nothing to restore exit non-zero and say why", (t) => {
  const home = setup(t);
  const file = home.run("rollback-file", "agents/other.md");
  assert.notEqual(file.status, 0);
  assert.match(file.stderr, /No backup found/);
  const run = home.run("rollback-run", "nope");
  assert.notEqual(run.status, 0);
  assert.match(run.stdout, /No backups found/);
});

test("rollback-run: a lost backup is a failure", (t) => {
  const home = setup(t);
  fs.unlinkSync(home.backups()[0]);
  const r = home.run("rollback-run", "r1");
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /backup not found/);
});

test("rollback-run: a file metamorph created is skipped without failing", (t) => {
  const home = setup(t, null);
  const r = home.run("rollback-run", "r1");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /SKIP .*new file, nothing to restore/);
  assert.equal(fs.readFileSync(home.file, "utf8"), NEW);
});
