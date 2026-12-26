"use strict";
// Finding the value once a name, a flag or an address says one is there: where it starts and ends, and whether
// it is plainly not a literal. Every repeat here is bounded or cannot overlap.
const { holdsSecret, isSensitiveName, unlistedKey, looksKey } = require("./secretNames.js");

const { HARMLESS_SETTING, EXAMPLE_VALUE } = require("../security.js");
const { onlyLooksUp } = require("./secretLookups.js");

// Stands in for a redacted value while scrubSecrets runs: too short for its KEY=VALUE rule, so the key survives.
const MARK = "\uE000";

const TYPE_WORD = /^\[?(?:string|number|boolean|str|int|bool|bytes|float|any|unknown|never|void|object|null|nil|none|undefined|true|false|required|optional|await|new|typeof|this|self)(?:\[\])?[?!]?$/i;
const CALL = /^[A-Za-z_$][\w$]{0,80}(?:\??\.[A-Za-z_$][\w$]{0,80}){0,20}!?(?:[([]|<(?!\/))/;
const PROPERTY = /^[A-Za-z_$][\w$]{0,80}(?:\??\.[A-Za-z_$][\w$]{0,80}){1,20}[?!]?$/;
// Unquoted values lose their closing bracket to the trim, so these forms are open-ended.
const PLACEHOLDER = /^(?:<[^<>]*>|<[A-Za-z]*(?:[-_ .][A-Za-z]+)+|%\w*%|\{\{[^{}]*\}\}|\*+|\.\.\.|\[?redacted\]?.*|(?:bearer|basic|token)\s*)$/i;
// $NAME, ${NAME}, ${NAME:-} (the closing brace may have been trimmed off) and GitHub's ${{
const REFERENCE = /^\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*(?::-)?\}?|\{\{)$/;
// A quoted value is a literal unless the whole of it is plainly a template or a variable.
const TEMPLATE = /^(?:<[^<>]*>|%[sdv]|%\w+%|\{\{[^{}]*\}\}|\$\{\{[^{}]*\}\}|\$\([^() ]* [^()]*\)|\*+|\.\.\.|\[redacted\]|(?:bearer|basic|token)\s*)$/i;
const VARIABLE = /^\$(?:\{[A-Za-z_]\w*(?::-)?\}|[A-Z_][A-Z0-9_]*)$/;
// the bare first line of a block, or a block over lines: scrubSecrets handles those
const PEM_HEADER = /^-----BEGIN(?: [A-Z0-9 ]{0,40}-----)?$|^-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[ \t]*\r?\n/;

// True when the value is plainly not a literal secret. `env` marks NAME=value, where dots and words are data.
function isHarmless(value, name, { quoted = false, env = false } = {}) {
    if (value === "" || value.startsWith(MARK) || PEM_HEADER.test(value) || EXAMPLE_VALUE.test(value))
        return true;
    if (quoted)
        return TEMPLATE.test(value) || VARIABLE.test(value);
    if (value.length > MAX_BARE)
        return OPENS_CODE(value);
    if (PLACEHOLDER.test(value) || REFERENCE.test(value) || TYPE_WORD.test(value) || value.toLowerCase() === name.toLowerCase())
        return true;
    if (OPENS_CODE(value) || /^-?\d{1,3}(?:\.\d+)?$/.test(value))
        return true;
    if (env)
        return false;
    // under a name that is a password itself, a file's or a host's name is no property of an object
    const file = /(?:pass(?:word|wd|phrase|code)|pwd)$/i.test(name) && /^[\w-]+(?:\.[\w-]+)*\.(?:txt|io|com|net|org|example|md|log|pdf|csv|zip|dev)$/i.test(value);
    if (CALL.test(value) || PROPERTY.test(value) && !file)
        return true;
    // userPassword, newToken, SecretStr: a reference to another name, not a literal
    return /^[A-Za-z_$]+$/.test(value) && /[a-z][A-Z]/.test(value) && /password|secret|token|key|cookie|credential|str$/i.test(value);
}

// an opening bracket or sign with no word behind it yet: the structure or the code follows
const OPENS_CODE = (value) => OPENER.test(value) && !/\w{3}/.test(value.slice(0, 2000));
const at = (re, text, i) => {
    re.lastIndex = i;
    return re.exec(text);
};

const ESCAPED = /(\\{1,7}["'])((?:[^"'\\\n]|\\+(?![\\"'])|(?<!\\)["'])*)/y;
const QUOTED = /(["'`])((?:\\[\s\S]|(?!\1)[^\\]){0,4000})\1/y;
const UNCLOSED = /(["'`])([^\n]*)/y;
const WIDE = /[^\s"'`]+/y;
const NARROW = /[^\s,;"'`]+/y;
const QUERY = /[^\s&"'`#]+/y;

const MAX_BARE = 2000;
const OPENER = /^[:={[(|>]/;

// The unquoted run at i. Reading all of it for every harmless one is quadratic, so a long run is read in
// full only when it will be redacted: its whole length must go, or the tail of a secret would stay.
function bareRun(re, text, i) {
    const head = at(re, text.slice(i, i + MAX_BARE + 1), 0)?.[0];
    return head === undefined || head.length <= MAX_BARE || OPENER.test(head) ? head : at(re, text, i)[0];
}

// Where a value really ends. After its closing quote a shell, SQL or PowerShell value may go on: 'a'\''b',
// "a""b", "a`"b", 'a'"'"'b'. A quote in the middle of a bare value belongs to it too.
const GOES_ON = /^(?:[\p{L}\p{N}_$!@#*^~]|\\{1,8}["'`]|`["'`]|["'](?=[\p{L}\p{N}_$!@#*^~"'`\\]))/u;
const BREAK = /[\s,;|&)\]}<>]/;
const RUN = /\\{1,8}(?:["'`]|\\)?|`["'`]/y;

function wordEnd(text, end, opener) {
    if (!GOES_ON.test(text.slice(end, end + 10)))
        return end;
    let line = text.indexOf("\n", end);
    line = Math.min(line < 0 ? text.length : line, end + MAX_BARE);
    let j = end;
    while (j < line) {
        const c = text[j];
        const run = (c === "\\" || c === "`") && at(RUN, text, j);
        if (run) {
            j += run[0].length;
        }
        else if (c === '"' || c === "'") {
            // the last quote of the word, or one that opens a further piece of it
            const last = j + 1 >= line || BREAK.test(text[j + 1]);
            const close = last ? -1 : text.indexOf(c, j + 1);
            j = close > 0 && close < line ? close + 1 : j + 1;
            if (last)
                break;
        }
        else if (BREAK.test(c)) {
            break;
        }
        else {
            j += 1;
        }
    }
    // the quote that closes the whole word stays
    while (j > end && (text[j - 1] === opener || text[j - 1] === "\\"))
        j -= 1;
    return j;
}

// A quoted string behind backslashes: its closer is the same quote behind as many of them.
function escapedEnd(text, i, opener) {
    const limit = Math.min(text.length, i + MAX_BARE);
    for (let j = text.indexOf(opener, i); j >= 0 && j < limit; j = text.indexOf(opener, j + 1))
        if (text[j - 1] !== "\\" && !text.slice(i, j).includes("\n"))
            return j;
    return -1;
}

// The value starting at i: { start, value, quoted } or null.
function readValue(text, i, bare) {
    const escaped = at(ESCAPED, text, i);
    const q = escaped || at(QUOTED, text, i) || at(UNCLOSED, text, i);
    if (q) {
        const start = i + q[1].length;
        const close = escaped ? escapedEnd(text, start, q[1]) : -1;
        let end = close >= 0 ? close : start + q[2].length;
        // "" and '' alone are empty, and a key's closing quote has no value after it
        if (text.slice(start, end).trim() !== "" && text.startsWith(q[1], end)) {
            const more = wordEnd(text, end + q[1].length, q[1].at(-1));
            if (more > end + q[1].length)
                end = more;
        }
        return { start, value: text.slice(start, end), quoted: true };
    }
    const run = bareRun(bare, text, i);
    if (run === undefined)
        return null;
    let end = run.length;
    while (end > 0 && ")]}>.,;:".includes(run[end - 1]))
        end -= 1;
    // keep the closing bracket of a call or index so it still reads as code
    if (CALL.test(run))
        return { start: i, value: run, quoted: false };
    // a'b : the quote is part of the value
    const more = end === run.length && /^["']/.test(text[i + end] ?? "") ? wordEnd(text, i + end) : i + end;
    return { start: i, value: text.slice(i, Math.max(more, i + end)), quoted: false };
}

// Runs a global regex over the text; `find` returns the [start, end) of a secret for a match, or null.
function sweep(text, re, find) {
    let out = "";
    let done = 0;
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
        const next = re.lastIndex;
        const span = find(m, text);
        re.lastIndex = next;
        if (!span || span[1] <= span[0] || span[0] < done || !text.slice(span[0], span[1]).trim())
            continue;
        out += text.slice(done, span[0]) + MARK;
        done = span[1];
        re.lastIndex = Math.max(next, done);
    }
    return done === 0 ? text : out + text.slice(done);
}

// name, then = or : (also => := == and JSON's closing quote, plain or escaped)
const ASSIGN = /(?<![A-Za-z0-9_\u00c0-\u024f-])([A-Za-z0-9_\u00c0-\u024f-]{1,100})((?:\\{0,7}["']|\*\*|`)?\]?\??[ \t]{0,8}(?::=|=>|={1,3}|!==?|:)(?:\*\*)?[ \t]{0,8})/g;
const SHORT_VALUE = /(?:\\{0,7}["'`])?([^\s"'`,;(){}<>\\]{8,500})(?![^\s"'`,;(){}<>\\])/dy;
// "the password: it is reset" is a sentence about one
const DETERMINER = /(?<![A-Za-z])(?:the|a|an|this|that|each|every|its|their|your)[ \t]$/i;
const SENTENCE = /(?:it[ \t]{1,4}(?:is|was|will|can|must|should|has|gets)|you[ \t]{1,4}(?:can|will|must|should)|(?:see|ask)[ \t]{1,4}the)(?![A-Za-z])/iy;

const COMPLAINT = /(?<![A-Za-z])(?:wrong|invalid|incorrect|bad)[ \t]$/i;
const REMARK = /[a-z]{1,20}[ \t]{1,4}[a-z]/y;
const COMMA = /[^\s,;"'`(){}[\]=:]{1,500}(?:,[^\s,;"'`(){}[\]=:]{1,500}){1,20}(?=[ \t]*\r?(?:\n|$))/y;

// Index after the bracket that closes the one at i, or the end of the text.
function closing(text, i) {
    let depth = 0;
    let quote = "";
    for (; i < text.length; i++) {
        const c = text[i];
        if (c === "\\")
            i += 1;
        else if (quote)
            quote = c === quote ? "" : quote;
        else if (c === '"' || c === "'")
            quote = c;
        else if (c === "[" || c === "{")
            depth += 1;
        else if ((c === "]" || c === "}") && (depth -= 1) === 0)
            return i + 1;
    }
    return text.length;
}

// The rest of a name that ASSIGN does not take: "signing." in signing.key, "recovery " in a quoted "recovery code".
const NAME_HEAD = /(?:[A-Za-z0-9_-]{1,40}\.|["'][A-Za-z0-9_. -]{0,50}[ .])$/;
// An unquoted value on a line of its own may hold spaces and brackets: all of it, up to a comment.
// Cut by hand: as a pattern, a long run of space after a value was read again from each of its places.
const COMMENT = /[ \t](?:[#;]|\/\/)/;
function wholeLine(text, start) {
    const line = text.slice(start, start + 4000).split(/\n|\\n/, 1)[0];
    const comment = COMMENT.exec(line);
    return (comment ? line.slice(0, comment.index) : line).trimEnd();
}
// The name is at the start of its line, maybe after a few words ("export", "my", "Recovery").
const OWN_LINE = /(?:^|\n)[ \t]{0,40}(?:\d{1,9}(?:\t|\u2192)|- )?[ \t]{0,40}(?:[A-Za-z][\w-]{0,30}[ .]){0,4}["']?$/;
// What a word before "key" or "code" is read with: "signing key", "Security Answer".
const SPACED_HEAD = /(?<![A-Za-z])[A-Za-z]{1,30} $/;
const HEADED = /^(?:keys?|codes?|phrase|words?|answers?)$/i;
// A wrapper in front of the literal: a call, a string prefix, or both.
const WRAPPER = /(?:(?:new[ \t]{1,4})?(?:\[\])?[A-Za-z_][\w$.:]{0,60}\([ \t]{0,8}){0,3}(?:[bBrRuUfF]{1,3}|@\$?|\$@?|[ENR])?(?=["'`])|%[qQ]?(?=[({[])/y;
// Calls whose first string is the name of what they read, not its value.
const READS = /(?:env|get|fetch|read|load|lookup|require)[\w]{0,20}\([ \t]{0,8}$/i;
const TRIPLE = /("""|''')([^\n]{0,4000}?)\1/y;
// What joins a value to the one that replaces it or is added to it.
const JOIN = /["'`]?[ \t]{0,8}(?:(?:->|=>|\u2192|\+|\|\||\?\?|\.\.?(?=[ \t]*["'`]))[ \t]{0,8}(?=["'`]?[^\s"'`(){};,])|(?=["'`]))/y;

// Where the last value of a chain that starts after `end` ends: "old" -> "new", "a" + "b".
function joined(text, end) {
    for (let i = 0; i < 4; i++) {
        const join = at(JOIN, text, end);
        if (!join || join[0] === "" || join[0] === '"' || join[0] === "'")
            break;
        const next = readValue(text, end + join[0].length, NARROW);
        if (!next || next.value === "")
            break;
        end = next.start + next.value.length;
    }
    return end;
}

// The literal behind a wrapper, as a span; null when the value is not wrapped.
function wrapped(text, start) {
    const triple = at(TRIPLE, text, start);
    if (triple)
        return [start + 3, start + 3 + triple[2].length];
    const front = at(WRAPPER, text, start)?.[0];
    if (!front || READS.test(front.slice(-80)))
        return null;
    const found = readValue(text, start + front.length, WIDE);
    return found && found.value !== "" ? [found.start, found.start + found.value.length] : null;
}

const BRACED = /\{[^{}\n]{1,500}\}/y;
const TO_SEMICOLON = /[^;\n"'{}()]{1,500}(?=;)/y;

// Where a value with spaces or quotes in it ends, by what stands around the name; null when nothing says.
function spaced(m, text, start) {
    const before = text[m.index - 1];
    // Environment="DB_PASSWORD=two words"
    if (before === "\"" || before === "'") {
        const end = text.indexOf(before, start);
        if (end > start && end - start <= 500 && !text.slice(start, end).includes("\n"))
            return [start, end];
    }
    // ODBC: Pwd={a;b} and Password=two words;Encrypt=true
    const odbc = at(BRACED, text, start) ?? (before === ";" ? at(TO_SEMICOLON, text, start) : null);
    return odbc ? [start, start + odbc[0].length] : null;
}

// "PASS: src/app.test.js", "FAIL: TestLogin": a result, then what was run
const RESULT_OF = /^(?:[\w.-]{0,80}\/[\w./-]{0,200}\.[A-Za-z]{1,5}|Test[A-Z_]\w{0,80})(?![^\s])/;

// parameters with their types, then the arrow
const FUNCTION_TYPE = /^\((?:[ \t\r\n]{0,20}(?:\.\.\.)?[A-Za-z_$][\w$]{0,40}\??[ \t]{0,4}:[ \t]{0,4}[A-Za-z_$][\w$.<>[\] |]{0,80},?){0,8}[ \t\r\n]{0,20}\)[ \t]{0,4}=>/;

function findAssignment(m, text) {
    const name = m[1];
    const sep = m[2];
    if ((name === "PASS" || name === "FAIL") && RESULT_OF.test(text.slice(m.index + m[0].length, m.index + m[0].length + 300)))
        return null;
    const next = text[m.index + m[0].length];
    if (next === "(" && FUNCTION_TYPE.test(text.slice(m.index + m[0].length, m.index + m[0].length + 300)))
        return null;
    // "'secrets' => ['user' => ..": a list of named things, each judged by its own name
    if ((next === "[" || next === "{") && /^[[{][ \t]{0,4}["'](?:[\w-]{1,60}["'][ \t]{0,4}=>|(?:user|username|login|type|id|name|host|port|url|kind|source|provider|enabled|description)["'][ \t]{0,4}:)/.test(text.slice(m.index + m[0].length, m.index + m[0].length + 80)))
        return null;
    const head = /[ .]/.test(text[m.index - 1] ?? "") ? NAME_HEAD.exec(text.slice(Math.max(0, m.index - 60), m.index)) : null;
    const spacedHead = HEADED.test(name) ? SPACED_HEAD.exec(text.slice(Math.max(0, m.index - 40), m.index)) : null;
    const sensitive = isSensitiveName(name) || (head !== null && holdsSecret(head[0] + name))
        || (spacedHead !== null && holdsSecret(spacedHead[0] + name));
    const env = sep === "=" && /^[A-Z][A-Z0-9_]{2,}$/.test(name);
    // ${TOKEN:-default} is shell syntax, not an assignment
    if (text[m.index - 1] === "{" && text[m.index - 2] === "$")
        return null;
    const start = m.index + m[0].length;
    if (!sensitive && !env) {
        // a bounded read: a name no list knows may stand a hundred thousand times with nothing between
        SHORT_VALUE.lastIndex = start;
        const value = unlistedKey(name) ? SHORT_VALUE.exec(text) : null;
        return value && looksKey(name, value[1]) ? value.indices[1] : null;
    }
    if (sensitive && sep.includes(":") && COMPLAINT.test(text.slice(Math.max(0, m.index - 12), m.index)) && at(REMARK, text, start))
        return null;
    if (sensitive && sep.includes(":") && at(SENTENCE, text, start)
        && DETERMINER.test(text.slice(Math.max(0, m.index - 8), m.index)))
        return null;
    // "password": ["X"] or {"value": "X"}: the whole structure goes, if it holds any string
    if (sensitive && /^\\{0,7}["']/.test(sep) && sep.includes(":") && (text[start] === "[" || text[start] === "{")) {
        const end = closing(text, start);
        return /["']/.test(text.slice(start, end)) ? [start, end] : null;
    }
    // querySelector("textarea"): a lookup spells out no value
    if (sensitive && onlyLooksUp(text, start))
        return null;
    const behind = sensitive ? wrapped(text, start) : null;
    if (behind)
        return [behind[0], joined(text, behind[1])];
    if (sensitive && sep.trim() === "=" && !/^(?:["'$]|\\{1,8}["'])/.test(text.slice(start, start + 10))) {
        const span = spaced(m, text, start);
        if (span && !isHarmless(text.slice(...span).replace(/^\{(.*)\}$/, "$1"), name, { env }))
            return span;
    }
    const query = text[m.index - 1] === "?" || text[m.index - 1] === "&";
    const found = readValue(text, start, sep !== "=" ? NARROW : query ? QUERY : WIDE);
    if (!found)
        return null;
    const mark = found.quoted ? null : /-\]|\+\}/.exec(found.value.slice(0, 500));
    if (mark && mark.index > 0 && /\[-|\{\+/.test(text.slice(Math.max(0, start - 200), start)))
        return [found.start, found.start + mark.index];
    const list = !found.quoted && /^["']?:[ \t]+$/.test(sep) && at(COMMA, text, found.start);
    if (list)
        found.value = list[0];
    if (isHarmless(found.value, name, { quoted: found.quoted, env })) {
        // "config.password || X": the fallback is the value
        const end = found.start + found.value.length;
        const other = sensitive ? joined(text, end) : end;
        return other > end ? [found.start, other] : null;
    }
    // Any other UPPERCASE=value is redacted too, unless it is short, a number or a plain path.
    if (!sensitive && (found.value.length < 8 || HARMLESS_SETTING.test(found.value) || /^(?:-?[\d.]+|~?\.{0,2}\/[\w./-]*)$/.test(found.value)))
        return null;
    let end = found.start + found.value.length;
    if (sensitive && !found.quoted && OWN_LINE.test(text.slice(Math.max(0, m.index - 200), m.index))) {
        const line = wholeLine(text, found.start);
        // "PASSWORD=x ./run -v" is a command, not one value
        if (line.length > found.value.length && !/ (?:-|\.\/)/.test(line))
            end = found.start + line.length;
    }
    return [found.start, sensitive ? joined(text, end) : end];
}

const FLAG = /(?<![A-Za-z0-9_-])--[A-Za-z0-9_-]{0,40}?(?:password|passwd|passphrase|secret|token|credential|api[-_]?key|private[-_]key|access[-_]key|signing[-_]key|encryption[-_]key|master[-_]key)(?:[ \t]{1,8}(?!-)|\\{0,7}["'][ \t]{0,8},\s{0,16}(?=\\{0,7}["']))/gi;

function findFlag(m, text) {
    const found = readValue(text, m.index + m[0].length, NARROW);
    if (!found || isHarmless(found.value, /pass(?:word|wd|phrase)/i.test(m[0]) ? "password" : "", { quoted: found.quoted }))
        return null;
    return [found.start, found.start + found.value.length];
}

const USER = /(?<![A-Za-z0-9_-])(?:-u|--user|--auth)[ \t=]{0,4}(?:\\{0,8}["'])?[^\s:"'/]{0,200}:/g;

function findUser(m, text) {
    let start = m.index + m[0].length;
    const around = /\\{0,8}["']/.exec(m[0]);
    const found = readValue(text, around ? m.index + around.index : start, WIDE);
    if (!found)
        return null;
    // the pair was quoted whole: the value begins at the user
    const end = found.start + found.value.length;
    if (!around)
        start = found.start;
    const value = text.slice(start, end);
    // docker -u 1000:1000 is a uid and gid
    const ids = /^\d*$/.test(value) && (value === "" || /[ \t="'\\]\d{1,10}:$/.test(m[0]));
    return ids || !/^\d{3,}$/.test(value) && isHarmless(value, "", { env: true }) ? null : [start, end];
}

const SCHEME = /:\/\//g;
const USERINFO = /([^\s:/@"']{0,200})(:?)/y;
// up to the next URL: reading on from every "://" of a long run was quadratic
const URL_PASSWORD = /(?:(?!:\/\/)[^\s"'])+/y;
const PORT = /^\d{1,5}(?:[/?#]|$)/;

function findUrl(m, text) {
    let start = m.index + 3;
    const user = at(USERINFO, text, start);
    let value;
    if (user[2]) {
        start += user[0].length;
        let rest = at(URL_PASSWORD, text, start)?.[0] ?? "";
        if (PORT.test(rest))
            rest = "";
        value = rest.slice(0, Math.max(rest.lastIndexOf("@"), 0));
    }
    else if (user[1].length >= 16 && text[start + user[1].length] === "@") {
        value = user[1]; // https://TOKEN@host
    }
    else {
        return null;
    }
    return value === "" || isHarmless(value, "", { env: true }) ? null : [start, start + value.length];
}

// a line that does not end in a backslash
const CUT = /(?<!\\\r?)\n/;
// `secret` given to readValue at i, as a span
function literalAt(text, i, bare = WIDE) {
    const found = readValue(text, i, bare);
    // the backtick after "`cmd -p`" closes a code span: what follows it is prose, not a value
    const prose = found?.quoted && text[found.start - 1] === "`" && found.value.includes("\n");
    if (!found || prose || isHarmless(found.value, "", { quoted: found.quoted, env: true }))
        return null;
    const typed = found.value.replace(/(?<=[^\\])(?:\\[rn]){1,4}$/, "");
    return [found.start, found.start + typed.length];
}

module.exports = { MARK, CUT, NARROW, WIDE, at, isHarmless, readValue, sweep, literalAt, ASSIGN, findAssignment, FLAG, findFlag,
    USER, findUser, SCHEME, findUrl, ESCAPED, QUOTED, PLACEHOLDER, REFERENCE, TYPE_WORD };
