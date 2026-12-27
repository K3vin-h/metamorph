"use strict";
// What a path can mean when links and ".." are in it, sources that are lost, and many of everything.
// C1 to C7 are the findings of the second review, K1 and K2 the two limits that were known before it.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const { configRoot, saveLiveRules } = require("../dist/trace/limits.js");
const { linkReader } = require("../dist/trace/rules.js");
const { ID, ask, deny, live, world } = require("./_limitsWorld.js");

const LOG = "home/.claude/projects/p/s.jsonl";
const NOTES = deny("Read(notes/**)");
const exclude = (w, ...projects) => w.write("data/config.jsonc", { trace: { exclude: { projects } } });
const isExcluded = (w, folder) => w.load().excludesSession({ id: ID, folder });
const link = (w, to, from) => fs.symlinkSync(w.at(to), w.at(from));

// ---- C1: ask is not a yes

test("C1: a file whose edits need a question may not be edited", () => world((w) => {
    const file = w.at("repo/a.md");
    for (const rule of [`Edit(/${file})`, "Edit(a.md)", "Write(./a.md)", "Edit", "MultiEdit(a.md)"]) {
        w.write("home/.claude/settings.json", ask(rule));
        assert.equal(w.load().mayEdit(file), false, rule);
        assert.equal(w.load().withholds(file), false, `${rule} does not hide`);
    }
    w.write("home/.claude/settings.json", ask("Edit(a.md)"));
    assert.equal(w.load().mayEdit(w.at("repo/b.md")), true);
    w.write("home/.claude/settings.json", {});
    assert.equal(w.load({ live: live(["ask", "Edit(a.md)"]) }).mayEdit(file), false, "also from the live rules");
}));

// ---- C2: ".." after a link

test("C2: an excluded project is found behind a link and ..", () => world((w) => {
    fs.mkdirSync(w.at("outside/sub"), { recursive: true });
    fs.mkdirSync(w.at("outside/private"));
    link(w, "outside/sub", "repo/link");
    exclude(w, `${w.at("repo")}/link/../private`);
    assert.equal(isExcluded(w, w.at("outside/private")), true, "where the system goes");
    assert.equal(isExcluded(w, w.at("repo/private")), true, "where a tool that tidies the path goes");
    assert.equal(isExcluded(w, w.at("outside/sub")), false);
}));

test("C2: a session folder with a link and .. is checked in both places", () => world((w) => {
    fs.mkdirSync(w.at("outside/sub"), { recursive: true });
    fs.mkdirSync(w.at("outside/app"));
    fs.mkdirSync(w.at("repo/app"));
    link(w, "outside/sub", "repo/link");
    const folder = `${w.at("repo")}/link/../app`;
    exclude(w, w.at("outside/app"));
    assert.equal(isExcluded(w, folder), true);
    w.write("outside/app/.claude/settings.json", NOTES);
    assert.equal(w.load({ folders: [folder] }).withholds(w.at("outside/app/notes/a")), true, "its settings count too");
}));

test("C2: a folder that is a link into a worktree is excluded with the worktree's project", () => world((w) => {
    w.write("tree/.git", `gitdir: ${w.at("repo")}/.git/worktrees/tree\n`);
    fs.mkdirSync(w.at("tree/pkg"));
    link(w, "tree/pkg", "home/pkg");
    exclude(w, w.at("repo"));
    assert.equal(isExcluded(w, w.at("home/pkg")), true);
}));

test("C2: a worktree opened through a link finds the main checkout its .git file names", () => world((w) => {
    fs.mkdirSync(w.at("disk/repo/.git/HEAD"), { recursive: true });
    w.write("disk/tree/.git", "gitdir: ../repo/.git/worktrees/tree\n");
    link(w, "disk/tree", "home/tree");
    w.write("disk/repo/.claude/settings.local.json", NOTES);
    const limits = w.load({ folders: [w.at("home/tree")] });
    assert.equal(limits.contents, true);
    assert.equal(limits.withholds(w.at("home/tree/notes/a")), true);
}));

test("C2: extra folders and rules that go up from a link", () => world((w) => {
    fs.mkdirSync(w.at("disk/app/.git/HEAD"), { recursive: true });
    fs.mkdirSync(w.at("disk/extra"));
    link(w, "disk/app", "home/app");
    const load = () => w.load({ folders: [w.at("home/app")] });
    w.write("home/.claude/settings.json", { permissions: { deny: ["Read(notes/**)"], additionalDirectories: ["../extra"] } });
    assert.equal(load().withholds(w.at("disk/extra/notes/a")), true);
    assert.equal(load().withholds(w.at("home/extra/notes/a")), true);
    fs.renameSync(w.at("home/.claude"), w.at("disk/dot"));
    link(w, "disk/dot", "home/.claude");
    w.write("disk/dot/settings.json", deny("Read(/../shared/**)"));
    assert.equal(load().withholds(w.at("disk/shared/a")), true, "/ is ~/.claude here, which is a link");
    assert.equal(load().withholds(w.at("home/shared/a")), true);
}));

test("C2: a path that is tidied first can lead through another link, and .. leaves a gone folder", () => world((w) => {
    fs.mkdirSync(w.at("outside/sub"), { recursive: true });
    w.write("vault/key.txt", "x");
    link(w, "outside/sub", "repo/link");
    link(w, "vault", "repo/alias");
    w.write("home/.claude/settings.json", deny(`Read(/${w.at("vault")}/**)`));
    assert.equal(w.load().withholds("link/../alias/key.txt"), true);
    assert.equal(w.load().withholds("link/../src/key.txt"), false);
    assert.equal(linkReader()(`${w.at("repo")}/gone/x/../../alias/a`), w.at("vault/a"));
}));

test("C2: metamorph's own list and the built-in secret files count behind a link too", () => world((w) => {
    // Not "private": on macOS every temp folder lies below one of that name.
    w.write("vault/closed/a.txt", "x");
    w.write("vault/sub/prod.env", "x");
    link(w, "vault/sub", "repo/link");
    link(w, "vault/sub/prod.env", "repo/values.txt");
    w.write("data/config.jsonc", { read: { denyGlobs: ["**/closed/**", "**/*.env"] } });
    const limits = w.load();
    assert.equal(limits.withholds("link/../closed/a.txt"), true);
    assert.equal(limits.withholds(`${w.at("repo")}/link/../closed/a.txt`), true);
    assert.equal(limits.withholds(w.at("repo/values.txt")), true);
    assert.equal(limits.withholds(w.at("repo/link/b.txt")), false);
}));

// ---- C3: a link that leads nowhere is a lost source

test("C3: organization settings behind a link that leads nowhere are lost, not absent", () => {
    for (const [target, from] of [["nowhere", "managed/managed-settings.d"], ["nowhere", "managed"]]) {
        world((w) => {
            fs.rmSync(w.at(from), { recursive: true, force: true });
            link(w, target, from);
            const limits = w.load();
            assert.equal(limits.contents, false, from);
            assert.equal(limits.mayOpenLog(w.at(LOG)), false, from);
            assert.equal(limits.evidence, false, from);
        });
    }
    world((w) => {
        w.write("managed/managed-settings.d", "a file in its place");
        assert.equal(w.load().contents, false);
    });
    world((w) => {
        link(w, "nowhere", "alias");
        assert.equal(w.load({ managedDir: w.at("alias/ClaudeCode") }).mayOpenLog(w.at(LOG)), false, "a link further up");
        assert.equal(w.load({ profileDirs: [w.at("alias")] }).contents, false, "the profiles' folder");
        assert.equal(w.load({ root: w.at("alias/claude") }).mayOpenLog(w.at(LOG)), false, "the user's own folder");
        assert.equal(w.load({ managedDir: w.at("gone/ClaudeCode"), profileDirs: [w.at("gone")] }).contents, true, "no link: just absent");
    });
});

test("C3: a data folder behind a link that leads nowhere stops the trace: its exclusions are lost", () => world((w) => {
    link(w, "nowhere", "disk");
    assert.throws(() => w.load({ dataRoot: w.at("disk/metamorph") }), /config/);
    assert.throws(() => w.load({ dataRoot: w.at("disk") }), /config/);
    assert.equal(w.load({ dataRoot: w.at("new/metamorph") }).contents, true, "one that was never made is fine");
}));

// ---- C5: extra folders of the live rules

test("C5: a relative extra folder of the live rules starts at the session's folder", () => world((w) => {
    fs.mkdirSync(w.at("extra"));
    const given = (dir) => ({ ...live(["deny", "Read(notes/**)"]), directories: [{ path: dir }] });
    for (const dir of ["../extra", w.at("extra"), "~/../extra"]) {
        assert.equal(w.load({ live: given(dir) }).withholds(w.at("extra/notes/a.md")), true, dir);
        assert.equal(w.load({ live: given(dir) }).withholds(w.at("extra/a.md")), false, dir);
    }
    saveLiveRules(w.at("data"), ID, given("../extra"));
    assert.equal(w.load().withholds(w.at("extra/notes/a.md")), true, "also when saved");
}));

test("C5: an extra folder in another user's home can't be found, so the source can't be used", () => world((w) => {
    assert.equal(w.load({ live: { rules: [], directories: [{ path: "~bob/x" }] } }).contents, false);
    assert.throws(() => saveLiveRules(w.at("data"), ID, { rules: [], directories: [{ path: "~bob/x" }] }), /could not be saved/);
    w.write("repo/.claude/settings.json", { permissions: { additionalDirectories: ["~bob/x"] } });
    assert.equal(w.load().contents, false);
}));

// ---- C7: many of everything. Processor time, so that a busy machine does not matter.

const quick = (what, run) => {
    const started = process.cpuUsage();
    const result = run();
    const { user, system } = process.cpuUsage(started);
    assert.ok((user + system) / 1000 < 1000, `${what} took ${(user + system) / 1000} ms`);
    return result;
};

test("C7: 16,000 live rules, each from its own source, are quick", () => world((w) => {
    const rules = (rule) => Array.from({ length: 16000 }, (_, i) => ["deny", rule, `source${i}`]);
    const limits = quick("Bash", () => w.load({ live: live(...rules("Bash"), ["deny", "Read(notes/**)", "source7"]) }));
    assert.equal(limits.withholds(w.at("repo/notes/a")), true);
    assert.equal(limits.withholds(w.at("repo/a")), false);
    const many = quick("Read", () => w.load({ live: live(...rules("Read(/notes/**)")) }));
    assert.equal(w.load({ live: live(...rules("Read(x)").slice(0, 500)) }).contents, true);
    assert.equal(w.load({ live: live(...rules("Read(x)").slice(0, 501)) }).contents, false, "too many sources to follow");
    quick("a path", () => many.withholds("a/b"));
}));

test("C7: thousands of extra folders are too many to follow, and hide", () => world((w) => {
    const load = (count, rules = 1900) => {
        w.write("repo/.claude/settings.json", { permissions: { deny: Array.from({ length: rules }, (_, i) => `Read(../a${i})`),
            additionalDirectories: Array.from({ length: count }, (_, i) => `/d${i}`) } });
        return quick("load", () => w.load());
    };
    const limits = load(8000);
    assert.equal(limits.contents, false);
    assert.equal(quick("a relative path", () => limits.withholds("a/b")), true);
    assert.equal(load(400).contents, false, "fewer folders with as many rules");
    assert.equal(load(501, 1).contents, false);
    assert.match(load(501, 1).notices[0], /more extra folders and rules than metamorph can follow/);
    assert.equal(load(501, 1).mayOpenLog(w.at(LOG)), false);
    assert.equal(load(20, 400).contents, true);
    assert.equal(load(1, 1900).contents, true);
    assert.equal(load(1, 1900).withholds("/x/a.js"), false);
}));

// ---- K1: a rule and a link in the session's folder

test("K1: a rule that names a link covers the file by its real name too", () => {
    for (const rule of ["private/**", "private", "./private/**", "private/k*", "Private/key.txt", "pri*/**", "pri*/key.txt", "/pri*/**", "**/private/**", "[p]rivate"]) {
        world((w) => {
            w.write("outside/vault/key.txt", "x");
            link(w, "outside/vault", "repo/private");
            w.write("repo/.claude/settings.json", deny(`Read(${rule})`));
            const limits = w.load();
            assert.equal(limits.withholds(w.at("repo/private/key.txt")), true, rule);
            assert.equal(limits.withholds(w.at("outside/vault/key.txt")), true, `${rule} by its real name`);
            assert.equal(limits.withholds("../outside/vault/key.txt"), true, rule);
            assert.equal(limits.withholds(w.at("outside/other/key.txt")), false, rule);
            assert.equal(limits.withholds(w.at("outside/vaults/key.txt")), false, rule);
        });
    }
});

test("K1: a link deeper in the folder is found by the start of the rule, and one to a file counts", () => world((w) => {
    w.write("outside/prod.txt", "x");
    fs.mkdirSync(w.at("repo/a/b"), { recursive: true });
    link(w, "outside", "repo/a/b/c");
    link(w, "outside/prod.txt", "repo/.env");
    w.write("home/.claude/settings.json", deny("Read(a/b/c/x/*.csv)"));
    assert.equal(w.load().withholds(w.at("outside/x/a.csv")), true);
    assert.equal(w.load().withholds(w.at("outside/x/a.txt")), false);
    w.write("home/.claude/settings.json", deny("Read(.env)"));
    assert.equal(w.load().withholds(w.at("outside/prod.txt")), true);
    w.write("home/.claude/settings.json", ask("Edit(.env)"));
    assert.equal(w.load().mayEdit(w.at("outside/prod.txt")), false, "edits too");
}));

test("K1: links a rule does not name change nothing", () => world((w) => {
    fs.mkdirSync(w.at("shared/lib"), { recursive: true });
    link(w, "shared", "repo/shared");
    link(w, "repo", "repo/self");
    link(w, "nowhere", "repo/broken");
    fs.symlinkSync("/", w.at("repo/top"));
    w.write("repo/.claude/settings.json", deny("Read(./.env)", "Read(secrets/**)", "Read(*.pem)", "Read(!public.pem)"));
    const limits = w.load();
    for (const file of ["shared/lib/a.js", "repo/shared/lib/a.js", "repo/src/a.js", "home/a.md"])
        assert.equal(limits.withholds(w.at(file)), false, file);
    assert.equal(limits.mayOpenLog(w.at(LOG)), true);
    assert.equal(limits.contents, true);
}));

test("K1: a folder with thousands of links is quick", () => world((w) => {
    fs.mkdirSync(w.at("repo/many"));
    for (let i = 0; i < 3000; i++)
        fs.symlinkSync("/", w.at(`repo/many/l${i}`));
    fs.mkdirSync(w.at("more"));
    for (let i = 0; i < 900; i++)
        fs.symlinkSync("/", w.at(`more/l${i}`));
    w.write("repo/.claude/settings.json", deny("Read(secrets/**)", "Read(*.pem)"));
    let looks = 0;
    const { opendirSync } = fs;
    fs.opendirSync = (dir) => {
        const opened = opendirSync(dir);
        return { readSync: () => (looks += 1, opened.readSync()), closeSync: () => opened.closeSync() };
    };
    let limits;
    try {
        limits = quick("load", () => w.load({ folders: [w.at("repo/many"), w.at("more")] }));
    }
    finally {
        fs.opendirSync = opendirSync;
    }
    assert.ok(looks > 900 && looks < 1100, `looked at ${looks} entries in both folders`);
    quick("a path", () => limits.withholds(w.at("repo/src/a.js")));
    assert.equal(quick("a long path", () => limits.withholds("/x/" + "a/".repeat(2000) + "secrets/a")), true);
    assert.equal(limits.withholds(w.at("repo/src/a.js")), false);
    w.write("repo/.claude/settings.json", deny(...Array.from({ length: 1600 }, (_, i) => `Read(//q${i}/**)`)));
    assert.equal(w.load({ folders: [w.at("repo/many")] }).withholds(w.at("repo/src/a.js")), true, "with 1,600 rules it is too much to compare");
}));

// ---- K2: a session whose folder is gone, while a project is excluded

test("K2: an empty .git folder is no repo, and nothing is tied to one that can't be read", () => world((w) => {
    // As in the next test: the walk up stops inside the fixture
    fs.mkdirSync(w.at(".git/HEAD"), { recursive: true });
    w.load = ((load) => (more) => load({ home: w.at(), ...more }))(w.load);
    w.write("repo/.claude/settings.json", { permissions: { deny: ["Read(notes/**)"] } });
    fs.mkdirSync(w.at("repo/src/.git"));
    assert.equal(w.load({ folders: [w.at("repo/src")] }).withholds(w.at("repo/src/notes/a")), true, "the walk goes past it");
    exclude(w, w.at("other"));
    fs.mkdirSync(w.at("stray/.git"), { recursive: true });
    assert.equal(isExcluded(w, w.at("stray/gone")), true);
    fs.mkdirSync(w.at("stray/.git/HEAD"));
    assert.equal(isExcluded(w, w.at("stray/gone")), false);
    if (process.getuid?.() !== 0) {
        fs.chmodSync(w.at("stray/.git"), 0);
        const hidden = isExcluded(w, w.at("stray/gone"));
        fs.chmodSync(w.at("stray/.git"), 0o700);
        assert.equal(hidden, true);
        fs.chmodSync(w.at("repo/.git"), 0);
        const limits = w.load({ folders: [w.at("repo/src")] });
        const isShut = limits.withholds(w.at("repo/src/notes/a"));
        fs.chmodSync(w.at("repo/.git"), 0o700);
        assert.equal(isShut, true, "a repo that can't be read hides contents");
        assert.equal(limits.contents, false);
    }
}));

test("K2: a session whose folder is gone counts as excluded, unless a repo still says what it was part of", () => world((w) => {
    // The fixture's top is a home that is a repo: that says nothing, and the walk up stops there
    fs.mkdirSync(w.at(".git/HEAD"), { recursive: true });
    w.load = ((load) => (more) => load({ home: w.at(), ...more }))(w.load);
    w.write("tree/.git", `gitdir: ${w.at("repo")}/.git/worktrees/tree\n`);
    assert.equal(isExcluded(w, w.at("gone")), false, "nothing is excluded yet");
    exclude(w, w.at("other"));
    assert.equal(isExcluded(w, w.at("gone")), true, "it could be a worktree of that project");
    assert.equal(isExcluded(w, w.at("lost/.claude/worktrees/fix")), true, "its main checkout is gone too");
    for (const known of ["repo", "repo/src", "home", "tree", "repo/.claude/worktrees/fix", "repo/.claude/worktrees/fix/lost", "repo/src/deleted", "tree/deleted"])
        assert.equal(isExcluded(w, w.at(known)), false, known);
    exclude(w, w.at("repo"));
    for (const own of ["repo/deleted", "repo/.claude/worktrees/fix", "tree/deleted"])
        assert.equal(isExcluded(w, w.at(own)), true, own);
    assert.equal(w.load({ folders: [w.at("gone")] }).mayOpenLog(w.at(LOG)), true, "the logs themselves stay open");
}));

test("K2: a home folder that is a repo itself says nothing about a gone folder in it", () => world((w) => {
    fs.mkdirSync(w.at("home/.git/HEAD"), { recursive: true });
    exclude(w, w.at("other"));
    assert.equal(isExcluded(w, w.at("home/trees/fix")), true);
    assert.equal(isExcluded(w, w.at("home/notes")), true);
    assert.equal(isExcluded(w, w.at("home")), false);
    fs.mkdirSync(w.at("home/notes"));
    assert.equal(isExcluded(w, w.at("home/notes")), false);
}));

// ---- the notice names the kind of file

test("a settings file that can't be used is named by its kind, and closes the logs", () => {
    for (const [file, says] of [["home/.claude/settings.json", /^Your user settings file could not be used/],
        ["repo/.claude/settings.json", /^This project's settings file could not be used/],
        ["repo/.claude/settings.local.json", /^This project's local settings file could not be used/],
        ["managed/managed-settings.json", /^Your organization's settings could not be read/],
        ["home/.claude/remote-settings.json", /^Your organization's settings could not be read/]]) {
        world((w) => {
            w.write(file, "{");
            const limits = w.load();
            assert.match(limits.notices[0], says);
            assert.match(limits.notices[0], /so logs are hidden and your agent and skill names are not shown/);
            assert.doesNotMatch(limits.notices.join(" "), /mm-limits|\//, "no path");
            assert.equal(limits.mayOpenLog(w.at(LOG)), false, file);
            assert.equal(limits.contents, false, file);
        });
    }
});

test("CLAUDE_CONFIG_DIR is tidied the way Claude Code does it", () =>
    assert.equal(configRoot({ CLAUDE_CONFIG_DIR: "/srv/a/../claude" }, "/home/k"), "/srv/claude"));
