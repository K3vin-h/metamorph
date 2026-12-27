"use strict";
// The only way log text reaches a page or a pane. What leaves is a Safe, and only this module makes one.
// Best effort on unknown secrets, strict on everything it was told about. When unsure, hide.
const { present, NO_CALL } = require("./privacy.js");
const { WITHHELD: UNSAFE, scrubStrict } = require("./sensitive.js");
const { createMemory } = require("./learned.js");
const { Unanchored } = require("./removals.js");
const { lineMatcher, MIN_LINE, LINE_NUMBER } = require("./pieces.js");
const { GAP, written, layers, decoded } = require("./textForms.js");
const { hideRandom } = require("./keyShape.js");

const HIDDEN = "[hidden]";
const MARKER = "[REDACTED]";
const DENIED = "[withheld: matches a deny rule]";
// The only reasons a caller may pass through; anything else it says is replaced.
const REASONS = new Set([DENIED, NO_CALL, UNSAFE]);
// The most one learn or deny call reads.
const MAX_INPUT = 1e6;
// The most one text call shows. present() would cut a longer text, and a cut text is never shown.
const MAX_SHOWN = 2e5;
const OPTIONS = new Set(["raw", "denied", "max"]);
// Stands for what the memory hid until the scrub has run: "[REDACTED]" in front of a value would vouch for it.
const PLACE = "\uE004";

// ---------------------------------------------------------------- Safe

const KEY = Symbol("safeText");

class Safe {
    #text;
    constructor(key, text) {
        if (key !== KEY)
            throw new TypeError("Safe is made by safeText.js only");
        this.#text = text;
        Object.freeze(this);
    }
    static is(value) {
        return value !== null && typeof value === "object" && #text in value;
    }
    static read(value) {
        if (!Safe.is(value))
            throw new TypeError("not a Safe value");
        return value.#text;
    }
}
Object.freeze(Safe);
Object.freeze(Safe.prototype);

const make = (text) => new Safe(KEY, text);
const reveal = (safe) => Safe.read(safe);

// metamorph's own words. The frozen arrays are what a template literal hands to its tag.
function own(strings, ...values) {
    if (!Array.isArray(strings) || !Object.isFrozen(strings) || !Array.isArray(strings.raw)
        || !Object.isFrozen(strings.raw) || strings.length !== values.length + 1
        || !strings.every((s) => typeof s === "string"))
        throw new TypeError("own is a template tag");
    let text = strings[0];
    values.forEach((value, i) => {
        if (!Number.isFinite(value) && !Safe.is(value))
            throw new TypeError("own takes Safe values and numbers only");
        text += (Safe.is(value) ? reveal(value) : String(value)) + strings[i + 1];
    });
    return make(text);
}

// Short camelCase words only: a key can carry log text as well as a value can.
const NAME = /^[a-z][A-Za-z]{0,30}$/;

// A copy with every value read once and checked, so what is checked is what gets written. A key can hold log
// text and still look like a name, so an error tells how deep it happened, never where.
function plain(value, depth, open) {
    const refuse = (what) => {
        throw new TypeError(`output: ${what}, ${depth === 0 ? "at the top" : `${depth} below the top`}`);
    };
    if (value === null || typeof value === "boolean" || Number.isFinite(value))
        return value;
    if (Safe.is(value))
        return reveal(value);
    if (typeof value !== "object")
        refuse(`a ${typeof value}`);
    const list = Array.isArray(value);
    const proto = Object.getPrototypeOf(value);
    if (list ? proto !== Array.prototype : proto !== Object.prototype && proto !== null)
        refuse("a class instance");
    if (open.has(value))
        refuse("a cycle");
    open.add(value);
    const keys = Reflect.ownKeys(value).filter((k) => !(list && k === "length"));
    if (list && (keys.length !== value.length || keys.some((k, i) => k !== String(i))))
        refuse("an array with holes or extra keys");
    const out = list ? [] : Object.create(null);
    for (const k of keys) {
        if (!list && (typeof k !== "string" || !NAME.test(k) || k === "toJSON"))
            refuse("a bad key");
        const property = Object.getOwnPropertyDescriptor(value, k);
        if (!property.enumerable || !("value" in property))
            refuse("a hidden or computed property");
        out[k] = plain(property.value, depth + 1, open);
    }
    open.delete(value);
    return out;
}

const output = (tree) => JSON.stringify(plain(tree, 0, new Set()));

// ---------------------------------------------------------------- cleaning

// Terminal escape sequences, whole: OSC and the other string types, CSI, and the short forms.
const SEQUENCE = /(?:\x1b\]|\x9d)[^\x07\x1b\x9c\n]*(?:\x07|\x1b\\|\x9c)?|(?:\x1b[P_^X]|[\x90\x98\x9e\x9f])[^\x1b\x9c\n]*(?:\x1b\\|\x9c)?|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]/g;
// Everything that can hide or reorder text (control, format, line and paragraph separators and more), but for newline and tab.
const INVISIBLE = /(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Variation_Selector}\p{Default_Ignorable_Code_Point}]/gu;

// A copy in other letter case or wrapped at another place reads the same.
const squash = (text) => text.toLowerCase().replace(/\s+/g, "");
const MIN_SQUASHED = 32;

// The private-use characters are the filter's own marks, so a text can't bring any.
const ownMarks = (text) => text.replace(/[\uE000-\uE005]/g, "\ufffd");
const visible = (text) => ownMarks(text).replace(INVISIBLE, "");
const clean = (text) => visible(text.replace(SEQUENCE, ""));
// The same with `mark` where something was taken out. Without a mark the word behind it would stick to the one
// before, and a value would be learned, or missed, with its neighbour attached.
const apart = (text, mark) => ownMarks(text).replace(/\r\n/g, "\n").replace(SEQUENCE, mark).replace(INVISIBLE, mark);
// With terminal codes still in it: a code that was cut off would take the first letter of a value along.
const marked = (text) => ownMarks(text).replace(/\r\n/g, "\n").replace(INVISIBLE, (c) => /[\x07\x1b\x90-\x9f]/.test(c) ? c : GAP);

// Where one string ends and the next goes on: between them only signs that join, and at least one of them or a line break.
const JOINED = /(["'`])(?=[ \t]{0,40}[+.|&~<>\\/\r\n])[ \t\r\n+.|&~<>\\/_]{1,80}\1/g;

const WHOLE_STRING = /(?<!\\)(["'`])(?:\\[^\n]|(?!\1)[^\\\n]){0,5000}\1/g;

// Joined strings as one, with GAP where they met. Read from string to string, because "/" alone looks like a join, and
// a wrong one would turn code into strings and strings into code.
function joinStrings(text) {
    let out = "";
    let copied = 0;
    let last = { quote: "", end: 0 };
    for (const m of text.matchAll(WHOLE_STRING)) {
        const between = m.index - last.end <= 80 ? text.slice(last.end, m.index) : "x";
        // in a shell a backslash at the end of a line only parts one argument from the next
        const isJoin = m[1] === last.quote && /^[ \t\r\n+.|&~<>\\/_]+$/.test(between) && /[+.|&~<>\\\r\n]/.test(between)
            && (last.isAssigned || !/^[ \t]*\\\r?\n[ \t]*$/.test(between));
        if (isJoin) {
            out += text.slice(copied, last.end - 1) + GAP;
            copied = m.index + 1;
        }
        const isAssigned = isJoin ? last.isAssigned : /[=:(][ \t]{0,8}$/.test(text.slice(Math.max(0, m.index - 10), m.index));
        last = { quote: m[1], end: m.index + m[0].length, isAssigned };
    }
    // a string can also go on behind a backslash at the end of its line
    return (out + text.slice(copied)).replace(/(?<=[^\s\\])\\\r?\n[ \t]{0,80}/g, GAP);
}

// The text around each join. Not all of the text: each reading is scrubbed again.
function aroundJoins(text) {
    const joined = joinStrings(text);
    let around = "";
    for (let at = joined.indexOf(GAP), end = 0; at !== -1; at = joined.indexOf(GAP, end)) {
        const start = Math.max(end, at - 400);
        end = at + 1000;
        for (let next = joined.lastIndexOf(GAP, end); next > at; next = joined.lastIndexOf(GAP, end)) {
            at = next;
            end = at + 1000;
        }
        around += `${joined.slice(start, end)}\n`;
    }
    return around.replaceAll(GAP, "");
}

// A copy of a tool input with every string and key put through `take`.
function cleanRaw(raw, take) {
    let nodes = 0;
    let size = 0;
    const string = (s) => {
        if ((size += s.length) > MAX_SHOWN)
            throw new Error("too long");
        return take(s);
    };
    const walk = (v, depth) => {
        if ((nodes += 1) > 50000 || depth > 32)
            throw new Error("too deep");
        if (typeof v === "string")
            return string(v);
        if (v === null || typeof v !== "object")
            return v;
        if (Array.isArray(v))
            return v.map((child) => walk(child, depth + 1));
        const out = {};
        for (const k of Object.keys(v)) {
            Object.defineProperty(out, string(k), { value: walk(v[k], depth + 1),
                enumerable: true, writable: true, configurable: true });
        }
        return out;
    };
    return walk(raw, 0);
}

// ---------------------------------------------------------------- the filter

function createFilter() {
    const memory = createMemory();
    const denied = lineMatcher();
    const squashed = lineMatcher(); // the same lines without case and space, their long pieces only
    const short = new Set(); // denied texts too short for the line matcher
    let sealed = false;
    let broken = false;

    // A log text or a withheld text that could not be taken in: a shorter copy of what it held could be
    // anywhere, so from here on nothing leaves.
    function take(text, use) {
        try {
            if (text === undefined || text === null || broken)
                return;
            if (typeof text !== "string" || text.length > MAX_INPUT)
                throw new Error("unreadable");
            use(text);
        }
        catch {
            broken = true;
        }
    }

    // Escape sequences can carry a secret (a window title), and escapes can hide one from the patterns.
    function readingsOf(text) {
        const readings = new Set([clean(text), visible(text), apart(text, "\n")]);
        for (const reading of [...readings]) {
            const opened = decoded(reading);
            readings.add(clean(opened.replaceAll(GAP, ""))).add(apart(opened.replaceAll(GAP, "\n"), "\n"));
            // JSON inside JSON: one layer of backslashes at a time keeps the quotes of a value apart from those around it
            for (let i = 0, layer = reading; i < 4 && /\\{2}["'\\]/.test(layer); i++)
                readings.add(layer = layer.replace(/\\(["'\\/])/g, "$1"));
        }
        const around = aroundJoins(clean(decoded(clean(text)).replaceAll(GAP, "")));
        if (around !== "")
            readings.add(around);
        return readings;
    }

    const learn = (text) => take(text, () => {
        for (const reading of readingsOf(text)) {
            const scrubbed = scrubStrict(reading);
            if (scrubbed === UNSAFE)
                throw new Error("unscrubbed");
            try {
                memory.learn(reading, scrubbed);
            }
            catch (err) {
                // What was removed from this one text can't be told, so its copies are withheld whole.
                if (!(err instanceof Unanchored))
                    throw err;
                withhold(reading);
            }
        }
    });

    function withhold(reading) {
        const whole = reading.trim();
        if (whole === "")
            return;
        if (whole.length < MIN_LINE)
            short.add(whole);
        else if (denied.addLines(reading) === 0)
            denied.add(whole);
        for (const line of reading.split("\n")) {
            const flat = squash(line.replace(LINE_NUMBER, ""));
            if (flat.length >= MIN_SQUASHED)
                squashed.add(flat);
        }
        // a password of a withheld file must not show where it stands alone
        memory.learnWithheld(reading);
    }

    const deny = (text) => take(text, () => readingsOf(text).forEach(withhold));

    function isDenied(text) {
        // a withheld line may hold escapes of its own, so every layer counts
        return layers(written(text)).map(({ s }) => s.replaceAll(GAP, "")).some((reading) => denied.quotes(reading) || squashed.quotes(squash(reading)) || (short.size > 0
            && (short.has(reading.trim()) || reading.split("\n").some((l) => short.has(l.replace(LINE_NUMBER, "").trim())))));
    }

    function filtered(value, { raw, denied: reason, max }, random) {
        const seen = [];
        // What was taken out of a text still parts its words, so the memory looks before it is gone.
        const cleaned = (original) => {
            seen.push(clean(original));
            const whole = marked(original);
            return whole === seen.at(-1) && !whole.includes("\\\\") && whole.search(JOINED) === -1 ? whole : memory.redact(whole, isDenied, PLACE).replace(SEQUENCE, "").replace(INVISIBLE, "").replaceAll(GAP, "");
        };
        let input;
        if (raw === undefined || raw === null) {
            const original = String(value ?? "");
            if (original.length > MAX_SHOWN)
                return HIDDEN;
            input = { text: cleaned(original) };
        }
        else
            input = { raw: cleanRaw(raw, cleaned) };
        if (reason)
            return REASONS.has(reason) ? reason : DENIED;
        // Before the scrub and after it: a redaction would change a denied line out of recognition.
        if (seen.some(isDenied))
            return DENIED;
        const shown = present(input);
        if (shown.withheld)
            return shown.text;
        if (shown.truncated)
            return HIDDEN;
        let out = memory.redact(shown.text, isDenied).replaceAll(PLACE, MARKER);
        if (isDenied(out))
            return DENIED;
        if (random)
            out = hideRandom(out);
        return max === undefined ? out : out.slice(0, max);
    }

    // An option that is misspelled or half filled in could have meant "withhold", so it shows nothing.
    function understood(options) {
        if (options === null || typeof options !== "object" || Array.isArray(options)
            || !Reflect.ownKeys(options).every((k) => OPTIONS.has(k)))
            return false;
        const { denied: reason, max } = options;
        return (!("denied" in options) || typeof reason === "boolean" || (typeof reason === "string" && reason !== ""))
            && (max === undefined || (Number.isInteger(max) && max >= 0));
    }

    function guarded(value, options, random) {
        try {
            return make(!sealed || broken || !understood(options) ? HIDDEN : filtered(value, options, random));
        }
        catch {
            return make(HIDDEN);
        }
    }

    const text = (value, options = {}) => guarded(value, options, true);
    // Whole ID shapes skip the random check only; learned and denied text still hides them.
    const ID = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|a(?:[a-z_]{1,30}-)?[0-9a-f]{16}|(?:toolu|msg|req)_[A-Za-z0-9]{8,64}|[0-9a-f]{40}|sha256:[0-9a-f]{64})$/;
    const id = (value) => guarded(value, {}, !(typeof value === "string" && ID.test(value)));

    return Object.freeze({ learn, deny, seal: () => { sealed = true; }, text, id });
}

module.exports = { createFilter, own, reveal, output };
