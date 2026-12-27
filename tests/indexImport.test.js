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
    for (const kept of ["trace", "rollback-list", "rollback-file", "rollback-run",
      "config-set", "config-write", "paths"]) {
      const res = cli(root, [kept]);
      assert.ok(!res.stderr.includes("Unknown command"), `${kept}: ${res.stderr}`);
    }
    for (const gone of ["session-start", "session-end", "feedback-add", "feedback-list", "feedback-clear",
      "prepare-improve", "prepare-improve-batch", "improve-stats",
      "improve-list", "improve-review", "improve-approve", "improve-reject", "improve-targets",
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
    for (const name of ["trace", "rollback-list", "rollback-file", "rollback-run",
      "config-set", "config-write", "paths"]) {
      assert.match(usage, new RegExp(`^  ${name}( |$)`, "m"));
    }
    assert.deepEqual(fs.readdirSync(root), []);
  } finally {
    rmTemp(root);
  }
});

test("an undo command without its argument says how to use it", () => {
  const root = mkTemp("mm-cli-");
  try {
    for (const [command, arg] of [["rollback-file", "path"], ["rollback-run", "run ID"]]) {
      const res = cli(root, [command]);
      assert.equal(res.status, 1, command);
      assert.ok(res.stderr.includes(`Usage: ${command} <${arg}>`), res.stderr);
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

const REPO = path.join(__dirname, "..");

test("paths prints the resolved roots as JSON", () => {
  const home = mkTemp("mm-paths-home-");
  const plugin = mkTemp("mm-paths-plugin-");
  try {
    const env = { ...process.env, HOME: home, CLAUDE_PLUGIN_ROOT: plugin };
    delete env.CLAUDE_PLUGIN_DATA;
    fs.cpSync(path.join(REPO, "dist"), path.join(plugin, "dist"), { recursive: true });
    const r = spawnSync(process.execPath, [path.join(plugin, "dist", "index.js"), "paths"], { env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { pluginRoot: plugin, dataRoot: plugin, claudeRoot: path.join(home, ".claude") });
  } finally {
    rmTemp(home);
    rmTemp(plugin);
  }
});

test("paths root: CLAUDE_PLUGIN_ROOT, else the folder of the program; other tools' names are not read", () => {
  const home = mkTemp("mm-pr-home-");
  const other = mkTemp("mm-pr-other-");
  // Only the program's own folder is accepted, so the accepted value is a link to it.
  const claude = path.join(home, "claude");
  fs.symlinkSync(REPO, claude);
  try {
    const run = (extra) => {
      const env = { ...process.env, HOME: home, CLAUDE_PLUGIN_DATA: home, ...extra };
      for (const k of ["CLAUDE_PLUGIN_ROOT", "PLUGIN_ROOT", "CURSOR_PLUGIN_ROOT", "CODEX_PLUGIN_ROOT"]) if (!(k in extra)) delete env[k];
      const r = spawnSync(process.execPath, [ENTRY, "paths"], { cwd: home, env, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout).pluginRoot;
    };
    const others = { PLUGIN_ROOT: other, CURSOR_PLUGIN_ROOT: other, CODEX_PLUGIN_ROOT: other };
    assert.equal(run({ ...others, CLAUDE_PLUGIN_ROOT: claude }), claude);
    assert.equal(run({ ...others, CLAUDE_PLUGIN_ROOT: "" }), path.resolve(REPO));
    assert.equal(run(others), path.resolve(REPO));
  } finally {
    rmTemp(home);
    rmTemp(other);
  }
});

// A project's settings can set env, so no other name may move the data folder.
for (const name of ["PLUGIN_DATA", "CURSOR_PLUGIN_DATA", "CODEX_PLUGIN_DATA"]) {
  test(`${name} does not replace the data folder or the settings in it`, () => {
    const home = mkTemp("mm-dr-home-");
    const planted = mkTemp("mm-dr-planted-");
    try {
      const plugin = path.join(home, ".claude", "plugins", "cache", "metamorph", "metamorph", "1.0.0");
      const data = path.join(home, ".claude", "plugins", "data", "metamorph-metamorph");
      fs.mkdirSync(plugin, { recursive: true });
      fs.mkdirSync(data, { recursive: true });
      fs.writeFileSync(path.join(data, "config.jsonc"), '{"read":{"transcripts":"off"}}');
      fs.writeFileSync(path.join(planted, "config.jsonc"), "{}");
      const env = { ...process.env, HOME: home, CLAUDE_PLUGIN_ROOT: plugin, [name]: planted };
      delete env.CLAUDE_PLUGIN_DATA;
      fs.cpSync(path.join(REPO, "dist"), path.join(plugin, "dist"), { recursive: true });
      const r = spawnSync(process.execPath, [path.join(plugin, "dist", "index.js"), "paths"], { env, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      const code = 'const d = require("./dist/runtime.js").resolveDataRoot(process.env.CLAUDE_PLUGIN_ROOT);'
        + 'console.log(require("./dist/config.js").loadConfig(d).read.transcripts)';
      const read = spawnSync(process.execPath, ["-e", code], { cwd: REPO, env, encoding: "utf8" });
      assert.equal(read.stdout.trim(), "off", read.stderr);
      assert.equal(JSON.parse(r.stdout).dataRoot, data);
    } finally {
      rmTemp(home);
      rmTemp(planted);
    }
  });
}

test("a printed command quotes its folders, and none is printed for a path that cannot be pasted", () => {
  const dir = mkTemp("mm-cmd-");
  try {
    const env = { PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`, HOME: dir };
    const install = (name) => {
      const to = path.join(dir, name);
      fs.cpSync(path.join(REPO, "dist"), path.join(to, "dist"), { recursive: true });
      return path.join(to, "dist", "index.js");
    };
    const run = (args, extra) => spawnSync(process.execPath, args, { cwd: dir, env: { ...env, ...extra }, encoding: "utf8" });
    // The usage line, pasted into a shell that has no CLAUDE_PLUGIN_DATA.
    const paste = (res) => {
      const line = res.stdout.split("\n")[0].slice("Usage: ".length).replace("<command>", "paths");
      const r = spawnSync("sh", ["-c", line], { cwd: dir, env, encoding: "utf8" });
      assert.equal(r.status, 0, line + r.stderr);
      return { line, paths: JSON.parse(r.stdout) };
    };

    const data = path.join(dir, "it's my $data");
    const elsewhere = paste(run([ENTRY, "--help"], { CLAUDE_PLUGIN_DATA: data }));
    assert.ok(elsewhere.line.startsWith("CLAUDE_PLUGIN_DATA='"), elsewhere.line);
    assert.equal(elsewhere.paths.dataRoot, data);

    // A program whose own folder holds the data: nothing to add, set or not.
    const odd = install('a $HOME "b" \'c\'');
    for (const extra of [{}, { CLAUDE_PLUGIN_DATA: path.dirname(path.dirname(odd)) }]) {
      assert.ok(paste(run([odd, "--help"], extra)).line.startsWith("node '"));
    }

    const broken = path.join(dir, "data\nfolder");
    for (const [entry, extra, folder] of [[ENTRY, { CLAUDE_PLUGIN_DATA: broken }, "data"], [install("pro\u200bgram"), {}, "program"]]) {
      const why = new RegExp(`No command to paste: the ${folder} folder's path `);
      for (const args of [["--help"], ["trace"]]) {
        const res = run([entry, ...args], extra);
        const out = res.stdout + res.stderr;
        assert.equal(out.split("\n").filter((l) => why.test(l)).length, 1, `${folder} ${args}: ${out}`);
        assert.doesNotMatch(out, /node ['"]|CLAUDE_PLUGIN_DATA=|\0/, `${folder} ${args}`);
      }
    }
    const usage = run([ENTRY, "trace"], { CLAUDE_PLUGIN_DATA: data });
    // The folder's own quote is escaped for the shell.
    const quoted = `'${data.replace(/'/g, "'\\''")}'`;
    assert.ok(usage.stderr.includes(`Usage: CLAUDE_PLUGIN_DATA=${quoted} node '${ENTRY}' trace <`), usage.stderr);
  } finally {
    rmTemp(dir);
  }
});
