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
exports.realClaudeRoot = realClaudeRoot;
exports.localClaudeMdPath = localClaudeMdPath;
exports.checkWritePermission = checkWritePermission;
exports.checkReadPermission = checkReadPermission;
exports.isReadDenied = isReadDenied;
exports.matchGlob = matchGlob;
exports.compileGlobs = compileGlobs;
exports.denyPlaces = denyPlaces;
exports.getCategory = getCategory;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const os = __importStar(require("os"));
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
// The one matcher for read.denyGlobs, shared with trace. Same translation as globToRegex, except
// that "?" is literal; joined so thousands of candidates don't recompile it.
function globSource(glob, meta = /\*\*\/|\*\*|\*|[.+^${}()|[\]\\?]/g, mark = "\\?") {
    return glob.replace(meta, (t) => t === "**/" ? "(?:[^/]+/)*" : t === "**" ? ".*" : t === "*" ? "[^/]*" : t === "?" ? mark : "\\" + t);
}
// The shared "**/" prefix is factored out: repeating it per glob makes every miss far slower.
// A regular expression can take exponential time on these: three or more wildcards after a leading "**/".
// "?" counts where it is left to the engine as a quantifier.
const isSlow = (glob, wild) => (glob.replace(/^\*\*\//, "").match(wild) ?? []).length > 2;

// The case folding of a RegExp with the "i" flag.
function fold(c) {
    const upper = c.toUpperCase();
    return upper.length !== 1 || (c.charCodeAt(0) >= 128 && upper.charCodeAt(0) < 128) ? c : upper;
}

// The same language as globSource, matched by following every position at once: linear in the path.
// loose: "?" makes a literal before it optional, as the engine reads it; after a wildcard it changes nothing.
// one: "?" is any one character except "/".
function walker(glob, loose, ignoreCase, one = false) {
    const same = ignoreCase ? fold : (c) => c;
    const tokens = [];
    for (const [t] of glob.matchAll(/\*\*\/|\*\*|\*|[^]/g)) {
        const last = tokens[tokens.length - 1];
        if (loose && t === "?" && last) {
            if (last.char !== undefined)
                last.optional = true;
        }
        else
            tokens.push(t[0] === "*" ? { star: t } : one && t === "?" ? { any: true } : { char: same(t) });
    }
    return (path) => {
        const text = Array.from({ length: path.length }, (_, i) => same(path[i]));
        let now = new Uint8Array(text.length + 1);
        now[0] = 1;
        for (const { char, any, optional, star } of tokens) {
            const next = new Uint8Array(text.length + 1);
            let live = 0;
            let segment = false; // "**/": a start sits before this point in the current segment
            let done = false; // "**/": whole segments end just before this point
            for (let i = 0; i <= text.length; i++) {
                if (star === "**/") {
                    next[i] = now[i] || done;
                    done = text[i] === "/" && segment;
                    segment = text[i] !== "/" && (segment || next[i] === 1);
                }
                else if (star)
                    next[i] = now[i] || (i > 0 && next[i - 1] && (star === "*" ? text[i - 1] !== "/" : !/[\n\r\u2028\u2029]/.test(text[i - 1])));
                else
                    next[i] = (optional && now[i]) || (i > 0 && now[i - 1] && (any ? text[i - 1] !== "/" : text[i - 1] === char));
                live |= next[i];
            }
            if (!live)
                return false;
            now = next;
        }
        return now[text.length] === 1;
    };
}

// walk: false for the built-in globs, which are fixed and safe as one expression.
// one: false leaves out the "?" as any one character reading. optional: false leaves out the old one.
// Returns null for no globs, else an object with test(path).
function compileGlobs(all, walk = true, ignoreCase = true, one = true, optional = true) {
    const isWalked = (g) => walk && isSlow(g, /\*\*?/g);
    const slow = all.filter(isWalked).map((g) => walker(g, false, ignoreCase));
    // [rule, what "?" stands for]: itself, and as a second entry any one character
    const sources = all.filter((g) => !isWalked(g)).map((g) => [g, "\\?"]);
    for (const glob of one ? all.filter((g) => g.includes("?")) : []) {
        if (isWalked(glob))
            slow.push(walker(glob, false, ignoreCase, true));
        else
            sources.push([glob, "[^/]"]);
    }
    const source = (glob, mark) => globSource(glob, undefined, mark);
    const deep = sources.filter(([g]) => g.startsWith("**/")).map(([g, mark]) => source(g.slice(3), mark));
    const other = sources.filter(([g]) => !g.startsWith("**/")).map(([g, mark]) => source(g, mark));
    // "?" was once left to the regex engine, so that reading is added too where it compiles: a rule never
    // denies less than it did.
    for (const glob of optional ? all.filter((g) => g.includes("?")) : []) {
        const loose = `(?:${globSource(glob, /\*\*\/|\*\*|\*|[.+^${}()|[\]\\]/g)})`;
        try {
            new RegExp(loose);
            if (walk && isSlow(glob, /\*\*?|\?/g))
                slow.push(walker(glob, true, ignoreCase));
            else
                other.push(loose);
        }
        catch {
            // not a pattern on its own: the other readings stand
        }
    }
    if (deep.length)
        other.push(`(?:[^/]+/)*(?:${deep.join("|")})`);
    const regex = other.length ? new RegExp(`^(?:${other.join("|")})$`, ignoreCase ? "i" : "") : null;
    if (slow.length === 0)
        return regex;
    return { test: (path) => (regex !== null && regex.test(path)) || slow.some((match) => match(path)) };
}
function matchGlob(pattern, filePath) {
    if (filePath.includes("..") || path.isAbsolute(filePath))
        return false;
    // Windows: path.relative produces backslash separators; globs are slash-based
    const normalized = filePath.split("\\").join("/");
    const regex = new RegExp(globToRegex(pattern));
    return regex.test(normalized);
}
function resolveProjectRoot() {
    const candidates = [
        process.env.CLAUDE_PROJECT_DIR,
        process.env.CURSOR_PROJECT_DIR,
        process.env.CLAUDE_CODE_PROJECT_DIR,
        process.cwd(),
    ].filter((v) => typeof v === "string" && v.trim().length > 0);
    for (const candidate of candidates) {
        const resolved = path.resolve(candidate);
        try {
            if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
                // Real path: it is compared with confinePath() results, which have links resolved
                return fs.realpathSync(resolved);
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
// Resolves links above .claude (a linked home), never .claude itself: one linked from a dotfiles
// repository stays uneditable.
function realClaudeRoot(claudeRoot) {
    try {
        return path.join(fs.realpathSync(path.dirname(claudeRoot)), path.basename(claudeRoot));
    }
    catch {
        return claudeRoot;
    }
}
function realOr(p) {
    try {
        return fs.realpathSync(p);
    }
    catch {
        return p;
    }
}
function getCategory(resolvedPath, claudeRoot) {
    const rel = path.relative(realClaudeRoot(claudeRoot), resolvedPath);
    if (rel.startsWith("agents" + path.sep) || rel === "agents")
        return "agents";
    if (rel.startsWith("skills" + path.sep))
        return "skills";
    if (rel === "CLAUDE.md")
        return "claudeMd";
    return null;
}
function claudeMdScopeAllowed(resolvedPath, config, claudeRoot, projectRoot) {
    const scope = config.write.targets.claudeMd;
    if (!scope)
        return null;
    const globalPath = path.join(claudeRoot, "CLAUDE.md");
    if (path.resolve(resolvedPath) === path.resolve(globalPath)) {
        if (scope === "global" || scope === "both")
            return { allowed: true, reason: "ok" };
        return { allowed: false, reason: "category-disabled" };
    }
    if (projectRoot) {
        const localPath = localClaudeMdPath(projectRoot);
        if (path.resolve(resolvedPath) === path.resolve(localPath)) {
            if (scope !== "local" && scope !== "both")
                return { allowed: false, reason: "category-disabled" };
            // This is not the global path, so a match here means the global file is a link to this one
            if (realOr(globalPath) === path.resolve(resolvedPath))
                return { allowed: false, reason: "linked-file" };
            // Deny rules name this file by its path in the project; it is usually outside ~/.claude
            if (config.write.deny.some((glob) => matchGlob(glob, ".claude/CLAUDE.md")))
                return { allowed: false, reason: "deny-glob" };
            return { allowed: true, reason: "ok" };
        }
    }
    return null;
}
function checkWritePermission(resolvedPath, config, claudeRoot, projectRoot = resolveProjectRoot()) {
    if (resolvedPath.includes("..")) {
        return { allowed: false, reason: "path-traversal" };
    }
    claudeRoot = realClaudeRoot(claudeRoot);
    const claudeMdResult = claudeMdScopeAllowed(resolvedPath, config, claudeRoot, projectRoot);
    if (claudeMdResult) {
        for (const denyGlob of config.write.deny) {
            const relFromClaude = path.relative(claudeRoot, resolvedPath);
            if (!relFromClaude.startsWith("..") && matchGlob(denyGlob, relFromClaude)) {
                return { allowed: false, reason: "deny-glob" };
            }
        }
        return claudeMdResult;
    }
    const rel = path.relative(claudeRoot, resolvedPath);
    if (rel.startsWith("..")) {
        return { allowed: false, reason: "outside-root" };
    }
    const category = getCategory(resolvedPath, claudeRoot);
    if (category !== null) {
        if (category === "claudeMd") {
            if (!config.write.targets.claudeMd) {
                return { allowed: false, reason: "category-disabled" };
            }
        }
        else if (!config.write.targets[category]) {
            return { allowed: false, reason: "category-disabled" };
        }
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
    return { allowed: true, reason: "ok" };
}
// Forward slashes, no drive letter, absolute.
const slashed = (p) => path.posix.resolve("/", p.replace(/\\/g, "/").replace(/^[A-Za-z]:/, ""));
// A deny rule that starts with "/" (or "//") or "~/" names a place. Every other rule is relative to the
// Claude folder, or has no leading slash when the file is outside it.
function rootedRules(denyGlobs) {
    // "a//b" is "a/b", and "dir/" is what is in it; "/" and "~/" alone still name nothing
    return denyGlobs.filter((g) => g.startsWith("/") || g.startsWith("~/"))
        .map((g) => g.replace(/\/{2,}/g, "/").replace(/^(~?\/.+)\/$/, "$1/**"));
}
// Resolved once per home: isReadDenied runs for every file.
const realHomes = new Map();
function homeSpellings() {
    const home = os.homedir();
    if (!realHomes.has(home))
        realHomes.set(home, realOr(home));
    return [...new Set([home, realHomes.get(home)].map(slashed))];
}
// The one reading of a path for read.denyGlobs, shared with trace. The Claude folder and the home
// folder are known as given and resolved, so a linked one can't hide a file.
// Links anywhere else are not followed: that would take a realpath per path.
function denyPlaces(denyGlobs, claudeRoot, fold) {
    const rooted = rootedRules(denyGlobs);
    const roots = [...new Set([claudeRoot, realClaudeRoot(claudeRoot), realOr(claudeRoot)].map(slashed))];
    const homes = homeSpellings();
    // no link and no rooted rule, the usual case: one spelling, and this runs for every word of a log
    const single = roots.length === 1 && homes.length === 1 && rooted.length === 0;
    const same = fold ? (s) => s.toLowerCase() : (s) => s;
    const bare = (dir) => (dir === "/" ? "" : dir);
    // "/rest" when the file is below the folder, else null
    const below = (file, dir) => same(file).startsWith(same(bare(dir)) + "/") ? file.slice(bare(dir).length) : null;
    const swap = (files, dirs) => dirs.length < 2 ? files : [...new Set(files.flatMap((file) => [file, ...dirs.flatMap((dir) => {
            const rest = below(file, dir);
            return rest === null ? [] : dirs.map((other) => bare(other) + rest);
        })]))];
    // abs is already resolved. relative: for every rule. rooted: for the rooted ones only.
    const spell = (abs) => {
        if (single && abs.startsWith(roots[0] + "/"))
            return { relative: [abs.slice(roots[0].length + 1)], rooted };
        if (single && (!fold || below(abs, roots[0]) === null))
            return { relative: [abs.slice(1)], rooted };
        // homes on both sides: a root can be known by either home spelling, and sit below a linked home
        const files = swap(swap(swap([abs], homes), roots), homes);
        const relative = new Set();
        for (const file of files) {
            for (const root of roots) {
                if (file.startsWith(root + "/")) {
                    relative.add(file.slice(root.length + 1));
                    continue;
                }
                relative.add(file.slice(1));
                // the folder in another case is still the folder where case is folded
                const rest = fold ? below(file, root) : null;
                if (rest !== null)
                    relative.add(rest.slice(1));
            }
        }
        if (rooted.length === 0)
            return { relative: [...relative], rooted: [] };
        const inHome = homes.flatMap((home) => files.map((file) => below(file, home)).filter((rest) => rest !== null));
        return { relative: [...relative], rooted: [...files, ...inHome.map((rest) => "~" + rest)] };
    };
    return { roots, rooted, spell };
}
// Built once per rule list: isReadDenied runs for every file.
const readMatchers = new Map();
function readMatcher(rules, optional = true) {
    const key = JSON.stringify([rules, optional]);
    if (!readMatchers.has(key))
        readMatchers.set(key, compileGlobs(rules, true, false, true, optional));
    return readMatchers.get(key);
}
// The ONE deny-glob check (glob only, no claudeRoot confinement): fail closed, case-folded on darwin/win32.
function isReadDenied(filePath, denyGlobs, claudeRoot, platform = process.platform) {
    const fold = platform === "darwin" || platform === "win32";
    const low = fold ? (s) => s.toLowerCase() : (s) => s;
    const globs = denyGlobs ?? [];
    const places = denyPlaces(globs, claudeRoot, fold);
    // a log also writes the home folder as "~/": checked that way too, then as written
    if (filePath.startsWith("~/") && isReadDenied(os.homedir() + filePath.slice(1), denyGlobs, claudeRoot, platform))
        return true;
    const abs = slashed(filePath);
    if (places.roots.some((root) => low(root) === low(abs)))
        return true;
    const { relative, rooted } = places.spell(abs);
    const anyRule = readMatcher(globs.map(low));
    // the base matched none of these as places, so the old "?" reading is not added to them
    const placed = readMatcher(places.rooted.map(low), false);
    // any ".." substring (even "my..dir") is denied: no rule is trusted to judge such a path
    return relative.some((candidate) => candidate === "" || candidate.includes("..") || candidate.startsWith("/")
        || (anyRule !== null && anyRule.test(low(candidate))))
        || (placed !== null && rooted.some((candidate) => placed.test(low(candidate))));
}
function checkReadPermission(filePath, denyGlobs, claudeRoot, platform = process.platform) {
    if ([claudeRoot, realClaudeRoot(claudeRoot)].every((root) => path.relative(root, filePath).startsWith("..")))
        return false;
    return !isReadDenied(filePath, denyGlobs, claudeRoot, platform);
}
//# sourceMappingURL=permissions.js.map