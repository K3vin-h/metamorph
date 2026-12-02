"use strict";
// Shared helpers for the metamorph test suite.
// Not a test file (no "test" token in the name) so the node:test runner ignores it.
const fs = require("fs");
const os = require("os");
const path = require("path");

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

module.exports = { REAL_TMP_BASE, mkTemp, rmTemp, setupProjectClaudeMd, CLAUDEMD_CFG, mkPluginRoot };
