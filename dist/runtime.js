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
const fs = __importStar(require("fs"));
const os = require("os");
const path = __importStar(require("path"));
const { atomicWrite } = require("./atomicWrite.js");
const crypto = require("crypto");
function copyPathIfMissing(src, dest) {
    if (!fs.existsSync(src))
        return;
    const stat = fs.statSync(src);
    if (stat.isDirectory()) {
        fs.mkdirSync(dest, { recursive: true });
        for (const entry of fs.readdirSync(src)) {
            copyPathIfMissing(path.join(src, entry), path.join(dest, entry));
        }
        return;
    }
    // lstat: existsSync is false for a dangling link, and copying would write through it
    if (fs.lstatSync(dest, { throwIfNoEntry: false }))
        return;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
}
function readManifestName(manifestPath) {
    try {
        if (!fs.existsSync(manifestPath))
            return null;
        const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        return typeof manifest.name === "string" ? manifest.name : null;
    }
    catch {
        return null;
    }
}
function isMetamorphPluginDir(dir) {
    try {
        for (const manifestDir of [".claude-plugin", ".cursor-plugin", ".codex-plugin"]) {
            const name = readManifestName(path.join(dir, manifestDir, "plugin.json"));
            if (name === "metamorph")
                return true;
        }
        const pkgPath = path.join(dir, "package.json");
        if (fs.existsSync(pkgPath)) {
            const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
            if (pkg.name === "metamorph")
                return true;
        }
        return (fs.existsSync(path.join(dir, "dist", "index.js")) &&
            fs.existsSync(path.join(dir, "hooks", "hooks.json")));
    }
    catch {
        return false;
    }
}
function runtimeCandidates(pluginRoot) {
    // Only an installed plugin has its own older versions beside it; next to a clone lies anything.
    if (defaultDataRoot(pluginRoot) === pluginRoot)
        return [pluginRoot];
    const candidates = [];
    const parent = path.dirname(pluginRoot);
    try {
        const siblings = fs
            .readdirSync(parent, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => path.join(parent, entry.name))
            .filter((dir) => dir !== pluginRoot)
            .filter(isMetamorphPluginDir)
            .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
        candidates.push(...siblings);
    }
    catch {
        // Ignore; local plugin development may not have versioned cache siblings.
    }
    candidates.push(pluginRoot);
    return candidates;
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
    const home = homeDir();
    for (let current = realLocation(dir); !(home && isSameDir(current, home)); current = path.dirname(current)) {
        if ([".claude", ".cursor", ".codex"].some((name) => statOrNull(path.join(current, name))))
            return true;
        if (current === path.dirname(current))
            break;
    }
    return false;
}
// The hosts' own folders for installed plugins and their data. `marketplaces` beside them holds others' repositories.
// Compared as written: a link from a project into one of these must not count.
// There may be no home to ask for (no HOME and no account entry); nothing is then exempt as the user's.
function homeDir() {
    try {
        return os.homedir();
    }
    catch {
        return null;
    }
}
function isPluginStore(spelled) {
    const home = homeDir();
    if (home === null)
        return false;
    const stores = [".claude", ".cursor", ".codex"].flatMap((host) => [`${host}/plugins/data`, `${host}/plugins/cache`]);
    // The last two are where setup-cursor and setup-codex put their link.
    return [...stores, ".cursor/plugins/local", ".agents/plugins"].some((part) => {
        const dir = path.join(home, part);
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
    let cwd = workingDirectory();
    // A shell standing in the data folder itself is not a project.
    if (cwd && isInside(cwd, value) && !isPartOfProject(cwd))
        cwd = null;
    const projects = [
        process.env.CLAUDE_PROJECT_DIR,
        process.env.CURSOR_PROJECT_DIR,
        process.env.CLAUDE_CODE_PROJECT_DIR,
        cwd,
    ].filter((dir) => dir && dir.trim());
    // A "project" at or above the home folder would cover the user's own folders.
    const home = homeDir();
    return projects.some((dir) => !(home && isInside(home, dir)) && steps.some((step) => isInside(step, dir)))
        ? INSIDE_PROJECT
        : null;
}
function resolvePluginRoot() {
    // `||` so an empty value falls through, like the shell `:-` in hooks/hooks.json (keep the order in sync)
    const value = process.env.CLAUDE_PLUGIN_ROOT ||
        process.env.PLUGIN_ROOT ||
        process.env.CURSOR_PLUGIN_ROOT ||
        process.env.CODEX_PLUGIN_ROOT;
    if (!value)
        return OWN_ROOT;
    // Only the folder this program runs from: any other could bring its own settings and backups.
    if (!isSameDir(value, OWN_ROOT)) {
        console.error(`metamorph: ignoring plugin folder ${JSON.stringify(value)} because this program does not run from it; using ${OWN_ROOT}`);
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
    const name = ["CLAUDE_PLUGIN_DATA", "PLUGIN_DATA", "CURSOR_PLUGIN_DATA", "CODEX_PLUGIN_DATA"]
        .find((key) => process.env[key]); // empty counts as not set
    const explicit = name && process.env[name];
    const fallback = defaultDataRoot(pluginRoot);
    if (!explicit)
        return fallback;
    if (isSameDir(explicit, fallback))
        return path.resolve(fallback);
    const reason = refusal(explicit);
    // Never fall back silently: that would run with other settings than the ones asked for.
    if (reason) {
        const advice = reason === INSIDE_PROJECT ? "; start from another folder, or move the data folder" : "";
        throw new Error(`metamorph: refusing data folder ${JSON.stringify(explicit)} from ${name} because ${reason}${advice}`);
    }
    return path.resolve(explicit);
}
const isValidEntry = (e) => e && typeof e === "object" && typeof e.originalPath === "string" && typeof e.runId === "string" &&
    (typeof e.backupPath === "string" || e.backupPath === null);
const readEntries = (file) => {
    try {
        const m = JSON.parse(fs.readFileSync(file, "utf8"));
        return m && typeof m.entries === "object" && !Array.isArray(m.entries) ? m.entries ?? {} : {};
    }
    catch {
        return {};
    }
};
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
        fs.mkdirSync(path.dirname(unique), { recursive: true });
        fs.copyFileSync(entry.backupPath, unique, fs.constants.COPYFILE_EXCL);
        fs.chmodSync(unique, 0o600);
        return { ...entry, backupPath: unique };
    }
    catch {
        return entry; // source unreadable or copy failed: fail closed
    }
}
// Merge every candidate's manifest (each version dir ships an empty one, so "first wins" loses history).
// Existing data-root entries win; otherwise the newest timestamp per key (missing = oldest) wins.
function mergeManifests(dataRoot, existing, candidates) {
    const newBackups = path.join(dataRoot, "backups");
    const merged = { ...existing };
    const ts = (e) => Date.parse(e.timestamp) || 0;
    const fromCandidates = {};
    for (const candidate of candidates) {
        const oldBackups = path.join(candidate, "backups");
        for (const [key, e] of Object.entries(readEntries(path.join(oldBackups, "manifest.json")))) {
            if (!isValidEntry(e) || Object.hasOwn(existing, key))
                continue;
            const entry = rebaseEntry(e, oldBackups, newBackups);
            if (!fromCandidates[key] || ts(entry) > ts(fromCandidates[key]))
                fromCandidates[key] = entry;
        }
    }
    Object.assign(merged, fromCandidates);
    if (Object.keys(merged).length > 0)
        atomicWrite(path.join(newBackups, "manifest.json"), JSON.stringify({ entries: merged }, null, 2), { mode: 0o600 });
}
function ensurePersistentData(pluginRoot, dataRoot) {
    fs.mkdirSync(dataRoot, { recursive: true });
    if (path.resolve(pluginRoot) === path.resolve(dataRoot))
        return;
    // One-time migration from sibling version dirs; the marker stops deleted files resurrecting
    const marker = path.join(dataRoot, ".migrated");
    if (fs.existsSync(marker))
        return;
    const existingEntries = readEntries(path.join(dataRoot, "backups", "manifest.json"));
    const candidates = runtimeCandidates(pluginRoot);
    for (const candidate of candidates) {
        copyPathIfMissing(path.join(candidate, "config.jsonc"), path.join(dataRoot, "config.jsonc"));
        copyPathIfMissing(path.join(candidate, "data"), path.join(dataRoot, "data"));
        copyPathIfMissing(path.join(candidate, "suggestions"), path.join(dataRoot, "suggestions"));
        copyPathIfMissing(path.join(candidate, "backups"), path.join(dataRoot, "backups"));
        // report.md is always generated from analysis.json — never copy a stale bundle copy
    }
    mergeManifests(dataRoot, existingEntries, candidates);
    fs.writeFileSync(marker, new Date().toISOString(), "utf8");
}
//# sourceMappingURL=runtime.js.map