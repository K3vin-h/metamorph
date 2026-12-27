"use strict";
// Tests for the production-hardening audit fixes:
// glob translation, separator normalization and config caps.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { cpuTimed } = require("./_setup.js");
const { matchGlob, checkWritePermission } = require("../dist/permissions.js");
const { mergeWithDefaults, DEFAULTS } = require("../dist/config.js");

test("matchGlob: **/ matches nested and zero-depth paths", () => {
  assert.ok(matchGlob("**/secrets*", "projects/a/b/secrets.txt"));
  assert.ok(matchGlob("**/secrets*", "secrets.txt"));
  assert.ok(matchGlob("skills/*/SKILL.md", "skills/tdd/SKILL.md"));
  assert.ok(!matchGlob("skills/*/SKILL.md", "skills/tdd/deep/SKILL.md"));
});

test("matchGlob: near-miss long paths complete fast (no catastrophic backtracking)", () => {
  const longPath = "a/".repeat(50) + "not-a-match";
  // Processor time: glob match should be linear-time.
  assert.ok(!cpuTimed(1000, () => matchGlob("**/secrets*", longPath), "glob match"));
});

test("matchGlob: Windows backslash separators match slash-based globs", () => {
  assert.ok(matchGlob("projects/**/secrets*", "projects\\foo\\secrets.txt"));
  assert.ok(matchGlob("agents/*", "agents\\architect.md"));
});

test("mergeWithDefaults caps glob list size and entry length", () => {
  const merged = mergeWithDefaults({
    read: { denyGlobs: Array.from({ length: 150 }, (_, i) => `glob-${i}/*`) },
    write: { allow: ["x".repeat(300), "agents/*"], deny: [] },
  });
  assert.equal(merged.read.denyGlobs.length, 100);
  assert.deepEqual(merged.write.allow, ["agents/*"], "over-length glob dropped");
});

test("a glob ending in a bare ** matches nested files, in write.deny too", () => {
  assert.ok(matchGlob("a/**", "a/b/c"));
  const root = path.join(path.sep, "home", "u", ".claude");
  const config = mergeWithDefaults({ write: { deny: ["skills/**"] } });
  assert.deepEqual(checkWritePermission(path.join(root, "skills", "x", "SKILL.md"), config, root, null),
    { allowed: false, reason: "deny-glob" });
});
