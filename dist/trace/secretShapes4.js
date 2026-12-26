"use strict";
// One-time codes from messages, and values known by the structure around them: a "name:secret" pair under a name
// ending in auth, attributes of one element, arguments in an array, strings built by a call, the neighbours of a
// password in an object, phrases between a field name and the next.
const { isSensitiveName } = require("./secretNames.js");
const { MARK, sweep } = require("./secretValues.js");
const { hide } = require("./secretCalls.js");
const { COMPOUND } = require("./secretCompounds.js");
const { mayName, merged } = require("./secretWindow.js");

// --- one-time codes ---
const CODE_WORD = "(?<![a-z])(?:code|código|codigo|codice|kod|kode|koden|koodi|код|otp|passcode|pin|tan)(?![a-z])";
const DIGITS = "(?:[A-Z]-)?\\d{4,8}|\\d{3}[ -]\\d{3}";
// the code an error or an exit gives is no secret
const NOT_SENT = "(?<!(?:error|exit|status|response|return|reason|result|country|area|zip|post|source|http) )";
const SENT = [
    // "your code is 123456", "Ihr Code lautet 123456", "verification code: 123456"
    new RegExp(`(?<![a-z])(?:your|the|this|verification|security|login|sign[ -]?in|one[ -]?time|confirmation|authentication|auth|access|activation|sms|ihr|dein|votre|tu|su|il tuo|seu|je|uw|din|twój|ваш)[ \\t]{1,4}(?:[\\p{L}-]{1,20}[ \\t]{1,4}){0,3}?${NOT_SENT}${CODE_WORD}[^\\n\\d]{0,40}?(?<![\\d.])(${DIGITS})(?![\\d.]?\\d)`, "dgiu"),
    // "394786 is your Acme code"
    new RegExp(`(?<![\\d.])(${DIGITS})[ \\t]{1,4}(?:is|ist|est|es|è|é|to|är|er|—|-)[ \\t]{1,4}(?:your|the|ihr|dein|votre|ton|tu|su|il tuo|o seu|je|uw|din|twój|ваш)[^\\n]{0,40}?${CODE_WORD}`, "dgiu"),
    // "G-123456 is your ... code", "code: 123456. Do not share it"
    new RegExp(`${NOT_SENT}${CODE_WORD}[ \\t]{0,4}(?:is[ \\t]{1,4}|[:=：][ \\t]{0,4})(${DIGITS})(?=[^\\n]{0,80}(?:do not share|don't share|expires|valid for|never share|gültig|expire dans|caduca|scade))`, "dgiu"),
    // "Use 482913 to verify your account"
    /(?<![a-z])(?:use|enter|type)[ \t]{1,4}(\d{4,8})(?![\d.])(?=[ \t]{1,4}(?:to|as)[ \t]{1,4}(?:your[ \t]{1,4})?(?:verify|confirm|sign|log|complete|reset|authenticate|verification|code))/dgi,
    /(?:验证码|驗證碼|認証コード|인증번호|確認コード|код подтверждения)[^\n\d]{0,20}(\d{4,8})/dgu,
];

// --- "code = 4821" near a word for what it opens ---
const PIN_FIELD = /(?<![A-Za-z])(?:code|pin|combination)\\{0,7}["']?[ \t]{0,4}[:=][ \t]{0,4}(?:\\{0,7}["'])?(\d{3,10})(?![\d.])/dgi;
const OPENS = /alarm|(?<![a-z])(?:door|lock|safe|gate|keypad|vault|garage|security|intercom|disarm)|_(?:door|lock|safe|gate)/i;
const findPin = (m, text) => OPENS.test(text.slice(Math.max(0, m.index - 200), m.index)) ? m.indices[1] : null;

// front_door:\n  keypad_code: X  - whatever it looks like
const NESTED = /(?:^|\n)([ \t]{0,20})["']?[\w-]{0,30}(?:door|gate|alarm|safe|vault|keypad|garage|intercom|lockbox)[\w-]{0,30}["']?[ \t]{0,4}:[ \t]{0,4}\{?[ \t]{0,4}(?:\n\1[ \t]{1,8}[^\n]{0,100}){0,6}?\n\1[ \t]{1,8}["']?[\w-]{0,30}(?:code|pin|combination)["']?[ \t]{0,4}[:=][ \t]{0,4}["']?(?!(?:null|none|nil|true|false|undefined)(?![\w-]))([\w!@#$%^&*+-]{3,40})(?![\w!@#$%^&*+.([-])/dgi;

// --- "npmAuthIdent: user:secret" ---
const IDENT = /(?<![\w.-])[\w.-]{0,60}?(?:ident|auth|credential|creds|userpass|userinfo)["'\\]{0,3}[ \t]{0,4}[:=][ \t]{0,4}(?:\\{0,7}["'])?(?![$<{/])[\w.@+-]{1,80}:(?!\/\/)([^\s"'\\,;}{]{3,200})/dgi;

// --- elements: one attribute names a secret, the others hold it ---
const ELEMENT = /<[A-Za-z][\w:.-]{0,60}[ \t\r\n][^<>]{3,600}>/g;
const ATTRIBUTE = /([\w:.-]{1,60})[ \t\r\n]{0,4}=[ \t\r\n]{0,4}(\\{0,7}["'])((?:(?!\2)[^<>\\]){0,300})\2/dg;
const KIND = /^(?:type|class|id|for|autocomplete|placeholder|label|title|style|inputmode|autofocus|required|aria-[\w-]+|data-testid)$/i;
const SECRET_NAME = (v) => v.length <= 80 && /^[\w.:-]+$/.test(v) && (isSensitiveName(v) || /password|passwd|secret|api[_.-]?key|token/i.test(v));

function findElements(text) {
    const spans = [];
    for (const element of text.matchAll(ELEMENT)) {
        const found = [...element[0].matchAll(ATTRIBUTE)];
        const named = found.find((a) => /^(?:key|name|id|property|variable)$/i.test(a[1]) && SECRET_NAME(a[3]));
        if (!named)
            continue;
        for (const a of found)
            if (a !== named && !KIND.test(a[1]) && a[3] !== "" && !/^(?:true|false|string|password|text|hidden)$|^[$%{]/i.test(a[3]))
                spans.splice(spans.length, 0, a.indices[3].map((i) => i + element.index));
    }
    return hide(text, spans);
}

// --- arguments in an array, read as a command line ---
const ARRAY = /\[[ \t\r\n]{0,20}(?:\\{0,7}["'][^"'\n\\]{0,200}\\{0,7}["'][ \t\r\n]{0,20},[ \t\r\n]{0,20}){1,40}\\{0,7}["'][^"'\n\\]{0,200}\\{0,7}["'][ \t\r\n]{0,20},?[ \t\r\n]{0,20}\]/g;
const ELEMENTS = /\\{0,7}(["'])([^"'\n\\]{0,200})\\{0,7}\1/dg;

function findArrays(text, scrub) {
    const spans = [];
    for (const array of text.matchAll(ARRAY)) {
        const found = [...array[0].matchAll(ELEMENTS)];
        // a list of field names is no command: that takes a flag or a verb
        if (!found.some((e) => /^-|^(?:set|login|config|add|create|run|exec)$/i.test(e[2])))
            continue;
        const line = found.map((e) => e[2]).join(" ");
        const shown = scrub(line);
        found.forEach((e, i) => {
            const before = i > 0 ? found[i - 1][2] : "";
            // "-token", "password", "--secret": the element after it is the value
            const named = /^-{1,2}(?:password|passwd|passphrase|token|secret|api-?key|pass|pwd)$/i.test(before)
                || /^(?:password|passwd|passphrase|token|secret|api-?key|pass|pwd)$/i.test(before) && i > 1 && /^(?:set|config|put|add)$/i.test(found[i - 2][2]);
            if (e[2].length >= 3 && !e[2].startsWith("-") && (named || shown !== line && !shown.includes(e[2])))
                spans.splice(spans.length, 0, e.indices[2].map((k) => k + array.index));
        });
    }
    return hide(text, spans);
}

const { argumentsAt, literalsOf, isLookupArgument } = require("./secretLookups.js");

// --- a value built by a call or joined in brackets ---
const BUILT = /(?<![\w.])([A-Za-z_][\w.]{0,60})["']?\]?[ \t]{0,4}(?:<-|:=|=|:)[ \t]{0,4}(?:\$\$?|[A-Za-z_][\w.]{0,40})?\(/g;
function findBuilt(text) {
    const spans = [];
    for (const m of text.matchAll(BUILT)) {
        if (!SECRET_NAME(m[1]))
            continue;
        const open = m.index + m[0].length;
        const found = argumentsAt(text, open);
        const callee = /(\$\$?|[A-Za-z_]\w*)\($/.exec(m[0])?.[1] ?? "";
        // a name in the brackets is looked up there, not spelled out: os.getenv("DB_PASSWORD")
        literalsOf(found, open).forEach((literal) => {
            if (!/^$|^[A-Z][A-Z0-9_]{2,}$|^[\w-]*(?:[Pp]assword|[Ss]ecret|[Tt]oken|[Kk]ey)[\w-]*$|^[\s.,/:_-]*$/.test(literal[2])
                && !isLookupArgument(callee, found.inside.slice(0, literal.index), literal[2]))
                spans.splice(spans.length, 0, literal.indices[2].map((i) => i + open));
        });
    }
    return hide(text, spans);
}

// --- neighbours of a password in one object ---
const OBJECT = /\{[^{}]{2,2000}\}/g;
const FIELD = /(\\{0,7}["'])?(?<![\w-])([A-Za-z_][\w-]{0,40})\1[ \t]{0,4}[:=][ \t\n]{0,20}(\\{0,7}["'])((?:(?!\3)[^\\\n]){1,200})\3/dg;
const NEIGHBOUR = /^(?:old|previous|prev|new|current|confirm|confirmation|repeat|retype|again|verify|code|answer|key|phrase|value)$|^(?:old|previous|new|current|confirm|repeat)[_-]?(?:one|value|entry)?$/i;
const PASSWORD_KEY = /pass(?:word|wd|phrase)?$|^pwd$|^pw$/i;

function findNeighbours(text) {
    const spans = [];
    for (const object of text.matchAll(OBJECT)) {
        const found = [...object[0].matchAll(FIELD)];
        if (!found.some((f) => PASSWORD_KEY.test(f[2])))
            continue;
        for (const f of found)
            if (NEIGHBOUR.test(f[2]) && f[4].length >= 3 && !/^(?:true|false|null|string)$/i.test(f[4]))
                spans.splice(spans.length, 0, f.indices[4].map((i) => i + object.index));
    }
    return hide(text, spans);
}

// --- {User:x Password:a b c}, Login(user=x, password=a b c) ---
// the word before the look back: that one reads up to 200 characters
const PHRASE = /(?<![\w-])(?=p(?:ass|wd)|secret)(?<=[({][^(){}\n]{0,200})(?:password|passwd|passphrase|pwd|secret)[ \t]{0,2}[:=][ \t]{0,2}(?![ \t"'`$<{([&*]|(?:string|str|true|false|null|nil|None|process|os|env|this|self|req|config)(?![\w-]))([^,(){}\n:="']{1,120}?)(?=[ \t]{0,4}(?:[,)}\n]|[ \t][\w-]{1,30}[:=]|$))/dgi;

// --- a label of parts, or the thing's name alone: "Door code: x", "WLAN is x" ---
const PARTS = new RegExp(`${COMPOUND.source}[ \\t]{0,4}(?:(?:is|ist|est|es|è|é|to|är|er|是|は)(?![a-z])[ \\t]{0,4}|[:=：][ \\t]{0,4})(?!(?:a|an|the|not|no|on|off|down|up|in|out|for|to|of|and|or|slow|broken|working|enabled|disabled|required|available|set|empty|missing|wrong)(?![\\w-]))(["'\`]?)([^\\s"'\`,;(){}<>][^\\n,;(){}<>"'\`]{1,60}?)\\1(?=[ \\t]{0,4}(?:$|[\\n,;.)]|[ \\t]{2}))`, "dgimu");

function sweepShapes(text, scrub) {
    let out = text;
    if (/\d{3}/.test(out) && /code|código|codigo|codice|kod|код|otp|(?<![a-z])(?:pin|tan)(?![a-z])|verif|confirm|sign[ -]?in|log[ -]?in|码|コード|인증/i.test(out))
        for (const pattern of SENT)
            out = sweep(out, pattern, (m) => m.indices[1]);
    if (/code|pin|combination/i.test(out) && OPENS.test(out))
        out = sweep(sweep(out, PIN_FIELD, findPin), NESTED, (m) => m.indices[2]);
    if (/ident|auth|cred|userpass|userinfo/i.test(out))
        out = sweep(out, IDENT, (m) => m.indices[1]);
    if (out.includes("<"))
        out = findElements(out);
    if (scrub && out.includes("[") && out.includes(","))
        out = findArrays(out, scrub);
    if (/pass|pwd|secret|pw/i.test(out)) {
        if (out.includes("{"))
            out = findNeighbours(out);
        out = sweep(out, PHRASE, (m) => m.indices[1]);
    }
    if (mayName(out) && COMPOUND.hint.test(out) && COMPOUND.maySay(out))
        // ":" before the "\r" of a CRLF line is no value: the value may be on the line below, and needs the colon
        out = sweep(out, PARTS, (m) => m[2].includes(MARK) || m[2] === ":\r" ? null : m.indices[2]);
    return out;
}

module.exports = { sweepShapes, findBuilt };
