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
exports.filterTranscriptEvent = filterTranscriptEvent;
exports.isSkillReadDenied = isSkillReadDenied;
const crypto = __importStar(require("crypto"));
const path = __importStar(require("path"));
const security_js_1 = require("./security.js");
const permissions_js_1 = require("./permissions.js");
const skillPath_js_1 = require("./skillPath.js");
const COMMAND_CATEGORIES = ["git", "test", "build", "npm", "yarn", "pnpm", "docker", "python", "node"];
function detectCommandCategory(command) {
    const lower = command.toLowerCase();
    for (const cat of COMMAND_CATEGORIES) {
        if (lower.startsWith(cat + " ") || lower.startsWith(cat + "\n") || lower === cat) {
            return cat;
        }
    }
    return "other";
}
const EXT_SHAPE = /^\.[a-z0-9]{1,6}$/i;
function extOf(token) {
    const ext = path.extname(token);
    // Mixed-case extensions (".Q9z8") look like secret fragments, not file types
    return EXT_SHAPE.test(ext) && !(/[a-z]/.test(ext) && /[A-Z]/.test(ext)) ? ext.toLowerCase() : null;
}
// Only plain file-path-looking tokens count: never URLs, key=value or auth-looking text.
function extractFileExtensions(input) {
    const exts = new Set();
    const add = (t) => {
        const e = extOf(t);
        if (e)
            exts.add(e);
    };
    const filePath = input.file_path ?? input.path;
    if (typeof filePath === "string")
        add(filePath);
    else if (typeof input.command === "string") {
        for (const tok of input.command.split(/\s+/)) {
            if (tok && !tok.startsWith("-") && !/[:=]/.test(tok) && (0, security_js_1.scrubSecrets)(tok) === tok)
                add(tok.replace(/^["'`(]+|["'`);,]+$/g, ""));
        }
    }
    return [...exts];
}
function hashPathStem(filePath) {
    const stem = path.basename(filePath, path.extname(filePath));
    return crypto.createHash("sha256").update(stem).digest("hex").slice(0, 12);
}
function extractAgentId(input) {
    if (typeof input.subagent_type === "string")
        return input.subagent_type;
    return undefined;
}
function extractSkillId(input) {
    if (typeof input.skill === "string")
        return input.skill;
    return undefined;
}
function attachToolMetadata(event, toolName, input, filePath) {
    if ((0, skillPath_js_1.isAgentTool)(toolName)) {
        event.agentId = extractAgentId(input);
    }
    if (toolName === "Skill") {
        event.skillId = extractSkillId(input);
    }
    if (toolName === "Read" && typeof filePath === "string") {
        event.skillId = (0, skillPath_js_1.extractSkillIdFromPath)(filePath);
    }
}
const MAX_SCRUB_DEPTH = 6;
const MAX_SCRUB_CHARS = 20000;
// Recursively scrub strings in nested inputs; caps depth and total string size, tolerates cycles.
const SENSITIVE_KEY = /(^|[_-])(pass(word)?|passwd|secret|token|api[_-]?key|auth(orization)?|cookie|credentials?|private[_-]?key)$/i;
// camelCase keys (accessToken, dbPassword) are split into segments before matching
const isSensitiveKey = (k) => SENSITIVE_KEY.test(k) || SENSITIVE_KEY.test(k.replace(/([a-z0-9])([A-Z])/g, "$1_$2"));
function scrubValue(value, budget = { left: MAX_SCRUB_CHARS }, depth = 0, seen = new WeakSet()) {
    if (typeof value === "string") {
        // Scrub first, then clip: clipping first could leave a partial secret the patterns no longer match.
        // The pre-clip keeps scrubbing cheap for huge strings; its margin is far beyond what survives the final clip.
        const scrubbed = (0, security_js_1.scrubSecrets)(value.slice(0, Math.max(budget.left, 0) + 100000));
        const left = budget.left;
        budget.left -= value.length;
        return scrubbed.length > left ? scrubbed.slice(0, Math.max(left, 0)) + "[truncated]" : scrubbed;
    }
    if (value === null || typeof value !== "object")
        return value;
    if (depth >= MAX_SCRUB_DEPTH || seen.has(value) || budget.left <= 0)
        return "[truncated]";
    seen.add(value);
    if (Array.isArray(value))
        return value.map((v) => scrubValue(v, budget, depth + 1, seen));
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        // defineProperty so a "__proto__" key stays an own property instead of replacing the prototype
        Object.defineProperty(out, (0, security_js_1.scrubSecrets)(k), {
            value: isSensitiveKey(k) ? "[REDACTED]" : scrubValue(v, budget, depth + 1, seen),
            enumerable: true, writable: true, configurable: true,
        });
    }
    return out;
}
// Normalize to a glob-matchable path relative to claudeRoot (or root-less when outside it).
// Returns null when no safe form exists, which callers treat as denied (fail closed).
function normalizeForDeny(filePath, claudeRoot, platform = process.platform) {
    const posix = path.posix;
    const clean = (p) => posix.resolve("/", p.replace(/\\/g, "/").replace(/^[A-Za-z]:/, ""));
    const abs = clean(filePath);
    const rel = posix.relative(clean(claudeRoot), abs);
    let candidate = rel.startsWith("..") ? abs.replace(/^\/+/, "") : rel;
    if (platform === "darwin" || platform === "win32")
        candidate = candidate.toLowerCase();
    // matchGlob refuses any ".." substring (even "my..dir"), which would fail open, so such paths are denied
    return candidate === "" || candidate.includes("..") || candidate.startsWith("/") ? null : candidate;
}
// Glob-only deny check (no claudeRoot confinement); used for skill reads and patch targets.
function isSkillReadDenied(filePath, denyGlobs, claudeRoot, platform = process.platform) {
    const candidate = normalizeForDeny(filePath, claudeRoot, platform);
    if (candidate === null)
        return true;
    const fold = platform === "darwin" || platform === "win32";
    return denyGlobs.some((glob) => (0, permissions_js_1.matchGlob)(fold ? glob.toLowerCase() : glob, candidate));
}
const PATCH_HEADER = /^\s*\*\*\*\s*(?:(?:Add|Update|Delete)\s+File|Move\s+to)\s*:\s*(.+?)\s*$/i;
const PATCH_LIKE_LINE = /^\s*\*\*\*.*\b(?:File|Move|Add|Update|Delete)\b/i;
const PATCH_BEGIN = /\*\*\*\s*Begin\s+Patch/i;
const END_OF_FILE = /^\s*\*\*\*\s*End\s+of\s+File/i;
const MAX_PATCH_STRINGS = 2000;
// Every string anywhere in a tool input (bounded). out.capped is set when a cap is hit so callers fail closed.
function collectStrings(value, out = [], depth = 0) {
    if (out.length >= MAX_PATCH_STRINGS || depth > MAX_SCRUB_DEPTH + 2) {
        out.capped = true;
        return out;
    }
    if (typeof value === "string")
        out.push(value);
    else if (Array.isArray(value))
        value.forEach((v) => collectStrings(v, out, depth + 1));
    else if (value && typeof value === "object")
        Object.values(value).forEach((v) => collectStrings(v, out, depth + 1));
    return out;
}
// Only these tools can carry a real patch; for them a suspicious input drops the whole event.
const isPatchCapableTool = (toolName) => toolName === "apply_patch" || toolName === "Bash" || /^shell/i.test(toolName);
const looksLikePatch = (text) => PATCH_BEGIN.test(text) || text.split(/\r?\n/).some((l) => PATCH_LIKE_LINE.test(l) && !END_OF_FILE.test(l));
// For other tools (Agent, Write, ...) keep the event but blank any patch-looking string, so a quoted
// patch or a "*** Update the README file" prompt neither leaks nor costs the agent/skill metadata.
function redactPatchStrings(value, depth = 0, seen = new WeakSet()) {
    if (typeof value === "string")
        return looksLikePatch(value) ? "[REDACTED]" : value;
    if (value === null || typeof value !== "object")
        return value;
    if (depth > MAX_SCRUB_DEPTH + 2 || seen.has(value))
        return "[truncated]";
    seen.add(value);
    if (Array.isArray(value))
        return value.map((v) => redactPatchStrings(v, depth + 1, seen));
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        Object.defineProperty(out, k, { value: redactPatchStrings(v, depth + 1, seen), enumerable: true, writable: true, configurable: true });
    }
    return out;
}
// Patches are detected by content, whatever the tool (apply_patch, shell heredoc, Bash, ...).
// True when the event must be dropped: a target is relative, outside claudeRoot or denied (same rule
// as Claude Edit/Write), or a header line is malformed/missing.
function isPatchDenied(toolName, input, denyGlobs, claudeRoot) {
    if (!isPatchCapableTool(toolName))
        return false;
    const strings = collectStrings(input);
    if (strings.capped)
        return true; // cannot inspect everything: fail closed
    const text = strings.join("\n");
    const lines = text.split(/\r?\n/);
    const isPatch = toolName === "apply_patch" || PATCH_BEGIN.test(text) || lines.some((l) => PATCH_LIKE_LINE.test(l) && !END_OF_FILE.test(l));
    if (!isPatch)
        return false;
    const targets = [];
    for (const line of lines) {
        if (!PATCH_LIKE_LINE.test(line) || END_OF_FILE.test(line))
            continue;
        const m = PATCH_HEADER.exec(line);
        if (!m)
            return true; // looks like a header but does not parse: fail closed
        targets.push(m[1]);
    }
    return targets.length === 0 || targets.some((t) => !path.isAbsolute(t) || !(0, permissions_js_1.checkReadPermission)(t, denyGlobs, claudeRoot));
}
// stats (optional): non-object content blocks are counted in stats.skippedLines
function filterTranscriptEvent(line, sessionId, mode, denyGlobs, claudeRoot, stats) {
    if (mode === "off")
        return [];
    if (line.role !== "assistant" || !Array.isArray(line.content))
        return [];
    const events = [];
    const timestamp = line.timestamp ?? new Date().toISOString();
    for (const block of line.content) {
        if (typeof block !== "object" || block === null) {
            if (stats)
                stats.skippedLines = (stats.skippedLines ?? 0) + 1;
            continue;
        }
        if (block.type !== "tool_use" || typeof block.name !== "string")
            continue;
        const toolName = block.name;
        const input = block.input ?? {};
        const filePath = input.file_path ?? input.path;
        if (isPatchDenied(toolName, input, denyGlobs, claudeRoot))
            continue;
        if (typeof filePath === "string") {
            const isSkillPathRead = toolName === "Read" && !!(0, skillPath_js_1.extractSkillIdFromPath)(filePath);
            const denied = isSkillPathRead
                ? isSkillReadDenied(filePath, denyGlobs, claudeRoot)
                : !(0, permissions_js_1.checkReadPermission)(filePath, denyGlobs, claudeRoot);
            if (denied)
                continue;
        }
        if (mode === "full") {
            const scrubbedInput = scrubValue(isPatchCapableTool(toolName) ? input : redactPatchStrings(input));
            const event = { sessionId, toolName, timestamp, toolInput: scrubbedInput };
            attachToolMetadata(event, toolName, input, filePath);
            events.push(event);
            continue;
        }
        const event = { sessionId, toolName, timestamp };
        event.fileExtensions = extractFileExtensions(input);
        if (typeof filePath === "string") {
            event.pathStems = [hashPathStem(filePath)];
        }
        const cmdText = Array.isArray(input.command) ? input.command.join(" ") : input.command;
        if ((toolName === "Bash" || toolName === "shell") && typeof cmdText === "string") {
            event.commandCategory = detectCommandCategory(cmdText);
        }
        attachToolMetadata(event, toolName, input, filePath);
        events.push(event);
    }
    return events;
}
//# sourceMappingURL=privacy.js.map