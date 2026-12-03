"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { writeConfig, DEFAULTS } = require("../dist/config.js");
const { runAnalysis } = require("../dist/analyze/analyzer.js");
const { mkTemp, rmTemp } = require("./_setup.js");

function plantVictim(root, tmpPath) {
  const victim = path.join(root, "victim.txt");
  fs.writeFileSync(victim, "SECRET");
  fs.symlinkSync(victim, tmpPath);
  return victim;
}

test("writeConfig ignores a symlink planted at the old predictable temp name", () => {
  const root = mkTemp("mm-u8-cfg-");
  try {
    const plugin = path.join(root, "plugin");
    fs.mkdirSync(plugin);
    const victim = plantVictim(root, path.join(plugin, "config.jsonc.tmp"));
    writeConfig(plugin, DEFAULTS);
    assert.equal(fs.readFileSync(victim, "utf8"), "SECRET");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(plugin, "config.jsonc"), "utf8")), DEFAULTS);
  } finally {
    rmTemp(root);
  }
});

test("analysis.json write ignores a symlink planted at the old predictable temp name", async () => {
  const root = mkTemp("mm-u8-an-");
  const prevHome = process.env.HOME;
  process.env.HOME = root;
  try {
    const claudeRoot = path.join(root, ".claude");
    const plugin = path.join(root, "plugin");
    fs.mkdirSync(claudeRoot, { recursive: true });
    fs.mkdirSync(path.join(plugin, "data"), { recursive: true });
    fs.writeFileSync(path.join(plugin, "config.jsonc"), "{}");
    const victim = plantVictim(root, path.join(plugin, "data", "analysis.json.tmp"));
    await runAnalysis(plugin, claudeRoot);
    assert.equal(fs.readFileSync(victim, "utf8"), "SECRET");
    assert.ok(JSON.parse(fs.readFileSync(path.join(plugin, "data", "analysis.json"), "utf8")));
  } finally {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmTemp(root);
  }
});

test("no fixed-name temp construction remains in dist outside atomicWrite.js", () => {
  const offenders = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".js") && e.name !== "atomicWrite.js" && /\+ "\.tmp"/.test(fs.readFileSync(p, "utf8"))) offenders.push(p);
    }
  };
  walk(path.join(__dirname, "..", "dist"));
  assert.deepEqual(offenders, []);
});

const hooks = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "hooks", "hooks.json"), "utf8"));
const commands = Object.values(hooks.hooks).map((v) => v[0].hooks[0].command);
const VARS = ["CLAUDE_PLUGIN_ROOT", "PLUGIN_ROOT", "CURSOR_PLUGIN_ROOT", "CODEX_PLUGIN_ROOT"];

function runHook(command, env) {
  const r = spawnSync("sh", ["-c", command], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
  return r.stdout.trim().split(" ")[0];
}

test("hook commands resolve the plugin root from each env var in isolation", () => {
  const root = mkTemp("mm-u8-hook-");
  try {
    for (const v of VARS) {
      const pr = path.join(root, v);
      fs.mkdirSync(path.join(pr, "dist"), { recursive: true });
      fs.writeFileSync(path.join(pr, "dist", "index.js"), "console.log(__filename)");
    }
    assert.equal(commands.length, 2);
    for (const cmd of commands) {
      for (const v of VARS) {
        assert.equal(runHook(cmd, { [v]: path.join(root, v) }), path.join(root, v, "dist", "index.js"), v);
      }
      // empty CLAUDE_PLUGIN_ROOT falls through
      assert.equal(
        runHook(cmd, { CLAUDE_PLUGIN_ROOT: "", CODEX_PLUGIN_ROOT: path.join(root, "CODEX_PLUGIN_ROOT") }),
        path.join(root, "CODEX_PLUGIN_ROOT", "dist", "index.js"),
      );
    }
  } finally {
    rmTemp(root);
  }
});
