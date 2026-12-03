"use strict";
// Requiring dist/index.js must have no side effects: no files created, no process.exit.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { mkTemp, rmTemp } = require("./_setup.js");

test("require(dist/index.js) creates nothing and does not exit", () => {
  const root = mkTemp("mm-import-");
  try {
    const entry = path.join(__dirname, "..", "dist", "index.js");
    const code = `process.exit = () => { console.error("EXIT_CALLED"); }; require(${JSON.stringify(entry)}); console.log("LOADED");`;
    const res = spawnSync(process.execPath, ["-e", code, "--", "bogus-cmd"], {
      env: { ...process.env, CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: root, HOME: root },
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /LOADED/);
    assert.ok(!res.stderr.includes("EXIT_CALLED"), "process.exit called on import");
    assert.deepEqual(fs.readdirSync(root), [], "import created files");
  } finally {
    rmTemp(root);
  }
});
