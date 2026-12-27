"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawnSync } = require("child_process");
const { mergeWithDefaults, loadConfig, setConfigValue, assertValidPayload, readConfigForUpdate, DEFAULTS } = require("../dist/config.js");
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
      env: { ...process.env, CLAUDE_PLUGIN_DATA: root, HOME: root },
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
  // Run from the folder itself, so it is plugin and data folder in one and nothing is seeded into it.
  fs.cpSync(path.join(__dirname, "..", "dist"), path.join(root, "dist"), { recursive: true });
  return spawnSync(process.execPath, [path.join(root, "dist", "index.js"), ...args], {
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

// An undo reads the settings with this: a broken file must not swap the user's rules for the defaults.
for (const [label, content] of [
  ["a trailing comma", '{"write":{"targets":{"skills":false}},}'],
  ["a wrong type", '{"write":{"targets":{"skills":"false"}}}'],
]) {
  test(`readConfigForUpdate refuses a config.jsonc with ${label}`, () => {
    withCustomConfig((root, file) => {
      fs.writeFileSync(file, content, "utf8");
      assert.throws(() => readConfigForUpdate(root, root, false), /config\.jsonc.*fix the file and try again/);
    });
  });
}

test("readConfigForUpdate reads a linked config.jsonc when nothing is being saved", { skip: process.platform === "win32" }, () => {
  withCustomConfig((root, file) => {
    fs.writeFileSync(file, '{"write":{"targets":{"skills":false}}}', "utf8");
    fs.renameSync(file, `${file}.real`);
    fs.symlinkSync(`${file}.real`, file);
    assert.equal(readConfigForUpdate(root, root, false).write.targets.skills, false);
  });
});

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

test("config-set treats an explicit empty string as a value, not a missing argument", () => {
  withCustomConfig((root, file) => {
    const r = runCli(root, "config-set", "read.scope", "");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^read\.scope /);
    assert.equal(fs.readFileSync(file, "utf8"), CUSTOM_LISTS);
  });
});

test("setConfigValue refuses a dangling config.jsonc symlink and keeps the link", () => {
  withCustomConfig((root, file) => {
    const target = path.join(root, "gone.jsonc");
    fs.rmSync(file);
    fs.symlinkSync(target, file);
    assert.throws(() => setConfigValue(root, "warmupSessions", "9"), /config\.jsonc in the data folder is a link/);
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

const FULL_PAYLOAD = JSON.stringify({ ...DEFAULTS, warmupSessions: 12 });

for (const [label, payload, message] of [
  ["a string", '"private-value"', /^The config-write payload is not a JSON object\. Nothing was written\.$/],
  ["an array", "[]", /is not a JSON object/],
  ["null", "null", /is not a JSON object/],
  ["a string read", '{"read":"private-value"}', /^read in the config-write payload must be an object\. Nothing was written\.$/],
  ["a list write", '{"write":[]}', /^write in the config-write payload must be an object/],
  ["a list write.targets", '{"write":{"targets":[]}}', /^write\.targets in the config-write payload/],
  ["a string read.denyGlobs", '{"read":{"denyGlobs":"private/**"}}', /^read\.denyGlobs in the config-write payload must be a list/],
  ["a non-string write.allow entry", '{"write":{"allow":[7]}}', /^write\.allow in the config-write payload/],
  ["a null write.deny", '{"write":{"deny":null}}', /^write\.deny in the config-write payload/],
]) {
  test(`config-write refuses ${label}, says why, and writes nothing`, () => {
    withCustomConfig((root, file) => {
      const r = runCli(root, "config-write", payload);
      assert.equal(r.status, 1);
      assert.equal(r.stdout, "");
      assert.match(r.stderr.trim(), message);
      assert.ok(!r.stderr.includes("private"));
      assert.equal(fs.readFileSync(file, "utf8"), CUSTOM_LISTS);
    });
  });
}

test("config-write with no argument prints usage and writes nothing", () => {
  withCustomConfig((root, file) => {
    const r = runCli(root, "config-write");
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr.trim(), "Usage: config-write <json>");
    assert.equal(fs.readFileSync(file, "utf8"), CUSTOM_LISTS);
  });
});

for (const [label, payload, warmup] of [["a full wizard payload", FULL_PAYLOAD, 12], ["a payload with only the exclusion lists", '{"trace":{"exclude":{"agents":[],"projects":[],"sessions":[]}}}', DEFAULTS.warmupSessions]]) {
  test(`config-write saves ${label} over a broken file`, () => {
    withCustomConfig((root, file) => {
      fs.writeFileSync(file, TRAILING_COMMA, "utf8");
      const r = runCli(root, "config-write", payload);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), "Config saved.");
      assert.equal(loadConfig(root).warmupSessions, warmup);
    });
  });
}

// The target lives in another folder, as with a dotfiles checkout.
function withLinkedConfig(fn) {
  withCustomConfig((root, file) => {
    const elsewhere = mkTemp("mm-cfg-target-");
    const target = path.join(elsewhere, "shared.jsonc");
    try {
      fs.writeFileSync(target, CUSTOM_LISTS, "utf8");
      fs.rmSync(file);
      fs.symlinkSync(target, file);
      fn({ root, file, target, elsewhere });
    } finally {
      rmTemp(elsewhere);
    }
  });
}

const LINK_MESSAGE = "config.jsonc in the data folder is a link. Nothing was changed; edit the file it points to, or replace the link with a regular file.";
const FOREIGN = '{ "permissions": { "deny": ["Read(private)"] }, "hooks": {} }\n';

for (const [label, content] of [["a config", CUSTOM_LISTS], ["a foreign JSON file", FOREIGN], ["a broken file", TRAILING_COMMA], ["nothing", null]]) {
  for (const args of [["config-set", "warmupSessions", "9"], ["config-write", FULL_PAYLOAD]]) {
    test(`${args[0]} refuses a config.jsonc link to ${label} and changes nothing`, () => {
      withLinkedConfig(({ root, file, target }) => {
        if (content === null) fs.rmSync(target);
        else fs.writeFileSync(target, content, "utf8");
        const r = runCli(root, ...args);
        assert.equal(r.status, 1);
        assert.equal(r.stdout, "");
        assert.equal(r.stderr.trim(), LINK_MESSAGE);
        assert.equal(fs.readlinkSync(file), target);
        if (content === null) assert.ok(!fs.existsSync(target));
        else assert.equal(fs.readFileSync(target, "utf8"), content);
      });
    });
  }
}

test("loadConfig still reads through a config.jsonc link", () => {
  withLinkedConfig(({ root }) => {
    assert.deepEqual(loadConfig(root).read.denyGlobs, ["private/**"]);
  });
});

test("config-set and config-write work in a data folder reached through a linked parent", () => {
  withCustomConfig((root) => {
    const linked = `${root}-link`;
    fs.symlinkSync(root, linked);
    try {
      assert.equal(runCli(linked, "config-set", "warmupSessions", "9").status, 0);
      assert.equal(runCli(linked, "config-write", FULL_PAYLOAD).status, 0);
      assert.equal(loadConfig(root).warmupSessions, 12);
    } finally {
      fs.unlinkSync(linked);
    }
  });
});

test("config-write gives fixed text when config.jsonc is a directory", () => {
  withCustomConfig((root, file) => {
    fs.rmSync(file);
    fs.mkdirSync(file);
    const r = runCli(root, "config-write", FULL_PAYLOAD);
    assert.equal(r.status, 1);
    assert.equal(r.stderr.trim(), "config.jsonc in the data folder is not a regular file. Nothing was changed.");
  });
});

test("migration does not copy settings through a dangling config.jsonc link", () => {
  withLinkedConfig(({ root: data, file, target }) => {
    // Nested, so other tests' temp folders are not siblings the migration would scan
    const base = mkTemp("mm-cfg-plugin-");
    const plugin = path.join(base, "plugin");
    try {
      fs.mkdirSync(plugin);
      fs.rmSync(target);
      fs.writeFileSync(path.join(plugin, "config.jsonc"), CUSTOM_LISTS, "utf8");
      fs.cpSync(path.join(__dirname, "..", "dist"), path.join(plugin, "dist"), { recursive: true });
      const r = spawnSync(process.execPath, [path.join(plugin, "dist", "index.js"), "rollback-list"], {
        env: { ...process.env, CLAUDE_PLUGIN_ROOT: plugin, CLAUDE_PLUGIN_DATA: data, HOME: data },
        encoding: "utf8",
      });
      assert.equal(r.status, 0, r.stderr);
      assert.ok(fs.existsSync(path.join(data, ".migrated")));
      assert.ok(!fs.existsSync(target));
      assert.equal(fs.readlinkSync(file), target);
    } finally {
      rmTemp(base);
    }
  });
});

for (const [key, value] of [
  ["write.targets.agents", "0"],
  ["write.targets.skills", "no"],
  ["write.targets.claudeMd", "yes"],
  ["read.transcripts", "Off"],
  ["read.trackCursor", "no"],
  ["read.trackCodex", "False"],
  ["read.mistakeTracking", "off"],
  ["read.scope", "all"],
  ["read.cursorRoot", "/"],
  ["improve.skipNeverInvoked", "1"],
  ["warmupSessions", "999"],
  ["flagThreshold", "high"],
  ["mode", "auto"],
  ["read.transcript", "off"],
  ["constructor", "1"],
]) {
  test(`config-set refuses ${key}=${value}, names the key and writes nothing`, () => {
    withCustomConfig((root, file) => {
      assert.throws(() => setConfigValue(root, key, value), (err) => err.message.startsWith(`${key} `) && /Nothing was changed/.test(err.message));
      assert.equal(fs.readFileSync(file, "utf8"), CUSTOM_LISTS);
    });
  });
}

for (const [key, value, expected] of [
  ["write.targets.claudeMd", "true", "both"],
  ["write.targets.claudeMd", "false", false],
  ["write.targets.claudeMd", "local", "local"],
  ["write.targets.agents", "false", false],
  ["read.transcripts", "off", "off"],
  ["warmupSessions", "50", 50],
  ["flagThreshold", "0", 0],
  ["mode", "suggest", "suggest"],
]) {
  test(`config-set saves ${key}=${value}`, () => {
    withCustomConfig((root) => {
      setConfigValue(root, key, value);
      assert.equal(key.split(".").reduce((o, k) => o[k], loadConfig(root)), expected);
    });
  });
}

for (const [name, payload] of [
  ["write.targets.agents", { write: { targets: { agents: "false" } } }],
  ["write.targets.skills", { write: { targets: { skills: 0 } } }],
  ["read.trackCursor", { read: { trackCursor: "no" } }],
  ["read.trackCodex", { read: { trackCodex: null } }],
  ["read.mistakeTracking", { read: { mistakeTracking: "false" } }],
  ["read.transcripts", { read: { transcripts: "Off" } }],
]) {
  test(`a wrong-typed ${name} is refused in the file and in a config-write payload`, () => {
    withCustomConfig((root, file) => {
      const content = JSON.stringify(payload);
      const w = runCli(root, "config-write", content);
      assert.equal(w.status, 1);
      assert.ok(w.stderr.startsWith(`${name} in the config-write payload must be `), w.stderr);
      assert.equal(fs.readFileSync(file, "utf8"), CUSTOM_LISTS);
      fs.writeFileSync(file, content, "utf8");
      assert.throws(() => setConfigValue(root, "warmupSessions", "9"), (err) =>
        err.message.startsWith(`${name} in config.jsonc in the data folder must be `));
      assert.equal(fs.readFileSync(file, "utf8"), content);
    });
  });
}

test("loadConfig logs fixed text for a parse failure, never the file's contents", () => {
  withCustomConfig((root, file) => {
    fs.writeFileSync(file, '{ "private-value": nope }', "utf8");
    assert.deepEqual(loadConfig(root), DEFAULTS);
    const log = fs.readFileSync(path.join(root, "data", "hook-errors.log"), "utf8");
    assert.match(log, /^\[[^\]]+\] load-config: config\.jsonc is not valid JSON; using defaults\n$/);
  });
});

test("loadConfig still logs the real error for a file it cannot read", () => {
  withCustomConfig((root, file) => {
    fs.rmSync(file);
    fs.mkdirSync(file);
    loadConfig(root);
    assert.match(fs.readFileSync(path.join(root, "data", "hook-errors.log"), "utf8"), /load-config: EISDIR/);
  });
});

const EXCLUDE = { agents: ["Explore"], projects: ["~/private"], sessions: ["abcdef12"] };
const readExcludeOf = (root) => JSON.parse(fs.readFileSync(path.join(root, "config.jsonc"), "utf8")).trace?.exclude;

test("config-set keeps the user's trace exclusions", () => {
  const root = mkTemp("mm-excl-");
  try {
    fs.writeFileSync(path.join(root, "config.jsonc"), JSON.stringify({ trace: { exclude: EXCLUDE } }));
    setConfigValue(root, "warmupSessions", "3");
    assert.deepEqual(readExcludeOf(root), EXCLUDE);
  } finally {
    rmTemp(root);
  }
});

test("a config without trace gets three empty exclusion lists, each its own copy", () => {
  const empty = { agents: [], projects: [], sessions: [] };
  const merged = mergeWithDefaults({});
  assert.deepEqual(merged.trace.exclude, empty);
  merged.trace.exclude.agents.push("x");
  assert.deepEqual(DEFAULTS.trace.exclude, empty);
  assert.deepEqual(mergeWithDefaults(null).trace.exclude, empty);
});

for (const [name, trace] of [
  ["trace", []],
  ["trace.exclude", { exclude: "Explore" }],
  ["trace.exclude.agents", { exclude: { agents: "Explore" } }],
  ["trace.exclude.projects", { exclude: { projects: ["  "] } }],
  ["trace.exclude.sessions", { exclude: { sessions: [12345678] } }],
  ["trace.exclude.agents", { exclude: { agents: Array(201).fill("a") } }],
]) {
  test(`a malformed ${name} is refused by config-set and config-write (${JSON.stringify(trace).slice(0, 50)})`, () => {
    const root = mkTemp("mm-excl-");
    try {
      const file = path.join(root, "config.jsonc");
      const before = JSON.stringify({ trace });
      fs.writeFileSync(file, before);
      const says = (err) => err.message.startsWith(`${name} in `);
      assert.throws(() => setConfigValue(root, "warmupSessions", "3"), says);
      assert.equal(fs.readFileSync(file, "utf8"), before);
      assert.throws(() => assertValidPayload({ trace }), says);
    } finally {
      rmTemp(root);
    }
  });
}

test("200 exclusions are kept", () => {
  const root = mkTemp("mm-excl-");
  try {
    const agents = Array.from({ length: 200 }, (_, i) => `a${i}`);
    fs.writeFileSync(path.join(root, "config.jsonc"), JSON.stringify({ trace: { exclude: { agents } } }));
    setConfigValue(root, "warmupSessions", "3");
    assert.deepEqual(readExcludeOf(root).agents, agents);
  } finally {
    rmTemp(root);
  }
});

for (const [name, exclude] of [
  ["trace.exclude.projects", { projects: ["metamorph"] }],
  ["trace.exclude.projects", { projects: ["/srv/*"] }],
  ["trace.exclude.sessions", { sessions: ["abc"] }],
  ["trace.exclude", { agent: ["Explore"] }],
]) {
  test(`H8, L10: ${JSON.stringify(exclude)} is refused, since it would hide nothing`, () => {
    withCustomConfig((root, file) => {
      const content = JSON.stringify({ trace: { exclude } });
      fs.writeFileSync(file, content, "utf8");
      assert.throws(() => setConfigValue(root, "warmupSessions", "3"), (err) => err.message.startsWith(`${name} in config.jsonc`));
      assert.equal(fs.readFileSync(file, "utf8"), content);
      const r = runCli(root, "config-write", content);
      assert.equal(r.status, 1);
      assert.ok(r.stderr.startsWith(`${name} in the config-write payload must be `), r.stderr);
    });
  });
}

test("M6: config-write keeps the exclusion lists a payload leaves out", () => {
  withCustomConfig((root, file) => {
    const write = (payload) => {
      fs.writeFileSync(file, `// mine\n${JSON.stringify({ trace: { exclude: EXCLUDE } })}`, "utf8");
      const r = runCli(root, "config-write", JSON.stringify(payload));
      assert.equal(r.status, 0, r.stderr);
      return readExcludeOf(root);
    };
    assert.deepEqual(write({ warmupSessions: 7 }), EXCLUDE);
    assert.deepEqual(write({ trace: { exclude: { agents: ["Plan"] } } }), { ...EXCLUDE, agents: ["Plan"] });
    assert.deepEqual(write({ trace: { exclude: { agents: [], projects: [], sessions: [] } } }), { agents: [], projects: [], sessions: [] });
  });
});

test("M6: config-write does not replace exclusions it can't read", () => {
  withCustomConfig((root, file) => {
    for (const broken of ['{ "trace": { "exclude": { "agents": ["private-value"], } } }', '{ "trace": { "exclude": { "agents": "private-value" } } }']) {
      fs.writeFileSync(file, broken, "utf8");
      const r = runCli(root, "config-write", '{"warmupSessions":7}');
      assert.equal(r.status, 1);
      assert.match(r.stderr, /Nothing was written/);
      assert.ok(!r.stderr.includes("private"));
      assert.equal(fs.readFileSync(file, "utf8"), broken);
      assert.equal(runCli(root, "config-write", FULL_PAYLOAD).status, 0, "a payload with all three lists replaces it");
    }
  });
});

test("trace.names is true unless it is set to false, and config-set changes it", () => {
  assert.equal(DEFAULTS.trace.names, true);
  assert.equal(mergeWithDefaults({}).trace.names, true);
  assert.equal(mergeWithDefaults({ trace: { names: false } }).trace.names, false);
  withCustomConfig((root, file) => {
    fs.writeFileSync(file, "{}", "utf8");
    setConfigValue(root, "trace.names", "false");
    assert.equal(loadConfig(root).trace.names, false);
    setConfigValue(root, "warmupSessions", "3");
    assert.equal(loadConfig(root).trace.names, false);
    setConfigValue(root, "trace.names", "true");
    assert.equal(loadConfig(root).trace.names, true);
    assert.throws(() => setConfigValue(root, "trace.names", "no"), /trace\.names/);
  });
});

test("a trace.names that is not true or false is refused", () => {
  withCustomConfig((root, file) => {
    fs.writeFileSync(file, '{"trace":{"names":"private-value"}}', "utf8");
    const says = (err) => err.message.startsWith("trace.names in ") && err.message.includes("true or false") && !err.message.includes("private");
    assert.throws(() => setConfigValue(root, "warmupSessions", "3"), says);
    assert.throws(() => assertValidPayload({ trace: { names: 0 } }), says);
  });
});
