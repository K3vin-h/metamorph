"use strict";
// Trace-only hardening: stricter redaction and denied-path detection for text shown on the trace page.
// Best effort, not a guarantee. Every rule is bounded so hostile input stays close to linear.
// Known limits, left on purpose: prose is read only as "password is X" and "use X as the password", in English; unquoted
// values that read as code (password = abc.def, token: newToken, password: $NAME) stay.
const path = require("path");
const { scrubSecrets, scrubTokenShapes } = require("../security.js");

// What a caller gets instead of the raw text when scrubbing itself fails.
const WITHHELD = "[withheld: could not be redacted]";
// Stands in for a redacted value while scrubSecrets runs: too short for its KEY=VALUE rule, so the key survives.
const MARK = "\uE000";

// ---------------------------------------------------------------- redaction

const HINT = /pass|pwd|secret|token|key|auth|cookie|credential/i;
const EXEMPT = /_(?:name|path|file|filename|dir|url|uri|type|length|len|count|limit|field|label|header|expiry|expires|expires_in|ttl|policy|regex|pattern|prefix|suffix|env|var|enabled|required|input|error|manager|provider|service)$/;
const STRONG = /password|passwd|passphrase|secret|api_?key|private_?key|access_?key|authorization|cookie|credential|token(?![a-z])|(?:^|_)(?:pass|pwd|auth)$|^(?:pg|db|mysql|redis|smtp)pass$/;

// Keys repeat heavily in real output, so remember the answers (bounded).
const known = new Map();

function isSensitiveName(name) {
    let answer = known.get(name);
    if (answer === undefined) {
        if (known.size >= 2000)
            known.clear();
        known.set(name, answer = sensitiveName(name));
    }
    return answer;
}

function sensitiveName(name) {
    if (!HINT.test(name))
        return false;
    const n = name.replace(/^-+/, "").replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/-/g, "_").toLowerCase();
    return STRONG.test(n) && !EXEMPT.test(n);
}

const TYPE_WORD = /^(?:string|number|boolean|str|int|bool|bytes|float|any|unknown|never|void|object|null|nil|none|undefined|true|false|required|optional|await|new|typeof|this|self)(?:\[\])?[?!]?$/i;
const CALL = /^[A-Za-z_$][\w$]{0,80}(?:\??\.[A-Za-z_$][\w$]{0,80}){0,20}!?(?:[([]|<(?!\/))/;
const PROPERTY = /^[A-Za-z_$][\w$]{0,80}(?:\??\.[A-Za-z_$][\w$]{0,80}){1,20}[?!]?$/;
// Unquoted values lose their closing bracket to the trim, so these forms are open-ended.
const PLACEHOLDER = /^(?:<[^<>]*>?|%\w*%?|\{\{.*|\*+|\.\.\.|\[?redacted\]?.*|(?:bearer|basic|token)\s*)$/i;
// $NAME, ${NAME}, ${NAME:-} (the closing brace may have been trimmed off) and GitHub's ${{
const REFERENCE = /^\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*(?::-)?\}?|\{\{)$/;
// A quoted value is a literal unless the whole of it is plainly a template or a variable.
const TEMPLATE = /^(?:<[^<>]*>|%[sdv]|%\w+%|\{\{[^{}]*\}\}|\$\{\{[^{}]*\}\}|\$\([^()]* [^()]*\)|\*+|\.\.\.|\[redacted\]|(?:bearer|basic|token)\s*)$/i;
const VARIABLE = /^\$(?:\{[A-Za-z_]\w*(?::-)?\}|[A-Z_][A-Z0-9_]*)$/;
const PEM_HEADER = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY/; // scrubSecrets handles the block

// True when the value is plainly not a literal secret. `env` marks NAME=value, where dots and words are data.
function isHarmless(value, name, { quoted = false, env = false } = {}) {
    if (value === "" || value.startsWith(MARK) || PEM_HEADER.test(value))
        return true;
    if (quoted)
        return TEMPLATE.test(value) || VARIABLE.test(value);
    if (value.length > MAX_BARE)
        return OPENER.test(value);
    if (PLACEHOLDER.test(value) || REFERENCE.test(value) || TYPE_WORD.test(value) || value.toLowerCase() === name.toLowerCase())
        return true;
    if (OPENER.test(value) || /^-?\d{1,3}(?:\.\d+)?$/.test(value))
        return true;
    if (env)
        return false;
    if (CALL.test(value) || PROPERTY.test(value))
        return true;
    // userPassword, newToken, SecretStr: a reference to another name, not a literal
    return /^[A-Za-z_$]+$/.test(value) && /[a-z][A-Z]/.test(value) && /password|secret|token|key|cookie|credential|str$/i.test(value);
}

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

// The value starting at i: { start, value, quoted } or null.
function readValue(text, i, bare) {
    const q = at(ESCAPED, text, i) || at(QUOTED, text, i) || at(UNCLOSED, text, i);
    if (q)
        return { start: i + q[1].length, value: q[2], quoted: true };
    const run = bareRun(bare, text, i);
    if (run === undefined)
        return null;
    let end = run.length;
    while (end > 0 && ")]}>.,;:".includes(run[end - 1]))
        end -= 1;
    // keep the closing bracket of a call or index so it still reads as code
    return { start: i, value: CALL.test(run) ? run : run.slice(0, end), quoted: false };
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
        if (!span || span[1] <= span[0] || span[0] < done)
            continue;
        out += text.slice(done, span[0]) + MARK;
        done = span[1];
        re.lastIndex = Math.max(next, done);
    }
    return done === 0 ? text : out + text.slice(done);
}

const HEADER = /(?<![A-Za-z0-9_-])(?:(?:proxy-)?authorization|(?:set-)?cookie|x-api-key|x-auth-token)[ \t]{0,4}:[ \t]{0,4}/gi;
const REST = /[^\r\n]*/y;
const TO_DOUBLE = /[^\r\n"]*/y;
const TO_SINGLE = /[^\r\n']*/y;
const FIRST = /(?:(?:bearer|basic|token|digest)[ \t]{1,8})?([^\s,;"']{0,200})/iy;

// Header values run to the end of the line, or to the quote that opened the header.
function findHeader(m, text) {
    const start = m.index + m[0].length;
    if (/["'`[{(]/.test(text[start] ?? "") || isHarmless(at(FIRST, text, start)[1], "authorization"))
        return null;
    const quote = text[m.index - 1];
    const value = at(quote === '"' ? TO_DOUBLE : quote === "'" ? TO_SINGLE : REST, text, start)[0];
    return [start, start + value.length];
}

// name, then = or : (also => := == and JSON's closing quote, plain or escaped)
const ASSIGN = /(?<![A-Za-z0-9_-])([A-Za-z0-9_-]{1,100})((?:\\{0,7}["']|\*\*|`)?\]?\??[ \t]{0,8}(?::=|=>|={1,3}|!==?|:)(?:\*\*)?[ \t]{0,8})/g;
const LINE_START = /(?<=(?:^|\n)[ \t]{0,40}(?:\d{1,9}(?:\t|\u2192)|- )?[ \t]{0,40}["']?)/y;
const PROSE = /[^,;(){}=|<>#"'`[\]\n]{0,4000}(?=\n|$)/y;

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

function findAssignment(m, text) {
    const name = m[1];
    const sep = m[2];
    const sensitive = isSensitiveName(name);
    const env = sep === "=" && /^[A-Z][A-Z0-9_]{2,}$/.test(name);
    // ${TOKEN:-default} is shell syntax, not an assignment
    if ((!sensitive && !env) || (text[m.index - 1] === "{" && text[m.index - 2] === "$"))
        return null;
    const start = m.index + m[0].length;
    // "password": ["X"] or {"value": "X"}: the whole structure goes, if it holds any string
    if (sensitive && /^\\{0,7}["']/.test(sep) && sep.includes(":") && (text[start] === "[" || text[start] === "{")) {
        const end = closing(text, start);
        return /["']/.test(text.slice(start, end)) ? [start, end] : null;
    }
    const query = text[m.index - 1] === "?" || text[m.index - 1] === "&";
    const found = readValue(text, start, sep !== "=" ? NARROW : query ? QUERY : WIDE);
    if (!found)
        return null;
    const list = !found.quoted && /^["']?:[ \t]+$/.test(sep) && at(COMMA, text, found.start);
    if (list)
        found.value = list[0];
    if (isHarmless(found.value, name, { quoted: found.quoted, env }))
        return null;
    // Any other UPPERCASE=value is redacted too, unless it is short, a number or a plain path.
    if (!sensitive && (found.value.length < 8 || /^(?:-?[\d.]+|~?\.{0,2}\/[\w./-]*)$/.test(found.value)))
        return null;
    let { value } = found;
    // YAML "password: several plain words" on its own line
    if (!found.quoted && /^["']?:[ \t]+$/.test(sep) && at(LINE_START, text, m.index)) {
        const prose = at(PROSE, text, found.start);
        if (prose)
            value = prose[0].trimEnd();
    }
    return [found.start, found.start + value.length];
}

// ---------------------------------------------------------------- a value on the lines after its label

// A real line break, or one still written "\n" inside a JSON string.
const EOL = /(\r?\n|(?:\\{1,7}r)?\\{1,7}n\uE001?)/;
// indentation, a line number, list and quote marks
const LEAD = /^[ \t]{0,80}(?:\d{1,9}(?:\t|\u2192))?[ \t]{0,80}(?:(?:>|[-*+]|\d{1,3}\.)[ \t]{1,8}){0,4}/;
const FENCE = /^(?:(?:```|~~~)[\w-]{0,20})?$/;
const LABEL = /(?<![A-Za-z0-9])(?:[A-Za-z0-9_-]{0,60}?(?:(?:password|passwd|passphrase|passcode|secret)s?|token|(?:api|private|access)[ _-]?keys?)|(?<![A-Za-z])(?:pass|pwd|pin))["'*_`]{0,4}[ \t]{0,4}:[ \t*_`]{0,8}["']?$/i;
// "Password for the router:" says less, so only a lone word on the next line counts
const ABOUT = /(?:password|passphrase|passcode)[^:\n]{0,80}:[ \t*_`]{0,8}$/i;
const OPENED = /(?:^|["'])(?:<([A-Za-z][\w-]{0,40})(?:[ \t][^<>]{0,100})?>|\[([A-Za-z][\w-]{0,40})\])$/;
const SENTENCE = /^(?:the|a|an|see|then|and|or|after|before|now|press|make|do|open|go|send|copy|paste|keep|use|enter|type|please|set|must|should|can|will|run|choose|click|check|leave|your|this|it|if|to|you|we|no|not|pass|return|raise|break|continue|default)(?=[.,:;!?]{0,3}(?:[ \t]|$))/i;
// a whole call on its own line is code
const CODE_LINE = /^[A-Za-z_$][\w$]{0,80}(?:\??\.[A-Za-z_$][\w$]{0,80}){0,20}\([^\n]{0,200}\);?$/;
// every label ends in one of these, so most lines need no further look
const LABEL_END = /[:>\]*_`"']/;
// letters mixed with digits or symbols; and what marks a line as code or a setting all the same
const MIXED = /^(?=[^A-Za-z]{0,80}[A-Za-z])(?=[^\d@#$%^&*~]{0,80}[\d@#$%^&*~])/;
const STATEMENT = /^(?:const|let|var|return|if|for|while|await|import|export|from|new|throw|yield|assert)[ \t]|^[\w.-]{1,80}:[ \t]|[\w$\]]\(|(?:^|[ \t])[A-Za-z_$][\w$.\[\]]{0,80}[ \t]{0,4}[-+*\/]?=(?!=)|\{$/;
const MAX_SKIP = 5;
const MAX_BLOCK = 50;
const MAX_WORDS = 6;

// main's rules have run by now: what they hid says nothing about the rest of a value
const rest = (value) => value.replaceAll(MARK, "");
// isHarmless for the new rules: a call or index is code only when it is whole, "Gazelle(1963" is not
const reference = (value) => isHarmless(rest(value), "", { env: true })
    || (isHarmless(rest(value), "") && !/[([<]/.test(value));

// The part of the line after a label that is a value, or null when it reads as prose, YAML or code.
function loose(content, phrase) {
    let value = content;
    if (/^(?:"""|''')/.test(value))
        return null;
    if (!/^["'`]/.test(value))
        value = value.replace(/(?:\\{0,7}["'}\],]){1,8}$/, "");
    const quoted = /^(["'`])(.+)\1,?$/.exec(value);
    if (quoted)
        return isHarmless(rest(quoted[2]), "", { quoted: true }) ? null : quoted[2];
    if (!/[A-Za-z0-9]/.test(value) || PEM_HEADER.test(value) || CODE_LINE.test(value) || /^(?:[<[{|]|#{1,6}[ \t])/.test(value))
        return null;
    if (!/[ \t]/.test(value)) {
        // under a label unsure is hidden: short numbers and "(x)" too
        const word = rest(value);
        const code = /:$/.test(word) || SENTENCE.test(word) || PLACEHOLDER.test(word) || REFERENCE.test(word) || TYPE_WORD.test(word);
        return code || word === "" ? null : value;
    }
    if (!phrase || SENTENCE.test(value))
        return null;
    if (!STATEMENT.test(value) && value.split(/[ \t]+/).some((word) => MIXED.test(word)))
        return value;
    // a digit outweighs the full stop of a sentence
    return value.split(/[ \t]+/, MAX_WORDS + 1).length > MAX_WORDS || (/[.:?]$/.test(value) && !/\d/.test(value))
        || /:\s|[=(){};]/.test(value) ? null : value;
}

function sweepBelow(text) {
    const pieces = text.split(EOL); // lines at even places, the breaks between them at odd ones
    const starts = [];
    let offset = 0;
    for (const piece of pieces) {
        starts.push(offset);
        offset += piece.length;
    }
    // where the content of line i begins, and the content itself
    const line = (i) => {
        const lead = LEAD.exec(pieces[i])[0].length;
        return { from: starts[i] + lead, content: pieces[i].slice(lead).trimEnd() };
    };
    const skip = (i) => {
        for (let n = 0; n < MAX_SKIP && i < pieces.length && FENCE.test(line(i).content); n++)
            i += 2;
        return i < pieces.length ? i : -1;
    };
    // <password> ... </password>, or a [password] section: every line of it is the value
    const block = (i, name) => {
        const closer = `</${name}>`;
        let close = -1;
        for (let j = i, n = 0; n < MAX_BLOCK && j < pieces.length && close === -1; j += 2, n++)
            if (pieces[j].includes(closer))
                close = j;
        let start = -1;
        let end = -1;
        for (let j = i, n = 0; n < MAX_BLOCK && j < pieces.length; j += 2, n++) {
            const { from, content } = line(j);
            const value = j === close ? content.slice(0, content.indexOf(closer)).trimEnd() : content;
            if (close === -1 && (/^(?:<|\[[^\]]*\]$)/.test(value) || value.includes("</") || (value === "" && start !== -1)))
                break;
            if (!FENCE.test(value)) {
                if (start === -1)
                    start = from;
                end = from + value.length;
            }
            if (j === close)
                break;
        }
        // scrubSecrets removes a key block whole; cutting into it here would leave its body
        return start === -1 || PEM_HEADER.test(text.slice(start, end)) ? null : [start, end];
    };
    let out = "";
    let done = 0;
    for (let i = 0; i + 2 < pieces.length; i += 2) {
        if (!LABEL_END.test(pieces[i].trimEnd().slice(-1)))
            continue;
        const tail = line(i).content.slice(-160);
        const opened = OPENED.exec(tail);
        const name = opened && (opened[1] ?? opened[2]);
        const tagged = name && name.toLowerCase() !== "auth" && isSensitiveName(name);
        const phrase = !tagged && LABEL.test(tail);
        if (!tagged && !phrase && !ABOUT.test(tail))
            continue;
        let span = null;
        if (tagged) {
            span = block(i + 2, name);
        }
        else {
            const j = skip(i + 2);
            if (j !== -1) {
                const { from, content } = line(j);
                const value = loose(content, phrase);
                if (value !== null)
                    span = [from + content.indexOf(value), from + content.indexOf(value) + value.length];
            }
        }
        if (!span || span[1] <= span[0] || span[0] < done)
            continue;
        out += text.slice(done, span[0]) + MARK;
        done = span[1];
    }
    return done === 0 ? text : out + text.slice(done);
}

// ---------------------------------------------------------------- a value stated in a sentence

// "password is X", "my wifi passphrase for the router is now X"
const STATED = /(?<![A-Za-z0-9])(password|passwd|passphrase|passcode|pwd|(?:api|private|access)[ _-]?key|secret|token)(?![A-Za-z0-9_-])[*`"']{0,4}(?:[ \t]{1,4}(?:for|of|on|to)(?:[ \t]{1,4}(?!(?:is|was)(?![\w-]))[\w'’.-]{1,30}){1,4}?)?[ \t]{1,4}(?:is|was|will be|would be)(?![\w-])(?:[ \t]{1,4}(?:now|currently|still|just|actually|set to|changed to)(?![\w-]))?[ \t]{0,4}:?(?:[ \t]{1,4}|[ \t]{0,4}(?:\r?\n|\\{1,7}n\uE001?)[ \t]{0,8})/gi;
// "use X as the password"
const USE_AS = /(?<![\w-])(?:use|using|enter|type)[ \t]{1,4}(?:(["'`])([^"'`\n]{3,200})\1|([^\s"'`]{3,2000}))[ \t]{1,4}as[ \t]{1,4}(?:the|your|my|a|an|our)[ \t]{1,4}(?:[\w-]{1,20}[ \t]{1,4}){0,2}?(?:password|passphrase|passcode|secret|token)(?![\w-])/dgi;
// the whole token: a quote, "<" or "\" ends it only where it closes a string, a tag or an escaped line
// further words of a stated password, each holding a digit
const MORE = /(?:[ \t]{1,4}(?=[^\s"'`<\\]{0,40}\d)[^\s"'`<\\]{1,200}){0,5}/y;
const WORD = /[*`]{0,3}((?:[^\s"'`<\\]|["'](?=\w)|<(?!\/)|\\(?![nrt"'\\]))+)/dy;
const TRAILING = /[.!?:,;)\]}|*]{1,8}$/;
// "if password is valid_password:" opens a block of code
const CONDITION = /^(?:[A-Za-z_]+|\w*_\w*):$/;
const LINE_END = /[ \t]{0,8}(?:\r?\n|$)/y;
// the same with more on the line: after "if" and the like, a name or a call before ":" is code
const TESTED = /(?<![\w-])(?:if|elif|while|assert|and|or|not)[ \t]{1,4}[\w.]{0,60}$/;
const OPERAND = /^(?:[A-Za-z_]+|[A-Za-z_][\w.]{0,80}\([^\n]{0,200}\)):$/;
// what a sentence says about a password, as opposed to the password itself
const TALK = /^(?:the|a|an|not|no|never|always|also|still|only|just|now|in|on|at|of|for|from|by|to|too|so|very|then|with|without|under|inside|wrong|right|correct|incorrect|valid|invalid|safe|secure|insecure|weak|strong|long|short|new|old|same|different|empty|blank|null|none|optional|missing|unknown|ready|fine|ok|okay|done|set|unset|sent|kept|held|there|here|what|which|where|how|why|when|whatever|this|that|these|those|it|its|them|your|my|our|their|his|her|one|case-sensitive|read-only|one-time|gone|lost|mandatory|sensitive|important|public|private|unique|random|visible|hidden|up|out|off|more|less|than|as|if|and|or|but|see|depends|varies|matters|belongs|expires|lives|goes|works|needs|must|can|should|may|might|will|whether|unclear|yours|mine|theirs)$/i;
const INFLECTED = /^[a-z]{2,20}(?:-[a-z]{2,20}){0,3}(?:ed|ing|ly|able|ible|ive)$/;
// after "token is" and "secret is" only something that does not read as a word counts
const SHAPED = /\d|[^A-Za-z.-]|[a-z][A-Z]/;

const talk = (value) => TALK.test(value) || INFLECTED.test(value);

function findStated(m, text) {
    const start = m.index + m[0].length;
    const quoted = at(QUOTED, text, start) || at(ESCAPED, text, start);
    if (quoted) {
        const from = start + quoted[1].length;
        return isHarmless(rest(quoted[2]), "", { quoted: true }) ? null : [from, from + quoted[2].length];
    }
    // an unclosed quote is stepped over, without reading the rest of its line
    const found = at(WORD, text, /["'`]/.test(text[start] ?? "") ? start + 1 : start);
    if (!found || (CONDITION.test(found[1]) && at(LINE_END, text, found.indices[1][1])))
        return null;
    if (OPERAND.test(found[1]) && TESTED.test(text.slice(Math.max(0, m.index - 80), m.index)))
        return null;
    const value = found[1].replace(TRAILING, "");
    if (value.length < 3 || talk(value) || found[1].replace(/[.,;:]$/, "").endsWith("()") || reference(value)
        || (/^(?:secret|token|(?:private|access).*)$/i.test(m[1]) && !SHAPED.test(value)))
        return null;
    // a final "!" or "?" may belong to the password, and so may a next word that holds a digit
    const end = found.indices[1][0] + found[1].replace(/[.:,;)\]}|*]{1,8}$/, "").length;
    return [found.indices[1][0], end + (end === found.indices[1][1] ? at(MORE, text, end)[0].length : 0)];
}

function findUsed(m) {
    const value = m[2] ?? m[3];
    const harmless = m[2] === undefined ? reference(value) : isHarmless(rest(value), "", { quoted: true });
    return talk(value) || harmless ? null : m.indices[2] ?? m.indices[3];
}

const FLAG = /(?<![A-Za-z0-9_-])--[A-Za-z0-9_-]{0,40}?(?:password|passwd|secret|token|api[-_]?key|private[-_]key|access[-_]key)(?:[ \t]{1,8}(?!-)|\\{0,7}["'][ \t]{0,8},\s{0,16}(?=\\{0,7}["']))/gi;

function findFlag(m, text) {
    const found = readValue(text, m.index + m[0].length, NARROW);
    if (!found || isHarmless(found.value, "", { quoted: found.quoted }))
        return null;
    return [found.start, found.start + found.value.length];
}

const USER = /(?<![A-Za-z0-9_-])(?:-u|--user)[ \t=]{0,4}["']?[^\s:"'/]{0,200}:/g;
const PASSWORD = /[^\s"']+/y;

function findUser(m, text) {
    const start = m.index + m[0].length;
    const value = bareRun(PASSWORD, text, start) ?? "";
    // docker -u 1000:1000 is a uid and gid
    return /^\d*$/.test(value) || isHarmless(value, "", { env: true }) ? null : [start, start + value.length];
}

const SCHEME = /:\/\//g;
const USERINFO = /([^\s:/@"']{0,200})(:?)/y;
const URL_PASSWORD = /[^\s/"']+/y;

function findUrl(m, text) {
    let start = m.index + 3;
    const user = at(USERINFO, text, start);
    let value;
    if (user[2]) {
        start += user[0].length;
        const rest = at(URL_PASSWORD, text, start)?.[0] ?? "";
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

const MYSQL = /(?<![A-Za-z0-9_-])(?:mysql(?:dump|admin)?|mariadb(?:-dump)?)(?![A-Za-z0-9_-])/g;
const ATTACHED = /[ \t]-p(?=[^\s])/g;
const SSHPASS = /(?<![A-Za-z0-9_-])sshpass[ \t]+(?:-[A-Za-oq-z]+[ \t]+){0,4}-p[ \t]{0,8}/g;

// `secret` given to readValue at i, as a span
function literalAt(text, i, bare = WIDE) {
    const found = readValue(text, i, bare);
    return !found || isHarmless(found.value, "", { quoted: found.quoted, env: true }) ? null : [found.start, found.start + found.value.length];
}

// mysql -pVALUE: the flag must be attached, and on the same line as the program name
function sweepMysql(text) {
    let from = 0; // never look at the same stretch twice
    return sweep(text, MYSQL, (m) => {
        const start = Math.max(m.index + m[0].length, from);
        const window = text.slice(start, start + 500).split("\n", 1)[0];
        ATTACHED.lastIndex = 0;
        const flag = ATTACHED.exec(window);
        from = start + (flag ? flag.index : window.length);
        return flag ? literalAt(text, start + flag.index + flag[0].length) : null;
    });
}

const ECHO = /(?<![A-Za-z0-9_-])(?:echo|printf)[ \t]+(?:-[neE]{1,3}[ \t]+|(["']?)%s(?:\\n)?\1[ \t]+)?/g;

const TO_STDIN = /^[^\n|]{0,500}\|[^\n]{0,500}?--password-stdin/;

// echo VALUE | ... --password-stdin
function findEcho(m, text) {
    const span = literalAt(text, m.index + m[0].length);
    return span && TO_STDIN.test(text.slice(span[1], span[1] + 500)) ? span : null;
}

// {"name": "password", "value": "X"}, the YAML form of it, and the reverse order
const PAIR_NAME = /(?<![A-Za-z0-9_-])(?:name|key)(?:\\{0,7}["'])?[ \t]{0,8}:[ \t]{0,8}(?:\\{0,7}["'])?([A-Za-z0-9_.-]{1,100})/gi;
const THEN_VALUE = /(?:\\{0,7}["'])?[ \t]{0,8},?\s{0,80}(?:\d{1,9}(?:\t|\u2192)[ \t]{0,40})?(?:\\{0,7}["'])?value(?:\\{0,7}["'])?[ \t]{0,8}:[ \t]{0,8}/iy;
const VALUE_BEFORE = /(?<![A-Za-z0-9_-])value(?:\\{0,7}["'])?[ \t]{0,8}:[ \t]{0,8}((?:\\{0,7}["'])?)((?:\\[^\n"']|[^"'\\\n]){1,300}?)\1\s{0,80},?\s{0,80}(?:\\{0,7}["'])?$/di;

function sweepPairs(text) {
    return sweep(text, PAIR_NAME, (m) => {
        if (!isSensitiveName(m[1]))
            return null;
        if (at(THEN_VALUE, text, m.index + m[0].length))
            return literalAt(text, THEN_VALUE.lastIndex, NARROW);
        const start = Math.max(0, m.index - 400);
        const before = VALUE_BEFORE.exec(text.slice(start, m.index));
        if (!before || isHarmless(before[2], "", { quoted: before[1] !== "", env: true }))
            return null;
        return [start + before.indices[2][0], start + before.indices[2][1]];
    });
}

// "password:" or "password: |" with the value on the more-indented lines below
const BLOCK_KEY = /^((?:[ \t]{0,40}\d{1,9}(?:\t|\u2192))?)([ \t]{0,80}(?:- )?)(["']?)([A-Za-z0-9_.-]{1,100})\3[ \t]{0,8}:[ \t]{0,8}([|>][+-]?\d?)?[ \t]{0,8}\r?$/gm;
const BLOCK_LINE = /((?:[ \t]{0,40}\d{1,9}(?:\t|\u2192))?)([ \t]*)([^\n]*)(?:\n|$)/y;
// Without | or >, only lines that cannot be nested YAML or code count as a value.
const NOT_A_VALUE = /^(?:- |(?:pass|return|raise|break|continue|\.\.\.)(?![^\s]))|:(?:\s|$)|[=(){};]/;

function findBlock(m, text) {
    const indicator = m[5];
    if (!isSensitiveName(m[4]))
        return null;
    let i = m.index + m[0].length + 1;
    let start = -1;
    let end = -1;
    while (i < text.length) {
        const line = at(BLOCK_LINE, text, i);
        const content = line[3].trimEnd();
        if (content !== "") {
            if (line[2].length <= m[2].length)
                break;
            const first = i + line[1].length + line[2].length;
            if (!indicator && !/^["'`]/.test(content)
                && (NOT_A_VALUE.test(content) || (!content.includes(" ") && isHarmless(content.replace(/[,]$/, ""), m[4]))))
                return null;
            if (start === -1)
                start = first;
            end = first + content.length;
        }
        i += line[0].length;
    }
    return start === -1 ? null : [start, end];
}

// setPassword("X"), set_password(user, "X")
const SETTER = /(?<![A-Za-z0-9_$])(?:set|with|update|use)_?([A-Za-z0-9_]{1,80})\([ \t]{0,8}(?:[A-Za-z_$][\w$.]{0,60},[ \t]{0,8})?(?=["'`])/gi;
const findSetter = (m, text) => isSensitiveName(m[1]) ? literalAt(text, m.index + m[0].length) : null;

const ELEMENT = /<([A-Za-z_][\w.:-]{0,80})(?:[ \t][^<>\n]{0,200})?>([^<>\n]{1,2000})(?=<\/\1>)/dg;
const findElement = (m) => isSensitiveName(m[1]) && !isHarmless(m[2], "", { quoted: true }) ? m.indices[2] : null;

// the same across lines, when the matching closing tag is there
const ELEMENT_LINES = /<([A-Za-z_][\w.:-]{0,80})(?:[ \t][^<>\n]{0,200})?>([^<>]{1,2000})(?=<\/\1>)/dg;

function findElementLines(m) {
    const value = m[2].trim();
    if (!isSensitiveName(m[1]) || isHarmless(rest(value).trim(), "", { quoted: true }))
        return null;
    const start = m.indices[2][0] + m[2].indexOf(value);
    return [start, start + value.length];
}

// | password | X | : only a single word counts, so descriptions survive
const CELL = /\|[ \t]{0,40}([^|\n]{1,60}?)[ \t]{0,40}\|[ \t]{0,40}(?=([^|\s]{1,500})[ \t]{0,200}(?:\||\r?$))/gm;

function findCell(m) {
    const name = m[1].replace(/[*`]/g, "");
    if (!/^[A-Za-z0-9_. -]+$/.test(name) || !isSensitiveName(name.replace(/ /g, "_")))
        return null;
    const value = m[2].replace(/^[*`"']+|[*`"']+$/g, "");
    if (/^(?::?-+:?|yes|no|n\/a|value|description)$/i.test(value) || isHarmless(value, name))
        return null;
    const start = m.index + m[0].length + m[2].indexOf(value);
    return [start, start + value.length];
}

// "\n", %20 or a colour code leaves a letter right before a token and hides its start
const GLUE = /(?:\\[nrtbf]|%[0-9A-Fa-f]{2}|\x1b\[[\d;]{0,20}[A-Za-z])(?=[A-Za-z])/g;
const SPLIT = "\uE001";

// "_" hides a token's start too ("mcp__db__ghp_…"), and can follow an AWS key. Only whole token shapes are split
// off, so names like "do_pk_migration" stay.
const JOINED = new RegExp("_(?=gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22}|sk-[A-Za-z0-9_-]{16}"
    + "|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16}|(?:AKIA|ASIA|AROA)[A-Z0-9]{16}|xox[bpas]-[A-Za-z0-9-]{10}"
    + "|xapp-\\d-|glpat-[A-Za-z0-9_-]{20}|AIza[0-9A-Za-z_-]{35}|eyJ[A-Za-z0-9_-]{10}|npm_[A-Za-z0-9]{36}"
    + "|hf_[A-Za-z0-9]{30}|whsec_[A-Za-z0-9+/=]{16}|lin_api_[A-Za-z0-9]{32}|sbp_[A-Za-z0-9]{32}"
    + "|GOCSPX-[A-Za-z0-9_-]{20}|SG\\.[A-Za-z0-9_-]{16})"
    + "|(?<=(?:AKIA|ASIA|AROA)[A-Z0-9]{16})(?=_)", "g");

function redact(text) {
    let out = text.replace(/[\uE000\uE001]/g, "\uFFFD").replace(GLUE, `$&${SPLIT}`);
    out = sweep(out, BLOCK_KEY, findBlock);
    out = sweepPairs(out);
    out = sweep(out, SETTER, findSetter);
    out = sweep(out, ELEMENT, findElement);
    out = sweep(out, CELL, findCell);
    out = sweepMysql(out);
    out = sweep(out, SSHPASS, (m, t) => literalAt(t, m.index + m[0].length));
    if (out.includes("--password-stdin"))
        out = sweep(out, ECHO, findEcho);
    out = sweep(out, HEADER, findHeader);
    out = sweep(out, SCHEME, findUrl);
    out = sweep(out, ASSIGN, findAssignment);
    out = sweep(out, FLAG, findFlag);
    out = sweep(out, USER, findUser);
    // Whole first: a split inside a longer token ("Bearer ops_eyJ...") would leave its tail readable.
    // The newer rules only add to what is hidden: run earlier, they could eat a label that a rule above needs.
    // "[REDACTED]" goes back to MARK, or it would read as a [section].
    out = scrubTokens(out, scrubSecrets).replaceAll("[REDACTED]", MARK).replace(GLUE, `$&${SPLIT}`);
    out = sweepBelow(out);
    out = sweep(out, ELEMENT_LINES, findElementLines);
    out = sweep(out, STATED, findStated);
    out = sweep(out, USE_AS, findUsed);
    return out.replaceAll(SPLIT, "").replaceAll(MARK, "[REDACTED]");
}

function scrubTokens(text, scrub) {
    const whole = scrub(text);
    const split = whole.replace(JOINED, `$&${SPLIT}`);
    return (split === whole ? whole : scrub(split)).replaceAll(SPLIT, "");
}

// For text glued together from pieces of a name, where the word rules would read the glue as "keyword value".
const hasTokenShape = (text) => scrubTokens(text, scrubTokenShapes) !== text;

// Never returns the raw text on failure: the caller gets WITHHELD.
function scrubStrict(text) {
    try {
        return typeof text === "string" ? redact(text) : WITHHELD;
    }
    catch {
        return WITHHELD;
    }
}

const MAX_DEPTH = 32;
const MAX_NODES = 50000;

// Structured tool input: redact by key name, scrub every string. Past a limit the rest is "[truncated]".
function scrubValueStrict(value) {
    let nodes = 0;
    const open = new Set(); // ancestors only, so a shared (non-cyclic) object is shown each time
    const walk = (v, depth) => {
        if ((nodes += 1) > MAX_NODES)
            return "[truncated]";
        if (typeof v === "string")
            return scrubStrict(v);
        if (v === null || typeof v !== "object")
            return v;
        if (depth >= MAX_DEPTH || open.has(v))
            return "[truncated]";
        open.add(v);
        let out;
        if (Array.isArray(v)) {
            out = [];
            for (let i = 0; i < v.length && nodes <= MAX_NODES; i++)
                out.push(walk(v[i], depth + 1));
            if (out.length < v.length)
                out.push("[truncated]");
        }
        else {
            out = {};
            const paired = Object.keys(v).some((k) => /^(?:name|key)$/i.test(k) && typeof v[k] === "string" && isSensitiveName(v[k]));
            for (const k of Object.keys(v)) {
                const full = nodes > MAX_NODES;
                const child = full ? "[truncated]" : v[k];
                const hidden = !full && (isSensitiveName(k) || (paired && k.toLowerCase() === "value")) && child !== "" && child !== null && typeof child !== "boolean" && child !== undefined;
                // defineProperty so a "__proto__" key stays an ordinary key
                Object.defineProperty(out, full ? "[truncated]" : scrubStrict(k), {
                    value: full ? child : hidden ? "[REDACTED]" : walk(child, depth + 1),
                    enumerable: true, writable: true, configurable: true,
                });
                if (full)
                    break;
            }
        }
        open.delete(v);
        return out;
    };
    try {
        return walk(value, 0);
    }
    catch {
        return WITHHELD;
    }
}

// ---------------------------------------------------------------- denied paths

// Source files (secrets.ts, credentialsProvider.ts) stay readable; bare and data files do not.
const DATA = ["json", "yaml", "yml", "toml", "ini", "env", "txt", "csv", "xml", "properties", "bak", "enc", "gpg", "db"];
const DENY_ALWAYS = Object.freeze([
    "**/.env*/**", "**/*.env*", "**/*credentials", "**/*credentials*/**", "**/secrets", "**/secrets/**",
    ...DATA.flatMap((ext) => [`**/*credentials*.${ext}`, `**/secrets.${ext}`, `**/secrets-*.${ext}`, `**/secrets_*.${ext}`]),
    // the folders themselves too, so "grep -r . ~/.ssh" is caught
    "**/.ssh", "**/.ssh/**", "**/.aws", "**/.aws/**", "**/.gnupg", "**/.gnupg/**", "**/.kube", "**/.kube/**",
    "**/.docker/config.json", "**/.netrc", "**/.npmrc", "**/.pgpass", "**/*.pem", "**/*.key",
    "**/id_rsa*", "**/id_ed25519*", "**/id_ecdsa*", "**/service-account*.json", "**/.config/gh/hosts.yml",
    "proc/*/environ", "**/.*_history",
]);
// Every built-in glob needs one of these in the path: a cheap test before the big regex.
const BUILTIN_HINT = /\.env|environ|credentials|secrets|\.ssh|\.aws|\.gnupg|\.kube|\.docker|netrc|npmrc|pgpass|\.pem|\.key|id_(?:rsa|ed25519|ecdsa)|service-account|hosts\.yml|_history/i;

// Same translation as permissions.globToRegex, joined so thousands of candidates don't recompile it.
function globSource(glob, meta = /\*\*\/|\*\*|\*|[.+^${}()|[\]\\?]/g) {
    return glob.replace(meta, (t) => t === "**/" ? "(?:[^/]+/)*" : t === "**" ? ".*" : t === "*" ? "[^/]*" : "\\" + t);
}
// The shared "**/" prefix is factored out: repeating it per glob makes every miss far slower.
// A regular expression can take exponential time on these: three or more wildcards after a leading "**/".
// "?" counts where it is left to the engine as a quantifier.
const isSlow = (glob, wild) => (glob.replace(/^\*\*\//, "").match(wild) ?? []).length > 2;

// The case folding of a RegExp with the "i" flag.
function fold(c) {
    const upper = c.toUpperCase();
    return upper.length !== 1 || (c.charCodeAt(0) >= 128 && upper.charCodeAt(0) < 128) ? c : upper;
}

// The same language as globSource, matched by following every position at once: linear in the path.
// loose: "?" makes a literal before it optional, as the engine reads it; after a wildcard it changes nothing.
function walker(glob, loose) {
    const tokens = [];
    for (const [t] of glob.matchAll(/\*\*\/|\*\*|\*|[^]/g)) {
        const last = tokens[tokens.length - 1];
        if (loose && t === "?" && last) {
            if (last.char !== undefined)
                last.optional = true;
        }
        else
            tokens.push(t[0] === "*" ? { star: t } : { char: fold(t) });
    }
    return (path) => {
        const text = Array.from({ length: path.length }, (_, i) => fold(path[i]));
        let now = new Uint8Array(text.length + 1);
        now[0] = 1;
        for (const { char, optional, star } of tokens) {
            const next = new Uint8Array(text.length + 1);
            let live = 0;
            let segment = false; // "**/": a start sits before this point in the current segment
            let done = false; // "**/": whole segments end just before this point
            for (let i = 0; i <= text.length; i++) {
                if (star === "**/") {
                    next[i] = now[i] || done;
                    done = text[i] === "/" && segment;
                    segment = text[i] !== "/" && (segment || next[i] === 1);
                }
                else if (star)
                    next[i] = now[i] || (i > 0 && next[i - 1] && (star === "*" ? text[i - 1] !== "/" : !/[\n\r\u2028\u2029]/.test(text[i - 1])));
                else
                    next[i] = (optional && now[i]) || (i > 0 && now[i - 1] && text[i - 1] === char);
                live |= next[i];
            }
            if (!live)
                return false;
            now = next;
        }
        return now[text.length] === 1;
    };
}

// walk: false for the built-in globs, which are fixed and safe as one expression.
function compile(all, walk = true) {
    const walked = all.filter((g) => walk && isSlow(g, /\*+/g));
    const slow = walked.map((g) => walker(g, false));
    const globs = all.filter((g) => !walked.includes(g));
    const deep = globs.filter((g) => g.startsWith("**/")).map((g) => globSource(g.slice(3)));
    const other = globs.filter((g) => !g.startsWith("**/")).map((g) => globSource(g));
    // "?" is literal here. permissions.js leaves it to the regex engine, so that reading is added too
    // where it compiles: the trace is never less strict than the watcher.
    for (const glob of all.filter((g) => g.includes("?"))) {
        const loose = `(?:${globSource(glob, /\*\*\/|\*\*|\*|[.+^${}()|[\]\\]/g)})`;
        try {
            new RegExp(loose);
            if (walk && isSlow(glob, /\*+|\?/g))
                slow.push(walker(glob, true));
            else
                other.push(loose);
        }
        catch {
            // not a pattern on its own: the literal reading stands
        }
    }
    if (deep.length)
        other.push(`(?:[^/]+/)*(?:${deep.join("|")})`);
    const regex = other.length ? new RegExp(`^(?:${other.join("|")})$`, "i") : null;
    if (slow.length === 0)
        return regex;
    return { test: (path) => (regex !== null && regex.test(path)) || slow.some((match) => match(path)) };
}
const BUILTIN = compile(DENY_ALWAYS, false);

const MAX_PATH = 1024;
const UNTIDY = /\/(?:\.{1,2}(?:\/|$)|\/|$)/;
const SAMPLES = [".env", ".env.local", ".npmrc", ".netrc", ".pgpass", "prod.env", "server.pem", "server.key", "id_rsa", "id_ed25519", "credentials", "secrets"];
const DATA_SAMPLES = ["secrets.yml", "secrets.yaml", "secrets.json", "credentials.json"];

// One compiled deny check per privacy object, shared by isDenied and the scanners.
const cache = new WeakMap();

function compiled(privacy) {
    let entry = cache.get(privacy);
    if (!entry) {
        const user = compile(privacy.denyGlobs ?? []);
        const root = path.posix.resolve("/", privacy.claudeRoot);
        const hit = (rel) => (BUILTIN_HINT.test(rel) && BUILTIN.test(rel)) || (user !== null && user.test(rel));
        const relative = (abs) => abs.startsWith(root + "/") ? abs.slice(root.length + 1) : abs.slice(1);
        cache.set(privacy, entry = { root, hit, relative });
    }
    return entry;
}

// The one reading of a path: forward slashes, no drive letter, absolute. ".." inside a name stays as it is.
const slashes = (file) => file.replace(/\\/g, "/").replace(/^[A-Za-z]:/, "");

function absolute(file, base) {
    const piece = slashes(file);
    const abs = piece.startsWith("/") ? piece : `${base}/${piece}`;
    // resolve only what needs it: it is the slow part on large output
    return abs[0] !== "/" || UNTIDY.test(abs) ? path.posix.resolve("/", abs) : abs;
}

// Is this one path denied? Fails closed on the roots and on anything unreadable, and folds case everywhere.
function isDenied(file, privacy) {
    try {
        const { root, hit, relative } = compiled(privacy);
        const abs = absolute(file, "/");
        return abs === "/" || abs === root || hit(relative(abs));
    }
    catch {
        return true;
    }
}

// matcher(candidate, base) -> boolean. Unlike isDenied, the root folders themselves are not denied.
function matcher(privacy) {
    const { root, hit, relative } = compiled(privacy);
    const memo = new Map(); // only long tokens are costly enough to remember
    const test = (file, base) => {
        // shortcut: only the tail of an over-long token is checked (NAME_MAX is 255), raise if real paths are longer
        const piece = file.length > MAX_PATH ? file.slice(-MAX_PATH) : file;
        const abs = absolute(piece, base);
        return abs !== "/" && abs !== root && hit(relative(abs));
    };
    return (file, base) => {
        if (file.length <= 200)
            return test(file, base);
        const key = base + "\0" + file;
        let known = memo.get(key);
        if (known === undefined)
            memo.set(key, known = test(file, base));
        return known;
    };
}

const isGlobText = (s) => /[*?[]|\{[^{}]{0,200},/.test(s);
const BRACE = /\{([^{}]{0,200},[^{}]{0,200})\}/;
const MAX_EXPANSIONS = 64;

// {a,b} the way the shell expands it; null when there are too many results.
function expand(word) {
    const list = [word];
    for (let i = 0; i < list.length;) {
        const m = BRACE.exec(list[i]);
        if (!m) {
            i += 1;
            continue;
        }
        const [head, tail] = [list[i].slice(0, m.index), list[i].slice(m.index + m[0].length)];
        list.splice(i, 1, ...m[1].split(",").map((part) => head + part + tail));
        if (list.length > MAX_EXPANSIONS)
            return null;
    }
    return list;
}

// One path segment of a glob. A leading wildcard does not match a dot file in a shell.
function segment(glob) {
    const source = glob.replace(/\*+|\?|\[[^\]]*\]|[.+^${}()|[\]\\]/g, (t) => t[0] === "*" ? ".*" : t === "?" || t.length > 1 ? "." : "\\" + t);
    const re = new RegExp(`^${source}$`, "i");
    const wild = /^[*?]/.test(glob);
    return (name) => !(wild && name.startsWith(".")) && re.test(name);
}

// Denied files whose folder is harmless on its own, so "folder/*" has to be tried against them.
const PATH_SAMPLES = [".docker/config.json", ".config/gh/hosts.yml", "proc/self/environ"].map((p) => p.split("/"));

function oneGlobDenies(piece, base, denied) {
    // as written first: "?" and "[id]" are also ordinary characters in a file name
    if (denied(piece, base))
        return true;
    if (!isGlobText(piece))
        return false;
    const bare = piece.replace(/[*?]|\[[^\]]*\]?/g, "");
    if (bare !== "" && bare !== "." && !bare.endsWith("/") && denied(bare, base))
        return true;
    const parts = piece.split("/");
    const name = parts[parts.length - 1];
    if (name.length > 100)
        return false;
    // anything inside a denied folder: ~/.ssh/*, secrets/*.json
    const folder = parts.slice(0, -1).join("/").replace(/^(?:\*\*\/)+/, "");
    if (folder !== "" && !isGlobText(folder) && isGlobText(name) && denied(folder + "/x", base))
        return true;
    // at least one segment must be spelled out, so "*/*/*" stays allowed
    if (PATH_SAMPLES.some((sample) => parts.length >= sample.length
        && parts.slice(-sample.length).every((part, i) => part.length <= 100 && segment(part)(sample[i]))
        && parts.slice(-sample.length).some((part, i) => part === sample[i])))
        return true;
    // two literal letters or digits (one after a dot), or "*" and "foo.*" would deny everything
    if (name.replace(/\[[^\]]*\]?/g, "").replace(/[^A-Za-z0-9]/g, "").length < (name.startsWith(".") ? 1 : 2))
        return false;
    const matches = segment(name);
    // data-file samples only for a literal start, or "*.json" would be denied
    return SAMPLES.some(matches) || (!/^[*?]/.test(name) && DATA_SAMPLES.some(matches));
}

// Could this shell or tool glob expand to a denied file?
function globDenies(piece, base, denied) {
    const words = expand(piece);
    return words === null || words.some((word) => oneGlobDenies(word, base, denied));
}

const MAX_PIECES = 50000;
const MAX_BASES = 8;
const PATH_KEYS = /^(?:.*paths?|glob|file|file_?names?|args|argv|arguments|target_?file|uri|paths|files|dir|directory|folder|cwd)$/;
// Shell text, whatever the tool is called.
const COMMAND_KEYS = /^(?:command|commands|cmd|code|script|shell_command|cmdline|command_?line)$/;
// Code, not a file: without this every grep for process.env would be withheld.
const ENV_OBJECT = /^(?:!|\+|\.\.\.)*(?:(?:process|import\.meta|Deno)\.env(?:\??\.\w+)*|os\.environ)(?:\[\w*\]?)?[?!]?$/;
// os.environ was withheld as file names before, so reading them as files still is.
const ENV_FILE_READ = /(?:^|[\s;|&(])(?:cat|head|tail|less|more|source|cp|scp)[ \t]+(?:(?:-\S+|\d+)[ \t]+){0,4}["']?os\.environ/;

// After -C, a short number is a line count (grep, rg, diff); anything else is a folder.
const LINE_COUNT = /^\d{1,3}$/;

// Adds the folders that cd, pushd and -C name. False when there are more than are followed.
function addFolders(bases, words, cwd) {
    let at = cwd;
    for (let i = 0; i + 1 < words.length; i++) {
        if (!(words[i] === "cd" || words[i] === "pushd" || (words[i] === "-C" && !LINE_COUNT.test(words[i + 1]))) || /[$*?[\\]/.test(words[i + 1]))
            continue;
        at = path.posix.resolve("/", at, words[i + 1]);
        if (bases.includes(at))
            continue;
        if (bases.length === MAX_BASES)
            return false;
        bases.push(at);
    }
    return true;
}

// Words as the shell joins them, quotes and backslashes taken out. A quoted command (bash -c) is read once more.
const SHELL_WORD = /(?:"[^"\\]*(?:\\[^][^"\\]*)*"|'[^']*'|\\[^]|[^\s"'\\;|&<>()`])+/g;
const QUOTING = /"([^"\\]*(?:\\[^][^"\\]*)*)"|'([^']*)'|\\([^])/g;

function shellWords(command) {
    const unquote = (word) => word.replace(QUOTING, (_, double, single, escaped) =>
        single ?? escaped ?? double.replace(/\\(["\\$`])/g, "$1"));
    const read = (text) => (text.match(SHELL_WORD) ?? []).map(unquote);
    const words = read(command);
    return [...words, ...words.filter((w) => /["'\\]/.test(w)).flatMap(read)];
}

function deniedCommand(command, cwd, denied) {
    const split = (t) => t.split(/[\s"'`=:;|&<>(),{}]+/).filter(Boolean);
    const words = split(command);
    const whole = shellWords(command);
    const bases = [cwd];
    // once over the split words and once over the whole ones, so cd "my folder" is followed too
    for (const list of [words, whole]) {
        if (!addFolders(bases, list, cwd))
            return true; // more folders than are followed: fail closed
    }
    // Only the words the split above cannot give: those with a space, also after "name=" or "rev:".
    // Whatever stands between two quotes, however they nest: "$(cat "a b")".
    const between = command.replace(/\\+(?=["'`])/g, "").split(/["'`]/).slice(1, -1).filter((w) => w.trim() === w);
    const spaced = [...new Set([...whole, ...between])].filter((w) => /\s/.test(w))
        .flatMap((w) => [w, ...w.split(/[=:]/).slice(1)]).map((w) => w.replace(/^@/, ""));
    // Also with the quotes taken out: the shell joins .e"n"v into one name.
    const braced = command.split(/[\s"'`=:;|&<>()]+/).filter((w) => w.length <= 500 && BRACE.test(w));
    const pieces = new Set([...words, ...split(command.replace(/["']/g, "")), ...braced]);
    if (pieces.size + spaced.length > MAX_PIECES)
        return true; // too much to inspect: fail closed
    // bound the work: every piece is joined to every folder
    if ((pieces.size + spaced.length) * bases.reduce((n, b) => n + b.length, 0) > 2e7)
        return true;
    // quoted words are one name each: no brace expansion, the shell does none there
    if (spaced.some((word) => bases.some((base) => oneGlobDenies(word, base, denied))))
        return true;
    const readsEnvFile = ENV_FILE_READ.test(command);
    for (let piece of pieces) {
        piece = piece.replace(/^@/, "").replace(/\\/g, "");
        if (piece === "" || (ENV_OBJECT.test(piece) && !(readsEnvFile && piece.includes("os."))))
            continue;
        for (const base of bases) {
            if (globDenies(piece, base, denied))
                return true;
        }
    }
    return false;
}

function deniedPath(value, cwd, denied) {
    let file = slashes(value.trim());
    if (/^file:\/\//i.test(file))
        file = slashes(decodeURIComponent(file.slice(7)));
    return globDenies(file, cwd, denied);
}

// The value of a command-like key: text or an argv list. Any other shape cannot be checked.
function deniedRun(value, cwd, denied) {
    if (value === undefined || value === null)
        return false;
    if (Array.isArray(value)) {
        const argv = value.filter((v) => typeof v === "string"); // objects are walked
        // an argument with a space is one name, which the joined text would cut apart
        return argv.some((v) => /\s/.test(v) && oneGlobDenies(slashes(v), cwd, denied)) || deniedCommand(argv.join(" "), cwd, denied)
            || deniedCommand(argv.map((v) => /\s/.test(v) ? `'${v.replace(/'/g, "'\\''")}'` : v).join(" "), cwd, denied);
    }
    return typeof value !== "string" || deniedCommand(value, cwd, denied);
}

function deniedInput(name, input, cwd, denied) {
    let nodes = 0;
    const walk = (v, isPath, depth) => {
        if ((nodes += 1) > MAX_PIECES || depth > MAX_DEPTH)
            return true; // cannot inspect everything: fail closed
        if (typeof v === "string")
            return isPath && deniedPath(v, cwd, denied);
        if (v === null || typeof v !== "object")
            return false;
        return Object.entries(v).some(([k, child]) => {
            const key = k.toLowerCase();
            // the text these two built-in tools hand on is prose, not a path
            if (depth === 0 && key === "args" && typeof child === "string" && (name === "Skill" || name === "Workflow"))
                return false;
            return (COMMAND_KEYS.test(key) && deniedRun(child, cwd, denied))
                || walk(child, (isPath && Array.isArray(v)) || PATH_KEYS.test(key) || (name === "Glob" && key === "pattern"), depth + 1);
        });
    };
    return walk(input, false, 0);
}

// True when a tool call names a denied file. Any failure counts as denied.
function deniedInCall(name, input, cwd, privacy) {
    try {
        // a string or number where the tool takes an object: nothing can be checked
        if (input !== undefined && input !== null && typeof input !== "object")
            return true;
        return deniedInput(name, input, typeof cwd === "string" && cwd ? cwd : "/", matcher(privacy));
    }
    catch {
        return true;
    }
}

const CONTENT_LINE = /^\d{1,9}[:-]/;

// Paths that this line attributes content to.
function contentSources(line, next) {
    const found = [];
    const json = /^\{"type":"(?:match|context)","data":\{"path":\{"text":("(?:[^"\\]|\\.){0,2000}")/.exec(line);
    if (json)
        return [JSON.parse(json[1])];
    const header = /^(?:---|\+\+\+|rename (?:from|to)|diff(?= -)) (.*)$/.exec(line);
    if (header) {
        const words = line.startsWith("diff ") ? header[1].split(" ").filter((w) => !w.startsWith("-")) : [header[1].split("\t")[0]];
        for (const word of words)
            found.push(word.replace(/^"|"$/g, "").replace(/^[ab]\//, ""));
        return found.filter((p) => p !== "/dev/null");
    }
    const banner = /^==> (.*) <==$/.exec(line);
    if (banner)
        return [banner[1]];
    // grep "path:text" and "path:12:text"; a lone "dir:" heading has no content
    const colon = line.indexOf(":");
    if (colon > 0 && colon < line.length - 1)
        found.push(line.slice(0, colon));
    // git grep REV prints "HEAD:path:text"
    const second = colon > 0 ? line.indexOf(":", colon + 1) : -1;
    if (second > colon + 1 && line[colon + 1] !== " ")
        found.push(line.slice(colon + 1, second));
    // grep context "path-12-text"
    const context = /-\d{1,9}-/g;
    for (let i = 0, m; i < 4 && (m = context.exec(line)); i++)
        found.push(line.slice(0, m.index));
    // ripgrep heading: the path alone, then numbered lines
    if (CONTENT_LINE.test(next))
        found.push(line);
    // a sentence that merely mentions a file is not a path
    return found.filter((p) => p !== "");
}

// "path:12:text" or "path-12-text": a line number right after the path means search output.
const LINE_NUMBERED = /^[:-]\d{1,9}[:-]/;
// A sentence that merely mentions a file is not a path: with a space and no "/", no single word may be denied.
const isPathLike = (p, base, denied) => p.includes("/") || !p.includes(" ")
    || (denied(p, base) && !p.split(" ").some((word) => word !== "" && denied(word, base)));

// True when output holds lines from a denied file. A bare listing of its name is not a leak.
function deniedInOutput(text, cwd, privacy) {
    try {
        const denied = matcher(privacy);
        const base = typeof cwd === "string" && cwd ? cwd : "/";
        const lines = String(text).split("\n");
        for (let i = 0; i < lines.length; i++) {
            // shortcut: paths are looked for in the first 4096 characters of a line
            if (lines[i] === "")
                continue;
            const line = lines[i].slice(0, 4096).replace(/\r$/, "").replace(/\x1b\[[\d;]{0,20}[A-Za-z]/g, "");
            if (contentSources(line, lines[i + 1] ?? "").some((p) => (LINE_NUMBERED.test(line.slice(line.indexOf(p) + p.length)) || isPathLike(p, base, denied)) && denied(p, base)))
                return true;
        }
        return false;
    }
    catch {
        return true;
    }
}

module.exports = { WITHHELD, scrubStrict, hasTokenShape, scrubValueStrict, isDenied, deniedInCall, deniedInOutput };
