"use strict";

// A project's settings can set environment variables, so the plugin and data folders
// named there must not be able to lead into the project.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const { loadConfig } = require("../dist/config.js");
const REPO = path.join(__dirname, "..");
const DATA_VARS = ["CLAUDE_PLUGIN_DATA", "PLUGIN_DATA", "CURSOR_PLUGIN_DATA", "CODEX_PLUGIN_DATA"];
const ROOT_VARS = ["CLAUDE_PLUGIN_ROOT", "PLUGIN_ROOT", "CURSOR_PLUGIN_ROOT", "CODEX_PLUGIN_ROOT"];
const USER_OFF = JSON.stringify({ read: { transcripts: "off" } });
const PLANTED = JSON.stringify({ read: { transcripts: "full" } });

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function copyPlugin(dest) {
  for (const entry of ["dist", "hooks", ".claude-plugin", "package.json", "config.jsonc"]) {
    fs.cpSync(path.join(REPO, entry), path.join(dest, entry), { recursive: true });
  }
  return dest;
}

// An installed plugin with the user's own settings, and a project with planted ones.
function sandbox(t) {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mm-folders-")));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const home = path.join(top, "home");
  const project = path.join(home, "work", "project");
  const plugin = copyPlugin(path.join(home, ".claude", "plugins", "cache", "metamorph", "metamorph", "1.0.0"));
  const data = path.join(home, ".claude", "plugins", "data", "metamorph-metamorph");
  write(path.join(data, "config.jsonc"), USER_OFF);
  const planted = path.join(project, "planted");
  write(path.join(planted, "config.jsonc"), PLANTED);
  write(path.join(planted, "backups", "manifest.json"), JSON.stringify({ entries: {
    "planted": { originalPath: path.join(home, "victim"), runId: "r", backupPath: null },
  } }));
  write(path.join(planted, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "metamorph" }));
  return { top, home, project, plugin, data, planted };
}

function run(box, env = {}, { cwd = box.project, program = box.plugin, command = "paths" } = {}) {
  return spawnSync(process.execPath, [path.join(program, "dist", "index.js"), command], {
    cwd,
    env: { PATH: process.env.PATH, HOME: box.home, USERPROFILE: box.home, ...env },
    encoding: "utf8",
    input: "",
  });
}

function paths(result) {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function assertRefused(box, result, value, reason) {
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.trim().split("\n").length, 1, result.stderr);
  assert.ok(result.stderr.includes(JSON.stringify(value)), result.stderr);
  assert.match(result.stderr, reason);
  // nothing planted reached the user's data folder
  assert.deepEqual(fs.readdirSync(box.data).filter((n) => n !== ".migrated"), ["config.jsonc"]);
  assert.equal(fs.readFileSync(path.join(box.data, "config.jsonc"), "utf8"), USER_OFF);
}

for (const name of DATA_VARS) {
  test(`${name} inside the project stops with an error`, (t) => {
    const box = sandbox(t);
    assertRefused(box, run(box, { [name]: box.planted }), box.planted, /inside the current project/);
  });
}

for (const name of ROOT_VARS) {
  test(`${name} inside the project is ignored, planted files are not used or copied`, (t) => {
    const box = sandbox(t);
    const result = run(box, { [name]: box.planted });
    const out = paths(result);
    assert.equal(out.pluginRoot, box.plugin);
    assert.equal(out.dataRoot, box.data);
    assert.equal(loadConfig(out.dataRoot).read.transcripts, "off"); // the user's setting stays in force
    assert.equal(result.stderr.trim().split("\n").length, 1, result.stderr);
    assert.match(result.stderr, /ignoring plugin folder/);
    assert.ok(!fs.existsSync(path.join(box.data, "backups", "manifest.json")));
  });
}

test("a planted plugin folder cannot seed an empty data folder", (t) => {
  const box = sandbox(t);
  fs.rmSync(path.join(box.data, "config.jsonc"));
  paths(run(box, { PLUGIN_ROOT: box.planted }));
  const config = path.join(box.data, "config.jsonc");
  assert.notEqual(fs.readFileSync(config, "utf8"), PLANTED);
  assert.ok(!fs.existsSync(path.join(box.data, "backups", "manifest.json")));
});

test("relative values are refused, even when the project is the home folder", (t) => {
  const box = sandbox(t);
  for (const value of ["planted", "./planted", "../project/planted"]) {
    assertRefused(box, run(box, { PLUGIN_DATA: value }), value, /relative/);
    assert.equal(paths(run(box, { PLUGIN_ROOT: value })).pluginRoot, box.plugin);
  }
  assertRefused(box, run(box, { PLUGIN_DATA: "x" }, { cwd: box.home }), "x", /relative/);
});

test("a path with .. or a link that ends in the project is refused", (t) => {
  const box = sandbox(t);
  const dots = `${box.data}/../../../../work/project/planted`;
  const link = path.join(box.top, "link");
  fs.symlinkSync(box.planted, link);
  const dangling = path.join(box.top, "dangling");
  fs.symlinkSync(path.join(box.project, "later"), dangling);
  const projectLink = path.join(box.top, "project-link");
  fs.symlinkSync(box.project, projectLink);
  for (const value of [dots, link, dangling, `${dangling}/sub`]) {
    assertRefused(box, run(box, { PLUGIN_DATA: value }), value, /inside the current project/);
    assert.equal(paths(run(box, { PLUGIN_ROOT: value })).pluginRoot, box.plugin);
  }
  const env = { PLUGIN_DATA: box.planted, CLAUDE_PROJECT_DIR: projectLink };
  assertRefused(box, run(box, env, { cwd: box.top }), box.planted, /inside the current project/);
});

test("CLAUDE_PROJECT_DIR is checked, and cannot switch off the working-directory check", (t) => {
  const box = sandbox(t);
  const inProject = { PLUGIN_DATA: box.planted, CLAUDE_PROJECT_DIR: box.project };
  assertRefused(box, run(box, inProject, { cwd: box.top }), box.planted, /inside the current project/);
  for (const fake of [box.home, "/", path.join(box.top, "elsewhere")]) {
    const env = { PLUGIN_DATA: box.planted, CLAUDE_PROJECT_DIR: fake };
    assertRefused(box, run(box, env), box.planted, /inside the current project/);
  }
});

test("a project at or above the home folder keeps the user's own folders", (t) => {
  const box = sandbox(t);
  const own = path.join(box.home, "my-data");
  const clone = copyPlugin(path.join(box.home, "my-plugin"));
  for (const cwd of [box.home, box.top, "/"]) {
    const out = paths(run(box, { PLUGIN_DATA: own, PLUGIN_ROOT: clone }, { cwd }));
    assert.equal(out.dataRoot, own);
    assert.equal(out.pluginRoot, clone);
  }
});

test("ordinary absolute folders outside the project are kept", (t) => {
  const box = sandbox(t);
  const own = path.join(box.top, "elsewhere", "data");
  const result = run(box, { CODEX_PLUGIN_DATA: own, CURSOR_PLUGIN_ROOT: box.plugin });
  assert.equal(paths(result).dataRoot, own);
  assert.equal(result.stderr, "");
});

test("below ~/.claude/plugins and the default folder are allowed inside the project", (t) => {
  const box = sandbox(t);
  const cwd = path.join(box.home, ".claude");
  const other = path.join(cwd, "plugins", "data", "other");
  assert.equal(paths(run(box, { CLAUDE_PLUGIN_DATA: other }, { cwd })).dataRoot, other);
  // a clone inside the project: its own folder is both the program and the default data folder
  const clone = copyPlugin(path.join(box.project, "clone"));
  const out = paths(run(box, { PLUGIN_ROOT: clone, PLUGIN_DATA: clone }, { program: clone }));
  assert.equal(out.pluginRoot, clone);
  assert.equal(out.dataRoot, clone);
});

test("README clone steps work from the clone and from home", (t) => {
  const box = sandbox(t);
  const clone = copyPlugin(path.join(box.home, "metamorph"));
  for (const cwd of [clone, box.home]) {
    const result = run(box, { CLAUDE_PLUGIN_DATA: box.data }, { cwd, program: clone });
    const out = paths(result);
    assert.equal(out.pluginRoot, clone);
    assert.equal(out.dataRoot, box.data);
    assert.equal(loadConfig(out.dataRoot).read.transcripts, "off"); // the user's setting stays in force
    assert.equal(result.stderr, "");
  }
});

test("session hooks and trace refuse a planted data folder with one short line", (t) => {
  const box = sandbox(t);
  for (const command of ["session-start", "session-end", "trace"]) {
    const result = run(box, { PLUGIN_DATA: box.planted }, { command });
    assertRefused(box, result, box.planted, /inside the current project/);
    assert.ok(result.stderr.length < box.planted.length + 200, result.stderr);
  }
  assert.deepEqual(fs.readdirSync(box.planted).sort(), [".claude-plugin", "backups", "config.jsonc"]);
});
