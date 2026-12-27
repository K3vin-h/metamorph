"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const { writeWithBackup } = require("../dist/rollback/writer.js");
const { mkTemp, rmTemp, setupAgent, CLAUDEMD_CFG, mkPluginRoot } = require("./_setup.js");

// writeWithBackup runs validateContent on the proposed content before touching disk.
// These tests assert that gate rejects malformed proposals and accepts well-formed ones.

async function attemptWrite(content) {
  const project = setupAgent();
  const pluginRoot = mkPluginRoot();
  try {
    return await writeWithBackup(project.target, content, "run-1", CLAUDEMD_CFG, pluginRoot);
  } finally {
    rmTemp(pluginRoot);
    project.restore();
  }
}

test("frontmatter missing required keys is rejected", async () => {
  const res = await attemptWrite("---\nname: thing\n---\nbody\n");
  assert.equal(res.ok, false);
  assert.match(res.error, /Frontmatter missing required keys/);
});

test("unclosed code fence is rejected", async () => {
  const res = await attemptWrite("intro text\n```js\ncode without a closing fence\n");
  assert.equal(res.ok, false);
  assert.match(res.error, /Unclosed code fence/);
});

test("well-formed content passes validation and is written", async () => {
  const project = setupAgent();
  const pluginRoot = mkPluginRoot();
  try {
    const content = "# Title\n\n```js\nconst x = 1;\n```\n";
    const res = await writeWithBackup(project.target, content, "run-1", CLAUDEMD_CFG, pluginRoot);
    assert.ok(res.ok, res.error);
    assert.equal(fs.readFileSync(project.target, "utf8"), content);
  } finally {
    rmTemp(pluginRoot);
    project.restore();
  }
});

test("validateContent strips a leading BOM so a missing name is still caught", () => {
  const { validateContent } = require("../dist/rollback/writer.js");
  assert.equal(validateContent("\uFEFF---\ndescription: d\n---\nbody\n").ok, false);
  assert.equal(validateContent("\uFEFF---\nname: n\ndescription: d\n---\nbody\n").ok, true);
});
