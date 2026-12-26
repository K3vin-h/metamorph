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
  assert.match(said, /Nothing was changed|None of your settings or files were changed/);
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

const copies = (data) => fs.readdirSync(path.join(data, "backups"))
  .filter((name) => name.startsWith("manifest.json.corrupt-"))
  .map((name) => fs.readFileSync(path.join(data, "backups", name), "utf8"));
const record = (id) => ({ originalPath: `/nowhere/${id}.md`, runId: id, backupPath: null });
const listOf = (entries) => JSON.stringify({ entries });
const MIXED = listOf({ "agents/a.md": record("good-run"), "agents/c.md": { originalPath: "/x" } });

test("valid records are merged past a damaged one, which is counted, and the list is copied first", () => {
  for (const [shipped, kept] of [[MIXED, null], [listOf({ "agents/a.md": record("good-run") }),
    listOf({ "agents/b.md": record("mine-run"), "agents/c.md": {} })]]) {
    firstRun(shipped, kept, ({ plugin, data, list }) => {
      const r = list();
      assert.match(r.stdout, /good-run/, r.stderr);
      assert.match(r.stderr, /1 damaged record/);
      assert.deepEqual(copies(data), [kept ?? shipped]);
      if (kept) assert.match(r.stdout, /mine-run/);
      fs.rmSync(path.join(plugin, "backups"), { recursive: true });
      assert.match(list().stdout, /good-run/);
    });
  }
});

test("a list that can't be parsed is copied once, however often the run is repeated", () => {
  firstRun("{bad", null, ({ data, list }) => {
    list();
    list();
    assert.deepEqual(copies(data), ["{bad"]);
  });
});

// The first run in this process, with one fs call replaced
function setUp(shipped, check) {
  const { ensurePersistentData } = require("../dist/runtime.js");
  const top = mkTemp("mm-setup-");
  const plugin = path.join(top, "plugin");
  const data = path.join(top, "data");
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const during = (name, replacement) => {
    const real = fs[name];
    fs[name] = replacement(real);
    try {
      ensurePersistentData(plugin, data);
    } finally {
      fs[name] = real;
    }
  };
  try {
    put(path.join(plugin, "backups", "manifest.json"), shipped);
    put(path.join(plugin, "config.jsonc"), '{"warmupSessions":7}');
    check({ top, plugin, data, put, during, run: () => ensurePersistentData(plugin, data),
      kept: path.join(data, "backups", "manifest.json") });
  } finally {
    rmTemp(top);
  }
}
const ONE = listOf({ "agents/a.md": record("old-run") });
const MINE = listOf({ "agents/n.md": record("new-run") });
const diskFull = () => Object.assign(new Error("full"), { code: "ENOSPC" });

test("a list another process writes or repairs during the first run is not overwritten", () => {
  setUp(ONE, ({ put, during, kept }) => {
    let writes = 0;
    during("writeFileSync", (real) => (...args) => {
      if (!writes++) put(kept, MINE);
      return real(...args);
    });
    assert.match(fs.readFileSync(kept, "utf8"), /new-run[^]*old-run|old-run[^]*new-run/);
  });
  setUp(ONE, ({ put, during, kept }) => {
    put(kept, '{"entries":');
    let reads = 0;
    during("readFileSync", (real) => (file, ...args) => {
      const out = real(file, ...args);
      if (file === kept && !reads++) put(kept, MINE);
      return out;
    });
    assert.match(fs.readFileSync(kept, "utf8"), /new-run/);
    assert.deepEqual(copies(path.dirname(path.dirname(kept))), ['{"entries":']);
  });
});

test("an interrupted first run leaves no cut-off file and no record into the plugin folder", () => {
  setUp(ONE, ({ data, during, run }) => {
    assert.throws(() => during("writeFileSync", (real) => (fd) => {
      real(fd, '{"war');
      throw diskFull();
    }), /full/);
    run();
    assert.equal(fs.readFileSync(path.join(data, "config.jsonc"), "utf8"), '{"warmupSessions":7}');
  });
  setUp(listOf({ "agents/a.md": { ...record("old-run"), backupPath: "/gone/a.metamorph-bak" } }), ({ during, kept }) => {
    assert.throws(() => during("renameSync", (real) => (from, to) => {
      if (to === kept) throw diskFull();
      return real(from, to);
    }), /full/);
    assert.ok(!fs.existsSync(kept));
  });
});

test("the first-run markers are not written through a link", { skip: process.platform === "win32" }, () => {
  setUp("{bad", ({ top, data, run }) => {
    fs.mkdirSync(data);
    fs.symlinkSync(path.join(top, "elsewhere"), path.join(data, ".copied"));
    run();
    assert.ok(!fs.existsSync(path.join(top, "elsewhere")));
  });
});

test("saving settings names the known keys that go back to their default", () => {
  const data = mkTemp("mm-data-");
  const file = path.join(data, "config.jsonc");
  try {
    fs.writeFileSync(file, '{"mode":"HIDDEN1","warmupSessions":"HIDDEN2","style":"HIDDEN3","write":{"targets":{"claudeMd":true}}}');
    const set = run(data, "config-set", "trace.names", "false");
    assert.match(set.stderr, /default: mode, warmupSessions, style$/m);
    fs.writeFileSync(file, '{"mode":"auto","warmupSessions":12,"flagThreshold":"HIDDEN4"}');
    const write = run(data, "config-write", '{"mode":"suggest","maxSuggestionsPerRun":"HIDDEN5"}');
    assert.match(write.stderr, /default: flagThreshold, maxSuggestionsPerRun$/m);
    fs.writeFileSync(file, '{"warmupSessions":"HIDDEN6"}');
    assert.equal(run(data, "config-set", "warmupSessions", "7").stderr, "");
    assert.doesNotMatch(set.stderr + write.stderr, /HIDDEN/);
  } finally {
    rmTemp(data);
  }
});

test("improve commands give one sentence for a data folder that can't be set up", { skip }, () => {
  const data = mkTemp("mm-data-");
  try {
    readOnly(data, () => {
      for (const args of [["improve-list"], ["improve-reject", "x"]]) assertPlainRefusal(run(data, ...args), data);
    });
  } finally {
    rmTemp(data);
  }
});
