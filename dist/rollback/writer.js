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
exports.readManifest = readManifest;
exports.loadManifest = loadManifest;
exports.writeManifest = writeManifest;
exports.writeWithBackup = writeWithBackup;
exports.validateContent = validateContent;
exports.withManifestLock = withManifestLock;
exports.confineBackup = confineBackup;
exports.owningRoot = owningRoot;
exports.belongs = belongs;
exports.editRefusal = editRefusal;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const security_js_1 = require("../security.js");
const permissions_js_1 = require("../permissions.js");
const utils_js_1 = require("../utils.js");
const hookErrors_js_1 = require("../hookErrors.js");
const atomicWrite_js_1 = require("../atomicWrite.js");
const fileLock_js_1 = require("../fileLock.js");
const limits_js_1 = require("../trace/limits.js");
const frontmatterGuard_js_1 = require("../frontmatterGuard.js");
const crypto = __importStar(require("crypto"));
const isOutside = (rel) => rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel);
const realDir = (dir) => {
    try {
        return fs.realpathSync(dir);
    }
    catch {
        return dir;
    }
};
// v1 kept everything here, whatever CLAUDE_CONFIG_DIR says now
const v1Root = () => (0, limits_js_1.configRoot)({});
// The config folder a path belongs to, the deepest if nested. By the path's text, so a link cannot move it to the other one.
function owningRoot(recordedPath) {
    let best = (0, limits_js_1.configRoot)();
    let depth = 0;
    for (const resolve of [(d) => d, realDir]) {
        for (const root of [(0, limits_js_1.configRoot)(), v1Root()]) {
            const dir = resolve(root);
            if (dir.length > depth && !isOutside(path.relative(dir, recordedPath))) {
                best = root;
                depth = dir.length;
            }
        }
    }
    return best;
}
const shortHash = (text) => (0, security_js_1.sha256)(text).slice(0, 12);
// ~/.claude keeps v1's plain keys; another config folder's are namespaced like a project's
function manifestRelPath(confined, claudeRoot, projectRoot) {
    const canonicalClaude = realDir(claudeRoot);
    const relFromClaude = path.relative(canonicalClaude, confined);
    if (!isOutside(relFromClaude))
        return canonicalClaude === realDir(v1Root()) ? relFromClaude : path.join(`config-${shortHash(canonicalClaude)}`, relFromClaude);
    if (projectRoot) {
        // Canonical root for BOTH the hash and the relative path (confined is already a realpath)
        const canonical = realDir(projectRoot);
        const relFromProject = path.relative(canonical, confined);
        if (!isOutside(relFromProject)) {
            // Namespace by project so two projects' ".claude/CLAUDE.md" never share a key/backup
            return path.join(`project-${shortHash(canonical)}`, relFromProject);
        }
    }
    return confined;
}
// Do an entry's key, file and backup name belong together? Every key form any version has written is accepted:
// relative to ~/.claude or a project, "config-<hash>/", "project-<hash>/", the full path, each maybe under "file-<hash>/".
function belongs(pluginRoot, key, entry) {
    const file = entry.originalPath;
    if (entry.backupPath !== null) {
        const backups = path.join(pluginRoot, "backups");
        const found = confineBackup(pluginRoot, entry.backupPath);
        const name = found ? path.relative(realDir(backups), found) : path.relative(backups, entry.backupPath);
        // A unique write adds ".<time>-<hex>", and each migration adds one more
        if (name.replace(/(\.\d+-[0-9a-f]{8})*\.metamorph-bak$/, "") !== path.join(".", key))
            return false;
    }
    let core = key;
    const held = `file-${shortHash(file)}${path.sep}`;
    while (core.startsWith(held))
        core = core.slice(held.length);
    if (path.isAbsolute(core))
        return core === file;
    const hashed = /^(?:config|project)-([0-9a-f]{12})[\\/](.+)$/.exec(core);
    const rest = hashed ? hashed[2] : core;
    if (!file.endsWith(path.sep + rest))
        return false;
    const folder = file.slice(0, -(rest.length + 1));
    if (hashed)
        return shortHash(folder) === hashed[1];
    const project = (0, permissions_js_1.resolveProjectRoot)();
    return [v1Root(), ...(project ? [project] : [])].some((dir) => folder === dir || folder === realDir(dir));
}
// Why Claude Code's own permission rules stop a new write to these paths, or null. Undo does not ask.
// A file under ~/.claude also has that folder's rules when CLAUDE_CONFIG_DIR points elsewhere.
function editRefusal(pluginRoot, files) {
    try {
        const folders = [(0, permissions_js_1.resolveProjectRoot)() ?? process.cwd()];
        for (const root of [undefined, owningRoot(files[files.length - 1])]) {
            const limits = (0, limits_js_1.loadLimits)({ dataRoot: pluginRoot, pluginRoot, folders, editsOnly: true, root });
            if (!limits.contents)
                return UNCLEAR_RULES;
            if (!files.every((file) => limits.mayEdit(file)))
                return "Your Claude Code permission rules deny or ask before this edit, so metamorph does not make it";
        }
        return null;
    }
    catch {
        // unreadable is the same as unclear
        return UNCLEAR_RULES;
    }
}
const UNCLEAR_RULES = "Your Claude Code permission rules can't be read for certain, so metamorph changes nothing";
const manifestPath = (pluginRoot) => path.join(pluginRoot, "backups", "manifest.json");
function isValidManifest(m) {
    if (!m || typeof m !== "object" || Array.isArray(m))
        return false;
    if (!m.entries || typeof m.entries !== "object" || Array.isArray(m.entries))
        return false;
    return Object.values(m.entries).every((e) => e && typeof e === "object" &&
        typeof e.originalPath === "string" && typeof e.runId === "string" &&
        (typeof e.backupPath === "string" || e.backupPath === null));
}
// Returns { manifest, corrupt }. A missing file is an empty, healthy manifest.
function loadManifest(pluginRoot) {
    const p = manifestPath(pluginRoot);
    let raw;
    try {
        raw = fs.readFileSync(p, "utf8");
    }
    catch (err) {
        if ((0, hookErrors_js_1.isNodeError)(err, "ENOENT"))
            return { manifest: { entries: {} }, corrupt: false };
        (0, hookErrors_js_1.logHookError)(pluginRoot, "read-manifest", `manifest.json unreadable: ${err instanceof Error ? err.message : err}`);
        // I/O failure: fail closed but do NOT quarantine (the content may be fine)
        return { manifest: { entries: {} }, corrupt: true, ioError: true };
    }
    try {
        const parsed = JSON.parse(raw);
        if (isValidManifest(parsed))
            return { manifest: parsed, corrupt: false };
        throw new Error("unexpected manifest shape");
    }
    catch (err) {
        // Corrupt manifest = lost rollback history; surface it instead of failing silently
        // Fixed text for a parse failure: the parser's message can quote the file
        (0, hookErrors_js_1.logHookError)(pluginRoot, "read-manifest", `manifest.json corrupted — rollback history unavailable: ${err instanceof SyntaxError ? "not valid JSON" : err.message}`);
        return { manifest: { entries: {} }, corrupt: true };
    }
}
function readManifest(pluginRoot) {
    return loadManifest(pluginRoot).manifest;
}
// Moves a corrupt manifest aside (never overwritten) so history can be recovered by hand.
function quarantineManifest(pluginRoot) {
    const p = manifestPath(pluginRoot);
    const dest = `${p}.corrupt-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
    try {
        fs.renameSync(p, dest);
        return dest;
    }
    catch (err) {
        (0, hookErrors_js_1.logHookError)(pluginRoot, "quarantine-manifest", err);
        return null;
    }
}
function writeManifest(pluginRoot, manifest) {
    const p = manifestPath(pluginRoot);
    fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
    (0, atomicWrite_js_1.atomicWrite)(p, JSON.stringify(manifest, null, 2), { mode: 0o600 });
}
// Backups must live under <pluginRoot>/backups and end in .metamorph-bak
function confineBackup(pluginRoot, backupPath) {
    const confined = (0, security_js_1.confinePath)(backupPath, [path.join(pluginRoot, "backups")]);
    return confined && confined.endsWith(".metamorph-bak") ? confined : null;
}
// Serialises every manifest load -> modify -> write. Not reentrant: never call it from inside fn.
// Timeout/stale stay well under the 60s hook limit; a timeout returns ok:false and writes nothing.
function withManifestLock(pluginRoot, fn) {
    const lockPath = path.join(pluginRoot, "backups", ".manifest.lock");
    let held = false;
    try {
        return (0, fileLock_js_1.withLock)(lockPath, () => {
            held = true;
            return fn();
        }, { timeoutMs: 10000, staleMs: 30000 });
    }
    catch (err) {
        // Only a timeout while acquiring means nothing ran; one thrown inside fn must propagate
        if (held || !(0, hookErrors_js_1.isNodeError)(err, "ELOCKTIMEOUT"))
            throw err;
        return { ok: false, error: "Another metamorph process is updating the backup manifest; nothing was written. Retry shortly." };
    }
}
// Agents/skills/CLAUDE.md are KB-scale; anything near 1 MB is malformed or hostile
const MAX_CONTENT_BYTES = 1024 * 1024;
function validateContent(content) {
    if (Buffer.byteLength(content, "utf8") > MAX_CONTENT_BYTES) {
        return { ok: false, error: `Proposed content exceeds ${MAX_CONTENT_BYTES} bytes` };
    }
    // A leading BOM must not hide the frontmatter from validation
    const text = content.replace(/^\uFEFF/, "");
    const hasFrontmatter = /^---\s*\n[\s\S]*?\n---/.test(text);
    if (hasFrontmatter) {
        const fm = (0, utils_js_1.parseFrontmatter)(text);
        if (!fm.name || !fm.description) {
            return { ok: false, error: "Frontmatter missing required keys: name, description" };
        }
    }
    const fenceMatches = content.match(/^```/gm) ?? [];
    if (fenceMatches.length % 2 !== 0) {
        return { ok: false, error: "Unclosed code fence detected in proposed content" };
    }
    return { ok: true };
}
// opts.expectedSha: sha256 of the raw bytes the caller verified; a different file on disk aborts the write
// opts.v1Root: the target was recorded under ~/.claude before CLAUDE_CONFIG_DIR pointed elsewhere
async function writeWithBackup(targetPath, proposedContent, runId, config, pluginRoot, opts = {}) {
    const claudeRoot = opts.v1Root ? v1Root() : (0, limits_js_1.configRoot)();
    const projectRoot = (0, permissions_js_1.resolveProjectRoot)();
    const allowedRoots = [claudeRoot];
    if (projectRoot)
        allowedRoots.push(projectRoot);
    const confined = (0, security_js_1.confinePath)(targetPath, allowedRoots);
    if (!confined) {
        return { ok: false, error: `Path rejected: ${targetPath} is outside allowed roots or uses path traversal (${permissions_js_1.LINKED_OUT})` };
    }
    const perm = (0, permissions_js_1.checkWritePermission)(confined, config, claudeRoot, projectRoot);
    if (!perm.allowed) {
        return { ok: false, error: `Write permission denied: ${perm.reason} for ${confined}` };
    }
    const validation = validateContent(proposedContent);
    if (!validation.ok) {
        return { ok: false, error: `Validation failed: ${validation.error}` };
    }
    return withManifestLock(pluginRoot, () => {
    const loaded = loadManifest(pluginRoot);
    if (loaded.ioError) {
        return { ok: false, error: `Backup manifest ${manifestPath(pluginRoot)} could not be read; refusing to write. See the hook error log.` };
    }
    if (loaded.corrupt) {
        const kept = quarantineManifest(pluginRoot);
        return {
            ok: false,
            error: `Backup manifest is corrupt; refusing to write so rollback history is not silently lost.` +
                (kept ? ` Preserved as ${kept}. Retry to start a fresh history.` : ` Could not preserve it; inspect ${manifestPath(pluginRoot)}.`),
        };
    }
    const manifest = loaded.manifest;
    let relPath = manifestRelPath(confined, claudeRoot, projectRoot);
    // A key belongs to one file. One held by another file, or by a record that does not add up, keeps its entry
    // and backup; this file gets its own.
    const isOwn = (key, e) => e.originalPath === confined && belongs(pluginRoot, key, e);
    while (manifest.entries[relPath] && !isOwn(relPath, manifest.entries[relPath]))
        relPath = path.join(`file-${shortHash(confined)}`, relPath);
    // After an upgrade the same file may sit under an old-format key; adopt and migrate it
    let legacyKey = null;
    let existingEntry = manifest.entries[relPath];
    if (!existingEntry) {
        const hit = Object.entries(manifest.entries).find(([key, e]) => isOwn(key, e));
        if (hit) {
            legacyKey = hit[0];
            existingEntry = hit[1];
        }
    }
    let currentContent = "";
    let currentBytes = Buffer.alloc(0);
    let existed = true;
    try {
        currentBytes = fs.readFileSync(confined);
        currentContent = currentBytes.toString("utf8");
    }
    catch (err) {
        // Only ENOENT means "first write"; anything else must not be treated as a new file
        if (!(0, hookErrors_js_1.isNodeError)(err, "ENOENT")) {
            return { ok: false, error: `Cannot read current file ${confined}; aborting without changes: ${err instanceof Error ? err.message : err}` };
        }
        if (fs.lstatSync(confined, { throwIfNoEntry: false })?.isSymbolicLink()) {
            return { ok: false, error: `${confined} is a link that leads nowhere; nothing was written.` };
        }
        existed = false;
    }
    if (opts.expectedSha !== undefined) {
        const actual = existed ? crypto.createHash("sha256").update(currentBytes).digest("hex") : null;
        if (actual !== opts.expectedSha) {
            return { ok: false, error: `Target changed since it was verified; refusing to write ${confined}; ${require("../utils.js").NO_NEW}` };
        }
    }
    if (existingEntry && existed) {
        const currentChecksum = (0, security_js_1.sha256)(currentContent);
        if (currentChecksum !== existingEntry.writtenChecksum) {
            console.warn(`[metamorph] Warning: ${relPath} was manually edited since metamorph's last write. ` +
                `Treating your version as the new backup point.`);
        }
    }
    if (existed && (0, security_js_1.sha256)(currentContent) === (0, security_js_1.sha256)(proposedContent)) {
        return { ok: true, message: `Unchanged: ${relPath}` };
    }
    const refusal = (0, frontmatterGuard_js_1.frontmatterRefusal)(currentContent, proposedContent);
    if (refusal) {
        return { ok: false, error: `${refusal}: ${confined}` };
    }
    // Last before the change. Both names: a rule may be about the link that was given.
    const byRules = editRefusal(pluginRoot, [targetPath, confined]);
    if (byRules) {
        return { ok: false, error: `${byRules}: ${confined}` };
    }
    let backupPath = null;
    if (existed) {
        const backupDir = path.join(pluginRoot, "backups", path.dirname(relPath));
        fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
        // Unique per write: a retry or a quarantined manifest can never lose an older backup
        backupPath = path.join(pluginRoot, "backups", `${relPath}.${Date.now()}-${crypto.randomBytes(4).toString("hex")}.metamorph-bak`);
        try {
            (0, atomicWrite_js_1.atomicWrite)(backupPath, currentBytes, { mode: 0o600 });
        }
        catch (err) {
            return { ok: false, error: `Failed to write backup: ${err}` };
        }
    }
    const entry = {
        originalPath: confined,
        backupPath,
        existed,
        runId,
        timestamp: new Date().toISOString(),
        writtenChecksum: (0, security_js_1.sha256)(proposedContent),
        backupChecksum: existed ? (0, security_js_1.sha256)(currentBytes) : null,
    };
    // The bytes on disk now; null when nothing is there, undefined for a link or anything but a file
    const readNow = () => {
        try {
            if (!fs.lstatSync(confined).isFile())
                return undefined;
            return fs.readFileSync(confined);
        }
        catch (err) {
            if (!(0, hookErrors_js_1.isNodeError)(err, "ENOENT"))
                throw err;
            return null;
        }
    };
    // Again, right before the write: waiting for the lock and writing the backup took time
    const changed = "The file changed while metamorph was waiting, so nothing was written";
    const late = (0, security_js_1.confinePath)(targetPath, allowedRoots) !== confined
        || !(0, permissions_js_1.checkWritePermission)(confined, config, claudeRoot, projectRoot).allowed
        ? changed
        : editRefusal(pluginRoot, [targetPath, confined]);
    if (late) {
        removeBackup(backupPath);
        return { ok: false, error: `${late}: ${confined}` };
    }
    // shortcut: a save between this re-read and the rename is still lost; closing that needs a lock editors honor
    const beforeRename = () => {
        const now = readNow();
        if (existed ? !now?.equals(currentBytes) : now !== null)
            throw new Error(changed);
    };
    try {
        (0, atomicWrite_js_1.atomicWrite)(confined, proposedContent, { beforeRename });
    }
    catch (err) {
        removeBackup(backupPath);
        return { ok: false, error: err.message === changed ? `${changed}: ${confined}` : `Failed to write file: ${err}` };
    }
    manifest.entries[relPath] = entry;
    if (legacyKey)
        delete manifest.entries[legacyKey];
    try {
        writeManifest(pluginRoot, manifest);
    }
    catch (err) {
        (0, hookErrors_js_1.logHookError)(pluginRoot, "write-manifest", err);
        // Make ok:false truthful: undo the target write
        const reason = err instanceof Error ? err.message : err;
        // Only our own bytes are taken back: a save made since is the user's
        const stillOurs = () => readNow()?.equals(Buffer.from(proposedContent, "utf8"));
        const keep = () => {
            if (!stillOurs())
                throw new Error("the file changed since");
        };
        try {
            if (existed)
                (0, atomicWrite_js_1.atomicWrite)(confined, currentBytes, { beforeRename: keep });
            else {
                keep();
                fs.unlinkSync(confined);
            }
        }
        catch (undoErr) {
            // Judged by the file, not the error: the undo may fail before it looks. Unreadable counts as changed.
            let ours = false;
            try {
                ours = stillOurs();
            }
            catch { /* stays false */ }
            // A file changed since is the user's: never advise deleting it or restoring over it
            const next = !ours
                ? `; the file changed since, so it was left as it is.` + (backupPath ? ` The version from before metamorph's change is in backup ${backupPath}.` : "")
                : ` and the automatic undo failed (${undoErr}).` +
                    (backupPath ? ` Restore manually from backup ${backupPath}.` : " It is a new file; delete it manually.");
            return { ok: false, error: `File ${confined} was written but the manifest update failed (${reason})${next}` };
        }
        removeBackup(backupPath);
        return { ok: false, error: `Manifest update failed (${reason}); the write to ${confined} was undone.` };
    }
    // Manifest is durable: the superseded backups are no longer referenced
    if (existingEntry?.backupPath && existingEntry.backupPath !== backupPath) {
        const old = confineBackup(pluginRoot, existingEntry.backupPath);
        const stillUsed = Object.values(manifest.entries).some((e) => e.backupPath && confineBackup(pluginRoot, e.backupPath) === old);
        if (!stillUsed)
            removeBackup(existingEntry.backupPath);
    }
    return { ok: true, message: `Written: ${relPath}` };
    });
    function removeBackup(p) {
        if (!p)
            return;
        const safe = (0, security_js_1.confinePath)(p, [path.join(pluginRoot, "backups")]);
        if (!safe || !safe.endsWith(".metamorph-bak"))
            return;
        try {
            fs.unlinkSync(safe);
        }
        catch { /* ignore */ }
    }
}
//# sourceMappingURL=writer.js.map