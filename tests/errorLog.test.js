"use strict";
// What data/hook-errors.log may hold, and who may read what metamorph keeps. Made-up secrets, built here.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { mkTemp, rmTemp } = require("./_setup.js");
const { logHookError } = require("../dist/hookErrors.js");
const { ensurePersistentData } = require("../dist/runtime.js");
const { scrubSecrets } = require("../dist/security.js");

const INDEX = path.join(__dirname, "..", "dist", "index.js");
const onWindows = process.platform === "win32";

const temp = (run) => {
  const top = mkTemp("mm-log-");
  try {
    return run((...names) => path.join(top, ...names));
  } finally {
    rmTemp(top);
  }
};
// The command line in a home of its own, with a data folder that is not there yet.
const cli = (at, ...args) => spawnSync(process.execPath, [INDEX, ...args], {
  cwd: at(), encoding: "utf8", env: { PATH: process.env.PATH, HOME: at("home"), USERPROFILE: at("home"), CLAUDE_PLUGIN_DATA: at("data") },
});
const logOf = (at) => fs.readFileSync(at("data", "data", "hook-errors.log"), "utf8");
const logged = (text) => temp((at) => {
  logHookError(at("data"), "ctx", new Error(text));
  return logOf(at);
});

test("a damaged backup list puts none of its text in the error log", () => temp((at) => {
  fs.mkdirSync(at("home"));
  fs.mkdirSync(at("data", "backups"), { recursive: true });
  const marker = "QJX".repeat(4);
  // Node 26 quotes the text around the damage, Node 18 only the first letter.
  for (const bad of [marker, `{"entries":${marker}}`, `{"entries":{"a":"${marker}`, `["${marker}"]`]) {
    fs.writeFileSync(at("data", "backups", "manifest.json"), bad);
    for (const args of [["rollback-list"], ["rollback-file", at("home", "x.md")], ["rollback-run", "none"]]) {
      const { stdout, stderr } = cli(at, ...args);
      assert.ok(!(stdout + stderr).includes("QJX"), args[0]);
    }
  }
  const log = logOf(at);
  assert.match(log, /manifest\.json corrupted — rollback history unavailable: not valid JSON/);
  assert.match(log, /unexpected manifest shape/);
  assert.ok(!/QJX|'Q'/.test(log), log);
}));

// Every file and folder below dir that another account may use in any way.
function open(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    const { mode } = fs.statSync(file);
    return [...(mode & 0o077 ? [`${(mode & 0o777).toString(8)} ${path.relative(dir, file)}`] : []), ...(entry.isDirectory() ? open(file) : [])];
  });
}

for (const umask of [0o022, 0o002]) {
  test(`everything the commands create is private, under umask ${umask.toString(8)}`, { skip: onWindows }, () => temp((at) => {
    const before = process.umask(umask);
    try {
      const target = at("home", ".claude", "skills", "demo", "SKILL.md");
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const text = "---\nname: demo\ndescription: d\n---\nold words\n";
      fs.writeFileSync(target, text);
      const mode = fs.statSync(target).mode;
      assert.strictEqual(cli(at, "rollback-list").status, 0);
      assert.strictEqual(cli(at, "config-set", "no-such-key", "1").status, 1);
      fs.rmSync(at("data", "config.jsonc"));
      assert.strictEqual(cli(at, "config-set", "flagThreshold", "50").status, 0);
      // What version 1 would have left: a suggestion to review.
      const id = "run-1-demo";
      const write = (name, value) => {
        fs.mkdirSync(path.dirname(at("data", name)), { recursive: true, mode: 0o700 });
        fs.writeFileSync(at("data", name), JSON.stringify(value), { mode: 0o600 });
      };
      write("data/analysis.json", { agents: [], skills: [{ id: "demo", kind: "skill", path: "skills/demo/SKILL.md", absPath: target }] });
      write(`suggestions/${id}.record.json`, { suggestionId: id, target: "demo", targetPath: fs.realpathSync(target),
        baseHash: crypto.createHash("sha256").update(text).digest("hex") });
      write(`data/patch-${id}.json`, { suggestionId: id, target: "demo", rationale: "r", edits: [{ old: "old", new: "new" }] });
      for (const command of ["improve-review", "improve-approve"]) {
        const { status, stderr } = cli(at, command, id);
        assert.strictEqual(status, 0, stderr);
      }
      assert.ok(fs.readFileSync(target, "utf8").includes("new words"));
      assert.ok(fs.existsSync(at("data", "backups", "skills", "demo")) && fs.existsSync(at("data", "data", "hook-errors.log")));
      assert.deepStrictEqual(open(at("data")), []);
      assert.strictEqual(fs.statSync(at("data")).mode & 0o777, 0o700);
      // The user's own file keeps the access it had.
      assert.strictEqual(fs.statSync(target).mode, mode);
    } finally {
      process.umask(before);
    }
  }));
}

test("files taken over from the plugin folder become private", { skip: onWindows }, () => temp((at) => {
  const before = process.umask(0);
  try {
    const plugin = (...names) => at("plugin", ...names);
    for (const dir of ["data", "backups/agents", "suggestions"])
      fs.mkdirSync(plugin(dir), { recursive: true });
    for (const name of ["config.jsonc", "data/analysis.json", "suggestions/a.record.json"])
      fs.writeFileSync(plugin(name), "{}");
    fs.writeFileSync(plugin("backups/agents/a.metamorph-bak"), "x");
    const entries = { a: { originalPath: "/a", runId: "r", backupPath: plugin("backups/agents/a.metamorph-bak") }, b: 5 };
    fs.writeFileSync(plugin("backups/manifest.json"), JSON.stringify({ entries }));
    ensurePersistentData(plugin(), at("data"));
    assert.ok(fs.existsSync(at("data", "backups", "agents", "a.metamorph-bak")));
    assert.ok(fs.readdirSync(at("data", "backups")).some((name) => name.includes(".corrupt-")));
    assert.deepStrictEqual(open(at("data")), []);
  } finally {
    process.umask(before);
  }
}));

test("an error log from before is made private when it is written, trimmed or not", { skip: onWindows }, () => temp((at) => {
  const log = at("data", "data", "hook-errors.log");
  fs.mkdirSync(path.dirname(log), { recursive: true });
  for (const size of [1, 4000]) {
    fs.writeFileSync(log, `${"x".repeat(99)}\n`.repeat(size));
    fs.chmodSync(log, 0o664);
    logHookError(at("data"), "ctx", new Error("next"));
    assert.strictEqual(fs.statSync(log).mode & 0o777, 0o600);
    assert.match(logOf(at), /ctx: next\n$/);
  }
}));

const mixed = (length) => "Qw7xK2".repeat(Math.ceil(length / 6)).slice(0, length);
const hex = (length) => "3fa9c1".repeat(Math.ceil(length / 6)).slice(0, length);
const lower = "correct" + "horse" + "battery";
// [what, the secret, how it stands in a message]
const LEAKS = [
  ["a database password", mixed(12), (s) => `postgres://app:${s}@db.example/x`],
  ["a password with an @, a / and a quote", `p@${mixed(4)}/'${mixed(6)}`, (s) => `mysql://root:${s}@db.example:3306/x`],
  ["a password that is a word", lower, (s) => `redis://:${s}@cache.example`],
  ["a token as the user", hex(32), (s) => `https://${s}@git.example/r.git`],
  ["basic", mixed(16), (s) => `Authorization: Basic ${s}==`],
  ["basic alone", mixed(16), (s) => `sent basic ${s}`],
  ["another scheme", mixed(9), (s) => `"authorization": "ApiKey ${s}"`],
  ["digest", hex(32), (s) => `Authorization: Digest username="a", response="${s}"`],
  ["a cookie", mixed(10), (s) => `Cookie: a=1; sid=${s}`],
  ["an API key header", mixed(9), (s) => `x-api-key: ${s}`],
  ["an AWS secret", mixed(40), (s) => `aws_secret_access_key = ${s}`],
  ["an AWS secret in JSON", `${mixed(20)}/+${mixed(18)}`, (s) => `{"SecretAccessKey": "${s}"}`],
  ["an Azure key", `${mixed(86)}==`, (s) => `DefaultEndpointsProtocol=https;AccountKey=${s};EndpointSuffix=x`],
  ["an Azure bus key", `${mixed(43)}=`, (s) => `Endpoint=sb://x/;SharedAccessKey=${s}`],
  ["an Azure signature", `${mixed(43)}%3D`, (s) => `https://a.example/b?sv=1&sig=${s}`],
  ["a password in JSON", `${lower} staple`, (s) => `{"password":"${s}"}`],
  ["a password with an escaped quote", `ab\\"${lower}`, (s) => `{"password": "${s}"}`],
  ["JSON in JSON", lower, (s) => `{\\"password\\": \\"${s}\\"}`],
  ["a short password", "hunt" + "er2", (s) => `password: ${s}`],
  ["a password with a comma", `ab1,${lower}`, (s) => `DB_PASSWORD=${s}`],
  ["a client secret", mixed(12), (s) => `clientSecret=${s}`],
  ["an npm login", mixed(24), (s) => `_auth=${s}`],
  ["a private key field", mixed(24), (s) => `private_key: ${s}`],
  ...[["s" + "k-ant-api03-", 60], ["s" + "k-proj-", 60], ["gs" + "k_", 40], ["xa" + "i-", 60], ["pp" + "lx-", 40], ["r" + "8_", 37], ["pyp" + "i-", 60],
    ["sb_sec" + "ret_", 30], ["dop" + "_v1_", 50], ["dp." + "pt.", 40], ["gl" + "rt-", 20], ["ya" + "29.", 60], ["sn" + "trys_", 60], ["hv" + "s.", 40],
    ["nt" + "n_", 40], ["ATA" + "TT3", 60], ["xo" + "xe.xoxp-", 40], ["xo" + "xe-", 40], ["dckr" + "_pat_", 27], ["AB" + "SK", 60]]
    .map(([head, length]) => [`the prefix ${head}`, head + mixed(length), (s) => `Suggestion not found: ${s}`]),
  ...[["shp" + "at_", 32], ["da" + "pi", 32]].map(([head, length]) => [`the prefix ${head}`, head + hex(length), (s) => `Suggestion not found: ${s}`]),
  ["a Telegram token", `12345678${"90"}:${mixed(35)}`, (s) => `Invalid config key path: ${s}`],
  ["an Azure client secret", `${mixed(3)}8Q${"~"}${mixed(34)}`, (s) => `Invalid config key path: ${s}`],
];

test("no form of a credential reaches the error log", () => {
  for (const [what, secret, inText] of LEAKS) {
    for (const message of [inText(secret), `Cannot use '${inText(secret)}' here`]) {
      const log = logged(message);
      assert.ok(log.includes("[REDACTED]"), what);
      // Not the whole of it, nor any longer piece.
      for (const piece of [secret, ...secret.match(/[A-Za-z0-9]{6,}/g)])
        assert.ok(!log.includes(piece), `${what}: ${log}`);
    }
  }
});

// The label's rule must not take the start of a secret and leave the rest where scrubSecrets no longer knows it.
test("a secret behind a label or a scheme goes as a whole", () => {
  const body = mixed(40);
  const block = `-----BEGIN ${"PRIVATE"} KEY-----\n${body}\n-----END ${"PRIVATE"} KEY-----`;
  const jwt = ["ey" + "J" + mixed(20), mixed(30), mixed(24)].join(".");
  for (const [secret, text] of [
    [mixed(15), (s) => `token: Bearer ${s}`], [mixed(15), (s) => `token=Bearer ${s}`], [mixed(15), (s) => `{"token":"Bearer ${s}"}`],
    [body, () => `Authorization: ${block}`], [body, () => `Authorization: Bearer ${block}`], [body, () => `token:{"key":"${block}"}`],
    [body, () => `Authorization: ${block.split("\n").slice(0, 2).join("\n")}`],
    [jwt, (s) => `basic ${s}`], [jwt, (s) => `token: ${s}`],
  ]) {
    const log = logged(text(secret));
    for (const piece of secret.split("."))
      assert.ok(!log.includes(piece), log);
  }
});

test("an error log whose mode can't be changed is still trimmed", () => temp((at) => {
  const log = at("data", "data", "hook-errors.log");
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, `${"x".repeat(99)}\n`.repeat(4000));
  fs.chmodSync(log, 0o664);
  const { chmodSync } = fs;
  fs.chmodSync = () => { throw Object.assign(new Error("refused"), { code: "EPERM" }); };
  try {
    logHookError(at("data"), "ctx", new Error("next"));
  } finally {
    fs.chmodSync = chmodSync;
  }
  assert.ok(fs.statSync(log).size < 12000);
  assert.match(logOf(at), /ctx: next\n$/);
}));

test("a mistyped argument that holds a password is not logged", () => temp((at) => {
  fs.mkdirSync(at("home"));
  const secret = mixed(14);
  for (const args of [["config-set", `postgres://app:${secret}@db/x`, "1"], ["rollback-file", `https://a:${secret}@e.example/r`],
    ["improve-review", `AccountKey=${secret}`]])
    assert.strictEqual(cli(at, ...args).status, 1);
  assert.ok(!logOf(at).includes(secret), logOf(at));
}));

test("ordinary messages and paths stay readable in the error log", () => {
  for (const text of [
    "ENOENT: no such file or directory, open '/home/me/.claude/agents/token-tool.md'",
    "EACCES: permission denied, open '/home/me/api-keys/secret-scanner/SKILL.md'",
    "Cannot write /home/me/.claude/plugins/data/metamorph/config.jsonc (EROFS). Nothing was changed.",
    "Path rejected: /srv/app/skills/password-rules/SKILL.md is outside allowed roots or uses path traversal",
    "Invalid config key path: read.transcripts",
    "Suggestion record for run-1767000000000-abcdef-token-tool is malformed (target); it cannot be used",
    "Target id secret-scanner does not correspond to the file skills/scan/SKILL.md",
    "Timed out waiting for lock /home/me/data/backups/.manifest.lock",
    "Write not allowed (deny) for agents/basic-authentication.md",
    "Basic authentication failed; basic configuration/information is missing",
    "http://127.0.0.1:4870/ and http://localhost:3000/@vite/client did not answer",
    "https://registry.npmjs.org/@scope/pkg and git@github.com:me/repo.git",
    "ssh://git@github.com/me/repo.git",
    "the folder PWD=/home/me/work is gone",
    "xai-helper-for-long-project-names and pypi-publish-with-many-words.md",
    "Backup manifest is corrupt; refusing to write so rollback history is not silently lost.",
  ])
    assert.ok(logged(text).endsWith(` ctx: ${text}\n`), logged(text));
});

test("the parked filter keeps the patterns it had", () => {
  assert.strictEqual(scrubSecrets(`x postgres://app:${mixed(12)}@db/x`), `x postgres://app:${mixed(12)}@db/x`);
});

test("a long hostile message is scrubbed in linear time", { timeout: 60000 }, () => {
  const seeds = ["://", "://a:", ":a", "://a:b", "://a:@", "basic ", "basic a", "Basic aA", "token", "token=", "token \"", "token:\"a\\", "secret_access_", "sig=a",
    "password: ", "password\\\\\\\"", "passwordpassword", "authorization", "authorization:", "authorization: \n", "cookie\"", " ", "gsk_", "a", "xai-a", "xai-", "=", "\"",
    "1234567890:", "aaa8Q~", "8Q~", "PWD=/", "pwd = "];
  const took = (seed, length) => {
    const text = seed.repeat(length / seed.length);
    const from = process.cpuUsage().user;
    logHookError(path.join(__dirname, "no-such", "\0"), "ctx", text);
    return (process.cpuUsage().user - from) / 1000;
  };
  // The path can't be used, so the message goes to stderr: that is left out of what is measured.
  const { write } = process.stderr;
  process.stderr.write = () => true;
  try {
    for (const seed of seeds) {
      const least = Math.min(...[1, 2, 3].map(() => took(seed, 400000)));
      assert.ok(least < 1500, `${JSON.stringify(seed)}: ${least} ms for 400 kB`);
    }
    // No limit of the engine is met either.
    took(`password:"${"a\\".repeat(4)}`, 8e6);
  } finally {
    process.stderr.write = write;
  }
});
