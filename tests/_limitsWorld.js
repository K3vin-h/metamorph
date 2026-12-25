"use strict";
// Shared by the traceLimits tests. Not a test file (no "test" in the name).
const fs = require("fs");
const path = require("path");
const { mkTemp, rmTemp } = require("./_setup.js");
const { loadLimits } = require("../dist/trace/limits.js");
const { compileList, parseRule } = require("../dist/trace/rules.js");
const f = require("./_traceFixture.js");

const ID = f.SESSION_ID;

// A home, a repo and metamorph's own folders, all empty.
function world(run) {
    const top = mkTemp("mm-limits-");
    const at = (...names) => path.join(top, ...names);
    for (const dir of ["home/.claude/projects", "repo/.git/HEAD", "repo/src", "data", "plugin", "managed"])
        fs.mkdirSync(at(dir), { recursive: true });
    const w = {
        at,
        write(file, value) {
            fs.mkdirSync(path.dirname(at(file)), { recursive: true });
            fs.writeFileSync(at(file), typeof value === "string" ? value : JSON.stringify(value));
        },
        load: (more = {}) => loadLimits({ dataRoot: at("data"), pluginRoot: at("plugin"), folders: [at("repo")],
            sessionId: ID, root: at("home/.claude"), home: at("home"), managedDir: at("managed"), profileDirs: [],
            windowsDir: at("windows"), ...more }),
    };
    const done = () => rmTemp(top);
    let result;
    try {
        result = run(w);
    }
    catch (err) {
        done();
        throw err;
    }
    return result instanceof Promise ? result.finally(done) : done();
}
const deny = (...rules) => ({ permissions: { deny: rules } });
const ask = (...rules) => ({ permissions: { ask: rules } });
const live = (...rules) => ({ rules: rules.map(([behavior, rule, source = "cli"]) => ({ behavior, rule, source })), directories: [] });

// Does a deny list of Read rules cover this file?
const reads = (patterns, file, { slash = ["/work/app"], folders = ["/work/app"], home = "/home/k" } = {}) =>
    compileList(patterns.map((p) => parseRule(`Read(${p})`)).filter(Boolean), { slash, folders, home }).matches(file);

module.exports = { ID, ask, deny, live, reads, world };
