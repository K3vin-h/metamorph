"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { mkTemp, rmTemp } = require("./_setup.js");

const REPO = path.join(__dirname, "..");
const SCRIPT = path.join(REPO, "scripts", "validate-manifests.mjs");

function copyFixture(dest) {
  for (const rel of ["package.json", "config.jsonc", ".claude-plugin", ".codex-plugin", ".cursor-plugin", "hooks", "codex-skills", "commands"]) {
    fs.cpSync(path.join(REPO, rel), path.join(dest, rel), { recursive: true });
  }
}

const run = (root) => spawnSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });

test("validate-manifests passes on a consistent copy", () => {
  const root = mkTemp("mm-vm-");
  try {
    copyFixture(root);
    assert.equal(run(root).status, 0);
  } finally {
    rmTemp(root);
  }
});

test("validate-manifests fails on mismatched versions", () => {
  const root = mkTemp("mm-vm-");
  try {
    copyFixture(root);
    const p = path.join(root, ".codex-plugin", "plugin.json");
    const m = JSON.parse(fs.readFileSync(p, "utf8"));
    m.version = "0.0.0";
    fs.writeFileSync(p, JSON.stringify(m));
    const res = run(root);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /version mismatch/);
  } finally {
    rmTemp(root);
  }
});

test("validate-manifests fails when a referenced path is missing", () => {
  const root = mkTemp("mm-vm-");
  try {
    copyFixture(root);
    fs.rmSync(path.join(root, "codex-skills"), { recursive: true });
    const res = run(root);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /missing path/);
  } finally {
    rmTemp(root);
  }
});
