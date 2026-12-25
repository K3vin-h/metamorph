"use strict";
// Around a password word: the same sentence, table row, the line under it or the list under its heading. There
// everything that is no ordinary part of a sentence is hidden. Unsure means hidden. Every repeat is bounded.
const { mayHold, WRITTEN } = require("./secretWords.js");
const { COMPOUND } = require("./secretCompounds.js");
const { MARK } = require("./secretValues.js");
const { hide } = require("./secretCalls.js");
const { stated, asked } = require("./secretStated.js");

// --- the password words, found once per text ---
const ENGLISH = "(?:pass[ -]?words?|pass[ -]?phrases?|pass[ -]?codes?|passwd|pwd|PIN(?![a-z])|pin (?:code|number)|puk|(?:access|security|recovery|backup|unlock|entry) codes?|pw(?![a-z]))";
// cheap first look: nothing below runs on a text without one of these
const HINT = /pass|pwd|(?<![a-z])(?:pin|puk|pw)(?![a-z])|(?:access|security|recovery|backup|unlock|entry) code/i;
const mayName = (text) => HINT.test(text) || mayHold(text) || COMPOUND.hint.test(text);
// a word of prose, not a part of a name in code: not glued to letters, "_", "." or a bracket
const word = (body) => `(?<![A-Za-z0-9_.$/\\\\-])(?:${body})(?![A-Za-z0-9_(\\[]|[.-][A-Za-z0-9_])`;
const PLAIN = new RegExp(word(ENGLISH), "gi");
const ABROAD = new RegExp(`${WRITTEN}`, "giu");
const PARTS = new RegExp(COMPOUND.source, "giu");

// --- what is an ordinary part of a sentence ---
const FUNCTION = new Set(("a an the this that these those it its is are was were be been being am do does did done has have had will would can could shall should may might must not no nor and or but if then else so than too very "
    + "i you he she we they me him her us them my your his our their of to in on at by for from with without about into onto over under after before between through during above below up down out off again once here there "
    + "when where why how what which who whom all any both each few more most other some such only own same as per via please thanks see use used using set sets get gets reset change changed new old yet still also just now "
    + "one two three four five six seven eight nine ten first last next").split(" "));
const PRODUCT = /^(?:GitHub|GitLab|OAuth2?|PostgreSQL|MySQL|MongoDB|JavaScript|TypeScript|NodeJS|OpenAI|OpenID|OpenSSL|OpenSSH|PowerShell|WebAuthn|WiFi|iPhone|iPad|macOS|iOS|YouTube|LinkedIn|DevOps|GraphQL|WordPress|BitLocker|FileVault|LastPass|1Password|KeePass|2FA|MFA|SHA-?\d+|UTF-?8|IPv[46]|OAuth|X\.509|HTTP\/\d(?:\.\d)?)$/;
// numbers and names that are no secrets: dates, times, versions, sizes, ports after a word, references
const HARMLESS_TOKEN = /^(?:\d{4}-\d\d(?:-\d\d(?:T[\d:.]+Z?)?)?|\d{1,2}:\d\d(?::\d\d)?|v?\d+(?:\.\d+){1,3}|\d{1,6}(?:px|ms|s|kb|mb|gb|x|%)|(?:19|20)\d\d|#\d{1,6}|[A-Z]{2,10}-\d{1,6}|\d+(?:st|nd|rd|th)|utf-?8|sha-?\d+|md5|base64|i18n|a11y|e2e|oauth2|s3|ec2|h264|x86_64|arm64|\d{1,3}(?:[.,]\d{3})+)$/i;
// a path, an address, a dotted or called name, a flag, an environment name: code, not a password
const CODE_LIKE = /[./\\()[\]{}<>$]|^-|^[A-Z][A-Z0-9_]{2,}$|^[a-z]+(?:_[a-z]+)+$|^[@#]/;

const plainWord = (t) => FUNCTION.has(t.toLowerCase());
const trim = (t, at) => {
    const lead = /^["'`(\[{<*_~]{0,4}/.exec(t)[0].length;
    const core = t.slice(lead).replace(/["'`)\]}>*_~.,;:!?]{1,8}$/, "");
    return [core, at + lead];
};

// a token no sentence needs: digits, a symbol inside, a capital inside
function odd(t) {
    // "12→text" is a numbered line of a shown file
    if (t.length < 3 || t.length > 100 || /^\d{1,9}\u2192/.test(t) || t.includes(MARK) || HARMLESS_TOKEN.test(t) || PRODUCT.test(t))
        return false;
    if (/^\d[\d -]*$/.test(t))
        return t.replace(/\D/g, "").length >= 4;
    if (/\(\)|\.[A-Za-z_]\w*\(|:\/\/|^[\w.+-]+@[\w-]+\.[a-z]{2,}$|^[~.]{0,2}\/|^[\w-]+(?:\/[\w.-]+)+$|^[\w-]+(?:\.[\w-]+)+(?:\(\))?$|\(\)$|^--?[a-z]|^\$|^[A-Z][A-Z0-9_]{2,}$/.test(t))
        return false;
    if (/\d/.test(t) && /\p{L}/u.test(t))
        return true;
    if (/[!@#$%^&*+=~|]/.test(t) && /[\p{L}\d]/u.test(t))
        return true;
    return /\p{Ll}\p{Lu}/u.test(t);
}

// quoted, backticked, bracketed or bold; group 1..5 the content
const MARKED = /"([^"\n]{2,80})"|(?<![A-Za-z])'([^'\n]{2,80})'(?![A-Za-z])|`([^`\n]{2,80})`|[“„«「]([^”“»」\n]{2,80})[”“»」]|\*\*([^*\n]{2,80})\*\*|[([{<]([^()[\]{}<>\n]{2,80})[)\]}>]/dg;
const PATH = /^(?:[~.]{0,2}\/|[\w-]+\/)[\w./-]*$|^[\w/-]+\.[A-Za-z]{1,5}(?::\d+)?$/;
const COMMAND = /^(?:npm|npx|git|yarn|pnpm|node|python3?|pip|docker|kubectl|make|cargo|go|ssh|bash|sh|gh|curl|psql|sudo) /;
const REFERENCE = /^(?:\d{1,3}|[A-Z]{1,5}|#\d+|ms|sec|min|kb|mb|gb)$/i;
// "the `users` table", "for user \"app\"": the noun says what the quoted thing is
const NOUN_AFTER = /^[^\w\n]{0,3}(?:table|column|command|script|file|field|page|button|option|variable|setting|toggle|form|view|endpoint|function|method|class|module|flag|role|directory|folder)s?(?![\w-])/i;
const NOUN_BEFORE = /(?<![\w-])(?:user|username|role|host|database|table|column|file|branch|command|option|flag|for key)[ \t]{1,3}[^\w\n]{0,3}$/i;
// "stays in `side-panel`": the name of a place, not what is typed there
const PLACED = /(?<!(?:fill|type|key|enter)(?:s|ed|ing)?[ \t])(?<![a-z])(?:in|inside|into|on|from)[ \t]{1,4}(?:the[ \t]{1,4})?$/i;
const NAME = /^[a-z]{1,20}(?:[-_.][a-z]{1,20}){1,5}$/;
const remark = (words) => words.length > 1 && words.some(plainWord);
const ordinary = (content, anchor) => remark(content.split(/\s+/)) || content.split(/\s+/).every((t) => plainWord(t) || HARMLESS_TOKEN.test(t) || REFERENCE.test(t)) || anchor.test(content)
    || PATH.test(content) || COMMAND.test(content) || CODE_LIKE.test(content) && !/\d{3}|[!@#%^&*=+]/.test(content);

// three or more words in a row that carry no grammar, or what stands alone between commas and dashes
const WORDS = /[\p{L}\p{N}'’-]+/gu;

// one quoted word: ordinary words are quoted all the time, so it has to stand near the password word
const PLAIN_WORD = /^\p{Lu}?\p{Ll}{1,30}$/u;
const apart = (sentence, from, start, end) => sentence.slice(Math.min(from, end), Math.max(from, start)).split(/\s+/).filter(Boolean).length;

// the spans to hide in one sentence that names a password at `from` (the end of the word)
function judge(sentence, at, from, spans, named = true, ends = [from]) {
    const push = (a, b) => spans.splice(spans.length, 0, [at + a, at + b]);
    const anchor = /pass[ -]?(?:word|phrase|code)|passwd|\bpwd\b|\bpin\b/i;
    for (const m of sentence.matchAll(MARKED)) {
        const i = m.findIndex((g, k) => k > 0 && g !== undefined);
        if (i > 0 && !(PLAIN_WORD.test(m[i]) && apart(sentence, from, m.index, m.index + m[0].length) > 4) && !ordinary(m[i], anchor) && !NOUN_AFTER.test(sentence.slice(m.index + m[0].length, m.index + m[0].length + 20))
            && !(NAME.test(m[i]) && PLACED.test(sentence.slice(Math.max(0, m.index - 20), m.index)))
            && !NOUN_BEFORE.test(sentence.slice(Math.max(0, m.index - 20), m.index + 1)))
            push(...m.indices[i]);
    }
    for (const m of sentence.matchAll(/\S{3,}/g)) {
        const [core, start] = trim(m[0], m.index);
        if (odd(core))
            push(start, start + core.length);
    }
    // an item under a heading that does not name a password itself is no statement of one
    if (!named)
        return;
    const rest = sentence.slice(from);
    for (const [a, b] of asked(sentence))
        push(a, b);
    for (const end of new Set(ends)) {
        const value = stated(sentence.slice(end));
        if (value)
            push(end + value[0], end + value[1]);
    }
    // ", tangerine," and "- tangerine -" behind the word
    for (const m of rest.matchAll(/(?<=[,—–]|[ \t]-)[ \t]{1,4}([^,—–.!?:;|]{2,40}?)[ \t]{0,4}(?=[,—–]|[ \t]-[ \t])/dg)) {
        const words = m[1].split(/[ \t]+/);
        if (words.length <= 3 && !words.some(plainWord) && !CODE_LIKE.test(m[1]))
            push(from + m.indices[1][0], from + m.indices[1][1]);
    }
    // behind "is", ":" or "=": a phrase of three words or more that no grammar holds together
    const cue = /(?<![a-z])(?:is|was)(?![a-z])|[:=→]|[ \t][-—–][ \t]/i.exec(rest);
    if (!cue || cue.index > 30)
        return;
    let run = [];
    const flush = () => {
        if (run.length >= 3)
            push(run[0][0], run.at(-1)[1]);
        run = [];
    };
    let end = from + cue.index + cue[0].length;
    for (const m of sentence.slice(end, end + 120).split(/[;(]/)[0].matchAll(WORDS)) {
        const start = end + m.index;
        const gap = sentence.slice(run.at(-1)?.[1] ?? start, start);
        if (plainWord(m[0]) || /[^ \t-]/.test(gap))
            flush();
        if (!plainWord(m[0]))
            run.splice(run.length, 0, [start, start + m[0].length]);
    }
    flush();
}

// a short line that is no sentence: a value on its own
// "Open settings", "Verify login works": a verb, then ordinary lower-case words or names of buttons
const STEP = /^(?:Open|Click|Choose|Enter|Check|Go|Select|Sign|Log|Type|Restart|Reset|Confirm|Save|Send|Wait|Verify|Copy|Paste|Run|Visit|Press|Tap|Follow|Create|Update|Delete|Add|Remove|Set|Change|Review|Test|Ask|Contact|Close|Start|Stop|Reload|Refresh|Submit|Request|Use|Keep|Read|Write|Install|Enable|Disable)(?:[ \t]{1,4}[A-Za-z]\p{Ll}{0,20}){1,3}[.!]?$/u;
const alone = (line) => {
    const words = line.trim().split(/[ \t]+/);
    return !STEP.test(line.trim()) && words.length <= 4 && !words.some(plainWord) && !/[.:?]$|[{}();=]|^(?:#|```|\||<|\/\/)/.test(line.trim());
};
const ITEM = /^([ \t]{0,20}(?:[-*+•]|\d{1,3}[.)])[ \t]{1,4}(?:\[[ x]\][ \t]{1,4})?)/;
const HEADING = /^[ \t]{0,8}(?:#{1,6}[ \t]|\*\*[^*\n]{1,60}\*\*:?[ \t]{0,4}$|__[^_\n]{1,60}__)|:[ \t*]{0,4}$/;
const CODE_LINE = /[;{}][ \t]{0,4}$|=>|==|&&|\|\||[ \t]--[a-z]|^[ \t]{0,40}(?:const|let|var|if|for|while|return|import|export|def|class|function|from|throw|raise)[ \t(]/;
// a field, a variable or markup that names the password: the value rules read those, not prose
const FIELD_LINE = /^[ \t]{0,40}(?:[-*][ \t]{1,4})?(?:["'[{]|<[\w/!?]|[\w.$[\]]{0,40}(?:pass|pwd)[\w.$[\]]{0,40}["']?[ \t]{0,4}(?::|=|<-))|\w\(["'\w)]|(?:pass|pwd)\w{0,20}=(?![ \t])|^[ \t]{0,40}(?:\$[ \t])?(?:echo|printf|grep|sed|awk|export|curl|sudo|run)[ \t]/i;
const SENTENCE_END = /[.!?。！？](?=[ \t]|$)/g;

// the lines under a heading: its list items, or the single line below it
function under(lines, i, spans, anchor) {
    let found = 0;
    for (let j = i + 1; j < lines.length && j <= i + 30; j++) {
        const { line, at } = lines[j];
        if (line.trim() === "" || /^[ \t|:-]{3,}$/.test(line))
            continue;
        const item = ITEM.exec(line);
        if (!item && found > 0)
            return;
        const skip = item ? item[1].length : line.length - line.trimStart().length;
        const body = line.slice(skip).trimEnd();
        // "name: value" or "name - value": the value side
        const pair = /^[\w .@/-]{1,30}?(?::|=|[ \t][-—–>]{1,2}[ \t]|\t)[ \t]{0,4}/.exec(body);
        const value = body.slice(pair?.[0].length ?? 0);
        if (value !== "" && alone(value) && !value.startsWith("**"))
            spans.splice(spans.length, 0, [at + skip + (pair?.[0].length ?? 0), at + skip + body.length]);
        else if (line.length <= 400)
            judge(line, at, skip, spans, placesIn(line, mayHold(line)).length > 0);
        found += 1;
        if (!item)
            return;
    }
}

// the columns of a table whose head names a password
function table(lines, i, heads, spans) {
    for (let j = i + 2; j < lines.length && j <= i + 60; j++) {
        const { line, at } = lines[j];
        if (!line.includes("|"))
            return;
        let column = 0;
        for (const cell of line.matchAll(/[^|]{0,200}/g)) {
            if (cell[0] === "")
                continue;
            const value = cell[0].trim();
            if (heads.has(column) && value !== "" && !/^(?:-+|yes|no|n\/a|none|empty|required|optional)$/i.test(value)) {
                const lead = cell[0].indexOf(value);
                spans.splice(spans.length, 0, [at + cell.index + lead, at + cell.index + lead + value.length]);
            }
            column += 1;
        }
    }
}

// a cell that says nothing about the value of the one beside it
const NO_VALUE = /^(?:string|str|number|boolean|bool|int|integer|text|varchar|hash|hashed|-+|—|yes|no|n\/a|none|empty|required|optional|done|open|ok|okay|pending|todo|set|unset|changed|reset|hidden|passed|failed|wip)$/i;
// a row that is not under a head naming a password: the cell beside one that ends in a password word
function beside(line, at, abroad, spans) {
    const cells = [...line.matchAll(/[^|]{1,200}/g)].filter((c) => c[0].trim() !== "");
    for (let k = 0; k + 1 < cells.length; k++) {
        const label = cells[k][0].trim();
        const value = cells[k + 1][0].trim();
        if (label.split(/\s+/).length > 4 || !placesIn(label, abroad).some((p) => p[1] === label.length) || NO_VALUE.test(value) || value.split(/\s+/).length > 4)
            continue;
        const lead = cells[k + 1][0].indexOf(value);
        spans.splice(spans.length, 0, [at + cells[k + 1].index + lead, at + cells[k + 1].index + lead + value.length]);
    }
}

// every place in the line where a password is named: [start, end]
// a tool's name alone, with or without its hook event; privacy.js hands "__" over as \uE002
const TOOL_NAME = /^(?:[A-Z][A-Za-z]{2,30}:)?mcp(?:__|\uE002)[\w\uE002-]{1,200}$/;

function placesIn(line, abroad) {
    const found = [];
    for (const [re, wanted] of [[PLAIN, HINT.test(line)], [ABROAD, abroad && mayHold(line)], [PARTS, COMPOUND.hint.test(line)]])
        if (wanted)
            for (const m of line.matchAll(re))
                found.splice(found.length, 0, [m.index, m.index + m[0].length]);
    return found;
}

function sweepWindow(text) {
    if (!mayName(text))
        return text;
    let at = 0;
    const lines = text.split("\n").map((line) => {
        const row = { line, at };
        at += line.length + 1;
        return row;
    });
    const spans = [];
    const abroad = mayHold(text);
    const anchor = /pass[ -]?(?:word|phrase|code)|passwd|pwd|(?<![a-z])pin(?![a-z])/i;
    for (let i = 0; i < lines.length; i++) {
        const { line, at: start } = lines[i];
        if (line.length > 2000 || !(HINT.test(line) || abroad && mayHold(line) || COMPOUND.hint.test(line)))
            continue;
        if (CODE_LINE.test(line) || FIELD_LINE.test(line) || TOOL_NAME.test(line))
            continue;
        const places = placesIn(line, abroad);
        if (places.length === 0)
            continue;
        const first = Math.min(...places.map((p) => p[0]));
        if (line.includes("|") && line.split("|").length > 2) {
            const next = lines[i + 1]?.line ?? "";
            const cells = line.split("|").filter((c) => c !== "");
            if (/^[ \t|:-]{3,}$/.test(next) && next.includes("-")) {
                const heads = new Set(cells.map((c, k) => placesIn(c, abroad).length > 0 ? k : -1).filter((k) => k >= 0));
                table(lines, i, heads, spans);
            }
            else {
                beside(line, start, abroad, spans);
                judge(line, start, first, spans);
            }
            continue;
        }
        // sentence by sentence
        let from = 0;
        const ends = [...line.matchAll(SENTENCE_END)].map((m) => m.index + 1);
        for (const end of ends.concat(line.length)) {
            const here = places.filter((p) => p[0] >= from && p[0] < end);
            if (here.length > 0)
                judge(line.slice(from, end), start + from, Math.min(...here.map((p) => p[1])) - from, spans, true, here.map((p) => p[1] - from));
            from = end;
        }
        // a heading, or a line that leads to what follows
        const heading = HEADING.test(line) || line.length <= 60 && alone(line.replace(/^[ \t#*]{0,8}/, "").replace(/[ \t*:]{1,6}$/, ""));
        if (heading && line.length <= 120)
            under(lines, i, spans, anchor);
    }
    return hide(text, merged(spans));
}

// overlapping spans become one
function merged(spans) {
    const out = [];
    for (const [a, b] of spans.sort((x, y) => x[0] - y[0])) {
        const last = out.at(-1);
        if (last && a <= last[1])
            last[1] = Math.max(last[1], b);
        else
            out.splice(out.length, 0, [a, b]);
    }
    return out;
}

module.exports = { sweepWindow, mayName, merged };
