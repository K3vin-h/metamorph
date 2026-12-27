"use strict";
const fs = require("fs");
const path = require("path");
const { confinePath } = require("../security.js");
const utils = require("../utils.js");

class TraceError extends Error {}
// Built when needed: the command in it is known only once the data folder is.
const usage = () => utils.usage("trace <session-id | path> [<other session>] [--port N]");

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

// Below projects/<folder>/<session>/subagents are the logs of its agents. One read as a session would pass by the
// exclusions of that session. Compared without case, for a disk that ignores it.
function isAgentLog(file, projectsRoot) {
    const parts = path.relative(projectsRoot, file).split(path.sep);
    return parts.length > 3 && parts[2].toLowerCase() === "subagents";
}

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
    // The path given and where it leads: a link can stand on either side of the folder.
    if (isAgentLog(candidate, path.resolve(projectsRoot)) || isAgentLog(real, fs.realpathSync(projectsRoot)))
        throw new TraceError("A subagent's log can't be opened as a session.");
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

// A path that leads nowhere for this user: no log can be reached by it.
const NOWHERE = new Set(["ENOENT", "ENOTDIR", "ELOOP", "ENAMETOOLONG", "EACCES", "EPERM"]);
function unlessNowhere(err) {
    if (!NOWHERE.has(err.code))
        throw err;
    return null;
}

// The file or folder a path leads to, however its names are spelled.
function identity(file) {
    try {
        const { dev, ino } = fs.statSync(file, { bigint: true });
        return `${dev}:${ino}`;
    }
    catch (err) {
        return unlessNowhere(err);
    }
}

// A full path: text, or bytes for one with a name that isn't UTF-8.
const joined = (folder, name) => typeof folder === "string" && typeof name === "string" ? path.join(folder, name)
    : Buffer.concat([Buffer.from(folder), Buffer.from(path.sep), Buffer.from(name)]);

// The links and folders in a folder, each named as text, or as bytes when the name isn't UTF-8.
function entriesOf(folder) {
    const isOdd = Buffer.isBuffer(folder);
    const read = isOdd ? [] : fs.readdirSync(folder, { withFileTypes: true });
    const found = read.filter((e) => !e.name.includes("\ufffd")).map((e) => [e.name, e]);
    // Such a name reads as another one, so it is looked at by its bytes.
    if (isOdd || found.length < read.length) {
        for (const raw of fs.readdirSync(folder, "buffer")) {
            const text = raw.toString();
            if (!isOdd && !text.includes("\ufffd"))
                continue;
            const name = Buffer.from(text).equals(raw) ? text : raw;
            const stat = fs.lstatSync(joined(folder, name), { throwIfNoEntry: false });
            if (stat)
                found.push([name, stat]);
        }
    }
    return { links: found.filter(([, e]) => e.isSymbolicLink()).map(([name]) => name),
        folders: found.filter(([, e]) => e.isDirectory()).map(([name]) => name) };
}

// A folder's entries, kept while its change times stay: a rules check is made for every agent of a session, and
// listing every project folder each time takes too long.
const LISTED = new Map();
// Younger than this, a second change could leave the times as they are.
const SETTLED_MS = 3000;
function listed(folder) {
    const look = () => {
        const { dev, ino, mtimeNs, ctimeNs } = fs.statSync(folder, { bigint: true });
        return { key: `${dev}:${ino}`, stamp: `${mtimeNs}:${ctimeNs}`, changed: Number(ctimeNs / 1000000n) };
    };
    const before = look();
    const kept = LISTED.get(before.key);
    if (kept?.stamp === before.stamp)
        return kept;
    const found = { stamp: before.stamp, ...entriesOf(folder) };
    const after = look();
    // Not kept when it changed, or was swapped, while it was read.
    const isSame = after.key === before.key && after.stamp === before.stamp;
    if (isSame && Date.now() - before.changed > SETTLED_MS)
        LISTED.set(before.key, found);
    return found;
}

// What a path is, and what each folder above it is -> what follows that one in the path.
function upFrom(file) {
    const found = new Map();
    for (let at = file;; at = path.dirname(at)) {
        const is = identity(at);
        if (is)
            found.set(is, path.relative(at, file));
        if (at === path.dirname(at))
            return found;
    }
}

function canSearch(folder) {
    try {
        fs.accessSync(folder, fs.constants.X_OK);
        return true;
    }
    catch {
        return false;
    }
}

// The links in a folder a link can be in. One that can be entered but not listed may hold any name, so that is an
// error.
function linksIn(folder) {
    try {
        return listed(folder).links;
    }
    catch (err) {
        if (err.code === "EACCES" && canSearch(folder))
            throw err;
        // Also a link to a file.
        unlessNowhere(err);
        return [];
    }
}

// Above these, no log is opened: each check costs time for every link and name.
const MAX_LINKS = 2000;
const MAX_NAMES = 64;

// The links in projects/ and in each of its folders, linked ones too, with what each leads to; `name` is relative to
// projects/, or null when it isn't UTF-8 and no rule can be asked about it. A link is another name for a log, and a
// lookup by ID never sees it. A link to projects/ or above it is not listed: it would list the same folders again.
// shortcut: links deeper than projects/<folder>/<name>, and names below a link to projects/ or above it, are not
// looked for; walk the tree if Claude Code makes them.
function linksBelow(projectsRoot) {
    const above = upFrom(fs.realpathSync(projectsRoot));
    const links = [];
    const under = (dir, n) => ({ full: joined(dir.full, n),
        name: dir.name !== null && typeof n === "string" ? path.join(dir.name, n) : null });
    // Every link counts, also one that leads nowhere: each costs a look.
    let looked = 0;
    const follow = (link) => {
        if (++looked > MAX_LINKS)
            throw new Error("too many links");
        const to = identity(link.full);
        if (to)
            links.push({ name: link.name, to });
        return to;
    };
    const top = { full: projectsRoot, name: "" };
    const entries = listed(projectsRoot);
    const folders = entries.folders.map((n) => under(top, n));
    // Listed once, however many links lead to it.
    const linked = new Map();
    for (const link of entries.links.map((n) => under(top, n))) {
        const to = follow(link);
        if (!to || above.has(to))
            continue;
        if (!linked.has(to))
            linked.set(to, linksIn(link.full));
        linked.get(to).forEach((n) => follow(under(link, n)));
    }
    folders.forEach((dir) => linksIn(dir.full).forEach((n) => follow(under(dir, n))));
    return links;
}

// The links, looked up once and only when asked for. A look that failed stays failed.
function linkScan(projectsRoot) {
    let links;
    return () => {
        if (links === undefined) {
            links = null;
            links = linksBelow(projectsRoot);
        }
        if (!links)
            throw new Error("the links could not be looked up");
        return links;
    };
}

// The names, relative to projects/, that the links give a file: through a link to it or to a folder above it, or to
// its session's main log.
function linkedNames(file, root, links) {
    if (links.length === 0)
        return [];
    // What a link may lead to -> what follows the link's name.
    const rest = new Map([...upFrom(file)].map(([to, tail]) => [to, { tail, isLog: false }]));
    const parts = path.relative(root, file).split(path.sep);
    const log = parts.length > 2 ? identity(path.join(root, parts[0], `${parts[1]}.jsonl`)) : null;
    if (log)
        rest.set(log, { tail: parts.slice(2).join(path.sep), isLog: true });
    const found = links.filter(({ to }) => rest.has(to));
    if (found.length > MAX_NAMES || found.some(({ name }) => name === null))
        throw new Error("the log has names that can't be asked about");
    return found.map(({ name, to }) => {
        const { tail, isLog } = rest.get(to);
        return path.join(isLog ? name.replace(/\.jsonl$/, "") : name, tail);
    });
}

// Every name of a log: its real path, the name Claude Code gives it, under projectsRoot as written, which may lie behind
// a link, the names links in projects/ give it, and the paths it was given by. null when one can't be worked out.
// `scan` is shared by the checks that may see the links as they were at one moment.
function everyName(projectsRoot, scan = linkScan(projectsRoot)) {
    let real = null;
    try {
        real = fs.realpathSync(projectsRoot);
    }
    catch {
        // Gone: nothing can be named.
    }
    return (file) => {
        const inside = real === null ? ".." : path.relative(real, file);
        if (inside.split(path.sep)[0] === "..")
            return null;
        let linked;
        try {
            linked = linkedNames(file, real, scan());
        }
        catch {
            return null;
        }
        const names = [inside, ...linked].flatMap((name) => [path.join(real, name), path.join(projectsRoot, name)]);
        return [...new Set([...names, ...givenNames(file)])];
    };
}

// May a log be opened? Rules must allow every name of it.
function mayOpenByEveryName(mayOpenLog, projectsRoot, scan) {
    const namesOf = everyName(projectsRoot, scan);
    return (file) => namesOf(file)?.every((name) => mayOpenLog(name)) ?? false;
}

const CWD_KEY = '"cwd"';
// Can this line name no folder but the known ones, each kept as :"<folder>"? Then it need not be parsed. Without a \u
// the key can only be written as it is, and a text right after it that is a known folder's is the whole value.
function addsNoFolder(line, known) {
    if (line.includes("\\u"))
        return false;
    for (let at = line.indexOf(CWD_KEY); at !== -1; at = line.indexOf(CWD_KEY, at + 1)) {
        const from = at + CWD_KEY.length;
        if (!known.has(line.slice(from, line.indexOf('"', from + 2) + 1)))
            return false;
    }
    return true;
}

// The folders a session ran in, the first one first (undefined when it can't be told). The only read before the limits
// are known, because these folders decide which rules apply; nothing else is kept. isExcluded is asked once about each
// folder, and nothing is read past the first one it says yes to.
async function sessionFolders(mainFile, isExcluded = () => false) {
    // Required here: readSession.js requires this file.
    const { openSession, linesOf } = require("./readSession.js");
    const found = new Set();
    const known = new Set();
    // A damaged or odd row before the first folder may have named another one.
    let isFirstUnknown = false;
    const handle = await openSession(mainFile);
    try {
        for await (const line of linesOf(handle)) {
            // Once there is a folder, a line only counts for another one.
            if (!line.trim() || (found.size > 0 && addsNoFolder(line, known)))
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
                if (!found.has(cwd)) {
                    // One that is not asked about could be excluded, or have rules of its own.
                    if (found.size === MAX_FOLDERS)
                        throw Object.assign(new TraceError("The session ran in too many folders"), { reason: "blocked" });
                    found.add(cwd);
                    known.add(`:${JSON.stringify(cwd)}`);
                    if (isExcluded(cwd))
                        break;
                }
            }
            else if (!isFirstUnknown && found.size === 0 && (!isRow || cwd !== undefined)) {
                isFirstUnknown = true;
                if (isExcluded(undefined))
                    break;
            }
        }
    }
    finally {
        await handle.close();
    }
    return isFirstUnknown ? [undefined, ...found] : [...found];
}

module.exports = { findSession, sessionFolders, everyName, mayOpenByEveryName, linkScan, RUNNING_MS, OPEN_CALL_MS, TraceError, usage };
