"use strict";
// How dist/trace/rules.js reads a rule and compares it with a path. Names start with the review finding they cover.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { mkTemp, rmTemp } = require("./_setup.js");
const { compileList, parseRule } = require("../dist/trace/rules.js");
const { deny, live, reads, world } = require("./_limitsWorld.js");

const LOG = "home/.claude/projects/p/s.jsonl";
const readRules = (...patterns) => deny(...patterns.map((p) => `Read(${p})`));

test("H1: a ! rule about folders only, or without a name, reopens no file", () => {
    for (const exception of ["!*/", "!**/", "!prod.env/", "!", "!/", "!.", "!./", "!x/../prod.env"])
        assert.equal(reads(["*.env", exception], "/work/app/x/prod.env"), true, exception);
    world((w) => {
        w.write("repo/.claude/settings.json", readRules("private/**", "!*/", "!README.md"));
        const limits = w.load();
        assert.equal(limits.withholds(w.at("repo/private/salary.csv")), true);
        assert.equal(limits.withholds(w.at("repo/private/x/salary.csv")), true);
        assert.equal(limits.withholds(w.at("repo/src/a.js")), false);
    });
});

test("H1: what git ignores with ! rules is always withheld", () => {
    const top = mkTemp("mm-ignore-");
    try {
        execFileSync("git", ["init", "-q", top]);
        const files = ["a.env", "x/a.env", "a.md", "x/a.md", "docs/a.md", "docs/x/a.env", "prod.env"];
        for (const list of [["**/*", "!*/", "!*.md"], ["**/*", "!**/", "!*.md"], ["*.env", "!prod.env/"], ["*.env", "!"], ["*.env", "!/"],
            ["docs/**", "!docs/a.md"], ["*.env", "!x/*.env"], ["**/*.env", "!docs/**"]]) {
            fs.writeFileSync(path.join(top, ".gitignore"), list.join("\n") + "\n");
            for (const file of files) {
                let isIgnored = true;
                try {
                    execFileSync("git", ["-C", top, "check-ignore", "-q", "--no-index", file]);
                }
                catch (err) {
                    assert.equal(err.status, 1);
                    isIgnored = false;
                }
                if (isIgnored)
                    assert.equal(reads(list, path.join(top, file), { folders: [top] }), true, `${list} on ${file}`);
            }
        }
    }
    finally {
        rmTemp(top);
    }
});

test("H3: ~ in a tool input is the home folder, and another user's home is withheld", () => world((w) => {
    w.write("home/.claude/settings.json", readRules("~/vault/**"));
    const limits = w.load();
    assert.equal(limits.withholds("~/vault/key.txt"), true);
    assert.equal(limits.withholds("~/notes/key.txt"), false);
    assert.equal(limits.withholds("~alice/key.txt"), true);
    w.write("data/config.jsonc", { read: { denyGlobs: [`${w.at("home/own").slice(1)}/**`] } });
    assert.equal(w.load().withholds("~/own/a.txt"), true, "metamorph's own list reads ~ the same way");
}));

test("H4: .. after a link starts from where the link leads", () => world((w) => {
    w.write("home/vault/key.txt", "x");
    fs.mkdirSync(w.at("home/vault/sub"));
    fs.symlinkSync(w.at("home/vault/sub"), w.at("repo/link"));
    w.write("home/.claude/settings.json", readRules("~/vault/**"));
    const limits = w.load();
    assert.equal(limits.withholds(`${w.at("repo")}/link/../key.txt`), true);
    assert.equal(limits.withholds("link/../key.txt"), true, "also from a relative path");
    assert.equal(limits.withholds(`${w.at("repo")}/src/../a.txt`), false);
}));

test("H5: a link still counts when the file it leads to is gone", () => world((w) => {
    fs.symlinkSync(w.at("home/vault/key.txt"), w.at("repo/link.txt"));
    fs.symlinkSync("link.txt", w.at("repo/second.txt"));
    fs.symlinkSync("loop", w.at("repo/loop"));
    w.write("home/.claude/settings.json", readRules("~/vault/**"));
    const limits = w.load();
    assert.equal(limits.withholds(w.at("repo/link.txt")), true);
    assert.equal(limits.withholds(w.at("repo/second.txt")), true, "through two links");
    assert.equal(limits.withholds(w.at("repo/loop")), true, "a loop can't be followed");
    assert.equal(limits.withholds(w.at("repo/gone.txt")), false);
}));

test("M1: a rule written through a linked folder covers the real one, for every anchor", () => world((w) => {
    w.write("real/key.txt", "x");
    fs.symlinkSync(w.at("real"), w.at("home/vault"));
    fs.symlinkSync(w.at("real"), w.at("repo/vault"));
    for (const rule of ["~/vault/**", `/${w.at("home/vault")}/**`, "/vault/**", "~/vault/key.txt"]) {
        w.write("repo/.claude/settings.json", readRules(rule));
        assert.equal(w.load().withholds(w.at("real/key.txt")), true, rule);
        assert.equal(w.load().withholds(w.at("repo/src/a.js")), false, rule);
    }
}));

test("M1: the logs close when ~/.claude is a link and the log is named by its real path", () => world((w) => {
    fs.renameSync(w.at("home/.claude"), w.at("dot"));
    fs.symlinkSync(w.at("dot"), w.at("home/.claude"));
    w.write("dot/settings.json", readRules("~/.claude/projects/**"));
    assert.equal(w.load().mayOpenLog(w.at("dot/projects/p/s.jsonl")), false);
    assert.equal(w.load().mayOpenLog(w.at(LOG)), false);
}));

test("M2: .. at the start of a rule is followed; anywhere else the rule is unclear", () => world((w) => {
    for (const [rule, file] of [["../shared/**", "shared/a"], ["./../shared/**", "shared/a"], ["/../shared/**", "shared/a"], ["~/../shared/**", "shared/a"],
        [`/${w.at("repo")}/../shared/**`, null], ["a/../b", null]]) {
        w.write("repo/.claude/settings.json", readRules(rule));
        const limits = w.load();
        assert.equal(limits.contents, file !== null, rule);
        assert.equal(limits.withholds(w.at(file ?? "shared/a")), true, rule);
        assert.equal(limits.withholds(w.at("repo/src/a.js")), file === null, rule);
    }
}));

test("x/** also withholds the listing of x, and an exception inside does not reopen it", () => {
    assert.equal(reads(["secrets/**"], "/work/app/pkg/secrets"), true);
    assert.equal(reads(["secrets/**", "!secrets/a"], "/work/app/pkg/secrets"), true);
    assert.equal(reads(["secrets/**"], "/work/app/pkg"), false);
});

test("M8: a search tool denied as a whole hides nothing by itself; with a path it does", () => {
    for (const rule of ["Grep", "Glob", "LS", "NotebookRead", "Grep(*)", "Glob(**)"]) {
        world((w) => {
            w.write("home/.claude/settings.json", deny(rule));
            const limits = w.load();
            assert.equal(limits.mayOpenLog(w.at(LOG)), true, rule);
            assert.equal(limits.withholds(w.at("repo/src/a.js")), false, rule);
        });
    }
    world((w) => {
        w.write("home/.claude/settings.json", deny("Grep(docs/**)"));
        assert.equal(w.load().withholds(w.at("repo/docs/a.md")), true);
    });
});

test("M8: Read(./**) is about the session's folder, not about the logs", () => world((w) => {
    w.write("repo/.claude/settings.json", readRules("./**"));
    assert.equal(w.load().withholds(w.at("repo/src/a.js")), true);
    assert.equal(w.load().mayOpenLog(w.at(LOG)), true);
    w.write("repo/.claude/settings.json", readRules("**"));
    assert.equal(w.load().mayOpenLog(w.at(LOG)), false);
}));

test("L1: forms that gitignore tools read differently are unclear", () => {
    for (const pattern of ["file[[:digit:]].txt", "f[\\]x].txt", "f[A-z].txt", "[!A-Z]x.txt", "[^a]x", "a\\/b", "foo\\ ", "[z-a]", "a**/b", "~/x/[!a-z]"])
        assert.equal(parseRule(`Read(${pattern})`).unclear, true, pattern);
    for (const pattern of ["file[0-9a-f].txt", "file[!0-9].txt", "[A-Z]*.md", "[Mm]akefile", "a\\*b", "a[-x]", "a**b", "**/a**", "**a/b", "[slug]/page.tsx", "[...slug]/x", "Finance (2024)/**"])
        assert.equal(parseRule(`Read(${pattern})`).unclear, undefined, pattern);
    assert.equal(parseRule("Read(![!a-z].txt)"), null, "an unclear exception is left out instead");
});

test("L2: a sigma or an accent next to a wildcard still matches", () => {
    assert.equal(reads(["\u0391\u03a3*.txt"], "/work/app/\u0391\u03a3\u03a6.txt"), true);
    assert.equal(reads(["cafe*"], "/work/app/cafe\u0301.txt"), true);
    assert.equal(reads(["caf?.txt"], "/work/app/cafe\u0301.txt"), true);
    assert.equal(reads(["*.txt", "!caf\u00e9.txt"], "/work/app/cafe\u0301.txt"), false, "a plain exception fits both forms");
    assert.equal(reads(["*.txt", "!cafe*"], "/work/app/caf\u00e9.txt"), true, "one that fits a single form does not reopen");
});

test("L3: on a Mac disk the case of the session's folder does not matter", () => {
    const list = (anyCase) => compileList([parseRule("Read(notes/**)")], { slash: [], folders: ["/work/App"], home: "/home/k", anyCase });
    assert.equal(list(true).matches("/work/APP/notes/a"), true);
    assert.equal(list(true).matches("/work/other/notes/a"), false);
    assert.equal(list(false).matches("/work/APP/notes/a"), false);
});

// Processor time, so that a busy machine does not matter. Without the guards these take many seconds or never end.
const quick = (what, run) => {
    const started = process.cpuUsage();
    const result = run();
    const { user, system } = process.cpuUsage(started);
    const ms = (user + system) / 1000;
    assert.ok(ms < 1500, `${what} took ${ms} ms`);
    return result;
};

test("H9: rules and paths of 100,000 characters are quick, and hide when they are too much", () => {
    assert.equal(quick("spaces", () => parseRule("Read" + " ".repeat(1e5) + "x")).unclear, true);
    assert.equal(quick("spaces first", () => parseRule(" ".repeat(1e5) + "Read(x)")).pattern, "x");
    assert.equal(quick("long Bash rule", () => parseRule(`Bash(${"a ".repeat(5e4)})`)), null);
    world((w) => {
        for (const rules of [["Read(.env)"], Array(24).fill(`Read(${"**/*a*/".repeat(130)}b)`), Array(24).fill(`Read(${"[".repeat(4000)})`),
            [...Array(24).fill(`Read(${"*a".repeat(2000)}b)`), "Read(!x)"], Array.from({ length: 8000 }, (_, i) => `Read(/d${i}/**)`)]) {
            w.write("repo/.claude/settings.json", deny(...rules));
            const limits = quick("load", () => w.load());
            assert.equal(quick("deep path", () => limits.withholds("/x/" + "a/".repeat(5e4) + "c")), true);
            assert.equal(quick("deep relative path", () => limits.withholds("a/".repeat(5e4) + "c")), true);
            quick("a path at the limit", () => limits.withholds(w.at("repo") + "/" + "aa/".repeat(200) + "a".repeat(250)));
            quick("one long name", () => limits.withholds(w.at("repo") + "/" + "a".repeat(3500)));
        }
    });
});

test("H9: a folder or network path of 100,000 characters is quick", () => world((w) => {
    w.write("home/.claude/settings.json", readRules("~/vault/**"));
    w.write("data/config.jsonc", { trace: { exclude: { projects: ["/srv/x"] } } });
    const limits = w.load();
    const long = "a/".repeat(5e4);
    assert.equal(quick("network path", () => limits.withholds(`/net/${long}`)), true);
    quick("session folder", () => limits.excludesSession({ id: "0a1b2c3d", folder: `/${long}` }));
    assert.equal(quick("load", () => w.load({ folders: [`/${long}`] })).contents, false);
}));

test("H9: a rule that is too long is unclear, and a path that takes too many comparisons is withheld", () => {
    assert.equal(parseRule(`Read(${"a".repeat(4090)})`).unclear, undefined);
    assert.equal(parseRule(`Read(${"a".repeat(4096)})`).unclear, true);
    const slow = Array.from({ length: 24 }, (_, i) => `*${"a".repeat(1700)}b${i}`);
    assert.equal(reads(slow.slice(0, 1), "/work/app/a.txt"), false);
    assert.throws(() => reads(slow, `/work/app/${"a".repeat(3500)}`), /too many comparisons/);
    world((w) => {
        w.write("repo/.claude/settings.json", readRules(...slow));
        assert.equal(w.load().withholds(w.at("repo", "a".repeat(200))), false);
        assert.equal(w.load().withholds(`${w.at("repo")}/${"a".repeat(3500)}`), true);
    });
});

test("H9: more than 2,000 file rules in one list are too many to follow", () => world((w) => {
    const rules = Array.from({ length: 2001 }, (_, i) => `Read(/d${i}/**)`);
    w.write("repo/.claude/settings.json", deny(...rules.slice(1), ...Array(3000).fill("Bash(ls)")));
    assert.equal(w.load().contents, true);
    w.write("repo/.claude/settings.json", deny(...rules));
    assert.equal(w.load().contents, false);
}));

test("H9: ordinary work with 200 rules is quick and still readable", () => world((w) => {
    w.write("repo/.claude/settings.json", readRules(...Array.from({ length: 199 }, (_, i) => [`dir${i}/**`, `*.k${i}`, `/a/b${i}/*.txt`, `~/x${i}/**`][i % 4]), "!dir0/a.txt"));
    const limits = w.load();
    quick("1,000 paths", () => {
        for (let i = 0; i < 1000; i++)
            assert.equal(limits.withholds(w.at(`repo/src/part${i % 40}/deep/er/file${i}.js`)), false);
    });
}));

test("a rule from a mod keeps its source's folder", () => world((w) => {
    assert.equal(w.load({ live: live(["deny", "Read(/notes/**)", "user"]) }).withholds(w.at("repo/notes/a")), false);
    assert.equal(w.load({ live: live(["deny", "Read(/notes/**)", "project"]) }).withholds(w.at("repo/notes/a")), true);
    assert.equal(w.load({ live: live(["deny", "Read(/notes/**)", "unknown"]) }).withholds(w.at("repo/notes/a")), true);
}));
