"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { parseFrontmatter, splitList } = require("../dist/utils.js");

test("parseFrontmatter parses block lists, inline lists, quotes, CRLF", () => {
  assert.deepEqual(parseFrontmatter("---\nname: a\ntools:\n  - Read\n  - \"Grep\"\n  - 'Bash'\n---\nbody").tools, ["Read", "Grep", "Bash"]);
  assert.deepEqual(parseFrontmatter("---\ntools: [Read, \"Grep\"]\n---\n").tools, ["Read", "Grep"]);
  assert.equal(parseFrontmatter("---\ntools: Read, Grep\n---\n").tools, "Read, Grep");
  const crlf = parseFrontmatter("---\r\nname: a\r\ntools:\r\n  - Read\r\n---\r\nbody");
  assert.equal(crlf.name, "a");
  assert.deepEqual(crlf.tools, ["Read"]);
  assert.equal(parseFrontmatter("---\nname: \"quoted\"\n---\n").name, "quoted");
});

test("parseFrontmatter strips trailing YAML comments outside quotes", () => {
  assert.equal(parseFrontmatter("---\ntools: Read, Bash # c\n---\n").tools, "Read, Bash");
  assert.deepEqual(parseFrontmatter("---\ntools: [Read, Bash] # c\n---\n").tools, ["Read", "Bash"]);
  assert.equal(parseFrontmatter("---\nname: \"a # b\"\n---\n").name, "a # b");
});

test("inline lists and comma strings split only at paren depth 0", () => {
  assert.deepEqual(parseFrontmatter("---\ntools: [\"Read\", \"Bash(a, b)\"]\n---\n").tools, ["Read", "Bash(a, b)"]);
  assert.deepEqual(splitList("Read, Bash(a, b)"), ["Read", "Bash(a, b)"]);
});

test("nested map under a bare key does not leak top-level keys", () => {
  const fm = parseFrontmatter("---\nname: a\ntools:\n  a: b\n---\n");
  assert.equal("a" in fm, false);
  assert.ok(fm.tools);
});
