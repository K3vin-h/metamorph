"use strict";
// The other ways one text can be written. A layer is { s, from, to }: a reading of a text, and for each of its
// characters the stretch of the first text it came from. learned.js compares layers of values and of texts.
// Every pattern here is bounded or stops at a character that starts the next match, so time grows with the text.

// Stands where something invisible was taken out: no character of the text, but an edge between two words.
const GAP = "\uE003";
// Between two columns of a table: nothing matches across it.
const WALL = "\uE005";
// How many layers of escapes are opened. Each layer of a fully escaped text is shorter than the one before.
const MAX_LAYERS = 8;

// ---------------------------------------------------------------- escapes

const HEX2 = "[0-9A-Fa-f]{2}";
// Runs of bytes (%XX, \xXX, \ooo, and =XX of mail), then single characters: \u, \U, \x{}, \o{}, \N{U+}, the
// escape character of terminals, one letter after a backslash, and HTML entities.
const ESCAPE = new RegExp([`(?:%${HEX2})+`, `(?:\\\\{1,8}(?:[xX]${HEX2}|[0-3][0-7]{2}))+`, "(?:=[0-9A-F]{2}){2,}|=3D",
    "\\\\{1,8}(?:[uUx]|N(?=\\{U))\\{(?:U\\+)?([0-9A-Fa-f]{1,8})\\}", "\\\\{1,8}(?:U([0-9A-Fa-f]{8})|[uU]([0-9A-Fa-f]{4}))", "\\\\{1,8}o\\{([0-7]{1,7})\\}",
    "(\\\\{1,8}(?:33|27|c\\[)(?=\\[))", "\\\\{1,8}([nrtbfeav0\"'`/\\\\])",
    "&#(\\d{1,7});?", "&#[xX]([0-9A-Fa-f]{1,6});?", "&([A-Za-z]{2,14});"].join("|"), "g");
const PERCENT = new RegExp(`(?:%${HEX2})+`, "g");
const BREAK = /\\{1,8}([nrt])/g;
const BYTE = /[%=]([0-9A-Fa-f]{2})|\\{1,8}(?:[xX]([0-9A-Fa-f]{2})|([0-7]{3}))/g;
const BYTE_RUN = /^(?:[%=]|\\{1,8}(?:[xX][0-9A-Fa-f]|[0-3][0-7]{2}))/;
// the named entities that stand for ASCII, and the invisible ones; another name stays as written
const NAMED_CHAR = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", excl: "!", num: "#", dollar: "$",
    percnt: "%", lpar: "(", rpar: ")", ast: "*", plus: "+", comma: ",", hyphen: "-", period: ".", sol: "/",
    colon: ":", semi: ";", equals: "=", quest: "?", commat: "@", lsqb: "[", bsol: "\\", rsqb: "]", Hat: "^",
    lowbar: "_", grave: "`", lbrace: "{", lcub: "{", verbar: "|", vert: "|", rbrace: "}", rcub: "}", NewLine: "\n", Tab: "\t",
    shy: GAP, zwj: GAP, zwnj: GAP, ZeroWidthSpace: GAP, szlig: "\u00df", aelig: "\u00e6", oelig: "\u0153", oslash: "\u00f8" };
// &uuml; &Eacute; and the like: the letter alone is what a comparison keeps of them
const ACCENTED = /^([A-Za-z])(?:uml|acute|grave|circ|tilde|cedil|ring|caron)$/;
const LETTER = { n: "\n", r: "\n", t: "\t", e: "\x1b", b: GAP, f: GAP, a: GAP, v: GAP, 0: GAP };
const INVISIBLE = /^(?![\n\t\x1b])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]$/u;

// The bytes of a run, one character at a time with where each stood.
function* bytesOf(run) {
    const found = [...run.matchAll(BYTE)];
    const bytes = Buffer.from(found.map((m) => m[3] === undefined ? parseInt(m[1] ?? m[2], 16) : parseInt(m[3], 8)));
    const end = (i) => found[i].index + found[i][0].length;
    for (let i = 0; i < bytes.length;) {
        const lead = bytes[i];
        let length = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
        let char = length === 1 ? String.fromCharCode(lead) : bytes.toString("utf8", i, i + length);
        if (char.includes("\ufffd") || i + length > bytes.length) {
            length = 1;
            char = String.fromCharCode(lead);
        }
        yield [char, found[i].index, end(i + length - 1)];
        i += length;
    }
}

const named = (name) => Object.hasOwn(NAMED_CHAR, name) ? NAMED_CHAR[name] : ACCENTED.exec(name)?.[1];

function escaped(m) {
    if (BYTE_RUN.test(m[0]))
        return bytesOf(m[0]);
    const hex = m[1] ?? m[2] ?? m[3] ?? m[8];
    const code = hex !== undefined ? parseInt(hex, 16) : m[4] !== undefined ? parseInt(m[4], 8) : m[7] !== undefined ? Number(m[7]) : undefined;
    const char = code !== undefined ? (code <= 0x10ffff ? String.fromCodePoint(code) : GAP)
        : m[5] !== undefined ? "\x1b" : m[6] !== undefined ? LETTER[m[6]] ?? m[6]
            : named(m[9]) ?? m[0];
    return [[char, 0, m[0].length]];
}

// Builds a layer out of stretches of another one and of new characters.
function builder({ s, from, to }, room = s.length) {
    let nextFrom = new Uint32Array(room);
    let nextTo = new Uint32Array(room);
    const chunks = [];
    let length = 0;
    const put = (text, a, b) => {
        for (let k = 0; k < text.length; k++, length++) {
            nextFrom[length] = from[a];
            nextTo[length] = to[b - 1];
        }
        chunks.push(text);
    };
    const keep = (a, b) => {
        nextFrom.set(from.subarray(a, b), length);
        nextTo.set(to.subarray(a, b), length);
        length += b - a;
        chunks.push(s.slice(a, b));
    };
    return { put, keep, done: () => ({ s: chunks.join(""), from: nextFrom, to: nextTo }) };
}

// One layer of escapes, or undefined when there is none.
function unescapeOnce(layer, pattern = ESCAPE) {
    const { s } = layer;
    if (!/[\\%&=]/.test(s))
        return undefined;
    let next;
    let done = 0;
    for (const m of s.matchAll(pattern)) {
        next ??= builder(layer);
        next.keep(done, m.index);
        for (const [char, a, b] of pattern === BREAK ? [[LETTER[m[1]], 0, m[0].length]] : escaped(m))
            next.put(INVISIBLE.test(char) ? GAP : char, m.index + a, m.index + b);
        done = m.index + m[0].length;
    }
    next?.keep(done, s.length);
    const layerDone = next?.done();
    return layerDone === undefined || layerDone.s === s ? undefined : layerDone;
}

function written(text) {
    const from = new Uint32Array(text.length);
    const to = new Uint32Array(text.length);
    for (let i = 0; i < text.length; i++) {
        from[i] = i;
        to[i] = i + 1;
    }
    return { s: text, from, to };
}

// The layer itself, then each layer of escapes opened. A text that is still escaped after that can't be judged.
function layers(first, most = MAX_LAYERS) {
    const all = [first];
    for (let next = unescapeOnce(first); next; next = unescapeOnce(next)) {
        if (all.length > MAX_LAYERS)
            throw new Error("too many layers");
        if (all.length > most)
            break;
        all.push(next);
    }
    return all;
}

// The layer with its percent escapes opened first, when it holds others too: a half encoded text needs that order.
function percentFirst(first) {
    if (!/[\\&]/.test(first.s))
        return undefined;
    let layer;
    for (let i = 0, next = unescapeOnce(first, PERCENT); next && i < MAX_LAYERS; i++, next = unescapeOnce(next, PERCENT))
        layer = next;
    return layer;
}

// The layer with only its written line breaks opened, or undefined.
const breaksFirst = (first) => unescapeOnce(first, BREAK);

// The text with every escape opened, as far as layers() goes.
function decoded(text) {
    let layer = /[\\%&=]/.test(text) ? written(text) : undefined;
    let s = text;
    for (let i = 0; layer !== undefined && i <= MAX_LAYERS; i++) {
        s = layer.s;
        layer = unescapeOnce(layer);
    }
    return s;
}

// ---------------------------------------------------------------- what stands between the parts of a value

const BLANK = "[^\\S\\n]";
// Terminal codes, also when their first character was lost or written in caret or picture form.
const TERMINAL = `(?:\\x1b|\\^\\[|\\u241b|\\\\{1,8}(?:0?33|x1[bB]|u001[bB]|u\\{1[bB]\\}|27|[eE]))\\[[0-9;:?]{0,30}[A-Za-z]|\\[[0-9;]{1,20}m|\\x1b\\][^\\x07\\x1b\\uE003\\n]{0,500}`;
// What holds letters or digits and still is no part of a value: comments, tags, colours, joins in code.
const NOISE = `<!--[^<]*?-->|<\\/?[A-Za-z][^<>]{0,2000}>|${TERMINAL}|\\.(?:concat|append)\\(|0[xX](?=[0-9A-Fa-f]{2}(?![0-9A-Za-z]))`
    + "|\\$\\{[A-Za-z_]\\w{0,40}\\}|\\$\\(tput[^()\\n]{0,40}\\)"
    + `|["'\`]${BLANK}{0,8};?\\s{0,40}[A-Za-z_$][\\w.$]{0,60}${BLANK}{0,8}(?:\\+=|\\.=|\\|\\|=|<<)${BLANK}{0,8}(?=["'\`])`;
// The same at the start of a line: numbers, file names and places, times, names of services, comment words.
const PLACES = `(?:\\d{4}-\\d\\d-\\d\\d[T ][\\d:.,]{5,20}(?:Z|[+-]\\d\\d:?\\d\\d)?|(?:[\\w.@~/\\\\-]{1,300}?[:-])?\\d{1,9}(?:[|\\t\\u2192]|${BLANK}{1,8}(?=[+|\\u2502<>-])|${BLANK}{2,8})`
    + `|(?=[\\w@~\\\\-]{0,200}[./])[\\w.@~/\\\\-]{1,300}?[:-]\\d{1,9}[:-]|[\\w.@~/\\\\-]{1,300}?\\.[A-Za-z]\\w{0,8}:`
    + `|[\\w.-]{1,60}${BLANK}{0,20}[|\\u2502]|(?:[Rr][Ee][Mm]|dnl)(?=${BLANK}))`;
const PREFIX = `(?:${PLACES}|(?:[A-Za-z][\\w-]{0,60}:)?\\d{1,9}[:)\\].-])`;
// "%", "#" and ";" can also be the second half of an escape
const MARKS = `(?:${BLANK}|[>*+|\\u2500-\\u257f\\u2022<!-]|[%#;]{1,8}(?=\\s)|\\/\\/|\\/\\*){0,80}`;
const LINE_START = `${MARKS}${PREFIX}${MARKS}(?:${PLACES}${MARKS}){0,2}`;
const PLAIN = new RegExp(NOISE, "g");
// A terminal code that was cut off takes the first letter of the word behind it for its own last one.
const CUT_CODE = /\x1b\[?[0-9;:?]{0,30}/g;
const PREFIXED = new RegExp(`(?<=^|\\n)${LINE_START}|${NOISE}`, "g");
// A line break with all that belongs to it, or a join of two quoted strings.
const joinOf = (start) => new RegExp(`(?:(?:["'\`]${BLANK}{0,8}|${BLANK}{1,20})(?:[\\\\+.&|~,^_=]{1,3}${BLANK}{0,8})?|[\\\\=]${BLANK}{0,8})?\\n${start}["'\`]?`
    + `|["'\`]${BLANK}{0,8}(?:[+.&|~,^]{1,2}|<>)?${BLANK}{0,8}["'\`]|\\*\\*|${NOISE}|\\uE003`, "g");

// What goes with a line break: nothing but space, comment marks, or numbers and places too. A part of a value can
// itself begin with what looks like a mark or a number, so each is tried.
const JOINS = { bare: new RegExp(`${BLANK}{0,20}\\n${BLANK}*`, "g"), marks: joinOf(MARKS), places: joinOf(`(?:${LINE_START})?`) };

// The text as if it had never been broken into lines or strings, or undefined.
function joined(layer, how = "marks") {
    const { s } = layer;
    let next;
    let done = 0;
    for (const m of s.matchAll(JOINS[how])) {
        next ??= builder(layer);
        next.keep(done, m.index);
        done = m.index + m[0].length;
    }
    next?.keep(done, s.length);
    return next?.done();
}

// ---------------------------------------------------------------- columns

const BAR = /[|\u2502\u2503\u2551\u00a6]/;
const BARS = new RegExp(BAR.source, "g");
const RULER = /^[\s|+=:_\u2500-\u257f-]*$/;
// An offset, groups of hex bytes, and what follows them: hexdump -C, xxd, od.
const DUMP = /^([ \t]{0,40}(?:\d{1,9}[\u2192\t])?[ \t]{0,20}[0-9A-Fa-f]{4,16}:?[ \t]{1,4})(?=[0-9A-Fa-f]{2})/;
const DUMP_TEXT = /[|>][^\n]{1,64}[|<][ \t]{0,8}$/;
const MAX_COLUMNS = 64;

// [start, end] of each cell of a line, or undefined when it is no row.
function cells(line) {
    const dump = line.length < 400 ? DUMP.exec(line) : null;
    if (dump) {
        const start = dump[0].length;
        const side = DUMP_TEXT.exec(line)?.index ?? line.indexOf("  ", start);
        return side > start ? [[start, side], [side, line.length]] : [[start, line.length]];
    }
    if (!BAR.test(line))
        return undefined;
    const out = [];
    let at = 0;
    for (const { index } of line.matchAll(BARS)) {
        out.push([at, index]);
        at = index + 1;
    }
    out.push([at, line.length]);
    return out;
}

function trimmed(s, a, b) {
    while (a < b && s[a] === " ")
        a += 1;
    while (b > a && s[b - 1] === " ")
        b -= 1;
    return [a, b];
}

// The rows of every table and hexdump, read column by column, or undefined when there is none.
function columns(layer) {
    const { s } = layer;
    if (!BAR.test(s) && !/(?:^|\n)[ \t]{0,40}(?:\d{1,9}[\u2192\t])?[ \t]{0,20}[0-9A-Fa-f]{4,16}:?[ \t]/.test(s))
        return undefined;
    let next;
    let rows = [];
    let at = 0;
    const close = () => {
        if (rows.length > 1) {
            next ??= builder(layer, s.length * 2 + 2);
            const width = rows.reduce((most, row) => Math.max(most, row.length), 0);
            for (let column = 0; column < Math.min(width, MAX_COLUMNS); column++) {
                for (const row of rows) {
                    if (row[column])
                        next.keep(...trimmed(s, ...row[column]));
                }
                next.put(WALL, rows[0][0][0], rows[0][0][0] + 1);
            }
        }
        rows = [];
    };
    for (const line of s.split("\n")) {
        const start = at;
        at += line.length + 1;
        const found = cells(line);
        if (found)
            rows.push(found.map(([a, b]) => [start + a, start + b]));
        else if (line.length > 200 || !RULER.test(line) || line.trim() === "")
            close();
    }
    close();
    return next?.done();
}

// ---------------------------------------------------------------- comparing

// Letters as they are compared: without case, accents, or the difference between ß and ss.
const folds = new Map();
const LETTERS = /^[\p{L}\p{N}]+$/u;

function fold(char) {
    let out = folds.get(char);
    if (out === undefined) {
        if (folds.size > 5000)
            folds.clear();
        const strip = (s) => s.normalize("NFKD").replace(/\p{M}/gu, "");
        const base = strip(strip(char).toUpperCase().toLowerCase());
        folds.set(char, out = /\p{M}/u.test(char) ? "" : LETTERS.test(base) ? base : "\0");
    }
    return out;
}

const ASCII = Uint8Array.from({ length: 128 }, (_, c) => {
    const char = String.fromCharCode(c);
    return /[A-Za-z0-9]/.test(char) ? char.toLowerCase().charCodeAt(0) : 0;
});
const WALL_CODE = WALL.charCodeAt(0);

// Every match of PLAIN holds one of these.
const MAY_BE_NOISE = /[<\\[^$"'`\x1b\u241b]|\.[ac]|0[xX]/;
const SHORT = 256;
const IN_PLACE = Uint16Array.from({ length: SHORT }, (_, i) => i);

// flatten() of a short text in ASCII without noise, or undefined. A learn asks for hundreds of thousands.
function flattenShort(s, all) {
    if (!all && MAY_BE_NOISE.test(s))
        return undefined;
    const codes = new Uint16Array(s.length);
    // where each letter stands: in its own place, until one is left out
    let at = IN_PLACE;
    let length = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c >= 128)
            return undefined;
        const code = ASCII[c] || (all && (c >= 32 || c === 9 || c === 10) ? c : 0);
        if (code !== 0) {
            codes[length] = code;
            if (at !== IN_PLACE)
                at[length] = i;
            length += 1;
        }
        else if (at === IN_PLACE)
            at = IN_PLACE.slice(0, s.length);
    }
    return { codes, at, length };
}

// The letters and digits of a layer: { codes, at, length }, `at` the place of each in the layer.
// all: every other character too. prefixes: without what starts a line of a listing. cut: see CUT_CODE.
function flatten(s, { all = false, prefixes = false, cut = false } = {}) {
    const short = s.length <= SHORT && !prefixes && !cut ? flattenShort(s, all) : undefined;
    if (short)
        return short;
    let codes = new Uint16Array(s.length + 16);
    let at = new Uint32Array(s.length + 16);
    let length = 0;
    const put = (code, i) => {
        if (length === codes.length) {
            const [oldCodes, oldAt] = [codes, at];
            codes = new Uint16Array(length * 2);
            at = new Uint32Array(length * 2);
            codes.set(oldCodes);
            at.set(oldAt);
        }
        codes[length] = code;
        at[length++] = i;
    };
    const keep = (from, end) => {
        for (let i = from; i < end; i++) {
            const c = s.charCodeAt(i);
            if (c < 128) {
                if (ASCII[c] !== 0 || (all && (c >= 32 || c === 9 || c === 10)))
                    put(ASCII[c] || c, i);
                continue;
            }
            if (c === WALL_CODE) {
                put(c, i);
                continue;
            }
            const pair = (c & 0xfc00) === 0xd800 && i + 1 < end && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00;
            const char = pair ? s.slice(i, i + 2) : s[i];
            const base = fold(char);
            if (base !== "\0") {
                for (let k = 0; k < base.length; k++)
                    put(base.charCodeAt(k), i);
            }
            else if (all && s[i] !== GAP) {
                for (let k = 0; k < char.length; k++)
                    put(char.charCodeAt(k), i);
            }
            i += pair ? 1 : 0;
        }
    };
    let done = 0;
    for (const m of all || (!cut && !prefixes && !MAY_BE_NOISE.test(s)) ? [] : s.matchAll(cut ? CUT_CODE : prefixes ? PREFIXED : PLAIN)) {
        keep(done, m.index);
        done = m.index + m[0].length;
    }
    keep(done, s.length);
    return { codes, at, length };
}

const PREFIX_THERE = new RegExp(`(?:^|\\n)${MARKS}${PREFIX}`);
const hasPrefixes = (s) => PREFIX_THERE.test(s);

module.exports = { GAP, WALL, written, layers, percentFirst, breaksFirst, decoded, joined, columns, flatten, hasPrefixes };
