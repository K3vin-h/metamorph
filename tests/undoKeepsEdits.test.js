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

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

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
  const write = (target, content) => {
    const wrote = node(["-e", script, DIST, target, content, data]);
    assert.equal(wrote.status, 0, wrote.stderr);
  };
  write(file, written);
  const manifestPath = path.join(data, "backups", "manifest.json");
  return {
    home,
    data,
    file,
    manifestPath,
    node,
    write,
    run: (...args) => node([path.join(DIST, "index.js"), ...args]),
    entries: () => JSON.parse(fs.readFileSync(manifestPath, "utf8")).entries,
    backups: () => walk(path.join(data, "backups")).filter((f) => f.endsWith(".metamorph-bak")),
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

// Runs the CLI with `code` loaded first, to break or race the file system at a chosen moment.
function runWith(home, code, ...args) {
  const preload = path.join(home.home, "preload.js");
  fs.writeFileSync(preload, `const fs = require("fs");\nconst FILE = ${JSON.stringify(home.file)};\n${code}`);
  return home.node(["-r", preload, path.join(DIST, "index.js"), ...args]);
}

// fsync of the temp file is the last step before the rename over the target
const atReplace = (change) => `
  const fsync = fs.fsyncSync;
  let done = false;
  fs.fsyncSync = (fd) => {
    fsync(fd);
    if (!done && fs.readdirSync(require("path").dirname(FILE)).some((f) => f.endsWith(".tmp"))) {
      done = true;
      ${change};
    }
  };`;

const lateChanges = {
  "an edit": ['fs.writeFileSync(FILE, "late edit\\n")', Buffer.from("late edit\n")],
  "a deletion": ["fs.unlinkSync(FILE)", null],
};

for (const command of Object.keys(COMMANDS)) {
  for (const [name, [change, expected]] of Object.entries(lateChanges)) {
    test(`${command}: ${name} just before the file is replaced is kept`, (t) => {
      const home = setup(t);
      const entries = home.entries();
      const backups = home.backups();
      const r = runWith(home, atReplace(change), command, COMMANDS[command]);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      if (expected === null) assert.equal(fs.existsSync(home.file), false);
      else assert.deepEqual(fs.readFileSync(home.file), expected);
      assert.deepEqual(home.entries(), entries);
      assert.deepEqual(home.backups(), backups);
      assert.deepEqual(fs.readdirSync(path.dirname(home.file)).filter((f) => f.endsWith(".tmp")), []);
      const said = command === "rollback-file" ? r.stderr : r.stdout;
      assert.match(said, /Not restored/);
      assert.ok(said.includes(backups[0]), said);
    });
  }
}

test("a restore whose record could not be removed can be retried", (t) => {
  const home = setup(t);
  const failManifest = `
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (String(to).endsWith("manifest.json") && fs.readFileSync(FILE, "utf8").includes("old text")) throw new Error("disk full");
      rename(from, to);
    };`;
  const first = runWith(home, failManifest, "rollback-file", "agents/a.md");
  assert.equal(first.status, 1, first.stdout + first.stderr);
  assert.match(first.stderr, /manifest update failed/);
  assert.equal(fs.readFileSync(home.file, "utf8"), OLD);
  const retry = home.run("rollback-file", "agents/a.md");
  assert.equal(retry.status, 0, retry.stdout + retry.stderr);
  assert.equal(fs.readFileSync(home.file, "utf8"), OLD);
  assert.deepEqual(home.entries(), {});
  assert.deepEqual(home.backups(), []);
});

// Three files in one run, with `code` breaking the middle one: all three must be reported.
function runThree(t, code) {
  const home = setup(t);
  const [b, c] = ["b.md", "c.md"].map((name) => path.join(path.dirname(home.file), name));
  for (const file of [b, c]) {
    fs.writeFileSync(file, OLD);
    home.write(file, NEW);
  }
  const middle = Object.values(home.entries()).find((e) => e.originalPath === b);
  const script = `
    const fs = require("fs");
    const [dist, data, target, backup] = process.argv.slice(1);
    ${code};
    const status = {};
    require(dist + "/rollback/rollback.js").rollbackRun(data, "r1", status)
      .then((text) => console.log(JSON.stringify({ text, status })));`;
  const r = home.node(["-e", script, DIST, home.data, b, middle.backupPath]);
  assert.equal(r.status, 0, r.stderr);
  const { text, status } = JSON.parse(r.stdout);
  assert.equal(status.failed, true);
  assert.match(text, /OK +agents\/a\.md/);
  assert.match(text, /FAIL agents\/b\.md/);
  assert.match(text, /OK +agents\/c\.md/);
  assert.deepEqual([home.file, b, c].map((f) => fs.readFileSync(f, "utf8")), [OLD, NEW, OLD]);
  return { text, backup: middle.backupPath };
}

test("rollback-run: an unreadable backup is named and the other files are still restored", (t) => {
  // a folder in the backup's place cannot be read, even by root
  const { text, backup } = runThree(t, "fs.unlinkSync(backup); fs.mkdirSync(backup)");
  assert.ok(text.includes(backup), text);
});

test("rollback-run: an unexpected error on one file does not stop the others", (t) => {
  const { text } = runThree(t, `
    const security = require(dist + "/security.js");
    const confine = security.confinePath;
    security.confinePath = (p, roots) => {
      if (p === target) throw new Error("boom");
      return confine(p, roots);
    }`);
  assert.match(text, /boom/);
});

const sha = (bytes) => require("crypto").createHash("sha256").update(bytes).digest("hex");

test("write: the record holds the checksum of the backup's bytes", (t) => {
  // 0xff is not valid UTF-8: hashing the decoded text would give another checksum
  const before = Buffer.concat([Buffer.from(OLD), Buffer.from([0xff, 0x0a])]);
  const home = setup(t, before);
  const [entry] = Object.values(home.entries());
  assert.equal(entry.backupChecksum, sha(before));
  assert.equal(entry.backupChecksum, sha(fs.readFileSync(entry.backupPath)));
});

test("write: a new file has no backup checksum", (t) => {
  const home = setup(t, null);
  assert.equal(Object.values(home.entries())[0].backupChecksum, null);
});

test("write: a record without a backup checksum stays valid", (t) => {
  const home = setup(t);
  const manifest = JSON.parse(fs.readFileSync(home.manifestPath, "utf8"));
  for (const entry of Object.values(manifest.entries)) delete entry.backupChecksum;
  fs.writeFileSync(home.manifestPath, JSON.stringify(manifest));
  home.write(home.file, OLD.replace("old text", "third text"));
  assert.equal(Object.values(home.entries())[0].backupChecksum, sha(Buffer.from(NEW)));
});
// The forward write: what was saved between the last check and the replacement stops it.
const SECOND = OLD.replace("old text", "second text");

// metamorph writes `content` over the home's file, with `code` preloaded; returns writeWithBackup's result
function writeAgain(home, code = "", content = SECOND) {
  const preload = path.join(home.home, "preload.js");
  fs.writeFileSync(preload, `const fs = require("fs");\nconst FILE = ${JSON.stringify(home.file)};\n${code}`);
  const script = `
    const [dist, file, content, data] = process.argv.slice(1);
    const { writeWithBackup } = require(dist + "/rollback/writer.js");
    const { loadConfig } = require(dist + "/config.js");
    writeWithBackup(file, content, "r2", loadConfig(data), data).then((r) => console.log(JSON.stringify(r)));`;
  const r = home.node(["-r", preload, "-e", script, DIST, home.file, content, home.data]);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

// What is at the path, without following a link or needing read permission
function look(file) {
  let stat;
  try { stat = fs.lstatSync(file); } catch { return null; }
  if (stat.isSymbolicLink()) return ["link", fs.readlinkSync(file)];
  if (!(stat.mode & 0o400)) return ["unreadable"];
  return ["file", fs.readFileSync(file).toString("hex")];
}
const bytes = (b) => ["file", Buffer.from(b).toString("hex")];
const write = (content) => `fs.writeFileSync(FILE, Buffer.from("${Buffer.from(content).toString("hex")}", "hex"))`;
const linkTo = (target) => `fs.rmSync(FILE, { force: true }); fs.symlinkSync(${JSON.stringify(target)}, FILE)`;
const FF = Buffer.concat([Buffer.from(NEW), Buffer.from([0xff])]);
const FE = Buffer.concat([Buffer.from(NEW), Buffer.from([0xfe])]);
const BOM = "\uFEFF" + NEW;

// `current` is what is on disk when the second write starts (null: no file)
for (const [name, current, change, expected] of [
  ["an edit", NEW, () => write("late edit\n"), () => bytes("late edit\n")],
  ["a deletion", NEW, () => "fs.unlinkSync(FILE)", () => null],
  ["a file made where there was none", null, () => write("made late\n"), () => bytes("made late\n")],
  ["a byte changed from FF to FE", FF, () => write(FE), () => bytes(FE)],
  ["an added byte order mark", NEW, () => write(BOM), () => bytes(BOM)],
  ["a link to the same bytes", NEW, (copy) => linkTo(copy), (copy) => ["link", copy]],
  ["a link to nothing where there was no file", null, () => linkTo("/nowhere"), () => ["link", "/nowhere"]],
  ["a file made unreadable", NEW, () => "fs.chmodSync(FILE, 0)", () => ["unreadable"]],
]) {
  test(`write: ${name} just before the file is replaced is kept`, (t) => {
    const home = setup(t);
    if (current === null) fs.unlinkSync(home.file);
    else fs.writeFileSync(home.file, current);
    const copy = path.join(home.home, "copy.md");
    if (current !== null) fs.writeFileSync(copy, current);
    const entries = home.entries();
    const backups = home.backups();
    const result = writeAgain(home, atReplace(change(copy)));
    assert.equal(result.ok, false);
    assert.match(result.error, /nothing was written|EACCES/);
    assert.deepEqual(look(home.file), expected(copy));
    assert.deepEqual(home.entries(), entries);
    assert.deepEqual(home.backups(), backups);
    assert.deepEqual(fs.readdirSync(path.dirname(home.file)).filter((f) => f.endsWith(".tmp")), []);
  });
}

// The write could not be recorded. `then` runs as the record fails.
const failRecord = (then) => `
  const rename = fs.renameSync;
  let failed = false;
  fs.renameSync = (from, to) => {
    if (String(to).endsWith("manifest.json")) { failed = true; ${then}; throw new Error("disk full"); }
    rename(from, to);
  };`;

for (const [name, before] of [["a file there was", NEW], ["a new file", null]]) {
  test(`write: a failed record on ${name}, untouched: taken back`, (t) => {
    const home = setup(t);
    if (before === null) fs.unlinkSync(home.file);
    const entries = home.entries();
    const backups = home.backups();
    const result = writeAgain(home, failRecord(""));
    assert.equal(result.ok, false);
    assert.match(result.error, /was undone/);
    assert.deepEqual(look(home.file), before === null ? null : bytes(before));
    assert.deepEqual(home.entries(), entries);
    assert.deepEqual(home.backups(), backups);
  });
}

// Changed since metamorph wrote it: left as it is, and the backup (which no record points to) is named.
const MARK = SECOND.replace("second text", "\uFFFD");
const RAW = Buffer.from(MARK).toString("hex").replace("efbfbd", "ff");
for (const [name, before, change, expected, content] of [
  ["a file there was, edited", NEW, () => write("late edit\n"), () => bytes("late edit\n")],
  ["a new file, edited", null, () => write("late edit\n"), () => bytes("late edit\n")],
  ["a byte order mark added", NEW, () => write("\uFEFF" + SECOND), () => bytes("\uFEFF" + SECOND)],
  ["bytes that decode the same", NEW, () => write(Buffer.from(RAW, "hex")), () => bytes(Buffer.from(RAW, "hex")), MARK],
  ["a file there was, now a link", NEW, (copy) => linkTo(copy), (copy) => ["link", copy]],
  ["a new file, now a link", null, (copy) => linkTo(copy), (copy) => ["link", copy]],
  ["a file there was, deleted", NEW, () => "fs.unlinkSync(FILE)", () => null],
  ["a new file, deleted", null, () => "fs.unlinkSync(FILE)", () => null],
]) {
  test(`write: a failed record, ${name}: left as it is`, (t) => {
    const home = setup(t);
    if (before === null) fs.unlinkSync(home.file);
    const copy = path.join(home.home, "copy.md");
    fs.writeFileSync(copy, content ?? SECOND);
    const entries = home.entries();
    const backups = home.backups();
    const result = writeAgain(home, failRecord(change(copy)), content);
    assert.equal(result.ok, false);
    assert.match(result.error, /left as it is/);
    assert.deepEqual(look(home.file), expected(copy));
    assert.deepEqual(home.entries(), entries);
    const kept = home.backups().filter((f) => !backups.includes(f));
    assert.equal(kept.length, before === null ? 0 : 1);
    // advice to delete or restore would destroy what the user just saved
    assert.doesNotMatch(result.error, /delete|restore/i);
    if (before !== null) assert.ok(result.error.includes(`version from before metamorph's change is in backup ${kept[0]}`), result.error);
  });
}

test("write: a failed record and a failed undo keep the backup and name it", (t) => {
  const home = setup(t);
  const backups = home.backups();
  const result = writeAgain(home, `${failRecord("")}
    const failing = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (failed && to === FILE) throw new Error("no room");
      failing(from, to);
    };`);
  assert.match(result.error, /automatic undo failed.*no room/);
  const kept = home.backups().filter((f) => !backups.includes(f));
  assert.equal(kept.length, 1);
  assert.ok(result.error.includes(`Restore manually from backup ${kept[0]}`), result.error);
});

test("write: a link that leads nowhere is named as that", (t) => {
  const home = setup(t);
  fs.unlinkSync(home.file);
  fs.symlinkSync("/nowhere", home.file);
  const entries = home.entries();
  const backups = home.backups();
  const result = writeAgain(home);
  assert.equal(result.ok, false);
  assert.match(result.error, /link that leads nowhere/);
  assert.deepEqual(look(home.file), ["link", "/nowhere"]);
  assert.deepEqual(home.entries(), entries);
  assert.deepEqual(home.backups(), backups);
});

test("write: a file metamorph created can be written again", (t) => {
  const home = setup(t, null);
  const result = writeAgain(home);
  assert.equal(result.ok, true, result.error);
  assert.equal(fs.readFileSync(home.file, "utf8"), SECOND);
  assert.equal(home.backups().length, 1);
});

test("write: a backup checksum of the wrong type does not set the history aside", (t) => {
  const home = setup(t);
  const manifest = JSON.parse(fs.readFileSync(home.manifestPath, "utf8"));
  for (const entry of Object.values(manifest.entries)) entry.backupChecksum = 5;
  fs.writeFileSync(home.manifestPath, JSON.stringify(manifest));
  const other = path.join(path.dirname(home.file), "b.md");
  home.write(other, NEW);
  assert.equal(Object.keys(home.entries()).length, 2);
});

test("improve-approve says why it failed", (t) => {
  const home = setup(t);
  const r = home.run("improve-approve", "nosuchid");
  assert.equal(r.status, 1);
  assert.notEqual(r.stderr.trim(), "", r.stdout);
});

// Two faults together: the file is edited (or unreadable) and the undo fails before it can notice.
const diskFull = `
  const open = fs.openSync;
  fs.openSync = (p, flags, ...rest) => {
    if (failed && flags === "wx" && String(p).startsWith(require("path").join(require("path").dirname(FILE), "."))) throw new Error("ENOSPC");
    return open(p, flags, ...rest);
  };`;
const readFailsOnce = `
  const read = fs.readFileSync;
  let once = false;
  fs.readFileSync = (p, ...rest) => {
    if (failed && p === FILE && !once) { once = true; throw new Error("EIO"); }
    return read(p, ...rest);
  };`;

for (const [name, before, then, fault] of [
  ["a file there was, edited, and no room for the undo", NEW, write("late edit\n"), diskFull],
  ["a new file, edited, and the undo cannot read it", null, write("late edit\n"), readFailsOnce],
  ["a file there was, made unreadable", NEW, "fs.chmodSync(FILE, 0)", ""],
  ["a new file, made unreadable", null, "fs.chmodSync(FILE, 0)", ""],
]) {
  test(`write: a failed record, ${name}: no advice over the file`, (t) => {
    const home = setup(t);
    if (before === null) fs.unlinkSync(home.file);
    const backups = home.backups();
    const result = writeAgain(home, failRecord(then) + fault);
    assert.equal(result.ok, false);
    assert.match(result.error, /left as it is/);
    assert.doesNotMatch(result.error, /delete|restore/i);
    const kept = home.backups().filter((f) => !backups.includes(f));
    assert.equal(kept.length, before === null ? 0 : 1);
    if (before !== null) assert.ok(result.error.includes(kept[0]), result.error);
  });
}

test("write: a failed record on a new file that cannot be removed says to delete it", (t) => {
  const home = setup(t);
  fs.unlinkSync(home.file);
  const result = writeAgain(home, `${failRecord("")}
    const unlink = fs.unlinkSync;
    fs.unlinkSync = (p) => { if (failed && p === FILE) throw new Error("EPERM"); unlink(p); };`);
  assert.match(result.error, /automatic undo failed.*EPERM.*delete it manually/);
});
