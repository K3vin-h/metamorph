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
exports.resolveDataRoot = resolveDataRoot;
exports.ensurePersistentData = ensurePersistentData;
const fs = __importStar(require("fs"));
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
function resolveDataRoot(pluginRoot) {
    const explicit = process.env.CLAUDE_PLUGIN_DATA
        ?? process.env.PLUGIN_DATA
        ?? process.env.CURSOR_PLUGIN_DATA
        ?? process.env.CODEX_PLUGIN_DATA;
    if (explicit) return explicit;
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