"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolvePluginRoot = resolvePluginRoot;
exports.resolveDataRoot = resolveDataRoot;
exports.ensurePersistentData = ensurePersistentData;
exports.missingSettingsNote = missingSettingsNote;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const os = require("os");
const { atomicWrite } = require("./atomicWrite.js");
const { withLock } = require("./fileLock.js");
const crypto = require("crypto");
// What metamorph makes in the data folder is for the user alone, whatever the umask and the plugin's own files say.
const makeFolder = (dir) => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
function copyPathIfMissing(src, dest, skip) {
    if (src === skip || !fs.existsSync(src))
        return;
    const stat = fs.statSync(src);
    if (stat.isDirectory()) {
        makeFolder(dest);
        for (const entry of fs.readdirSync(src)) {
            copyPathIfMissing(path.join(src, entry), path.join(dest, entry), skip);
        }
        return;
    }
    // lstat: existsSync is false for a dangling link, and copying would write through it
    if (fs.lstatSync(dest, { throwIfNoEntry: false }))
        return;
    makeFolder(path.dirname(dest));
    // Whole or not at all, so that an interrupted copy is not taken for the file at the next run; and never over
    // a file that appeared meanwhile
    const taken = new Error("already there");
    try {
        atomicWrite(dest, fs.readFileSync(src), { mode: stat.mode & 0o700, beforeRename: () => {
                if (fs.lstatSync(dest, { throwIfNoEntry: false }))
                    throw taken;
            } });
    }
    catch (err) {
        if (err !== taken)
            throw Object.assign(err, { dest });
    }
}
// A project's settings can set environment variables, so folders named there are checked before use.
const OWN_ROOT = path.dirname(__dirname);
// The real location of a path that may not exist yet, following dangling links too.
function realLocation(target, hops = 0) {
    try {
        return fs.realpathSync(target);
    }
    catch {
        const parent = path.dirname(target);
        if (parent === target || hops > 40)
            return target;
        const here = path.join(realLocation(parent, hops), path.basename(target));
        try {
            return realLocation(path.resolve(path.dirname(here), fs.readlinkSync(here)), hops + 1);
        }
        catch {
            return here;
        }
    }
}
function statOrNull(target) {
    try {
        return fs.statSync(target);
    }
    catch {
        return null;
    }
}
// Compares files, not names, so letter case on a case-insensitive disk cannot get around it.
function isSameDir(a, b) {
    const x = statOrNull(a);
    const y = statOrNull(b);
    if (x && y)
        return x.dev === y.dev && x.ino === y.ino;
    try {
        return realLocation(path.resolve(a)) === realLocation(path.resolve(b));
    }
    catch {
        return false; // a relative name and the working directory is gone
    }
}
function isInside(target, dir) {
    for (let current = realLocation(path.resolve(target));; current = path.dirname(current)) {
        if (isSameDir(current, dir))
            return true;
        if (current === path.dirname(current))
            return false;
    }
}
const INSIDE_PROJECT = "it is inside the current project";
function workingDirectory() {
    try {
        return process.cwd();
    }
    catch {
        return null; // deleted, e.g. a git worktree removed before the session ended
    }
}
function isLinkLoop(target) {
    try {
        fs.statSync(target);
    }
    catch (err) {
        return err.code === "ELOOP";
    }
    return false;
}
// Settings that could plant a variable live in one of these, in the project folder or above the cwd.
function isPartOfProject(dir) {
    for (let current = realLocation(dir); !isSameDir(current, os.homedir()); current = path.dirname(current)) {
        if (statOrNull(path.join(current, ".claude")))
            return true;
        if (current === path.dirname(current))
            break;
    }
    return false;
}
// Claude Code's own folders for installed plugins and their data. `marketplaces` beside them holds others' repositories.
// Compared as written: a link from a project into one of these must not count.
function isPluginStore(spelled) {
    return ["data", "cache"].some((part) => {
        const dir = path.join(os.homedir(), ".claude", "plugins", part);
        return [dir, realLocation(dir)].some((store) => spelled.startsWith(store + path.sep));
    });
}
// Why a folder taken from the environment must not be used, or null.
function refusal(value) {
    if (!path.isAbsolute(value))
        return "it is a relative path";
    if (isLinkLoop(value))
        return "it is a loop of links";
    const spelled = path.resolve(value);
    if (isPluginStore(spelled))
        return null;
    // Every step of the path as written counts: a link in the project can point elsewhere.
    const steps = [spelled];
    while (path.dirname(steps[0]) !== steps[0])
        steps.unshift(path.dirname(steps[0]));
    // All are checked: a project's settings can set these variables too (names as in resolveProjectRoot).
    const standing = workingDirectory();
    let cwd = standing;
    // A shell standing in the data folder itself is not a project.
    if (cwd && isInside(cwd, value) && !isPartOfProject(cwd))
        cwd = null;
    const projects = [
        process.env.CLAUDE_PROJECT_DIR,
        process.env.CLAUDE_CODE_PROJECT_DIR,
        cwd,
    ].filter(Boolean);
    // A "project" at or above the home folder would cover the user's own folders.
    // A deleted working folder cannot say which project it was in: any marked one on the way counts.
    return (standing === null && steps.some(isPartOfProject))
        || projects.some((dir) => !isInside(os.homedir(), dir) && steps.some((step) => isInside(step, dir)))
        ? INSIDE_PROJECT
        : null;
}
// For a message: nothing that could steer the terminal or reorder the line.
const clean = (value) => String(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?");
exports.clean = clean;
exports.workingDirectory = workingDirectory;
exports.defaultDataRoot = defaultDataRoot;
const shown = (value) => JSON.stringify(clean(value));
function resolvePluginRoot() {
    const value = process.env.CLAUDE_PLUGIN_ROOT;
    if (!value)
        return OWN_ROOT;
    // Only the folder this program runs from: any other could bring its own settings and backups.
    if (!isSameDir(value, OWN_ROOT)) {
        console.error(`metamorph: ignoring plugin folder ${shown(value)} because this program does not run from it; using ${OWN_ROOT}`);
        return OWN_ROOT;
    }
    // Keep the value's spelling (linked and cache installs), unless it would derive a data folder in the project.
    const spelled = path.resolve(path.isAbsolute(value) ? value : OWN_ROOT);
    const data = defaultDataRoot(spelled);
    return isSameDir(spelled, OWN_ROOT) && !refusal(spelled) && !refusal(data) ? spelled : OWN_ROOT;
}
function defaultDataRoot(pluginRoot) {
    // Auto-discover: plugins/cache/{publisher}/{name}/{version}/ → plugins/data/{publisher}-{name}/
    const parts = path.resolve(pluginRoot).split(path.sep);
    const cacheIdx = parts.lastIndexOf('cache');
    if (cacheIdx >= 0 && cacheIdx + 3 < parts.length) {
        const publisher = parts[cacheIdx + 1];
        const name = parts[cacheIdx + 2];
        const dataDir = [...parts.slice(0, cacheIdx), 'data', `${publisher}-${name}`].join(path.sep);
        return dataDir; // ensurePersistentData creates it; never strand history in a version dir
    }
    return pluginRoot;
}
function resolveDataRoot(pluginRoot) {
    // Claude Code's name only: a project's settings can set env, and another name would replace the user's settings.
    const explicit = process.env.CLAUDE_PLUGIN_DATA;
    const fallback = defaultDataRoot(pluginRoot);
    if (!explicit) {
        if (isLinkLoop(fallback))
            throw new Error(`refusing the data folder ${shown(fallback)} because it is a loop of links`);
        return fallback;
    }
    if (isSameDir(explicit, fallback))
        return path.resolve(fallback);
    const reason = refusal(explicit);
    // Never fall back silently: that would run with other settings than the ones asked for.
    if (reason) {
        const advice = reason === INSIDE_PROJECT ? "; start from another folder, or move the data folder" : "";
        throw new Error(`refusing data folder ${shown(explicit)} from CLAUDE_PLUGIN_DATA because ${reason}${advice}`);
    }
    return path.resolve(explicit);
}
// For the commands that only read: a named data folder without settings means the defaults, so say so.
function missingSettingsNote(pluginRoot, dataRoot) {
    if (!process.env.CLAUDE_PLUGIN_DATA || isSameDir(dataRoot, defaultDataRoot(pluginRoot)) || statOrNull(path.join(dataRoot, "config.jsonc")))
        return null;
    return `metamorph: no config.jsonc in ${shown(dataRoot)} (CLAUDE_PLUGIN_DATA): no settings of yours were found there, so the defaults apply`;
}
const isValidEntry = (e) => e && typeof e === "object" && typeof e.originalPath === "string" && typeof e.runId === "string" &&
    (typeof e.backupPath === "string" || e.backupPath === null);
// Repoint a backup path from the old version dir to the copy in the data root (only when that copy exists).
function rebaseEntry(entry, oldBackups, newBackups) {
    if (typeof entry.backupPath !== "string")
        return entry;
    const rel = path.relative(path.resolve(oldBackups), path.resolve(entry.backupPath));
    if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
        return entry;
    const moved = path.join(newBackups, rel);
    try {
        const src = fs.readFileSync(entry.backupPath);
        // Old-format names are fixed, so a same-named file may belong to another version: point at it only
        // when the bytes are identical, else keep this entry's own bytes under a unique name.
        if (fs.existsSync(moved) && fs.readFileSync(moved).equals(src))
            return { ...entry, backupPath: moved };
        const unique = path.join(newBackups, `${rel.replace(/\.metamorph-bak$/, "")}.${Date.now()}-${crypto.randomBytes(4).toString("hex")}.metamorph-bak`);
        makeFolder(path.dirname(unique));
        fs.copyFileSync(entry.backupPath, unique, fs.constants.COPYFILE_EXCL);
        fs.chmodSync(unique, 0o600);
        return { ...entry, backupPath: unique };
    }
    catch {
        return entry; // source unreadable or copy failed: fail closed
    }
}
// The records of a list. `unreadable`: there is a file, but no records can be taken from it.
function readList(file) {
    let bytes;
    let entries;
    try {
        bytes = fs.readFileSync(file);
        entries = JSON.parse(bytes.toString("utf8"))?.entries;
    }
    catch (err) {
        return { file, bytes, valid: {}, left: 0, unreadable: err.code !== "ENOENT" };
    }
    if (!entries || typeof entries !== "object" || Array.isArray(entries))
        return { file, bytes, valid: {}, left: 0, unreadable: true };
    const valid = Object.fromEntries(Object.entries(entries).filter(([, e]) => isValidEntry(e)));
    return { file, bytes, valid, left: Object.keys(entries).length - Object.keys(valid).length, unreadable: false };
}
// Puts a damaged list's bytes in the data folder, once per content. Returns the copy's name, or null.
function keepCopy(bytes, backups) {
    // A list that could not be read leaves nothing to copy
    if (!bytes)
        return null;
    try {
        makeFolder(backups);
        const prefix = "manifest.json.corrupt-";
        const same = fs.readdirSync(backups).find((n) => n.startsWith(prefix) && fs.readFileSync(path.join(backups, n)).equals(bytes));
        if (same)
            return same;
        const name = `${prefix}${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
        atomicWrite(path.join(backups, name), bytes, { mode: 0o600 });
        return name;
    }
    catch {
        return null;
    }
}
// Adds the plugin folder's records to the data folder's list; an existing data-root record wins. Each list is
// read once, here, so that under the lock nothing another process wrote is lost. `held`: try again next run.
function mergeLists(dataRoot, pluginRoot) {
    const newBackups = path.join(dataRoot, "backups");
    const oldBackups = path.join(pluginRoot, "backups");
    const [data, plugin] = [newBackups, oldBackups].map((dir) => readList(path.join(dir, "manifest.json")));
    const damaged = [data, plugin].filter((l) => l.unreadable || l.left)
        .map((l) => ({ ...l, copy: keepCopy(l.bytes, newBackups) }));
    // A list with damaged records is rewritten only once its bytes are safe
    const held = damaged.some((l) => l.unreadable || !l.copy);
    const added = held ? [] : Object.entries(plugin.valid).filter(([key]) => !Object.hasOwn(data.valid, key));
    if (added.length > 0) {
        const entries = { ...data.valid };
        for (const [key, e] of added)
            entries[key] = rebaseEntry(e, oldBackups, newBackups);
        atomicWrite(data.file, JSON.stringify({ entries }, null, 2), { mode: 0o600 });
    }
    // `left` counts records left out of the list now in use: none when that list was not written
    const report = damaged.map(({ file, left, copy }) => ({
        file, copy, held, left: !held && (file === plugin.file || added.length > 0) ? left : 0,
    }));
    return { held, report };
}
// Returns the damaged backup lists, for the caller to name
function ensurePersistentData(pluginRoot, dataRoot) {
    makeFolder(dataRoot);
    if (path.resolve(pluginRoot) === path.resolve(dataRoot))
        return [];
    // One-time copy from the plugin's own folder, never from a neighbouring one; the marker stops
    // deleted files resurrecting.
    const marker = path.join(dataRoot, ".migrated");
    if (fs.existsSync(marker))
        return [];
    const shipped = path.join(pluginRoot, "backups", "manifest.json");
    // report.md is always generated from analysis.json — never copy a stale bundle copy
    const copied = path.join(dataRoot, ".copied");
    if (!fs.existsSync(copied)) {
        // The list is not copied but merged: a copy would point into the plugin folder
        for (const name of ["config.jsonc", "data", "suggestions", "backups"])
            copyPathIfMissing(path.join(pluginRoot, name), path.join(dataRoot, name), shipped);
    }
    const merge = () => mergeLists(dataRoot, pluginRoot);
    const lock = path.join(dataRoot, "backups", ".manifest.lock");
    // Nothing is written without a list to bring in, so there is nothing to lock
    const { held, report } = fs.existsSync(shipped) ? withLock(lock, merge, { timeoutMs: 10000, staleMs: 30000 }) : merge();
    // The merge waits for a repair; the copy is done, so that what the user deletes stays deleted
    atomicWrite(held ? copied : marker, new Date().toISOString(), { mode: 0o600 });
    return report;
}
//# sourceMappingURL=runtime.js.map