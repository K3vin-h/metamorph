"use strict";
const fs = require("fs");
const path = require("path");
const { confinePath } = require("../security.js");
const utils = require("../utils.js");

class TraceError extends Error {}
// Built when needed: the command in it is known only once the data folder is.
const usage = () => utils.usage("trace <session-id | path> [--port N]");

const ID_RE = /^[0-9a-f][0-9a-f-]{7,35}$/i;
// File and folder names can carry terminal escape codes.
const printable = (value) => String(value).replace(/[\x00-\x1f\x7f-\x9f]/g, "?");

// A project folder that can't be listed is passed over.
function sessionsIn(dir) {
    try {
        return fs.readdirSync(dir);
    }
    catch {
        return [];
    }
}

function matchesById(id, projectsRoot) {
    let dirs = [];
    try {
        dirs = fs.readdirSync(projectsRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
    }
    catch {
        throw new TraceError(`No Claude Code sessions folder at ${printable(projectsRoot)}`);
    }
    return dirs.flatMap((d) => sessionsIn(path.join(projectsRoot, d.name))
        .filter((f) => f.endsWith(".jsonl") && f.toLowerCase().startsWith(id.toLowerCase()))
        .map((f) => path.join(projectsRoot, d.name, f)));
}

// Resolve a session ID (8+ characters) or a path to one readable log inside projectsRoot.
function findSession(arg, projectsRoot) {
    if (!arg)
        throw new TraceError(usage());
    let candidate = path.resolve(arg);
    if (ID_RE.test(arg)) {
        const found = matchesById(arg, projectsRoot);
        if (found.length === 0)
            throw new TraceError(`No session starts with "${printable(arg)}"`);
        if (found.length > 1)
            throw new TraceError(`"${printable(arg)}" matches ${found.length} sessions. Pass one path:\n${found.map(printable).join("\n")}`);
        candidate = found[0];
    }
    const real = confinePath(candidate, [projectsRoot]);
    if (!real || !real.endsWith(".jsonl"))
        throw new TraceError(`The session must be a .jsonl file inside ${printable(projectsRoot)}`);
    let stat;
    try {
        stat = fs.statSync(real);
        fs.accessSync(real, fs.constants.R_OK);
    }
    catch {
        throw new TraceError(`Can't read session file: ${printable(real)}`);
    }
    if (!stat.isFile())
        throw new TraceError(`Not a regular file: ${printable(real)}`);
    return real;
}

module.exports = { findSession, TraceError, usage };
