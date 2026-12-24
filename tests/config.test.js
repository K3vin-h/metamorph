"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawnSync } = require("child_process");
const { mergeWithDefaults, loadConfig, setConfigValue, DEFAULTS } = require("../dist/config.js");
const { mkTemp, rmTemp } = require("./_setup.js");

test("mergeWithDefaults returns defaults for non-object input", () => {
  assert.deepEqual(mergeWithDefaults(null), DEFAULTS);
  assert.deepEqual(mergeWithDefaults("nope"), DEFAULTS);
});

test("numeric settings are clamped to their valid ranges", () => {
  const high = mergeWithDefaults({ warmupSessions: 999, flagThreshold: 500, improve: { minScore: 200 } });
  assert.equal(high.warmupSessions, 50);
  assert.equal(high.flagThreshold, 100);
  assert.equal(high.improve.minScore, 100);

  const low = mergeWithDefaults({ warmupSessions: 0, flagThreshold: -10 });
  assert.equal(low.warmupSessions, 1);
  assert.equal(low.flagThreshold, 0);
});

test("invalid types fall back to defaults", () => {
  const merged = mergeWithDefaults({ warmupSessions: "x", read: { transcripts: "bogus" } });
  assert.equal(merged.warmupSessions, DEFAULTS.warmupSessions);
  assert.equal(merged.read.transcripts, DEFAULTS.read.transcripts);
});

test("claudeMd scope parsing (true -> both, false -> false, passthrough, invalid -> default)", () => {
  assert.equal(mergeWithDefaults({ write: { targets: { claudeMd: true } } }).write.targets.claudeMd, "both");
  assert.equal(mergeWithDefaults({ write: { targets: { claudeMd: false } } }).write.targets.claudeMd, false);
  assert.equal(mergeWithDefaults({ write: { targets: { claudeMd: "local" } } }).write.targets.claudeMd, "local");
  assert.equal(
    mergeWithDefaults({ write: { targets: { claudeMd: "weird" } } }).write.targets.claudeMd,
    DEFAULTS.write.targets.claudeMd,
  );
});

test("denyGlobs keeps only string entries", () => {
  const merged = mergeWithDefaults({ read: { denyGlobs: ["**/*.env", 42, null, "secrets*"] } });
  assert.deepEqual(merged.read.denyGlobs, ["**/*.env", "secrets*"]);
});

test("loadConfig on a missing file returns defaults", () => {
  assert.deepEqual(loadConfig("/path/that/does/not/exist"), DEFAULTS);
});

test("loadConfig strips JSONC comments before parsing", () => {
  const root = mkTemp("mm-cfg-");
  try {
    const jsonc = [
      "{",
      '  // line comment with a fake "string"',
      '  "warmupSessions": 7, /* block */',
      '  "read": { "transcripts": "off" }',
      "}",
    ].join("\n");
    fs.writeFileSync(path.join(root, "config.jsonc"), jsonc, "utf8");
    const cfg = loadConfig(root);
    assert.equal(cfg.warmupSessions, 7);
    assert.equal(cfg.read.transcripts, "off");
  } finally {
    rmTemp(root);
  }
});

test("setConfigValue rejects prototype-pollution key segments", () => {
  const root = mkTemp("mm-cfg-");
  try {
    assert.throws(() => setConfigValue(root, "__proto__.polluted", "true"), /Invalid config key segment/);
    assert.equal({}.polluted, undefined);
  } finally {
    rmTemp(root);
  }
});

test("setConfigValue updates a valid nested key", () => {
  const root = mkTemp("mm-cfg-");
  try {
    setConfigValue(root, "warmupSessions", "9");
    assert.equal(loadConfig(root).warmupSessions, 9);
  } finally {
    rmTemp(root);
  }
});

// Non-default lists plus a comment, so any rewrite of the file shows up byte-wise.
const CUSTOM_LISTS = `{
  // hand-written
  "read": { "denyGlobs": ["private/**"] },
  "write": { "allow": ["agents/mine.md"], "deny": ["agents/locked.md"] },
  "trackers": ["langs"]
}
`;

function withCustomConfig(fn) {
  const root = mkTemp("mm-cfg-");
  const file = path.join(root, "config.jsonc");
  try {
    fs.writeFileSync(file, CUSTOM_LISTS, "utf8");
    fn(root, file);
  } finally {
    rmTemp(root);
  }
}

for (const key of [
  "read.denyGlobs",
  "write.allow",
  "write.deny",
  "trackers",
  "read",
  "write",
  "write.targets",
  "style",
  "improve",
  "read.denyGlobs.length",
]) {
  test(`setConfigValue refuses the list or group ${key} and writes nothing`, () => {
    withCustomConfig((root, file) => {
      assert.throws(() => setConfigValue(root, key, "0"), /is a list or group.*config\.jsonc in the data folder/);
      assert.equal(fs.readFileSync(file, "utf8"), CUSTOM_LISTS);
    });
  });
}

test("setConfigValue still sets scalars and unset optional roots, keeping custom lists", () => {
  withCustomConfig((root) => {
    const cursorRoot = path.join(os.homedir(), "mm-cursor");
    const codexRoot = path.join(os.homedir(), "mm-codex");
    setConfigValue(root, "write.targets.claudeMd", "true");
    setConfigValue(root, "read.cursorRoot", cursorRoot);
    setConfigValue(root, "read.codexRoot", codexRoot);
    const cfg = loadConfig(root);
    assert.equal(cfg.write.targets.claudeMd, "both");
    assert.equal(cfg.read.cursorRoot, cursorRoot);
    assert.equal(cfg.read.codexRoot, codexRoot);
    assert.deepEqual(cfg.read.denyGlobs, ["private/**"]);
    assert.deepEqual(cfg.write.deny, ["agents/locked.md"]);
  });
});

test("config-set on a list exits non-zero, explains why, and leaves config.jsonc unchanged", () => {
  withCustomConfig((root, file) => {
    const r = spawnSync(process.execPath, [path.join(__dirname, "..", "dist", "index.js"), "config-set", "read.denyGlobs", "x"], {
      env: { ...process.env, CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: root, HOME: root },
      encoding: "utf8",
    });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /read\.denyGlobs is a list or group/);
    assert.equal(fs.readFileSync(file, "utf8"), CUSTOM_LISTS);
  });
});

const TRAILING_COMMA = '{ "read": { "denyGlobs": ["private/**"], "transcripts": "off" }, }\n';
const UNPARSEABLE_MESSAGE = "config.jsonc in the data folder is not valid JSON. Nothing was changed; fix the file and try again.";

function runCli(root, ...args) {
  return spawnSync(process.execPath, [path.join(__dirname, "..", "dist", "index.js"), ...args], {
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: root, HOME: root },
    encoding: "utf8",
  });
}

for (const [label, content, message] of [
  ["a trailing comma", TRAILING_COMMA, /not valid JSON/],
  ["a top-level array", "[]\n", /not a JSON object/],
  ["a top-level null", "null\n", /not a JSON object/],
]) {
  test(`setConfigValue refuses a config.jsonc with ${label} and leaves it unchanged`, () => {
    withCustomConfig((root, file) => {
      fs.writeFileSync(file, content, "utf8");
      assert.throws(() => setConfigValue(root, "warmupSessions", "9"), message);
      assert.equal(fs.readFileSync(file, "utf8"), content);
    });
  });
}

// A directory in place of the file is unreadable for every user, root included.
test("setConfigValue refuses a config.jsonc that cannot be read", () => {
  withCustomConfig((root, file) => {
    fs.rmSync(file);
    fs.mkdirSync(file);
    assert.throws(() => setConfigValue(root, "warmupSessions", "9"), /Cannot read config\.jsonc in the data folder \(EISDIR\)/);
    assert.ok(fs.statSync(file).isDirectory());
  });
});

test("config-set on an unparseable config exits non-zero without printing its contents", () => {
  withCustomConfig((root, file) => {
    fs.writeFileSync(file, TRAILING_COMMA, "utf8");
    const r = runCli(root, "config-set", "warmupSessions", "9");
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr.trim(), UNPARSEABLE_MESSAGE);
    assert.equal(fs.readFileSync(file, "utf8"), TRAILING_COMMA);
  });
});

for (const args of [[], ["warmupSessions"]]) {
  test(`config-set with ${args.length} argument(s) prints usage and writes nothing`, () => {
    const root = mkTemp("mm-cfg-");
    try {
      const r = runCli(root, "config-set", ...args);
      assert.equal(r.status, 1);
      assert.equal(r.stdout, "");
      assert.equal(r.stderr.trim(), "Usage: config-set <key> <value>");
      assert.equal(fs.existsSync(path.join(root, "config.jsonc")), false);
    } finally {
      rmTemp(root);
    }
  });
}

test("config-set still accepts an explicit empty string value", () => {
  withCustomConfig((root) => {
    assert.equal(runCli(root, "config-set", "read.scope", "").status, 0);
    assert.equal(loadConfig(root).read.scope, DEFAULTS.read.scope);
  });
});

test("setConfigValue refuses a dangling config.jsonc symlink and keeps the link", () => {
  withCustomConfig((root, file) => {
    const target = path.join(root, "gone.jsonc");
    fs.rmSync(file);
    fs.symlinkSync(target, file);
    assert.throws(() => setConfigValue(root, "warmupSessions", "9"), /Cannot read config\.jsonc in the data folder \(ENOENT\)/);
    assert.ok(fs.lstatSync(file).isSymbolicLink());
    assert.equal(fs.readlinkSync(file), target);
  });
});

for (const [label, config, setting] of [
  ["a string for read.denyGlobs", { read: { denyGlobs: "private/**" } }, "read.denyGlobs"],
  ["101 deny globs", { read: { denyGlobs: Array(101).fill("private/**") } }, "read.denyGlobs"],
  ["a 257-character deny glob", { read: { denyGlobs: ["p".repeat(257)] } }, "read.denyGlobs"],
  ["an empty write.allow entry", { write: { allow: [""] } }, "write.allow"],
  ["a non-string write.deny entry", { write: { deny: ["agents/locked.md", 7] } }, "write.deny"],
  ["a null write.deny", { write: { deny: null } }, "write.deny"],
  ["a list for read", { read: ["off"] }, "read"],
  ["a string for write", { write: "private-value" }, "write"],
  ["a list for write.targets", { write: { targets: ["agents"] } }, "write.targets"],
]) {
  test(`setConfigValue refuses ${label} and leaves config.jsonc unchanged`, () => {
    withCustomConfig((root, file) => {
      const content = JSON.stringify(config);
      fs.writeFileSync(file, content, "utf8");
      assert.throws(() => setConfigValue(root, "warmupSessions", "9"), (err) =>
        err.message.startsWith(`${setting} in config.jsonc in the data folder must be `) && !err.message.includes("private"));
      assert.equal(fs.readFileSync(file, "utf8"), content);
    });
  });
}

test("setConfigValue keeps glob lists that sit exactly on the limits", () => {
  withCustomConfig((root, file) => {
    const globs = Array.from({ length: 100 }, (_, i) => String(i).padStart(256, "g"));
    fs.writeFileSync(file, JSON.stringify({ read: { denyGlobs: globs }, write: { allow: globs, deny: globs } }), "utf8");
    setConfigValue(root, "warmupSessions", "9");
    const cfg = loadConfig(root);
    assert.equal(cfg.warmupSessions, 9);
    assert.deepEqual([cfg.read.denyGlobs, cfg.write.allow, cfg.write.deny], [globs, globs, globs]);
  });
});
