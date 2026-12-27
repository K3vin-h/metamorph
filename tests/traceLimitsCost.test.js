// What a project's settings can make metamorph spend, and rules that must hide at least what git hides.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const { ID, deny, live, reads, world } = require("./_limitsWorld.js");
const { saveLiveRules } = require("../dist/trace/limits.js");

// Processor time, so that a busy machine does not matter.
const quick = (what, run) => {
    const started = process.cpuUsage();
    const result = run();
    const { user, system } = process.cpuUsage(started);
    const ms = (user + system) / 1000;
    assert.ok(ms < 1500, `${what} took ${ms} ms`);
    return result;
};
const sets = (count) => Array.from({ length: count }, (_, i) => `Read(*[${"z".repeat(4000)}${i}]q)`);
const name = "a".repeat(250);

test("cost: long sets count as the work they are, and the path stays hidden", () => world((w) => {
    w.write("repo/.claude/settings.json", deny(...sets(40)));
    const limits = w.load();
    assert.equal(limits.contents, true);
    assert.equal(quick("40 long sets, one name", () => limits.withholds(w.at("repo", name))), true);
    assert.equal(reads(["a[bcd]e"], "/work/app/ace"), true);
    assert.equal(reads(["a[bcd]e"], "/work/app/axe"), false);
}));

test("cost: more pattern text than can be followed hides", () => world((w) => {
    w.write("repo/.claude/settings.json", deny(...sets(100)));
    const limits = quick("load 100 long sets", () => w.load());
    assert.equal(limits.contents, false);
    assert.match(limits.notices[0], /more extra folders and rules/);
    assert.equal(quick("100 long sets, one name", () => limits.withholds(w.at("repo", name))), true);
}));

// macOS takes no path over 1,024 characters, so such deep folders can't be there.
const skip = process.platform === "darwin" && "no folders this deep on macOS";

// Real folders, one inside the next, and rules that name the way down.
function nest(w, depth) {
    const down = Array(depth).fill("d").join("/");
    fs.mkdirSync(w.at("repo", down), { recursive: true });
    return down;
}

test("cost: many long rules through deep folders are too many, quickly", { skip }, () => world((w) => {
    const down = nest(w, 1500);
    w.write("repo/.claude/settings.json", deny(...Array.from({ length: 1400 }, (_, i) => `Read(${down}/x${i})`)));
    const limits = quick("load 1,400 deep rules", () => w.load());
    assert.equal(limits.contents, false);
    assert.equal(limits.mayOpenLog(w.at("home/.claude/projects/p/a.jsonl")), false);
    assert.equal(limits.withholds(w.at("repo/a")), true);
}));

test("cost: fewer deep rules from many folders stop at a limit on the walking, and hide", { skip }, () => world((w) => {
    const down = nest(w, 1500);
    w.write("repo/.claude/settings.json", { permissions: {
        deny: Array.from({ length: 30 }, (_, i) => `Read(${down}/x${i})`),
        additionalDirectories: Array.from({ length: 300 }, (_, i) => w.at(`repo/${down}/e${i}`)) } });
    const limits = quick("load 30 deep rules from 300 folders", () => w.load());
    assert.equal(limits.contents, false);
    assert.match(limits.notices[0], /more extra folders and rules/);
    assert.equal(limits.mayOpenLog(w.at("home/.claude/projects/p/a.jsonl")), false);
    assert.equal(limits.mayEdit(w.at("repo/a")), false);
}));

test("cost: ordinary rules, folders and extra folders stay readable", () => world((w) => {
    const down = nest(w, 20);
    w.write("repo/.claude/settings.json", { permissions: {
        deny: Array.from({ length: 300 }, (_, i) => `Read(${down}/x${i}/**)`),
        additionalDirectories: Array.from({ length: 20 }, (_, i) => `/srv/e${i}`) } });
    const limits = quick("load 300 rules", () => w.load());
    assert.equal(limits.contents, true);
    assert.equal(limits.withholds(w.at("repo/src/a.js")), false);
}));

test("three or more stars in a row also match no folder at all, as in git", () => {
    for (const file of ["/work/app/key", "/work/app/a/key", "/work/app/a/b/key"])
        assert.equal(reads(["***/key"], file), true, file);
    assert.equal(reads(["a/****/key"], "/work/app/a/key"), true);
    // An exception must not reopen more because of it
    assert.equal(reads(["key", "!***/key"], "/work/app/a/key"), true);
    assert.equal(reads(["key", "!**/key"], "/work/app/a/key"), false);
});

test("a session folder is compared without case, as on WSL's Windows disks", () => {
    assert.equal(reads(["private.txt"], "/mnt/c/Proj/private.txt", { folders: ["/mnt/c/proj"], slash: [] }), true);
    assert.equal(reads(["private.txt"], "/mnt/c/other/private.txt", { folders: ["/mnt/c/proj"], slash: [] }), false);
});

test("managed settings in the Windows folder, which WSL can inherit, close what metamorph can't know", () => world((w) => {
    const load = (more) => w.load(more);
    assert.equal(load().contents, true);
    for (const file of ["windows/managed-settings.json", "windows/managed-settings.d/10.json"]) {
        fs.rmSync(w.at("windows"), { recursive: true, force: true });
        w.write(file, {});
        const limits = load();
        assert.equal(limits.contents, false, file);
        assert.match(limits.notices[0], /Your organization sets rules/);
        assert.equal(load({ live: live() }).contents, true, "the session's own rules say what applies");
    }
}));

// Joined to a folder these pass MAX_PATH, so the reader refuses them before it has walked anything.
for (const [what, lead] of [["from their folders", ""], ["from above them", "../"]]) {
    test(`cost: long rules ${what} and many extra folders are too many, quickly`, () => world((w) => {
        const long = `${lead}${"d/".repeat(2020)}x`;
        w.write("repo/.claude/settings.json", { permissions: {
            deny: Array.from({ length: 30 }, (_, i) => `Read(${long}${i})`),
            additionalDirectories: Array.from({ length: 300 }, (_, i) => `/srv/${"e".repeat(90)}${i}`) } });
        const limits = quick("load", () => w.load());
        assert.equal(limits.contents, false);
        assert.match(limits.notices[0], /more extra folders and rules/);
    }));
}

const ordinary = (i) => [`dir${i}/**`, `*.k${i}`, `/a/b${i}/*.txt`, `~/x${i}/**`, `//opt/y${i}/*`][i % 5];

test("cost: 500 ordinary rules, known three times, and 20 extra folders stay readable", () => world((w) => {
    for (let i = 0; i < 2000; i++)
        fs.mkdirSync(w.at("repo", `part${i % 40}`, `f${i}`), { recursive: true });
    const rules = Array.from({ length: 500 }, (_, i) => `Read(${ordinary(i)})`);
    w.write("repo/.claude/settings.json", { permissions: { deny: rules,
        additionalDirectories: Array.from({ length: 20 }, (_, i) => `/srv/e${i}`) } });
    const given = live(...rules.map((rule) => ["deny", rule, "project"]));
    saveLiveRules(w.at("data"), ID, given);
    const limits = quick("load", () => w.load({ live: given }));
    assert.equal(limits.contents, true, limits.notices.join());
    assert.equal(quick("a path", () => limits.withholds(w.at("repo/part1/f1/a.js"))), false);
    assert.equal(limits.withholds(w.at("repo/dir0/a.js")), true);
}));

// As many as the cap on pairs lets through.
for (const [what, rule] of [["names", (i) => `n${i}/m`], ["names above the folders", (i) => `../n${i}`], ["long names", (i) => `${"d/".repeat(400)}x${i}`]]) {
    test(`cost: rules with ${what} from many folders, just under the cap, are quick`, () => world((w) => {
        w.write("repo/.claude/settings.json", { permissions: {
            deny: Array.from({ length: 100 }, (_, i) => `Read(${rule(i)})`),
            additionalDirectories: Array.from({ length: 495 }, (_, i) => w.at(`repo/e${i}`)) } });
        const limits = quick("load", () => w.load());
        quick("a path", () => limits.withholds(w.at("repo/src/a.js")));
        quick("a relative path", () => limits.withholds("src/a.js"));
    }));
}

test("cost: more settings text than can be read quickly closes everything", () => world((w) => {
    const big = JSON.stringify({ env: { PAD: "x".repeat(4e6) } });
    w.write("repo/.claude/settings.json", big);
    w.write("repo/.claude/settings.local.json", big);
    assert.equal(w.load().contents, true);
    w.write("home/.claude/settings.json", big);
    const limits = w.load();
    assert.equal(limits.contents, false);
    assert.equal(limits.mayOpenLog(w.at("home/.claude/projects/p/a.jsonl")), false);
    assert.match(limits.notices[0], /more extra folders and rules/);
}));
