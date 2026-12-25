"use strict";
// SHI-11: a project (or home) folder reached through a symlink is editable; paths that really leave
// the allowed roots are still refused. All data is made up and lives in temp folders.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const improver = require("../dist/improve/improver.js");
const { writeWithBackup } = require("../dist/rollback/writer.js");
const { rollbackFile, rollbackList, rollbackRun } = require("../dist/rollback/rollback.js");
const { resolveProjectRoot, isReadDenied, checkReadPermission } = require("../dist/permissions.js");
const { mkTemp, rmTemp, mkPluginRoot, CLAUDEMD_CFG } = require("./_setup.js");

const BEFORE = "# Notes\n\nbody\n";
const AFTER = "# Notes\n\nnew body\n";

const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
};
const read = (file) => fs.readFileSync(file, "utf8");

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

async function prepareAndReview(fx, targetId) {
  const res = await improver.prepareImprove(fx.pluginRoot, fx.claudeRoot, targetId);
  assert.equal(res.skipped.length, 0, JSON.stringify(res.skipped));
  const ctx = JSON.parse(read(res.prepared[0].contextPath));
  const id = ctx.suggestionId;
  fs.writeFileSync(ctx.patchPath, JSON.stringify({
    suggestionId: id, target: ctx.targetId, rationale: "test", edits: [{ old: "body", new: "new body" }],
  }));
  await improver.reviewImprovement(fx.pluginRoot, fx.claudeRoot, id);
  return id;
}

const LAYOUTS = [
  ["ordinary", {}],
  ["linked project", { linkProject: true }],
  ["linked home", { linkHome: true }],
  ["linked home and project", { linkHome: true, linkProject: true }],
];

for (const [name, layout] of LAYOUTS) {
  for (const [targetId, key] of [["local", "local"], ["global", "global"]]) {
    test(`${name}: ${targetId} CLAUDE.md is improved, approved and rolled back`, () => sandbox(layout, async (fx) => {
      put(fx[key], BEFORE);
      const id = await prepareAndReview(fx, targetId);
      await improver.approveImprovement(fx.pluginRoot, fx.claudeRoot, id);
      assert.equal(read(fx[key]), AFTER);
      const res = await rollbackFile(fx.pluginRoot, fx[key]);
      assert.equal(res.ok, true, res.error);
      assert.equal(read(fx[key]), BEFORE);
    }));
  }

  test(`${name}: rollback-run restores both CLAUDE.md files and an agent`, () => sandbox(layout, async (fx) => {
    const files = [fx.local, fx.global, path.join(fx.claudeRoot, "agents", "demo.md")];
    for (const file of files) {
      put(file, BEFORE);
      const res = await write(fx, file);
      assert.equal(res.ok, true, res.error);
    }
    const out = await rollbackRun(fx.pluginRoot, "run-1-a");
    assert.equal(out.match(/^ {2}OK /gm)?.length, 3, out);
    for (const file of files) assert.equal(read(file), BEFORE);
  }));
}

test("linked project: rollback-file accepts the relative path", () => sandbox({ linkProject: true }, async (fx) => {
  put(fx.local, BEFORE);
  assert.equal((await write(fx, fx.local)).ok, true);
  const res = await rollbackFile(fx.pluginRoot, path.join(".claude", "CLAUDE.md"));
  assert.equal(res.ok, true, res.error);
  assert.equal(read(fx.local), BEFORE);
}));

// ---- short names with a linked home ----

const keys = (fx) => Object.keys(JSON.parse(read(path.join(fx.pluginRoot, "backups", "manifest.json"))).entries);
const SHORT = ["CLAUDE.md", path.join("agents", "demo.md")];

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
    put(fx.global, BEFORE);
    assert.equal((await write(fx, fx.global)).ok, true);
    assert.deepEqual(keys(fx), ["CLAUDE.md"]);
    await restoresByShortName(fx, "CLAUDE.md", fx.global);
  }));

test("a backup written before the home became a link still rolls back by short name", () =>
  sandbox({}, async (fx) => {
    put(fx.global, BEFORE);
    assert.equal((await write(fx, fx.global)).ok, true);
    fs.symlinkSync(fx.home, `${fx.home}-link`);
    process.env.HOME = process.env.USERPROFILE = `${fx.home}-link`;
    await restoresByShortName(fx, "CLAUDE.md", fx.global);
  }));

test("linked home: the review diff and rollback list show the short name", () =>
  sandbox({ linkHome: true }, async (fx) => {
    put(fx.global, BEFORE);
    const id = await prepareAndReview(fx, "global");
    const { diff } = await improver.reviewImprovement(fx.pluginRoot, fx.claudeRoot, id);
    assert.match(diff, /^\+\+\+ b\/CLAUDE\.md$/m);
    await improver.approveImprovement(fx.pluginRoot, fx.claudeRoot, id);
    assert.match(rollbackList(fx.pluginRoot), /^ {2}CLAUDE\.md$/m);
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
    await assert.rejects(async () => {
      const res = await improver.prepareImprove(fx.pluginRoot, fx.claudeRoot, "local");
      assert.equal(res.prepared.length, 0);
      throw new Error("skipped");
    }, /skipped/);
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

test("linked project: local scope off stays off", () => sandbox({ linkProject: true }, async (fx) => {
  put(fx.local, BEFORE);
  const cfg = { ...CLAUDEMD_CFG, write: { ...CLAUDEMD_CFG.write, targets: { ...CLAUDEMD_CFG.write.targets, claudeMd: "global" } } };
  const res = await writeWithBackup(fx.local, AFTER, "run-1-a", cfg, fx.pluginRoot);
  assert.equal(res.ok, false);
  assert.match(res.error, /category-disabled/);
}));

test("project link repointed after review: approve is refused, neither project changes", () =>
  sandbox({ linkProject: true }, async (fx) => {
    put(fx.local, BEFORE);
    const other = path.join(fx.real.outside, ".claude", "CLAUDE.md");
    put(other, BEFORE);
    const id = await prepareAndReview(fx, "local");
    fs.unlinkSync(fx.project);
    fs.symlinkSync(fx.real.outside, fx.project);
    await assert.rejects(() => improver.approveImprovement(fx.pluginRoot, fx.claudeRoot, id), /does not match/);
    assert.equal(read(other), BEFORE);
    assert.equal(read(path.join(fx.real.project, ".claude", "CLAUDE.md")), BEFORE);
  }));

for (const swapped of ["file", "folder"]) {
  test(`linked project: ${swapped} swapped for an outside link refuses approve and rollback`, () =>
    sandbox({ linkProject: true }, async (fx) => {
      put(fx.local, BEFORE);
      const victim = path.join(fx.real.outside, "CLAUDE.md");
      put(victim, AFTER);
      const id = await prepareAndReview(fx, "local");
      assert.equal((await write(fx, fx.local)).ok, true);
      const link = swapped === "file" ? fx.local : path.dirname(fx.local);
      fs.rmSync(link, { recursive: true });
      fs.symlinkSync(swapped === "file" ? victim : fx.real.outside, link);
      await assert.rejects(() => improver.approveImprovement(fx.pluginRoot, fx.claudeRoot, id));
      assert.equal((await rollbackFile(fx.pluginRoot, fx.local)).ok, false);
      assert.match(await rollbackRun(fx.pluginRoot, "run-1-a"), /FAIL|SKIP/);
      assert.equal(read(victim), AFTER);
    }));
}

// ---- write.deny covers the project's CLAUDE.md ----

const config = (over) => ({ ...CLAUDEMD_CFG, write: { ...CLAUDEMD_CFG.write, ...over } });
const saveConfig = (fx, cfg) => fs.writeFileSync(path.join(fx.pluginRoot, "config.jsonc"), JSON.stringify(cfg));
const targets = (claudeMd) => ({ ...CLAUDEMD_CFG.write.targets, claudeMd });

for (const [name, layout] of [["ordinary", {}], ["linked project", { linkProject: true }]]) {
  for (const glob of ["**/CLAUDE.md", ".claude/CLAUDE.md", ".claude/**"]) {
    test(`${name}: deny ${glob} refuses improve, write and restore of the project file`, () =>
      sandbox(layout, async (fx) => {
        put(fx.local, BEFORE);
        assert.equal((await write(fx, fx.local)).ok, true); // backup made before the rule was added
        const cfg = config({ deny: [glob] });
        saveConfig(fx, cfg);
        const restore = await rollbackFile(fx.pluginRoot, fx.local);
        assert.equal(restore.ok, false);
        assert.match(restore.error, /deny-glob/);
        const res = await writeWithBackup(fx.local, BEFORE, "run-2-b", cfg, fx.pluginRoot);
        assert.match(res.error ?? "", /deny-glob/);
        const prep = await improver.prepareImprove(fx.pluginRoot, fx.claudeRoot, "local");
        assert.equal(prep.prepared.length, 0);
        assert.equal(read(fx.local), AFTER);
      }));
  }
}

test("a bare CLAUDE.md deny rule still means the global file only", () => sandbox({}, async (fx) => {
  put(fx.local, BEFORE);
  put(fx.global, BEFORE);
  const cfg = config({ deny: ["CLAUDE.md"] });
  assert.equal((await writeWithBackup(fx.local, AFTER, "run-1-a", cfg, fx.pluginRoot)).ok, true);
  assert.match((await writeWithBackup(fx.global, AFTER, "run-1-a", cfg, fx.pluginRoot)).error, /deny-glob/);
}));

// ---- a global file that is a link to the project's file stays uneditable ----

for (const linked of ["folder", "file"]) {
  for (const scope of ["local", "both"]) {
    test(`scope ${scope}: global CLAUDE.md linked (${linked}) to the project's file is refused`, () =>
      sandbox({}, async (fx) => {
        put(fx.local, BEFORE);
        if (linked === "folder") fs.symlinkSync(path.dirname(fx.local), fx.claudeRoot);
        else {
          fs.mkdirSync(fx.claudeRoot);
          fs.symlinkSync(fx.local, fx.global);
        }
        const cfg = config({ targets: targets(scope) });
        saveConfig(fx, cfg);
        for (const target of [fx.local, fx.global]) {
          assert.equal((await writeWithBackup(target, AFTER, "run-1-a", cfg, fx.pluginRoot)).ok, false, target);
        }
        const prep = await improver.prepareImprove(fx.pluginRoot, fx.claudeRoot, "local");
        assert.equal(prep.prepared.length, 0);
        assert.equal(read(fx.local), BEFORE);
      }));
  }
}

test("ordinary project that is the home folder keeps editing the global file", () => sandbox({}, async (fx) => {
  process.env.CLAUDE_PROJECT_DIR = fx.home;
  put(fx.global, BEFORE);
  assert.equal((await write(fx, fx.global)).ok, true);
}));

// ---- improve refuses a CLAUDE.md that is a link to another file ----

for (const [targetId, to] of [["local", "agent"], ["local", "global"], ["global", "agent"]]) {
  test(`improve ${targetId}: CLAUDE.md linked to the ${to} file is refused`, () => sandbox({}, async (fx) => {
    const dest = to === "agent" ? path.join(fx.claudeRoot, "agents", "demo.md") : fx.global;
    put(dest, BEFORE);
    put(fx[targetId], BEFORE);
    const id = await prepareAndReview(fx, targetId);
    fs.unlinkSync(fx[targetId]);
    fs.symlinkSync(dest, fx[targetId]);
    await assert.rejects(() => improver.approveImprovement(fx.pluginRoot, fx.claudeRoot, id));
    const prep = await improver.prepareImprove(fx.pluginRoot, fx.claudeRoot, targetId);
    assert.equal(prep.prepared.length, 0, JSON.stringify(prep.prepared));
    assert.equal(read(dest), BEFORE);
  }));
}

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
