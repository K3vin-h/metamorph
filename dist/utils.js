"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SAFE_ID_RE = void 0;
const fs = require("fs");
const path = require("path");
const { resolveDataRoot } = require("./runtime.js");
// How an error ends when a suggestion can only be rejected.
exports.NO_NEW = "new suggestions are not available in this version.";
// The full path: these commands are run from the project folder, not the plugin's.
const PROGRAM = `node "${path.join(__dirname, "index.js")}"`;
exports.CLI = PROGRAM;
exports.useDataRoot = useDataRoot;
const real = (p) => { try {
    return fs.realpathSync(p);
}
catch {
    return path.resolve(p);
} };
/** Puts CLAUDE_PLUGIN_DATA in front of printed commands when a fresh shell would take another data folder. */
function useDataRoot(dataRoot) {
    // Ask runtime what this program takes with nothing set, so the rule lives in one place.
    const set = process.env.CLAUDE_PLUGIN_DATA;
    delete process.env.CLAUDE_PLUGIN_DATA;
    let own;
    try {
        own = resolveDataRoot(path.join(__dirname, ".."));
    }
    catch { /* an unusable default is not the folder in use */ }
    finally {
        if (set !== undefined)
            process.env.CLAUDE_PLUGIN_DATA = set;
    }
    // Single quotes keep everything literal in a shell; control characters must not reach the terminal.
    const quoted = `'${dataRoot.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?").replace(/'/g, "'\\''")}'`;
    exports.CLI = own !== undefined && real(own) === real(dataRoot) ? PROGRAM : `CLAUDE_PLUGIN_DATA=${quoted} ${PROGRAM}`;
}
exports.parseFrontmatter = parseFrontmatter;
exports.assertSafeId = assertSafeId;
exports.splitList = splitList;
/** Safe identifier for suggestion ids, target ids, and config key segments. */
exports.SAFE_ID_RE = /^[\w\-]+$/;
const unquote = (v) => v.replace(/^(["'])(.*)\1$/, "$2");
/** Drops a trailing YAML comment: a "#" preceded by whitespace and outside quotes. */
function stripComment(v) {
    let quote = "";
    for (let i = 0; i < v.length; i++) {
        const c = v[i];
        if (quote) {
            if (c === quote)
                quote = "";
        }
        else if (c === '"' || c === "'")
            quote = c;
        else if (c === "#" && i > 0 && /\s/.test(v[i - 1]))
            return v.slice(0, i).trim();
    }
    return v;
}
/** Splits on commas at paren depth 0 and outside quotes; items trimmed, unquoted, empties dropped. */
function splitList(v) {
    const out = [];
    let depth = 0, quote = "", cur = "";
    for (const c of v) {
        if (quote) {
            if (c === quote)
                quote = "";
        }
        else if (c === '"' || c === "'")
            quote = c;
        else if (c === "(")
            depth++;
        else if (c === ")")
            depth = Math.max(0, depth - 1);
        else if (c === "," && depth === 0) {
            out.push(cur);
            cur = "";
            continue;
        }
        cur += c;
    }
    out.push(cur);
    return out.map((t) => unquote(t.trim())).filter(Boolean);
}
/**
 * Minimal frontmatter reader. Scalars -> string; `key:` followed by `- item` lines
 * (block list) or `[a, b]` (inline list) -> string[]. CRLF-safe; surrounding quotes stripped.
 */
function parseFrontmatter(content) {
    const match = content.replace(/\r/g, "").match(/^---[ \t]*\n([\s\S]*?)\n---/);
    if (!match)
        return {};
    const result = {};
    const lines = match[1].split("\n");
    for (let i = 0; i < lines.length; i++) {
        const sep = lines[i].indexOf(":");
        if (sep < 0)
            continue;
        const key = lines[i].slice(0, sep).trim();
        const value = stripComment(lines[i].slice(sep + 1).trim());
        if (value === "") {
            const items = [];
            while (i + 1 < lines.length && /^\s*-(\s|$)/.test(lines[i + 1])) {
                i++;
                const item = unquote(stripComment(lines[i].replace(/^\s*-\s*/, "").trim()));
                if (item)
                    items.push(item);
            }
            // Indented "k: v" lines under a bare key are its nested map, not top-level keys.
            let nested = false;
            while (items.length === 0 && i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) {
                i++;
                nested = true;
            }
            result[key] = items.length > 0 ? items : nested ? "{}" : "";
        }
        else if (/^\[.*\]$/.test(value)) {
            result[key] = splitList(value.slice(1, -1));
        }
        else {
            result[key] = unquote(value);
        }
    }
    return result;
}
function assertSafeId(id, label) {
    if (typeof id !== "string" || !exports.SAFE_ID_RE.test(id)) {
        throw new Error(`Invalid ${label}: ${id}`);
    }
}
//# sourceMappingURL=utils.js.map