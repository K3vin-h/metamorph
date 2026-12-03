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
const os = __importStar(require("os"));
const security_js_1 = require("../security.js");
const permissions_js_1 = require("../permissions.js");
const writer_js_1 = require("./writer.js");
const config_js_1 = require("../config.js");
const hookErrors_js_1 = require("../hookErrors.js");
const atomicWrite_js_1 = require("../atomicWrite.js");
function validateBackupContent(content) {
    const fenceMatches = content.match(/^```/gm) ?? [];
    return fenceMatches.length % 2 === 0;
}
// Backups must live under <pluginRoot>/backups and end in .metamorph-bak
function confineBackup(pluginRoot, backupPath) {
    const confined = (0, security_js_1.confinePath)(backupPath, [path.join(pluginRoot, "backups")]);
    return confined && confined.endsWith(".metamorph-bak") ? confined : null;
}
const CORRUPT_MSG = "Backup manifest is corrupt or unreadable; see the hook error log. A preserved copy may exist as manifest.json.corrupt-*.";
function rollbackList(pluginRoot) {
    const loaded = (0, writer_js_1.loadManifest)(pluginRoot);
    if (loaded.corrupt)
        return CORRUPT_MSG;
    const manifest = loaded.manifest;
    const listRoots = [path.join(os.homedir(), ".claude")];
    const listProject = (0, permissions_js_1.resolveProjectRoot)();
    if (listProject)
        listRoots.push(listProject);
    const entries = Object.entries(manifest.entries);
    if (entries.length === 0)
        return "No backups available.";
    const lines = ["Restorable backups:", ""];
    for (const [relPath, entry] of entries) {
        if (!entry.backupPath) {
            lines.push(`  ${relPath} [NEW FILE — no prior version to restore] · Run: ${entry.runId}`);
            continue;
        }
        const confinedOriginal = (0, security_js_1.confinePath)(entry.originalPath, listRoots);
        let currentChecksum = "";
        try {
            if (!confinedOriginal)
                throw new Error("outside roots");
            const currentContent = fs.readFileSync(confinedOriginal, "utf8");
            currentChecksum = (0, security_js_1.sha256)(currentContent);
        }
        catch {
            lines.push(`  ${relPath} [ORIGINAL NOT FOUND] — Run ID: ${entry.runId} @ ${entry.timestamp}`);
            continue;
        }
        const status = currentChecksum === entry.writtenChecksum
            ? "clean (no manual edits)"
            : "DIVERGED (manual edits detected since metamorph write)";
        lines.push(`  ${relPath}`);
        lines.push(`    Run: ${entry.runId} · ${entry.timestamp}`);
        lines.push(`    Status: ${status}`);
    }
    return lines.join("\n");
}
async function rollbackFile(pluginRoot, filePath) {
    return (0, writer_js_1.withManifestLock)(pluginRoot, () => rollbackFileLocked(pluginRoot, filePath));
}
function rollbackFileLocked(pluginRoot, filePath) {
    const claudeRoot = path.join(os.homedir(), ".claude");
    const loaded = (0, writer_js_1.loadManifest)(pluginRoot);
    if (loaded.corrupt) {
        return { ok: false, error: "Backup manifest is corrupt or unreadable; refusing to restore. See the hook error log." };
    }
    const manifest = loaded.manifest;
    const config = (0, config_js_1.loadConfig)(pluginRoot);
    let relPath = filePath;
    let entry = manifest.entries[relPath];
    if (!entry) {
        const canonical = (0, security_js_1.confinePath)(filePath, [claudeRoot, ...((0, permissions_js_1.resolveProjectRoot)() ? [(0, permissions_js_1.resolveProjectRoot)()] : [])]);
        const exact = Object.entries(manifest.entries).filter(([, v]) => v.originalPath === filePath || (canonical !== null && v.originalPath === canonical));
        // Several entries for one file (e.g. old- and new-format keys): newest wins
        exact.sort((a, b) => (Date.parse(b[1].timestamp) || 0) - (Date.parse(a[1].timestamp) || 0));
        const matches = exact.length > 0
            ? exact.slice(0, 1)
            : Object.entries(manifest.entries).filter(([k]) => path.basename(k) === path.basename(filePath));
        if (matches.length > 1) {
            return {
                ok: false,
                error: `Ambiguous filename — use full path. Matches: ${matches.map(([k]) => k).join(", ")}`,
            };
        }
        if (matches.length === 1) {
            relPath = matches[0][0];
            entry = matches[0][1];
        }
    }
    if (!entry) {
        return { ok: false, error: `No backup found for: ${filePath}` };
    }
    if (!entry.backupPath) {
        return { ok: false, error: `No backup for ${relPath} — metamorph created this file; delete it manually if needed.` };
    }
    const projectRoot = (0, permissions_js_1.resolveProjectRoot)();
    const allowedRoots = [claudeRoot];
    if (projectRoot)
        allowedRoots.push(projectRoot);
    const confinedTarget = (0, security_js_1.confinePath)(entry.originalPath, allowedRoots);
    if (!confinedTarget) {
        return { ok: false, error: `Restore rejected: target path is outside allowed roots: ${entry.originalPath}` };
    }
    const perm = (0, permissions_js_1.checkWritePermission)(confinedTarget, config, claudeRoot, projectRoot);
    if (!perm.allowed) {
        return { ok: false, error: `Restore rejected: write permission denied (${perm.reason}) for ${relPath}` };
    }
    const confinedBackup = confineBackup(pluginRoot, entry.backupPath);
    if (!confinedBackup) {
        return { ok: false, error: `Restore rejected: backup path is not a .metamorph-bak file inside the backups directory: ${entry.backupPath}` };
    }
    if (!fs.existsSync(confinedBackup)) {
        return { ok: false, error: `Backup file not found: ${entry.backupPath}. It may have been deleted externally.` };
    }
    const backupBytes = fs.readFileSync(confinedBackup);
    const backupContent = backupBytes.toString("utf8");
    if (!validateBackupContent(backupContent)) {
        return { ok: false, error: `Backup file appears corrupted. Cannot restore safely.` };
    }
    try {
        const currentContent = fs.readFileSync(confinedTarget, "utf8");
        const currentChecksum = (0, security_js_1.sha256)(currentContent);
        if (currentChecksum !== entry.writtenChecksum) {
            console.warn(`[metamorph] Warning: ${relPath} has manual edits since metamorph's last write. ` +
                `Restoring backup will overwrite your manual changes.`);
        }
    }
    catch (err) {
        if (!(0, hookErrors_js_1.isNodeError)(err, "ENOENT")) {
            return { ok: false, error: `Cannot read current file before restore: ${err instanceof Error ? err.message : err}` };
        }
    }
    try {
        (0, atomicWrite_js_1.atomicWrite)(confinedTarget, backupBytes);
    }
    catch (err) {
        return { ok: false, error: `Failed to restore: ${err}` };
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
async function rollbackRun(pluginRoot, runId) {
    const loaded = (0, writer_js_1.loadManifest)(pluginRoot);
    if (loaded.corrupt)
        return CORRUPT_MSG;
    const manifest = loaded.manifest;
    const lines = [`Rollback for run: ${runId}`, ""];
    const runEntries = Object.entries(manifest.entries).filter(([, e]) => e.runId === runId);
    if (runEntries.length === 0) {
        return `No backups found for run: ${runId}`;
    }
    for (const [relPath, entry] of runEntries) {
        const confinedBackup = entry.backupPath ? confineBackup(pluginRoot, entry.backupPath) : null;
        if (!confinedBackup || !fs.existsSync(confinedBackup)) {
            lines.push(`  SKIP ${relPath} — backup not found (may have been superseded)`);
            continue;
        }
        const result = await rollbackFile(pluginRoot, relPath);
        if (result.ok) {
            lines.push(`  OK   ${relPath} — restored`);
        }
        else {
            lines.push(`  FAIL ${relPath} — ${result.error}`);
        }
    }
    return lines.join("\n");
}
//# sourceMappingURL=rollback.js.map