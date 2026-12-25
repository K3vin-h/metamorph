"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { writeConfig, DEFAULTS } = require("../dist/config.js");
const { mkTemp, rmTemp } = require("./_setup.js");

function plantVictim(root, tmpPath) {
  const victim = path.join(root, "victim.txt");
  fs.writeFileSync(victim, "SECRET");
  fs.symlinkSync(victim, tmpPath);
  return victim;
}

test("writeConfig ignores a symlink planted at the old predictable temp name", () => {
  const root = mkTemp("mm-u8-cfg-");
  try {
    const plugin = path.join(root, "plugin");
    fs.mkdirSync(plugin);
    const victim = plantVictim(root, path.join(plugin, "config.jsonc.tmp"));
    writeConfig(plugin, DEFAULTS);
    assert.equal(fs.readFileSync(victim, "utf8"), "SECRET");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(plugin, "config.jsonc"), "utf8")), DEFAULTS);
  } finally {
    rmTemp(root);
  }
});

// A temp name made from a fixed suffix, joined with + or written as a template string
const FIXED_TEMP = /\+\s*["']\.tmp|\$\{[^`\n]*\.tmp/;

test("no fixed-name temp construction remains in dist outside atomicWrite.js", () => {
  for (const sample of ['p + ".tmp"', "`${p}.tmp`", "`${p}.${process.pid}.tmp`"]) assert.match(sample, FIXED_TEMP);
  const offenders = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".js") && e.name !== "atomicWrite.js" && FIXED_TEMP.test(fs.readFileSync(p, "utf8"))) offenders.push(p);
    }
  };
  walk(path.join(__dirname, "..", "dist"));
  assert.deepEqual(offenders, []);
});
