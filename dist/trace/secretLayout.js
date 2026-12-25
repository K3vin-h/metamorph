"use strict";
// Secrets known by the lines around them: codes under a heading or a parent key, the values of a Kubernetes
// Secret, the output of a command that prints a secret, a string that goes on after "+".
const { mayHold, mayStand, isForeign, WRITTEN } = require("./secretWords.js");
const { MARK, sweep } = require("./secretValues.js");
const { hide } = require("./secretCalls.js");

// the lines of the text with where each starts
function lines(text) {
    let at = 0;
    return text.split("\n").map((line) => {
        const row = { line, at };
        at += line.length + 1;
        return row;
    });
}

// --- codes ---
const HEADING = new RegExp("(?<![a-z])(?:(?:recovery|backup|back-up|one[ -]time|scratch|emergency|2fa|mfa|otp|unlock)[ _-]{0,2}(?:codes?|keys?)"
    + "|(?:alarm|door|gate|safe|keypad|lock|entry|sim|voicemail|garage)[ _-]{0,2}(?:codes?|pins?|combination)|puk2?|sim pin)(?![a-z])", "i");
const HEADING_ABROAD = new RegExp(HEADING.source + "|wiederherstellungscode|herstelcode|c[oó]digos? de recupera|codes? de r[eé]cup|codici di recupero|codice di recupero|коды? восстановления|恢复代码|恢復代碼|リカバリーコード|복구 ?코드|kody odzyskiwania|återställningskod|kurtarma kod"
    + `|${WRITTEN}(?=[^\\n]{0,40}(?:code|kod|код))`, "iu");
const CODE = /(?<![\w-])(?=[A-Za-z-]{0,30}\d|[A-Z0-9]{2,12}-[A-Z0-9])[A-Za-z0-9]{3,16}(?:-[A-Za-z0-9]{2,16}){0,6}(?![\w-])|(?<![\w-])\d{2}(?:-\d{2}){1,5}(?![\w-])/g;
// a line of nothing but codes, with list marks, numbers and separators around them
const ONLY_CODES = /^[ \t]{0,20}(?:(?:[-*•]|\d{1,3}[.)]|\[\d{1,3}\])[ \t]{1,4})?(?:[`*]{0,3}(?:[A-Za-z0-9]{2,16}(?:-[A-Za-z0-9]{2,16}){0,6}|\d{3,4}(?: \d{3,4}){1,3})[`*]{0,3}(?:[ \t,;|/]{1,8}|$)){1,8}[ \t\r|]{0,8}$/;
const DATE = /^\d{4}-\d\d(?:-\d\d)?$/;
// "code: 1234" below a parent that says what it opens
const OPENS = /(?:^|[_-])(?:alarm|door|lock|safe|gate|keypad|vault|sim|garage|intercom)s?(?:[_-]|$)/i;
const PARENT = /(?:alarm|door|lock|safe|gate|keypad|vault|sim|garage|intercom)s?["']?[ \t]{0,4}:/i;
const KEY = /^([ \t]{0,40})(?:- )?["']?([\w-]{1,40})["']?[ \t]{0,4}:[ \t]{0,4}["']?([^"'#\n]{0,60})/;

function findCodes(text) {
    const spans = [];
    const add = (row, from) => {
        for (const m of row.line.slice(from, from + 300).matchAll(CODE))
            if (!DATE.test(m[0]) && /\d|-/.test(m[0]))
                spans.splice(spans.length, 0, [row.at + from + m.index, row.at + from + m.index + m[0].length]);
    };
    const abroad = /cod|c\u00f3d|kod|код|码|碼|コード|코드/i.test(text)
        && (mayHold(text) || /wiederherstell|herstel|recup|r\u00e9cup|восстанов|恢复|恢復|リカバリー|복구|odzysk|terst\u00e4ll|kurtarma/i.test(text));
    if (!abroad && !/code|key|pin|puk|combination/i.test(text))
        return text;
    const headed = abroad ? HEADING_ABROAD : HEADING;
    // the long pattern only where one of its words can stand
    if (abroad && !isForeign(text) && !HEADING.test(text) && !/herstel|cod[a-z]{1,4} d[ei] r|kody|kurtarma/i.test(text) && !mayStand(text) && !PARENT.test(text))
        return text;
    // most texts have no heading and no parent that opens something: one scan settles it
    if (!headed.test(text) && !PARENT.test(text))
        return text;
    const rows = lines(text);
    let parents = []; // [indent, name]
    for (let i = 0; i < rows.length; i++) {
        const { line } = rows[i];
        const key = KEY.exec(line);
        if (key) {
            const indent = key[1].length;
            parents = parents.filter((p) => p[0] < indent);
            if (/^(?:code|pin|combination)$/i.test(key[2]) && key[3].trim() !== "" && parents.some((p) => OPENS.test(p[1])))
                add(rows[i], line.indexOf(":") + 1);
            parents.splice(parents.length, 0, [indent, key[2]]);
        }
        const heading = line.length <= 300 && (abroad || /code|key|pin|puk|combination/i.test(line)) && headed.exec(line);
        if (!heading)
            continue;
        const rest = line.slice(heading.index + heading[0].length);
        // "Door PIN 5502", "recovery codes: A B C"
        if (/^[\p{L} ]{0,20}(?:is|[:=：]|[ \t])[ \t]{0,4}[`*"']{0,3}[A-Z0-9-]{0,20}\d/u.test(rest) || /^[^\n]{0,20}[:=：]/.test(rest))
            add(rows[i], heading.index + heading[0].length);
        let found = 0;
        for (let j = i + 1, other = 0; j < rows.length && j <= i + 40 && found < 24; j++) {
            const next = rows[j].line;
            if (next.trim() === "")
                continue;
            if (ONLY_CODES.test(next) && /\d|[A-Z0-9]-[A-Z0-9]/.test(next) && !DATE.test(next.trim())) {
                add(rows[j], 0);
                found += 1;
            }
            else if (found > 0 || (other += 1) > 2)
                break;
        }
    }
    return hide(text, spans);
}

// --- passwords in a list ---
// a line that only says "passwords:"; its one-word items are the passwords, whatever they look like
const LISTED = new RegExp("(?:^|\\n)[ \\t#*>]{0,10}(?:[\\w-]{1,20}[ \\t]){0,3}(?:pass ?words|password|passphrases|pins|pass ?codes)[ \\t*]{0,4}:[ \\t*\\r]{0,6}(?=\\n)", "gi");
const ITEM = /\n[ \t]{0,20}(?:[-*•]|\d{1,3}[.)])[ \t]{1,4}(?:[\w.@-]{1,40}[ \t]{0,2}[:=\/][ \t]{0,2})?[`"']?([^\s`"']{3,100})[`"']?[ \t\r]{0,4}(?=\n|$)|\n[ \t\r]{0,20}(?=\n)/dy;

function findListed(text) {
    const spans = [];
    for (const m of text.matchAll(LISTED)) {
        ITEM.lastIndex = m.index + m[0].length;
        for (let n = 0, item = ITEM.exec(text); item && n < 40; n++, item = ITEM.exec(text))
            if (item[1])
                spans.splice(spans.length, 0, item.indices[1]);
    }
    return hide(text, spans);
}

// --- Kubernetes Secret ---
const IS_SECRET = /(?:^|\n)[ \t]{0,8}kind:[ \t]{0,8}["']?Secret(?![\w-])|"kind\\{0,7}"[ \t]{0,8}:[ \t]{0,8}\\{0,7}"Secret\\{0,7}"/;
const VALUES = /(?:^|\n)([ \t]{0,40})(?:data|stringData):[ \t\r]{0,8}(?=\n)/g;
const JSON_VALUES = /\\{0,7}"(?:data|stringData)\\{0,7}"[ \t\n]{0,40}:[ \t\n]{0,40}\{([^{}]{0,20000})\}/dg;
const JSON_VALUE = /:[ \t\n]{0,40}\\{0,7}"((?:[^"\\\n]|\\[^"\n]){1,20000})\\{0,7}"/dg;
const ENTRY = /^([ \t]{1,60})["']?[\w.-]{1,100}["']?:[ \t]{1,8}(?![|>][+-]?[ \t\r]*$)/;

function findSecretValues(text) {
    const spans = [];
    for (const m of text.matchAll(VALUES)) {
        let at = m.index + m[0].length + 1;
        let block = -1;
        while (at < text.length) {
            const end = text.indexOf("\n", at);
            const line = text.slice(at, end < 0 ? text.length : end);
            const indent = line.length - line.trimStart().length;
            if (line.trim() !== "" && indent <= m[1].length)
                break;
            const entry = block < 0 || indent <= block ? ENTRY.exec(line) : null;
            if (entry) {
                block = -1;
                spans.splice(spans.length, 0, [at + entry[0].length, at + line.trimEnd().length]);
            }
            else if (/:[ \t]{1,8}[|>]/.test(line))
                block = indent;
            else if (line.trim() !== "")
                spans.splice(spans.length, 0, [at + indent, at + line.trimEnd().length]);
            at += line.length + 1;
        }
    }
    for (const m of text.matchAll(JSON_VALUES))
        for (const v of m[1].matchAll(JSON_VALUE))
            spans.splice(spans.length, 0, v.indices[1].map((i) => i + m.indices[1][0]));
    return hide(text, spans);
}

// --- printed secrets ---
const PRINTS = /secrets[ \t]{1,4}versions[ \t]{1,4}access|get-secret-value|keyvault[ \t]{1,4}secret[ \t]{1,4}show|vault[ \t]{1,4}(?:kv[ \t]{1,4}get|read)|get[ \t]{1,4}secrets?[^\n]{0,200}base64|(?<![\w-])pass[ \t]{1,4}show|(?<![\w-])op[ \t]{1,4}(?:read|item[ \t]{1,4}get)|find-(?:generic|internet)-password|secret-tool[ \t]{1,4}lookup|ssm[ \t]{1,4}get-parameters?|secrets[ \t]{1,4}(?:get|reveal)|chamber[ \t]{1,4}read|config:get/;
// one word alone on its line is what such a command prints
const PRINTED = /(?<=\n[ \t]{0,8})(?![$#>])[^\s]{4,500}(?=[ \t\r]{0,8}(?:\n|$))/dg;

// --- "abc" + "def" ---
const GOES_ON = /(\uE000)(["'`]?)[ \t]{0,8}(?:(?:\+|\.|\\|&|\|\|)[ \t]{0,8}(?:\r?\n[ \t]{0,40})?|\r?\n[ \t]{1,40})(["'`])((?:(?!\3)[^\\\n]|\\.){1,500})\3/dg;

function sweepLayout(text) {
    let out = findListed(findCodes(text));
    if (IS_SECRET.test(out))
        out = findSecretValues(out);
    const printed = PRINTS.exec(out);
    if (printed)
        {
        let end = printed.index;
        for (let n = 0; n < 4 && end >= 0; n++)
            end = out.indexOf("\n", end + 1);
        end = end < 0 ? out.length : end;
        out = out.slice(0, printed.index) + sweep(out.slice(printed.index, end), PRINTED, (m) => m.indices[0]) + out.slice(end);
    }
    return out;
}

// runs after the other rules: it continues what they hid
function sweepContinued(text) {
    let out = text;
    for (let n = 0; n < 8 && out.includes(MARK); n++) {
        const next = sweep(out, GOES_ON, (m) => m.indices[4][1] > m.indices[4][0] && !m[4].includes(MARK) ? m.indices[4] : null);
        if (next === out)
            break;
        out = next;
    }
    return out;
}

module.exports = { sweepLayout, sweepContinued };
