"use strict";
// Which settings files count for a session, what happens when one can't be used, and what stays readable.
// Names start with the review finding they cover.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { loadLimits, saveLiveRules } = require("../dist/trace/limits.js");
const { ID, deny, live, world } = require("./_limitsWorld.js");

const LOG = "home/.claude/projects/p/s.jsonl";
const NOTES = deny("Read(notes/**)");
const git = (...args) => execFileSync("git", ["-c", "protocol.file.allow=always", "-c", "user.name=a", "-c", "user.email=a@example.com",
    "-c", "init.defaultBranch=main", ...args], { stdio: "pipe" });
const repo = (dir, ...more) => {
    git("init", "-q", ...more, dir);
    git("-C", dir, "commit", "-q", "--allow-empty", "-m", "x");
};
const isRoot = process.getuid?.() === 0;

// ---- a source that is lost

test("H2: a part that can't be read does not drop the rules that can", { skip: isRoot }, () => world((w) => {
    w.write("managed/managed-settings.json", deny("Read"));
    fs.mkdirSync(w.at("managed/managed-settings.d"), { mode: 0 });
    const limits = w.load();
    fs.chmodSync(w.at("managed/managed-settings.d"), 0o700); // so that it can be removed
    assert.equal(limits.mayOpenLog(w.at(LOG)), false);
    assert.equal(limits.contents, false);
    assert.equal(limits.evidence, false);
    assert.match(limits.notices[0], /organization's settings could not be read, so logs are hidden and your agent and skill names are not shown/);
}));

test("H2: an unreadable .git in one folder keeps the rules of the others", { skip: isRoot }, () => world((w) => {
    w.write("repo/.claude/settings.json", deny("Read"));
    w.write("other/.git", "x");
    fs.chmodSync(w.at("other/.git"), 0);
    assert.equal(w.load({ folders: [w.at("repo"), w.at("other")] }).mayOpenLog(w.at(LOG)), false);
    w.write("other/.claude/settings.json", deny("Read"));
    const alone = w.load({ folders: [w.at("other")] });
    assert.equal(alone.mayOpenLog(w.at(LOG)), false, "and its own rules too");
    assert.equal(alone.contents, false);
}));

test("H6: a gone subfolder leaves the worktree it was in, and its rules", () => world((w) => {
    const tree = "repo/.claude/worktrees/fix";
    w.write(`${tree}/.git`, `gitdir: ${w.at("repo")}/.git/worktrees/fix\n`);
    w.write(`${tree}/.claude/settings.json`, NOTES);
    const load = () => w.load({ folders: [w.at(tree, "pkg")] });
    assert.equal(load().withholds(w.at(tree, "notes/a.md")), true);
    assert.equal(load().contents, false, "the subfolder's own settings are lost");
    fs.mkdirSync(w.at("repo/pkg"));
    assert.equal(load().contents, true, "the main checkout still has the subfolder");
    assert.equal(load().withholds(w.at(tree, "notes/a.md")), true);
}));

test("H6: for a gone worktree, the same subfolder of the main checkout counts", () => world((w) => {
    w.write("repo/pkg/.claude/settings.json", NOTES);
    const folder = w.at("repo/.claude/worktrees/fix/pkg");
    const limits = w.load({ folders: [folder] });
    assert.equal(limits.contents, true);
    assert.equal(limits.withholds(path.join(folder, "notes/a.md")), true);
    assert.equal(w.load({ folders: [w.at("repo/.claude/worktrees/fix/lost")] }).contents, false);
}));

test("H7: when the first folder is unknown the second does not take its place", () => world((w) => {
    for (const first of [undefined, null, "", "repo", 7, "/" + "a".repeat(5000)])
        assert.equal(w.load({ folders: [first, w.at("repo")] }).contents, false, String(first).slice(0, 9));
    assert.equal(w.load({ folders: [w.at("repo"), undefined] }).contents, true);
}));

test("M3: a worktree of a submodule finds its main checkout", () => world((w) => {
    repo(w.at("part"));
    repo(w.at("super"));
    git("-C", w.at("super"), "submodule", "add", "-q", w.at("part"), "sub");
    git("-C", w.at("super/sub"), "worktree", "add", "-q", w.at("tree"));
    assert.equal(w.load({ folders: [w.at("tree")] }).contents, true);
    w.write("super/sub/.claude/settings.local.json", NOTES);
    assert.equal(w.load({ folders: [w.at("tree")] }).withholds(w.at("tree/notes/a.md")), true);
}));

test("M3: a worktree whose main checkout can't be found hides contents and says why, and keeps the logs open", () => world((w) => {
    repo(w.at("m"), "--separate-git-dir", w.at("store"));
    git("-C", w.at("m"), "worktree", "add", "-q", w.at("tree"));
    const limits = w.load({ folders: [w.at("tree")] });
    assert.equal(limits.contents, false);
    assert.match(limits.notices[0], /main checkout can't be found/);
    assert.equal(limits.mayOpenLog(w.at(LOG)), true, "only contents are withheld");
    assert.equal(w.load({ folders: [w.at("m")] }).contents, true, "the main checkout itself is fine");
    w.write("moved/.git", `gitdir: ${w.at("nowhere")}/.git/worktrees/moved\n`);
    assert.equal(w.load({ folders: [w.at("moved")] }).contents, false, "a main checkout that moved away");
    w.write("a/.git", `gitdir: ${w.at("b")}/.git/worktrees/a\n`);
    w.write("b/.git", `gitdir: ${w.at("a")}/.git/worktrees/b\n`);
    assert.equal(w.load({ folders: [w.at("a")] }).contents, false, "two that point at each other");
}));

test("a project's .git can't make metamorph open a file outside git folders", (t) => world((w) => {
    const login = w.at("home/.aws/config");
    w.write("home/.aws/config", "[core]\nworktree = /made-up\n");
    const [open, read] = ["openSync", "readFileSync"].map((name) => t.mock.method(fs, name));
    const leadsTo = (file) => fs.existsSync(file) ? fs.realpathSync(file) : null;
    // What was opened, not what was refused.
    const opened = () => [open, read].flatMap(({ mock }) => mock.calls.filter((c) => !c.error).map((c) => c.arguments[0]))
        .filter((file) => typeof file === "string" && leadsTo(file) === leadsTo(login));
    const steer = {
        "a gitdir in its folder": (dir) => w.write(`${dir}/.git`, `gitdir: ${w.at("home/.aws/worktrees/x")}\n`),
        "a .git that is a link to it": (dir) => fs.symlinkSync(login, w.at(dir, ".git")),
        "a git folder whose config is a link to it": (dir) => {
            w.write("store/HEAD", "ref: refs/heads/main\n");
            fs.symlinkSync(login, w.at("store/config"));
            w.write(`${dir}/.git`, `gitdir: ${w.at("store/worktrees/x")}\n`);
        },
    };
    for (const [i, [what, plant]] of Object.entries(steer).entries()) {
        fs.mkdirSync(w.at(`p${i}`));
        plant(`p${i}`);
        const limits = w.load({ folders: [w.at(`p${i}`)] });
        assert.deepEqual(opened(), [], what);
        assert.equal(limits.contents, false, what);
        assert.match(limits.notices[0], /main checkout can't be found/, what);
    }
}));

test("M4: a session in a subfolder of a worktree follows that subfolder in the main checkout", () => world((w) => {
    w.write("repo/pkg/.claude/settings.local.json", NOTES);
    w.write("tree/.git", "gitdir: ../repo/.git/worktrees/tree\r\n");
    fs.mkdirSync(w.at("tree/pkg"));
    assert.equal(w.load({ folders: [w.at("tree/pkg")] }).withholds(w.at("tree/pkg/notes/a.md")), true);
}));

test("M5: a project opened through a link follows the repo it leads to", () => world((w) => {
    w.write("repo/.claude/settings.json", NOTES);
    fs.symlinkSync(w.at("repo/src"), w.at("home/src"));
    const limits = w.load({ folders: [w.at("home/src")] });
    assert.equal(limits.withholds(w.at("home/src/notes/a")), true);
    assert.equal(limits.withholds(w.at("home/src/a.js")), false);
}));

test("L4: a file called .claude means there are no settings", () => world((w) => {
    w.write("repo/.claude", "x");
    assert.equal(w.load().contents, true);
}));

test("a .claude link that leads nowhere is a lost settings folder", () => world((w) => {
    fs.symlinkSync(w.at("nowhere"), w.at("repo/.claude"));
    assert.equal(w.load().contents, false);
}));

test("L5: a named pipe, a device or a folder in place of a settings file is refused without waiting", () => world((w) => {
    fs.mkdirSync(w.at("repo/.claude"));
    execFileSync("mkfifo", [w.at("repo/.claude/settings.local.json")]);
    assert.equal(w.load().contents, false);
    fs.rmSync(w.at("repo/.claude/settings.local.json"));
    fs.symlinkSync("/dev/zero", w.at("repo/.claude/settings.local.json"));
    assert.equal(w.load().contents, false);
    fs.rmSync(w.at("repo/.claude/settings.local.json"));
    fs.mkdirSync(w.at("repo/.claude/settings.json"));
    assert.equal(w.load().contents, false);
}));

test("L6: the pane and run records stay off when a settings file can't be used", () => {
    for (const value of ["{", { disableAllHooks: true, permissions: null }]) {
        world((w) => {
            w.write("home/.claude/settings.json", value);
            assert.equal(w.load().evidence, false);
            assert.ok(w.load().notices.some((n) => /pane and run records stay off/.test(n)));
        });
    }
});

test("L7: a CLAUDE_CONFIG_DIR that is not a full path hides contents and says so", () => world((w) => {
    const load = (value) => w.load({ root: undefined, env: { CLAUDE_CONFIG_DIR: value } });
    assert.equal(load("claude").contents, false);
    assert.match(load("claude").notices[0], /CLAUDE_CONFIG_DIR is not a full path/);
    assert.equal(load("claude").mayOpenLog(w.at(LOG)), false, "the settings may deny the logs");
    for (const value of [undefined, "", w.at("home/.claude")])
        assert.equal(load(value).contents, true, String(value));
}));

test("L8: relative rules reach the extra folders named in settings", () => world((w) => {
    fs.mkdirSync(w.at("extra"));
    for (const named of [w.at("extra"), "../extra", "~/../extra"]) {
        w.write("repo/.claude/settings.json", { permissions: { deny: ["Read(*.key2)"], additionalDirectories: [named] } });
        assert.equal(w.load().withholds(w.at("extra/a.key2")), true, named);
        assert.equal(w.load().withholds(w.at("extra/a.txt")), false, named);
    }
    w.write("repo/.claude/settings.json", { permissions: { additionalDirectories: "x" } });
    assert.equal(w.load().contents, false);
}));

test("L12: a byte order mark is fine, an empty file is not", () => world((w) => {
    w.write("home/.claude/settings.json", "\ufeff" + JSON.stringify(NOTES));
    assert.equal(w.load().contents, true);
    assert.equal(w.load().withholds(w.at("repo/notes/a")), true);
    w.write("home/.claude/settings.json", "");
    assert.equal(w.load().contents, false);
}));

// ---- the logs

test("decision 1: missing live rules, or a gone folder, hide contents only", () => world((w) => {
    for (const more of [{ isCurrent: true }, { live: null }, { folders: [w.at("gone")], live: live() },
        { folders: [w.at("gone")] }, { folders: [] }, { folders: [w.at("gone")], live: null }]) {
        assert.equal(w.load(more).contents, false);
        assert.equal(w.load(more).mayOpenLog(w.at(LOG)), true);
    }
}));

test("M9: when a rule closes the logs a notice says so", () => {
    for (const rule of ["Read", "Read(~/.claude/projects/**)", "Read(//**/*.jsonl)"]) {
        world((w) => {
            assert.ok(!w.load().notices.some((n) => /covers Claude Code's logs/.test(n)));
            w.write("home/.claude/settings.json", deny(rule));
            assert.ok(w.load().notices.some((n) => /covers Claude Code's logs/.test(n)), rule);
        });
    }
});

// ---- exclusions and saved rules

test("H8: a project that is not a full folder path is refused", () => {
    for (const bad of ["repo", "./repo", "../repo", "~bob/x", "/srv/*"]) {
        world((w) => {
            w.write("data/config.jsonc", { trace: { exclude: { projects: [bad] } } });
            assert.throws(() => w.load(), /trace\.exclude\.projects must be .*full folder paths/, bad);
        });
    }
    world((w) => {
        w.write("data/config.jsonc", { trace: { exclude: { projects: [` ${w.at("repo")}/ `] } } });
        assert.equal(w.load().excludesSession({ id: ID, folder: w.at("repo/src") }), true);
        assert.equal(w.load().excludesSession({ id: ID, folder: w.at("home") }), false);
    });
});

test("M7: a worktree elsewhere is excluded with its project", () => world((w) => {
    w.write("tree/.git", `gitdir: ${w.at("repo")}/.git/worktrees/tree\n`);
    w.write("lost/.git", `gitdir: ${w.at("nowhere")}/.git/worktrees/lost\n`);
    fs.mkdirSync(w.at("second/.git/HEAD"), { recursive: true });
    w.write("data/config.jsonc", { trace: { exclude: { projects: [w.at("repo")] } } });
    const { excludesSession } = w.load();
    assert.equal(excludesSession({ id: ID, folder: w.at("tree") }), true);
    assert.equal(excludesSession({ id: ID, folder: w.at("lost") }), true, "it could be a worktree of that project");
    assert.equal(excludesSession({ id: ID, folder: w.at("second") }), false);
}));

test("L10: misspelled settings are refused; agent- and spaces in names are read; an unknown session is excluded", () => {
    for (const trace of [{ excludes: {} }, { exclude: { agent: ["x"] } }]) {
        world((w) => {
            w.write("data/config.jsonc", { trace });
            assert.throws(() => w.load(), /trace\.exclude in .* can't be used/);
        });
    }
    world((w) => {
        w.write("data/config.jsonc", { trace: { exclude: { agents: ["agent-a77", "Explore"], sessions: [ID] } } });
        const { excludesAgent, excludesSession } = w.load();
        assert.equal(excludesAgent({ id: "a77", type: "Plan" }), true);
        assert.equal(excludesAgent({ id: "a1", type: "Explore " }), true);
        assert.equal(excludesAgent({ id: "a1", type: "Plan" }), false);
        assert.equal(excludesSession({ folder: w.at("repo") }), true);
        assert.equal(excludesSession({ id: "ffffffff-1", folder: w.at("repo") }), false);
    });
});

test("L11: only file rules are saved, and the ID may come in either case", () => world((w) => {
    saveLiveRules(w.at("data"), ID.toUpperCase(), live(["deny", "Bash(curl -H 'X-Auth: hunter2' *)"], ["deny", "Read(notes/**)"], ["ask", "Read(limit:3)"]));
    const file = w.at("data/data/limits", `${ID.toLowerCase()}.json`);
    assert.doesNotMatch(fs.readFileSync(file, "utf8"), /hunter2|Bash/);
    assert.equal(w.load().withholds(w.at("repo/notes/a")), true);
    assert.equal(w.load().contents, false, "an unclear rule is saved, not lost");
    assert.throws(() => saveLiveRules(w.at("data"), 12345678, live()), /could not be saved/);
}));

// ---- the common setups stay readable

const BASH = ["Bash", "Bash(*)", "Bash(rm *)", "Bash(curl:*)", "Bash(npm run test:*)", "Bash(git commit -m \"a (b)\")", "WebFetch(domain:example.com)",
    "mcp__github", "mcp__github__*", "Agent(Explore)", "Skill(x)", `Bash(${"echo ".repeat(2000)})`];
const SETUPS = {
    "no rules at all": () => ({}),
    "the documented .env, secrets and build rules": (w) => {
        w.write("repo/.claude/settings.json", deny("Read(./.env)", "Read(./.env.*)", "Read(./secrets/**)", "Read(./config/credentials.json)", "Read(./build)", "Read(~/.ssh/**)"));
        return { hidden: ["repo/.env", "repo/.env.local", "repo/secrets/a", "repo/build/a", "home/.ssh/k"] };
    },
    "Bash and other tools' rules": (w) => {
        w.write("home/.claude/settings.json", { permissions: { allow: BASH, deny: BASH, ask: BASH } });
        return {};
    },
    "a folder without a repo or settings": (w) => (fs.mkdirSync(w.at("plain")), { folder: "plain" }),
    "a session in home": (w) => {
        w.write("home/.claude/settings.json", deny("Read(./.env)", "Read(~/.ssh/**)"));
        return { folder: "home", hidden: ["home/.ssh/k"] };
    },
    "a worktree": (w) => {
        repo(w.at("m"));
        git("-C", w.at("m"), "worktree", "add", "-q", w.at("tree"));
        return { folder: "tree" };
    },
    "a removed worktree with its main checkout still there": (w) => {
        repo(w.at("m"));
        git("-C", w.at("m"), "worktree", "add", "-q", w.at("m/.claude/worktrees/fix"));
        git("-C", w.at("m"), "worktree", "remove", w.at("m/.claude/worktrees/fix"));
        return { folder: "m/.claude/worktrees/fix" };
    },
    "a submodule": (w) => {
        repo(w.at("part"));
        repo(w.at("super"));
        git("-C", w.at("super"), "submodule", "add", "-q", w.at("part"), "sub");
        return { folder: "super/sub" };
    },
    "a bare repo's worktree": (w) => {
        repo(w.at("part"));
        git("clone", "-q", "--bare", w.at("part"), w.at("proj/.bare"));
        w.write("proj/.git", "gitdir: ./.bare\n");
        git("-C", w.at("proj/.bare"), "worktree", "add", "-q", w.at("proj/tree"), "-b", "t");
        return { folder: "proj/tree" };
    },
    "a repo under a linked folder": (w) => {
        fs.mkdirSync(w.at("disk/app/.git/HEAD"), { recursive: true });
        fs.symlinkSync(w.at("disk"), w.at("home/code"));
        return { folder: "home/code/app" };
    },
};
for (const [name, setUp] of Object.entries(SETUPS)) {
    test(`stays readable: ${name}`, () => world((w) => {
        const { folder = "repo", hidden = [] } = setUp(w);
        const limits = w.load({ folders: [w.at(folder)] });
        assert.deepEqual(limits.notices, ["Only the rules in settings files are known for this session, not ones set on the command line."]);
        assert.equal(limits.contents, true);
        assert.equal(limits.evidence, true);
        assert.equal(limits.mayOpenLog(w.at(LOG)), true);
        for (const file of [w.at(folder, "src/a.js"), "src/a.js", "~/notes.md", `${w.at(folder)}/src/../b.js`, "/usr/include/stdio.h"])
            assert.equal(limits.withholds(file), false, file);
        assert.equal(limits.mayEdit(w.at(folder, "src/a.js")), true);
        for (const file of hidden)
            assert.equal(limits.withholds(w.at(file)), true, file);
    }));
}

test("the defaults of loadLimits work without test options", () => world((w) => {
    assert.equal(typeof loadLimits({ dataRoot: w.at("data"), pluginRoot: w.at("plugin"), folders: [w.at("repo")], home: w.at("home"), env: {} }).contents, "boolean");
}));
