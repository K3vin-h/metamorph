"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { matchGlob, checkReadPermission, isReadDenied, compileGlobs } = require("../dist/permissions.js");
const { isDenied, deniedInCall, deniedInOutput } = require("../dist/trace/sensitive.js");
const { loadPrivacy } = require("../dist/trace/privacy.js");
const { loadConfig } = require("../dist/config.js");

// Not below /home: on macOS every look there asks the automounter, and one test looks thousands of times.
const CLAUDE_ROOT = path.join(path.sep, "made-up", "u", ".claude");
const DENY = ["projects/**/secrets*", "**/*.env*", "**/.env", "**/credentials*"];

function underRoot(...parts) {
  return path.join(CLAUDE_ROOT, ...parts);
}

test("matchGlob handles **/, ** and * segments", () => {
  assert.ok(matchGlob("**/*.env*", "projects/foo/.env"));
  assert.ok(matchGlob("**/*.env*", "a/b/c/config.env.local"));
  assert.ok(matchGlob("agents/*", "agents/foo.md"));
  assert.ok(!matchGlob("agents/*", "agents/nested/foo.md"));
});

test("matchGlob rejects path traversal and absolute paths", () => {
  assert.ok(!matchGlob("**", "../escape"));
  assert.ok(!matchGlob("**", path.join(path.sep, "etc", "passwd")));
});

test("checkReadPermission denies files matching deny globs", () => {
  assert.ok(!checkReadPermission(underRoot("projects", "x", "secrets.txt"), DENY, CLAUDE_ROOT));
  assert.ok(!checkReadPermission(underRoot("projects", "x", "deep", ".env"), DENY, CLAUDE_ROOT));
  assert.ok(!checkReadPermission(underRoot("any", "where", "credentials.json"), DENY, CLAUDE_ROOT));
});

test("checkReadPermission allows ordinary agent and skill files", () => {
  assert.ok(checkReadPermission(underRoot("agents", "architect.md"), DENY, CLAUDE_ROOT));
  assert.ok(checkReadPermission(underRoot("skills", "tdd", "SKILL.md"), DENY, CLAUDE_ROOT));
});

test("checkReadPermission denies paths that escape the claude root", () => {
  assert.ok(!checkReadPermission(path.join(path.sep, "etc", "passwd"), DENY, CLAUDE_ROOT));
});

// A made-up home, reached plainly or through links. "real*" is the resolved spelling of each place.
function madeUpHome(t, layout) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mm-deny-")));
  const realHome = path.join(base, "disk", "u");
  const linkTarget = layout.claude === "in home" ? path.join(realHome, "dot", "claude") : path.join(base, "dotfiles", "claude");
  const realClaude = layout.claude ? linkTarget : path.join(realHome, ".claude");
  const home = layout.home ? path.join(base, "home") : realHome;
  fs.mkdirSync(realHome, { recursive: true });
  fs.mkdirSync(realClaude, { recursive: true });
  if (layout.claude) fs.symlinkSync(realClaude, path.join(realHome, ".claude"), "dir");
  if (layout.home) fs.symlinkSync(realHome, home, "dir");
  const names = ["HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_PLUGIN_DATA"];
  const saved = names.map((n) => process.env[n]);
  process.env.HOME = home;
  process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
  process.env.CLAUDE_PLUGIN_DATA = path.join(base, "data");
  t.after(() => {
    names.forEach((n, i) => (saved[i] === undefined ? delete process.env[n] : (process.env[n] = saved[i])));
    fs.rmSync(base, { recursive: true, force: true });
  });
  return { base, home, realHome, realClaude, claude: path.join(home, ".claude") };
}

const both = (file, rules, root, platform) => ({
  watcher: isReadDenied(file, rules, root, platform),
  trace: isDenied(file, { denyGlobs: rules, claudeRoot: root }),
});

// [rule, file below the made-up places, denied]. H = home, C = Claude folder, B = the temp base.
const TABLE = [
  ["notes/**", "C/notes/a.md", true],
  ["notes/**", "C/other/a.md", false],
  ["**/private/**", "H/p/private/a.md", true],
  ["B/abs/x/**", "B/abs/x/a.md", true],
  ["B/abs/x/**", "B/abs/y/a.md", false],
  ["/B/abs/x/**", "B/abs/x/a.md", true], // "//abs", Claude Code's spelling
  ["H/n/**", "H/n/a.md", true],
  ["C/notes/**", "C/notes/a.md", true],
  ["~/x/**", "H/x/a.md", true],
  ["-H/n/**", "H/n/a.md", true], // the form without the leading slash, which already worked
  ["-B/abs/x/**", "B/abs/x/a.md", true],
  ["~/*/?a*/**/*.md", "H/x/za/b/c.md", true],
  ["~/x/**", "H/y/a.md", false],
  ["~/x/**", "B/x/a.md", false],
  ["~/.claude/notes/**", "C/notes/a.md", true],
  ["~/x/*.md", "H/x/deep/a.md", false],
  ["~/**/*a*/**/*.md", "H/x/a/b/c.md", true], // enough wildcards for the trace's own matcher
  ["~/**/*a*/**/*.md", "H/x/b/c.md", false],
  ["/**", "B/abs/x/a.md", true],
  ["~/**", "H/anything", true],
  ["~/**", "B/abs/x/a.md", false],
  ["/", "B/abs/x/a.md", false],
  ["~/", "H/x/a.md", false],
  ["~", "H/x/a.md", false],
  ["*/a.md", "B/a.md", false],
  ["~/x/", "H/x/deep/a.md", true], // a trailing "/" means the folder's contents
  ["B/abs//x/", "B/abs/x/a.md", true],
  ["~//x/**", "H/x/a.md", true],
  ["~/x~/", "H/x~/a.md", true],
];

const LAYOUTS = { plain: {}, "linked home": { home: true }, "linked .claude": { claude: true }, "both linked": { home: true, claude: true },
  "both linked, .claude inside home": { home: true, claude: "in home" } };

for (const [name, layout] of Object.entries(LAYOUTS)) {
  test(`both readers agree on every rule and spelling: ${name}`, (t) => {
    const m = madeUpHome(t, layout);
    // every spelling of each place, for the file
    const places = {
      H: [m.home, m.realHome],
      C: [m.claude, path.join(m.realHome, ".claude"), m.realClaude,
        ...(layout.claude === "in home" ? [path.join(m.home, "dot", "claude")] : [])],
      B: [m.base],
    };
    for (const [rule, file, denied] of TABLE) {
      // a rule is written with the plain spelling; "B/..." becomes "/tmp/..." and "/B/..." becomes "//tmp/..."
      const written = rule.replace(/^([/-]?)([HCB])(?=\/)/, (_, mark, p) =>
        mark === "-" ? places[p][0].slice(1) : mark + places[p][0]);
      for (const root of places[file[0]]) {
        const target = path.join(root, file.slice(2));
        for (const platform of ["linux", "darwin", "win32"]) {
          assert.deepStrictEqual(both(target, [written], m.claude, platform), { watcher: denied, trace: denied },
            `${rule} ${file} via ${root} on ${platform}`);
        }
      }
    }
  });
}

test("a tool call is judged the same through linked folders and ~", (t) => {
  const m = madeUpHome(t, { home: true, claude: true });
  const realFile = path.join(m.realHome, "p", "a.md");
  const cases = [
    ["notes/**", `cat ${path.join(m.realClaude, "notes", "a.md")}`],
    ["notes/**", "cat ~/.claude/notes/a.md"], // no rooted rule needed
    [path.join(m.home, "p", "**").slice(1), `cat ${realFile}`],
    ["~/p/**", `cat ${realFile}`],
  ];
  for (const [rule, command] of cases) {
    const privacy = { denyGlobs: [rule], claudeRoot: m.claude };
    assert.strictEqual(deniedInCall("Bash", { command }, m.base, privacy), true, `${rule}: ${command}`);
  }
});

test("a claude root given by its real-home spelling still reaches the link's target", (t) => {
  const m = madeUpHome(t, { home: true, claude: true });
  const rule = path.join(m.realClaude, "notes", "**").slice(1);
  const file = path.join(m.claude, "notes", "a.md");
  assert.deepStrictEqual(both(file, [rule], path.join(m.realHome, ".claude"), "linux"), { watcher: true, trace: true });
});

test("repeated **/ in a rule does not stall the watcher", () => {
  const started = Date.now();
  const file = path.join(CLAUDE_ROOT, "projects", "-w", "s.jsonl");
  assert.strictEqual(isReadDenied(file, ["/" + "**/".repeat(60) + "zz"], CLAUDE_ROOT), false);
  assert.ok(Date.now() - started < 500);
});

test("Windows spellings: a drive-letter claude root and a backslash working folder", (t) => {
  const saved = process.env.HOME;
  process.env.HOME = "C:\\Users\\u";
  t.after(() => (saved === undefined ? delete process.env.HOME : (process.env.HOME = saved)));
  const claudeRoot = "C:/Users/u/.claude";
  for (const rule of ["Users/u/.claude/projects/**", "Users/**", "projects/**"]) {
    assert.strictEqual(isDenied("C:\\Users\\u\\.claude\\projects\\f", { denyGlobs: [rule], claudeRoot }), true, rule);
  }
  const privacy = { denyGlobs: ["~/private/**"], claudeRoot };
  for (const [command, cwd] of [["cat f", "C:\\Users\\u\\private"], ["cat private/f", "C:\\Users\\u"]]) {
    assert.strictEqual(deniedInCall("Bash", { command }, cwd, privacy), true, `${command} in ${cwd}`);
  }
  assert.strictEqual(deniedInOutput("private/f:3:hello", "C:\\Users\\u", privacy), true);
});

test("rooted rules fold case on macOS and Windows", (t) => {
  const m = madeUpHome(t, {});
  const file = path.join(m.home.toUpperCase(), "Secret", "a.md");
  for (const platform of ["darwin", "win32"]) {
    for (const rule of ["~/secret/**", `${m.home}/secret/**`]) {
      assert.deepStrictEqual(both(file, [rule], m.claude, platform), { watcher: true, trace: true }, `${rule} ${platform}`);
    }
  }
  // the trace folds everywhere, the watcher only where the file system does
  assert.strictEqual(isReadDenied(path.join(m.home, "Secret", "a.md"), ["~/secret/**"], m.claude, "linux"), false);
});

test("both config checks take rooted rules unchanged", (t) => {
  const m = madeUpHome(t, {});
  const rules = ["/abs/x/**", "//abs/y/**", "~/z/**"];
  const data = process.env.CLAUDE_PLUGIN_DATA;
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, "config.jsonc"), JSON.stringify({ read: { denyGlobs: rules } }));
  assert.deepStrictEqual(loadPrivacy(data, data, m.claude).denyGlobs, rules);
  assert.deepStrictEqual(loadConfig(data, data).read.denyGlobs, rules);
});

test("a backslash in a Linux or macOS working folder is part of its name", (t) => {
  const m = madeUpHome(t, {});
  const privacy = { denyGlobs: [`${m.base.slice(1)}/*/private/**`], claudeRoot: m.claude };
  const cwd = `${m.base}/a\\b`;
  assert.strictEqual(deniedInCall("Read", { file_path: "private/f" }, cwd, privacy), true);
  assert.strictEqual(deniedInOutput("private/f:3:x", cwd, privacy), true);
});

test("cd through ~/.., $HOME/.. and -- is followed", (t) => {
  const m = madeUpHome(t, {});
  const privacy = { denyGlobs: ["~/private/**", `${m.base}/keys/**`], claudeRoot: m.claude };
  const cwd = path.join(m.home, "proj");
  for (const command of ["cd ~/.. && cat u/private/f", "cd ~/../u/private && cat f", "cd ~/../../keys && cat f",
    "cd $HOME/.. && cat u/private/f", "cd ${HOME}/.. && cat u/private/f",
    "cd -- ../private && cat f", "pushd -- ~/.. && cat u/private/f"]) {
    assert.strictEqual(deniedInCall("Bash", { command }, cwd, privacy), true, command);
  }
  assert.strictEqual(deniedInCall("Bash", { command: "cd ~/.. && cat u/public/f" }, cwd, privacy), false);
});

test("a many-wildcard rule does not stall the watcher", () => {
  // in a child process: a stuck regular expression cannot be interrupted
  const script = `const { isReadDenied } = require(${JSON.stringify(require.resolve("../dist/permissions.js"))});
    const root = "/home/u/.claude";
    for (const lead of ["/", ""]) {
      isReadDenied(root + "/a".repeat(40), [lead + "**/*/".repeat(12) + "zz"], root);
      isReadDenied(root + "/" + "a".repeat(80), [lead + "**a".repeat(9) + "zz"], root);
    }`;
  const run = spawnSync(process.execPath, ["-e", script], { timeout: 10000 });
  assert.strictEqual(run.status, 0, String(run.error ?? run.stderr));
});

test("? in a read rule is any one character, or itself, and never throws", () => {
  const read = (file, rule) => both(underRoot(file), [rule], CLAUDE_ROOT, "linux");
  assert.deepStrictEqual(read("x/abc", "x/???"), { watcher: true, trace: true });
  assert.deepStrictEqual(read("x/ab", "x/???"), { watcher: false, trace: false });
  assert.deepStrictEqual(read("x/a/c", "x/a?c"), { watcher: false, trace: false });
  assert.deepStrictEqual(read("x/secret1.txt", "x/secret?.txt"), { watcher: true, trace: true });
  // rules the regex engine could not compile
  assert.deepStrictEqual(read("x/secret1.txt", "?/secret1.txt"), { watcher: true, trace: true });
  assert.deepStrictEqual(read("x/abc", "x/a???"), { watcher: false, trace: false });
  assert.deepStrictEqual(read("x/abcd", "x/a???"), { watcher: true, trace: true });
  assert.deepStrictEqual(read("x/???", "x/???"), { watcher: true, trace: true });
  assert.deepStrictEqual(read("x/a?c", "x/a?c"), { watcher: true, trace: true });
  assert.strictEqual(isReadDenied("/srv/abc", ["/srv/???"], CLAUDE_ROOT), true);
  assert.strictEqual(isReadDenied("/srv/ab", ["/srv/???"], CLAUDE_ROOT), false);
  // what the old reading denied stays denied
  assert.deepStrictEqual(read("x/ac", "x/ab?c"), { watcher: true, trace: true });
});

// The translation as it was before the watcher took the trace's matcher.
const oldRegex = (pattern) => new RegExp(`^${pattern.replace(/\*\*\/|\*\*|\*|[.+^${}()|[\]\\]/g,
  (s) => (s === "**/" ? "(?:[^/]+/)*" : s === "**" ? ".*" : s === "*" ? "[^/]*" : "\\" + s))}$`);

test("generated rules: reads deny what they did before, writes are unchanged", () => {
  let seed = 1;
  const pick = (list) => list[(seed = (seed * 48271) % 2147483647) % list.length];
  const make = (parts, max) => Array.from({ length: 1 + pick([...Array(max).keys()]) }, () => pick(parts)).join("");
  const outcome = (fn) => {
    try {
      return fn();
    }
    catch {
      return "throws";
    }
  };
  const seen = { true: 0, false: 0 };
  for (let n = 0; n < 20000; n++) {
    const rule = make(["a", "B", ".", "/", "*", "**", "**/", "?", "(", "+"], 9);
    const file = make(["a", "A", "b", "B", ".", "/", "?", "(", "+"], 10).split("/")
      .filter((s) => s && s !== "." && !s.includes("..")).join("/");
    if (!file || rule.startsWith("/")) continue;
    assert.strictEqual(outcome(() => matchGlob(rule, file)), outcome(() => oldRegex(rule).test(file)), `write ${rule} ${file}`);
    for (const platform of ["linux", "darwin"]) {
      const low = (s) => (platform === "darwin" ? s.toLowerCase() : s);
      const old = outcome(() => oldRegex(low(rule)).test(low(file)));
      // "?" as any one character except "/", which covers "?" read as itself
      const wild = () => new RegExp(oldRegex(low(rule).replace(/\?/g, "\u0001")).source.replace(/\u0001/g, "[^/]"));
      const expected = rule.includes("?") ? old === true || wild().test(low(file)) : old;
      seen[expected]++;
      assert.strictEqual(isReadDenied(underRoot(...file.split("/")), [rule], CLAUDE_ROOT, platform), expected,
        `read ${rule} ${file} ${platform}`);
    }
  }
  assert.ok(seen.true > 500 && seen.false > 500, JSON.stringify(seen));
});

test("a ~/ rule still matches a folder really named ~ on a relative path", (t) => {
  const m = madeUpHome(t, {});
  // a Claude folder below a folder named "~", so reading "~" as home cannot give the same answer
  const root = path.join(m.base, "t", "~", "c");
  const privacy = { denyGlobs: ["~/x/**"], claudeRoot: root };
  const file = path.join(root, "~", "x", "a.md");
  assert.strictEqual(isDenied(file, privacy), true);
  assert.strictEqual(deniedInCall("Read", { file_path: file }, root, privacy), true);
  assert.strictEqual(deniedInOutput(`${file}:3:text`, root, privacy), true);
});

test("a logged ~/ path is also checked as written", (t) => {
  const m = madeUpHome(t, {});
  for (const [file, rule] of [["~/.claude/skills/secret/SKILL.md", "**/.claude/skills/secret/**"],
    ["~/.claude/skills/x/SKILL.md", "*/.claude/skills/**"], ["~/private/f", "*/private/**"]]) {
    assert.deepStrictEqual(both(file, [rule], m.claude, "linux"), { watcher: true, trace: true }, rule);
  }
});

test("cd to a folder starting with ~ is followed as written and as home", (t) => {
  const m = madeUpHome(t, {});
  const cwd = path.join(m.home, "proj");
  const privacy = { denyGlobs: [`${cwd.slice(1)}/~/x/**`, "**/--/**"], claudeRoot: m.claude };
  for (const command of ["cd '~/x' && cat f", "cd \\~/x && cat f", "cd '~' && cd x && cat f", "cd -- x && cat f"]) {
    assert.strictEqual(deniedInCall("Bash", { command }, cwd, privacy), true, command);
  }
});

test("a ~ that starts the file is read as home, also below a folder named ~", (t) => {
  const m = madeUpHome(t, {});
  const privacy = { denyGlobs: ["~/private/**"], claudeRoot: m.claude };
  const cwd = path.join(m.home, "~", "proj");
  assert.strictEqual(deniedInCall("Read", { file_path: "~/private/f" }, cwd, privacy), true);
  for (const command of ["cat ~/private/f", "cat $HOME/private/f", "cat ${HOME}/private/f"]) {
    assert.strictEqual(deniedInCall("Bash", { command }, cwd, privacy), true, command);
  }
});

test("the watcher reads a leading ~/ in a path as the home folder", (t) => {
  const m = madeUpHome(t, {});
  assert.deepStrictEqual(both("~/.claude/skills/x/SKILL.md", ["skills/**"], m.claude, "linux"), { watcher: true, trace: true });
});

test("a linked Claude root elsewhere, reached through a linked home", (t) => {
  const m = madeUpHome(t, { home: true, claude: "in home" });
  const elsewhere = path.join(m.base, "disk", "croot2");
  fs.symlinkSync(m.realClaude, elsewhere, "dir");
  const rule = path.join(m.home, "dot", "claude", "notes", "**");
  for (const written of [rule, rule.slice(1)]) {
    assert.strictEqual(isReadDenied(path.join(elsewhere, "notes", "a.md"), [written], elsewhere, "linux"), true, written);
  }
});

test("the Claude folder in another letter case still counts on macOS and Windows", () => {
  for (const platform of ["darwin", "win32"]) {
    assert.strictEqual(isReadDenied("/HOME/U/.CLAUDE/notes/a.md", ["notes/**"], "/home/u/.claude", platform), true, platform);
  }
});

test("a / or ~/ rule on one word does not hide a denied name with spaces", (t) => {
  const m = madeUpHome(t, {});
  const privacy = { denyGlobs: ["**/my notes.md", "~/proj/**"], claudeRoot: m.claude };
  const cwd = path.join(m.home, "proj");
  assert.strictEqual(deniedInOutput("==> my notes.md <==", cwd, privacy), true);
  assert.strictEqual(deniedInOutput("--- my notes.md", cwd, privacy), true);
});

test("a Windows working folder is also read as logged, one name", (t) => {
  const m = madeUpHome(t, {});
  const privacy = { denyGlobs: ["*/notes.md"], claudeRoot: m.claude };
  const cwd = "C:\\\\Users\\\\u\\\\proj";
  assert.strictEqual(deniedInCall("Read", { file_path: "notes.md" }, cwd, privacy), true);
  assert.strictEqual(deniedInOutput("notes.md:3:x", cwd, privacy), true);
});

test("a /? rule still matches a relative path, the slash read as optional", (t) => {
  const m = madeUpHome(t, {});
  const privacy = { denyGlobs: ["/?q/x.md"], claudeRoot: m.claude };
  assert.strictEqual(isDenied(path.join(m.claude, "q", "x.md"), privacy), true);
});

test("the single words of a long name are cut to their end like any path", (t) => {
  const m = madeUpHome(t, {});
  const privacy = { denyGlobs: ["xx*", "**/* end"], claudeRoot: m.claude };
  assert.strictEqual(deniedInOutput(`==> xx${"a".repeat(1100)} end <==`, m.claude, privacy), true);
});

test("a ? rule on one word does not hide a denied name with spaces", (t) => {
  const m = madeUpHome(t, {});
  const privacy = { denyGlobs: ["**/my notes.md", "m?"], claudeRoot: m.claude };
  assert.strictEqual(deniedInOutput("==> my notes.md <==", m.claude, privacy), true);
});

test("a Claude folder with a backslash or a drive letter is also read as written", (t) => {
  const m = madeUpHome(t, {});
  const file = path.join(m.base, "a", "b", ".claude", "notes.md");
  const privacy = { denyGlobs: [`${m.base.slice(1)}/**`], claudeRoot: `${m.base}/a\\b/.claude` };
  assert.strictEqual(isDenied(file, privacy), true);
  assert.strictEqual(deniedInCall("Read", { file_path: file }, m.base, privacy), true);
  assert.strictEqual(isDenied("/C:/u/.claude", { denyGlobs: [], claudeRoot: "C:/u/.claude" }), true);
});

test("a long run of stars stalls neither reader", () => {
  const script = `const { isReadDenied } = require(${JSON.stringify(require.resolve("../dist/permissions.js"))});
    const { isDenied } = require(${JSON.stringify(require.resolve("../dist/trace/sensitive.js"))});
    const root = "/home/u/.claude";
    for (const rule of ["a" + "*".repeat(200) + "zz", "a" + "*".repeat(200) + "?zz"]) {
      isReadDenied(root + "/" + "a".repeat(200), [rule], root);
      isDenied(root + "/" + "a".repeat(200), { denyGlobs: [rule], claudeRoot: root });
    }`;
  const run = spawnSync(process.execPath, ["-e", script], { timeout: 10000 });
  assert.strictEqual(run.status, 0, String(run.error ?? run.stderr));
});

// by its shape, not the clock: one expression is matched once per word, a walker per rule and character
test("? rules with few wildcards are one regular expression", () => {
  const rules = ["keys/secret?1.txt", "**/a?", "notes/?*", "**/?/**"];
  const compiled = compileGlobs(rules);
  assert.ok(compiled instanceof RegExp, String(compiled));
  for (const file of ["keys/secretX1.txt", "d/e/ab", "notes/x", "d/x/f"]) assert.ok(compiled.test(file), file);
  assert.ok(!compiled.test("keys/secretXY1.txt"));
});

test("the ? of a / or ~/ rule does not make the slash before it optional", (t) => {
  const m = madeUpHome(t, {});
  for (const [rule, under] of [["/?/**", "/"], [`${m.base}/?/**`, `${m.base}/`], ["~/?/**", `${m.home}/`]]) {
    assert.deepStrictEqual(both(`${under}long/f`, [rule], m.claude, "linux"), { watcher: false, trace: false }, rule);
    assert.deepStrictEqual(both(`${under}a/f`, [rule], m.claude, "linux"), { watcher: true, trace: true }, rule);
  }
});

test("a rule naming the folder above parentheses covers a quoted shell path", (t) => {
  const m = madeUpHome(t, {});
  const privacy = { denyGlobs: ["**/app"], claudeRoot: m.claude };
  assert.strictEqual(deniedInCall("Bash", { command: "cat 'app/(auth)/page.tsx'" }, m.claude, privacy), true);
});
