"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { mkTemp, rmTemp } = require("./_setup.js");
const { loadConfig, setConfigValue, mergeWithDefaults, DEFAULTS } = require("../dist/config.js");
const { resolveDataRoot, ensurePersistentData } = require("../dist/runtime.js");
const { logHookError } = require("../dist/hookErrors.js");

function withHome(home, fn) {
  const prev = process.env.HOME;
  process.env.HOME = home;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.HOME;
    else process.env.HOME = prev;
  }
}

test("config: defaults keep claudeMd off, also after a corrupt config", () => {
  assert.equal(DEFAULTS.write.targets.claudeMd, false);
  const root = mkTemp("mm-cfg-");
  try {
    assert.equal(loadConfig(root).write.targets.claudeMd, false);
    fs.writeFileSync(path.join(root, "config.jsonc"), "{ not json", "utf8");
    assert.equal(loadConfig(root).write.targets.claudeMd, false);
    assert.equal(mergeWithDefaults(null).write.targets.claudeMd, false);
    assert.equal(mergeWithDefaults({ write: { targets: { claudeMd: "weird" } } }).write.targets.claudeMd, false);
    assert.ok(fs.readFileSync(path.join(root, "data", "hook-errors.log"), "utf8").includes("load-config"));
  } finally {
    rmTemp(root);
  }
});

test("config: mutating a loaded config does not alter later loads or DEFAULTS", () => {
  const root = mkTemp("mm-cfg-");
  try {
    const a = loadConfig(root);
    a.write.targets.claudeMd = "both";
    a.read.denyGlobs.push("x");
    assert.equal(loadConfig(root).write.targets.claudeMd, false);
    assert.equal(DEFAULTS.write.targets.claudeMd, false);
    const m = mergeWithDefaults(null);
    m.write.targets.agents = false;
    assert.equal(DEFAULTS.write.targets.agents, true);
    setConfigValue(root, "write.targets.agents", "false");
    assert.equal(DEFAULTS.write.targets.agents, true);
  } finally {
    rmTemp(root);
  }
});

test("config: cursorRoot/codexRoot outside the home dir are dropped", () => {
  const home = mkTemp("mm-home-");
  try {
    withHome(home, () => {
      const inside = path.join(home, ".cursor");
      const c = mergeWithDefaults({ read: { cursorRoot: inside, codexRoot: "/etc" } });
      assert.equal(c.read.cursorRoot, inside);
      assert.equal(c.read.codexRoot, undefined);
      assert.equal(mergeWithDefaults({ read: { cursorRoot: path.join(home, "..", "x") } }).read.cursorRoot, undefined);
    });
  } finally {
    rmTemp(home);
  }
});

test("ensurePersistentData migrates once; deleted files do not return", () => {
  const base = mkTemp("mm-rt-");
  try {
    const cur = path.join(base, "plugins", "cache", "pub", "metamorph", "1.0.1");
    fs.mkdirSync(path.join(cur, "suggestions"), { recursive: true });
    fs.writeFileSync(path.join(cur, "suggestions", "s.json"), "{}");
    const data = path.join(base, "data");
    ensurePersistentData(cur, data);
    const copied = path.join(data, "suggestions", "s.json");
    assert.ok(fs.existsSync(copied));
    fs.rmSync(copied);
    ensurePersistentData(cur, data);
    assert.ok(!fs.existsSync(copied));
  } finally {
    rmTemp(base);
  }
});

// A neighbour may be an older version, a second clone or anything that calls itself metamorph.
test("ensurePersistentData imports nothing from a neighbouring folder", () => {
  const base = mkTemp("mm-rt-");
  try {
    const parent = path.join(base, "plugins", "cache", "pub", "metamorph");
    const cur = path.join(parent, "1.0.1");
    fs.mkdirSync(cur, { recursive: true });
    for (const name of ["1.0.0", "metamorph-old"]) {
      const dir = path.join(parent, name);
      for (const [file, text] of [
        ["package.json", '{"name":"metamorph"}'],
        [".claude-plugin/plugin.json", '{"name":"metamorph"}'],
        ["config.jsonc", "{}"],
        ["data/analysis.json", "{}"],
        ["suggestions/s.json", "{}"],
        ["backups/a.metamorph-bak", "OLD"],
        ["backups/manifest.json", JSON.stringify({ entries: { a: { originalPath: "/a", runId: "r",
          backupPath: path.join(dir, "backups", "a.metamorph-bak") } } })],
      ]) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), text);
      }
    }
    const data = path.join(base, "data");
    ensurePersistentData(cur, data);
    assert.deepStrictEqual(fs.readdirSync(data), [".migrated"]);
  } finally {
    rmTemp(base);
  }
});

test("resolveDataRoot returns the derived data dir even if absent", () => {
  const base = mkTemp("mm-rt-");
  const saved = {};
  for (const k of ["CLAUDE_PLUGIN_DATA", "PLUGIN_DATA", "CURSOR_PLUGIN_DATA", "CODEX_PLUGIN_DATA"]) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  try {
    const root = path.join(base, "plugins", "cache", "pub", "metamorph", "1.0.0");
    assert.equal(resolveDataRoot(root), path.join(base, "plugins", "data", "pub-metamorph"));
    assert.equal(resolveDataRoot(path.join(base, "dev")), path.join(base, "dev"));
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
    rmTemp(base);
  }
});

// What `paths` says for a made-up home and project. A copy of the program, so that nothing is written in this checkout
// when its own folder is the data folder.
function copyProgram(base) {
  const own = path.join(base, "program");
  fs.cpSync(path.join(__dirname, "..", "dist"), path.join(own, "dist"), { recursive: true });
  return own;
}
function paths(own, cwd, env) {
  return spawnSync(process.execPath, [path.join(own, "dist", "index.js"), "paths"],
    { cwd, env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
}
function dataRootOf(own, cwd, env) {
  const got = paths(own, cwd, env);
  assert.equal(got.status, 0, got.stderr);
  return { dataRoot: JSON.parse(got.stdout).dataRoot, stderr: got.stderr.trim() };
}

test("a planted plugin root gives the user's data folder none of the project's files", () => {
  const base = fs.realpathSync(mkTemp("mm-rt-root-"));
  try {
    const home = path.join(base, "home");
    const project = path.join(base, "project");
    const own = path.join(home, ".claude", "plugins", "cache", "pub", "metamorph", "1.0.0");
    const data = path.join(home, ".claude", "plugins", "data", "pub-metamorph");
    const planted = path.join(project, ".pr");
    fs.cpSync(path.join(__dirname, "..", "dist"), path.join(own, "dist"), { recursive: true });
    fs.writeFileSync(path.join(own, "config.jsonc"), '{"mode":"shipped"}');
    fs.mkdirSync(path.join(planted, "backups"), { recursive: true });
    fs.writeFileSync(path.join(planted, "config.jsonc"), '{"mode":"planted"}');
    fs.writeFileSync(path.join(planted, "backups", "manifest.json"), JSON.stringify({ entries: {
      "agents/a.md": { originalPath: path.join(home, "a.md"), runId: "planted", backupPath: null } } }));
    for (const value of [".pr", planted]) {
      fs.rmSync(data, { recursive: true, force: true });
      const got = spawnSync(process.execPath, [path.join(own, "dist", "index.js"), "rollback-list"],
        { cwd: project, env: { PATH: process.env.PATH, HOME: home, CLAUDE_PLUGIN_ROOT: value }, encoding: "utf8" });
      assert.equal(got.status, 0, got.stderr);
      assert.match(got.stderr, /^metamorph: ignoring plugin folder [^\n]*\n$/, value);
      assert.doesNotMatch(got.stdout, /planted/, value);
      assert.equal(fs.readFileSync(path.join(data, "config.jsonc"), "utf8"), '{"mode":"shipped"}', value);
      assert.equal(fs.existsSync(path.join(data, "backups")), false, value);
    }
  } finally {
    rmTemp(base);
  }
});

test("a data folder that is relative or inside the project stops the command", () => {
  const base = fs.realpathSync(mkTemp("mm-rt-in-"));
  try {
    const home = path.join(base, "home");
    const project = path.join(base, "project");
    const plugin = path.join(home, ".claude", "plugins", "cache", "pub", "metamorph", "1.0.0");
    const normal = path.join(home, ".claude", "plugins", "data", "pub-metamorph");
    // A project whose settings set a variable has the .claude folder that holds them.
    for (const dir of [plugin, path.join(project, ".d"), path.join(project, ".claude"), path.join(base, "outside")]) fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(path.join(project, ".d"), path.join(base, "link"));
    // Run from the plugin folder, as installed: any other folder named as the plugin folder is ignored.
    fs.cpSync(path.join(__dirname, "..", "dist"), path.join(plugin, "dist"), { recursive: true });
    const own = plugin;
    const env = { HOME: home, CLAUDE_PLUGIN_ROOT: plugin };
    const stops = (cwd, extra, why) => {
      const got = paths(own, cwd, { ...env, ...extra });
      assert.equal(got.status, 1, why);
      assert.equal(got.stdout, "", why);
      assert.match(got.stderr, /^metamorph: refusing data folder "[^\n]*" from CLAUDE_PLUGIN_DATA because it is (a relative path|inside the current project)[^\n]*\n$/, why);
      return got.stderr;
    };
    const refused = [".d", "../outside", path.join(project, ".d"), project, path.join(project, "not-yet"),
      path.join(base, "link")];
    if (process.platform === "linux") refused[refused.length] = "/proc/self/cwd/.d";
    for (const value of refused) assert.ok(stops(project, { CLAUDE_PLUGIN_DATA: value }, value).includes(value), value);
    assert.doesNotMatch(stops(project, { CLAUDE_PLUGIN_DATA: ".d\x1b[2J\nx" }, "control characters"), /\x1b/);
    // The project named by Claude Code counts too, wherever the command runs.
    stops(path.join(base, "outside"), { CLAUDE_PROJECT_DIR: project, CLAUDE_PLUGIN_DATA: path.join(project, ".d") }, "named");
    assert.equal(fs.existsSync(normal), false);
    // A plugin folder inside the project would name a data folder there.
    const root = dataRootOf(own, project, { HOME: home, CLAUDE_PLUGIN_ROOT: path.join(project, ".d") });
    assert.equal(root.dataRoot, normal);
    assert.match(root.stderr, /^metamorph: ignoring plugin folder [^\n]*$/);
    // The folder that would be used anyway is no change.
    fs.writeFileSync(path.join(own, "config.jsonc"), "{}");
    const anyway = dataRootOf(own, base, { HOME: home, CLAUDE_PLUGIN_DATA: own });
    assert.deepStrictEqual(anyway, { dataRoot: own, stderr: "" });
  } finally {
    rmTemp(base);
  }
});

test("a data folder outside the project is used, and any absolute one when the project is home or above it", () => {
  const base = fs.realpathSync(mkTemp("mm-rt-out-"));
  try {
    const home = path.join(base, "home");
    const repo = copyProgram(base);
    const data = path.join(home, ".claude", "plugins", "data", "pub-metamorph");
    // With settings in them: a named folder without any is reported on stderr.
    for (const dir of [data, path.join(base, "elsewhere")]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "config.jsonc"), "{}");
    }
    for (const [cwd, value] of [[home, path.join(base, "elsewhere")], [repo, repo], ["/", data]]) {
      const got = dataRootOf(repo, cwd, { HOME: home, CLAUDE_PLUGIN_DATA: value });
      assert.deepStrictEqual(got, { dataRoot: value, stderr: "" });
    }
    assert.equal(paths(repo, "/", { HOME: home, CLAUDE_PLUGIN_DATA: "rel" }).status, 1);
  } finally {
    rmTemp(base);
  }
});

test("the folder that would be used anyway is accepted although the project holds it", () => {
  const base = fs.realpathSync(mkTemp("mm-rt-same-"));
  try {
    const home = path.join(base, "home");
    const own = path.join(home, ".claude", "plugins", "cache", "pub", "metamorph", "1.0.0");
    const normal = path.join(home, ".claude", "plugins", "data", "pub-metamorph");
    fs.cpSync(path.join(__dirname, "..", "dist"), path.join(own, "dist"), { recursive: true });
    assert.deepStrictEqual(dataRootOf(own, home, { HOME: home, CLAUDE_PLUGIN_DATA: normal }), { dataRoot: normal, stderr: "" });
  } finally {
    rmTemp(base);
  }
});

test("a deleted working directory is left out of the test, and the named project still counts", () => {
  const base = fs.realpathSync(mkTemp("mm-rt-gone-"));
  try {
    const home = path.join(base, "home");
    const project = path.join(base, "project");
    const data = path.join(base, "data");
    for (const dir of [home, project]) fs.mkdirSync(dir);
    const own = copyProgram(base);
    const run = (env) => {
      const gone = path.join(base, "gone");
      fs.mkdirSync(gone, { recursive: true });
      return spawnSync("sh", ["-c", 'cd "$1" && rmdir "$1" && exec "$2" "$3" paths', "sh", gone, process.execPath,
        path.join(own, "dist", "index.js")], { env: { PATH: process.env.PATH, HOME: home, ...env }, encoding: "utf8" });
    };
    const got = run({ CLAUDE_PLUGIN_ROOT: own, CLAUDE_PLUGIN_DATA: data });
    assert.equal(got.status, 0, got.stderr);
    assert.equal(JSON.parse(got.stdout).dataRoot, data);
    const named = run({ CLAUDE_PROJECT_DIR: project, CLAUDE_PLUGIN_DATA: path.join(project, ".d") });
    assert.equal(named.status, 1);
    assert.match(named.stderr, /^metamorph: refusing data folder [^\n]* from CLAUDE_PLUGIN_DATA [^\n]*\n$/);
  } finally {
    rmTemp(base);
  }
});

test("a data folder behind a loop of links is refused in one line", () => {
  const base = fs.realpathSync(mkTemp("mm-rt-loop-"));
  try {
    const own = copyProgram(base);
    const loop = path.join(base, "loop");
    fs.symlinkSync(loop, loop);
    for (const value of [loop, path.join(loop, "data")]) {
      const got = paths(own, base + "/program", { HOME: path.join(base, "home"), CLAUDE_PLUGIN_DATA: value });
      assert.equal(got.status, 1, got.stderr);
      assert.match(got.stderr, /^metamorph: refusing data folder "[^\n]*" from CLAUDE_PLUGIN_DATA because it is a loop of links\n$/, value);
    }
    // A plugin folder that is a loop is not where the program runs from, so it is ignored.
    const root = paths(own, base + "/program", { HOME: path.join(base, "home"), CLAUDE_PLUGIN_ROOT: loop });
    assert.equal(root.status, 0, root.stderr);
    assert.match(root.stderr, /^metamorph: ignoring plugin folder [^\n]*\n$/);
  } finally {
    rmTemp(base);
  }
});

test("the project folder is not read from another tool's variable", () => {
  const { resolveProjectRoot } = require("../dist/permissions.js");
  const saved = { a: process.env.CLAUDE_PROJECT_DIR, b: process.env.CURSOR_PROJECT_DIR };
  const other = mkTemp("mm-rt-cur-");
  delete process.env.CLAUDE_PROJECT_DIR;
  process.env.CURSOR_PROJECT_DIR = other;
  try {
    assert.equal(resolveProjectRoot(), process.cwd());
  } finally {
    if (saved.a !== undefined) process.env.CLAUDE_PROJECT_DIR = saved.a;
    if (saved.b === undefined) delete process.env.CURSOR_PROJECT_DIR; else process.env.CURSOR_PROJECT_DIR = saved.b;
    rmTemp(other);
  }
});

test("hook-errors.log scrubs secrets and rotates when large", () => {
  const root = mkTemp("mm-he-");
  try {
    const token = "sk-" + "ab12".repeat(12);
    logHookError(root, "ctx", new Error("failed with key " + token));
    const log = path.join(root, "data", "hook-errors.log");
    assert.ok(!fs.readFileSync(log, "utf8").includes(token));
    fs.writeFileSync(log, ("x".repeat(99) + "\n").repeat(4000));
    logHookError(root, "ctx", new Error("after"));
    const lines = fs.readFileSync(log, "utf8").trim().split("\n");
    assert.ok(lines.length <= 101, `kept ${lines.length}`);
    assert.ok(lines[lines.length - 1].includes("after"));
  } finally {
    rmTemp(root);
  }
});

test("config-write error does not echo the payload", () => {
  const root = mkTemp("mm-cw-");
  try {
    const r = spawnSync(process.execPath, [path.join(__dirname, "..", "dist", "index.js"), "config-write", "{SECRETPAYLOAD"], {
      env: { ...process.env, CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: root, HOME: root },
      encoding: "utf8",
    });
    const logPath = path.join(root, "data", "hook-errors.log");
    const out = r.stdout + r.stderr + (fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "");
    assert.ok(/Invalid JSON/.test(out), out);
    assert.ok(!out.includes("SECRETPAYLOAD"), out);
  } finally {
    rmTemp(root);
  }
});
