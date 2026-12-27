"use strict";
// What a write and an undo must not do: ignore the user's Edit rules, reach a protected file under
// another name, restore one file's backup into another, or lose a backup under a linked home.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { writeWithBackup, readManifest } = require("../dist/rollback/writer.js");
const { rollbackFile } = require("../dist/rollback/rollback.js");
const { loadLimits } = require("../dist/trace/limits.js");
const { DEFAULTS, mergeWithDefaults } = require("../dist/config.js");
const { mkTemp, rmTemp } = require("./_setup.js");

const OPEN = mergeWithDefaults({ write: { allow: [] } });
const RULES = /permission rules deny or ask/;
const UNCLEAR = /permission rules can't be read for certain/;
const PROTECTED = /metamorph never edits settings or hooks/;
const RULE_FILE = /never edits rules files/;
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

function write(file, content = "keep\n") {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
    return file;
}
function link(target, at) {
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.symlinkSync(target, at);
    return at;
}
const read = (file) => fs.readFileSync(file, "utf8");

const ENV = ["HOME", "CLAUDE_PROJECT_DIR", "CLAUDE_CONFIG_DIR"];
// A home with ~/.claude, a repo as the project, and metamorph's own folder. linked: HOME is a link to the home.
async function sandbox(fn, { linked = false } = {}) {
    const top = mkTemp("mm-wb-");
    const real = path.join(top, "home");
    const project = path.join(top, "project");
    const pluginRoot = path.join(top, "plugin");
    const root = path.join(real, ".claude");
    for (const dir of [root, path.join(project, ".git", "HEAD"), pluginRoot])
        fs.mkdirSync(dir, { recursive: true });
    const prev = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
    process.env.HOME = linked ? link(real, path.join(top, "linked-home")) : real;
    process.env.CLAUDE_PROJECT_DIR = project;
    delete process.env.CLAUDE_CONFIG_DIR;
    const agent = (name, content) => write(path.join(root, "agents", name), content);
    try {
        await fn({ top, project, pluginRoot, root, agent });
    } finally {
        for (const [k, v] of Object.entries(prev)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        rmTemp(top);
    }
}

async function refused(box, file, reason, config = OPEN) {
    const before = read(file);
    const res = await writeWithBackup(file, "changed\n", "r", config, box.pluginRoot);
    assert.equal(res.ok, false, file);
    assert.match(res.error, reason, file);
    assert.equal(read(file), before, file);
}
async function written(box, file, config = OPEN) {
    const res = await writeWithBackup(file, "changed\n", "r", config, box.pluginRoot);
    assert.ok(res.ok, res.error);
    assert.equal(read(file), "changed\n");
}

// ---------------------------------------------------------------- a config folder that can't be found

test("a relative CLAUDE_CONFIG_DIR closes every log", () => sandbox((box) => {
    const limits = loadLimits({ dataRoot: box.pluginRoot, pluginRoot: box.pluginRoot, folders: [box.project],
        env: { CLAUDE_CONFIG_DIR: "rel" }, home: path.dirname(box.root), managedDir: path.join(box.top, "managed"), profileDirs: [] });
    assert.equal(limits.mayOpenLog(path.join(box.root, "projects", "p", "s.jsonl")), false);
}));

// ---------------------------------------------------------------- the user's own Edit rules

test("a write asks the user's and the project's Edit rules", () => sandbox(async (box) => {
    for (const [settings, behavior] of [[path.join(box.root, "settings.json"), "ask"], [path.join(box.project, ".claude", "settings.json"), "deny"],
        [path.join(box.project, ".claude", "settings.local.json"), "ask"]]) {
        const file = box.agent("a.md");
        write(settings, { permissions: { [behavior]: [`Edit(/${file})`] } });
        await refused(box, file, RULES);
        await written(box, box.agent("free.md"));
        fs.rmSync(settings);
        await written(box, file);
        box.agent("free.md");
    }
    write(path.join(box.root, "settings.json"), { permissions: { deny: [`Read(/${path.join(box.root, "agents")}/**)`] } });
    await refused(box, box.agent("a.md"), RULES);
}));

test("rules that can't be read for certain stop every write", () => sandbox(async (box) => {
    const settings = path.join(box.root, "settings.json");
    const file = box.agent("a.md");
    for (const broken of ["{nope", { permissions: { deny: ["Read(file_path:x)"] } }]) {
        write(settings, broken);
        await refused(box, file, UNCLEAR);
    }
    fs.rmSync(settings);
    process.env.CLAUDE_CONFIG_DIR = "rel";
    await refused(box, file, UNCLEAR);
}));

test("reading transcripts switched off does not stop a write", () => sandbox(async (box) => {
    write(path.join(box.pluginRoot, "config.jsonc"), { read: { transcripts: "off" } });
    await written(box, box.agent("a.md"));
}));

test("undo is the user's own command: an Edit rule does not stop it", () => sandbox(async (box) => {
    const file = box.agent("a.md");
    await written(box, file);
    write(path.join(box.root, "settings.json"), { permissions: { deny: [`Edit(/${file})`] } });
    const res = await rollbackFile(box.pluginRoot, file);
    assert.ok(res.ok, res.error);
    assert.equal(read(file), "keep\n");
}));

// ---------------------------------------------------------------- protected files under another name

test("settings reached under another name are not written", () => sandbox(async (box) => {
    for (const [at, name] of [[box.root, "settings.json"], [box.root, "settings.local.json"], [path.join(box.project, ".claude"), "settings.json"]]) {
        const file = box.agent("policy.md", "{}\n");
        const alias = link(file, path.join(at, name));
        await refused(box, file, PROTECTED);
        fs.rmSync(alias);
        fs.rmSync(file);
    }
    // a dangling one: writing its target would create the settings
    link(path.join(box.root, "agents", "later.md"), path.join(box.root, "settings.local.json"));
    const later = path.join(box.root, "agents", "later.md");
    const res = await writeWithBackup(later, "{}\n", "r", OPEN, box.pluginRoot);
    assert.match(res.error, PROTECTED);
    assert.ok(!fs.existsSync(later));
}));

test("hooks and the files they run are not written under another name", () => sandbox(async (box) => {
    const inFolder = box.agent("hook.md");
    const alias = link(inFolder, path.join(box.root, "hooks", "stop.sh"));
    await refused(box, inFolder, PROTECTED);
    fs.rmSync(alias);
    const settings = path.join(box.root, "settings.json");
    const run = (command, args) => write(settings, { hooks: { Stop: [{ hooks: [{ type: "command", command, args }] }] } });
    const named = box.agent("run me.md");
    const plain = box.agent("plain.md");
    for (const [command, file, args] of [
        [`sh ${plain} --x`, plain], [`"${named}"`, named], ["~/.claude/agents/plain.md", plain], ["$HOME/.claude/agents/plain.md;true", plain],
        ['"${HOME}"/.claude/agents/plain.md', plain], ["sh", plain, [plain]],
    ]) {
        run(command, args);
        await refused(box, file, PROTECTED);
    }
    const inProject = write(path.join(box.project, ".claude", "settings.json"),
        { hooks: { Stop: [{ hooks: [{ type: "command", command: '"$CLAUDE_PROJECT_DIR"/run.sh' }] }] } });
    fs.rmSync(settings);
    link(plain, path.join(box.project, "run.sh"));
    await refused(box, plain, PROTECTED);
    fs.rmSync(inProject);
    await written(box, plain);
}));

test("a file with a second hard link is not written", () => sandbox(async (box) => {
    const file = box.agent("a.md");
    fs.linkSync(file, path.join(box.top, "other-name"));
    await refused(box, file, /more than one hard link/);
}));

test("undo may write through a name a new write may not: it is how such a write is taken back", () => sandbox(async (box) => {
    const file = box.agent("policy.md");
    await written(box, file);
    link(file, path.join(box.root, "settings.json"));
    fs.linkSync(file, path.join(box.top, "other-name"));
    write(path.join(box.pluginRoot, "config.jsonc"), { trace: { exclude: { agents: "broken" } } });
    const res = await rollbackFile(box.pluginRoot, file);
    assert.ok(res.ok, res.error);
    assert.equal(read(file), "keep\n");
}));

test("metamorph's own trace settings do not stop a write", () => sandbox(async (box) => {
    write(path.join(box.pluginRoot, "config.jsonc"), { trace: { exclude: { agents: "broken" } } });
    await written(box, box.agent("a.md"));
}));

// ---------------------------------------------------------------- the record of a backup

const HEX = "1.2.3-0a1b2c3d";
const short = (s) => sha(s).slice(0, 12);
// Every key writer.js has ever made, for ~/.claude/agents/a.md
const KEYS = {
    "plain (every version)": () => "agents/a.md",
    "another config folder": (box) => `config-${short(box.root)}/agents/a.md`,
    "a project, by hash": (box) => `project-${short(box.project)}/.claude/agents/a.md`,
    "a project, relative (version 1)": () => ".claude/agents/a.md",
    "the full path": (box) => path.join(box.root, "agents", "a.md"),
    "a key another file held": (box) => `file-${short(path.join(box.root, "agents", "a.md"))}/agents/a.md`,
    "held twice over": (box) => { const h = `file-${short(path.join(box.root, "agents", "a.md"))}`; return `${h}/${h}/agents/a.md`; },
};
const NAMES = {
    "version 1": (key) => `${key}.metamorph-bak`,
    "unique": (key) => `${key}.1700000000000-0a1b2c3d.metamorph-bak`,
    "migrated": (key) => `${key}.1700000000000-0a1b2c3d.1700000000001-4e5f6a7b.metamorph-bak`,
};

// The project forms name a file under the project; the rest name one under ~/.claude
function record(box, key, name, over = {}) {
    const isProject = key.startsWith("project-") || key.startsWith(".claude");
    if (isProject) process.env.CLAUDE_PROJECT_DIR = path.dirname(box.root);
    if (key.startsWith("project-")) key = `project-${short(path.dirname(box.root))}/.claude/agents/a.md`;
    const file = box.agent("a.md", "new\n");
    const backup = write(path.join(box.pluginRoot, "backups", name(key)), "original\n");
    const entry = { originalPath: file, backupPath: backup, existed: true, runId: "v1", timestamp: "2026-01-01T00:00:00Z", writtenChecksum: sha("new\n"), ...over };
    write(path.join(box.pluginRoot, "backups", "manifest.json"), { entries: { [key]: entry } });
    return { key, file, backup };
}

for (const [keyName, keyOf] of Object.entries(KEYS)) {
    for (const [bakName, name] of Object.entries(NAMES)) {
        test(`a backup recorded as ${keyName}, ${bakName} name, still restores`, () => sandbox(async (box) => {
            const { key, file } = record(box, keyOf(box), name);
            const res = await rollbackFile(box.pluginRoot, key);
            assert.ok(res.ok, res.error);
            assert.equal(read(file), "original\n");
        }));
    }
}

const MISMATCH = /do not belong together/;
test("a record whose key, file and backup name disagree is refused and its backup kept", () => sandbox(async (box) => {
    const other = box.agent("b.md", "B\n");
    const cases = [
        ["agents/a.md", NAMES.unique, { originalPath: other }],
        [`config-${short("/elsewhere")}/agents/a.md`, NAMES.unique],
        [`file-${short("/elsewhere")}/agents/a.md`, NAMES.unique],
        ["a.md", NAMES.unique],
        [path.join(box.root, "agents", "c.md"), NAMES.unique],
        ["agents/a.md", () => "agents/b.md.metamorph-bak"],
        ["agents/a.md", () => `agents/a.md.${HEX}.other.metamorph-bak`],
    ];
    for (const [key, name, over] of cases) {
        const { backup } = record(box, key, name, over);
        const res = await rollbackFile(box.pluginRoot, key);
        assert.equal(res.ok, false, key);
        assert.match(res.error, MISMATCH, key);
        assert.equal(read(other), "B\n");
        assert.equal(read(backup), "original\n");
    }
}));

test("a new write neither takes over nor prunes a record that does not belong together", () => sandbox(async (box) => {
    const other = box.agent("b.md", "B\n");
    const { backup } = record(box, "agents/a.md", NAMES.unique, { originalPath: other });
    await written(box, other);
    const entries = readManifest(box.pluginRoot).entries;
    assert.equal(entries["agents/a.md"].backupPath, backup);
    assert.equal(read(backup), "original\n");
    assert.equal(Object.keys(entries).length, 2);
}));

// ---------------------------------------------------------------- a linked home

test("under a linked home a version 1 backup restores and agent files can be written", () => sandbox(async (box) => {
    const { key, file } = record(box, "agents/a.md", NAMES["version 1"]);
    const restored = await rollbackFile(box.pluginRoot, key);
    assert.ok(restored.ok, restored.error);
    assert.equal(read(file), "original\n");
    await written(box, file);
    assert.deepEqual(Object.keys(readManifest(box.pluginRoot).entries), ["agents/a.md"]);
    // still refused: a link that leads into another folder
    const outside = write(path.join(box.top, "outside", "c.md"));
    link(path.dirname(outside), path.join(box.root, "agents", "far"));
    await refused(box, path.join(box.root, "agents", "far", "c.md"), /outside/);
}, { linked: true }));

// ---------------------------------------------------------------- rules files, config folders, late changes

test("nothing under a rules folder is written, by any name", () => sandbox(async (box) => {
    for (const rules of [path.join(box.root, "rules"), path.join(box.project, ".claude", "rules", "deep", "er")]) {
        const file = box.agent("style.md");
        const alias = link(file, path.join(rules, "style.md"));
        await refused(box, file, RULE_FILE);
        fs.rmSync(alias);
        await written(box, file);
        fs.rmSync(file);
    }
}));

test("a rules folder too large to search refuses every write", () => sandbox(async (box) => {
    // two links to itself: the paths double at every level
    fs.mkdirSync(path.join(box.root, "rules"));
    fs.symlinkSync(".", path.join(box.root, "rules", "again"));
    fs.symlinkSync(".", path.join(box.root, "rules", "twice"));
    await refused(box, box.agent("a.md"), /can't search all of .*rules/);
}));

test("an old-format key is not accepted under a moved config folder", () => sandbox(async (box) => {
    process.env.CLAUDE_CONFIG_DIR = path.join(box.top, "config");
    const file = write(path.join(box.top, "config", "agents", "a.md"), "new\n");
    const backup = write(path.join(box.pluginRoot, "backups", "agents", "a.md.metamorph-bak"), "original\n");
    const entry = { originalPath: file, backupPath: backup, existed: true, runId: "v1", timestamp: "2026-01-01T00:00:00Z", writtenChecksum: sha("new\n") };
    write(path.join(box.pluginRoot, "backups", "manifest.json"), { entries: { "agents/a.md": entry } });
    const res = await rollbackFile(box.pluginRoot, "agents/a.md");
    assert.match(res.error, MISMATCH);
    assert.equal(read(file), "new\n");
}));

test("a write under ~/.claude also asks its rules when the config folder is elsewhere", () => sandbox(async (box) => {
    const file = box.agent("a.md");
    write(path.join(box.root, "settings.json"), { permissions: { deny: [`Edit(/${file})`] } });
    process.env.CLAUDE_CONFIG_DIR = path.join(box.top, "config");
    const res = await writeWithBackup(file, "changed\n", "r", OPEN, box.pluginRoot, { v1Root: true });
    assert.match(res.error, RULES);
    assert.equal(read(file), "keep\n");
}));

// Runs `change` when the write takes the manifest lock: after the checks made before it
async function whileWaiting(change, run) {
    const open = fs.openSync;
    fs.openSync = (file, ...rest) => {
        if (String(file).endsWith(".manifest.lock")) {
            fs.openSync = open;
            change();
        }
        return open(file, ...rest);
    };
    try {
        return await run();
    }
    finally {
        fs.openSync = open;
    }
}

test("protection and path are checked again inside the lock", () => sandbox(async (box) => {
    for (const change of [
        (file) => link(file, path.join(box.root, "settings.json")),
        (file) => fs.linkSync(file, path.join(box.top, "other-name")),
        (file) => { fs.renameSync(file, `${file}.moved`); fs.symlinkSync(`${file}.moved`, file); },
    ]) {
        const file = box.agent("a.md");
        const res = await whileWaiting(() => change(file), () => writeWithBackup(file, "changed\n", "r", OPEN, box.pluginRoot));
        assert.equal(res.ok, false);
        assert.equal(read(file), "keep\n");
        assert.deepEqual(readManifest(box.pluginRoot).entries, {});
        for (const name of [file, `${file}.moved`, path.join(box.top, "other-name"), path.join(box.root, "settings.json")])
            fs.rmSync(name, { force: true });
    }
}));

test("metamorph's own secret-file names do not stop an edit", () => sandbox(async (box) => {
    const file = write(path.join(box.root, "skills", "secrets", "SKILL.md"), "keep\n");
    await written(box, file);
    write(file);
    write(path.join(box.root, "settings.json"), { permissions: { deny: [`Read(/${file})`] } });
    await refused(box, file, RULES);
}));

test("a backup still restores after the config folder moved and left a link", () => sandbox(async (box) => {
    const file = box.agent("a.md");
    await written(box, file);
    const moved = path.join(box.top, "dotfiles");
    fs.renameSync(box.root, moved);
    fs.symlinkSync(moved, box.root);
    const res = await rollbackFile(box.pluginRoot, file);
    assert.ok(res.ok, res.error);
    assert.equal(read(file), "keep\n");
}));

test("a link out of the Claude folder is refused, and the message says so", () => sandbox(async (box) => {
    const real = write(path.join(box.top, "dotfiles", "a.md"), "keep\n");
    const file = path.join(box.root, "agents", "a.md");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.symlinkSync(real, file);
    const res = await writeWithBackup(file, "changed\n", "r", OPEN, box.pluginRoot);
    assert.match(res.error, /link.*dotfiles/);
    assert.equal(read(real), "keep\n");
}));

// ---------------------------------------------------------------- bytes and late saves

test("another tool's skill folder is outside the allowed roots", () => sandbox(async (box) => {
    for (const host of [".cursor", ".codex"]) {
        const file = write(path.join(box.root, "..", host, "skills", "s", "SKILL.md"));
        await refused(box, file, /outside allowed roots/);
    }
}));

test("non-ASCII, BOM and CRLF bytes are written exactly and the backup is byte-identical", () => sandbox(async (box) => {
    const originals = {
        "utf8.md": "---\nname: a\ndescription: d\n---\ncafé 日本\nbody\n",
        "bom.md": "\uFEFF---\nname: a\ndescription: d\n---\nbody\n",
        "crlf.md": "---\r\nname: a\r\ndescription: d\r\n---\r\nbody\r\nmore\r\n",
    };
    for (const [name, original] of Object.entries(originals)) {
        const file = box.agent(name, original);
        const next = original.replace("body", "BODY");
        const res = await writeWithBackup(file, next, "r", OPEN, box.pluginRoot);
        assert.ok(res.ok, res.error);
        assert.ok(fs.readFileSync(file).equals(Buffer.from(next)), name);
        const entry = readManifest(box.pluginRoot).entries[path.join("agents", name)];
        assert.ok(fs.readFileSync(entry.backupPath).equals(Buffer.from(original)), name);
    }
}));

test("rollback restores a backup holding non-UTF-8 bytes byte for byte", () => sandbox(async (box) => {
    const file = box.agent("a.md");
    const raw = Buffer.from([0x4f, 0xe9, 0xff, 0x0a]);
    fs.writeFileSync(file, raw);
    await written(box, file);
    const res = await rollbackFile(box.pluginRoot, path.join("agents", "a.md"));
    assert.ok(res.ok, res.error);
    assert.ok(fs.readFileSync(file).equals(raw));
}));

test("writeWithBackup with expectedSha writes nothing when the file no longer matches", () => sandbox(async (box) => {
    const file = box.agent("a.md", "changed in between\n");
    const stale = await writeWithBackup(file, "new\n", "r", OPEN, box.pluginRoot, { expectedSha: sha("before\n") });
    assert.equal(stale.ok, false);
    assert.match(stale.error, /changed since it was verified; refusing to write .+/);
    assert.equal(read(file), "changed in between\n");
    const res = await writeWithBackup(file, "new\n", "r", OPEN, box.pluginRoot, { expectedSha: sha("changed in between\n") });
    assert.ok(res.ok, res.error);
}));

test("a save just before the file is replaced is refused and reported", () => sandbox(async (box) => {
    const file = box.agent("a.md", "old\n");
    // fsync of the temp file is the last step before the rename over the target
    const code = `const fs = require("fs");
        const file = ${JSON.stringify(file)};
        const fsync = fs.fsyncSync;
        fs.fsyncSync = (fd) => {
            fsync(fd);
            if (fs.readdirSync(require("path").dirname(file)).some((f) => f.endsWith(".tmp"))) fs.writeFileSync(file, "late edit\\n");
        };
        const { writeWithBackup } = require(${JSON.stringify(require.resolve("../dist/rollback/writer.js"))});
        const { mergeWithDefaults } = require(${JSON.stringify(require.resolve("../dist/config.js"))});
        writeWithBackup(file, "new\\n", "r", mergeWithDefaults({ write: { allow: [] } }), ${JSON.stringify(box.pluginRoot)})
            .then((res) => console.log(JSON.stringify(res)));`;
    const run = spawnSync(process.execPath, ["-e", code], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const res = JSON.parse(run.stdout);
    assert.equal(res.ok, false, run.stdout);
    assert.match(res.error, /nothing was written/);
    assert.equal(read(file), "late edit\n");
}));

test("only agent .md files and skill SKILL.md files are written, whatever the allow list says", () => sandbox(async (box) => {
    for (const name of ["agents/notes.txt", "skills/script/run.sh"]) {
        await refused(box, write(path.join(box.root, name)), /only edits agent and skill files/);
    }
}));
