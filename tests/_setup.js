"use strict";
// Shared helpers for the metamorph test suite.
// Not a test file (no "test" token in the name) so the node:test runner ignores it.
const assert = require("assert");
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { sha256 } = require("../dist/security.js");

// On macOS os.tmpdir() (/var/folders/...) is a symlink to /private/var/folders/....
// metamorph's write-permission check compares a realpath-resolved target against a
// non-resolved project path, so scratch dirs MUST be canonical or writes get rejected.
const REAL_TMP_BASE = fs.realpathSync(os.tmpdir());

function mkTemp(prefix) {
  return fs.mkdtempSync(path.join(REAL_TMP_BASE, prefix));
}

function rmTemp(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}

// Every file and folder under `root`, relative to it. readdirSync's own `recursive` is missing before Node 18.17.
function listTree(root, dir = "") {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const name = path.join(dir, entry.name);
    return entry.isDirectory() ? [name, ...listTree(root, name)] : [name];
  });
}

// Each test process, and so every child it starts, gets a home of its own; a config or data folder
// from the shell would lead them out of it.
const HOME = mkTemp("mm-home-");
process.env.HOME = process.env.USERPROFILE = HOME;
for (const name of ["CLAUDE_CONFIG_DIR", "CLAUDE_PLUGIN_DATA", "PLUGIN_DATA", "CURSOR_PLUGIN_DATA", "CODEX_PLUGIN_DATA"]) delete process.env[name];
process.on("exit", () => rmTemp(HOME));

// Fails when run() uses `limit` ms of processor time: a busy machine does not count. Synchronous code only.
function cpuTimed(limit, run, what = "run") {
  const started = process.cpuUsage();
  const result = run();
  const { user, system } = process.cpuUsage(started);
  const ms = (user + system) / 1000;
  assert.ok(ms < limit, `${what} took ${ms} ms of processor time`);
  return result;
}

// Creates a temp project containing .claude/CLAUDE.md, points CLAUDE_PROJECT_DIR at it,
// and returns the canonical target path plus a restore() that unwinds env + temp dirs.
function setupProjectClaudeMd(content) {
  const projectRoot = mkTemp("mm-proj-");
  const claudeDir = path.join(projectRoot, ".claude");
  fs.mkdirSync(claudeDir, { recursive: true });
  const target = path.join(claudeDir, "CLAUDE.md");
  if (content !== undefined) fs.writeFileSync(target, content, "utf8");
  const prevEnv = process.env.CLAUDE_PROJECT_DIR;
  process.env.CLAUDE_PROJECT_DIR = projectRoot;
  return {
    projectRoot,
    target,
    relPath: path.join(".claude", "CLAUDE.md"),
    restore() {
      if (prevEnv === undefined) delete process.env.CLAUDE_PROJECT_DIR;
      else process.env.CLAUDE_PROJECT_DIR = prevEnv;
      rmTemp(projectRoot);
    },
  };
}

// A writable target: ~/.claude/agents/a.md in a temp HOME, with an empty temp project.
function setupAgent(content) {
  const home = mkTemp("mm-agent-home-");
  const projectRoot = mkTemp("mm-proj-");
  const target = path.join(home, ".claude", "agents", "a.md");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (content !== undefined) fs.writeFileSync(target, content, "utf8");
  const prev = { HOME: process.env.HOME, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR };
  process.env.HOME = home;
  process.env.CLAUDE_PROJECT_DIR = projectRoot;
  return {
    projectRoot,
    target,
    relPath: path.join("agents", "a.md"),
    restore() {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      rmTemp(home);
      rmTemp(projectRoot);
    },
  };
}

// The manifest entry and backup version 1 left after it changed `target`. New writes cannot make this for CLAUDE.md.
function seedV1(pluginRoot, key, target, original, runId = "v1-run") {
  const dir = path.join(pluginRoot, "backups");
  const manifestFile = path.join(dir, "manifest.json");
  const manifest = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, "utf8")) : { entries: {} };
  const backupPath = path.join(dir, `${key}.metamorph-bak`);
  fs.mkdirSync(path.dirname(backupPath), { recursive: true });
  fs.writeFileSync(backupPath, original);
  manifest.entries[key] = { originalPath: target, backupPath, existed: true, runId, timestamp: "2026-01-01T00:00:00Z", writtenChecksum: fs.existsSync(target) ? sha256(fs.readFileSync(target)) : "x" };
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
}

// Shipped DEFAULTS keep claudeMd writes off; tests that exercise the CLAUDE.md write path opt in here.
const { DEFAULTS } = require("../dist/config.js");
const CLAUDEMD_CFG = {
  ...DEFAULTS,
  write: { ...DEFAULTS.write, targets: { ...DEFAULTS.write.targets, claudeMd: "both" } },
};

// Temp plugin/data root whose config.jsonc enables claudeMd writes (for code that calls loadConfig).
function mkPluginRoot() {
  const root = mkTemp("mm-plugin-");
  fs.writeFileSync(path.join(root, "config.jsonc"), JSON.stringify(CLAUDEMD_CFG), "utf8");
  return root;
}

// claude writes into the home it is given (.claude.json, backups), so tests give it a throwaway one.
function runClaude(args, options) {
  const home = mkTemp("mm-claude-");
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude") };
  try {
    return spawnSync("claude", args, { ...options, env });
  } finally {
    rmTemp(home);
  }
}

module.exports = { runClaude, REAL_TMP_BASE, mkTemp, rmTemp, setupProjectClaudeMd, setupAgent, seedV1, CLAUDEMD_CFG, mkPluginRoot, cpuTimed, listTree };
