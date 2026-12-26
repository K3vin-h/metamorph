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
exports.rollbackList = rollbackList;
exports.rollbackFile = rollbackFile;
exports.rollbackRun = rollbackRun;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const security_js_1 = require("../security.js");
const permissions_js_1 = require("../permissions.js");
const writer_js_1 = require("./writer.js");
const config_js_1 = require("../config.js");
const limits_js_1 = require("../trace/limits.js");
const hookErrors_js_1 = require("../hookErrors.js");
const atomicWrite_js_1 = require("../atomicWrite.js");
const confineBackup = writer_js_1.confineBackup;
// Only "there is nothing at this path": an unreadable file is not a missing one
function isGone(p) {
    try {
        fs.lstatSync(p);
        return false;
    }
    catch (err) {
        return (0, hookErrors_js_1.isNodeError)(err, "ENOENT") || (0, hookErrors_js_1.isNodeError)(err, "ENOTDIR");
    }
}
const UNWRITABLE = ["EACCES", "EPERM", "EROFS", "ENOSPC"];
const CORRUPT_MSG = "Backup manifest is corrupt or unreadable; see the hook error log. A preserved copy may exist as manifest.json.corrupt-*.";
// confinePath also gives null when a folder on the way is gone or closed: then the nearest one
// that is there decides, so such a file is not called "outside"
function confineRecorded(p, roots) {
    const direct = (0, security_js_1.confinePath)(p, roots);
    if (direct)
        return direct;
    let existing = p;
    while (!fs.existsSync(existing) && existing !== path.dirname(existing))
        existing = path.dirname(existing);
    return !p.split(/[\\/]/).includes("..") && (0, security_js_1.confinePath)(existing, roots) ? p : null;
}
// The config folder itself may have moved and left a link: the same place in it is still this file
function isMoved(claudeRoot, recorded, confined) {
    const inRoot = path.relative(claudeRoot, recorded);
    return !inRoot.startsWith("..") && confined === path.join(fs.realpathSync(claudeRoot), inRoot);
}
// Names and paths come from the backup records: none may add a line or steer the terminal.
const { clean } = require("../runtime.js");
// status.failed is set when the list can't be read; status.damaged names a list whose records were not brought in
function rollbackList(pluginRoot, status = {}) {
    const loaded = (0, writer_js_1.loadManifest)(pluginRoot);
    if (loaded.corrupt) {
        status.failed = true;
        return CORRUPT_MSG;
    }
    const manifest = loaded.manifest;
    const listProject = (0, permissions_js_1.resolveProjectRoot)();
    const entries = Object.entries(manifest.entries);
    if (entries.length === 0) {
        if (!status.damaged)
            return "No backups available.";
        status.failed = true;
        return "No backups are listed, but a backup list is damaged, so there may be some that are not shown.";
    }
    const lines = ["Restorable backups:", ""];
    for (const [relPath, entry] of entries) {
        if (!entry.backupPath) {
            lines.push(`  ${clean(relPath)} [NEW FILE — no prior version to restore] · Run: ${clean(entry.runId)}`);
            continue;
        }
        const claudeRoot = (0, writer_js_1.owningRoot)(entry.originalPath);
        const confined = confineRecorded(entry.originalPath, [claudeRoot, ...(listProject ? [listProject] : [])]);
        let currentChecksum = "";
        let problem = !confined ? "OUTSIDE THIS PROJECT AND THE CLAUDE FOLDER — run from its project folder"
            : confined !== entry.originalPath && !isMoved(claudeRoot, entry.originalPath, confined) ? "REPLACED BY A LINK" : null;
        if (!problem) {
            try {
                currentChecksum = (0, security_js_1.sha256)(fs.readFileSync(entry.originalPath));
            }
            catch {
                problem = isGone(entry.originalPath) ? "ORIGINAL MISSING" : "ORIGINAL UNREADABLE";
            }
        }
        if (problem) {
            lines.push(`  ${clean(relPath)} [${problem}] — Run ID: ${clean(entry.runId)} @ ${clean(entry.timestamp)}`);
            continue;
        }
        const status = currentChecksum === entry.writtenChecksum
            ? "clean (no manual edits)"
            : "DIVERGED (changed since metamorph wrote it; rollback will not overwrite it)";
        lines.push(`  ${clean(relPath)}`);
        lines.push(`    Run: ${clean(entry.runId)} · ${clean(entry.timestamp)}`);
        lines.push(`    Status: ${status}`);
    }
    return lines.join("\n");
}
// expect ({ runId, backupPath }) is verified under the lock so a concurrent write cannot swap the entry.
async function rollbackFile(pluginRoot, filePath, expect) {
    let result;
    try {
        result = await (0, writer_js_1.withManifestLock)(pluginRoot, () => rollbackFileLocked(pluginRoot, filePath, expect));
    }
    catch (err) {
        // The lock in the backups folder comes first, so a folder that can't be written stops here
        if (!UNWRITABLE.includes(err.code))
            throw err;
        result = { ok: false, error: `Not restored: could not use ${err.path ?? pluginRoot} (${err.code}). Nothing was changed.` };
    }
    return result.ok ? { ...result, message: clean(result.message) } : { ...result, error: clean(result.error) };
}
// A config that can't be read for certain leaves only the built-in confinement: roots, agent and skill files.
function undoConfig(pluginRoot) {
    try {
        return (0, config_js_1.readConfigForUpdate)(pluginRoot, pluginRoot, false);
    }
    catch {
        const kept = (0, config_js_1.loadConfig)(pluginRoot);
        return { ...kept, write: { ...kept.write, allow: [] } };
    }
}
function rollbackFileLocked(pluginRoot, filePath, expect) {
    const loaded = (0, writer_js_1.loadManifest)(pluginRoot);
    if (loaded.corrupt) {
        return { ok: false, error: "Backup manifest is corrupt or unreadable; refusing to restore. See the hook error log." };
    }
    const manifest = loaded.manifest;
    const config = undoConfig(pluginRoot);
    let relPath = filePath;
    // A relative input is resolved against the project root first, so another project's bare key cannot shadow it
    const relativeFirst = !path.isAbsolute(filePath) && (0, permissions_js_1.resolveProjectRoot)() !== null;
    let entry = relativeFirst ? undefined : manifest.entries[relPath];
    if (!entry) {
        const roots = [(0, limits_js_1.configRoot)(), (0, limits_js_1.configRoot)({}), ...((0, permissions_js_1.resolveProjectRoot)() ? [(0, permissions_js_1.resolveProjectRoot)()] : [])];
        // A relative path is tried against the project root, then confined; the match must be exact
        const projectRoot0 = (0, permissions_js_1.resolveProjectRoot)();
        const asAbs = projectRoot0 && !path.isAbsolute(filePath) ? path.resolve(projectRoot0, filePath) : filePath;
        const canonical = (0, security_js_1.confinePath)(asAbs, roots);
        const exact = Object.entries(manifest.entries).filter(([, v]) => v.originalPath === filePath || (canonical !== null && v.originalPath === canonical));
        // Several entries for one file (e.g. old- and new-format keys): newest wins
        exact.sort((a, b) => (Date.parse(b[1].timestamp) || 0) - (Date.parse(a[1].timestamp) || 0));
        if (exact.length > 0) {
            relPath = exact[0][0];
            entry = exact[0][1];
        }
        else if (relativeFirst) {
            entry = manifest.entries[relPath];
        }
    }
    if (!entry) {
        // Same-named files are only hints: restoring another file's backup would destroy its edits
        const hints = Object.keys(manifest.entries).filter((k) => path.basename(k) === path.basename(filePath));
        return { ok: false, error: `No backup found for: ${filePath}` + (hints.length ? `. Entries with the same file name (use the exact key): ${hints.join(", ")}` : "") };
    }
    if (expect && (entry.runId !== expect.runId || entry.backupPath !== expect.backupPath)) {
        return { ok: false, error: `Skipped ${relPath}: entry changed during rollback.` };
    }
    if (!entry.backupPath) {
        return { ok: false, error: `No backup for ${relPath} — metamorph created this file; delete it manually if needed.` };
    }
    const projectRoot = (0, permissions_js_1.resolveProjectRoot)();
    // The entry's own config folder only: a link into the other one stays rejected
    const claudeRoot = (0, writer_js_1.owningRoot)(entry.originalPath);
    const allowedRoots = [claudeRoot];
    if (projectRoot)
        allowedRoots.push(projectRoot);
    const confinedTarget = confineRecorded(entry.originalPath, allowedRoots);
    // Name the backup only if it is really one, so the user can restore by hand.
    const byHand = (lead) => {
        const kept = confineBackup(pluginRoot, entry.backupPath);
        return kept && !isGone(kept) ? `${lead}: ${entry.backupPath}` : "";
    };
    if (!confinedTarget) {
        return { ok: false, error: `Restore rejected: the file is outside this project and the Claude folder (run this from its project folder): ${entry.originalPath}` };
    }
    if (confinedTarget !== entry.originalPath && !isMoved(claudeRoot, entry.originalPath, confinedTarget)) {
        return { ok: false, error: `Not restored: ${relPath}. ${entry.originalPath} now leads to another file: ${confinedTarget}. Nothing was changed.${byHand(" Copy what you want by hand")}` };
    }
    const perm = (0, permissions_js_1.checkWritePermission)(confinedTarget, config, claudeRoot, projectRoot, true);
    if (!perm.allowed) {
        return { ok: false, error: `Restore rejected: write permission denied (${perm.reason}) for ${relPath}${byHand(". The backup is kept")}` };
    }
    if (isGone(entry.backupPath)) {
        return { ok: false, error: `Backup file not found: ${entry.backupPath}. It may have been deleted externally.` };
    }
    const confinedBackup = confineBackup(pluginRoot, entry.backupPath);
    if (!confinedBackup) {
        return { ok: false, error: `Restore rejected: backup path is not a .metamorph-bak file inside the backups directory: ${entry.backupPath}` };
    }
    if (!(0, writer_js_1.belongs)(pluginRoot, relPath, entry)) {
        return { ok: false, error: `Restore rejected: the name, file and backup of this record do not belong together. The backup is kept: ${entry.backupPath}` };
    }
    let backupBytes;
    try {
        backupBytes = fs.readFileSync(confinedBackup);
    }
    catch (err) {
        return { ok: false, error: `Cannot read the backup ${confinedBackup}: ${err instanceof Error ? err.message : err}` };
    }
    // The saved checksum settles whether the backup is intact; older records have none
    const checksum = entry.backupChecksum ?? null;
    if (checksum !== null) {
        if (!/^[0-9a-f]{64}$/.test(typeof checksum === "string" ? checksum : "")) {
            return { ok: false, error: `Not restored: ${relPath}. The backup cannot be verified: its saved checksum is unreadable. Nothing was changed. If it is what you want, copy it by hand: ${confinedBackup}` };
        }
        if ((0, security_js_1.sha256)(backupBytes) !== checksum) {
            return { ok: false, error: `Not restored: ${relPath}. The backup file appears corrupted: it does not match the checksum saved with it. Nothing was changed: ${confinedBackup}` };
        }
    }
    // Undo never overwrites anything but the exact bytes metamorph wrote: the rest is the user's
    let currentBytes = null;
    try {
        currentBytes = fs.readFileSync(confinedTarget);
    }
    catch (err) {
        if (!(0, hookErrors_js_1.isNodeError)(err, "ENOENT") && !(0, hookErrors_js_1.isNodeError)(err, "ENOTDIR")) {
            return { ok: false, error: `Cannot read current file before restore: ${err instanceof Error ? err.message : err}` };
        }
    }
    const kept = `Not restored: ${relPath} changed since metamorph wrote it, or its record can't tell. The backup is kept, so you can copy what you want from it by hand: ${confinedBackup}`;
    // Already equal to the backup (an earlier restore could not drop the record): nothing to write
    if (!currentBytes?.equals(backupBytes)) {
        if (currentBytes === null || (0, security_js_1.sha256)(currentBytes) !== entry.writtenChecksum)
            return { ok: false, error: kept };
        try {
            // shortcut: a save between this re-read and the rename is still lost; closing that needs a lock editors honor
            (0, atomicWrite_js_1.atomicWrite)(confinedTarget, backupBytes, { beforeRename: () => {
                    if (!fs.lstatSync(confinedTarget, { throwIfNoEntry: false })?.isFile() || (0, security_js_1.sha256)(fs.readFileSync(confinedTarget)) !== entry.writtenChecksum)
                        throw new Error(kept);
                } });
        }
        catch (err) {
            if (UNWRITABLE.includes(err.code))
                return { ok: false, error: `Not restored: ${relPath}. Could not write ${confinedTarget} (${err.code}). Nothing was changed.` };
            return { ok: false, error: err.message === kept ? kept : `Failed to restore: ${err}` };
        }
    }
    delete manifest.entries[relPath];
    try {
        (0, writer_js_1.writeManifest)(pluginRoot, manifest);
    }
    catch (err) {
        (0, hookErrors_js_1.logHookError)(pluginRoot, "write-manifest", err);
        return { ok: false, error: `Restored ${relPath} but the manifest update failed: ${err instanceof Error ? err.message : err}` };
    }
    // Best-effort cleanup of the now-unreferenced backup (confinedBackup is inside backups/)
    if (!Object.values(manifest.entries).some((e) => e.backupPath && confineBackup(pluginRoot, e.backupPath) === confinedBackup)) {
        try {
            fs.unlinkSync(confinedBackup);
        }
        catch { /* ignore */ }
    }
    return { ok: true, message: `Restored: ${relPath} from backup (run ${entry.runId})` };
}
// status.failed is set when something that should have been restored was not
async function rollbackRun(pluginRoot, runId, status = {}) {
    const loaded = (0, writer_js_1.loadManifest)(pluginRoot);
    if (loaded.corrupt) {
        status.failed = true;
        return CORRUPT_MSG;
    }
    const manifest = loaded.manifest;
    const lines = [`Rollback for run: ${clean(runId)}`, ""];
    const runEntries = Object.entries(manifest.entries).filter(([, e]) => e.runId === runId);
    if (runEntries.length === 0) {
        status.failed = true;
        return `No backups found for run: ${clean(runId)}`;
    }
    for (const [relPath, entry] of runEntries) {
        if (!entry.backupPath) {
            lines.push(`  SKIP ${clean(relPath)} — new file, nothing to restore (metamorph created this file, so it never had a backup)`);
            continue;
        }
        if (isGone(entry.backupPath)) {
            status.failed = true;
            lines.push(`  SKIP ${clean(relPath)} — backup not found: ${clean(entry.backupPath)}`);
            continue;
        }
        // one file's failure must not hide the results of the others
        const result = await rollbackFile(pluginRoot, relPath, { runId: entry.runId, backupPath: entry.backupPath })
            .catch((err) => ({ ok: false, error: clean(err instanceof Error ? err.message : err) }));
        if (result.ok) {
            lines.push(`  OK   ${clean(relPath)} — restored`);
        }
        else {
            status.failed = true;
            lines.push(`  FAIL ${clean(relPath)} — ${result.error}`);
        }
    }
    return lines.join("\n");
}
//# sourceMappingURL=rollback.js.map