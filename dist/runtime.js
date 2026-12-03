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
    if (fs.existsSync(dest))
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
// A copied manifest still points into the old version dir; repoint entries whose backup file was copied.
function rebaseManifestBackups(manifestFile, oldBackups, newBackups) {
    try {
        const m = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
        let changed = false;
        for (const e of Object.values(m.entries ?? {})) {
            if (!e || typeof e.backupPath !== "string")
                continue;
            const rel = path.relative(path.resolve(oldBackups), path.resolve(e.backupPath));
            if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
                continue;
            const moved = path.join(newBackups, rel);
            if (fs.existsSync(moved)) {
                e.backupPath = moved;
                changed = true;
            }
        }
        if (changed)
            atomicWrite(manifestFile, JSON.stringify(m, null, 2), { mode: 0o600 });
    }
    catch {
        // Missing or malformed manifest: leave as copied; rollback fails closed.
    }
}
function ensurePersistentData(pluginRoot, dataRoot) {
    fs.mkdirSync(dataRoot, { recursive: true });
    if (path.resolve(pluginRoot) === path.resolve(dataRoot))
        return;
    // One-time migration from sibling version dirs; the marker stops deleted files resurrecting
    const marker = path.join(dataRoot, ".migrated");
    if (fs.existsSync(marker))
        return;
    for (const candidate of runtimeCandidates(pluginRoot)) {
        copyPathIfMissing(path.join(candidate, "config.jsonc"), path.join(dataRoot, "config.jsonc"));
        copyPathIfMissing(path.join(candidate, "data"), path.join(dataRoot, "data"));
        copyPathIfMissing(path.join(candidate, "suggestions"), path.join(dataRoot, "suggestions"));
        const newManifest = path.join(dataRoot, "backups", "manifest.json");
        const hadManifest = fs.existsSync(newManifest);
        copyPathIfMissing(path.join(candidate, "backups"), path.join(dataRoot, "backups"));
        if (!hadManifest)
            rebaseManifestBackups(newManifest, path.join(candidate, "backups"), path.join(dataRoot, "backups"));
        // report.md is always generated from analysis.json — never copy a stale bundle copy
    }
    fs.writeFileSync(marker, new Date().toISOString(), "utf8");
}
//# sourceMappingURL=runtime.js.map