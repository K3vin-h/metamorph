"use strict";
// A label and what stands after it: "label: value" in any language, and a password stated in a sentence.
// Where it is unclear whether something is the secret, it is hidden. Every repeat here is bounded.
const { isSensitiveName } = require("./secretNames.js");
const { mayHold, mayStand, namesForeign, WRITTEN } = require("./secretWords.js");
const { MARK, sweep, readValue } = require("./secretValues.js");

// --- does a bare value read like a password? ---
const { passwordShaped: alone } = require("./passwordShape.js");

// Here the token is cut out of a line, so what is plainly something else goes first: a reference, "name=value",
// an escaped line break.
const CUT_OFF = /^[$<{([/~%-]|^[\w.-]{0,80}[:=]|\\[nrt]|\s/;
const passwordShaped = (token) => !CUT_OFF.test(token) && alone(token);

// what is never a literal: a reference, a placeholder, a type, a call, something hidden already
const NOTHING = /^(?:["'`*]{0,3}(?:$|\uE000)|\$[A-Za-z_{(]|<[^<>\n]{0,80}>|\*{3}|\.{3}|\[redacted\]|%[sdv{(]|\{\{?[\w.]{0,60}\}\}?|[A-Za-z_][\w.]{0,80}\(|(?:string|str|number|boolean|bool|null|nil|none|undefined|true|false|required|optional|yes|no)(?![\w-]))/i;
// the end of a value that is not quoted
const CLAUSE = /[^\n]{0,200}?(?=$|\r?\n|[ \t]{2}|[,;。，、；|]|[)\]}<](?![\w!@#$%^&*])|\.(?=[ \t\r\n]|$)|[ \t](?:#|\/\/))/uy;

// The value at i: a quoted string whole, or the clause. Returns a span, or null where there is nothing to hide.
function clauseAt(text, i) {
    const lead = /[ \t]{0,8}(?:\*\*)?[ \t]{0,4}/y;
    lead.lastIndex = i;
    const from = i + (lead.exec(text)?.[0].length ?? 0);
    if (NOTHING.test(text.slice(from, from + 90)))
        return null;
    if (/^(?:\\{0,7}["'`]|["“”「『«„])/.test(text.slice(from, from + 8))) {
        const pair = { "“": "”", "”": "”", "「": "」", "『": "』", "«": "»", "„": "“" }[text[from]];
        if (pair) {
            const end = text.indexOf(pair, from + 1);
            return end > from + 1 && end < from + 500 ? [from + 1, end] : [from + 1, from + 1 + text.slice(from + 1, from + 200).search(/$|\n/)];
        }
        const found = readValue(text, from, /[^\s"'`]+/y);
        return found && found.value !== "" && !NOTHING.test(found.value) ? [found.start, found.start + found.value.length] : null;
    }
    CLAUSE.lastIndex = from;
    const run = CLAUSE.exec(text)?.[0].replace(/[ \t*`.!?]+$/, "");
    return run ? [from, from + run.length] : null;
}

// --- label: value ---
// a message about a secret is no statement of one
const COMPLAINT = /(?<![a-z])(?:wrong|bad|missing|expired|unknown|unexpected|forgot|forgotten|reset|change|changed|error)(?![a-z])/i;
// labels whose values look random and are no secret
const DECLARED = /(?<![a-z])(?:const|let|var|final|static|public|private|export|return|readonly|val|def)(?![a-z])|\./i;
const REFERRED = /^(?:ask|see|check|use|contact|run|go|read|look|find|get|visit|try|please)(?![a-z])/i;
const PUBLIC = /(?<![a-z])(?:commit|sha\d*|hash|digest|checksum|integrity|id|uuid|guid|version|path|file|url|uri|build|ref|revision|etag|image|model|key ?id)(?![a-z])/i;
const SEPARATOR = /(?<![:=!<>+*/|&?-])(?:[:：＝]|=(?![=>]))(?![:=/\\])/g;
const CHECKSUM = /^(?:[0-9a-f]{32}|[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{96}|[0-9a-f]{128})$/i;
// A digest named by its kind is a checksum.
const DIGEST_NAME = /^(?:md5|sha1|sha256|sha384|sha512|sha3-256|sha3-512|blake2b|blake3)$/i;
const BEFORE = /(?:^|[\n,;{([|>•·]|["'](?=[ \t]{0,8}[^"'\n]{0,80}$))[ \t]{0,40}(?:(?:[-*+#]|\d{1,3}[.)])[ \t]{1,4})?["'*`]{0,3}([\p{L}\p{M}\p{N}_][\p{L}\p{M}\p{N}_ .'’-]{0,60}?)["'*`\\]{0,3}[ \t]{0,8}$/u;

// "PASS config loads: /srv/x/run.sh" reports a test; a "pass phrase" is a password
const RESULT = /^(?:PASS|FAIL|PASSED|FAILED|pass|fail|passed|failed)[ \t]+(?![Ww]ord|[Pp]hrase|[Cc]ode)/;

// hidden by an earlier rule: clauseAt would find nothing there
const IS_HIDDEN = /[ \t]{0,8}["'`*]{0,3}\uE000/y;

function findLabelled(m, text) {
    IS_HIDDEN.lastIndex = m.index + 1;
    if (IS_HIDDEN.test(text))
        return null;
    const near = text.slice(Math.max(0, m.index - 100), m.index);
    // a label never runs across a line break
    const written = BEFORE.exec(near.slice(Math.max(0, near.lastIndexOf("\n"))))?.[1];
    // behind a result word only a value shaped like a password is one
    const label = written?.replace(RESULT, "");
    if (!label)
        return null;
    const words = label.trim().split(/[ \t]+/);
    if (words.length > 5)
        return null;
    const from = m.index + 1;
    const foreign = namesForeign(label);
    if (foreign || (words.length > 1 && label === written.trim() && (/pass(?:word|code|phrase)|passwd|pwd/i.test(label) || isSensitiveName(words.slice(-3).join("_"))) && !COMPLAINT.test(label) && !DECLARED.test(label))) {
        const span = clauseAt(text, from);
        // English sentences about a password are left to the sentence rules
        return span && !PREDICATE.test(text.slice(span[0], span[0] + 40)) && !REFERRED.test(text.slice(span[0], span[0] + 10)) ? span : null;
    }
    if (PUBLIC.test(label) || /keys?$/i.test(label))
        return null;
    // "PreToolUse:mcp__db__query": a tool's name is no value
    if (text.startsWith("mcp", from))
        return null;
    const span = clauseAt(text, from);
    if (span && DIGEST_NAME.test(label) && CHECKSUM.test(text.slice(...span)))
        return null;
    // "release.zip: <64 hex>" is a checksum list: a file name is no label
    if (span && /\.[A-Za-z0-9]{1,5}$/.test(label) && !/pass|secret|token|key/i.test(label) && CHECKSUM.test(text.slice(...span)))
        return null;
    return span && passwordShaped(text.slice(...span)) ? span : null;
}

// --- sentences ---
// after "the password is": these open a remark about it; anything else is taken for the password
const PREDICATE = /^[a-z]{2,20}ed(?![\p{L}\p{N}_!@#$%^&*-])|^(?:abgelaufen|ungültig|gültig|falsch|richtig|erforderlich|leer|vergessen|geändert|zu|incorrect[ae]?|invalide|expiré|vide|trop|muy|errad[ao]|errónea|erróneo|caducad[ao]|vací[ao]|errat[ao]|scadut[ao]|expirad[ao]|nieprawidłow[eya]|błędne|wygasło|неверный|неверен|истек|пустой|слишком)(?![\p{L}\p{N}_!@#$%^&*-])|^(?:ready|fine|ok|done|gone|good|asked|sent)(?![\p{L}\p{N}_!@#$%^&*-])|^(?:it|its|this|that|these|those|there|here|the|a|an|not|no|yes|in|on|at|of|for|from|to|by|with|without|under|inside|over|per|as|if|when|whether|because|so|too|very|still|now|then|also|always|never|only|already|just|currently|usually|being|been|be|required|optional|needed|stored|saved|kept|held|managed|generated|created|issued|rotated|changed|updated|reset|set|unset|read|loaded|passed|sent|checked|verified|validated|compared|hashed|encrypted|signed|masked|redacted|hidden|shown|printed|logged|exposed|shared|used|provided|given|configured|defined|specified|derived|fetched|injected|mounted|returned|expected|missing|empty|blank|null|none|invalid|incorrect|expired|revoked|active|enabled|disabled|available|unavailable|unknown|wrong|case|something|anything|nothing|what|which|who|how|where|why|you|we|they|i|he|she|one|more|less|at least|none)(?![\p{L}\d'-])|^(?:it|that|there)'s|^(?:case-(?:in)?sensitive|auto-generated|one-time|short-lived|long-lived|read-only|write-only)(?![\p{L}-])|^\(|^(?:valid|invalid|correct|incorrect|wrong|right|safe|secure|insecure|weak|strong|long|short|different|same|new|old)(?=[ \t]{0,4}(?:[.,;:!?)\n]|$)|[ \t]{1,4}(?:and|but|or|for|in|on|to|so|now|if|enough)(?![\p{L}]))/iu;
// words that carry no secret where "X is the password" names it
const NOT_A_VALUE = /^(?:it|this|that|which|what|here|there|he|she|they|one|none|nothing|something|anything|who|where|how|why|what's|and|or|is|not|as|them|these|those|x|y)$/i;
const SECRET = "(?:password|passphrase|passwd|passcode|pass[ -]?word|pwd|login password)";
const SENTENCES = [
    // "X is the admin password"
    new RegExp(`(?<![\\w-])((?<=["'“])[^"'“”\\n]{3,100}(?=["'”])|[^\\s"'\`(),;:]{2,100})["'”]?[ \\t]{1,4}(?:is|was)[ \\t]{1,4}(?:the|our|my|their|your)[ \\t]{1,4}(?:[a-z-]{1,20}[ \\t]{1,4}){0,2}${SECRET}(?![\\w-])(?![ \\t]{1,4}(?:field|file|policy|manager|reset|hash|for the next))`, "dgi"),
    // "use X as the password", "use X for the login"
    new RegExp(`(?<![\\w-])(?:use|using|enter|type|try|with)[ \\t]{1,4}["'“]?((?<=["'“])[^"'“”\\n]{3,100}(?=["'”])|[^\\s"'\`(),;:]{2,100})["'”]?[ \\t]{1,4}(?:as|for)[ \\t]{1,4}(?:(?:the|your|my|a)[ \\t]{1,4})?(?:[a-z-]{1,20}[ \\t]{1,4}){0,2}(?:${SECRET}|login|log[ -]?in)(?![\\w-])`, "dgi"),
    // "admin / X", "user@host / X", "https://address / X"
    /(?<![\w/])(?:admin|administrator|root|user(?:name)?|login|sa|postgres|[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){0,4}|https?:\/\/[^\s"'/]{1,120}\/?)[ \t]{1,4}\/[ \t]{1,4}([^\s"'/]{4,100})/dgi,
    // "I set the password to X", "password was changed to X"
    new RegExp(`(?<![\\w-])${SECRET}[ \\t]{1,4}(?:(?:was|is|has been|got)[ \\t]{1,4})?(?:(?:set|changed|reset|updated)[ \\t]{1,4})?to[ \\t]{1,4}(?!(?:be|the|a|an|your|my|log|sign|use|enter|access|continue)(?![\\w-]))([^\\s"'\`(),;]{3,100}?)(?=[.!]?(?:[ \\t\\n,;]|$))`, "dgi"),
    // "login: bob, password X"
    /(?<![\w-])(?:login|user(?:name)?)[ \t]{0,4}[:=][ \t]{0,4}[^\s,;/|]{1,60}[ \t]{0,4}[,;/|][ \t]{0,4}(?:password|pass|pwd|pw)[ \t]{1,4}(?!(?:is|reset|policy|field)(?![\w-]))([^\s"'`(),;:=]{3,100})/dgi,
    // "pw X"
    /(?<![\w.$-])pw[ \t]{1,4}(?:is[ \t]{1,4})?(?!(?:is|the|for|of|and|to|in)(?![\w-]))([^\s"'`(){}:=,;|&<>-][^\s"'`,;]{3,100})(?![^\n]{0,0}\()/dgi,
];
const nameless = (m) => {
    const value = m[1].replace(/[.!?]+$/, "");
    return value === "" || value.includes(MARK) || NOT_A_VALUE.test(value) || PREDICATE.test(value) || NOTHING.test(value)
        ? null : [m.indices[1][0], m.indices[1][0] + value.length];
};
// a passphrase or password in quotes, or a label with no sign after it: passphrase "several words"
const QUOTED_AFTER = /(?<![\w-])(?:password|passphrase|passwd|passcode|pwd)[ \t]{1,4}(?:is[ \t]{1,4})?(?=["'“«][^"'”»\n]{4,200}["'”»])/gi;
// "密码是X", "das Passwort ist X", "пароль это X"
const ABROAD_SAID = new RegExp(`${WRITTEN}[ \\t]{0,4}(?:(?:ist|lautet|es|est|è|é|is|er|är|on|je|jest|to|это|—|–|-{1,2}|adalah|là|olarak|ni)(?![\\p{L}])[ \\t]{0,4}|是|为|為|叫|は|が|:|：|는|은|이|가)[ \\t]{0,4}`, "giu");
// a question about a password, its answer on the next line, or "question"="answer"
const ASKS = new RegExp(`(?:${SECRET}|pass ?phrase|PIN code)[^\\n?？"]{0,80}[?？]`, "giu");
const ASKS_ABROAD = new RegExp(`${WRITTEN}[^\\n?？"]{0,80}[?？]`, "giu");
const ANSWERED = /["']?[ \t]{0,4}(?:\\{0,7}["'])?[ \t]{0,4}(?:=|:)?[ \t]{0,4}(?:\\{0,7}["'])/y;

function findAnswer(m, text) {
    let i = m.index + m[0].length;
    ANSWERED.lastIndex = i;
    const paired = /^["'\\]{0,8}[ \t]{0,4}[=:]/.test(text.slice(i, i + 12)) ? ANSWERED.exec(text) : null;
    if (paired)
        return clauseAt(text, i + paired[0].length - 1);
    // the next line that is not empty, if it is short
    const next = /["']?[ \t]{0,40}\r?\n(?:[ \t]{0,40}\r?\n){0,2}[ \t]{0,40}(?:(?:>|-|A:|Answer:|User:)[ \t]{0,4})?(?=[^\s][^\n]{0,129}(?:\r?\n|$))/iy;
    next.lastIndex = i;
    const lead = next.exec(text);
    if (!lead || /[?？:]\s*$/.test(/[^\n]{0,80}/y.exec(text.slice(i + lead[0].length))?.[0] ?? ""))
        return null;
    i += lead[0].length;
    // one token, a few plain words, or a quoted string
    return /^(?:(?:[^\s]{1,60}|\p{L}{2,20}(?: \p{L}{2,20}){1,5})[ \t]{0,4}(?:\r?\n|$)|["'`])/u.test(text.slice(i, i + 130)) && !PREDICATE.test(text.slice(i, i + 40)) ? clauseAt(text, i) : null;
}

// "login" beside a password, or a login that reads like one
const LOGIN = /(?<![\w-])login(?:\\{0,7}["'])?[ \t]{0,4}[:=][ \t]{0,4}(?:\\{0,7}["'])?([^\s"',;{}()\\]{1,200})/dgi;
const findLogin = (m, text) => text[m.index - 1] === "." || /^[\w.@+-]{1,80}:[^/\s]/.test(m[1]) || passwordShaped(m[1]) || /pass|pwd/i.test(text.slice(Math.max(0, m.index - 200), m.index + 200)) ? m.indices[1] : null;

function sweepLabels(text) {
    let out = sweep(sweep(text, LOGIN, findLogin), SEPARATOR, findLabelled);
    const english = /pass|pwd|pin code/i.test(out);
    const abroad = mayHold(out) && mayStand(out);
    const asks = /[?？]/.test(out);
    // each sentence form needs its word or sign
    [english, english || /log[ -]?in/i.test(out), out.includes(" / "), english, english, /pw/i.test(out)].forEach((wanted, i) => {
        if (wanted)
            out = sweep(out, SENTENCES[i], nameless);
    });
    if (english)
        out = sweep(out, QUOTED_AFTER, (m, t) => clauseAt(t, m.index + m[0].length));
    if (abroad)
        // after a verb ("ist", "est") a predicate is a remark; after a sign it is the value
        out = sweep(out, ABROAD_SAID, (m, t) => /(?:ist|est|es|è|é|is|er|är|je|jest)[ \t]*$/i.test(m[0]) && PREDICATE.test(t.slice(m.index + m[0].length, m.index + m[0].length + 40))
            ? null : clauseAt(t, m.index + m[0].length));
    if (asks && english)
        out = sweep(out, ASKS, findAnswer);
    return asks && abroad ? sweep(out, ASKS_ABROAD, findAnswer) : out;
}

module.exports = { sweepLabels, passwordShaped, clauseAt, PREDICATE };
