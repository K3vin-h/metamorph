"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { mkTemp, rmTemp } = require("./_setup.js");
const { loadConfig, setConfigValue, mergeWithDefaults, DEFAULTS } = require("../dist/config.js");
const { symlinkPlugin } = require("../dist/setup/symlinkPlugin.js");
const { runSetupCodex } = require("../dist/setup/setupCodex.js");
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

test("symlinkPlugin replaces a dangling symlink", () => {
  const dir = mkTemp("mm-link-");
  try {
    const target = path.join(dir, "link");
    fs.symlinkSync(path.join(dir, "gone"), target);
    const plugin = path.join(dir, "plugin");
    fs.mkdirSync(plugin);
    symlinkPlugin(plugin, target);
    assert.equal(fs.realpathSync(target), fs.realpathSync(plugin));
  } finally {
    rmTemp(dir);
  }
});

test("symlinkPlugin refuses to delete a real directory", () => {
  const dir = mkTemp("mm-link-");
  try {
    const target = path.join(dir, "real");
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "keep.txt"), "x");
    assert.throws(() => symlinkPlugin(dir, target), /not a symlink/i);
    assert.ok(fs.existsSync(path.join(target, "keep.txt")));
  } finally {
    rmTemp(dir);
  }
});

test("setupCodex keeps a corrupt marketplace.json, backs it up, and aborts", () => {
  const home = mkTemp("mm-home-");
  const plugin = mkTemp("mm-plug-");
  try {
    const dir = path.join(home, ".agents", "plugins");
    fs.mkdirSync(dir, { recursive: true });
    const mp = path.join(dir, "marketplace.json");
    fs.writeFileSync(mp, "{ broken", "utf8");
    withHome(home, () => assert.throws(() => runSetupCodex(plugin), /marketplace\.json/));
    assert.equal(fs.readFileSync(mp, "utf8"), "{ broken");
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith("marketplace.json.bak-")));
  } finally {
    rmTemp(home);
    rmTemp(plugin);
  }
});

test("setupCodex rejects a marketplace.json with the wrong shape", () => {
  const home = mkTemp("mm-home-");
  const plugin = mkTemp("mm-plug-");
  try {
    const dir = path.join(home, ".agents", "plugins");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "marketplace.json"), '{"plugins":"nope"}', "utf8");
    withHome(home, () => assert.throws(() => runSetupCodex(plugin), /marketplace\.json/));
    assert.equal(fs.readFileSync(path.join(dir, "marketplace.json"), "utf8"), '{"plugins":"nope"}');
  } finally {
    rmTemp(home);
    rmTemp(plugin);
  }
});

test("ensurePersistentData migrates once; deleted files do not return", () => {
  const base = mkTemp("mm-rt-");
  try {
    const old = path.join(base, "plugins", "cache", "pub", "metamorph", "1.0.0");
    const cur = path.join(base, "plugins", "cache", "pub", "metamorph", "1.0.1");
    fs.mkdirSync(path.join(old, "suggestions"), { recursive: true });
    fs.mkdirSync(cur, { recursive: true });
    fs.writeFileSync(path.join(old, "package.json"), '{"name":"metamorph"}');
    fs.writeFileSync(path.join(old, "suggestions", "s.json"), "{}");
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

function runSession(input) {
  const env = { ...process.env };
  delete env.CLAUDE_SESSION_ID;
  delete env.CURSOR_TRANSCRIPT_PATH;
  const code = `console.log(require(${JSON.stringify(path.join(__dirname, "..", "dist", "sessionId.js"))}).resolveSessionId())`;
  return spawnSync(process.execPath, ["-e", code], { input, env, encoding: "utf8", timeout: 10000 }).stdout.trim();
}

test("resolveSessionId reads session_id from stdin JSON", () => {
  assert.equal(runSession('{"session_id":"abc-123"}'), "abc-123");
});

test("resolveSessionId falls back on empty or oversized stdin", () => {
  assert.match(runSession(""), /^session-\d+$/);
  assert.match(runSession('{"session_id":"x","pad":"' + "a".repeat(200000) + '"}'), /^session-\d+$/);
});
