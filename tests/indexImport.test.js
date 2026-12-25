"use strict";
// dist/index.js: no side effects on import, the kept subcommands only, and the Claude config folder.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { mkTemp, rmTemp } = require("./_setup.js");

test("require(dist/index.js) creates nothing and does not exit", () => {
  const root = mkTemp("mm-import-");
  try {
    const entry = path.join(__dirname, "..", "dist", "index.js");
    const code = `process.exit = () => { console.error("EXIT_CALLED"); }; require(${JSON.stringify(entry)}); console.log("LOADED");`;
    const res = spawnSync(process.execPath, ["-e", code, "--", "bogus-cmd"], {
      env: { ...process.env, CLAUDE_PLUGIN_DATA: root, HOME: root },
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /LOADED/);
    assert.ok(!res.stderr.includes("EXIT_CALLED"), "process.exit called on import");
    assert.deepEqual(fs.readdirSync(root), [], "import created files");
  } finally {
    rmTemp(root);
  }
});

const ENTRY = path.join(__dirname, "..", "dist", "index.js");

function cli(root, args, env = {}) {
  return spawnSync(process.execPath, [ENTRY, ...args], {
    env: { ...process.env, CLAUDE_PLUGIN_DATA: root, HOME: root, ...env },
    encoding: "utf8",
    timeout: 20000,
  });
}

test("the CLI knows the kept subcommands and no others", () => {
  const root = mkTemp("mm-cli-");
  const fresh = mkTemp("mm-cli-gone-");
  try {
    for (const kept of ["trace", "rollback-list", "rollback-file", "rollback-run", "improve-review",
      "improve-approve", "improve-reject", "improve-list", "config-set", "config-write", "paths"]) {
      const res = cli(root, [kept]);
      assert.ok(!res.stderr.includes("Unknown command"), `${kept}: ${res.stderr}`);
    }
    for (const gone of ["session-start", "session-end", "feedback-add", "feedback-list", "feedback-clear",
      "prepare-improve", "prepare-improve-batch", "improve-stats", "improve-targets",
      "improve-targets-actionable", "improve-status", "report-refresh", "report-print",
      "setup-cursor", "setup-codex"]) {
      const res = cli(fresh, [gone]);
      assert.equal(res.status, 1, gone);
      assert.match(res.stderr, new RegExp(`Unknown command: ${gone}`));
      assert.match(res.stderr, /^  rollback-list$/m, "the usage comes with it");
      assert.deepEqual(fs.readdirSync(fresh), [], `${gone} wrote something`);
    }
  } finally {
    rmTemp(fresh);
    rmTemp(root);
  }
});

test("paths reports the Claude config folder, following CLAUDE_CONFIG_DIR", () => {
  const root = mkTemp("mm-cli-");
  try {
    const claudeRoot = (env) => JSON.parse(cli(root, ["paths"], env).stdout).claudeRoot;
    assert.equal(claudeRoot({}), path.join(root, ".claude"));
    assert.equal(claudeRoot({ CLAUDE_CONFIG_DIR: path.join(root, "elsewhere") }), path.join(root, "elsewhere"));
    assert.equal(claudeRoot({ CLAUDE_CONFIG_DIR: "relative" }), path.join(root, ".claude"));
  } finally {
    rmTemp(root);
  }
});

test("no arguments lists the commands and exits 1, --help exits 0, and neither writes", () => {
  const root = mkTemp("mm-cli-");
  try {
    const bare = cli(root, []);
    const help = cli(root, ["--help"]);
    assert.equal(bare.status, 1);
    assert.equal(help.status, 0, help.stderr);
    const usage = help.stdout;
    assert.equal(bare.stderr, usage);
    assert.ok(usage.includes(`node '${ENTRY}' <command>`), usage);
    for (const name of ["trace", "rollback-list", "rollback-file", "rollback-run", "improve-review",
      "improve-approve", "improve-reject", "improve-list", "config-set", "config-write", "paths"]) {
      assert.match(usage, new RegExp(`^  ${name}( |$)`, "m"));
    }
    assert.deepEqual(fs.readdirSync(root), []);
  } finally {
    rmTemp(root);
  }
});

test("a suggestion command without an id says so and how to list them", () => {
  const root = mkTemp("mm-cli-");
  try {
    for (const command of ["improve-approve", "improve-review", "improve-reject"]) {
      const res = cli(root, [command]);
      assert.equal(res.status, 1, command);
      assert.ok(res.stderr.includes(`Missing suggestion id. List suggestions with: CLAUDE_PLUGIN_DATA='${root}' node '${ENTRY}' improve-list`), res.stderr);
    }
  } finally {
    rmTemp(root);
  }
});

test("a child of a test gets a temporary home and no data or config folder from the shell", () => {
  const code = "console.log(JSON.stringify([process.env.HOME, process.env.CLAUDE_CONFIG_DIR, process.env.CLAUDE_PLUGIN_DATA]))";
  const [home, config, data] = JSON.parse(spawnSync(process.execPath, ["-e", code], { encoding: "utf8" }).stdout);
  assert.ok(path.basename(home).startsWith("mm-home-"), home);
  assert.deepEqual([config, data], [null, null]);
});
