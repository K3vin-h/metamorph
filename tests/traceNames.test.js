"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { mkTemp, rmTemp } = require("./_setup.js");
const { deny, world: limitsWorld } = require("./_limitsWorld.js");
const { loadNames, nameFolders, match, wholeSkill } = require("../dist/trace/names.js");

// A made-up home: config/ (the owner's), repo/ (a project) and out/ (somewhere links point to).
function world(run) {
    const top = mkTemp("mm-names-");
    const at = (...names) => path.join(top, ...names);
    const file = (name) => {
        fs.mkdirSync(path.dirname(at(name)), { recursive: true });
        fs.writeFileSync(at(name), "not read");
    };
    const dir = (name) => fs.mkdirSync(at(name), { recursive: true });
    const link = (target, name) => {
        fs.mkdirSync(path.dirname(at(name)), { recursive: true });
        fs.symlinkSync(at(target), at(name));
    };
    const load = ({ withheld = () => false, names = true, projects = [at("repo")] } = {}) => {
        const found = loadNames({ configRoot: at("config"), projects, limits: { withholds: withheld, names } });
        return { agents: [...found.agents], skills: [...found.skills] };
    };
    try {
        run({ at, file, dir, link, load });
    }
    finally {
        rmTemp(top);
    }
}
const PLUGIN = "config/plugins/cache/market/tools/1.0.0";

test("names come from the three places, in order and sorted", () => world((w) => {
    w.file("config/agents/zed.md");
    w.file("config/agents/abe.md");
    w.file("config/agents/notes.txt");
    w.dir("config/agents/folder.md");
    w.dir("config/skills/check");
    w.file("config/skills/loose.md");
    w.file("repo/.claude/agents/local.md");
    w.dir("repo/.claude/skills/deploy");
    w.file(`${PLUGIN}/agents/reviewer.md`);
    w.dir(`${PLUGIN}/skills/check`);
    assert.deepEqual(w.load(), { agents: ["abe", "zed", "local", "tools:reviewer"], skills: ["check", "deploy", "tools:check"] });
}));

test("only lower-case names of at most 64 characters", () => world((w) => {
    for (const name of ["Upper", "a.b", "a_b", "a b", ".hidden", "a".repeat(65), "a".repeat(64), "ok-1"])
        w.file(`config/agents/${name}.md`);
    w.dir("config/plugins/cache/market/Bad_Plugin/1/skills/x");
    w.dir(`config/plugins/cache/market/tools/1/skills/${"a".repeat(60)}`);
    assert.deepEqual(w.load(), { agents: ["a".repeat(64), "ok-1"], skills: [] });
}));

test("links are followed in the config folder and keep their own name", () => world((w) => {
    w.file("out/agents/secret-target.md");
    w.dir("out/skill-target");
    w.file("out/real/one.md");
    w.link("out/real", "config/agents");
    w.link("out/agents/secret-target.md", "out/real/linked.md");
    w.link("out/nowhere", "out/real/broken.md");
    w.link("out/skill-target", "config/skills/shared");
    w.link("out/agents/secret-target.md", "config/skills/afile");
    assert.deepEqual(w.load(), { agents: ["linked", "one"], skills: ["shared"] });
}));

test("links are refused at every level of project and plugin folders", () => {
    for (const [target, name] of [
        ["out/x", "repo/.claude"], ["out/x/agents", "repo/.claude/agents"], ["out/x/agents/a.md", "repo/.claude/agents/a.md"],
        ["out/x/skills/s", "repo/.claude/skills/s"],
        ["out/p", "config/plugins"], ["out/p/cache", "config/plugins/cache"], ["out/p/cache/m", "config/plugins/cache/m"],
        ["out/p/cache/m/p", "config/plugins/cache/m/p"], ["out/p/cache/m/p/1", "config/plugins/cache/m/p/1"],
        ["out/p/cache/m/p/1/agents", "config/plugins/cache/m/p/1/agents"],
        ["out/x/agents/a.md", "config/plugins/cache/m/p/1/agents/a.md"],
    ]) {
        world((w) => {
            w.file("out/x/agents/a.md");
            w.dir("out/x/skills/s");
            w.file("out/p/cache/m/p/1/agents/a.md");
            w.link(target, name);
            assert.deepEqual(w.load(), { agents: [], skills: [] }, name);
        });
    }
});

test("every folder and entry is asked about first", () => world((w) => {
    for (const name of ["config/agents/mine.md", "config/agents/private.md", "repo/.claude/agents/local.md", `${PLUGIN}/agents/reviewer.md`])
        w.file(name);
    w.dir("config/skills/private");
    const hide = (end) => ({ withheld: (file) => file.endsWith(end) });
    assert.deepEqual(w.load(hide("private.md")).agents, ["mine", "local", "tools:reviewer"]);
    assert.deepEqual(w.load(hide("/private")).skills, []);
    for (const folder of ["config/agents", "repo/.claude/agents", "config/plugins/cache", "config/plugins/cache/market",
        "config/plugins/cache/market/tools", PLUGIN, `${PLUGIN}/agents`]) {
        const listed = w.load(hide(`/${folder}`)).agents;
        assert.equal(listed.includes(folder.startsWith("repo") ? "local" : folder === "config/agents" ? "mine" : "tools:reviewer"), false, folder);
    }
    assert.deepEqual(w.load({ withheld: () => true }), { agents: [], skills: [] });
}));

test("trace.names false lists nothing", () => world((w) => {
    w.file("config/agents/mine.md");
    let asked = 0;
    assert.deepEqual(w.load({ names: false, withheld: () => (asked++, false) }), { agents: [], skills: [] });
    assert.equal(asked, 0);
    assert.deepEqual([...loadNames({ configRoot: w.at("config"), projects: [], limits: { withholds: () => false } }).agents], []);
}));

test("the real reading rules show a name, and hide it by its own path or by a link's target", () => limitsWorld((w) => {
    const agents = () => [...loadNames({ configRoot: w.at("home/.claude"), projects: [w.at("repo")], limits: { ...w.load(), names: true } }).agents];
    w.write("home/dotfiles/private.md", "x");
    w.write("home/dotfiles/mine.md", "x");
    fs.symlinkSync(w.at("home/dotfiles"), w.at("home/.claude/agents"));
    w.write("repo/.claude/agents/local.md", "x");
    assert.deepEqual(agents(), ["mine", "private", "local"]);
    for (const rule of ["Read(~/.claude/agents/private.md)", "Read(~/dotfiles/private.md)"]) {
        w.write("home/.claude/settings.json", deny(rule));
        assert.deepEqual(agents(), ["mine", "local"], rule);
    }
}));

test("a file name with a colon can't pass for a plugin's entry", () => world((w) => {
    w.file("config/agents/x:y.md");
    w.file("config/plugins/cache/market/tools/1/agents/x:y.md");
    assert.deepEqual(w.load().agents, []);
}));

test("after 1,000 names it stops", () => world((w) => {
    for (let i = 0; i < 1001; i++)
        w.file(`config/agents/a${String(i).padStart(4, "0")}.md`);
    w.dir("config/skills/late");
    const { agents, skills } = w.load();
    assert.equal(agents.length, 1000);
    assert.equal(agents.at(-1), "a0999");
    assert.deepEqual(skills, []);
}));

test("missing or unreadable places never throw", () => world((w) => {
    assert.deepEqual(w.load(), { agents: [], skills: [] });
    w.file("config/agents");
    w.file("repo/.claude");
    assert.deepEqual(w.load(), { agents: [], skills: [] });
    w.dir("config/skills/s");
    assert.deepEqual(w.load({ withheld: (file) => { if (file.endsWith("/s")) throw new Error("x"); return false; } }), { agents: [], skills: [] });
}));

test("nameFolders lists the folders to watch, existing or not, and the real one behind a link", () => world((w) => {
    w.dir("out/real");
    w.link("out/real", "config/agents");
    w.dir(`${PLUGIN}/skills`);
    const folders = nameFolders({ configRoot: w.at("config"), projects: [w.at("repo")], limits: { names: true, withholds: () => false } });
    for (const name of ["config/agents", "out/real", "config/skills", "repo/.claude/agents", "repo/.claude/skills", "config/plugins/cache",
        "config/plugins/cache/market", "config/plugins/cache/market/tools", PLUGIN, `${PLUGIN}/agents`, `${PLUGIN}/skills`])
        assert.ok(folders.includes(w.at(name)), name);
    const under = (limits) => nameFolders({ configRoot: w.at("config"), projects: [], limits }).filter((f) => f.startsWith(w.at(PLUGIN)));
    assert.equal(under({ names: true, withholds: () => false }).length, 3);
    for (const limits of [undefined, null, { names: false, withholds: () => false }, { withholds: () => false }])
        assert.deepEqual(nameFolders({ configRoot: w.at("config"), projects: [w.at("repo")], limits }), []);
    assert.deepEqual(under({ names: true, withholds: (file) => file.endsWith("/tools") }), []);
    assert.deepEqual(under({ names: false, withholds: () => false }), []);
}));

test("match: whole names, or one entry that ends in the short name", () => {
    const set = new Set(["reviewer", "tools:lint", "check", "tools:check", "a:twice", "b:twice"]);
    for (const [logged, name] of [["reviewer", "reviewer"], ["lint", "tools:lint"], ["tools:lint", "tools:lint"], ["tools:check", "tools:check"],
        ["check", null], ["twice", null], ["other:lint", null], ["other:reviewer", null], ["nobody", null], ["", null], [undefined, null]])
        assert.equal(match(set, logged), name, String(logged));
    assert.equal(match(new Set(), "reviewer"), null);
});

test("bad arguments never throw, and only full paths are projects", () => world((w) => {
    w.file("cwd/.claude/agents/from-cwd.md");
    const limits = { names: true, withholds: () => false };
    const was = process.cwd();
    process.chdir(w.at("cwd"));
    try {
        for (const given of [undefined, null, {}, { limits: null }, { limits }, { limits, projects: ["", ".", null, 5] }, { limits, configRoot: ".claude" },
            { limits, configRoot: 5, projects: "x" }, { limits: { names: true } }]) {
            const found = loadNames(given);
            assert.deepEqual([...found.agents, ...found.skills], []);
            assert.ok(Array.isArray(nameFolders(given)));
        }
    }
    finally {
        process.chdir(was);
    }
    for (const folder of [undefined, null, 5, {}, { toString: null, valueOf: null }, "", "/"])
        assert.equal(wholeSkill(folder), "");
}));

test("an entry of the wrong type isn't asked about, and only so many are looked at", () => world((w) => {
    for (let i = 0; i < 2100; i++)
        w.file(`config/skills/file${String(i).padStart(4, "0")}`);
    w.dir("config/skills/zz-late");
    const asked = [];
    assert.deepEqual(w.load({ withheld: (file) => (asked.push(file), false) }).skills, []);
    assert.ok(!asked.some((file) => file.includes("file0")));
    for (let i = 0; i < 2100; i++)
        w.dir(`config/plugins/cache/m/p/v${String(i).padStart(4, "0")}`);
    asked.length = 0;
    w.load({ withheld: (file) => (asked.push(file), false) });
    const walked = asked.filter((file) => /\/v\d+$/.test(file)).length;
    assert.ok(walked > 0 && walked < 2000, String(walked));
}));

test("wholeSkill keys a slash command by its folder", () => {
    assert.equal(wholeSkill("/h/.claude/plugins/cache/market/tools/1.0.0/skills/check"), "tools:check");
    assert.equal(wholeSkill("/h/.claude/plugins/cache/market/tools/1.0.0/skills/check/"), "tools:check");
    assert.equal(wholeSkill("/h/.claude/skills/check"), "check");
    assert.equal(wholeSkill("check"), "check");
    assert.equal(wholeSkill("plugins/cache/m/p/v/skills"), "skills");
});
