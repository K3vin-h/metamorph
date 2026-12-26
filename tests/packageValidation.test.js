"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
}

const pkg = readJson("package.json");
const claudePlugin = readJson(".claude-plugin/plugin.json");
const marketplace = readJson(".claude-plugin/marketplace.json");

test("version is identical across every manifest", () => {
  const versions = [pkg.version, claudePlugin.version, marketplace.plugins[0].version];
  for (const v of versions) {
    assert.equal(v, pkg.version, `version mismatch: ${JSON.stringify(versions)}`);
  }
});

test("package.json declares required fields and an existing main entry", () => {
  assert.equal(pkg.name, "metamorph");
  assert.ok(pkg.main, "package.json missing main");
  assert.ok(fs.existsSync(path.join(ROOT, pkg.main)), `main entry missing: ${pkg.main}`);
});

test("plugin manifests declare a name", () => {
  assert.equal(claudePlugin.name, "metamorph");
  assert.equal(marketplace.name, "metamorph");
});

test("package.json ships no deleted folder, and ships the types", () => {
  for (const gone of ["agents", "commands", "codex-skills", ".codex-plugin", ".cursor-plugin"]) {
    assert.ok(!pkg.files.includes(gone), `files still lists ${gone}`);
  }
  assert.ok(pkg.files.includes("types"), "files does not list types");
  assert.ok(pkg.files.includes("!hooks/*.test.tsx"), "the mod's tests would ship");
  assert.ok(pkg.files.includes("docs"), "files does not list docs");
});

test("every test file that a package script names exists", () => {
  const named = Object.values(pkg.scripts).join(" ").match(/tests\/\w+\.test\.js/g);
  assert.deepEqual(named.filter((rel) => !fs.existsSync(path.join(ROOT, rel))), []);
});

test("the oldest Claude Code the pane works in is declared and named in the docs", () => {
  assert.deepEqual(claudePlugin.engines, { "claude-code": ">=2.1.337" });
  for (const rel of ["README.md", "docs/plugin-runtime.md"]) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.match(text, /Claude Code 2\.1\.337/, rel);
    assert.doesNotMatch(text, /module[^.]*placeholder|placeholder for now/, rel);
  }
});

test("the package holds SECURITY.md, which the README links", () => {
  const { files } = JSON.parse(require("fs").readFileSync(require("path").join(__dirname, "..", "package.json"), "utf8"));
  assert.ok(files.includes("SECURITY.md"));
});
