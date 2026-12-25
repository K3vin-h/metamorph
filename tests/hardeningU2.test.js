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
