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
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const os = __importStar(require("os"));
const security_js_1 = require("../security.js");
const permissions_js_1 = require("../permissions.js");
const utils_js_1 = require("../utils.js");
const hookErrors_js_1 = require("../hookErrors.js");
const atomicWrite_js_1 = require("../atomicWrite.js");
const fileLock_js_1 = require("../fileLock.js");
const crypto = __importStar(require("crypto"));
const isOutside = (rel) => rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel);
function manifestRelPath(confined, claudeRoot, projectRoot) {
    const relFromClaude = path.relative((0, permissions_js_1.realClaudeRoot)(claudeRoot), confined);
    if (!isOutside(relFromClaude))
        return relFromClaude;
    if (projectRoot) {
        // Canonical root for BOTH the hash and the relative path (confined is already a realpath)
        let canonical = projectRoot;
        try {
            canonical = fs.realpathSync(projectRoot);
        }
        catch { /* use as given */ }
        const relFromProject = path.relative(canonical, confined);
        if (!isOutside(relFromProject)) {
            // Namespace by project so two projects' ".claude/CLAUDE.md" never share a key/backup
            const hash = (0, security_js_1.sha256)(canonical).slice(0, 12);
            return path.join(`project-${hash}`, relFromProject);
        }
    }
    return confined;
}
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
        (0, hookErrors_js_1.logHookError)(pluginRoot, "read-manifest", `manifest.json corrupted — rollback history unavailable: ${err instanceof Error ? err.message : err}`);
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
    fs.mkdirSync(path.dirname(p), { recursive: true });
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
async function writeWithBackup(targetPath, proposedContent, runId, config, pluginRoot, opts = {}) {
    const claudeRoot = path.join(os.homedir(), ".claude");
    const projectRoot = (0, permissions_js_1.resolveProjectRoot)();
    const allowedRoots = [claudeRoot];
    if (projectRoot)
        allowedRoots.push(projectRoot);
    const confined = (0, security_js_1.confinePath)(targetPath, allowedRoots);
    if (!confined) {
        return { ok: false, error: `Path rejected: ${targetPath} is outside allowed roots or uses path traversal` };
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
    const relPath = manifestRelPath(confined, claudeRoot, projectRoot);
    // After an upgrade the same file may sit under an old-format key; adopt and migrate it
    let legacyKey = null;
    let existingEntry = manifest.entries[relPath];
    if (!existingEntry) {
        const hit = Object.entries(manifest.entries).find(([, e]) => e.originalPath === confined);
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
            return { ok: false, error: `Target changed since it was verified; refusing to write ${confined}. Re-run prepare.` };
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
    let backupPath = null;
    if (existed) {
        const backupDir = path.join(pluginRoot, "backups", path.dirname(relPath));
        fs.mkdirSync(backupDir, { recursive: true });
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
    const changed = "The file changed while metamorph was writing, so nothing was written";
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
    return { ok: true, message: `Written: ${relPath}` };
}
//# sourceMappingURL=writer.js.map