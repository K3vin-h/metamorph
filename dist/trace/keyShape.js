"use strict";
// What reads like a key, a login or encoded data. Every doubt ends in hiding.
// Every pattern here grows in line with the text: repeats are bounded or cannot overlap.
const { hasTokenShape, scrubStrict } = require("./sensitive.js");

const MARKER = "[REDACTED]";
// The shortest token judged.
const MIN_KEY = 8;

// ---------------------------------------------------------------- random-looking strings

// "=" only ends a run (base64 padding), so "name=value" is judged by its value.
const RUN = /\\[nrtbf]|[A-Za-z0-9_\-+]{20,}={0,2}/g;
const KNOWN_ID = /(?<![A-Za-z0-9])(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|a[0-9a-f]{16}|(?:toolu|msg|req)_[A-Za-z0-9]{8,64})(?![A-Za-z0-9])/gi;
// How often the class (lower, upper, digit) must change, and in what share of the neighbouring pairs.
const MIN_CHANGES = 4;
const MIN_SHARE = 0.25;

const kind = (c) => c >= "a" && c <= "z" ? 1 : c >= "A" && c <= "Z" ? 2 : 3;

function changesTooOften(text, least = MIN_CHANGES, share = MIN_SHARE) {
    let changes = 0;
    let pairs = 0;
    for (const part of text.split(/[_\-+=/]+/)) {
        for (let i = 1; i < part.length; i++) {
            const before = kind(part[i - 1]);
            const now = kind(part[i]);
            pairs += 1;
            // "Page" is a word: a capital followed by lower case is not a change
            if (before !== now && !(before === 2 && now === 1))
                changes += 1;
        }
    }
    return changes >= least && changes >= pairs * share;
}

// `before` is the text in front of the run.
function isRandom(run, before) {
    if (/^(?:[0-9a-f]{40})$/.test(run) || (run.length === 64 && before.endsWith("sha256:")))
        return false;
    if (/^(?:[0-9a-f]{32}|[0-9a-f]{64})$/i.test(run))
        return true;
    if (require("./passwordShape.js").POD.test(run))
        return false;
    // Known IDs are cut out, and what is left beside them is judged on its own.
    return run.replace(KNOWN_ID, " ").split(" ").some((rest) => rest.length >= 20 && changesTooOften(rest));
}

// Keys such as AWS secrets hold "/" and "+", which would cut them into short harmless parts. A long run with
// all three kinds of characters is judged whole; a path of that length is words, and changes class rarely.
const SLASHED = /[A-Za-z0-9+/]{40,}={0,2}/g;
const isSlashedKey = (run) => /[+/]/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run) && /\d/.test(run)
    && changesTooOften(run);

// Public digests, as lock files and checksum lists hold them: integrity hashes of the exact length, and a hex
// sum beside the file it belongs to.
// A digest of one of these lengths behind the name of what made it.
const SUM = "(?:[0-9a-f]{128}|[0-9a-f]{96}|[0-9a-f]{64}|[0-9a-f]{56}|[0-9a-f]{40}|[0-9a-f]{32})";
// Pictures, fonts and documents inside a data URL, told by how such a file begins.
const MEDIA = "data:(?:image/(?:png;base64,iVBORw0KGgo|jpe?g;base64,/9j/|gif;base64,R0lGOD|webp;base64,UklGR"
    + "|svg\\+xml;base64,(?:PHN2Zy|PD94bW))|application/pdf;base64,JVBERi|font/(?:woff2?|ttf|otf);base64,(?:d09GM|AAEAAA|T1RUTw)"
    + "|audio/(?:mpeg|wav|ogg);base64,(?:SUQz|UklGR|T2dnUw)|video/mp4;base64,AAAA)[A-Za-z0-9+/]*={0,2}";
const DIGEST = new RegExp("(" + [
    "(?<![A-Za-z0-9])(?:sha1|sha256|sha384|sha512|sha3-256|sha3-512|blake2b|blake3|md5)[:=-]" + SUM + "(?![0-9A-Za-z])",
    MEDIA,
    "(?<![A-Za-z0-9])(?:sha1-[A-Za-z0-9+/]{27}=|(?:sha256-|h1:)[A-Za-z0-9+/]{43}=|sha384-[A-Za-z0-9+/]{64}|sha512-[A-Za-z0-9+/]{86}==)(?![A-Za-z0-9+/=])",
    "(?<=^[ \\t]{0,8})(?:[0-9a-f]{32}|[0-9a-f]{64}|[0-9a-f]{128})(?=(?:  | \\*)[\\w./~+-]{0,200}\\.[A-Za-z0-9]{1,8}\\r?$)",
    "(?<=^(?:SHA(?:1|256|512)|MD5) \\([\\w./~+ -]{1,200}\\) = )(?:[0-9a-f]{32}|[0-9a-f]{64}|[0-9a-f]{128})(?![0-9a-f])",
    "(?<=\\.(?:tar|gz|tgz|xz|bz2|zst|zip|7z|iso|img|deb|rpm|apk|jar|whl|exe|msi|dmg|pkg|bin|AppImage):?[ \\t]{1,8})(?:[0-9a-f]{32}|[0-9a-f]{64}|[0-9a-f]{128})(?![0-9A-Za-z])",
].join("|") + ")", "m");

const hideRun = (text) => require("./passwordShape.js").hidePasswords(text).replace(SLASHED, (run) => isSlashedKey(run) ? MARKER : run)
    .replace(RUN, (run, i, all) => run[0] !== "\\" && isRandom(run, all.slice(Math.max(0, i - 7), i)) ? MARKER : run);
// Base64 of ordinary words: it decodes to a few of them or more, nothing in them is hidden or speaks of a secret.
const ENCODED = /(?<![A-Za-z0-9+/=])([A-Za-z0-9+/]{16,4000}={0,2})(?![A-Za-z0-9+/=])/;
const PLAIN_WORD = /^["'({[]{0,3}\p{L}{1,30}(?:['’-]\p{L}{1,30}){0,3}["')}\],.:;!?]{0,4}$/u;
const SECRET_TALK = /passw|passphrase|passcode|secret|token|credential|api[ _-]?key|\b(?:pw|pwd|pin|otp|key|auth|login)\b/i;

function isProse(run) {
    const text = run.length % 4 === 0 ? asText(Buffer.from(run, "base64")) : undefined;
    if (text === undefined || SECRET_TALK.test(text))
        return false;
    const words = text.split(/\s+/).filter(Boolean);
    return words.length >= 4 && words.filter((w) => PLAIN_WORD.test(w)).length >= words.length * 0.8
        && scrubStrict(text) === text && hideRun(text) === text;
}

const hideEncoded = (text) => {
    const parts = text.split(ENCODED);
    // prose stays; what stands around it is judged as one, so the parts are put back first
    const kept = [""];
    parts.forEach((part, i) => {
        if (i % 2 && isProse(part))
            kept.push(part, "");
        else
            kept[kept.length - 1] += part;
    });
    return kept.map((part, i) => i % 2 ? part : hideRun(part)).join("");
};
// every second part of the split is a digest
const hideRandom = (text) => text.split(DIGEST).map((part, i) => i % 2 ? part : hideEncoded(part)).join("");

// ---------------------------------------------------------------- encoded data

// "name:password", as registry and basic-auth logins hold it.
const LOGIN = /^[A-Za-z0-9_.@+-]{1,64}:(?!\/\/)\S{4,200}\n?$/;
const BASE64_RUN = /[A-Za-z0-9+/_-]{8,}={0,2}/g;
const WRAPPED_LINE = /^[ \t]{0,40}[A-Za-z0-9+/]+={0,2}[ \t]{0,8}$/;
// hex run together, and with something between the bytes or groups of them
const HEX_RUNS = [/(?:[0-9A-Fa-f]{2}){6,}/g,
    /(?<![0-9A-Za-z])(?:0[xX])?[0-9A-Fa-f]{2}(?:[ :,-]{0,3}(?:\(byte\) ?)?(?:0[xX])?[0-9A-Fa-f]{2}){5,}(?![0-9A-Za-z])/g];
const HEX_LOOSE = /(?:(?:0[xX])?[0-9A-Fa-f]{1,2}[ :,-]{0,3}){6,}/g;
// the bytes as numbers, as a printed buffer shows them
const DECIMAL_RUN = /(?<![\w.])\d{1,3}(?:[ ,]{1,3}\d{1,3}){5,}(?![\w.])/g;
const BINARY = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ufffd]/;

// The bytes as text, or undefined when they are not text.
function asText(bytes) {
    if (bytes.length < 6)
        return undefined;
    const isWide = bytes[1] === 0 && bytes[3] === 0;
    // what random bytes nearly always hold: a control character, a byte no text has, or the middle of a letter alone
    for (let i = 0; !isWide && i < bytes.length; i++) {
        const c = bytes[i];
        if (c < 9 || c > 0xf4 || (c > 13 && c < 32) || (c >= 0x80 && c < 0xc0 && (i === 0 || bytes[i - 1] < 0x80)))
            return undefined;
    }
    const text = bytes.toString(isWide ? "utf16le" : "utf8");
    return BINARY.test(text) ? undefined : text;
}

// Every stretch that decodes to text from base64, hex or numbers, wrapped lines taken together: { start, end, text }.
function* encodedRuns(text) {
    function* base64(run, start, end) {
        const decoded = asText(Buffer.from(run, "base64"));
        if (decoded !== undefined)
            yield { start, end, text: decoded };
    }
    for (const m of text.matchAll(BASE64_RUN)) {
        yield* base64(m[0], m.index, m.index + m[0].length);
        // the mark of an added line in a diff
        if (m[0][0] === "+")
            yield* base64(m[0].slice(1), m.index + 1, m.index + m[0].length);
        // a path in front of the data would throw the decoding off
        let at = m.index;
        for (const part of m[0].includes("/") ? m[0].split("/") : []) {
            if (part.length >= 12)
                yield* base64(part, at, at + part.length);
            at += part.length + 1;
        }
    }
    let at = 0;
    let block = [];
    let start = 0;
    for (const line of [...text.split("\n"), ""]) {
        if (WRAPPED_LINE.test(line) && (block.length > 0 || line.trim().length >= 16)) {
            start = block.length > 0 ? start : at;
            block.push(line.trim());
        }
        else {
            if (block.length > 1)
                yield* base64(block.join(""), start, at - 1);
            block = [];
        }
        at += line.length + 1;
    }
    for (const m of HEX_RUNS.flatMap((pattern) => [...text.matchAll(pattern)])) {
        const digits = m[0].replace(/0x|\(byte\)|[ :,-]/gi, "");
        // a stray digit in front shifts every byte
        const decoded = asText(Buffer.from(digits, "hex")) ?? asText(Buffer.from(digits.slice(1), "hex"));
        if (decoded !== undefined)
            yield { start: m.index, end: m.index + m[0].length, text: decoded };
    }
    for (const m of text.matchAll(DECIMAL_RUN)) {
        const numbers = m[0].split(/[ ,]+/).map(Number);
        const decoded = numbers.every((n) => n < 256) ? asText(Buffer.from(numbers)) : undefined;
        if (decoded !== undefined)
            yield { start: m.index, end: m.index + m[0].length, text: decoded };
    }
}

// The same in a layer whose line breaks were taken out: the words of the lines before and after can stick to the
// data, so each run is read by itself, and without its first and its last line.
function* joinedRuns({ s, from, to }) {
    for (const pattern of [BASE64_RUN, HEX_LOOSE]) {
        for (const m of s.matchAll(pattern)) {
            const end = m.index + m[0].length;
            let first = m.index + 1;
            let last = end - 1;
            while (first < end && from[first] === to[first - 1])
                first += 1;
            while (last > first && from[last] === to[last - 1])
                last -= 1;
            for (const [a, b] of [[m.index, end], ...first === end ? [] : [[m.index, last], [first, end], [first, last]]]) {
                for (const run of encodedRuns(s.slice(a, b)))
                    yield { start: a + run.start, end: a + run.end, text: run.text };
            }
        }
    }
}

// ---------------------------------------------------------------- what reads like a key

const PATH = /^(?:~|\.{0,2}\/|[a-z][a-z0-9+.-]*:\/\/)/i;
// A shell expression or a piece of code.
const CODE = /\$[({A-Za-z_]|[`(){}[\]<>;|]/;
const VERSION = /^[v=^~<>]*\d+(?:\.\d+)*(?:-[A-Za-z]+(?:\.\d+)?)?$/;
// IDs and hashes: public under an ordinary name.
const PUBLIC = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|a[0-9a-f]{16}|(?:toolu|msg|req)_[A-Za-z0-9]{8,64}|[0-9a-f]{40}|sha256:[0-9a-f]{64})$/i;
const BASE64_LINE = /^[A-Za-z0-9+/]{32,}={0,2}$/;

const hasBoth = (value) => /[A-Za-z]/.test(value) && /\d/.test(value);

// One token that reads like a key or a generated password. Only these are also found by their pieces.
function looksLikeKey(value) {
    if (value.length < MIN_KEY || /\s/.test(value))
        return false;
    // a PEM body line may start with "/"
    if (hasTokenShape(value) || (BASE64_LINE.test(value) && changesTooOften(value)))
        return true;
    if (PATH.test(value) || CODE.test(value) || VERSION.test(value) || /^[A-Za-z_]\w*=[^=]/.test(value))
        return false;
    const parts = value.replace(/[^A-Za-z0-9]+/g, "_");
    if (changesTooOften(parts) || (hasBoth(value) && changesTooOften(parts, 3, 0.15)))
        return true;
    // three kinds of characters, one of them a symbol that names and paths don't use
    return /[^A-Za-z0-9_\-./:=,]/.test(value) && [/[a-z]/, /[A-Z]/, /\d/].filter((k) => k.test(value)).length >= 2;
}

// Pairs of letters that make up nearly all of English and of the names in code. Two random letters are one of
// them about one time in four.
const PAIRS = new Set(("th he in er an re nd at on nt ha es st en ed to it ou ea hi is or ti as te et ng of al de se le sa si ar ve ra ld ur "
    + "ro li ri io ic ne me ll ch om ma ce co di be ho el la ta us wa wi ec ca pe ns ee no tr ac il lo ot so ly em po rs ct ts mo sh ut un pr "
    + "ni id ai su ss ow ge ad ke ul op fo im am ir ie ck rt bl da do ag ap wo lu fi ev ay ab oo mi bo ex cl ty ff ry ig rk nc ol ov ia pa mp "
    + "ef sp go gr cr dr br fr pl ey ue qu ru ks rd rm rn pt ki ga gi gh if iv od og ok os pi pu sc sk sl sw tt tu ub ud ug um up vi we wh "
    + "ys ak av aw ds dl nk nn").split(" "));
const WORD_RUN = /[A-Z]?[a-z]+|[A-Z]+(?![a-z])/g;
// A path from a root, and the fields of a structure: made of names, however short.
const NAMES = /^(?:~|\.{0,2})(?:[/:]{1,2}[\w.-]+){2,}\/?$|^[a-z][a-z0-9+.-]*:\/\/|["']:|["'],["']/i;
// the same pairs as a table: a slice for each letter of a long text cost a second
const PAIR = new Uint8Array(26 * 26);
for (const pair of PAIRS)
    PAIR[(pair.charCodeAt(0) - 97) * 26 + pair.charCodeAt(1) - 97] = 1;
// a run of a to z
const isWordRun = (run) => {
    let good = 0;
    for (let i = 1; i < run.length; i++)
        good += PAIR[(run.charCodeAt(i - 1) - 97) * 26 + run.charCodeAt(i) - 97];
    return good >= (run.length - 1) * 0.65;
};

// How much of a value reads as words, from 0 (random) to 1.
function wordShare(value) {
    if (/\s/.test(value) || /^[\d.:,_/T+-]*$/.test(value) || NAMES.test(value))
        return 1;
    let words = 0;
    let short = 0;
    WORD_RUN.lastIndex = 0;
    for (let m = WORD_RUN.exec(value); m; m = WORD_RUN.exec(value)) {
        const { 0: run, index } = m;
        if (run.length > 3)
            words += isWordRun(run.toLowerCase()) ? run.length : 0;
        else if (!/[A-Za-z0-9]/.test(value.charAt(index - 1) + value.charAt(index + run.length)))
            short += run.length;
    }
    // "x-api-key-header": beside a word, or with letters alone, short names and what joins them say nothing
    const joints = value.match(/[_./:-]/g)?.length ?? 0;
    const rest = value.length - joints - (words > 0 || /^[A-Za-z_./:-]*$/.test(value) ? short : 0);
    return rest === 0 ? 1 : words / rest;
}

module.exports = { wordShare, MARKER, PUBLIC, PATH, CODE, VERSION, asText, hasBoth, looksLikeKey, encodedRuns, joinedRuns, LOGIN, hideRandom,
    // it needs this file itself
    get removed() { return require("./removals.js").removed; } };
