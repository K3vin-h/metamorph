"use strict";
const fs = require("fs");
const path = require("path");
const { confinePath } = require("../security.js");
const utils = require("../utils.js");

class TraceError extends Error {}
// Built when needed: the command in it is known only once the data folder is.
const usage = () => utils.usage("trace <session-id | path> [--port N]");

// A log that changed this recently belongs to an agent that may still be running.
const RUNNING_MS = 5 * 60 * 1000;
// A log does not change while a call is open, and a foreground command may take 10 minutes.
const OPEN_CALL_MS = 15 * 60 * 1000;
// loadLimits closes every log above 500 folders, so one more is enough.
const MAX_FOLDERS = 501;

const ID_RE = /^[0-9a-f][0-9a-f-]{7,35}$/i;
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
        throw new TraceError("No Claude Code sessions folder");
    }
    return dirs.flatMap((d) => sessionsIn(path.join(projectsRoot, d.name))
        .filter((f) => f.endsWith(".jsonl") && f.toLowerCase().startsWith(id.toLowerCase()))
        .map((f) => path.join(projectsRoot, d.name, f)));
}

// A log's real path -> the other paths this process was given for it. Rules must allow those too, also when the
// log is asked for again by the real path.
const GIVEN = new Map();

// Resolve a session ID (8+ characters) or a path to one readable log inside projectsRoot. No message quotes a folder
// or file name; a session ID is hex, so quoting the one asked for is safe.
function findSession(arg, projectsRoot) {
    if (!arg)
        throw new TraceError(usage());
    let candidate = path.resolve(arg);
    if (ID_RE.test(arg)) {
        const found = matchesById(arg, projectsRoot);
        if (found.length === 0)
            throw new TraceError(`No session starts with "${arg}"`);
        if (found.length > 1)
            throw new TraceError(`"${arg}" matches ${found.length} sessions. Pass the path of one.`);
        candidate = found[0];
    }
    const real = confinePath(candidate, [projectsRoot]);
    if (!real || !real.endsWith(".jsonl"))
        throw new TraceError("The session must be a .jsonl file inside Claude Code's projects folder");
    let stat;
    try {
        stat = fs.statSync(real);
        fs.accessSync(real, fs.constants.R_OK);
    }
    catch {
        throw new TraceError("Can't read the session file");
    }
    if (!stat.isFile())
        throw new TraceError("The session file is not a regular file");
    if (candidate !== real)
        GIVEN.set(real, (GIVEN.get(real) ?? new Set()).add(candidate));
    return real;
}

// A file of a session (its log, or one below its folder) as it is named under each path given for the log.
function givenNames(file) {
    return [...GIVEN].flatMap(([real, paths]) => {
        const folder = real.slice(0, -".jsonl".length);
        if (file === real)
            return [...paths];
        return file.startsWith(folder + path.sep)
            ? [...paths].map((given) => given.slice(0, -".jsonl".length) + file.slice(folder.length)) : [];
    });
}

// May a log be opened? Rules must allow its real path, the name Claude Code gives it, under projectsRoot as written,
// which may lie behind a link, and the paths it was given by. A log whose name can't be worked out may not.
function mayOpenByEveryName(mayOpenLog, projectsRoot) {
    let real = null;
    try {
        real = fs.realpathSync(projectsRoot);
    }
    catch {
        // Gone: nothing can be named.
    }
    return (file) => {
        const inside = real === null ? ".." : path.relative(real, file);
        return inside.split(path.sep)[0] !== ".." && [file, path.join(projectsRoot, inside), ...givenNames(file)]
            .every((name) => mayOpenLog(name));
    };
}

// The folders a session ran in, the first one first (undefined when it can't be told).The only read before the limits are known, because these
// folders decide which rules apply; nothing else is kept.
async function sessionFolders(mainFile) {
    // Required here: readSession.js requires this file.
    const { openSession, linesOf } = require("./readSession.js");
    const found = new Set();
    // A damaged or odd row before the first folder may have named another one.
    let isFirstUnknown = false;
    const handle = await openSession(mainFile);
    try {
        for await (const line of linesOf(handle)) {
            if (!line.trim())
                continue;
            let row;
            try {
                row = JSON.parse(line);
            }
            catch {
                row = null;
            }
            const isRow = typeof row === "object" && row !== null && !Array.isArray(row);
            const cwd = isRow ? row.cwd : undefined;
            if (typeof cwd === "string" && path.isAbsolute(cwd)) {
                if (found.size < MAX_FOLDERS)
                    found.add(cwd);
            }
            else
                isFirstUnknown ||= found.size === 0 && (!isRow || cwd !== undefined);
        }
    }
    finally {
        await handle.close();
    }
    return isFirstUnknown ? [undefined, ...found] : [...found];
}

module.exports = { findSession, sessionFolders, mayOpenByEveryName, RUNNING_MS, OPEN_CALL_MS, TraceError, usage };
