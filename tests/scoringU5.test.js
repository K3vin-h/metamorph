"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { mkTemp, rmTemp } = require("./_setup.js");
const { scoreTarget } = require("../dist/score/scorer.js");
const { parseFrontmatter } = require("../dist/utils.js");
const { runAnalysis } = require("../dist/analyze/analyzer.js");

const TOTALS = { agentRuns: 10, skillLoads: 10 };
const cfg = (transcripts = "full") => ({ flagThreshold: 40, read: { transcripts } });
const data = (o = {}) => ({
  id: "x", path: "agents/x.md", invocations: 0, declaredTools: [], usedTools: [],
  sections: [], rawContent: "", loads: 0, applied: 0, mistakePatterns: [], ...o,
});
const hasFlag = (r, type) => r.flags.some((f) => f.type === type);

// Runs fn(env) with HOME pointed at a temp dir; builds claude root + plugin root.
async function withEnv(fn, config = {}) {
  const home = mkTemp("mm-u5-home-");
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  const claudeRoot = path.join(home, ".claude");
  const pluginRoot = path.join(home, "plugin");
  fs.mkdirSync(claudeRoot, { recursive: true });
  fs.mkdirSync(pluginRoot, { recursive: true });
  fs.writeFileSync(path.join(pluginRoot, "config.jsonc"), JSON.stringify(config));
  try {
    return await fn({ home, claudeRoot, pluginRoot });
  } finally {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmTemp(home);
  }
}
const write = (p, c) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); };

// --- item 1
test("unrelated used tools never inflate tool score: declared [Read], used [Bash,Grep] scores tool 0", () => {
  const r = scoreTarget(data({ invocations: 10, declaredTools: ["Read"], usedTools: ["Bash", "Grep"] }), TOTALS, cfg(), "agent");
  assert.ok(r.score <= 70, `score ${r.score}`);
  assert.ok(!hasFlag(r, "hot-path"));
});

test("tool score matches case-insensitively and never exceeds 100", () => {
  const r = scoreTarget(data({ invocations: 10, declaredTools: ["read", "READ"], usedTools: ["Read", "Bash", "Grep", "Edit"] }), TOTALS, cfg(), "agent");
  assert.ok(r.score <= 100);
  assert.ok(!r.flags.some((f) => f.type === "unused-tool"));
});

// --- item 2
test("parseFrontmatter parses block lists, inline lists, quotes, CRLF", () => {
  assert.deepEqual(parseFrontmatter("---\nname: a\ntools:\n  - Read\n  - \"Grep\"\n  - 'Bash'\n---\nbody").tools, ["Read", "Grep", "Bash"]);
  assert.deepEqual(parseFrontmatter("---\ntools: [Read, \"Grep\"]\n---\n").tools, ["Read", "Grep"]);
  assert.equal(parseFrontmatter("---\ntools: Read, Grep\n---\n").tools, "Read, Grep");
  const crlf = parseFrontmatter("---\r\nname: a\r\ntools:\r\n  - Read\r\n---\r\nbody");
  assert.equal(crlf.name, "a");
  assert.deepEqual(crlf.tools, ["Read"]);
  assert.equal(parseFrontmatter("---\nname: \"quoted\"\n---\n").name, "quoted");
});

async function declared(content) {
  return withEnv(async ({ claudeRoot, pluginRoot }) => {
    write(path.join(claudeRoot, "agents", "a.md"), content);
    const res = await runAnalysis(pluginRoot, claudeRoot);
    return res.agents.find((a) => a.id === "a");
  });
}

test("analyzer reads block list, inline list and comma string tools", async () => {
  assert.deepEqual((await declared("---\nname: a\ntools:\n  - Read\n  - Grep\n---\n")).declaredTools, ["Read", "Grep"]);
  assert.deepEqual((await declared("---\nname: a\ntools: [Read, Grep]\n---\n")).declaredTools, ["Read", "Grep"]);
  assert.deepEqual((await declared("---\nname: a\ntools: Read, Grep\n---\n")).declaredTools, ["Read", "Grep"]);
  assert.deepEqual((await declared("---\r\nname: a\r\ntools: Read, Grep\r\n---\r\n")).declaredTools, ["Read", "Grep"]);
});

test("unparseable tools value is unknown (null), distinct from none declared ([])", async () => {
  const unk = await declared("---\nname: a\ntools: {weird: map}\n---\n");
  // Profile keeps declaredTools an array for consumers; unknown is flagged with declaredToolsKnown:false.
  assert.equal(unk.declaredToolsKnown, false);
  assert.deepEqual(unk.declaredTools, []);
  const none = await declared("---\nname: a\n---\n");
  assert.equal(none.declaredToolsKnown, undefined);
  assert.deepEqual(none.declaredTools, []);
});

test("unknown declared tools are excluded from the average, not a free 100", () => {
  const known = scoreTarget(data({ invocations: 0, declaredTools: [] }), TOTALS, cfg(), "agent");
  const unknown = scoreTarget(data({ invocations: 0, declaredTools: null }), TOTALS, cfg(), "agent");
  assert.equal(known.score, 60); // none declared: 0*.4 + 100*(.3+.2+.1)
  // unknown: tool excluded, weights renormalized: (0*.4 + 100*.2 + 100*.1)/.7 = 42.857 -> 43
  assert.equal(unknown.score, 43);
  assert.ok(!unknown.flags.some((f) => f.type === "unused-tool"));
});

// --- item 3 + 4
test("skills: no high-confidence unused-tool or dead-section in full mode", () => {
  const r = scoreTarget(
    data({ invocations: 6, loads: 6, applied: 6, declaredTools: ["Read"], usedTools: null, sections: ["## Security"], rawContent: "## Security\nx" }),
    TOTALS, cfg("full"), "skill",
  );
  assert.ok(!r.flags.some((f) => f.type === "unused-tool"));
  assert.ok(!r.flags.some((f) => f.section && f.confidence === "high"));
  assert.deepEqual(r.usedTools, []);
  assert.equal(r.toolEvidence, false);
});

test("analyzer loaded skill carries toolEvidence false and no high-confidence tool/section flags", async () => {
  await withEnv(async ({ claudeRoot, pluginRoot }) => {
    write(path.join(claudeRoot, "skills", "s", "SKILL.md"), "---\nname: s\ntools: Read\n---\n## Security\nx\n");
    write(path.join(claudeRoot, "history.jsonl"), Array(6).fill(JSON.stringify({ skillId: "s" })).join("\n") + "\n");
    const res = await runAnalysis(pluginRoot, claudeRoot);
    const s = res.skills.find((x) => x.id === "s");
    assert.equal(s.toolEvidence, false);
    assert.ok(!s.flags.some((f) => f.type === "unused-tool"));
    assert.ok(!s.flags.some((f) => f.section && f.confidence === "high"));
  });
});

test("dead-section is low confidence with no-evidence wording even in full mode; unused-tool records observed non-use", () => {
  const r = scoreTarget(
    data({ invocations: 6, declaredTools: ["Read", "Grep"], usedTools: ["Read"], sections: ["## Security"], rawContent: "## Security\nx" }),
    TOTALS, cfg("full"), "agent",
  );
  const dead = r.flags.find((f) => f.type === "dead-section");
  assert.equal(dead.confidence, "low");
  assert.equal(dead.evidence, "no-evidence");
  const unused = r.flags.find((f) => f.type === "unused-tool");
  assert.equal(unused.confidence, "high");
  assert.equal(unused.evidence, "observed-non-use");
});

// --- item 5
test("history and transcript loads of the same skill are not double counted and totals match", async () => {
  await withEnv(async ({ claudeRoot, pluginRoot }) => {
    write(path.join(claudeRoot, "skills", "s", "SKILL.md"), "---\nname: s\n---\nbody\n");
    write(path.join(claudeRoot, "skills", "t", "SKILL.md"), "---\nname: t\n---\nbody\n");
    const emptyProfile = { toolCalls: [], agentInvocations: {}, skillApplied: {}, fileExtensions: {} };
    write(path.join(pluginRoot, "data", "profile.json"), JSON.stringify({
      sessions: { sess1: { ...emptyProfile, skillLoads: { s: 1 } } },
    }));
    // history records the same s load, plus one history-only load of t
    write(path.join(claudeRoot, "history.jsonl"),
      [{ skillId: "s", sessionId: "sess1" }, { skillId: "t", sessionId: "sess2" }].map((e) => JSON.stringify(e)).join("\n") + "\n");
    const res = await runAnalysis(pluginRoot, claudeRoot);
    assert.equal(res.skills.find((x) => x.id === "s").invocations, 1);
    assert.equal(res.skills.find((x) => x.id === "t").invocations, 1);
    assert.equal(res.totals.skillLoads, 2);
  });
});

// --- item 6
test("deny globs skip a denied agent or skill definition", async () => {
  await withEnv(async ({ claudeRoot, pluginRoot }) => {
    write(path.join(claudeRoot, "agents", "secret.md"), "---\nname: secret\n---\n");
    write(path.join(claudeRoot, "agents", "ok.md"), "---\nname: ok\n---\n");
    write(path.join(claudeRoot, "skills", "hidden", "SKILL.md"), "---\nname: hidden\n---\n");
    const res = await runAnalysis(pluginRoot, claudeRoot);
    assert.ok(res.agents.some((a) => a.id === "secret"));
    fs.writeFileSync(path.join(pluginRoot, "config.jsonc"),
      JSON.stringify({ read: { denyGlobs: ["agents/secret.md", "skills/hidden/**"] } }));
    const res2 = await runAnalysis(pluginRoot, claudeRoot);
    assert.ok(!res2.agents.some((a) => a.id === "secret"));
    assert.ok(res2.agents.some((a) => a.id === "ok"));
    assert.ok(!res2.skills.some((s) => s.id === "hidden"));
  });
});

// --- item 7
test("cursor and codex skills carry host and absolute path; claude agent/skill too", async () => {
  await withEnv(async ({ home, claudeRoot, pluginRoot }) => {
    write(path.join(home, ".cursor", "skills-cursor", "cs", "SKILL.md"), "---\nname: cs\n---\n");
    write(path.join(home, ".codex", "skills", "xs", "SKILL.md"), "---\nname: xs\n---\n");
    write(path.join(claudeRoot, "skills", "ks", "SKILL.md"), "---\nname: ks\n---\n");
    write(path.join(claudeRoot, "agents", "ag.md"), "---\nname: ag\n---\n");
    const res = await runAnalysis(pluginRoot, claudeRoot);
    const by = (list, id) => list.find((x) => x.id === id);
    const cs = by(res.skills, "cs"), xs = by(res.skills, "xs"), ks = by(res.skills, "ks"), ag = by(res.agents, "ag");
    assert.equal(cs.host, "cursor");
    assert.equal(cs.absPath, fs.realpathSync(path.join(home, ".cursor", "skills-cursor", "cs", "SKILL.md")));
    assert.equal(xs.host, "codex");
    assert.equal(xs.absPath, fs.realpathSync(path.join(home, ".codex", "skills", "xs", "SKILL.md")));
    assert.equal(ks.host, "claude");
    assert.equal(ag.host, "claude");
    assert.ok(path.isAbsolute(ag.absPath));
    assert.equal(cs.path, path.join("skills-cursor", "cs", "SKILL.md"));
  });
});

// --- review follow-ups
test("empty inline array means none declared, not unknown", async () => {
  const p = await declared("---\nname: a\ntools: []\n---\n");
  assert.deepEqual(p.declaredTools, []);
  assert.equal(p.declaredToolsKnown, undefined);
});

test("parseFrontmatter strips trailing YAML comments outside quotes", () => {
  assert.equal(parseFrontmatter("---\ntools: Read, Bash # c\n---\n").tools, "Read, Bash");
  assert.deepEqual(parseFrontmatter("---\ntools: [Read, Bash] # c\n---\n").tools, ["Read", "Bash"]);
  assert.equal(parseFrontmatter("---\nname: \"a # b\"\n---\n").name, "a # b");
});

test("inline lists and comma strings split only at paren depth 0", async () => {
  assert.deepEqual(parseFrontmatter("---\ntools: [\"Read\", \"Bash(a, b)\"]\n---\n").tools, ["Read", "Bash(a, b)"]);
  assert.deepEqual((await declared("---\nname: a\ntools: Read, Bash(a, b)\n---\n")).declaredTools, ["Read", "Bash(a, b)"]);
});

test("nested map under a bare key does not leak top-level keys", async () => {
  const fm = parseFrontmatter("---\nname: a\ntools:\n  a: b\n---\n");
  assert.equal("a" in fm, false);
  assert.ok(fm.tools);
  assert.equal((await declared("---\nname: a\ntools:\n  a: b\n---\n")).declaredToolsKnown, false);
});
