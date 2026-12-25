"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
require("./_setup.js"); // children get a temporary home
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");

// The v1 product. None of it may come back.
const GONE = [
  "commands", "agents", "codex-skills", ".codex-plugin", ".cursor-plugin", "hooks/cursor-hooks.json",
  "dist/score", "dist/analyze", "dist/report", "dist/setup", "dist/hooks", "dist/style.js", "dist/privacy.js",
  "dist/feedback.js", "dist/mistakeFeedback.js", "dist/sessionId.js", "dist/skillPath.js",
  "dist/capture/historyParser.js", "dist/capture/incrementalCache.js", "dist/capture/mistakeParser.js",
  "dist/capture/sessionCounter.js", "dist/capture/transcriptLine.js", "dist/capture/transcriptParser.js",
  "dist/improve/actionableTargets.js", "dist/improve/flagsShort.js", "dist/improve/improveCli.js",
  "docs/scoring-model.md",
];

// Deleted slash commands, modules, subcommands and files, as a shipped file would name them.
const GONE_NAMES = [
  /\/metamorph-(?:config|feedback|improve|report|rollback|setup)(?![\w-])/,
  /\b(?:scorer|analyzer|mistakeAggregator|mistakeCompact|reportMd|targetTable|historyParser|incrementalCache)\b/,
  /\b(?:mistakeParser|sessionCounter|transcriptLine|transcriptParser|mistakeFeedback|actionableTargets)\b/,
  /\b(?:flagsShort|improveCli|setupCodex|setupCursor|symlinkPlugin|skillPath)\b/,
  /\b(?:style|feedback|sessionId|sessionStart|sessionEnd)\.js\b|dist\/privacy\.js/,
  /dist\/(?:score|analyze|report|setup|hooks)\//,
  /\b(?:session-(?:start|end)|feedback-(?:add|list|clear)|prepare-improve|improve-(?:stats|targets|status))\b/,
  /\b(?:report-(?:refresh|print)|setup-(?:cursor|codex))\b/,
  /metamorph-diff|codex-skills|cursor-hooks|scoring-model/,
];

// "improve-status" is also the id of an element on the trace page, not only a deleted subcommand.
const isPageId = (rel, name) => name === "improve-status" && rel.startsWith("dist/trace/public/");

const SHIPPED = ["dist", "docs", "hooks", ".claude-plugin", "backups", "README.md", "SECURITY.md",
  "config.jsonc", "package.json"];

function filesUnder(rel) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) return [];
  if (!fs.statSync(full).isDirectory()) return [rel];
  return fs.readdirSync(full).flatMap((name) => filesUnder(`${rel}/${name}`));
}

test("the v1 product is gone", () => {
  assert.deepEqual(GONE.filter((rel) => fs.existsSync(path.join(ROOT, rel))), []);
});

test("hooks.json names only the mod module, which exports register", () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(ROOT, "hooks", "hooks.json"), "utf8"));
  assert.deepEqual(hooks, { modules: ["./register.tsx"] });
  const source = fs.readFileSync(path.join(ROOT, "hooks", "register.tsx"), "utf8");
  assert.match(source, /export\b[^\n]*\bregister\b/);
});

test("every relative require in dist resolves to a tracked file", () => {
  const tracked = new Set(execFileSync("git", ["ls-files", "dist"], { cwd: ROOT, encoding: "utf8" }).split("\n"));
  const broken = [];
  for (const rel of filesUnder("dist").filter((f) => f.endsWith(".js"))) {
    const source = fs.readFileSync(path.join(ROOT, rel), "utf8");
    for (const [, spec] of source.matchAll(/\b(?:require|import)\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g)) {
      const target = path.posix.join(path.posix.dirname(rel), spec);
      if (!tracked.has(target) || !fs.existsSync(path.join(ROOT, target))) broken.push(`${rel}: ${spec}`);
    }
  }
  assert.deepEqual(broken, []);
});

test("no shipped file names a deleted command, module or subcommand", () => {
  const found = [];
  for (const rel of SHIPPED.flatMap(filesUnder)) {
    fs.readFileSync(path.join(ROOT, rel), "utf8").split("\n").forEach((line, i) => {
      const hit = GONE_NAMES.map((re) => re.exec(line)).find(Boolean);
      if (hit && !isPageId(rel, hit[0])) found.push(`${rel}:${i + 1} ${hit[0]}`);
    });
  }
  assert.deepEqual(found, []);
});
