"use strict";
// An agent or skill's frontmatter says what it may do. metamorph changes only the keys below, and
// compares the raw text of every other one. No YAML parser: what cannot be split for certain stays as it is.
Object.defineProperty(exports, "__esModule", { value: true });
exports.frontmatterRefusal = frontmatterRefusal;

const NEVER = "metamorph never changes what an agent or skill is allowed to do";
// An allow list, so a key a later Claude Code adds is locked from the start
const FREE_KEYS = new Set(["description", "when_to_use", "argument-hint", "color", "version", "license"]);

const QUOTED = String.raw`"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'`;
const FLOW_BODY = String.raw`(?:${QUOTED}|[^\[\]{}"'#&*])*`;
const CLOSED = new RegExp(String.raw`^(?:${QUOTED}|\[${FLOW_BODY}\]|\{${FLOW_BODY}\})(?:[ ]+#.*)?$`);
const BLOCK = /^[|>][+-]?\d?[+-]?(?:[ ]+#.*)?$/;
const KEY = /^([A-Za-z_][A-Za-z0-9_-]*):(?:[ ]+(.*))?$/;

// YAML strips spaces only; String.trim would also take a no-break space
const strip = (v) => v.replace(/^ +| +$/g, "");
// A value or nested node that could run past its line, or point somewhere else (anchor, alias, tag)
const unsafeNode = (v) => /^["'[{]/.test(v) ? !CLOSED.test(v) : /^[&*!%@`]/.test(v);

// The raw text up to and with the closing "---" line, and of any block right after it;
// the whole file when a block has no such line
function region(text) {
    const open = /^[\s\uFEFF]*---/.exec(text);
    if (!open)
        return "";
    const close = /\n[^\S\n]*---[^\S\n]*(?:\n|$)/.exec(text.slice(open[0].length));
    if (!close)
        return text;
    const end = open[0].length + close.index + close[0].length;
    return text.slice(0, end) + region(text.slice(end));
}

// [{ key, text }] for each top-level key, or null when the split is not certain
function split(content) {
    const text = content.replace(/\r\n/g, "\n");
    if (!/^[\s\uFEFF]*---/.test(text))
        return [];
    const match = /^---\n((?:[^\n]*\n)*?)---(?:\n|$)/.exec(text);
    if (!match || /[\x00-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029\uFEFF\uFFFE\uFFFF]/.test(match[0]) || match[1].includes("---"))
        return null;
    // A second block right after the first: which one counts is anyone's guess
    if (text.slice(match[0].length).trimStart().startsWith("---"))
        return null;
    const entries = [];
    const seen = new Set();
    let entry = null;
    let value = "";
    for (const line of match[1].split("\n").slice(0, -1)) {
        if (line === "" || /^ *$/.test(line) || line.startsWith("#")) {
            if (entry)
                entry.lines.push(line);
            continue;
        }
        const top = KEY.exec(line);
        if (top) {
            const key = top[1].toLowerCase();
            value = strip(top[2] ?? "");
            if (seen.has(key) || (!BLOCK.test(value) && value !== "" && unsafeNode(value)))
                return null;
            seen.add(key);
            entry = { key, value, lines: [line] };
            entries.push(entry);
            continue;
        }
        const item = /^-(?: |$)/.test(line);
        if (!entry || !(line.startsWith(" ") || (item && value === "")))
            return null;
        entry.lines.push(line);
        if (BLOCK.test(value) || line.trimStart().startsWith("#"))
            continue;
        const node = strip(line).replace(/^(?:- +)+/, "").replace(/^[A-Za-z0-9_."'-]+: +/, "");
        if (unsafeNode(node))
            return null;
    }
    return entries.map((e) => ({ key: e.key, value: e.value, lines: e.lines, text: e.lines.join("\n").replace(/\n+$/, "") }));
}

// A new or changed free key must be in one of a few forms that are surely valid YAML: a broken block is
// dropped whole, limits and all
function clean({ value, lines }) {
    const body = lines.slice(1);
    while (body.length && /^(#.*| *)$/.test(body[body.length - 1]))
        body.pop();
    if (/^[|>][+-]?$/.test(value)) {
        const indent = body.find((l) => strip(l) !== "")?.search(/[^ ]/) ?? 0;
        return body.every((l) => (strip(l) === "" ? l.length <= indent : l.search(/[^ ]/) >= Math.max(indent, 1)));
    }
    if (/^("(?:[^"\\]|\\["\\nt])*"|'(?:[^']|'')*')$/.test(value))
        return body.length === 0;
    const plain = (v) => /^[\p{L}\p{N}]/u.test(v) && !/: |:$| #/.test(v);
    return plain(value) && body.every((l) => strip(l) === "" || (l.startsWith(" ") && plain(strip(l))));
}

// Why `after` may not replace `before` ("" for a new file), or null when it may
function frontmatterRefusal(before, after) {
    if (region(before) === region(after))
        return null;
    const a = split(before);
    const b = split(after);
    if (!a || !b)
        return `${NEVER}: this frontmatter cannot be read for certain, so it must stay as it is`;
    // Rules such as Agent(name) and trace.exclude name a file by its name, so only a new file may choose one
    const isFree = (e) => FREE_KEYS.has(e.key) || (before === "" && e.key === "name");
    const locked = (entries) => entries.filter((e) => !isFree(e)).map((e) => e.text).sort();
    const [was, is] = [locked(a), locked(b)];
    if (JSON.stringify(was) !== JSON.stringify(is)) {
        const changed = [...was.filter((t) => !is.includes(t)), ...is.filter((t) => !was.includes(t))];
        const keys = [...new Set(changed.map((t) => KEY.exec(t.split("\n")[0])[1]))];
        return `${NEVER} (frontmatter: ${keys.join(", ")})`;
    }
    const old = new Set(a.map((e) => e.text));
    const broken = b.find((e) => isFree(e) && !old.has(e.text) && !clean(e));
    return broken ? `${NEVER}: quote the new "${broken.key}" value, or it could break the frontmatter` : null;
}
