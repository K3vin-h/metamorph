"use strict";
// What in a removed stretch of a log is worth remembering: learned.js takes the values from here.
// Every pattern here grows in line with the text: repeats are bounded or cannot overlap.
const { WITHHELD, scrubStrict, isSensitiveName } = require("./sensitive.js");
const { holdsSecret } = require("./secretNames.js");
const { passwordShaped } = require("./passwordShape.js");
const { LOGIN, MARKER, PUBLIC, PATH, CODE, VERSION, asText, hasBoth, looksLikeKey } = require("./keyShape.js");
const { LINE_NUMBER } = require("./pieces.js");

// Words of a name, in any case style, that mean it holds a secret.
const SECRET_WORD = /^(?:pw|pins?|otp|keys?|auth|cred|creds|private|priv|salt|seed|psk|hmac|jwt|login|cookies?)$|(?:pass|passwd|password|pwd|key|auth|secret|token)$/;
const SECRET_INSIDE = /passw|passphrase|secret|token|credential|mnemonic|apikey|privkey|cookie/;

function secretName(name) {
    // the scrubber takes what stands under "login", but that is who logs in
    if (/^login$/i.test(name))
        return false;
    if (isSensitiveName(name) || holdsSecret(name))
        return true;
    const spaced = name.slice(-100).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").toLowerCase();
    return SECRET_INSIDE.test(spaced) || spaced.split(/[^a-z]+/).some((word) => SECRET_WORD.test(word));
}

const LABEL = /^(?:(?:proxy-)?authorization|(?:set-)?cookie|x-api-key|x-auth-token|bearer|basic|token|digest|password|passwd|passphrase|secret|api[_-]?key|value|name|key)$/i;
// What code writes after "password:" and nobody can use as one. Anything else there stays learned.
const PROGRAMMING = /^(?:string|number|boolean|object|function|undefined|required|optional|process)$/i;
const COOKIE_ATTRIBUTE = /^(?:path|domain|expires|max-age|samesite)$/i;
const OPENING = "\"'`,;(){}[]<>\\";
const CLOSING = OPENING + ".:";
const PEM_EDGE = /-----(?:BEGIN|END) [A-Z0-9 ]{0,60}-----/g;
// A removed structure longer than this is learned by its parts only.
const MAX_WHOLE = 10000;
// A quoted string, and whether it is a key.
const STRING = /(?<!\\)"((?:\\[\s\S]|[^"\\\n]){1,2000})"([ \t]{0,8}[:=])?|(?<!\\)'((?:\\[\s\S]|[^'\\\n]){1,2000})'([ \t]{0,8}[:=])?/g;
const FIELD_NAME = /^[ \t]{0,40}["']?([A-Za-z_][\w. -]{0,60})["']?[ \t]{0,8}[=:](?!=)/;
// name = value and name: value, the value up to the end of its field or of its line
const PAIR = /(?<![\w.-])([\w.-]{1,160})["']?[ \t]{0,8}[=:][ \t]{0,8}(?:"((?:\\[\s\S]|[^"\\\n]){1,2000})"|'([^'\n]{1,2000})'|([^\s;&,"'}\]]{1,2000}))/g;
const LINE_PAIR = /(?<![\w.-])([\w.-]{1,160})["']?[ \t]{0,8}[=:][ \t]{0,8}()()([^\n]{1,2000})/g;

// Punctuation around a value. By hand: a regular expression anchored at the end is quadratic on long runs.
// A trailing "=" is base64 padding, unless a label stands in front of it.
function trimEdges(s) {
    const text = s.trim();
    let a = 0;
    let b = text.length;
    while (a < b && OPENING.includes(text[a]))
        a += 1;
    while (b > a && CLOSING.includes(text[b - 1]))
        b -= 1;
    const value = text.slice(a, b).trim();
    let end = value.length;
    while (value[end - 1] === "=")
        end -= 1;
    return end < value.length && LABEL.test(value.slice(0, end)) ? "" : value;
}

// The value without the words in front of it, and whether the word it lost could have been part of it.
function unlabel(run) {
    let value = run;
    let doubtful = false;
    for (let i = 0; i < 8; i++) {
        let next = value.replace(/^(?:(?:proxy-)?authorization|(?:set-)?cookie|x-api-key|x-auth-token)\s*:\s*/i, "")
            .replace(/^(?:bearer|basic|token|digest)\s+/i, "");
        if (next.includes("_authToken="))
            next = next.replace(/^\S*_authToken=/, "");
        const name = /^[+\- ]?([A-Za-z_][\w.-]{0,100})=(?=[^=])/.exec(next);
        if (name) {
            doubtful ||= !secretName(name[1]) && name[1] !== name[1].toUpperCase();
            next = next.slice(name[0].length);
        }
        next = trimEdges(next);
        if (next === value)
            return { value, doubtful };
        value = next;
    }
    return { value, doubtful };
}

// A name that says no more than that the value stands here.
const HOLDS_VALUE = /(?:val(?:ue)?|content|default|data|text)$/i;
// Beside a password: another one of the kind.
const ANOTHER = /^(?:old|new|prev(?:ious)?|current|next|last|confirm\w*|repeat\w*|retype\w*|backup|recovery|answer)$/i;
// A user, a host, a database or a date: words in lower case and numbers. Anything else with both can be a secret.
const ID = /^[a-z]*\d{0,4}(?:[._-][a-z]*\d{0,4})*$/;
const looksSecret = (value) => looksLikeKey(value) || passwordShaped(value) || (hasBoth(value) && !ID.test(value) && !/\s/.test(value));
// Whether one of the fields is named like a secret: then the other names tell what they hold, a user, a host, a date.
const fieldsOf = (text) => text.split(/[;&,{}[\]|\n]/);
const namesSecret = (text) => fieldsOf(text).some((field) => secretName(FIELD_NAME.exec(field)?.[1] ?? ""));

// Where the values start whose name is not that of a secret, while another one in the same braces is.
function besideSecret(text) {
    const outer = [];
    const names = [];
    let braces = { secret: false };
    for (const m of text.matchAll(/([{[])|([}\]])|(?<![\w.-])([A-Za-z_][\w.-]{0,60})["']?[ \t]{0,8}[=:](?!=)\s{0,40}/g)) {
        if (m[1]) {
            outer.push(braces);
            braces = { secret: false };
        } else if (m[2]) {
            braces = outer.pop() ?? { secret: false };
        } else if (secretName(m[3])) {
            braces.secret = true;
        } else if (!HOLDS_VALUE.test(m[3]) && !ANOTHER.test(m[3])) {
            names.push({ start: m.index + m[0].length, braces });
        }
    }
    return new Set(names.filter((name) => name.braces.secret).map((name) => name.start));
}

// The values inside a removed structure, connection string, query or cookie list.
function* parts(text, isCookie) {
    // every cookie can be a login, whatever it is called
    const beside = isCookie ? new Set() : besideSecret(text);
    for (const m of text.matchAll(STRING)) {
        const value = m[1] ?? m[3];
        if (m[2] === undefined && m[4] === undefined && (!beside.has(m.index) || looksSecret(value)))
            yield value;
    }
    let next = 0;
    // a field with no name is an item only in a list: in other removed text it is half a sentence
    const list = /^[\s"']{0,8}[[{]/.test(text);
    for (const field of fieldsOf(text)) {
        const name = FIELD_NAME.exec(field);
        const start = next + (/^\s*/.exec(field.slice(name?.[0].length ?? 0))[0].length + (name?.[0].length ?? 0));
        next += field.length + 1;
        if (beside.has(start) && !looksSecret(trimEdges(field.slice(name?.[0].length ?? 0))))
            continue;
        if (name ? !COOKIE_ATTRIBUTE.test(name[1]) : list)
            yield trimEdges(field.slice(name ? name[0].length : 0));
    }
}

// The name a removed stretch stood under, if it was NAME=value. Everything else was taken by a rule that
// knows a secret by itself, so it counts as secret.
function nameOf(gap, before) {
    // a flag ("-p=") is not a name
    const sign = before[before.length - (/["']/.test(before.slice(-1)) ? 2 : 1)];
    const outer = sign === "=" && /(?<![\w.-])([A-Za-z_][\w.-]{0,100})=["']?$/.exec(before);
    if (outer)
        return outer[1];
    const login = /(?<![\w.-])(login)["']?[ \t]{0,8}:[ \t]{0,8}["']?$/i.exec(before);
    if (login)
        return login[1];
    // a whole NAME=value line starts at the margin
    return before === "" || before.endsWith("\n") ? /^[+\- ]?([A-Za-z_]\w{0,100})=(?=[^=])/.exec(gap)?.[1] : undefined;
}

// A value that stood where a secret stands: itself, its first field, and what it encodes.
function secretValue(value, add) {
    if (PROGRAMMING.test(value))
        return;
    add(value);
    const head = value.split(/[;&]/, 1)[0];
    if (head !== value)
        add(trimEdges(head));
    if (!/^[A-Za-z0-9+/_-]{8,4000}={0,2}$/.test(value))
        return;
    const decoded = asText(Buffer.from(value, "base64"))?.trimEnd();
    if (decoded !== undefined) {
        if (!LOGIN.test(decoded))
            add(decoded);
        if (decoded.includes(":"))
            add(decoded.slice(decoded.indexOf(":") + 1));
    }
}

// The address of a program on this machine.
const LOCAL = /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d{1,5})?\/?$/;

// Every NAME=value and "name: value" of a text, taken as if the name were secret. For withheld content.
function fromPairs(text, add) {
    const done = new Set();
    for (const pattern of [PAIR, LINE_PAIR]) {
        for (const m of text.matchAll(pattern)) {
            const value = m[2] || m[3] || m[4];
            if (!done.has(value) && done.add(value) && !VERSION.test(value) && !LOCAL.test(value))
                fromGap(value, m[4] === undefined ? "password=\"" : "password=", (found, isShort) => add(found, isShort && secretName(m[1])), undefined, 3);
        }
    }
}

// A list of passwords written without quotes, in brackets or as YAML items: no scrub rule takes it.
const LIST_NAME = /pass|pwd|secret|token|credential|mnemonic|phrase/i;
const FLOW_LIST = /(?<![\w.-])([A-Za-z_][\w.-]{0,100})["']?[ \t]{0,8}[:=][ \t]{0,8}[[{]([^[\]{}\n]{1,2000})[\]}]/g;
const BLOCK_LIST = /(?<![\w.-])([A-Za-z_][\w.-]{0,100})["']?[ \t]{0,8}:[ \t]{0,8}\r?\n((?:[ \t]{0,40}-[ \t]{1,8}[^\n]{1,200}(?:\n|$)){1,50})/g;

// "login": "user:password". Not a time, an address or a port.
const LOGIN_PAIR = /(?<![\w-])login["']?[ \t]{0,8}[:=][ \t]{0,8}["']?[A-Za-z_][\w.@+-]{0,63}:(?!\/\/|\d{1,5}(?:[/"'\s]|$))([^\s"'`]{4,200})/gi;

function fromLists(text, add) {
    // remembered whether the scrubber marks it or not
    for (const [, password] of text.matchAll(LOGIN_PAIR))
        secretValue(password, add);
    for (const [pattern, between] of [[FLOW_LIST, /,/], [BLOCK_LIST, /\n/]]) {
        for (const [, name, items] of text.matchAll(pattern)) {
            if (!LIST_NAME.test(name))
                continue;
            for (const item of items.split(between)) {
                // one word each: words with space between them are code or prose
                const value = trimEdges(item.replace(/^[ \t]{0,40}-[ \t]{1,8}/, ""));
                if (!/[\s=:]/.test(value))
                    secretValue(value, add);
            }
        }
    }
}

// A removed stretch can run on past the value, to the end of a command or a line of code: the next flag, shell
// operator or closing quote may end it. That is a guess, so the whole stretch is remembered as well, and only the
// single words behind the cut are not, unless they look like a key. Inside quotes or a tag nothing is cut.
const NEXT = /[ \t](?=--?[A-Za-z][\w-]{0,40}(?:[= \t]|$)|(?:&&|\|\|?|[;>#]|\/\/)(?:[ \t]|$))|["'`][,;)\]}]{0,3}[ \t]/;

const ARROW = /["'`]?[ \t]{0,8}(?:->|\u2192|(?<=["'`][ \t]{0,8})=>)[ \t]{0,8}["'`]?/;
const QUOTED_ARROW = /["'`][ \t]{0,8}(?:->|\u2192|=>)[ \t]{0,8}["'`]/;

function narrow(line) {
    const next = NEXT.exec(line.slice(1));
    return next && next.index > 0 ? line.slice(0, next.index + 1) : line;
}

const wordsOf = (line) => [...line.split(/[\s;]+/), ...line.split(/[\s;,"'`:[\]{}()]+/)];

// "Bearer {token}": the name of a variable, not a value.
const TEMPLATE = /^["'`]?(?:(?:Bearer|Basic|Token) )?\{{1,2} ?[A-Za-z_.]{1,60} ?\}{1,2}["'`]?$/i;

function isQuoted(gap, before) {
    const opener = /["'`>]$/.exec(before)?.[0] ?? "";
    const text = opener + gap;
    if (opener === ">" || !/^["'`]/.test(text))
        return opener === ">";
    let end = 1;
    while (end < text.length && text[end] !== text[0])
        end += text[end] === "\\" ? 2 : 1;
    return end >= text.trimEnd().length - 1;
}

// The lines of a key block. One that was cut off takes the text behind it along, so only what reads like a line
// of a key is taken, and the short line that ends it.
const KEY_BLOCK = /^["'`]?-----BEGIN [A-Z0-9 ]{0,60}-----/;
const KEY_LINE = /[A-Za-z0-9+/]{16,}={0,2}/g;

function fromKeyBlock(gap, add) {
    let inside = false;
    for (const line of gap.replace(PEM_EDGE, "\n").split(/\\r\\n|\\n|\n/)) {
        const keys = (line.match(KEY_LINE) ?? []).filter((run) => !/^[a-z]+$/i.test(run) && looksLikeKey(run));
        for (const key of keys)
            add(key);
        const last = inside && keys.length === 0 ? /([A-Za-z0-9+/]{6,}={0,2})["'`\\+ \t]{0,8}$/.exec(line.slice(-100)) : null;
        if (last)
            add(last[1]);
        inside = keys.length > 0;
    }
}

// Every scrub of a part of a text comes out of the one budget of that text.
function spend(work, length) {
    if ((work.left -= length) < 0)
        throw new Unanchored("too much inside other values");
}

// Whether the name of a secret is itself a value before this one: type="password" value="...". In PASSWORD=... HOST=... it is not.
// NAME=... and a whole line name="..." are removed without it, so there the name has to say that it holds the value.
const hasSecretNameAsValue = (text) => [...text.matchAll(/[=:][ \t]{0,8}["']?([A-Za-z_][\w.-]{1,100})(?![\w.-])/g)].some((m) => secretName(m[1]));
function toldBySecretName(gap, before) {
    const name = nameOf(gap, before);
    if (name === undefined || ((/^[A-Z][A-Z\d_]*$/.test(name) || !/=["']?$/.test(before)) && !HOLDS_VALUE.test(name)))
        return false;
    return hasSecretNameAsValue(before);
}

// "last login: 2026-12-24T10:00:00Z"
const TIME = /^\d{4}-\d\d-\d\d[T ][\d:.,+-]{4,20}Z?$/;
// What only names something: {"paths": of a structure cut off at a space, .member, NAME= with nothing behind it.
const NAME_ONLY = /^(?:[[{]{1,4}(?:\\{0,7}["'])?[A-Za-z_][\w-]{0,60}(?:\\{0,7}["'])?:|\.[A-Za-z_]{1,60}|[A-Z][A-Z_]{1,60}=)$/;
// "localhost:3000/login"
const PORT = /^[^:]*:\d{1,5}(?:\/|$)/;

// Under an ordinary name only what reads like a key; the scrubber still redacts the rest where it stands.
function ordinary(value, add) {
    if (looksLikeKey(value) && !PUBLIC.test(value) && !TIME.test(value))
        add(value);
    const password = LOGIN.test(value) && !TIME.test(value) ? value.slice(value.indexOf(":") + 1).trimEnd() : "";
    // "region:eu-west-1" is none
    if (passwordShaped(password) || /[A-Z]/.test(password) && /\d/.test(password))
        add(password);
}

function fromGap(gap, before, add, work, depth = 0, outer = undefined) {
    const name = nameOf(gap, before);
    const isCookie = /cookie["']?[ \t]{0,8}[:=][ \t]{0,8}["']?$/i.test(before) || /^[ \t"']{0,8}(?:set-)?cookie["']?[ \t]{0,8}[:=]/i.test(gap);
    let secret = name === undefined || secretName(name);
    // NAME=value is redacted whole, taking along what another rule found inside it (a password in a URL, a flag),
    // so the value is scrubbed once more by itself, a few names deep.
    let nested = [];
    if (name !== undefined && depth < 3) {
        const value = gap.slice(/^(?:[+\- ]?[A-Za-z_]\w{0,100}=)?["']?/.exec(gap)[0].length);
        spend(work, value.length);
        const scrubbed = scrubStrict(value);
        if (scrubbed === WITHHELD)
            throw new Error("unscrubbed");
        if (/^login$/i.test(name) && LOGIN.test(value) && !TIME.test(value) && !PORT.test(value))
            secretValue(value.slice(value.indexOf(":") + 1), add);
        // nothing in the value gave it away, so what stands around it did: <add key="password" value="...">
        if (scrubbed === value && toldBySecretName(gap, before))
            secret = true;
        nested = removed(value, scrubbed);
    }
    // All are found before one is read, so that a text over the budget costs little. The outer one is read first:
    // of a long one inside it only the ends are new.
    const stretches = outer ?? [];
    stretches.push([gap, before, secret, isCookie]);
    for (const found of nested)
        fromGap(found.gap, found.before, add, work, depth + 1, stretches);
    if (!outer)
        stretches.forEach((stretch) => fromStretch(...stretch, add));
}

// The values in one removed stretch. secret: whether it stood where a secret stands.
function fromStretch(gap, before, secret, isCookie, add) {
    // The rules below find most values several times: each is taken once.
    const taken = new Set();
    const learn = (value) => {
        if (!taken.has(value) && taken.add(value))
            secret ? secretValue(value, add) : ordinary(value, add);
    };
    // letters and digits alone hold no name, no line and no second value
    if (/^[A-Za-z0-9]+$/.test(gap)) {
        if (secret && gap.length < 12)
            add(gap, true);
        return learn(gap);
    }
    // kept with its signs, so that its word alone stays readable
    const setting = /^([A-Z][A-Z\d_]*)=(.*)$/.exec(gap);
    if (NAME_ONLY.test(gap) || (setting && !secretName(setting[1]) && VERSION.test(setting[2])))
        return add(gap);
    const isBlock = KEY_BLOCK.test(gap);
    if (isBlock)
        fromKeyBlock(gap, add);
    const huge = gap.length > MAX_WHOLE && /^\s*[[{]/.test(gap);
    const whole = (value) => {
        if (!huge || value.length <= MAX_WHOLE)
            learn(value);
    };
    // JSON inside JSON carries its quotes escaped
    const readings = gap.includes("\\") ? [gap, gap.replace(/\\{1,8}(["'\\/])/g, "$1")] : [gap];
    for (const reading of readings) {
        // a secret field inside any stretch: a connection string under an ordinary name
        let isTold;
        for (const m of reading.matchAll(PAIR)) {
            if (secretName(m[1])) {
                const value = m[2] ?? m[3] ?? m[4];
                secretValue(value, add);
                // four or five characters under the name of a secret
                if (value.length < 6)
                    add(value, true);
            }
            else if (HOLDS_VALUE.test(m[1]) && (m[2] ?? m[3] ?? m[4]).length < 6 && (isTold ??= hasSecretNameAsValue((before + reading).slice(0, 2000))))
                add(m[2] ?? m[3] ?? m[4], true);
        }
        // a short value may be too short without its brackets
        if (secret && /^\S{6,12}$/.test(reading))
            add(reading);
        if (secret && reading.length < 12)
            add(trimEdges(reading), true);
        if (secret && !isBlock) {
            for (const value of parts(reading, isCookie))
                whole(value);
        }
    }
    if (isBlock)
        return;
    const text = gap.replaceAll(MARKER, "\n").replace(PEM_EDGE, "\n").replace(/\\r\\n|\\n/g, "\n");
    const quoted = isQuoted(gap, before);
    const named = !isCookie && namesSecret(gap);
    for (const raw of text.split("\n")) {
        const full = trimEdges(raw.replace(LINE_NUMBER, ""));
        if (full === "" || TEMPLATE.test(raw.trim()))
            continue;
        // a cut copy can begin with the bracket or end with the comma that was trimmed
        const untrimmed = raw.replace(LINE_NUMBER, "").trim();
        if (untrimmed !== full && !/[\s"'`]/.test(untrimmed))
            whole(untrimmed);
        const line = quoted ? full : trimEdges(narrow(raw.replace(LINE_NUMBER, "")));
        // the whole run, so that a passphrase with spaces is found
        for (const stretch of new Set([full, line])) {
            const run = unlabel(stretch);
            for (const value of [run.value, ...run.doubtful ? [stretch] : []])
                whole(value);
        }
        // a plan shows the old value and the new one
        const sides = full.split(quoted ? QUOTED_ARROW : ARROW);
        for (const side of sides.length > 1 ? sides : [])
            whole(trimEdges(side));
        // single words out of it only when they look like a key
        const kept = new Set(wordsOf(line));
        for (const word of new Set([...kept, ...wordsOf(full)])) {
            const { value } = unlabel(trimEdges(word));
            if (taken.has(value))
                continue;
            if (!secret)
                learn(value);
            else if (looksLikeKey(value) || (kept.has(word) && hasBoth(value) && !PATH.test(value) && !CODE.test(value) && !value.includes("/") && (!named || looksSecret(value))))
                learn(value);
        }
    }
}

// What a scrub removed can't be told: it changed other text too, or telling takes too long.
class Unanchored extends Error {
}

// The stretches of `original` that a scrub replaced. The pieces it kept, found in order, anchor them.
function removed(original, scrubbed) {
    if (scrubbed === original)
        return [];
    const kept = scrubbed.split(/(?:\[REDACTED\])+/);
    const last = kept.length - 1;
    const lost = () => new Unanchored("a scrub changed other text");
    if (last === 0 || !original.startsWith(kept[0]) || !original.endsWith(kept[last]))
        throw lost();
    const gaps = [];
    let at = kept[0].length;
    for (let k = 1; k <= last; k++) {
        // at least one character was replaced
        const found = k === last ? original.length - kept[k].length : original.indexOf(kept[k], at + 1);
        if (found < at + 1)
            throw lost();
        gaps.push({ gap: original.slice(at, found), before: original.slice(Math.max(0, at - 400), at) });
        at = found + kept[k].length;
    }
    return gaps;
}

module.exports = { LABEL, NAME_ONLY, Unanchored, removed, fromGap, fromPairs, fromLists, spend, toldBySecretName };
