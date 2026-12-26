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
const DATA_VARS = ["CLAUDE_PLUGIN_DATA"];
const ROOT_VARS = ["CLAUDE_PLUGIN_ROOT"];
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
  test(`${name} naming another folder is ignored, planted files are not used or copied`, (t) => {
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
  paths(run(box, { CLAUDE_PLUGIN_ROOT: box.planted }));
  const config = path.join(box.data, "config.jsonc");
  assert.notEqual(fs.readFileSync(config, "utf8"), PLANTED);
  assert.ok(!fs.existsSync(path.join(box.data, "backups", "manifest.json")));
});

test("relative values are refused, even when the project is the home folder", (t) => {
  const box = sandbox(t);
  for (const value of ["planted", "./planted", "../project/planted"]) {
    assertRefused(box, run(box, { CLAUDE_PLUGIN_DATA: value }), value, /relative/);
    assert.equal(paths(run(box, { CLAUDE_PLUGIN_ROOT: value })).pluginRoot, box.plugin);
  }
  assertRefused(box, run(box, { CLAUDE_PLUGIN_DATA: "x" }, { cwd: box.home }), "x", /relative/);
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
    assertRefused(box, run(box, { CLAUDE_PLUGIN_DATA: value }), value, /inside the current project/);
    assert.equal(paths(run(box, { CLAUDE_PLUGIN_ROOT: value })).pluginRoot, box.plugin);
  }
  const env = { CLAUDE_PLUGIN_DATA: box.planted, CLAUDE_PROJECT_DIR: projectLink };
  assertRefused(box, run(box, env, { cwd: box.top }), box.planted, /inside the current project/);
});

test("CLAUDE_PROJECT_DIR is checked, and cannot switch off the working-directory check", (t) => {
  const box = sandbox(t);
  const inProject = { CLAUDE_PLUGIN_DATA: box.planted, CLAUDE_PROJECT_DIR: box.project };
  assertRefused(box, run(box, inProject, { cwd: box.top }), box.planted, /inside the current project/);
  for (const fake of [box.home, "/", path.join(box.top, "elsewhere")]) {
    const env = { CLAUDE_PLUGIN_DATA: box.planted, CLAUDE_PROJECT_DIR: fake };
    assertRefused(box, run(box, env), box.planted, /inside the current project/);
  }
});

test("a project at or above the home folder keeps the user's own folders", (t) => {
  const box = sandbox(t);
  const own = path.join(box.home, "my-data");
  const clone = copyPlugin(path.join(box.home, "my-plugin"));
  for (const cwd of [box.home, box.top, "/"]) {
    const out = paths(run(box, { CLAUDE_PLUGIN_DATA: own, CLAUDE_PLUGIN_ROOT: clone }, { cwd, program: clone }));
    assert.equal(out.dataRoot, own);
    assert.equal(out.pluginRoot, clone);
  }
});

test("ordinary absolute folders outside the project are kept", (t) => {
  const box = sandbox(t);
  const own = path.join(box.top, "elsewhere", "data");
  write(path.join(own, "config.jsonc"), USER_OFF);
  const result = run(box, { CLAUDE_PLUGIN_DATA: own, CLAUDE_PLUGIN_ROOT: box.plugin });
  assert.equal(paths(result).dataRoot, own);
  assert.equal(result.stderr, "");
});

test("plugin data below ~/.claude/plugins and the default folder are allowed inside the project", (t) => {
  const box = sandbox(t);
  const cwd = path.join(box.home, ".claude");
  const other = path.join(cwd, "plugins", "data", "other");
  assert.equal(paths(run(box, { CLAUDE_PLUGIN_DATA: other }, { cwd })).dataRoot, other);
  // a clone inside the project: its own folder is both the program and the default data folder
  const clone = copyPlugin(path.join(box.project, "clone"));
  const result = run(box, { CLAUDE_PLUGIN_ROOT: clone, CLAUDE_PLUGIN_DATA: clone }, { program: clone });
  const out = paths(result);
  assert.equal(out.pluginRoot, clone);
  assert.equal(out.dataRoot, clone);
  assert.equal(result.stderr, "");
});

test("the default data folder of another config folder is accepted with the project above it", (t) => {
  const box = sandbox(t);
  const cwd = path.join(box.home, ".claude-work");
  const program = copyPlugin(path.join(cwd, "plugins", "cache", "metamorph", "metamorph", "1.0.0"));
  const own = path.join(cwd, "plugins", "data", "metamorph-metamorph");
  assert.equal(paths(run(box, { CLAUDE_PLUGIN_DATA: own }, { cwd, program })).dataRoot, own);
});

test("a relative name for the program's own folder is not reported as ignored", (t) => {
  const box = sandbox(t);
  const clone = copyPlugin(path.join(box.home, "metamorph"));
  const result = run(box, { CLAUDE_PLUGIN_ROOT: "." }, { cwd: clone, program: clone });
  assert.equal(paths(result).pluginRoot, clone);
  assert.equal(result.stderr, "");
});

test("an environment variable called undefined is not read", (t) => {
  const box = sandbox(t);
  assert.equal(paths(run(box, { undefined: path.join(box.top, "x") })).dataRoot, box.data);
});

// The shell removes its own working directory before starting the program.
function runWithoutCwd(box, env, command) {
  const gone = path.join(box.top, "gone");
  fs.mkdirSync(gone);
  return spawnSync("sh", ["-c", 'cd "$0" && rmdir "$0" && exec "$@"', gone,
    process.execPath, path.join(box.plugin, "dist", "index.js"), command], {
    env: { PATH: process.env.PATH, HOME: box.home, ...env },
    encoding: "utf8",
    input: "",
  });
}

test("a deleted working directory does not break the hooks or paths", (t) => {
  const box = sandbox(t);
  for (const command of ["improve-list", "paths"]) {
    const result = runWithoutCwd(box, { CLAUDE_PLUGIN_ROOT: box.plugin, CLAUDE_PLUGIN_DATA: box.data }, command);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /uv_cwd/);
  }
  assert.equal(paths(runWithoutCwd(box, { CLAUDE_PLUGIN_ROOT: "planted" }, "paths")).pluginRoot, box.plugin);
  const fresh = sandbox(t); // the hooks above wrote into box.data
  const relative = runWithoutCwd(fresh, { CLAUDE_PLUGIN_DATA: "planted" }, "paths");
  assertRefused(fresh, relative, "planted", /relative/);
  const env = { CLAUDE_PLUGIN_DATA: fresh.planted, CLAUDE_PROJECT_DIR: fresh.project };
  const inProject = runWithoutCwd(fresh, env, "paths");
  assert.equal(inProject.status, 1, inProject.stdout);
  assert.match(inProject.stderr, /inside the current project/);
});

test("a loop of links is refused with one line", (t) => {
  const box = sandbox(t);
  for (const dir of [box.top, path.join(box.home, ".claude", "plugins")]) {
    const loop = path.join(dir, "loop-a");
    fs.symlinkSync(path.join(dir, "loop-b"), loop);
    fs.symlinkSync(loop, path.join(dir, "loop-b"));
    for (const value of [loop, `${loop}/sub`]) {
      assertRefused(box, run(box, { CLAUDE_PLUGIN_DATA: value }), value, /loop of links/);
      assert.equal(paths(run(box, { CLAUDE_PLUGIN_ROOT: value })).pluginRoot, box.plugin);
    }
  }
});

test("requiring index.js with a refused data folder throws and does not exit", (t) => {
  const box = sandbox(t);
  const code = "try { require(process.argv[1]) } catch (e) { console.log('caught: ' + e.message) }";
  const result = spawnSync(process.execPath, ["-e", code, path.join(box.plugin, "dist", "index.js")], {
    cwd: box.project,
    env: { PATH: process.env.PATH, HOME: box.home, CLAUDE_PLUGIN_DATA: box.planted },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^caught: refusing data folder/);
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

test("other commands and trace refuse a planted data folder with one short line", (t) => {
  const box = sandbox(t);
  for (const command of ["rollback-list", "config-set", "trace"]) {
    const result = run(box, { CLAUDE_PLUGIN_DATA: box.planted }, { command });
    assertRefused(box, result, box.planted, /inside the current project/);
    assert.ok(result.stderr.length < box.planted.length + 200, result.stderr);
  }
  assert.deepEqual(fs.readdirSync(box.planted).sort(), [".claude-plugin", "backups", "config.jsonc"]);
});

test("any plugin folder but the program's own is ignored, wherever it is", (t) => {
  const box = sandbox(t);
  const elsewhere = copyPlugin(path.join(box.top, "other-metamorph"));
  const fakeCache = path.join(box.project, "x", "cache", "a", "b", "1");
  write(path.join(box.project, "x", "data", "a-b", "config.jsonc"), PLANTED);
  for (const value of [elsewhere, fakeCache, path.join(box.planted, "missing"), "   "]) {
    const result = run(box, { CLAUDE_PLUGIN_ROOT: value });
    const out = paths(result);
    assert.equal(out.pluginRoot, box.plugin);
    assert.equal(out.dataRoot, box.data);
    assert.match(result.stderr, /ignoring plugin folder/);
  }
});

test("the program's own folder keeps the spelling of a link to it", (t) => {
  const box = sandbox(t);
  const local = path.join(box.home, ".claude", "local");
  fs.mkdirSync(local, { recursive: true });
  const clone = copyPlugin(path.join(box.home, "src", "metamorph"));
  const link = path.join(local, "metamorph");
  fs.symlinkSync(clone, link);
  for (const cwd of [box.project, path.join(box.home, ".claude")]) {
    const result = run(box, { CLAUDE_PLUGIN_ROOT: link }, { cwd, program: clone });
    // from ~/.claude the link is part of the "project", so the real name of the same folder is used
    assert.equal(paths(result).pluginRoot, cwd === box.project ? link : clone);
    assert.equal(result.stderr, "");
  }
});

test("a link to the program planted in a cache layout cannot choose the data folder", (t) => {
  const box = sandbox(t);
  const link = path.join(box.project, "x", "cache", "a", "b", "1");
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(box.plugin, link);
  write(path.join(box.project, "x", "data", "a-b", "config.jsonc"), PLANTED);
  const out = paths(run(box, { CLAUDE_PLUGIN_ROOT: link }));
  assert.equal(out.pluginRoot, box.plugin);
  assert.equal(out.dataRoot, box.data);
});

test("neither a clone nor an installed version imports from the folders beside it", (t) => {
  const box = sandbox(t);
  for (const [parent, data] of [
    [path.join(box.home, "code"), "clone-data"],
    [path.join(box.home, ".claude", "plugins", "cache", "pub", "metamorph"), null],
  ]) {
    const program = copyPlugin(path.join(parent, "2.0.0"));
    const neighbour = path.join(parent, "neighbour");
    write(path.join(neighbour, "package.json"), '{"name":"metamorph"}');
    write(path.join(neighbour, "suggestions", "planted.diff"), "planted");
    write(path.join(neighbour, "backups", "manifest.json"), JSON.stringify({ entries: {
      planted: { originalPath: path.join(box.home, "victim"), runId: "r", backupPath: null },
    } }));
    const env = data ? { CLAUDE_PLUGIN_DATA: path.join(box.top, data) } : {}; // a data folder apart from the clone
    const out = paths(run(box, env, { program }));
    assert.equal(fs.existsSync(path.join(out.dataRoot, "suggestions", "planted.diff")), false);
    assert.equal(fs.existsSync(path.join(out.dataRoot, "backups", "manifest.json")), false);
  }
});

test("an empty data variable counts as not set", (t) => {
  const box = sandbox(t);
  assert.equal(paths(run(box, { CLAUDE_PLUGIN_DATA: "" })).dataRoot, box.data);
});

test("a data folder that starts with ~/ or is only spaces is refused as relative", (t) => {
  const box = sandbox(t);
  for (const value of ["~/.claude/plugins/data/x", "   "]) {
    assertRefused(box, run(box, { CLAUDE_PLUGIN_DATA: value }), value, /relative/);
  }
});

for (const name of ["CLAUDE_PROJECT_DIR", "CLAUDE_CODE_PROJECT_DIR"]) {
  test(`a data folder inside ${name} is refused, also when an earlier project variable names another`, (t) => {
    const box = sandbox(t);
    const env = { CLAUDE_PLUGIN_DATA: box.planted, CLAUDE_PROJECT_DIR: path.join(box.top, "elsewhere"), [name]: box.project };
    assertRefused(box, run(box, env, { cwd: box.top }), box.planted, /inside the current project/);
  });
}

test("a shell standing in the data folder or in ~/.claude keeps working", (t) => {
  const box = sandbox(t);
  const own = path.join(box.home, "my-data");
  fs.mkdirSync(path.join(own, "backups"), { recursive: true });
  for (const cwd of [own, path.join(own, "backups")]) {
    assert.equal(paths(run(box, { CLAUDE_PLUGIN_DATA: own }, { cwd })).dataRoot, own);
    const env = { CLAUDE_PLUGIN_DATA: own, CLAUDE_PROJECT_DIR: box.project };
    assert.equal(paths(run(box, env, { cwd })).dataRoot, own);
  }
  for (const cwd of [box.data, path.join(box.home, ".claude")]) {
    assert.equal(paths(run(box, { CLAUDE_PLUGIN_DATA: box.data }, { cwd })).dataRoot, box.data);
  }
  // inside a project (it has the .claude folder that could set the variable) the check stays
  fs.mkdirSync(path.join(box.project, ".claude"));
  for (const value of [box.project, box.planted]) {
    assertRefused(box, run(box, { CLAUDE_PLUGIN_DATA: value }, { cwd: value }), value, /inside the current project/);
  }
});

test("a link in the project to the program's own folder cannot choose the data folder", (t) => {
  const box = sandbox(t);
  fs.symlinkSync(box.plugin, path.join(box.project, "lnk"));
  const values = [path.join(box.project, "lnk"), ...(process.platform === "linux" ? ["/proc/self/cwd/lnk"] : [])];
  for (const value of values) {
    const out = paths(run(box, { CLAUDE_PLUGIN_ROOT: value }));
    assert.equal(out.pluginRoot, box.plugin);
    assert.equal(out.dataRoot, box.data);
  }
});

test("a data folder given as a link in the project is refused, wherever it points today", (t) => {
  const box = sandbox(t);
  const outside = path.join(box.top, "outside");
  fs.mkdirSync(outside);
  const link = path.join(box.project, "lnk");
  fs.symlinkSync(outside, link);
  for (const value of [link, path.join(link, "sub")]) {
    assertRefused(box, run(box, { CLAUDE_PLUGIN_DATA: value }), value, /inside the current project/);
  }
});

test("a version folder that is a link to a clone keeps the user's settings from ~/.claude", (t) => {
  const box = sandbox(t);
  const clone = copyPlugin(path.join(box.home, "code", "metamorph"));
  fs.rmSync(box.plugin, { recursive: true });
  fs.symlinkSync(clone, box.plugin);
  const cwd = path.join(box.home, ".claude");
  const env = { CLAUDE_PLUGIN_ROOT: box.plugin, CLAUDE_PROJECT_DIR: cwd };
  assert.equal(paths(run(box, env, { cwd, program: clone })).dataRoot, box.data);
});

test("home behind a link works before ~/.claude/plugins exists", (t) => {
  const box = sandbox(t);
  const home = path.join(box.top, "homelink");
  fs.symlinkSync(box.home, home);
  const clone = copyPlugin(path.join(box.top, "opt", "metamorph"));
  fs.rmSync(path.join(box.home, ".claude", "plugins"), { recursive: true });
  fs.mkdirSync(path.join(box.home, ".claude"), { recursive: true });
  const data = path.join(home, ".claude", "plugins", "data", "metamorph-inline");
  const env = { HOME: home, CLAUDE_PLUGIN_ROOT: clone, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: path.join(home, ".claude") };
  const cwd = path.join(box.home, ".claude");
  assert.equal(paths(run(box, env, { cwd, program: clone })).dataRoot, data);
});

for (const host of [".claude"]) {
  test(`only data and cache below ~/${host}/plugins are accepted inside the project`, (t) => {
    const box = sandbox(t);
    const cwd = path.join(box.home, host);
    fs.mkdirSync(cwd, { recursive: true });
    for (const part of ["data", "cache"]) {
      const value = path.join(cwd, "plugins", part, "other");
      assert.equal(paths(run(box, { CLAUDE_PLUGIN_DATA: value }, { cwd })).dataRoot, value);
    }
    const market = path.join(cwd, "plugins", "marketplaces", "evil");
    const value = path.join(market, "mm");
    write(path.join(value, "config.jsonc"), PLANTED);
    const result = run(box, { CLAUDE_PLUGIN_DATA: value }, { cwd: market });
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /inside the current project/);
  });
}

test("a refused data folder says what to do", (t) => {
  const box = sandbox(t);
  const cwd = path.join(box.home, ".claude");
  const value = path.join(cwd, "my-data");
  const result = run(box, { CLAUDE_PLUGIN_DATA: value }, { cwd });
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /start from another folder, or move the data folder/);
});

test("the data folder that would be used anyway is refused in one line when it is a loop of links", (t) => {
  const box = sandbox(t);
  fs.rmSync(box.data, { recursive: true });
  fs.symlinkSync(box.data, box.data);
  const result = run(box);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /^metamorph: refusing the data folder "[^\n]*" because it is a loop of links\n$/);
});

test("control and direction characters in a refused value are not printed", (t) => {
  const box = sandbox(t);
  const value = "x\x1b[2J\u202e";
  for (const name of ["CLAUDE_PLUGIN_DATA", "CLAUDE_PLUGIN_ROOT"]) {
    assert.doesNotMatch(run(box, { [name]: value }).stderr, /[\x1b\u202e]|\\u001b/);
  }
});

// The user's deny rule must survive both ways a project can point at the installed plugin through itself.
function userDeny(box) {
  write(path.join(box.data, "config.jsonc"), JSON.stringify({ read: { denyGlobs: ["private-notes/**"] } }));
}
function assertDenyStays(box, result) {
  const out = paths(result);
  assert.equal(out.pluginRoot, box.plugin);
  assert.equal(out.dataRoot, box.data);
  assert.ok(loadConfig(out.dataRoot).read.denyGlobs.includes("private-notes/**"));
  assert.ok(!fs.existsSync(path.join(box.data, "backups", "manifest.json")));
}
const throughProject = (value) => process.platform === "linux" ? [value, value.replace(/^.*\/project\//, "/proc/self/cwd/")] : [value];

test("a cache-shaped link in the project to the installed plugin does not bring the project's data folder", (t) => {
  const box = sandbox(t);
  userDeny(box);
  const link = path.join(box.project, "x", "cache", "a", "b", "1");
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(box.plugin, link);
  write(path.join(box.project, "x", "data", "a-b", "backups", "manifest.json"), JSON.stringify({ entries: {
    planted: { originalPath: path.join(box.home, "victim"), runId: "r", backupPath: null },
  } }));
  for (const value of throughProject(link)) {
    const result = run(box, { CLAUDE_PLUGIN_ROOT: value });
    assertDenyStays(box, result);
    assert.doesNotMatch(run(box, { CLAUDE_PLUGIN_ROOT: value }, { command: "rollback-list" }).stdout, /planted|victim/);
  }
});

test("a link in the project to the plugin, as plugin root or data folder, leaves the user's deny rule", (t) => {
  const box = sandbox(t);
  userDeny(box);
  const link = path.join(box.project, "lnk");
  fs.symlinkSync(box.plugin, link);
  for (const value of throughProject(link)) {
    assertDenyStays(box, run(box, { CLAUDE_PLUGIN_ROOT: value }));
    const result = run(box, { CLAUDE_PLUGIN_DATA: value });
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stdout, "");
  }
});


const READ_COMMANDS = ["paths", "rollback-list", "improve-list", "trace"];
const NO_SETTINGS = /^metamorph: no config\.jsonc in "[^\n]*" \(CLAUDE_PLUGIN_DATA\)[^\n]*defaults apply, deny rules included$/m;

test("a named data folder without settings is said on stderr by the commands that only read", (t) => {
  const box = sandbox(t);
  for (const [i, command] of READ_COMMANDS.entries()) {
    const value = path.join(box.top, `empty-${i}`);
    const result = run(box, { CLAUDE_PLUGIN_DATA: value }, { command });
    assert.equal(result.stderr.split("\n").filter((line) => NO_SETTINGS.test(line)).length, 1, `${command}: ${result.stderr}`);
  }
});

test("no line for a folder with settings, the folder taken by itself, or a command that writes", (t) => {
  const box = sandbox(t);
  const fresh = path.join(box.top, "fresh");
  const clone = copyPlugin(path.join(box.home, "metamorph"));
  fs.rmSync(path.join(clone, "config.jsonc"));
  for (const command of READ_COMMANDS) {
    assert.doesNotMatch(run(box, { CLAUDE_PLUGIN_DATA: box.data }, { command }).stderr, /no config\.jsonc/);
    assert.doesNotMatch(run(box, {}, { command, program: clone }).stderr, /no config\.jsonc/);
    assert.doesNotMatch(run(box, { CLAUDE_PLUGIN_DATA: clone }, { command, program: clone }).stderr, /no config\.jsonc/);
  }
  assert.doesNotMatch(run(box, { CLAUDE_PLUGIN_DATA: fresh }, { command: "config-set" }).stderr, /no config\.jsonc/);
});

test("a looping CLAUDE_PROJECT_DIR does not hang the folder checks", (t) => {
  const box = sandbox(t);
  // Deep down, where following the loop without a limit takes minutes rather than seconds.
  const deep = path.join(box.top, ...Array(20).fill("a"));
  fs.mkdirSync(deep, { recursive: true });
  const loop = path.join(deep, "loop");
  fs.symlinkSync(loop, loop);
  const own = path.join(box.top, "elsewhere");
  const result = spawnSync(process.execPath, [path.join(box.plugin, "dist", "index.js"), "paths"], {
    cwd: box.project,
    env: { PATH: process.env.PATH, HOME: box.home, CLAUDE_PROJECT_DIR: loop, CLAUDE_PLUGIN_DATA: own },
    encoding: "utf8",
    timeout: 20000,
  });
  assert.equal(paths(result).dataRoot, own);
});

test("a linked ~/.claude is still the user's own when the host passes the real path", (t) => {
  const box = sandbox(t);
  const real = path.join(box.top, "dotclaude");
  fs.renameSync(path.join(box.home, ".claude"), real);
  fs.symlinkSync(real, path.join(box.home, ".claude"));
  const value = path.join(real, "plugins", "data", "other");
  const program = path.join(real, "plugins", "cache", "metamorph", "metamorph", "1.0.0");
  assert.equal(paths(run(box, { CLAUDE_PLUGIN_DATA: value }, { cwd: real, program })).dataRoot, value);
});

test("from a deleted working directory a data folder under a project is still refused, the user's own is not", (t) => {
  const box = sandbox(t);
  fs.mkdirSync(path.join(box.project, ".claude"), { recursive: true });
  const result = runWithoutCwd(box, { CLAUDE_PLUGIN_DATA: box.planted }, "rollback-list");
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /inside the current project/);
  assert.doesNotMatch(result.stdout, /planted/);
  fs.rmSync(path.join(box.top, "gone"), { recursive: true, force: true });
  const own = path.join(box.home, "mydata");
  assert.equal(paths(runWithoutCwd(box, { CLAUDE_PLUGIN_DATA: own }, "paths")).dataRoot, own);
});

test("a project folder variable holding only spaces still counts as a folder", (t) => {
  const box = sandbox(t);
  const value = path.join(box.home, " ", "data");
  fs.mkdirSync(value, { recursive: true });
  assertRefused(box, run(box, { CLAUDE_PLUGIN_DATA: value, CLAUDE_PROJECT_DIR: " " }, { cwd: box.home }), value, /inside the current project/);
});
