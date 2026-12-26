"use strict";
// Secrets on the line below their label, in a block, or stated in a sentence. Run by redact() in sensitive.js after
// every other rule. Known limits, left on purpose: prose is read only as "password is X" and "use X as the password", in
// English.
const { MARK, at, isHarmless, sweep, ESCAPED, QUOTED, PLACEHOLDER, REFERENCE, TYPE_WORD } = require("./secretValues.js");
const { isSensitiveName } = require("./secretNames.js");

const PEM_BLOCK = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY/; // scrubSecrets handles the block

// "\n", %20 or a colour code leaves a letter right before a word and hides its start
const GLUE = /(?:\\[nrtbf]|%[0-9A-Fa-f]{2}|\x1b\[[\d;]{0,20}[A-Za-z])(?=[A-Za-z])/g;
const SPLIT = "\uE001";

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
// an instruction. These words need more after them: alone on a line, each can be the password
const ADVICE = /^(?:never|always|avoid|rotate|change|store)[ \t]/i;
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
    if (!/[A-Za-z0-9]/.test(value) || PEM_BLOCK.test(value) || CODE_LINE.test(value) || /^(?:[<[{|]|#{1,6}[ \t])/.test(value))
        return null;
    if (!/[ \t]/.test(value)) {
        // under a label unsure is hidden: short numbers and "(x)" too
        const word = rest(value);
        const code = /:$/.test(word) || SENTENCE.test(word) || PLACEHOLDER.test(word) || REFERENCE.test(word) || TYPE_WORD.test(word);
        return code || word === "" ? null : value;
    }
    if (!phrase || SENTENCE.test(value) || ADVICE.test(value))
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
        return start === -1 || PEM_BLOCK.test(text.slice(start, end)) ? null : [start, end];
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
// further words of a stated password, each holding a digit
const MORE = /(?:[ \t]{1,4}(?=[^\s"'`<\\]{0,40}\d)[^\s"'`<\\]{1,200}){0,5}/y;
// the whole token: a quote, "<" or "\" ends it only where it closes a string, a tag or an escaped line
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

// an owner ("user's"), a variable, an algorithm or an encoding, and a whole dotted call or template
const NAMED = /^(?:[A-Za-z]+'s|[a-z]+(?:_[a-z]+)+|base(?:32|58|64)|(?:HS|RS|ES)(?:256|384|512)(?:-[a-z]+)?|[a-z_]\w*\.[\w.]+\(.*\)\S*|\(\{.*\}.*)$/i;
// "4096 bits" is a size
const UNIT = /[ \t]{1,4}(?:bits|bytes|characters|chars)(?![\w-])/y;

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
    if (value.length < 3 || talk(value) || NAMED.test(found[1].replace(/[.,;:]$/, "")) || (/^\d+$/.test(value) && at(UNIT, text, found.indices[1][1])) || found[1].replace(/[.,;:]$/, "").endsWith("()") || reference(value)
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

// the same across lines, when the matching closing tag is there
const ELEMENT_LINES = /<([A-Za-z_][\w.:-]{0,80})(?:[ \t][^<>\n]{0,200})?>([^<>]{1,2000})(?=<\/\1>)/dg;

function findElementLines(m) {
    const value = m[2].trim();
    if (!isSensitiveName(m[1]) || isHarmless(rest(value).trim(), "", { quoted: true }))
        return null;
    const start = m.indices[2][0] + m[2].indexOf(value);
    return [start, start + value.length];
}

// The text has been through scrubSecrets: "[REDACTED]" goes back to MARK, or it would read as a [section].
function sweepStated(text) {
    let out = text.replaceAll("[REDACTED]", MARK).replace(GLUE, `$&${SPLIT}`);
    out = sweepBelow(out);
    out = sweep(out, ELEMENT_LINES, findElementLines);
    out = sweep(out, STATED, findStated);
    out = sweep(out, USE_AS, findUsed);
    return out.replaceAll(SPLIT, "");
}

module.exports = { sweepStated };
