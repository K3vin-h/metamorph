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
const path = __importStar(require("path"));
const os = require("os");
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
// The program's own folder, whatever the environment says it is.
const OWN_ROOT = path.dirname(__dirname);
const inside = (dir, file) => {
    const rel = path.relative(dir, file);
    return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
};
// Links resolved as far as the path exists.
const real = (file) => {
    try {
        return fs.realpathSync(file);
    }
    catch {
        const up = path.dirname(file);
        return up === file ? file : path.join(real(up), path.basename(file));
    }
};
// The account's home folder, from the system: HOME is a variable that a project's settings can set.
const accountHome = () => {
    try {
        return os.userInfo().homedir || null;
    }
    catch {
        return null;
    }
};
// A deleted working directory holds nothing, and asking for it throws.
const workingDir = () => {
    try {
        return process.cwd();
    }
    catch {
        return null;
    }
};
// A project's settings can set env, so a folder it names must not be one the project can fill: relative, or
// inside the project. The program's own folder and the user's plugins folder are not the project's, and a
// project that is the user's home folder or lies above it holds the user's own folders.
function fromProject(dir) {
    if (!path.isAbsolute(dir))
        return true;
    const home = accountHome();
    const users = home ? [OWN_ROOT, path.join(home, ".claude", "plugins")] : [OWN_ROOT];
    if (users.some((root) => inside(real(root), real(dir))))
        return false;
    // Without case, as macOS compares names.
    const forms = [path.resolve(dir), real(dir)].map((form) => form.toLowerCase());
    const within = (root) => forms.some((form) => inside(root.toLowerCase(), form) || inside(real(root).toLowerCase(), form));
    return [workingDir(), process.env.CLAUDE_PROJECT_DIR].some((project) => project && !(home && inside(real(project), real(home))) && within(project));
}
// The plugin folder, decided once: everything that reads from it uses this.
function resolvePluginRoot() {
    const named = process.env.CLAUDE_PLUGIN_ROOT;
    if (!named || !fromProject(named))
        return named || OWN_ROOT;
    process.stderr.write("metamorph: ignored CLAUDE_PLUGIN_ROOT, which is relative or inside the project\n");
    return OWN_ROOT;
}
// The data folder that goes with a plugin folder.
function dataRootFor(pluginRoot) {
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
    const normal = dataRootFor(pluginRoot);
    // Claude Code's name only: a project's settings can set env, and another name would replace the user's settings.
    const explicit = process.env.CLAUDE_PLUGIN_DATA;
    const chosen = explicit || normal;
    const shown = chosen.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?");
    try {
        fs.statSync(chosen);
    }
    catch (err) {
        // A folder that is not there yet is fine; a loop of links can never be made.
        if (err.code === "ELOOP")
            throw new Error(`${explicit ? "CLAUDE_PLUGIN_DATA" : "the data folder"} is "${shown}", which is a loop of links: name a real folder`);
    }
    if (!explicit)
        return normal;
    if (!fromProject(explicit) || (path.isAbsolute(explicit) && real(explicit) === real(normal)))
        return explicit;
    // Going on with another folder would leave out the user's own deny rules without a word.
    throw new Error(`CLAUDE_PLUGIN_DATA is "${shown}", which is relative or inside the project: unset it, or name a folder outside the project`);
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
// Adds the plugin folder's manifest entries to the data folder's; an existing data-root entry wins.
function mergeManifest(dataRoot, existing, pluginRoot) {
    const oldBackups = path.join(pluginRoot, "backups");
    const newBackups = path.join(dataRoot, "backups");
    const merged = { ...existing };
    for (const [key, e] of Object.entries(readEntries(path.join(oldBackups, "manifest.json")))) {
        if (isValidEntry(e) && !Object.hasOwn(existing, key))
            merged[key] = rebaseEntry(e, oldBackups, newBackups);
    }
    if (Object.keys(merged).length > 0)
        atomicWrite(path.join(newBackups, "manifest.json"), JSON.stringify({ entries: merged }, null, 2), { mode: 0o600 });
}
function ensurePersistentData(pluginRoot, dataRoot) {
    fs.mkdirSync(dataRoot, { recursive: true });
    if (path.resolve(pluginRoot) === path.resolve(dataRoot))
        return;
    // One-time copy from the plugin's own folder, never from a neighbouring one; the marker stops
    // deleted files resurrecting.
    const marker = path.join(dataRoot, ".migrated");
    if (fs.existsSync(marker))
        return;
    const existingEntries = readEntries(path.join(dataRoot, "backups", "manifest.json"));
    // report.md is always generated from analysis.json — never copy a stale bundle copy
    for (const name of ["config.jsonc", "data", "suggestions", "backups"])
        copyPathIfMissing(path.join(pluginRoot, name), path.join(dataRoot, name));
    mergeManifest(dataRoot, existingEntries, pluginRoot);
    fs.writeFileSync(marker, new Date().toISOString(), "utf8");
}
//# sourceMappingURL=runtime.js.map