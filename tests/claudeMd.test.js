"use strict";
// metamorph never writes CLAUDE.md, settings or hooks. Only undo may put a v1 CLAUDE.md back.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { checkWritePermission } = require("../dist/permissions.js");
const { writeWithBackup } = require("../dist/rollback/writer.js");
const { rollbackFile, rollbackRun } = require("../dist/rollback/rollback.js");
const improver = require("../dist/improve/improver.js");
const { DEFAULTS, mergeWithDefaults } = require("../dist/config.js");
const { mkTemp, rmTemp, seedV1, mkPluginRoot } = require("./_setup.js");

const NEVER = /metamorph never edits CLAUDE\.md/;
// Everything a config can open: CLAUDE.md on, no allow list
const OPEN = mergeWithDefaults({ write: { targets: { claudeMd: "both" }, allow: [] } });
const EVERY = mergeWithDefaults({ write: { targets: { claudeMd: "both" }, allow: ["**"] } });

function write(file, content = "keep\n") {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}
function link(target, at) {
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.symlinkSync(target, at);
  return at;
}

async function sandbox(fn) {
  const home = mkTemp("mm-cmd-home-");
  const project = mkTemp("mm-cmd-proj-");
  const pluginRoot = mkPluginRoot();
  const prev = { HOME: process.env.HOME, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR };
  process.env.HOME = home;
  process.env.CLAUDE_PROJECT_DIR = project;
  const root = path.join(home, ".claude");
  fs.mkdirSync(root);
  try {
    await fn({ home, project, pluginRoot, root });
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmTemp(home);
    rmTemp(project);
    rmTemp(pluginRoot);
  }
}

async function refused(box, file, config, message) {
  const before = fs.readFileSync(file, "utf8");
  const res = await writeWithBackup(file, "changed\n", "r", config, box.pluginRoot);
  assert.equal(res.ok, false, file);
  if (message) assert.match(res.error, message, file);
  assert.equal(fs.readFileSync(file, "utf8"), before, file);
}

test("no CLAUDE.md is written, wherever it is and however its name is spelled", () => sandbox(async (box) => {
  const files = [
    path.join(box.root, "CLAUDE.md"),
    path.join(box.root, "CLAUDE.local.md"),
    path.join(box.root, "agents", "nested", "CLAUDE.md"),
    path.join(box.root, "skills", "s", "claude.md"),
    path.join(box.root, "agents", "Claude.Local.MD"),
    path.join(box.project, "CLAUDE.md"),
    path.join(box.project, "CLAUDE.local.md"),
    path.join(box.project, ".claude", "CLAUDE.md"),
    path.join(box.project, "src", "claude.MD"),
  ].map((f) => write(f));
  for (const file of files) {
    for (const config of [OPEN, EVERY, DEFAULTS]) await refused(box, file, config, NEVER);
  }
  // one that does not exist yet is not created either
  const fresh = path.join(box.root, "agents", "nested", "new", "CLAUDE.md");
  fs.mkdirSync(path.dirname(fresh));
  assert.match((await writeWithBackup(fresh, "new\n", "r", EVERY, box.pluginRoot)).error, NEVER);
  assert.ok(!fs.existsSync(fresh));
}));

test("a link does not get a write through to CLAUDE.md, from either end", () => sandbox(async (box) => {
  // a link with another name that leads to CLAUDE.md
  const real = write(path.join(box.root, "CLAUDE.md"));
  await refused(box, link(real, path.join(box.root, "agents", "alias.md")), OPEN, NEVER);
  // CLAUDE.md that is itself a link: the file it leads to is CLAUDE.md too
  fs.unlinkSync(real);
  const behind = write(path.join(box.root, "agents", "behind.md"));
  link(behind, real);
  await refused(box, behind, OPEN, NEVER);
  const skill = write(path.join(box.root, "skills", "s", "SKILL.md"));
  link(skill, path.join(box.root, "skills", "s", "CLAUDE.md"));
  await refused(box, skill, OPEN, NEVER);
  const local = write(path.join(box.root, "agents", "local.md"));
  link(local, path.join(box.project, "CLAUDE.local.md"));
  await refused(box, local, OPEN, NEVER);
  // a dangling one: writing its target would create the text CLAUDE.md shows
  const later = path.join(box.root, "agents", "later.md");
  link("later.md", path.join(box.root, "agents", "CLAUDE.md"));
  assert.match((await writeWithBackup(later, "new\n", "r", OPEN, box.pluginRoot)).error, NEVER);
  assert.ok(!fs.existsSync(later));
}));

test("settings, hooks and permission files are refused whatever the config says", () => sandbox(async (box) => {
  const names = ["settings.json", "settings.local.json", "managed-settings.json", ".claude.json", "hooks/x.sh",
    "hooks/hooks.json", "agents/settings.json", "skills/s/hooks.json", "plugins/p/hooks/hooks.json"];
  for (const name of names) {
    const file = write(path.join(box.root, name), "{}\n");
    for (const config of [OPEN, EVERY, DEFAULTS]) await refused(box, file, config);
    assert.equal(checkWritePermission(file, OPEN, box.root, box.project).allowed, false, name);
  }
  await refused(box, write(path.join(box.project, ".claude", "settings.json"), "{}\n"), EVERY);
}));

const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

for (const targetId of ["global", "local", "claudemd"]) {
  test(`a v1 suggestion for "${targetId}" cannot be reviewed or approved`, () => sandbox(async (box) => {
    const file = write(targetId === "local" ? path.join(box.project, ".claude", "CLAUDE.md") : path.join(box.root, "CLAUDE.md"), "be brief\n");
    const id = `run-1-2-${targetId}`;
    write(path.join(box.pluginRoot, "data", "analysis.json"), JSON.stringify({ agents: [], skills: [], feedback: [] }));
    write(path.join(box.pluginRoot, "suggestions", `${id}.record.json`),
      JSON.stringify({ suggestionId: id, target: targetId, targetPath: file, baseHash: sha("be brief\n"), proposedHash: sha("be exact\n") }));
    write(path.join(box.pluginRoot, "suggestions", `${id}.diff`), "reviewed by v1\n");
    write(path.join(box.pluginRoot, "data", `patch-${id}.json`),
      JSON.stringify({ suggestionId: id, target: targetId, rationale: "r", edits: [{ old: "brief", new: "exact" }] }));
    await assert.rejects(() => improver.reviewImprovement(box.pluginRoot, box.root, id), NEVER);
    await assert.rejects(() => improver.approveImprovement(box.pluginRoot, box.root, id), NEVER);
    assert.equal(fs.readFileSync(file, "utf8"), "be brief\n");
    const list = improver.listImprovements(box.pluginRoot);
    assert.match(list, NEVER);
    assert.match(list, /improve-reject/);
    assert.doesNotMatch(list, /improve-(approve|review) run-/);
  }));
}

test("an old CLAUDE.md record says the same when nothing else of it is left", () => sandbox(async (box) => {
  const id = "run-1-2-local";
  write(path.join(box.pluginRoot, "suggestions", `${id}.record.json`),
    JSON.stringify({ suggestionId: id, target: "local", targetPath: "/gone/.claude/CLAUDE.md", baseHash: "x" }));
  await assert.rejects(() => improver.reviewImprovement(box.pluginRoot, box.root, id), NEVER);
}));

// A config with CLAUDE.md editing off (the default) must not block undo
for (const [name, undo] of [
  ["rollback-file", async (box, file) => {
    const res = await rollbackFile(box.pluginRoot, file);
    assert.ok(res.ok, res.error);
  }],
  ["rollback-run", async (box) => assert.match(await rollbackRun(box.pluginRoot, "v1-run"), /OK {3}/)],
]) {
  for (const where of ["global", "project"]) {
    test(`${name} restores a ${where} CLAUDE.md that version 1 changed`, () => sandbox(async (box) => {
      fs.writeFileSync(path.join(box.pluginRoot, "config.jsonc"), "{}");
      const file = write(where === "global" ? path.join(box.root, "CLAUDE.md") : path.join(box.project, ".claude", "CLAUDE.md"), "v1 edit\n");
      seedV1(box.pluginRoot, where === "global" ? "CLAUDE.md" : ".claude/CLAUDE.md", file, "mine\n");
      await undo(box, file);
      assert.equal(fs.readFileSync(file, "utf8"), "mine\n");
    }));
  }
}

test("write.deny still holds back the undo of a global CLAUDE.md", () => sandbox(async (box) => {
  fs.writeFileSync(path.join(box.pluginRoot, "config.jsonc"), JSON.stringify({ write: { deny: ["CLAUDE.md"] } }));
  const file = write(path.join(box.root, "CLAUDE.md"), "v1 edit\n");
  seedV1(box.pluginRoot, "CLAUDE.md", file, "mine\n");
  const res = await rollbackFile(box.pluginRoot, file);
  assert.match(res.error, /deny-glob/);
  assert.equal(fs.readFileSync(file, "utf8"), "v1 edit\n");
}));

test("rollback restores no settings or hook file, even with the allow list empty or wide", () => sandbox(async (box) => {
  for (const allow of [[], ["**"]]) {
    fs.writeFileSync(path.join(box.pluginRoot, "config.jsonc"), JSON.stringify({ write: { allow } }));
    for (const name of ["settings.json", "hooks/x.sh"]) {
      const file = write(path.join(box.root, name), "current\n");
      seedV1(box.pluginRoot, name, file, "old\n");
      const res = await rollbackFile(box.pluginRoot, file);
      assert.match(res.error, /only edits agent and skill files/, name);
      assert.equal(fs.readFileSync(file, "utf8"), "current\n");
    }
  }
}));
