"use strict";
// Saving the config must not show again what the user hid with trace.exclude, whichever config file holds it.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const { spawnSync } = require("child_process");
const path = require("path");
const { ID, world } = require("./_limitsWorld.js");

const EXCLUDE = { agents: ["Explore"], projects: ["~/private"], sessions: ["abcdef12"] };
const NONE = { agents: [], projects: [], sessions: [] };
// The program runs from the world's plugin folder: it takes no other folder as the plugin's.
const run = (w, ...args) => {
    fs.cpSync(path.join(__dirname, "..", "dist"), w.at("plugin/dist"), { recursive: true });
    return spawnSync(process.execPath, [w.at("plugin/dist/index.js"), ...args], {
        env: { ...process.env, CLAUDE_PLUGIN_ROOT: w.at("plugin"), CLAUDE_PLUGIN_DATA: w.at("data"), HOME: w.at("home"), CLAUDE_CONFIG_DIR: "" },
        encoding: "utf8",
    });
};
const saved = (w) => JSON.parse(fs.readFileSync(w.at("data/config.jsonc"), "utf8"));
const hides = (w) => w.load().excludesAgent({ id: "a1", type: "Explore" }) && w.load().excludesSession({ id: "abcdef12-0", folder: w.at("repo") });
// The copy of the plugin's config that metamorph makes on its first run is long done.
const inherited = (w, config) => {
    w.write("data/.migrated", "");
    w.write("plugin/config.jsonc", config);
};

test("C4: config-write and config-set keep the exclusions of the plugin's config", () => {
    for (const args of [["config-write", "{}"], ["config-write", '{"warmupSessions":7}'], ["config-set", "warmupSessions", "7"]]) {
        world((w) => {
            inherited(w, `// mine\n${JSON.stringify({ read: { denyGlobs: ["mine/**"] }, trace: { exclude: EXCLUDE } })}`);
            assert.equal(hides(w), true);
            const r = run(w, ...args);
            assert.equal(r.status, 0, r.stderr);
            assert.deepEqual(saved(w).trace.exclude, EXCLUDE, args.join(" "));
            assert.equal(hides(w), true, args.join(" "));
            if (args[0] === "config-set")
                assert.deepEqual(saved(w).read.denyGlobs, ["mine/**"], "config-set changes one setting only");
        });
    }
});

test("C4: a list in the payload replaces the plugin's list, and the data folder's config comes first", () => world((w) => {
    inherited(w, { trace: { exclude: EXCLUDE } });
    assert.equal(run(w, "config-write", '{"trace":{"exclude":{"agents":["Plan"]}}}').status, 0);
    assert.deepEqual(saved(w).trace.exclude, { ...EXCLUDE, agents: ["Plan"] });
    w.write("data/config.jsonc", {});
    assert.equal(run(w, "config-write", "{}").status, 0);
    assert.deepEqual(saved(w).trace.exclude, NONE, "the plugin's config is not read while the data folder has one");
}));

test("C4: exclusions of the plugin's config that can't be used are not dropped", () => {
    for (const broken of ["{", { trace: { exclude: { agents: "private-value" } } }]) {
        for (const args of [["config-write", "{}"], ["config-set", "warmupSessions", "7"]]) {
            world((w) => {
                inherited(w, broken);
                const r = run(w, ...args);
                assert.equal(r.status, 1, args[0]);
                assert.match(r.stderr, /config\.jsonc in the plugin folder/);
                assert.match(r.stderr, /Nothing was (?:written|changed)/);
                assert.doesNotMatch(r.stderr, /private-value/);
                assert.equal(fs.existsSync(w.at("data/config.jsonc")), false);
            });
        }
    }
});

test("C6: a config that can't be read is replaced only by a payload with all three exclusion lists", () => {
    for (const broken of ['{"trace":{"\\u0065xclude":{"agents":["Explore"]}},', '{ "read": { "transcripts": "off" }, }', "", "[]", "null"]) {
        world((w) => {
            w.write("data/config.jsonc", broken);
            for (const payload of ["{}", '{"trace":{"exclude":{"agents":[],"projects":[]}}}']) {
                const r = run(w, "config-write", payload);
                assert.equal(r.status, 1, broken);
                assert.match(r.stderr, /Nothing was written.*all three exclusion lists/);
                assert.equal(fs.readFileSync(w.at("data/config.jsonc"), "utf8"), broken);
            }
            const r = run(w, "config-write", JSON.stringify({ trace: { exclude: { ...NONE, sessions: [ID] } } }));
            assert.equal(r.status, 0, r.stderr);
            assert.deepEqual(saved(w).trace.exclude, { ...NONE, sessions: [ID] });
        });
    }
});

test("C3: a config behind a link that leads nowhere is not taken for no config", () => world((w) => {
    inherited(w, { trace: { exclude: EXCLUDE } });
    fs.symlinkSync(w.at("nowhere"), w.at("data/config.jsonc"));
    for (const args of [["config-write", "{}"], ["config-set", "warmupSessions", "7"]]) {
        const r = run(w, ...args);
        assert.equal(r.status, 1);
        assert.match(r.stderr, /is a link/);
    }
    fs.rmSync(w.at("data/config.jsonc"));
    fs.rmSync(w.at("plugin/config.jsonc"));
    fs.symlinkSync(w.at("nowhere"), w.at("plugin/config.jsonc"));
    for (const args of [["config-write", "{}"], ["config-set", "warmupSessions", "7"]])
        assert.equal(run(w, ...args).status, 1, "the plugin's config is lost");
}));

test("config-write keeps trace.names false when the payload leaves it out", () => {
    for (const payload of [{}, { warmupSessions: 7 }, { trace: { exclude: { agents: ["Plan"] } } }, { trace: { exclude: NONE } }]) {
        world((w) => {
            inherited(w, { trace: { names: false, exclude: EXCLUDE } });
            const r = run(w, "config-write", JSON.stringify(payload));
            assert.equal(r.status, 0, r.stderr);
            assert.equal(saved(w).trace.names, false, JSON.stringify(payload));
            assert.deepEqual(saved(w).trace.exclude, { ...EXCLUDE, ...payload.trace?.exclude });
        });
    }
});

test("config-write takes trace.names from the payload, and a list it leaves out stays", () => world((w) => {
    w.write("data/config.jsonc", { trace: { names: false, exclude: EXCLUDE } });
    assert.equal(run(w, "config-write", '{"trace":{"names":true}}').status, 0);
    assert.deepEqual(saved(w).trace, { exclude: EXCLUDE, names: true });
}));

test("a config that can't be read keeps names off when a full payload replaces it", () => world((w) => {
    w.write("data/config.jsonc", '{"trace":{"names":false},}');
    assert.equal(run(w, "config-write", JSON.stringify({ trace: { exclude: NONE } })).status, 0);
    assert.equal(saved(w).trace.names, false);
}));

test("a full payload keeps names off unless the old value was usable and not false", () => {
    const full = JSON.stringify({ trace: { exclude: NONE } });
    for (const old of [{ trace: { names: "false" } }, { trace: { names: 0 } }, { trace: { names: null } }, { trace: { Names: false } },
        { trace: false }, "[]", "", { trace: { names: true, exclude: { agents: "x" } } }]) {
        world((w) => {
            w.write("data/config.jsonc", old);
            assert.equal(run(w, "config-write", full).status, 0);
            assert.equal(saved(w).trace.names, false, JSON.stringify(old));
        });
    }
    world((w) => {
        assert.equal(run(w, "config-write", full).status, 0);
        assert.equal(saved(w).trace.names, true, "no config yet");
    });
});

test("a full payload replaces a config with a bad list and keeps its trace.names false", () => world((w) => {
    w.write("data/config.jsonc", { trace: { names: false, exclude: { agents: "x" } } });
    const r = run(w, "config-write", JSON.stringify({ trace: { exclude: NONE } }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(saved(w).trace.names, false);
}));
