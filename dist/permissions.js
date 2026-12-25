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
exports.resolveProjectRoot = resolveProjectRoot;
exports.checkWritePermission = checkWritePermission;
exports.checkReadPermission = checkReadPermission;
exports.isReadDenied = isReadDenied;
exports.matchGlob = matchGlob;
const fs = __importStar(require("fs"));
const os = __importStar(require("os"));
const path = __importStar(require("path"));
function globToRegex(pattern) {
    const escapeRegex = (s) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    let regex = "";
    for (let i = 0; i < pattern.length;) {
        if (pattern.slice(i, i + 3) === "**/") {
            // Unambiguous translation — (?:.+/)* backtracks exponentially on near-misses
            regex += "(?:[^/]+/)*";
            i += 3;
        }
        else if (pattern.slice(i, i + 2) === "**") {
            regex += ".*";
            i += 2;
        }
        else if (pattern[i] === "*") {
            regex += "[^/]*";
            i += 1;
        }
        else {
            regex += escapeRegex(pattern[i]);
            i += 1;
        }
    }
    return `^${regex}$`;
}
function matchGlob(pattern, filePath) {
    if (filePath.includes("..") || path.isAbsolute(filePath))
        return false;
    // Windows: path.relative produces backslash separators; globs are slash-based
    const normalized = filePath.split("\\").join("/");
    const regex = new RegExp(globToRegex(pattern));
    return regex.test(normalized);
}
// The folder a command was started in may have been deleted, and cwd() then throws
function currentDir() {
    try {
        return process.cwd();
    }
    catch {
        return undefined;
    }
}
function resolveProjectRoot() {
    const candidates = [
        process.env.CLAUDE_PROJECT_DIR,
        process.env.CURSOR_PROJECT_DIR,
        process.env.CLAUDE_CODE_PROJECT_DIR,
        currentDir(),
    ].filter((v) => typeof v === "string" && v.trim().length > 0);
    for (const candidate of candidates) {
        const resolved = path.resolve(candidate);
        try {
            if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
                return resolved;
            }
        }
        catch {
            continue;
        }
    }
    return null;
}
function localClaudeMdPath(projectRoot) {
    return path.join(projectRoot, ".claude", "CLAUDE.md");
}
function getCategory(resolvedPath, claudeRoot) {
    const rel = path.relative(claudeRoot, resolvedPath);
    if (rel.startsWith("agents" + path.sep) || rel === "agents")
        return "agents";
    if (rel.startsWith("skills" + path.sep))
        return "skills";
    return null;
}
const NEVER_CLAUDE_MD = "metamorph never edits CLAUDE.md";
exports.NEVER_CLAUDE_MD = NEVER_CLAUDE_MD;
exports.LINKED_OUT = "an agent or skill file that is a link out of the Claude folder, for example into a dotfiles repo, can't be changed";
const CLAUDE_MD_NAME = /^claude(\.local)?\.md$/i;
// A CLAUDE.md link to a file that is not there yet: a new write would create its text
function danglingTo(link, file) {
    try {
        const to = path.resolve(fs.realpathSync(path.dirname(link)), fs.readlinkSync(link));
        return path.join(fs.realpathSync(path.dirname(to)), path.basename(to)) === file;
    }
    catch {
        return false;
    }
}
// stat follows links, so this also matches the file a CLAUDE.md link points at
function sameExistingFile(a, b) {
    try {
        const x = fs.statSync(a, { bigint: true });
        const y = fs.statSync(b, { bigint: true });
        return x.dev === y.dev && x.ino === y.ino;
    }
    catch {
        return false;
    }
}
const sameAs = (candidate, file) => sameExistingFile(candidate, file) || danglingTo(candidate, file);
// The folders whose CLAUDE.md, settings and hooks a write may be a second name of
function ownDirs(resolvedPath, claudeRoot, projectRoot) {
    const dirs = [path.dirname(resolvedPath), claudeRoot, path.join(os.homedir(), ".claude")];
    if (projectRoot)
        dirs.push(projectRoot, path.join(projectRoot, ".claude"));
    return dirs;
}
function namesIn(dir) {
    try {
        return fs.readdirSync(dir);
    }
    catch {
        return [];
    }
}
function isClaudeMd(resolvedPath, claudeRoot, projectRoot) {
    if (CLAUDE_MD_NAME.test(path.basename(resolvedPath)))
        return true;
    return ownDirs(resolvedPath, claudeRoot, projectRoot)
        .some((dir) => namesIn(dir).some((name) => CLAUDE_MD_NAME.test(name) && sameAs(path.join(dir, name), resolvedPath)));
}
// Every path a hook command in these settings may run. A file that can't be parsed names none, and stops
// the write by itself: the permission rules can't be read either.
function hookFiles(settingsFile, claudeRoot, projectRoot) {
    let hooks;
    try {
        hooks = JSON.parse(fs.readFileSync(settingsFile, "utf8").replace(/^\uFEFF/, "")).hooks;
    }
    catch {
        return [];
    }
    const vars = { HOME: os.homedir(), CLAUDE_PROJECT_DIR: projectRoot, CLAUDE_CONFIG_DIR: claudeRoot };
    const expand = (text) => text.replace(/\$\{?(HOME|CLAUDE_PROJECT_DIR|CLAUDE_CONFIG_DIR)\}?/g, (all, name) => vars[name] ?? all);
    const files = [];
    for (const group of Object.values(hooks ?? {}).flat()) {
        for (const hook of [group?.hooks].flat()) {
            for (const text of [hook?.command, ...[hook?.args ?? []].flat()]) {
                if (typeof text !== "string")
                    continue;
                // Quoted words whole (a path may hold spaces), and the words left when the quotes are dropped
                const quoted = [...text.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]);
                for (const word of [text, ...quoted, ...text.replace(/["']/g, "").split(/[\s;|&<>()`=]+/)]) {
                    const file = expand(word).replace(/^~(?=\/)/, os.homedir());
                    if (file)
                        files.push(path.resolve(projectRoot ?? process.cwd(), file));
                }
            }
        }
    }
    return files;
}
const MAX_RULE_PATHS = 2000;
// Why this file is refused as a rule, or null. A file under a rules folder, by any name, is instructions like CLAUDE.md.
function ruleRefusal(resolvedPath, claudeRoot, projectRoot) {
    const found = [claudeRoot, path.join(os.homedir(), ".claude"), ...(projectRoot ? [path.join(projectRoot, ".claude")] : [])]
        .map((dir) => path.join(dir, "rules"));
    for (let i = 0; i < found.length; i++) {
        if (found.length > MAX_RULE_PATHS)
            return `metamorph can't search all of ${found[i]} (more than ${MAX_RULE_PATHS} entries or a link loop), so it writes nothing`;
        if (sameAs(found[i], resolvedPath))
            return "metamorph never edits rules files";
        found.push(...namesIn(found[i]).map((name) => path.join(found[i], name)));
    }
    return null;
}
// Settings, hooks and what hooks run, reached under the name of an agent or skill
function isProtected(resolvedPath, claudeRoot, projectRoot) {
    return ownDirs(resolvedPath, claudeRoot, projectRoot).some((dir) => {
        const settings = ["settings.json", "settings.local.json"].map((name) => path.join(dir, name));
        const hooksDir = path.join(dir, "hooks");
        return [...settings, ...namesIn(hooksDir).map((name) => path.join(hooksDir, name)),
            ...settings.flatMap((file) => hookFiles(file, claudeRoot, projectRoot))]
            .some((candidate) => sameAs(candidate, resolvedPath));
    });
}
function hasHardLinks(file) {
    try {
        const stat = fs.statSync(file);
        return stat.isFile() && stat.nlink > 1;
    }
    catch {
        return false;
    }
}
const realDir = (dir) => {
    try {
        return fs.realpathSync(dir);
    }
    catch {
        return dir;
    }
};
// Resolves the links above the Claude folder (a linked home), never the folder itself
const realParent = (dir) => path.join(realDir(path.dirname(dir)), path.basename(dir));
// restore is for undo only: it also lets through the two CLAUDE.md files that version 1 could change
function checkWritePermission(resolvedPath, config, claudeRoot, projectRoot = resolveProjectRoot(), restore = false) {
    // resolvedPath is resolved, so the folders it is compared with must be too (a home can be a link)
    // A Claude folder that is itself a link takes no new write; undo still follows one that moved
    claudeRoot = restore ? realDir(claudeRoot) : realParent(claudeRoot);
    projectRoot = projectRoot && realDir(projectRoot);
    // First, so that no setting and no location changes the answer
    if (!restore && isClaudeMd(resolvedPath, claudeRoot, projectRoot)) {
        return { allowed: false, reason: NEVER_CLAUDE_MD };
    }
    if (resolvedPath.includes("..")) {
        return { allowed: false, reason: "path-traversal" };
    }
    const rel = path.relative(claudeRoot, resolvedPath);
    const oldClaudeMd = restore && [path.join(claudeRoot, "CLAUDE.md"), ...(projectRoot ? [localClaudeMdPath(projectRoot)] : [])]
        .some((p) => path.resolve(p) === path.resolve(resolvedPath));
    if (oldClaudeMd) {
        // Deny rules also name the project's file by its path in the project; it is usually outside ~/.claude
        const isLocal = projectRoot && path.resolve(resolvedPath) === path.resolve(localClaudeMdPath(projectRoot))
            && path.resolve(resolvedPath) !== path.join(claudeRoot, "CLAUDE.md");
        if (config.write.deny.some((denyGlob) => (!rel.startsWith("..") && matchGlob(denyGlob, rel))
            || (isLocal && matchGlob(denyGlob, ".claude/CLAUDE.md")))) {
            return { allowed: false, reason: "deny-glob" };
        }
        return { allowed: true, reason: "ok" };
    }
    if (rel.startsWith("..")) {
        const why = realDir(claudeRoot) === claudeRoot ? exports.LINKED_OUT : "the Claude folder is itself a link, so nothing in it can be changed";
        return { allowed: false, reason: `outside-root: ${why}` };
    }
    const category = getCategory(resolvedPath, claudeRoot);
    if (category !== null && !config.write.targets[category]) {
        return { allowed: false, reason: "category-disabled" };
    }
    for (const denyGlob of config.write.deny) {
        if (matchGlob(denyGlob, rel)) {
            return { allowed: false, reason: "deny-glob" };
        }
    }
    if (config.write.allow.length > 0) {
        const allowed = config.write.allow.some((allowGlob) => matchGlob(allowGlob, rel));
        if (!allowed) {
            return { allowed: false, reason: "allow-glob-missing" };
        }
    }
    // Whatever the allow globs say: settings, hooks and permission files are neither of these
    const base = path.basename(resolvedPath);
    if (!(category === "agents" ? base.endsWith(".md") : category === "skills" && base === "SKILL.md")) {
        return { allowed: false, reason: "metamorph only edits agent and skill files" };
    }
    const rule = restore ? null : ruleRefusal(resolvedPath, claudeRoot, projectRoot);
    if (rule) {
        return { allowed: false, reason: rule };
    }
    if (!restore && isProtected(resolvedPath, claudeRoot, projectRoot)) {
        return { allowed: false, reason: "metamorph never edits settings or hooks" };
    }
    if (!restore && hasHardLinks(resolvedPath)) {
        return { allowed: false, reason: "the file has more than one hard link, and a write would detach it from the other name" };
    }
    return { allowed: true, reason: "ok" };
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
// The ONE deny-glob check (glob only, no claudeRoot confinement): fail closed, case-folded on darwin/win32.
function isReadDenied(filePath, denyGlobs, claudeRoot, platform = process.platform) {
    const fold = platform === "darwin" || platform === "win32";
    // The path may be given through a link or already resolved, so every form of the root is tried
    const roots = new Set([claudeRoot, realParent(claudeRoot), realDir(claudeRoot)]);
    return [...roots].some((root) => {
        const candidate = normalizeForDeny(filePath, root, platform);
        return candidate === null
            || (denyGlobs ?? []).some((glob) => matchGlob(fold ? glob.toLowerCase() : glob, candidate));
    });
}
function checkReadPermission(filePath, denyGlobs, claudeRoot, platform = process.platform) {
    if ([claudeRoot, realParent(claudeRoot)].every((root) => path.relative(root, filePath).startsWith("..")))
        return false;
    return !isReadDenied(filePath, denyGlobs, claudeRoot, platform);
}
//# sourceMappingURL=permissions.js.map