"use strict";
// What the mod listens to and calls, as Claude Code itself reads it. Anything
// new here (a model call, a tool or prompt hook, a file read) has to be argued for.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { mkTemp, rmTemp, runClaude } = require("./_setup.js");

const ROOT = path.join(__dirname, "..");

// ui.close: closing the pane stops its timer and drops the kept snapshot. session.end: after /clear and /resume the open
// pane looks at the next session soon.
const HOOKS = ["command.run{command=metamorph}", "session.end", "session.start", "ui.close", "ui.key{component=Pane, requestId=metamorph}", "ui.render{component=Pane, requestId=metamorph}"];
const CALLS = [
  "$.clock.after",
  // How long a log has been without a path.
  "$.clock.now",
  "$.command.register",
  "$.env.get",
  "$.process.hookEnv",
  "$.process.run",
  // Only for the platform, to know whether Terminal can be opened.
  "$.session.info",
  "$.state.get",
  "$.state.set",
  "$.store.get",
  "$.store.set",
  "$.ui.close",
  "$.ui.copy",
  "$.ui.open",
  "$.ui.resolve",
  "$.ui.toast",
];

test("the mod hooks and calls only what is listed", (t) => {
  const r = runClaude(["plugin", "validate", "."], { cwd: ROOT, encoding: "utf8", timeout: 100000 });
  if (r.error?.code === "ENOENT") return t.skip("claude is not installed, so the mod cannot be read");
  assert.equal(r.status, 0, `claude plugin validate failed:\n${r.stdout}${r.stderr}`);

  const line = (kind) => {
    const found = [...r.stdout.matchAll(new RegExp(`^\\s*\\S+ \\S+register\\.tsx ${kind}: (.*)$`, "gm"))];
    assert.equal(found.length, 1, `no single "${kind}:" line in:\n${r.stdout}`);
    return found[0][1].replace(/ \([^)]*\)/g, "");
  };
  // Commas inside {…} belong to one hook's matcher.
  assert.deepEqual(line("hooks").split(/, (?![^{}]*\})/).sort(), HOOKS);
  assert.deepEqual(line("calls").split(", ").sort(), CALLS);
});

// Claude Code writes these into a folder it loads a mod from.
test("what Claude Code writes beside the mod is neither committed nor packed", () => {
  const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
  const ignored = read(".gitignore").split("\n");
  for (const line of ["tsconfig.json", ".claude-plugin/types/"]) assert.ok(ignored.includes(line), `.gitignore misses ${line}`);
  const { files } = JSON.parse(read("package.json"));
  assert.ok(files.includes("!.claude-plugin/types"), "package.json would pack the generated types");
  assert.ok(!files.includes("tsconfig.json"));
});

// claude writes .claude.json and backups into whatever home it is given.
test("claude gets a home and config folder of its own, removed afterwards", { skip: process.platform === "win32" }, () => {
  const bin = mkTemp("mm-stub-");
  const PATH = process.env.PATH;
  try {
    const stub = `#!${process.execPath}
const fs = require("fs");
const { HOME, CLAUDE_CONFIG_DIR } = process.env;
for (const dir of [HOME, CLAUDE_CONFIG_DIR]) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(dir + "/written", ""); }
process.stdout.write(JSON.stringify([HOME, CLAUDE_CONFIG_DIR]));
`;
    fs.writeFileSync(path.join(bin, "claude"), stub, { mode: 0o755 });
    process.env.PATH = `${bin}${path.delimiter}${PATH}`;
    const r = runClaude([], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    for (const dir of JSON.parse(r.stdout)) {
      assert.notEqual(dir, process.env.HOME);
      assert.ok(path.basename(dir).startsWith("mm-claude-") || path.basename(path.dirname(dir)).startsWith("mm-claude-"), dir);
      assert.ok(!fs.existsSync(dir), `left behind: ${dir}`);
    }
  } finally {
    process.env.PATH = PATH;
    rmTemp(bin);
  }
});
