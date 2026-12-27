"use strict";
// SHI-11: a project (or home) folder reached through a symlink works; paths that really leave the allowed
// roots are still refused. Version 2 edits only agent and skill files, never CLAUDE.md: the records it can
// still restore for CLAUDE.md are the ones version 1 left. All data is made up and lives in temp folders.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const improver = require("../dist/improve/improver.js");
const { writeWithBackup } = require("../dist/rollback/writer.js");
const { rollbackFile, rollbackList, rollbackRun } = require("../dist/rollback/rollback.js");
const { resolveProjectRoot, isReadDenied, checkReadPermission } = require("../dist/permissions.js");
const crypto = require("crypto");
const { mkTemp, rmTemp, mkPluginRoot, CLAUDEMD_CFG } = require("./_setup.js");

const BEFORE = "# Notes\n\nbody\n";
const AFTER = "# Notes\n\nnew body\n";

const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
};
const read = (file) => fs.readFileSync(file, "utf8");
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
const manifestFile = (fx) => path.join(fx.pluginRoot, "backups", "manifest.json");

// base/{home,project,outside}; linkHome/linkProject make the env point at a symlink to the folder.
async function sandbox({ linkHome = false, linkProject = false }, fn) {
  const base = mkTemp("mm-link-");
  const real = { home: path.join(base, "home"), project: path.join(base, "project"), outside: path.join(base, "outside") };
  for (const dir of Object.values(real)) fs.mkdirSync(dir);
  const via = (dir, linked) => {
    if (!linked) return dir;
    fs.symlinkSync(dir, `${dir}-link`);
    return `${dir}-link`;
  };
  const home = via(real.home, linkHome);
  const project = via(real.project, linkProject);
  const pluginRoot = mkPluginRoot();
  fs.mkdirSync(path.join(pluginRoot, "data"));
  fs.writeFileSync(path.join(pluginRoot, "data", "analysis.json"),
    JSON.stringify({ agents: [], skills: [], feedback: [], totals: {}, sessionCount: 1 }));
  const prev = { HOME: process.env.HOME, U: process.env.USERPROFILE, P: process.env.CLAUDE_PROJECT_DIR };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.CLAUDE_PROJECT_DIR = project;
  try {
    await fn({
      base, real, home, project, pluginRoot,
      claudeRoot: path.join(home, ".claude"),
      local: path.join(project, ".claude", "CLAUDE.md"),
      global: path.join(home, ".claude", "CLAUDE.md"),
    });
  } finally {
    if (prev.HOME === undefined) delete process.env.HOME; else process.env.HOME = prev.HOME;
    if (prev.U === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prev.U;
    if (prev.P === undefined) delete process.env.CLAUDE_PROJECT_DIR; else process.env.CLAUDE_PROJECT_DIR = prev.P;
    rmTemp(base); rmTemp(pluginRoot);
  }
}

const write = (fx, target, runId = "run-1-a") => writeWithBackup(target, AFTER, runId, CLAUDEMD_CFG, fx.pluginRoot);

// What version 1 left after improving a CLAUDE.md: its record, its backup, and the new text in place.
function v1Change(fx, file, key, runId = "run-1-a") {
  put(file, AFTER);
  const backupPath = path.join(fx.pluginRoot, "backups", `${key}.1700000000000-0a1b2c3d.metamorph-bak`);
  put(backupPath, BEFORE);
  const manifest = fs.existsSync(manifestFile(fx)) ? JSON.parse(read(manifestFile(fx))) : { entries: {} };
  manifest.entries[key] = {
    originalPath: fs.realpathSync(file), backupPath, existed: true, runId,
    timestamp: new Date().toISOString(), writtenChecksum: sha(AFTER),
  };
  put(manifestFile(fx), JSON.stringify(manifest));
}
const localKey = (fx) => path.join(`project-${sha(fx.real.project).slice(0, 12)}`, ".claude", "CLAUDE.md");
const v1Local = (fx) => v1Change(fx, fx.local, localKey(fx));
const v1Global = (fx) => v1Change(fx, fx.global, "CLAUDE.md");

// The record version 1's prepare step wrote for a skill, and the patch the model wrote for it.
const SKILL = path.join("skills", "demo", "SKILL.md");
async function prepareAndReview(fx) {
  const target = path.join(fx.claudeRoot, SKILL);
  put(target, BEFORE);
  put(path.join(fx.pluginRoot, "data", "analysis.json"), JSON.stringify({
    agents: [], feedback: [], totals: {}, sessionCount: 1,
    skills: [{ id: "demo", kind: "skill", path: SKILL, absPath: target, host: "claude", flags: [], declaredTools: [], usedTools: [] }],
  }));
  const id = "run-1-b-demo";
  put(path.join(fx.pluginRoot, "suggestions", `${id}.record.json`), JSON.stringify({
    suggestionId: id, target: "demo", host: "claude", targetPath: fs.realpathSync(target),
    baseHash: sha(BEFORE), createdAt: new Date().toISOString(), runId: "run-1-b",
  }));
  put(path.join(fx.pluginRoot, "data", `patch-${id}.json`), JSON.stringify({
    suggestionId: id, target: "demo", rationale: "test", edits: [{ old: "body", new: "new body" }],
  }));
  const { diff } = await improver.reviewImprovement(fx.pluginRoot, fx.claudeRoot, id);
  return { id, target, diff };
}

const LAYOUTS = [
  ["ordinary", {}],
  ["linked project", { linkProject: true }],
  ["linked home", { linkHome: true }],
  ["linked home and project", { linkHome: true, linkProject: true }],
];

for (const [name, layout] of LAYOUTS) {
  for (const [which, prepare] of [["local", v1Local], ["global", v1Global]]) {
    test(`${name}: a ${which} CLAUDE.md that version 1 changed is rolled back`, () => sandbox(layout, async (fx) => {
      prepare(fx);
      const res = await rollbackFile(fx.pluginRoot, fx[which]);
      assert.equal(res.ok, true, res.error);
      assert.equal(read(fx[which]), BEFORE);
    }));
  }

  test(`${name}: CLAUDE.md is never written`, () => sandbox(layout, async (fx) => {
    for (const file of [fx.local, fx.global]) {
      put(file, BEFORE);
      await refused(fx, file);
    }
  }));

  test(`${name}: a skill is reviewed, approved and rolled back`, () => sandbox(layout, async (fx) => {
    const { id, target } = await prepareAndReview(fx);
    await improver.approveImprovement(fx.pluginRoot, fx.claudeRoot, id);
    assert.equal(read(target), "# Notes\n\nnew body\n");
    const res = await rollbackFile(fx.pluginRoot, target);
    assert.equal(res.ok, true, res.error);
    assert.equal(read(target), BEFORE);
  }));

  test(`${name}: rollback-run restores both CLAUDE.md files and an agent`, () => sandbox(layout, async (fx) => {
    const agent = path.join(fx.claudeRoot, "agents", "demo.md");
    put(agent, BEFORE);
    const res = await write(fx, agent);
    assert.equal(res.ok, true, res.error);
    v1Local(fx);
    v1Global(fx);
    const out = await rollbackRun(fx.pluginRoot, "run-1-a");
    assert.equal(out.match(/^ {2}OK /gm)?.length, 3, out);
    for (const file of [agent, fx.local, fx.global]) assert.equal(read(file), BEFORE);
  }));
}

test("linked project: rollback-file accepts the relative path", () => sandbox({ linkProject: true }, async (fx) => {
  v1Local(fx);
  const res = await rollbackFile(fx.pluginRoot, path.join(".claude", "CLAUDE.md"));
  assert.equal(res.ok, true, res.error);
  assert.equal(read(fx.local), BEFORE);
}));

// ---- short names with a linked home ----

const keys = (fx) => Object.keys(JSON.parse(read(manifestFile(fx))).entries);
const AGENT = path.join("agents", "demo.md");
const SHORT = [SKILL, AGENT];

async function restoresByShortName(fx, name, file) {
  const res = await rollbackFile(fx.pluginRoot, name);
  assert.equal(res.ok, true, res.error);
  assert.equal(read(file), BEFORE);
}

for (const [name, layout] of LAYOUTS) {
  test(`${name}: global files get short manifest keys and roll back by them`, () => sandbox(layout, async (fx) => {
    for (const short of SHORT) {
      put(path.join(fx.claudeRoot, short), BEFORE);
      assert.equal((await write(fx, path.join(fx.claudeRoot, short))).ok, true);
    }
    assert.deepEqual(keys(fx).sort(), [...SHORT].sort());
    for (const short of SHORT) await restoresByShortName(fx, short, path.join(fx.claudeRoot, short));
  }));
}

test("linked home that is also the project: the global file keeps its short key", () =>
  sandbox({ linkHome: true }, async (fx) => {
    process.env.CLAUDE_PROJECT_DIR = fx.home;
    const agent = path.join(fx.claudeRoot, AGENT);
    put(agent, BEFORE);
    assert.equal((await write(fx, agent)).ok, true);
    assert.deepEqual(keys(fx), [AGENT]);
    await restoresByShortName(fx, AGENT, agent);
  }));

test("a backup written before the home became a link still rolls back by short name", () =>
  sandbox({}, async (fx) => {
    const agent = path.join(fx.claudeRoot, AGENT);
    put(agent, BEFORE);
    assert.equal((await write(fx, agent)).ok, true);
    fs.symlinkSync(fx.home, `${fx.home}-link`);
    process.env.HOME = process.env.USERPROFILE = `${fx.home}-link`;
    await restoresByShortName(fx, AGENT, agent);
  }));

test("linked home: the review diff and rollback list show the short name", () =>
  sandbox({ linkHome: true }, async (fx) => {
    const { id, diff } = await prepareAndReview(fx);
    assert.match(diff, /^\+\+\+ b\/skills\/demo\/SKILL\.md$/m);
    await improver.approveImprovement(fx.pluginRoot, fx.claudeRoot, id);
    assert.match(rollbackList(fx.pluginRoot), /^ {2}skills\/demo\/SKILL\.md$/m);
  }));

// ---- still refused ----

async function refused(fx, target, watched = target) {
  const before = fs.existsSync(watched) ? read(watched) : null;
  const res = await write(fx, target);
  assert.equal(res.ok, false, `write to ${target} was allowed`);
  assert.equal(fs.existsSync(watched) ? read(watched) : null, before);
}

for (const [name, layout] of LAYOUTS) {
  test(`${name}: links leading out of the project or home are refused`, () => sandbox(layout, async (fx) => {
    const victim = path.join(fx.real.outside, "CLAUDE.md");
    put(victim, BEFORE);
    // CLAUDE.md itself is a link
    for (const file of [fx.local, fx.global, path.join(fx.claudeRoot, "agents", "demo.md")]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.symlinkSync(victim, file);
      await refused(fx, file, victim);
    }
    // the project's .claude folder is a link
    fs.rmSync(path.dirname(fx.local), { recursive: true });
    fs.symlinkSync(fx.real.outside, path.dirname(fx.local));
    await refused(fx, fx.local, victim);
  }));

  test(`${name}: a .claude folder linked from a dotfiles repository stays refused`, () => sandbox(layout, async (fx) => {
    const dotfiles = path.join(fx.real.outside, "dotfiles", "claude");
    put(path.join(dotfiles, "CLAUDE.md"), BEFORE);
    put(path.join(dotfiles, "agents", "demo.md"), BEFORE);
    fs.symlinkSync(dotfiles, fx.claudeRoot);
    await refused(fx, fx.global, path.join(dotfiles, "CLAUDE.md"));
    await refused(fx, path.join(fx.claudeRoot, "agents", "demo.md"), path.join(dotfiles, "agents", "demo.md"));
  }));

  test(`${name}: "..", other files and a link to another project file are refused`, () => sandbox(layout, async (fx) => {
    const readme = path.join(fx.real.project, "README.md");
    put(readme, BEFORE);
    fs.mkdirSync(path.dirname(fx.local), { recursive: true });
    await refused(fx, `${fx.project}/.claude/../.claude/CLAUDE.md`, fx.local);
    await refused(fx, `${fx.project}/../outside/CLAUDE.md`, path.join(fx.real.outside, "CLAUDE.md"));
    await refused(fx, path.join(fx.project, "README.md"), readme);
    fs.symlinkSync(readme, fx.local);
    await refused(fx, fx.local, readme);
  }));
}

test("a project folder that does not exist is refused", () => sandbox({ linkProject: true }, async (fx) => {
  const missing = path.join(fx.base, "missing");
  process.env.CLAUDE_PROJECT_DIR = missing;
  const target = path.join(missing, ".claude", "CLAUDE.md");
  await refused(fx, target);
  fs.symlinkSync(path.join(fx.base, "gone"), missing);
  assert.notEqual(resolveProjectRoot(), missing);
  await refused(fx, target);
}));

// Version 1's prepare step is gone, so the link that can move between review and approve is the home's.
test("home link repointed after review: approve is refused, neither home changes", () =>
  sandbox({ linkHome: true }, async (fx) => {
    const { id, target } = await prepareAndReview(fx);
    const other = path.join(fx.real.outside, ".claude", SKILL);
    put(other, BEFORE);
    fs.unlinkSync(fx.home);
    fs.symlinkSync(fx.real.outside, fx.home);
    await assert.rejects(() => improver.approveImprovement(fx.pluginRoot, fx.claudeRoot, id), /does not match/);
    assert.equal(read(other), BEFORE);
    assert.equal(read(path.join(fx.real.home, path.relative(fx.home, target))), BEFORE);
  }));

for (const swapped of ["file", "folder"]) {
  test(`linked home: ${swapped} swapped for an outside link refuses approve and rollback`, () =>
    sandbox({ linkHome: true }, async (fx) => {
      const { id, target } = await prepareAndReview(fx);
      assert.equal((await write(fx, target)).ok, true);
      const victim = path.join(fx.real.outside, "SKILL.md");
      put(victim, AFTER);
      const link = swapped === "file" ? target : path.dirname(target);
      fs.rmSync(link, { recursive: true });
      fs.symlinkSync(swapped === "file" ? victim : fx.real.outside, link);
      await assert.rejects(() => improver.approveImprovement(fx.pluginRoot, fx.claudeRoot, id));
      assert.equal((await rollbackFile(fx.pluginRoot, target)).ok, false);
      assert.match(await rollbackRun(fx.pluginRoot, "run-1-a"), /FAIL|SKIP/);
      assert.equal(read(victim), AFTER);
    }));

  test(`linked project: CLAUDE.md ${swapped} swapped for an outside link refuses rollback`, () =>
    sandbox({ linkProject: true }, async (fx) => {
      v1Local(fx);
      const victim = path.join(fx.real.outside, "CLAUDE.md");
      put(victim, AFTER);
      const link = swapped === "file" ? fx.local : path.dirname(fx.local);
      fs.rmSync(link, { recursive: true });
      fs.symlinkSync(swapped === "file" ? victim : fx.real.outside, link);
      assert.equal((await rollbackFile(fx.pluginRoot, fx.local)).ok, false);
      assert.match(await rollbackRun(fx.pluginRoot, "run-1-a"), /FAIL|SKIP/);
      assert.equal(read(victim), AFTER);
    }));
}

// ---- write.deny covers the project's CLAUDE.md, which version 2 can only restore ----

const saveDeny = (fx, deny) => fs.writeFileSync(path.join(fx.pluginRoot, "config.jsonc"),
  JSON.stringify({ ...CLAUDEMD_CFG, write: { ...CLAUDEMD_CFG.write, deny } }));

for (const [name, layout] of [["ordinary", {}], ["linked project", { linkProject: true }]]) {
  for (const glob of ["**/CLAUDE.md", ".claude/CLAUDE.md", ".claude/**"]) {
    test(`${name}: deny ${glob} refuses restore of the project file`, () => sandbox(layout, async (fx) => {
      v1Local(fx);
      saveDeny(fx, [glob]);
      const restore = await rollbackFile(fx.pluginRoot, fx.local);
      assert.equal(restore.ok, false);
      assert.match(restore.error, /deny-glob/);
      assert.equal(read(fx.local), AFTER);
    }));
  }
}

test("a bare CLAUDE.md deny rule still means the global file only", () => sandbox({}, async (fx) => {
  v1Local(fx);
  v1Global(fx);
  saveDeny(fx, ["CLAUDE.md"]);
  assert.equal((await rollbackFile(fx.pluginRoot, fx.local)).ok, true);
  assert.match((await rollbackFile(fx.pluginRoot, fx.global)).error, /deny-glob/);
}));

// One CLAUDE.md that is both the global and the project's file, through a link: a rule for either name covers it
const link = (from, to) => { fs.mkdirSync(path.dirname(from), { recursive: true }); fs.symlinkSync(to, from); };
const SHARED = [
  ["~/.claude is a link into the project", "local", (fx) => link(fx.claudeRoot, path.dirname(fx.local))],
  ["the project's .claude is a link to ~/.claude", "global", (fx) => link(path.dirname(fx.local), fx.claudeRoot)],
  ["the global CLAUDE.md is a link to the project's", "local", (fx) => link(fx.global, fx.local)],
  ["the project's CLAUDE.md is a link to the global one", "global", (fx) => link(fx.local, fx.global)],
];
for (const [name, owner, join] of SHARED) {
  for (const deny of [["CLAUDE.md"], [".claude/CLAUDE.md"], []]) {
    test(`${name}: undo with deny [${deny}]`, () => sandbox({}, async (fx) => {
      (owner === "local" ? v1Local : v1Global)(fx);
      join(fx);
      saveDeny(fx, deny);
      const restore = await rollbackFile(fx.pluginRoot, fx[owner]);
      assert.equal(restore.ok, deny.length === 0);
      if (deny.length) assert.match(restore.error, /deny-glob/);
      assert.equal(read(fx[owner]), deny.length ? AFTER : BEFORE);
    }));
  }
}

test("home used as the project: a rule for the project's name covers the global file", () => sandbox({}, async (fx) => {
  process.env.CLAUDE_PROJECT_DIR = fx.home;
  v1Global(fx);
  saveDeny(fx, [".claude/CLAUDE.md"]);
  assert.match((await rollbackFile(fx.pluginRoot, fx.global)).error, /deny-glob/);
  assert.equal(read(fx.global), AFTER);
}));

test("with CLAUDE_CONFIG_DIR set, a CLAUDE.md rule covers the project file that ~/.claude/CLAUDE.md links to", () => sandbox({}, async (fx) => {
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(fx.base, "config");
  try {
    v1Local(fx);
    link(fx.global, fx.local);
    saveDeny(fx, ["CLAUDE.md"]);
    assert.match(String((await rollbackFile(fx.pluginRoot, fx.local)).error), /deny-glob/);
    assert.equal(read(fx.local), AFTER);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before;
  }
}));

test("an agent file linked to another agent file stays editable", () => sandbox({ linkHome: true }, async (fx) => {
  const dest = path.join(fx.claudeRoot, "agents", "demo.md");
  put(dest, BEFORE);
  const link = path.join(fx.claudeRoot, "agents", "alias.md");
  fs.symlinkSync(dest, link);
  assert.equal((await write(fx, link)).ok, true);
  assert.equal(read(dest), AFTER);
}));

// ---- read deny rules still match behind a link ----

const DENY = ["skills/private/**"];
const SECRET = path.join("skills", "private", "SKILL.md");
const OPEN = path.join("skills", "open", "SKILL.md");

for (const [name, layout] of LAYOUTS) {
  test(`${name}: read deny rules match the real and the given path`, () => sandbox(layout, async (fx) => {
    for (const rel of [SECRET, OPEN]) put(path.join(fx.claudeRoot, rel), BEFORE);
    for (const root of [fx.claudeRoot, path.join(fx.real.home, ".claude")]) {
      assert.equal(isReadDenied(path.join(root, SECRET), DENY, fx.claudeRoot), true, root);
      assert.equal(checkReadPermission(path.join(root, SECRET), DENY, fx.claudeRoot), false, root);
      assert.equal(isReadDenied(path.join(root, OPEN), DENY, fx.claudeRoot), false, root);
      assert.equal(checkReadPermission(path.join(root, OPEN), DENY, fx.claudeRoot), true, root);
    }
    assert.equal(checkReadPermission(path.join(fx.real.outside, OPEN), DENY, fx.claudeRoot), false);
  }));
}

test("a linked .claude folder: read deny rules match its real path", () => sandbox({}, async (fx) => {
  const dotfiles = path.join(fx.real.outside, "claude");
  put(path.join(dotfiles, SECRET), BEFORE);
  fs.symlinkSync(dotfiles, fx.claudeRoot);
  assert.equal(isReadDenied(path.join(dotfiles, SECRET), DENY, fx.claudeRoot), true);
  assert.equal(checkReadPermission(path.join(dotfiles, SECRET), DENY, fx.claudeRoot), false);
}));
