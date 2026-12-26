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
exports.updateCache = updateCache;
exports.updateCacheDetailed = updateCacheDetailed;
exports.readProfileCache = readProfileCache;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const os = __importStar(require("os"));
const crypto = __importStar(require("crypto"));
const atomicWrite_js_1 = require("../atomicWrite.js");
const fileLock_js_1 = require("../fileLock.js");
const config_js_1 = require("../config.js");
const transcriptParser_js_1 = require("./transcriptParser.js");
const hookErrors_js_1 = require("../hookErrors.js");
const cachePath = (pluginRoot) => path.join(pluginRoot, "data", "profile.json");
const MAX_CACHE_SESSIONS = 500;
const MAX_FAILED_SESSIONS = 200;
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
function readCache(pluginRoot) {
    const p = cachePath(pluginRoot);
    try {
        const raw = JSON.parse(fs.readFileSync(p, "utf8"));
        return {
            sessions: raw.sessions ?? {},
            failedSessions: raw.failedSessions ?? {},
            // Not a plain object -> treat as absent so the rebuild path runs
            fingerprints: isPlainObject(raw.fingerprints) ? raw.fingerprints : undefined,
            privacy: isPlainObject(raw.privacy) ? raw.privacy : undefined,
        };
    }
    catch (err) {
        // Set the corrupt file aside; the cache self-heals by re-parsing transcripts, and the copy is deleted after the rebuild (privacy)
        if (fs.existsSync(p)) {
            try {
                fs.renameSync(p, p + ".corrupt");
                (0, hookErrors_js_1.logHookError)(pluginRoot, "read-profile-cache", err);
            }
            catch { /* best-effort */ }
        }
        return { sessions: {}, failedSessions: {} };
    }
}
function trimOldest(record, max, timestampOf, onDrop) {
    const ids = Object.keys(record);
    if (ids.length <= max)
        return;
    const sorted = ids.sort((a, b) => timestampOf(record[a]).localeCompare(timestampOf(record[b])));
    for (const id of sorted.slice(0, ids.length - max)) {
        delete record[id];
        onDrop?.(id);
    }
}
function trimCache(cache) {
    trimOldest(cache.sessions, MAX_CACHE_SESSIONS, (s) => s?.capturedAt ?? "");
    trimOldest(cache.failedSessions ?? {}, MAX_FAILED_SESSIONS, (f) => f?.skippedAt ?? "", (id) => delete cache.fingerprints?.[id]);
}
function writeCache(pluginRoot, cache) {
    trimCache(cache);
    const p = cachePath(pluginRoot);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    (0, atomicWrite_js_1.atomicWrite)(p, JSON.stringify(cache, null, 2), { mode: 0o600 });
}
function recordParseFailure(cache, sessionId, err, pluginRoot, label) {
    if (!cache.failedSessions)
        cache.failedSessions = {};
    cache.failedSessions[sessionId] = {
        error: err instanceof Error ? err.message : String(err),
        skippedAt: new Date().toISOString(),
    };
    (0, hookErrors_js_1.logHookError)(pluginRoot, label, err);
}
function findTranscriptFiles(claudeRoot, pluginRoot) {
    const projectsDir = path.join(claudeRoot, "projects");
    const results = [];
    if (!fs.existsSync(projectsDir))
        return results;
    const projectDirs = fs.readdirSync(projectsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => path.join(projectsDir, d.name));
    for (const dir of projectDirs) {
        try {
            const files = fs.readdirSync(dir);
            for (const file of files) {
                if (file.endsWith(".jsonl") && !file.startsWith("subagent")) {
                    results.push({ sessionId: file.replace(".jsonl", ""), filePath: path.join(dir, file) });
                }
            }
        }
        catch (err) {
            (0, hookErrors_js_1.logHookError)(pluginRoot, `transcript-scan:${dir}`, err);
        }
    }
    return results;
}
function findCursorTranscripts(cursorRoot, pluginRoot) {
    const results = [];
    const projectsDir = path.join(cursorRoot, "projects");
    if (!fs.existsSync(projectsDir))
        return results;
    for (const projectEntry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
        if (!projectEntry.isDirectory())
            continue;
        const agentTranscriptsDir = path.join(projectsDir, projectEntry.name, "agent-transcripts");
        if (!fs.existsSync(agentTranscriptsDir))
            continue;
        for (const uuidEntry of fs.readdirSync(agentTranscriptsDir, { withFileTypes: true })) {
            if (!uuidEntry.isDirectory())
                continue;
            const transcriptFile = path.join(agentTranscriptsDir, uuidEntry.name, `${uuidEntry.name}.jsonl`);
            if (fs.existsSync(transcriptFile)) {
                results.push({ sessionId: `cursor-${uuidEntry.name}`, filePath: transcriptFile });
            }
        }
    }
    return results;
}
function findCodexTranscripts(codexRoot, pluginRoot) {
    const results = [];
    const sessionsDir = path.join(codexRoot, "sessions");
    if (!fs.existsSync(sessionsDir))
        return results;
    try {
        for (const yearEntry of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
            if (!yearEntry.isDirectory())
                continue;
            const yearDir = path.join(sessionsDir, yearEntry.name);
            for (const monthEntry of fs.readdirSync(yearDir, { withFileTypes: true })) {
                if (!monthEntry.isDirectory())
                    continue;
                const monthDir = path.join(yearDir, monthEntry.name);
                for (const dayEntry of fs.readdirSync(monthDir, { withFileTypes: true })) {
                    if (!dayEntry.isDirectory())
                        continue;
                    const dayDir = path.join(monthDir, dayEntry.name);
                    for (const file of fs.readdirSync(dayDir)) {
                        if (file.endsWith(".jsonl")) {
                            results.push({
                                sessionId: `codex-${file.replace(".jsonl", "")}`,
                                filePath: path.join(dayDir, file),
                            });
                        }
                    }
                }
            }
        }
    }
    catch (err) {
        (0, hookErrors_js_1.logHookError)(pluginRoot, "codex-transcript-scan", err);
    }
    return results;
}
function findSubagentTranscripts(claudeRoot) {
    const results = [];
    const projectsDir = path.join(claudeRoot, "projects");
    if (!fs.existsSync(projectsDir))
        return results;
    for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
        if (!entry.isDirectory())
            continue;
        const subagentDir = path.join(projectsDir, entry.name, "subagents");
        if (!fs.existsSync(subagentDir))
            continue;
        for (const file of fs.readdirSync(subagentDir)) {
            if (!file.endsWith(".jsonl"))
                continue;
            const callId = file.replace(/^agent-/, "").replace(".jsonl", "");
            results.push({ sessionId: `sub-${callId}`, filePath: path.join(subagentDir, file) });
        }
    }
    return results;
}
const sha = (v) => crypto.createHash("sha256").update(v).digest("hex");
function fingerprintOf(filePath) {
    try {
        const st = fs.statSync(filePath);
        return { path: filePath, mtimeMs: st.mtimeMs, size: st.size };
    }
    catch {
        return null;
    }
}
const sameFingerprint = (a, b) => !!a && !!b && a.path === b.path && a.mtimeMs === b.mtimeMs && a.size === b.size;
// Shared parse loop for every transcript source; postProcess runs before the profile is cached.
// Entries are { sessionId, filePath, fp }; unchanged fingerprints are skipped, changed files replace old data.
async function ingestTranscripts(cache, list, config, claudeRoot, pluginRoot, label, postProcess) {
    let added = 0;
    for (const { sessionId, filePath, fp } of list) {
        const known = cache.sessions[sessionId] || cache.failedSessions[sessionId];
        if (known && sameFingerprint(cache.fingerprints[sessionId], fp))
            continue;
        delete cache.sessions[sessionId];
        delete cache.failedSessions[sessionId];
        cache.fingerprints[sessionId] = fp;
        try {
            const profile = await (0, transcriptParser_js_1.parseTranscript)(filePath, sessionId, config.read.transcripts, config.read.denyGlobs, claudeRoot, pluginRoot);
            postProcess?.(profile, sessionId);
            cache.sessions[sessionId] = profile;
            added++;
        }
        catch (err) {
            recordParseFailure(cache, sessionId, err, pluginRoot, `${label}:${sessionId}`);
        }
    }
    return added;
}
// Bump when the shape of cached profiles changes; a mismatch rebuilds the cache and drops sessions whose transcripts
// are gone. Not bumped for the stricter scrubbing of private keys and vendor tokens: the changelog says how to clear old data.
const CACHE_SCHEMA_VERSION = 2;
const DERIVED_FILE = /^(improve-context-.*\.(?:json|txt)|patch-.*\.json|proposed-.*\.md|profile\.json\.corrupt|\.profile\.json\..*\.tmp)$/;
// Delete artifacts derived from the old (possibly less-private) cache data.
function purgeDerivedArtifacts(pluginRoot) {
    const targets = [
        [path.join(pluginRoot, "data"), DERIVED_FILE],
        // Pending suggestions (records and reviewed diffs) embed text derived from the old data
        [path.join(pluginRoot, "suggestions"), /\.(?:record\.json|diff)$/],
    ];
    for (const [dir, re] of targets) {
        let names = [];
        try {
            names = fs.readdirSync(dir);
        }
        catch { /* dir not created yet */ }
        for (const n of names) {
            if (!re.test(n))
                continue;
            try {
                fs.unlinkSync(path.join(dir, n));
            }
            catch (err) {
                (0, hookErrors_js_1.logHookError)(pluginRoot, "purge-derived", err);
            }
        }
    }
}
// Rank every known transcript (fresh scan, plus cached sessions the scan missed) by newest mtime and
// keep MAX_CACHE_SESSIONS. A missed scan never purges history: only the cap evicts.
function selectRecent(lists, cache) {
    const scanned = new Map();
    for (const [key, list] of Object.entries(lists)) {
        for (const e of list) {
            const fp = fingerprintOf(e.filePath);
            if (fp)
                scanned.set(e.sessionId, { key, entry: { ...e, fp }, mtimeMs: fp.mtimeMs });
        }
    }
    const ranked = [...scanned.entries()].map(([id, v]) => [id, v.mtimeMs]);
    for (const id of new Set([...Object.keys(cache.sessions), ...Object.keys(cache.failedSessions), ...Object.keys(cache.fingerprints)])) {
        if (!scanned.has(id))
            ranked.push([id, cache.fingerprints[id]?.mtimeMs ?? 0]);
    }
    ranked.sort((x, y) => y[1] - x[1]);
    const keep = new Set(ranked.slice(0, MAX_CACHE_SESSIONS).map(([id]) => id));
    const out = Object.fromEntries(Object.keys(lists).map((k) => [k, []]));
    for (const [id, v] of scanned) {
        if (keep.has(id))
            out[v.key].push(v.entry);
    }
    return { recent: out, keep };
}
async function updateCache(pluginRoot, claudeRoot, currentSessionId) {
    return (await updateCacheDetailed(pluginRoot, claudeRoot)).newSessions;
}
// Returns { newSessions, changed }: changed is true whenever the cache was written (new, changed,
// purged or failed sessions), so callers can refresh derived analysis even with zero new sessions.
async function updateCacheDetailed(pluginRoot, claudeRoot, opts = {}) {
    const lockPath = path.join(pluginRoot, "data", "profile.json.lock");
    // No holder can outlive the 60s hook, so 90s is safely stale
    try {
        return await (0, fileLock_js_1.withLock)(lockPath, () => updateCacheLocked(pluginRoot, claudeRoot), { timeoutMs: opts.lockTimeoutMs ?? 20000, staleMs: 90000 });
    }
    catch (err) {
        if (err?.code !== "ELOCKTIMEOUT")
            throw err;
        // The scan is global, so the next run picks everything up
        (0, hookErrors_js_1.logHookError)(pluginRoot, "profile-cache-lock", err);
        return { newSessions: 0, changed: false };
    }
}
async function updateCacheLocked(pluginRoot, claudeRoot) {
    const config = (0, config_js_1.loadConfig)(pluginRoot);
    const cache = readCache(pluginRoot);
    const privacy = {
        mode: config.read.transcripts,
        // bump when the same rules start denying more: what was cached under the old reading is rebuilt once
        denyHash: sha(JSON.stringify(config.read.denyGlobs) + "2"),
        mistakeTracking: config.read.mistakeTracking,
        schema: CACHE_SCHEMA_VERSION,
    };
    let dirty = false;
    // Old caches (no fingerprints) and caches built under other privacy settings are rebuilt
    if (!cache.fingerprints || JSON.stringify(cache.privacy) !== JSON.stringify(privacy)) {
        cache.sessions = {};
        cache.failedSessions = {};
        cache.fingerprints = {};
        cache.privacy = privacy;
        // Persist the cleared cache first so a killed rebuild cannot leave old data behind
        writeCache(pluginRoot, cache);
        purgeDerivedArtifacts(pluginRoot);
        dirty = true;
    }
    cache.fingerprints = cache.fingerprints ?? {};
    cache.privacy = privacy;
    const candidates = { main: findTranscriptFiles(claudeRoot, pluginRoot), sub: findSubagentTranscripts(claudeRoot) };
    if (config.read.trackCursor) {
        const cursorRoot = config.read.cursorRoot ?? path.join(os.homedir(), ".cursor");
        if (fs.existsSync(cursorRoot))
            candidates.cursor = findCursorTranscripts(cursorRoot, pluginRoot);
    }
    if (config.read.trackCodex) {
        const codexRoot = config.read.codexRoot ?? path.join(os.homedir(), ".codex");
        if (fs.existsSync(codexRoot))
            candidates.codex = findCodexTranscripts(codexRoot, pluginRoot);
    }
    const { recent, keep } = selectRecent(candidates, cache);
    const disabled = (id) => (!config.read.trackCursor && id.startsWith("cursor-")) || (!config.read.trackCodex && id.startsWith("codex-"));
    for (const id of new Set([...Object.keys(cache.sessions), ...Object.keys(cache.failedSessions), ...Object.keys(cache.fingerprints)])) {
        if (keep.has(id) && !disabled(id))
            continue;
        delete cache.sessions[id];
        delete cache.failedSessions[id];
        delete cache.fingerprints[id];
        dirty = true;
    }
    const failedBefore = JSON.stringify(Object.keys(cache.failedSessions).sort());
    let newSessions = 0;
    newSessions += await ingestTranscripts(cache, recent.main, config, claudeRoot, pluginRoot, "parse-transcript");
    const callIdToAgentType = {};
    for (const profile of Object.values(cache.sessions)) {
        if (!profile || !("agentCallMappings" in profile))
            continue;
        Object.assign(callIdToAgentType, profile.agentCallMappings);
    }
    newSessions += await ingestTranscripts(cache, recent.sub, config, claudeRoot, pluginRoot, "parse-subagent", (profile, sessionId) => {
        const agentType = callIdToAgentType[sessionId.slice("sub-".length)];
        if (!agentType)
            return;
        for (const ev of profile.toolCalls) {
            ev.agentId = agentType;
        }
        profile.agentInvocations[agentType] = (profile.agentInvocations[agentType] ?? 0) + 1;
    });
    if (recent.cursor)
        newSessions += await ingestTranscripts(cache, recent.cursor, config, claudeRoot, pluginRoot, "parse-cursor");
    if (recent.codex)
        newSessions += await ingestTranscripts(cache, recent.codex, config, claudeRoot, pluginRoot, "parse-codex");
    if (newSessions > 0 && config.read.mistakeTracking && config.read.transcripts !== "off") {
        await backfillMistakeEvents(pluginRoot, claudeRoot, cache, config.read.transcripts, config.read.denyGlobs);
    }
    if (newSessions > 0 || dirty || JSON.stringify(Object.keys(cache.failedSessions).sort()) !== failedBefore) {
        writeCache(pluginRoot, cache);
        return { newSessions, changed: true };
    }
    return { newSessions, changed: false };
}
async function backfillMistakeEvents(pluginRoot, claudeRoot, cache, mode, denyGlobs) {
    const { collectSessionMistakeEvents } = await Promise.resolve().then(() => __importStar(require("./mistakeParser.js")));
    for (const { sessionId, filePath } of findTranscriptFiles(claudeRoot, pluginRoot)) {
        const existing = cache.sessions[sessionId];
        if (!existing)
            continue;
        if (existing.mistakeEvents !== undefined)
            continue; // already backfilled
        existing.mistakeEvents = await collectSessionMistakeEvents(filePath, sessionId, mode, denyGlobs, claudeRoot);
    }
}
function readProfileCache(pluginRoot) {
    return readCache(pluginRoot);
}
//# sourceMappingURL=incrementalCache.js.map