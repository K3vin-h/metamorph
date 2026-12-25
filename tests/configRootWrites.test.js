"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { mkTemp, rmTemp, mkPluginRoot } = require("./_setup.js");
const { loadConfig } = require("../dist/config.js");
const { writeWithBackup } = require("../dist/rollback/writer.js");
const { rollbackFile, rollbackList } = require("../dist/rollback/rollback.js");

test("writes, the backup list and rollback follow CLAUDE_CONFIG_DIR", async () => {
  const root = fs.realpathSync(mkTemp("mm-config-root-"));
  const pluginRoot = mkPluginRoot();
  const target = path.join(root, "agents", "a.md");
  const before = "---\nname: a\ndescription: d\n---\nold\n";
  fs.mkdirSync(path.dirname(target));
  fs.writeFileSync(target, before);
  process.env.CLAUDE_CONFIG_DIR = root;
  try {
    const write = await writeWithBackup(target, before.replace("old", "new"), "run-1", loadConfig(pluginRoot), pluginRoot);
    assert.ok(write.ok, write.error);
    assert.match(rollbackList(pluginRoot), /clean \(no manual edits\)/);
    const restore = await rollbackFile(pluginRoot, target);
    assert.ok(restore.ok, restore.error);
    assert.equal(fs.readFileSync(target, "utf8"), before);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    rmTemp(root);
    rmTemp(pluginRoot);
  }
});
