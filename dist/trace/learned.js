"use strict";
// Remembers recognised secrets and finds them again, however they are written. Values and texts go through the
// same readings (textForms.js), and only hashes of the values are kept (pieces.js).
const { scrubStrict } = require("./sensitive.js");
const { MARKER, LOGIN, looksLikeKey, wordShare, encodedRuns, joinedRuns } = require("./keyShape.js");
const { LABEL, NAME_ONLY, removed, fromGap, fromPairs, fromLists, spend, toldBySecretName } = require("./removals.js");
const { written, layers, percentFirst, breaksFirst, decoded, joined, columns, flatten, hasPrefixes } = require("./textForms.js");
const { MAX_WHOLE, createIndex } = require("./pieces.js");
const commonWords = require("./commonWords.js");

// Shorter values are hidden where a pattern sees them, but not learned.
const MIN_SECRET = 6;
// From this length on a cut copy of a value is hidden too.
const MIN_CUT = 10;
// A text of the longest kind, scrubbed about once more. What needs more is withheld whole.
const MAX_NESTED = 1e6;
// The pieces a key is found by. Shorter values are found only between word edges.
const PIECE = 8;
// Pieces of a key in hex, and of any value too long to be compared whole. In base64 they are PIECE long.
const HEX_PIECE = 12;
const LONG_PIECE = 48;
// The first and the last LONG characters of a longer value are remembered like any value, the middle in fewer pieces.
// A form that doubles the length and drops a third of the characters still has a whole long piece in the overlap.
const LONG = 10000;
const OVERLAP = 300;
// Pieces kept in all, about 100 MB. More than that and the filter closes.
const MAX_PIECES = 6e6;
// How many layers of base64 or hex are opened.
const DEPTH = 3;
// Readings of one value that are remembered.
const VALUE_LAYERS = 4;

// How a stored piece counts where it is found.
const FREE = 1; // anywhere
const EDGED = 2; // only between word edges
const WIDE = 4; // base64: the whole run around it goes
const TOKEN = 8; // part of a key: the letters and digits around it go too
const ALONE = 16; // too short for the rest: only where nothing that names are made of touches it
const CASED = 32; // a cut made of names: only between word edges, with a capital inside

// ---------------------------------------------------------------- too common to remember

// Punctuation of prose and markup around a value; "!", "#", "$" and the like are as good as letters.
const DRESS = " \t\n*_`'\".,:;()[]{}<>|\\/=~-";

function undress(value) {
    let a = 0;
    let b = value.length;
    while (a < b && DRESS.includes(value[a]))
        a += 1;
    while (b > a && DRESS.includes(value[b - 1]))
        b -= 1;
    return value.slice(a, b);
}

// A label, a common word, a file of code: these are hidden where they stand, and nowhere else.
const FILE = /^[\w./-]{1,200}\.(?:[cm]?[jt]sx?|md|json|py|sh|css|html|ya?ml|toml|sql|txt)$/;
// a rooted path of lower-case words
const FOLDER = /^(?:[~.]{0,2}|\.[a-z]{1,40})(?:\/\.?[a-z]{1,40}(?:[-_.][a-z]{1,40}){0,8}){1,20}\/?$/;
const isPlain = (core, value) => (core.length < MIN_SECRET && value.length < MIN_CUT && /^[A-Za-z]*$/.test(core)) || LABEL.test(core) || commonWords.has(core.toLowerCase()) || FILE.test(core);
// A secret of 4 or 5 characters: of mixed kinds, and no unit, version, colour or name of a format.
const SHORT = /^(?!v\d)(?=.*[A-Za-z])(?=.*[\d!@#$%^&*?+])[^\s"'`<>()[\]{},;:=/\\|]{4,5}$/;
const TERM = /^(?:(?:yes|no|okay|ok|hey|hi|stop|wait|done|what|why|who|how|see|new|now|all|any)[!?*.+]+|[$@.%-][A-Za-z_]+|\d+(?:[kmgt]?b|[kmghdsx]|ms|px|r?em|pt|min|secs?|hrs?|th|st|nd|rd|vh|vw|fps|[kmg]?hz|am|pm)|utf\d+|sha\d|ipv\d|arm\d*|amd\d*|win\d*|http\d|h26\d|es\d+|ec2|s3|k8s|i18n|a11y|p\d\d)$/i;
// Words so common in sentences that three of them in a row say nothing.
const FILLER = new Set(("that this with from have will your them then when what were been more only some than into over such also each most must very just like make "
    + "need does done they here there where which while would could should these those other every never always again please about after before until "
    + "using used uses use set get run runs add adds file files line lines text name names value values code user users page open show shows test tests").split(" "));
// Words with space between them, or all joined by the same sign: not a command, whose words hold signs of their own.
const PHRASE = /^(?:[\p{L}\p{N}'\u2019]+[,.!?]?(?:\s+|$))+$|^[\p{L}\p{N}]+(?:([_.-])[\p{L}\p{N}]+)(?:\1[\p{L}\p{N}]+)*$/u;
// "$(mktemp" and "${NAME" are code: their letters alone would be ordinary words.
const SHELL = /^\$(?:\(\s*[A-Za-z_-]+(?:\W|$)|\{[A-Za-z_]\w*(?:\W|$))/;
const VOWEL = /[aeiouy]/g;
// a date, a time, an address
const DIGITS = /^[\d\s.:,_/T+-]*$/;
const DATE = /^(?:19|20)\d\d(?:0[1-9]|1[0-2])[0-3]\d$|^(?=\d*[^\d])[\d\s.:,_/T+-]*$/;

// A piece made of digits only, or of letters that read like part of a word or cross from one word to the next,
// also stands in harmless text. A symbol that names don't use makes even letters rare.
function isWordPiece(part) {
    if (DIGITS.test(part))
        return true;
    if (/[!^]/.test(part) || (/\d/.test(part) && /[A-Za-z]/.test(part)))
        return false;
    // digits alone, or letters of two words
    if (/[^A-Za-z]/.test(part))
        return true;
    return !/[a-z][A-Z].*[a-z][A-Z]|[A-Z]{2}[a-z]+[A-Z]/.test(part) && !/[^aeiouy]{5}/i.test(part)
        && (part.toLowerCase().match(VOWEL) ?? []).length >= 2;
}

// More than three different characters.
function isVaried(part) {
    let kinds = 0;
    for (let i = 0; i < part.length; i++) {
        if ((part.charCodeAt(i) & 0xf800) === 0xd800)
            return new Set(part).size > 3;
        if (part.indexOf(part[i]) === i && (kinds += 1) > 3)
            return true;
    }
    return false;
}

// Only letters and digits of ASCII: no escape, no sign and no second word in it.
const isBare = (value) => /^[A-Za-z0-9]*$/.test(value);

// Of a random value every piece is rare, but for a date or a ruler; of another one only those that no word has.
function rarePieces(value) {
    const share = value.length < MIN_CUT ? 1 : wordShare(value);
    if (share < 0.5)
        return (part, isOdd) => (isOdd || share < 0.25) && isVaried(part) && !DATE.test(part);
    return looksLikeKey(value) || share < 0.6 ? (part, isOdd) => isOdd && !isWordPiece(part) : undefined;
}

const LONG_RUN = /[A-Z]?[a-z]{3,}|[A-Z]{4,}/g;

// How many characters of value.slice(a, b) lie outside of its words. "deploy-p" and "Harbour!" are no part of a key,
// whatever they came from.
function outsideWords(value) {
    const upTo = new Uint32Array(value.length + 1);
    LONG_RUN.lastIndex = 0;
    for (let m = LONG_RUN.exec(value); m; m = LONG_RUN.exec(value)) {
        const { 0: run, index } = m;
        if (run.length > 3 && (wordShare(run) === 1 || commonWords.has(run.toLowerCase())))
            upTo.fill(1, index + 1, index + run.length + 1);
    }
    for (let i = 0; i < value.length; i++)
        upTo[i + 1] = upTo[i] + (upTo[i + 1] === 1 || "_./:-".includes(value[i]) ? 0 : 1);
    return (a, b) => upTo[b] - upTo[a];
}

// Lower-case words with numbers behind them, and an ending in letters, or four numbers. "vL.7pZw" is part of a password.
const HOST = /^(?:(?:[a-z]{1,40}\d{0,3}|\d{1,3})(?:[.-](?:[a-z]{1,40}\d{0,3}|\d{1,3})){0,12}\.[a-z]{2,20}|\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?(?:[/?]\S{0,300})?$/;

// Fields with their names, as in JSON: each value is remembered by itself, so of the whole no pieces are needed.
const NAMED = /[\w.-]["'][ \t]{0,8}[:=][ \t]{0,8}["'\d[{]/;

// What stands before "@host": "" when it is only a user name, undefined when there is no host.
function beforeHost(value) {
    const at = value.lastIndexOf("@");
    if (at < 1 || !HOST.test(value.slice(at + 1)))
        return undefined;
    const login = /^[a-z][\w+.-]{0,20}:\/\/[^\s:@/]{0,100}:/i.exec(value);
    const inner = value.slice(login ? login[0].length : 0, at);
    return login || /[^A-Za-z._-]/.test(inner) || wordShare(inner) < 0.5 ? inner : "";
}

// "user:password", the user in small letters like a name. Anything else with a colon could be one random value.
const USER_PAIR = /^[A-Za-z]?[a-z]+(?:[._-][a-z]+){0,5}\d{0,3}:(?!\/\/)(\S{4,200})$/;
// one or two letters across a sign: with the sign gone they also end the word in front of a value
const OVERHANG = /^[\p{L}\p{N}]{1,2}[^\p{L}\p{N}]|[^\p{L}\p{N}][\p{L}\p{N}]{1,2}$/u;

// Whether a value is another one without something in front and up to 32 characters behind, or without its end.
function isInside(value, other) {
    for (let cut = 0; cut <= 32; cut++) {
        if (other.endsWith(value, other.length - cut))
            return true;
    }
    return other.startsWith(value);
}

const base64 = (text) => Buffer.from(text).toString("base64");

// ---------------------------------------------------------------- the memory

// A letter or digit of a script that puts space between its words.
const inWord = (c) => c < 128 ? (c >= 48 && c <= 57) || (c >= 97 && c <= 122) : c < 0x2e80 && /[\p{L}\p{N}]/u.test(String.fromCharCode(c));
const BASE64_CHAR = /[A-Za-z0-9+/_=-]/;
const TOKEN_CHAR = /[A-Za-z0-9]/;

function createMemory() {
    let stretches = []; // the last long values
    const letters = createIndex(MAX_PIECES); // values as their letters and digits
    const exact = createIndex(MAX_PIECES); // values with every character, where the letters are not enough
    const seen = createIndex(MAX_PIECES);

    const whole = (index, { codes, length }, bits) => length <= MAX_WHOLE ? index.addWhole(codes, length, bits)
        : index.addPieces(codes, length, LONG_PIECE, LONG_PIECE / 2, bits & ~EDGED | FREE);

    // Every eight characters in a row that `wanted` takes: as letters and digits, and with the symbols among them.
    // plainView: flatten(value), when the caller has it.
    function pieces(value, wanted, bits, views = [false, true], step = 1, plainView = undefined) {
        const outside = outsideWords(value);
        const bare = isBare(value);
        for (const all of views) {
            // of a bare value both views are the same
            const { codes, at, length } = plainView && (!all || bare) ? plainView : flatten(value, { all });
            const part = (i) => value.slice(at[i], at[i + PIECE - 1] + 1);
            const isOdd = (i) => outside(at[i], at[i + PIECE - 1] + 1) > 1;
            (all ? exact : letters).addPieces(codes, length, PIECE, step, bits, (i) => {
                if (all && bare)
                    return false;
                const text = part(i);
                return (all ? /[^A-Za-z0-9]/.test(text) : bare || step > 1 || !OVERHANG.test(text)) && wanted(text, isOdd(i));
            });
        }
    }

    // One reading of a value. wanted: which pieces of it are remembered, if any
    function plain(value, wanted) {
        const view = flatten(value);
        const { codes, length } = view;
        const flat = length > 16 ? "" : length === value.length && isBare(value) ? value.toLowerCase() : String.fromCharCode(...codes.subarray(0, length));
        // a pair only as it is written: by its letters it is also "marta.jansen Pepper-1963"
        const usable = length >= MIN_SECRET && !commonWords.has(flat) && !USER_PAIR.test(value) && !NAME_ONLY.test(value);
        // one word, or words with space between them, would match inside other words
        const edged = length < PIECE || /\s/.test(value) || /^[^\p{L}\p{N}]*(?:\p{Lu}?\p{Ll}+|\p{Lu}+)[^\p{L}\p{N}]*$/u.test(value);
        if (usable)
            whole(letters, view, edged ? EDGED : FREE);
        if (wanted)
            pieces(value, wanted, FREE | TOKEN, undefined, undefined, view);
        // what the letters lose, a symbol at either end, or what a text could take for a tag, an escape or a line number
        if (!usable || /[<>[\\%&$^=]|0x|^\W|\W$|^\d+\W/.test(value)) {
            const all = flatten(value, { all: true });
            // "max 10" says nothing
            if (all.length >= MIN_SECRET && (length >= MIN_SECRET || !/\s/.test(value)))
                whole(exact, all, edged ? EDGED : FREE);
        }
    }

    // A copy of a value made of words that was cut: only what no ordinary name looks like.
    // holding: what each cut has to hold
    function cuts(value, holding = "") {
        const bare = isBare(value);
        if (bare && (value.length < MIN_CUT || value.length > MAX_WHOLE))
            return;
        const { codes, length } = flatten(value, { all: true });
        if (value.length >= MIN_CUT && length === value.length && length <= MAX_WHOLE && !/\s|^[~.]{0,2}\/|\/.*\//.test(value)) {
            for (let n = PIECE; n < length; n++) {
                for (const start of [0, length - n]) {
                    const part = value.slice(start, start + n);
                    const core = bare ? part : part.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
                    const bits = !/[A-Za-z]/.test(core) || !part.includes(holding) ? 0
                        : /\d|[^\w.:-]/.test(core) ? EDGED : /.[A-Z]/.test(core) ? CASED : 0;
                    if (bits !== 0)
                        exact.addWhole(codes, n, bits, start);
                }
            }
        }
        // three words in a row of a phrase
        const words = !bare && value.length <= 1000 && PHRASE.test(value) ? value.match(/[\p{L}\p{N}]+/gu) : [];
        const isRare = (word) => word.length >= 4 && !FILLER.has(word.toLowerCase()) && !commonWords.has(word.toLowerCase());
        for (let i = 0; words.length > 3 && i + 3 <= words.length; i++) {
            const three = words.slice(i, i + 3);
            if (three.filter(isRare).length >= 2 && three.join("").length >= 12)
                whole(letters, flatten(three.join("")), EDGED);
        }
    }

    function encoded(text, wanted, wide) {
        const piece = wide ? PIECE : HEX_PIECE;
        const view = flatten(text);
        if (view.length < MIN_SECRET)
            whole(exact, flatten(text, { all: true }), FREE | wide);
        else if (wanted && view.length >= piece)
            letters.addPieces(view.codes, view.length, piece, 4, FREE | wide);
        else
            whole(letters, view, FREE | wide);
        // the letters lose "+" and "/", which the form for URLs writes as "-" and "_"
        if (wanted && /[+/]/.test(text)) {
            for (const form of [text, text.replace(/\+/g, "-").replace(/\//g, "_")])
                pieces(form, () => true, FREE | wide, [true]);
        }
    }

    // isShort: it is all that was removed, so it may be shorter than MIN_SECRET
    function add(value, isShort = false) {
        if (isShort && SHORT.test(value) && !TERM.test(value)) {
            const { codes, length } = flatten(value, { all: true });
            exact.addExact(codes, length, ALONE);
        }
        if (value.length < MIN_SECRET || SHELL.test(value) || FOLDER.test(value) || isPlain(undress(value), value) || value.includes(MARKER) || !seen.isNew(value))
            return;
        // "user:password@host": found whole, and in pieces only what stands before the host
        const inner = beforeHost(value);
        if (inner !== undefined || NAMED.test(value)) {
            if (inner)
                add(inner, true);
            if (inner !== undefined) {
                // a cut across the sign shows the end of the password
                const at = value.lastIndexOf("@");
                pieces(value.slice(Math.max(0, at - PIECE + 1), at + PIECE), (part) => part.includes("@"), FREE, [true]);
                cuts(value, "@");
            }
            return store(value);
        }
        // no cuts: they would be its word
        if (NAME_ONLY.test(value))
            return store(value);
        // no pieces across the colon: "nPepper1" would take the "then" in front of the password along
        const pair = USER_PAIR.exec(value);
        if (pair) {
            add(pair[1], true);
            cuts(value, ":");
            return store(value);
        }
        if (value.length > LONG) {
            // its ends in full; the rest in long pieces, and as it is written also in every eighth short one.
            // A part at a time, so that no form of it needs much memory.
            add(value.slice(0, LONG));
            add(value.slice(-LONG));
            // The same stretch comes again without its name or its quotes: its middle is there already.
            if (stretches.some((other) => isInside(value, other)))
                return;
            stretches = [value, ...stretches.slice(0, 3)];
            for (let i = 0; i < value.length; i += LONG) {
                const part = value.slice(i, i + LONG + OVERLAP);
                store(part);
                const wanted = rarePieces(part);
                if (wanted)
                    pieces(part, wanted, FREE | TOKEN, undefined, PIECE);
            }
            return;
        }
        const wanted = rarePieces(value);
        cuts(value);
        const once = base64(value);
        const unpadded = once.replace(/=+$/, "");
        for (const form of new Set([once, unpadded, unpadded.replace(/\+/g, "-").replace(/\//g, "_")]))
            whole(letters, flatten(base64(form).replace(/=+$/, "")), FREE | WIDE);
        store(value, wanted);
    }

    // A value in every form it can be written in. wanted: which pieces of it are remembered, if any
    function store(value, wanted) {
        for (const { s } of isBare(value) ? [{ s: value }] : layers(written(value), VALUE_LAYERS)) {
            if (s.length < MIN_SECRET)
                break;
            plain(s, wanted);
            // cut in a URL, half of the piece can be escapes
            const url = wanted && !isBare(s) ? encodeURIComponent(s.replace(/\p{Cs}/gu, "\ufffd")) : s;
            if (url !== s)
                pieces(url, (part) => part.includes("%"), FREE, [true]);
            const forms = /[^\x00-\x7f]/.test(s) ? new Set([s, s.normalize("NFC"), s.normalize("NFD")]) : [s];
            for (const form of forms) {
                // two zero bytes in front, for the offsets
                const all = Buffer.from(`\0\0${form}`, "utf8");
                const bytes = all.subarray(2);
                // as the bytes read one by one
                if (bytes.length !== form.length)
                    plain(bytes.toString("latin1"));
                const once = bytes.toString("base64");
                // base64 as it reads inside longer data, at each of the three byte offsets
                for (const offset of [0, 1, 2]) {
                    encoded((offset === 0 ? once : all.toString("base64", 2 - offset)).slice(Math.ceil(offset * 4 / 3), Math.floor((offset + bytes.length) * 4 / 3)), wanted, WIDE);
                }
                // its last character counts when nothing follows
                if (wanted)
                    encoded(once.replace(/={1,2}$/, "").slice(-12), wanted, WIDE);
                encoded(bytes.toString("hex"), wanted, 0);
            }
        }
    }

    // Also learns from what the text encodes: a login, a Kubernetes secret, base64 of a settings file.
    // work: how many characters may still be scrubbed again, for all the values and encoded parts of one text
    function learn(original, scrubbed, depth = 0, work = { left: MAX_NESTED }) {
        const done = new Set();
        for (const { gap, before } of removed(original, scrubbed)) {
            // the same value under the same name once
            const key = `${toldBySecretName(gap, before)}${before.slice(-60)}\u0000${gap}`;
            if (!done.has(key) && done.add(key))
                fromGap(gap, before, add, work);
        }
        fromLists(original, add);
        const kube = /\bkind["']?[ \t]{0,8}:[ \t]{0,8}["']?Secret\b/.test(original);
        const opened = written(decoded(original));
        for (const text of new Set([opened, joined(opened)].flatMap((layer) => layer ? [...encodedRuns(layer.s)].map((run) => run.text) : []))) {
            if (LOGIN.test(text)) {
                // whole, but not in pieces: the user name is no secret
                store(text.trim());
                add(text.slice(text.indexOf(":") + 1).trim(), true);
            }
            if (kube)
                fromGap(text.trim(), "password=", add, work);
            if (depth < DEPTH - 1) {
                spend(work, text.length);
                learn(text, scrubStrict(text), depth + 1, work);
            }
        }
    }

    // ------------------------------------------------------------ finding

    // Stretches of one reading that hold a learned value, as places in the first text.
    function look(text, { s, from, to }, index, view, found, split = false) {
        const { codes, at, length } = view;
        const last = (i) => to[s.codePointAt(at[i]) > 0xffff ? at[i] + 1 : at[i]];
        // no edge: two letters that stand side by side in the text, written as they are
        const isEdge = (i) => i === 0 || i === length || from[at[i]] !== last(i - 1)
            || !inWord(codes[i]) || !inWord(codes[i - 1]) || to[at[i]] - from[at[i]] > 1 || last(i - 1) - from[at[i - 1]] > 1;
        const inName = (i) => i >= 0 && i < length && (inWord(codes[i]) || codes[i] === 45 || codes[i] === 95);
        let start = 0;
        let end = 0;
        let bits = 0;
        // how far widening has already gone: what lies before it is not read again
        let widened = 0;
        const widen = (a, b, char) => {
            if (b <= widened)
                return;
            while (a > widened && char.test(text[a - 1]))
                a -= 1;
            while (b < text.length && char.test(text[b]))
                b += 1;
            widened = b;
            found.push([a, b]);
        };
        const close = () => {
            if (end === 0)
                return;
            // in a table each cell goes by itself, not the rows between
            let a = start;
            for (let i = start + 1; i <= end; i++) {
                if (i < end && (!split || (from[at[i]] >= last(i - 1) && from[at[i]] - last(i - 1) < 4)))
                    continue;
                if ((bits & (WIDE | TOKEN)) !== 0 && !split)
                    widen(from[at[a]], last(i - 1), (bits & WIDE) !== 0 ? BASE64_CHAR : TOKEN_CHAR);
                else
                    found.push([from[at[a]], last(i - 1)]);
                a = i;
            }
            end = 0;
        };
        index.find(codes, length, (i, size, kind) => {
            if ((kind & FREE) === 0 && !((kind & EDGED) !== 0 && isEdge(i) && isEdge(i + size)) && !((kind & ALONE) !== 0 && !inName(i - 1) && !inName(i + size))
                && !((kind & CASED) !== 0 && isEdge(i) && isEdge(i + size) && /[A-Z]/.test(s.slice(at[i] + 1, at[i + size - 1] + 1))))
                return false;
            if (end === 0 || i > end) {
                close();
                start = i;
                bits = 0;
            }
            end = Math.max(end, i + size);
            bits |= kind;
            return false;
        });
        close();
    }

    // Every way to read the text as one piece: as it stands, without its line breaks, and column by column.
    function* wholes(layer) {
        yield { layer };
        for (const how of ["marks", ...hasPrefixes(layer.s) ? ["places"] : []]) {
            const line = joined(layer, how);
            if (line)
                yield { layer: line, isJoined: true };
        }
        const table = columns(layer);
        if (table)
            yield { layer: table, isTable: true };
    }

    function* readings(text) {
        const first = written(text);
        yield* wholes(first);
        const broken = breaksFirst(first);
        if (broken)
            yield* wholes(broken);
        // breaks and tables that were escaped themselves
        const last = layers(first).at(-1);
        if (last !== first)
            yield* wholes(last);
    }

    // Stretches of the text to hide, unsorted. `bad` judges what base64 or hex in it decodes to.
    function spans(text, bad, depth) {
        const found = [];
        const judged = new Map(); // what a run decodes to -> does it go
        const isBad = (inside) => {
            if (!judged.has(inside)) {
                // still encoded after the last layer: it can't be judged, so it goes
                judged.set(inside, depth === 0 || LOGIN.test(inside) || bad(inside) || scrubStrict(inside) !== inside || spans(inside, bad, depth - 1).length > 0);
            }
            return judged.get(inside);
        };
        const bare = exact.size() > 0 && joined(written(text), "bare");
        if (bare)
            look(text, bare, exact, flatten(bare.s, { all: true }), found);
        for (const { layer: start, isJoined, isTable } of readings(text)) {
            const open = percentFirst(start);
            const all = open ? [...layers(open), ...layers(start)] : layers(start);
            for (const layer of all) {
                // joining changes nothing for the letters alone, until escapes are opened in it
                if (letters.size() > 0 && !(isJoined && layer === start)) {
                    look(text, layer, letters, flatten(layer.s), found, isTable);
                    if (layer.s.includes("\x1b"))
                        look(text, layer, letters, flatten(layer.s, { cut: true }), found, isTable);
                    if (hasPrefixes(layer.s))
                        look(text, layer, letters, flatten(layer.s, { prefixes: true }), found, isTable);
                }
                if (exact.size() > 0)
                    look(text, layer, exact, flatten(layer.s, { all: true }), found, isTable);
            }
            const { s, from, to } = all.at(-1);
            for (const run of [...encodedRuns(s), ...isJoined ? joinedRuns(all.at(-1)) : []]) {
                if (isBad(run.text))
                    found.push([from[run.start], to[run.end - 1]]);
            }
        }
        return found;
    }

    function redact(text, bad = () => false, marker = MARKER) {
        const chunks = [];
        let done = 0;
        for (const [a, b] of spans(text, bad, DEPTH).sort((x, y) => x[0] - y[0])) {
            if (a >= done)
                chunks.push(text.slice(done, a), marker);
            done = Math.max(done, b);
        }
        return chunks.join("") + text.slice(done);
    }

    return { learn, learnWithheld: (text) => fromPairs(text, add), redact };
}

module.exports = { createMemory };
