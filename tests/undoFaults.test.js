"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { writeWithBackup } = require("../dist/rollback/writer.js");
const { mkTemp, rmTemp, setupAgent, CLAUDEMD_CFG } = require("./_setup.js");

const CLI = path.join(__dirname, "..", "dist", "index.js");
const run = (data, ...args) => spawnSync(process.execPath, [CLI, ...args], {
  env: { ...process.env, CLAUDE_PLUGIN_DATA: data }, encoding: "utf8",
});
// chmod does not stop root, and means nothing on Windows
const skip = process.platform === "win32" || process.getuid?.() === 0;

// One line, naming what could not be written, without a stack or Node's own error text
function assertPlainRefusal(r, named) {
  assert.notEqual(r.status, 0);
  const said = `${r.stdout}${r.stderr}`;
  assert.ok(said.includes(named), said);
  assert.match(said, /Nothing was changed|No setting was changed and no file was restored/);
  assert.doesNotMatch(said, /permission denied|^\s+at |^\[metamorph\]/m);
}

function readOnly(dir, fn) {
  fs.chmodSync(dir, 0o500);
  try {
    return fn();
  } finally {
    fs.chmodSync(dir, 0o700);
  }
}

async function written() {
  const project = setupAgent("ORIGINAL\n");
  const data = mkTemp("mm-data-");
  const res = await writeWithBackup(project.target, "IMPROVED\n", "run-1", CLAUDEMD_CFG, data);
  assert.ok(res.ok, res.error);
  assert.equal(run(data, "rollback-list").status, 0);
  return { project, data, done: () => { rmTemp(data); project.restore(); } };
}

test("a data folder that can't be written is named in one sentence", { skip }, () => {
  const data = mkTemp("mm-data-");
  try {
    readOnly(data, () => {
      for (const args of [["config-set", "warmupSessions", "3"], ["rollback-list"]]) {
        assertPlainRefusal(run(data, ...args), data);
      }
    });
  } finally {
    rmTemp(data);
  }
});

test("config-set and config-write say which settings file could not be written", { skip }, () => {
  const data = mkTemp("mm-data-");
  try {
    assert.equal(run(data, "config-set", "warmupSessions", "3").status, 0);
    readOnly(data, () => {
      for (const args of [["config-set", "warmupSessions", "4"], ["config-write", "{}"]]) {
        assertPlainRefusal(run(data, ...args), path.join(data, "config.jsonc"));
      }
    });
    assert.match(fs.readFileSync(path.join(data, "config.jsonc"), "utf8"), /"warmupSessions": 3/);
  } finally {
    rmTemp(data);
  }
});

test("a restore into a folder that can't be written says so and keeps file and record", { skip }, async () => {
  const { project, data, done } = await written();
  try {
    readOnly(path.dirname(project.target), () => {
      assertPlainRefusal(run(data, "rollback-file", project.target), project.target);
      assertPlainRefusal(run(data, "rollback-run", "run-1"), project.target);
    });
    readOnly(path.join(data, "backups"), () => {
      assertPlainRefusal(run(data, "rollback-file", project.target), path.join(data, "backups"));
      assertPlainRefusal(run(data, "rollback-run", "run-1"), path.join(data, "backups"));
    });
    assert.equal(fs.readFileSync(project.target, "utf8"), "IMPROVED\n");
    assert.equal(run(data, "rollback-file", project.target).status, 0);
  } finally {
    done();
  }
});

test("rollback-list exits 1 for a damaged or unreadable list and 0 for an empty one", () => {
  for (const [body, status] of [["{bad", 1], ["[]", 1], [null, 1], ['{"entries":{}}', 0]]) {
    const data = mkTemp("mm-data-");
    try {
      const manifest = path.join(data, "backups", "manifest.json");
      fs.mkdirSync(body === null ? manifest : path.dirname(manifest), { recursive: true });
      if (body !== null) fs.writeFileSync(manifest, body);
      const r = run(data, "rollback-list");
      assert.equal(r.status, status, String(body));
      assert.match(r.stdout, status ? /corrupt or unreadable/ : /No backups available/);
      if (body !== null) assert.equal(fs.readFileSync(manifest, "utf8"), body);
    } finally {
      rmTemp(data);
    }
  }
});

test("saving settings warns about the keys it drops, by name only", () => {
  const data = mkTemp("mm-data-");
  const file = path.join(data, "config.jsonc");
  const before = '{"bogus":"HIDDEN1","read":{"nope":"HIDDEN2","cursorRoot":"/HIDDEN3"}}';
  try {
    for (const [args, names] of [
      [["config-set", "warmupSessions", "3"], ["bogus", "read.nope", "read.cursorRoot"]],
      [["config-write", '{"extra":"HIDDEN4","write":{"a\\u001b[2Jb":1}}'], ["bogus", "read.nope", "extra", "write.a"]],
    ]) {
      fs.writeFileSync(file, before);
      const r = run(data, ...args);
      assert.equal(r.status, 0, r.stderr);
      for (const name of names) assert.ok(r.stderr.includes(name), `${name}: ${r.stderr}`);
      assert.doesNotMatch(r.stderr, /HIDDEN|\u001b/);
    }
    const quiet = run(data, "config-set", "warmupSessions", "4");
    assert.equal(quiet.stderr, "");
  } finally {
    rmTemp(data);
  }
});

// A first run of a plugin that brought `shipped` as its list, next to a data folder holding `kept`
function firstRun(shipped, kept, check) {
  const plugin = mkTemp("mm-plugin-");
  const data = mkTemp("mm-data-");
  try {
    fs.cpSync(path.join(__dirname, "..", "dist"), path.join(plugin, "dist"), { recursive: true });
    const lists = [plugin, data].map((root) => path.join(root, "backups", "manifest.json"));
    for (const [i, body] of [shipped, kept].entries()) {
      fs.mkdirSync(path.dirname(lists[i]), { recursive: true });
      if (body !== null) fs.writeFileSync(lists[i], body);
    }
    const list = () => spawnSync(process.execPath, [path.join(plugin, "dist", "index.js"), "rollback-list"], {
      env: { ...process.env, CLAUDE_PLUGIN_ROOT: plugin, CLAUDE_PLUGIN_DATA: data }, encoding: "utf8",
    });
    check({ plugin, data, shippedList: lists[0], keptList: lists[1], list });
  } finally {
    rmTemp(plugin);
    rmTemp(data);
  }
}
const OLD = JSON.stringify({ entries: {
  "agents/a.md": { originalPath: "/nowhere/a.md", runId: "old-run", backupPath: null },
} });
const times = (text, part) => text.split(part).length - 1;

test("a first run never merges over a damaged backup list, and names it once", () => {
  firstRun(OLD, "{bad", ({ keptList, list }) => {
    const r = list();
    assert.equal(r.status, 1, r.stdout);
    assert.equal(times(r.stdout + r.stderr, keptList), 1, r.stderr);
    assert.equal(fs.readFileSync(keptList, "utf8"), "{bad");
    fs.writeFileSync(keptList, '{"entries":{}}');
    const repaired = list();
    assert.equal(repaired.status, 0, repaired.stderr);
    assert.match(repaired.stdout, /old-run/);
  });
});

test("a damaged list in the plugin folder is not reported as no backups, and is merged once repaired", () => {
  firstRun("{bad", '{"entries":{}}', ({ data, shippedList, keptList, list }) => {
    const r = list();
    assert.equal(r.status, 1, r.stdout);
    assert.doesNotMatch(r.stdout, /No backups available/);
    assert.equal(times(r.stdout + r.stderr, shippedList), 1, r.stdout + r.stderr);
    assert.equal(fs.readFileSync(shippedList, "utf8"), "{bad");
    assert.equal(fs.readFileSync(keptList, "utf8"), '{"entries":{}}');
    // what the user deletes meanwhile is not copied back
    fs.rmSync(path.join(data, "config.jsonc"), { force: true });
    fs.writeFileSync(path.join(path.dirname(path.dirname(shippedList)), "config.jsonc"), "{}");
    list();
    assert.ok(!fs.existsSync(path.join(data, "config.jsonc")));
    fs.writeFileSync(shippedList, OLD);
    assert.match(list().stdout, /old-run/);
  });
});

test("a fresh data folder gets no copy of a damaged list: the plugin's own is named and repaired", () => {
  firstRun("{bad", null, ({ shippedList, keptList, list }) => {
    const r = list();
    assert.equal(r.status, 1, r.stdout);
    assert.equal(times(r.stdout + r.stderr, shippedList), 1, r.stdout + r.stderr);
    assert.ok(!(r.stdout + r.stderr).includes(keptList), r.stderr);
    assert.ok(!fs.existsSync(keptList));
    fs.writeFileSync(shippedList, OLD);
    assert.match(list().stdout, /old-run/);
  });
});
