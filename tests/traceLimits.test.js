"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { mkTemp, rmTemp, listTree } = require("./_setup.js");
const { configRoot, saveLiveRules } = require("../dist/trace/limits.js");
const { parseRule } = require("../dist/trace/rules.js");
const { buildTrace } = require("../dist/trace/trace.js");
const f = require("./_traceFixture.js");

const { ID, ask, deny, live, reads, world } = require("./_limitsWorld.js");

// ---- one test per row of the limits table

test("row 1: a Read deny rule in managed, user, project or local settings withholds that content", () => {
    for (const file of ["managed/managed-settings.json", "managed/managed-settings.d/10-team.json", "home/.claude/remote-settings.json",
        "home/.claude/settings.json", "repo/.claude/settings.json", "repo/.claude/settings.local.json"]) {
        world((w) => {
            assert.equal(w.load().withholds(w.at("repo/notes/plan.md")), false);
            w.write(file, deny("Read(notes/**)"));
            assert.equal(w.load().withholds(w.at("repo/notes/plan.md")), true, file);
            assert.equal(w.load().withholds(w.at("repo/src/a.js")), false, file);
        });
    }
});

test("row 1: rules set in a parent folder of the session count up to the repo root", () => world((w) => {
    w.write("repo/.claude/settings.json", deny("Read(notes/**)"));
    assert.equal(w.load({ folders: [w.at("repo/src")] }).withholds(w.at("repo/notes/a.md")), true);
}));

test("row 2: a Read ask rule withholds too", () => world((w) => {
    w.write("home/.claude/settings.json", ask("Read(notes/**)"));
    assert.equal(w.load().withholds(w.at("repo/notes/a.md")), true);
}));

test("row 3: Read denied entirely, or for the logs folder, closes the matching logs", () => {
    const log = "home/.claude/projects/p/s.jsonl";
    for (const rule of ["Read", "Read(*)", "Read(**)", "*", "Read(~/.claude/projects/**)", "Read(//**/projects/**)", "Read(/projects/**)"]) {
        world((w) => {
            assert.equal(w.load().mayOpenLog(w.at(log)), true);
            w.write("home/.claude/settings.json", deny(rule));
            assert.equal(w.load().mayOpenLog(w.at(log)), false, rule);
        });
    }
    // A folder called projects in the repo is another folder.
    world((w) => {
        w.write("repo/.claude/settings.json", deny("Read(projects/**)"));
        assert.equal(w.load().mayOpenLog(w.at(log)), true);
    });
});

test("row 4: Edit deny rules, and Read deny rules on the same file, stop edits", () => world((w) => {
    const agent = w.at("home/.claude/agents/a.md");
    assert.equal(w.load().mayEdit(agent), true);
    for (const rule of ["Edit(~/.claude/agents/**)", "Write(~/.claude/agents/**)", "Edit", "Read(~/.claude/agents/a.md)"]) {
        w.write("home/.claude/settings.json", deny(rule));
        assert.equal(w.load().mayEdit(agent), false, rule);
    }
    w.write("home/.claude/settings.json", deny("Edit(~/.claude/agents/**)"));
    assert.equal(w.load().withholds(agent), false, "an Edit rule does not hide");
}));

test("row 5: a command Claude was denied is shown as denied, and there is nothing here to run it with", () => world(async (w) => {
    const file = f.writeSession(w.at("home/.claude/projects"), [f.prompt("go"),
        f.assistant([f.toolUse("t1", "Bash", { command: "rm -r build" })]),
        f.toolResult("t1", "Permission to use Bash has been denied.", { isError: true, toolDenialKind: "user-rejected" })]);
    const trace = await buildTrace(file, w.load().privacy, { history: null });
    assert.deepEqual(trace.steps.filter((s) => s.type === "denial").map((s) => s.linkTo), [1]);
    for (const name of ["limits.js", "rules.js"])
        assert.doesNotMatch(fs.readFileSync(path.join(__dirname, "../dist/trace", name), "utf8"), /child_process/);
}));

test("row 6: disableAllHooks or an organization that blocks mods keeps the pane and the evidence off", () => {
    for (const [file, value] of [["home/.claude/settings.json", { disableAllHooks: true }],
        ["repo/.claude/settings.json", { disableAllHooks: true }], ["managed/managed-settings.json", { allowManagedHooksOnly: true }],
        ["managed/managed-settings.json", { pluginConfigs: { "cc-plugin-sec-default@builtin": { options: { allowManagedModsOnly: true } } } }]]) {
        world((w) => {
            assert.equal(w.load().evidence, true);
            w.write(file, value);
            const limits = w.load();
            assert.equal(limits.evidence, false);
            assert.equal(limits.contents, true, "the trace itself still works");
        });
    }
});

test("row 7: CLAUDE_CONFIG_DIR is used; a relative or empty one is not", () => {
    assert.equal(configRoot({ CLAUDE_CONFIG_DIR: "/srv/claude/" }, "/home/k"), "/srv/claude");
    for (const value of ["", "claude", undefined])
        assert.equal(configRoot({ CLAUDE_CONFIG_DIR: value }, "/home/k"), "/home/k/.claude");
});

test("row 8: loading limits writes nothing, with or without a log", () => world((w) => {
    const list = () => listTree(w.at(".")).sort().join("\n");
    const before = list();
    w.load().mayOpenLog(w.at("home/.claude/projects/p/gone.jsonl"));
    assert.equal(list(), before);
}));

// ---- the rule format, with the examples from Claude Code's docs

test("the four path styles start where the docs say", () => {
    assert.equal(reads(["//Users/alice/secrets/**"], "/Users/alice/secrets/a/b"), true);
    assert.equal(reads(["/Users/alice/file"], "/Users/alice/file"), false, "one slash is not the filesystem");
    assert.equal(reads(["/Users/alice/file"], "/work/app/Users/alice/file"), true);
    assert.equal(reads(["~/Documents/*.pdf"], "/home/k/Documents/a.pdf"), true);
    assert.equal(reads(["~/Documents/*.pdf"], "/home/k/Documents/x/a.pdf"), false);
    assert.equal(reads(["*.env"], "/work/app/deep/prod.env"), true);
    assert.equal(reads(["*.env"], "/elsewhere/prod.env"), false);
    assert.equal(reads(["//**/.env"], "/elsewhere/x/.env"), true);
    assert.equal(reads(["./secrets/**"], "/work/app/secrets/a"), true);
    assert.equal(reads(["secrets/**"], "/work/app/pkg/secrets/a"), true, "a deny rule matches at any depth");
    assert.equal(reads(["/src/**"], "/work/app/pkg/src/a"), false, "an anchored one does not");
});

test("a slash rule from an unknown folder matches at any depth", () => {
    assert.equal(reads(["/secrets/**"], "/any/where/secrets/a", { slash: null }), true);
});

test("! carves out of earlier rules in the same list, never out of a blocked folder", () => {
    assert.equal(reads(["*.env", "!sample.env"], "/work/app/x/sample.env"), false);
    assert.equal(reads(["*.env", "!sample.env"], "/work/app/x/prod.env"), true);
    assert.equal(reads(["!sample.env", "*.env"], "/work/app/sample.env"), true, "listed first it does nothing");
    assert.equal(reads(["secrets/**", "!secrets/public/**"], "/work/app/secrets/public/a"), true);
    assert.equal(reads(["//**/*.env", "!sample.env"], "/work/app/sample.env"), true, "only relative rules have exceptions");
    assert.equal(reads(["*.env", "!SAMPLE.env"], "/work/app/sample.env"), true, "an exception needs the exact case");
    assert.equal(reads(["*.env", "!~/sample.env"], "/work/app/sample.env"), true);
});

test("! in one settings file does not reach a rule in another", () => world((w) => {
    w.write("managed/managed-settings.json", deny("Read(*.key2)"));
    w.write("repo/.claude/settings.json", deny("Read(!public.key2)"));
    assert.equal(w.load().withholds(w.at("repo/public.key2")), true);
}));

test("case, accents, brackets, escapes and parentheses", () => {
    assert.equal(reads(["Secrets/**"], "/work/app/secrets/A"), true);
    assert.equal(reads(["caf\u00e9.txt"], "/work/app/cafe\u0301.txt"), true);
    assert.equal(reads(["file[0-9].txt"], "/work/app/file7.txt"), true);
    assert.equal(reads(["file[!0-9].txt"], "/work/app/file7.txt"), false);
    assert.equal(reads(["a\\*b"], "/work/app/a*b"), true);
    assert.equal(reads(["a\\*b"], "/work/app/axb"), false);
    assert.equal(reads(["./Finance (2024)/**"], "/work/app/Finance (2024)/q1.csv"), true);
    assert.equal(reads(["\\!important"], "/work/app/!important"), true);
});

test("which rules are about files", () => {
    for (const rule of ["Bash(cat *)", "WebFetch", "mcp__s3__read", "Agent(reviewer)"])
        assert.equal(parseRule(rule), null, rule);
    for (const rule of ["Read(", "Read(limit:10)", "Read)x(", "Read(file_path:/x)", "Read(filePath:/x)", "Grep(path:x)"])
        assert.equal(parseRule(rule).unclear, true, rule);
    assert.equal(parseRule("Grep(docs/**)").reads, true);
});

test("plain patterns agree with git check-ignore", () => {
    const top = mkTemp("mm-ignore-");
    try {
        execFileSync("git", ["init", "-q", top]);
        const files = ["a.env", "x/a.env", "x/y/a.env", "secrets/k", "x/secrets/k", "build/o/p", "docs/a.md", "docs/x/a.md",
            "docs/x/y/b.md", "ab.txt", "a1.txt", "keep.env", "x/keep.env"];
        // Rules with a slash inside match deeper here than in git, on purpose, so they start with one or with **/.
        const lists = [["*.env"], ["*.env", "!keep.env"], ["secrets"], ["secrets/"], ["**/secrets/**"], ["build"], ["**/x/*.md"],
            ["**/docs/**/*.md"], ["a?.txt"], ["a[0-9].txt"], ["**/*", "!docs", "!*.md"]];
        for (const list of lists) {
            fs.writeFileSync(path.join(top, ".gitignore"), list.join("\n") + "\n");
            for (const file of files) {
                let git = true;
                try {
                    execFileSync("git", ["-C", top, "check-ignore", "-q", "--no-index", file]);
                }
                catch (err) {
                    assert.equal(err.status, 1);
                    git = false;
                }
                assert.equal(reads(list, path.join(top, file), { folders: [top] }), git, `${list} on ${file}`);
            }
        }
    }
    finally {
        rmTemp(top);
    }
});

// ---- links

test("a path is withheld when it, or the file it leads to, matches", () => world((w) => {
    w.write("home/vault/key.txt", "x");
    fs.symlinkSync(w.at("home/vault"), w.at("repo/link"));
    w.write("home/.claude/settings.json", deny("Read(~/vault/**)"));
    assert.equal(w.load().withholds(w.at("repo/link/key.txt")), true);
    assert.equal(w.load().withholds(w.at("repo/link/gone.txt")), true, "also for a file that is gone");
}));

test("a rule written through a linked folder covers the real one", () => world((w) => {
    w.write("real/a.txt", "x");
    fs.symlinkSync(w.at("real"), w.at("alias"));
    w.write("home/.claude/settings.json", deny(`Read(/${w.at("alias")}/**)`));
    assert.equal(w.load().withholds(w.at("real/a.txt")), true);
}));

// ---- failing closed

test("settings that can't be used hide all contents", () => {
    for (const value of ["{", "[]", { permissions: [] }, { permissions: { deny: "Read" } }, { permissions: { ask: [1] } },
        { permissions: null }, { permissions: { deny: null } }, { permissions: { ask: null } }]) {
        world((w) => {
            w.write("repo/.claude/settings.json", value);
            const limits = w.load();
            assert.equal(limits.contents, false);
            assert.equal(limits.withholds(w.at("repo/src/a.js")), true);
            assert.match(limits.notices[0], /settings file could not be used, so logs are hidden and your agent and skill names are not shown\. Fix/);
            assert.equal(limits.mayOpenLog(w.at("home/.claude/projects/p/s.jsonl")), false);
        });
    }
    world((w) => {
        fs.mkdirSync(w.at("repo/.claude"));
        fs.symlinkSync(w.at("nowhere"), w.at("repo/.claude/settings.json"));
        assert.equal(w.load().contents, false, "a link that leads nowhere is a lost file");
    });
});

test("a Read rule we can't understand hides everything it might cover", () => world((w) => {
    w.write("home/.claude/settings.json", deny("Read(limit:10)"));
    assert.equal(w.load().contents, false);
    assert.equal(w.load().mayOpenLog(w.at("home/.claude/projects/p/s.jsonl")), false);
}));

test("live rules: used, required for the current session, and refused when damaged", () => world((w) => {
    const file = w.at("repo/notes/a.md");
    assert.equal(w.load({ isCurrent: true }).contents, false);
    assert.equal(w.load({ isCurrent: true, live: live() }).contents, true);
    assert.equal(w.load({ isCurrent: true, live: live(["deny", "Read(notes/**)"]) }).withholds(file), true);
    assert.equal(w.load({ live: live(["deny", "Read(/notes/**)", "flag"]) }).withholds(w.at("home/notes/a.md")), true);
    for (const bad of [null, {}, { rules: [{ rule: "Read" }] }, { rules: "x" }, live(["denny", "Read"]),
        { rules: [], directories: null }])
        assert.equal(w.load({ live: bad }).contents, false);
}));

test("saved rules hold no allow rule, are private, and apply to later traces", () => world((w) => {
    saveLiveRules(w.at("data"), ID, live(["deny", "Read(notes/**)"], ["allow", "Bash(ls)"]));
    const file = w.at("data/data/limits", `${ID}.json`);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.doesNotMatch(fs.readFileSync(file, "utf8"), /allow|Bash/);
    assert.equal(w.load().withholds(w.at("repo/notes/a.md")), true);
    fs.writeFileSync(file, "{");
    assert.equal(w.load().contents, false);
    assert.throws(() => saveLiveRules(w.at("data"), "../../x", live()), /could not be saved/);
}));

test("a session whose folder is gone: the main checkout decides, else contents are hidden", () => world((w) => {
    assert.equal(w.load({ folders: [w.at("gone")] }).contents, false);
    assert.equal(w.load({ folders: [] }).contents, false);
    w.write("repo/.claude/settings.local.json", deny("Read(notes/**)"));
    const tree = w.at("repo/.claude/worktrees/fix");
    const limits = w.load({ folders: [tree] });
    assert.equal(limits.contents, true);
    assert.equal(limits.withholds(path.join(tree, "notes/a.md")), true);
    assert.equal(w.load({ folders: [w.at("repo"), w.at("gone")] }).contents, true, "a folder it only visited may be gone");
}));

test("a worktree that is still there follows the main checkout's local rules too", () => world((w) => {
    w.write("repo/.claude/settings.local.json", deny("Read(/notes/**)"));
    w.write("tree/.git", `gitdir: ${w.at("repo")}/.git/worktrees/tree\n`);
    assert.equal(w.load({ folders: [w.at("tree")] }).withholds(w.at("tree/notes/a.md")), true);
}));

test("organization rules a script can't read hide contents unless the session's rules were saved", () => world((w) => {
    w.write("profiles/com.anthropic.claudecode.plist", "");
    assert.equal(w.load({ profileDirs: [w.at("profiles")] }).contents, false);
    assert.equal(w.load({ profileDirs: [w.at("profiles")], live: live() }).contents, true);
    w.write("managed/managed-settings.json", { policyHelper: "/opt/helper" });
    assert.equal(w.load().contents, false);
}));

test("metamorph's own rules still count, and transcripts off stops everything", () => world((w) => {
    assert.equal(w.load().withholds(w.at("repo/.env")), true);
    w.write("data/config.jsonc", { read: { denyGlobs: ["**/private/**"] } });
    assert.equal(w.load().withholds(w.at("repo/private/a")), true);
    w.write("data/config.jsonc", { read: { transcripts: "off" } });
    assert.throws(() => w.load(), /Transcript reading is off/);
}));

test("a path that can't be checked is withheld", () => world((w) => {
    for (const bad of [undefined, null, 7, "", "a\0b"])
        assert.equal(w.load().withholds(bad), true, String(bad));
}));

test("notices hold no path and no rule", () => world((w) => {
    w.write("repo/.claude/settings.json", deny("Read(limit:hunter2)"));
    assert.doesNotMatch(w.load({ isCurrent: true, folders: [w.at("gone"), w.at("repo")] }).notices.join(" "), /hunter2|mm-limits/);
}));

// ---- exclusions

test("excluded agents are matched by type, plugin type or ID; an unknown type counts as excluded", () => world((w) => {
    assert.equal(w.load().excludesAgent({ id: "a1", type: undefined }), false, "nothing is excluded yet");
    w.write("data/config.jsonc", { trace: { exclude: { agents: ["Security-Reviewer", "a77"] } } });
    const { excludesAgent } = w.load();
    for (const agent of [{ id: "a1", type: "security-reviewer" }, { id: "a1", type: "kit:security-reviewer" },
        { id: "a77", type: "Explore" }, { id: "a1" }, { id: "a1", type: "" }])
        assert.equal(excludesAgent(agent), true, JSON.stringify(agent));
    assert.equal(excludesAgent({ id: "a1", type: "Explore" }), false);
    assert.equal(excludesAgent({ id: "main" }), false);
}));

test("excluded projects and sessions", () => world((w) => {
    fs.symlinkSync(w.at("repo"), w.at("home/link"));
    fs.mkdirSync(w.at("repository"));
    w.write("data/config.jsonc", { trace: { exclude: { projects: ["~/link"], sessions: [ID.slice(0, 8)] } } });
    const { excludesSession } = w.load();
    assert.equal(excludesSession({ id: "ffffffff-1", folder: w.at("repo/src") }), true);
    assert.equal(excludesSession({ id: "ffffffff-1", folder: w.at("repository") }), false);
    assert.equal(excludesSession({ id: "ffffffff-1" }), true, "an unknown folder while projects are excluded");
    assert.equal(excludesSession({ id: ID.toUpperCase(), folder: w.at("home") }), true);
}));

test("an exclusion list that can't be used stops the trace", () => {
    for (const exclude of [null, "x", { agents: null }, { sessions: null }, { agents: "x" }, { agents: [1] }, { projects: [""] }, { sessions: ["abc"] }]) {
        world((w) => {
            w.write("data/config.jsonc", { trace: { exclude } });
            assert.throws(() => w.load(), /trace\.exclude/);
        });
    }
    world((w) => {
        w.write("data/config.jsonc", { trace: null });
        assert.throws(() => w.load(), /trace\.exclude/);
    });
});

test("trace.names reaches the limits, and withheld contents are said to hide the names", () => world((w) => {
    const said = () => w.load().notices.includes("Your agent and skill names are not shown, because this session's rules can't all be read.");
    assert.deepEqual([w.load().names, said()], [true, false]);
    w.write("data/config.jsonc", { trace: { names: false } });
    assert.equal(w.load().names, false);
    w.write("home/.claude/settings.json", "{");
    assert.deepEqual([w.load().contents, said()], [false, false]);
    fs.rmSync(w.at("data/config.jsonc"));
    assert.deepEqual([w.load().names, said()], [true, true]);
}));

test("excluding a plugin's agent by its full name also hides the bare name, which may be that one", () => world((w) => {
    w.write("data/config.jsonc", { trace: { exclude: { agents: ["Acme:Reviewer"] } } });
    const { excludesAgent } = w.load();
    for (const type of ["acme:reviewer", "reviewer", "REVIEWER "])
        assert.equal(excludesAgent({ id: "a1", type }), true, type);
    assert.equal(excludesAgent({ id: "a1", type: "other:reviewer" }), false);
    assert.equal(excludesAgent({ id: "reviewer", type: "Explore" }), false, "an ID is no name");
}));

test("saved rules that are there and can't be used close the logs; missing ones don't", () => world((w) => {
    const log = w.at("home/.claude/projects/p/s.jsonl");
    const saved = w.at("data/data/limits", `${ID}.json`);
    assert.equal(w.load().mayOpenLog(log), true);
    for (const bad of ["{", "[]", "{}", { rules: "x" }]) {
        w.write(`data/data/limits/${ID}.json`, bad);
        const limits = w.load({ isCurrent: true, live: live() });
        assert.equal(limits.mayOpenLog(log), false, JSON.stringify(bad));
        assert.equal(limits.isSavedUnusable, true);
        assert.ok(limits.notices.every((n) => typeof n === "string"));
    }
    fs.rmSync(saved);
    fs.mkdirSync(saved);
    assert.equal(w.load().mayOpenLog(log), false, "a folder");
    fs.rmdirSync(saved);
    fs.symlinkSync(w.at("nowhere"), saved);
    assert.equal(w.load().mayOpenLog(log), false, "a link that leads nowhere");
}));
