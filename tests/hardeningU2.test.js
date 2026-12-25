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
function dataRootOf(own, cwd, env) {
  const got = spawnSync(process.execPath, [path.join(own, "dist", "index.js"), "paths"],
    { cwd, env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
  assert.equal(got.status, 0, got.stderr);
  return { dataRoot: JSON.parse(got.stdout).dataRoot, stderr: got.stderr.trim() };
}

test("a data folder that is relative or inside the project is refused", () => {
  const base = fs.realpathSync(mkTemp("mm-rt-in-"));
  try {
    const home = path.join(base, "home");
    const project = path.join(base, "project");
    const plugin = path.join(home, ".claude", "plugins", "cache", "pub", "metamorph", "1.0.0");
    const normal = path.join(home, ".claude", "plugins", "data", "pub-metamorph");
    for (const dir of [plugin, path.join(project, ".d"), path.join(base, "outside")]) fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(path.join(project, ".d"), path.join(base, "link"));
    const own = copyProgram(base);
    const env = { HOME: home, CLAUDE_PLUGIN_ROOT: plugin };
    const refused = [".d", "../outside", path.join(project, ".d"), project, path.join(project, "not-yet"), path.join(base, "link")];
    if (process.platform === "linux") refused[refused.length] = "/proc/self/cwd/.d";
    for (const value of refused) {
      const got = dataRootOf(own, project, { ...env, CLAUDE_PLUGIN_DATA: value });
      assert.equal(got.dataRoot, normal, value);
      assert.match(got.stderr, /^metamorph: ignored CLAUDE_PLUGIN_DATA[^\n]*$/, value);
    }
    // The project named by Claude Code counts too, wherever the command runs.
    const named = dataRootOf(own, base + "/outside", { ...env, CLAUDE_PROJECT_DIR: project, CLAUDE_PLUGIN_DATA: path.join(project, ".d") });
    assert.equal(named.dataRoot, normal);
    // A plugin folder inside the project would name a data folder there.
    const root = dataRootOf(own, project, { HOME: home, CLAUDE_PLUGIN_ROOT: path.join(project, ".d") });
    assert.equal(root.dataRoot, own);
    assert.match(root.stderr, /^metamorph: ignored CLAUDE_PLUGIN_ROOT[^\n]*$/);
  } finally {
    rmTemp(base);
  }
});

test("a data folder outside the project, under the plugins folder or the program's own is used", () => {
  const base = fs.realpathSync(mkTemp("mm-rt-out-"));
  try {
    const home = path.join(base, "home");
    const repo = copyProgram(base);
    const data = path.join(home, ".claude", "plugins", "data", "pub-metamorph");
    fs.mkdirSync(data, { recursive: true });
    // The home folder as the project: its plugins folder is still the user's.
    for (const [cwd, value] of [[home, data], [home, path.join(base, "elsewhere")], [repo, repo]]) {
      const got = dataRootOf(repo, cwd, { HOME: home, CLAUDE_PLUGIN_DATA: value });
      assert.deepStrictEqual(got, { dataRoot: value, stderr: "" });
    }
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
