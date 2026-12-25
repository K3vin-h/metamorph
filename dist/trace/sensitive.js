"use strict";
// Trace-only hardening: stricter redaction and denied-path detection for text shown on the trace page.
// Best effort, not a guarantee. Every rule is bounded so hostile input stays close to linear.
// Known limits, left on purpose: secrets in prose ("the password is X") and unquoted values that read as code
// (password = abc.def, token: newToken, password: $NAME).
const path = require("path");
const { LOGIN_GLOBS, LOGIN_HINT, LOGIN_SAMPLES, printsLogins, loginPointers, holdsLogins } = require("./loginFiles.js");
const { scrubSecrets, scrubTokenShapes } = require("../security.js");
const { isSensitiveName, looksKey } = require("./secretNames.js");
const { MARK, CUT, NARROW, WIDE, at, isHarmless, readValue, sweep, literalAt, ASSIGN, findAssignment, FLAG, findFlag,
    USER, findUser, SCHEME, findUrl } = require("./secretValues.js");
const { sweepLabels } = require("./secretLabels.js");
const { remember } = require("./secretKept.js");
const { sweepCalls } = require("./secretCalls.js");
const { sweepLayout, sweepContinued } = require("./secretLayout.js");
const { passwordShaped } = require("./secretLabels.js");
const { sweepShapes, findBuilt } = require("./secretShapes4.js");
const { sweepWindow, mayName } = require("./secretWindow.js");
const { sweepForms, maskShape, namesSecret, NAME_KEY, VALUE_KEY } = require("./secretForms.js");

// What a caller gets instead of the raw text when scrubbing itself fails.
const WITHHELD = "[withheld: could not be redacted]";
// ---------------------------------------------------------------- redaction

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

const MYSQL = /(?<![A-Za-z0-9_-])(?:mysql(?:dump|admin)?|mariadb(?:-dump)?)(?![A-Za-z0-9_-])/g;
const ATTACHED = /[ \t]-p(?=[^\s])/g;
const SSHPASS = /(?<![A-Za-z0-9_-])sshpass[ \t]+(?:-[A-Za-oq-z]+[ \t]+){0,4}-p[ \t]{0,8}/g;

const REGISTRY = /(?<![A-Za-z0-9_-])(?:docker|podman|helm)(?:[ \t]+[^\s;&|]{1,100}){0,6}?[ \t]+login(?![A-Za-z0-9_-])/g;
const PASSWORD_FLAG = /[ \t](?:-p(?:=|[ \t]{0,8})|--password(?:=|[ \t]{1,8}))(?=[^\s-])/;
// .netrc: "login u password X", and "password X" on a line of its own under a machine
const NETRC_LOGIN = /(?<![A-Za-z0-9_-])login[ \t]{1,8}[^\s"']{1,200}\s{1,40}password[ \t]{1,8}(?=[^\s"']{1,500}[ \t]{0,40}(?:\r?\n|$|["'`]|account[ \t]|machine[ \t]))/g;
const NETRC_LINE = /(?<=(?:^|\n)[ \t]{0,40}(?:\d{1,9}(?:\t|\u2192))?[ \t]{0,40})password[ \t]{1,8}(?=[^\s=:]{1,500}[ \t]{0,40}(?:\r?\n|$))/g;
const NETRC_MACHINE = /(?:^|\n)[ \t]{0,40}(?:\d{1,9}(?:\t|\u2192))?[ \t]{0,40}machine[ \t]+[^\s]/;

// docker login -p VALUE, on the same line as the command
function sweepRegistry(text) {
    let from = 0; // never look at the same stretch twice
    return sweep(text, REGISTRY, (m) => {
        const start = Math.max(m.index + m[0].length, from);
        const window = text.slice(start, start + 500).split(CUT, 1)[0];
        const flag = PASSWORD_FLAG.exec(window);
        from = start + (flag ? flag.index : window.length);
        return flag ? literalAt(text, start + flag.index + flag[0].length) : null;
    });
}

// mysql -pVALUE: the flag must be attached, and on the same line as the program name
function sweepMysql(text) {
    let from = 0; // never look at the same stretch twice
    return sweep(text, MYSQL, (m) => {
        const start = Math.max(m.index + m[0].length, from);
        const window = text.slice(start, start + 500).split(CUT, 1)[0];
        ATTACHED.lastIndex = 0;
        const flag = ATTACHED.exec(window);
        from = start + (flag ? flag.index : window.length);
        return flag ? literalAt(text, start + flag.index + flag[0].length) : null;
    });
}

const ECHO = /(?<![A-Za-z0-9_-])(?:echo|printf)[ \t]+(?:-[neE]{1,3}[ \t]+|(["']?)%s(?:\\n)?\1[ \t]+)?/g;

const TO_STDIN = /^[^\n|]{0,500}\|[^\n]{0,500}?(?:(?<![\w-])(?:--password-stdin|--passphrase-fd[ =]0|--with-token|--token-stdin|--secret-stdin|--pass-stdin|--passwd-on-stdin|-pass(?:in|out)?[ \t]{1,8}stdin|htpasswd[ \t]{1,8}-[A-Za-z0-9]{0,6}i|ConvertTo-SecureString)(?![\w-])|(?<=\|[ \t]{0,8}(?:sudo(?:[ \t]{1,8}-\w{1,10}){0,4}[ \t]{1,8})?)(?:chpasswd|chgpasswd|kinit|passwd|smbpasswd)(?![\w.\/-])|(?<![\w-])sudo(?:[ \t]{1,8}-\w{1,10}){0,4}[ \t]{1,8}-S(?![\w-]))/;

// "X" | ConvertTo-SecureString
const PIPED_STRING = /(["'])([^"'\n]{1,500})\1(?=[ \t]{0,8}\|[ \t]{0,8}ConvertTo-SecureString)/dg;
// echo VALUE | ... --password-stdin
function findEcho(m, text) {
    const span = literalAt(text, m.index + m[0].length);
    const after = span && TO_STDIN.exec(text.slice(span[1], span[1] + 500));
    if (!after)
        return null;
    // chpasswd reads "user:password": the user stays
    const colon = /chg?passwd$/.test(after[0]) ? text.slice(...span).indexOf(":") : -1;
    return [span[0] + colon + 1, span[1]];
}

// {"name": "password", "value": "X"}, the YAML form of it, and the reverse order
const PAIR_NAME = /(?<![A-Za-z0-9_-])(?:name|key)(?:\\{0,7}["'])?[ \t]{0,8}[:=][ \t]{0,8}(?:\\{0,7}["'])?([A-Za-z0-9_.-]{1,100})/gi;
const THEN_VALUE = /(?:\\{0,7}["'])?[ \t]{0,8},?\s{0,80}(?:#[^\n]{0,200}\n[ \t]{0,40}){0,3}(?:\d{1,9}(?:\t|\u2192)[ \t]{0,40})?(?:\\{0,7}["'])?(?:value|default|defaultValue)(?:\\{0,7}["'])?[ \t]{0,8}[:=][ \t]{0,8}/iy;
const VALUE_BEFORE = /(?<![A-Za-z0-9_-])value(?:\\{0,7}["'])?[ \t]{0,8}[:=][ \t]{0,8}((?:\\{0,7}["'])?)((?:\\[^\n"']|[^"'\\\n]){1,300}?)\1$/di;
const CLOSING_QUOTE = /(?:\\{0,7}["'])$/;

// The `value: X` that ends right before a name. Space and the comma between are cut by hand: as part of
// the pattern, long runs of space made it quadratic.
function valueBefore(window) {
    let head = window.replace(CLOSING_QUOTE, "").trimEnd();
    if (head.endsWith(","))
        head = head.slice(0, -1).trimEnd();
    return VALUE_BEFORE.exec(head);
}

function sweepPairs(text) {
    return sweep(text, PAIR_NAME, (m) => {
        if (!isSensitiveName(m[1]))
            return null;
        if (at(THEN_VALUE, text, m.index + m[0].length))
            return literalAt(text, THEN_VALUE.lastIndex, NARROW);
        const start = Math.max(0, m.index - 400);
        const before = valueBefore(text.slice(start, m.index));
        if (!before || isHarmless(before[2], "", { quoted: before[1] !== "", env: true }))
            return null;
        return [start + before.indices[2][0], start + before.indices[2][1]];
    });
}

// "password:" or "password: |" with the value on the more-indented lines below
const BLOCK_KEY = /^((?:[ \t]{0,40}\d{1,9}(?:\t|\u2192))?)([ \t]{0,80}(?:- )?)(["']?)([A-Za-z0-9_.-]{1,100})\3[ \t]{0,8}:[ \t]{0,8}([|>][+-]?\d?)?[ \t]{0,8}(?:#[^\n]{0,200})?\r?$/gm;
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
        // a comment between the name and its value is neither
        if (content !== "" && (indicator || !content.startsWith("#"))) {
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

const ELEMENT = /<([A-Za-z_][\w.:-]{0,80})(?:[ \t][^<>\n]{0,200})?>(?:<!\[CDATA\[)?([^<>\n]{1,2000}?)(?=(?:\]\]>)?<\/\1>)/dg;
const findElement = (m) => isSensitiveName(m[1]) && !isHarmless(m[2], "", { quoted: true }) ? m.indices[2] : null;

// | password | X | : only a single word counts, so descriptions survive
const CELL = /\|([^|\n]{1,140})\|[ \t]{0,40}(?=([^|\s]{1,500})[ \t]{0,200}(?:\||\r?$))/gm;

function findCell(m) {
    const name = m[1].trim().replace(/[*`]/g, "");
    if (name.length > 60 || !/^[\p{L}\p{M}\p{N}_. '’-]+$/u.test(name) || !isSensitiveName(name.replace(/ /g, "_")))
        return null;
    const value = m[2].replace(/^[*`"']+|[*`"']+$/g, "");
    if (/^(?::?-+:?|yes|no|n\/a|done|pending|ok|okay|passed|failed|todo|open|closed|blocked|skipped|fixed|ready|wip|in[ _-]progress|value|description|username|user|email|name|type|required|optional|default|notes?|status|field|host|port)$/i.test(value) || isSensitiveName(value) || isHarmless(value, name))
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

let inArray = false;

function redact(text) {
    let out = text.replace(/[\uE000\uE001]/g, "\uFFFD").replace(GLUE, `$&${SPLIT}`);
    out = sweep(out, BLOCK_KEY, findBlock);
    out = sweepPairs(out);
    out = sweep(out, SETTER, findSetter);
    out = sweep(out, ELEMENT, findElement);
    out = sweep(out, CELL, findCell);
    out = sweepMysql(out);
    out = sweepRegistry(out);
    out = sweepForms(out);
    // "login and password" is also plain English, so the text has to speak of a machine or of the file
    if (/(?<![A-Za-z0-9_-])machine[ \t]+[^\s]|netrc/.test(out))
        out = sweep(out, NETRC_LOGIN, (m, t) => literalAt(t, m.index + m[0].length));
    if (NETRC_MACHINE.test(out))
        out = sweep(out, NETRC_LINE, (m, t) => literalAt(t, m.index + m[0].length));
    out = sweep(out, SSHPASS, (m, t) => literalAt(t, m.index + m[0].length));
    if (out.includes("|"))
        out = sweep(out, ECHO, findEcho);
    if (out.includes("ConvertTo-SecureString"))
        out = sweep(out, PIPED_STRING, (m) => m.indices[2]);
    out = sweep(out, HEADER, findHeader);
    out = sweep(out, SCHEME, findUrl);
    // before the rules that read "name = value": they would take the opening bracket for the value
    if (out.includes("("))
        out = findBuilt(out);
    out = sweep(out, ASSIGN, findAssignment);
    out = sweep(out, FLAG, findFlag);
    out = sweep(out, USER, findUser);
    out = sweepLayout(out);
    out = sweepCalls(out);
    out = sweepLabels(out);
    // the arguments of an array are scrubbed once as one line; an array found in that line is left alone
    out = sweepShapes(out, inArray ? null : (line) => {
        inArray = true;
        try {
            return redact(line);
        }
        finally {
            inArray = false;
        }
    });
    out = sweepWindow(out);
    // Whole first: a split inside a longer token ("Bearer ops_eyJ...") would leave its tail readable.
    out = sweepContinued(out);
    return scrubTokens(out, scrubSecrets).replaceAll(MARK, "[REDACTED]");
}

function scrubTokens(text, scrub) {
    const whole = scrub(text);
    const split = whole.replace(JOINED, `$&${SPLIT}`);
    return (split === whole ? whole : scrub(split)).replaceAll(SPLIT, "");
}

// For text glued together from pieces of a name, where the word rules would read the glue as "keyword value".
const hasTokenShape = (text) => scrubTokens(text, scrubTokenShapes) !== text;

// Never returns the raw text on failure: the caller gets WITHHELD.
const scrubbed = remember(redact);
// A learn asks about tens of thousands of single words. A short one that names nothing has nothing to hide.
const BARE_WORD = /^(?=.{1,15}$)[a-z]+\d{0,6}$/;

function scrubStrict(text) {
    try {
        if (typeof text !== "string")
            return WITHHELD;
        return BARE_WORD.test(text) && !mayName(text) ? text : scrubbed(text);
    }
    catch {
        return WITHHELD;
    }
}

const MAX_DEPTH = 32;
const MAX_NODES = 50000;

const masked = (data) => data && typeof data === "object" ? Object.fromEntries(Object.keys(data).map((k) => [k, "[REDACTED]"])) : "[REDACTED]";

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
        const node = maskShape(v);
        const secretKind = !Array.isArray(node) && node.kind === "Secret";
        let out;
        if (Array.isArray(node)) {
            out = [];
            for (let i = 0; i < node.length && nodes <= MAX_NODES; i++)
                out.push(walk(node[i], depth + 1));
            if (out.length < node.length)
                out.push("[truncated]");
        }
        else {
            out = {};
            const paired = Object.keys(node).some((k) => NAME_KEY.test(k) && typeof node[k] === "string" && namesSecret(node[k]));
            for (const k of Object.keys(node)) {
                const full = nodes > MAX_NODES;
                const child = full ? "[truncated]" : node[k];
                const hidden = !full && (isSensitiveName(k) || (paired && VALUE_KEY.test(k)) || (/^login$/i.test(k) && typeof child === "string" && (passwordShaped(child) || Object.keys(node).some((other) => /pass|pwd/i.test(other)))) || (typeof child === "string" && looksKey(k, child))) && child !== "" && child !== null && typeof child !== "boolean" && child !== undefined;
                // defineProperty so a "__proto__" key stays an ordinary key
                Object.defineProperty(out, full ? "[truncated]" : scrubStrict(k), {
                    value: full ? child : hidden ? "[REDACTED]" : secretKind && (k === "data" || k === "stringData") ? masked(child) : walk(child, depth + 1),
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
    "**/.netrc", "**/.pgpass", "**/*.pem", "**/*.key",
    "**/id_rsa*", "**/id_ed25519*", "**/id_ecdsa*", "**/service-account*.json", "**/.config/gh/hosts.yml",
    "proc/*/environ", "**/.*_history", ...LOGIN_GLOBS,
]);
// Every built-in glob needs one of these in the path: a cheap test before the big regex.
const BUILTIN_HINT = /\.env|environ|credentials|(?<!(?:sealed|external)[-_.]|workflows\/[\w-]{1,40})secrets|\.ssh|\.aws|\.gnupg|netrc|pgpass|\.pem|\.key|id_(?:rsa|ed25519|ecdsa)|service-account|hosts\.yml|_history/i;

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
const SAMPLES = [".env", ".env.local", ".npmrc", ".netrc", ".pgpass", "prod.env", "server.pem", "server.key", "id_rsa", "id_ed25519", "credentials", "secrets",
    ...LOGIN_SAMPLES.names];
const DATA_SAMPLES = ["secrets.yml", "secrets.yaml", "secrets.json", "credentials.json", ...LOGIN_SAMPLES.data];

// One compiled deny check per privacy object, shared by isDenied and the scanners.
const cache = new WeakMap();

function compiled(privacy) {
    let entry = cache.get(privacy);
    if (!entry) {
        const user = compile(privacy.denyGlobs ?? []);
        const root = path.posix.resolve("/", privacy.claudeRoot);
        const hit = (rel) => ((BUILTIN_HINT.test(rel) || LOGIN_HINT.test(rel)) && BUILTIN.test(rel)) || (user !== null && user.test(rel));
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
const PATH_SAMPLES = [".docker/config.json", ".config/gh/hosts.yml", "proc/self/environ", ...LOGIN_SAMPLES.paths].map((p) => p.split("/"));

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

// Is the file that KUBECONFIG=, --userconfig or the like points to also named elsewhere in the command?
function namesPointed(files, words, bases) {
    if (files.length === 0)
        return false;
    const pointed = new Set(files.flatMap((file) => bases.map((base) => absolute(file, base))));
    return words.some((word) => bases.some((base) => pointed.has(absolute(word.replace(/^@/, ""), base))));
}

function deniedCommand(command, cwd, denied) {
    if (printsLogins(command))
        return true;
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
    const between = command.replace(/\\+(["'`]?)/g, (run, quote) => quote || run).split(/["'`]/).slice(1, -1).filter((w) => w.trim() === w);
    const spaced = [...new Set([...whole, ...between])].filter((w) => /\s/.test(w))
        .flatMap((w) => [w, ...w.split(/[=:]/).slice(1)]).map((w) => w.replace(/^@/, ""));
    // Also with the quotes taken out: the shell joins .e"n"v into one name.
    const braced = command.split(/[\s"'`=:;|&<>()]+/).filter((w) => w.length <= 500 && BRACE.test(w));
    const { files, rest } = loginPointers(command);
    const others = split(rest);
    const pieces = new Set([...words, ...split(command.replace(/["']/g, "")), ...braced, ...others]);
    if (pieces.size + spaced.length > MAX_PIECES)
        return true; // too much to inspect: fail closed
    // bound the work: every piece is joined to every folder
    if ((pieces.size + spaced.length) * bases.reduce((n, b) => n + b.length, 0) > 2e7)
        return true;
    if (namesPointed(files, others, bases))
        return true;
    // quoted words are one name each: no brace expansion, the shell does none there
    if (spaced.some((word) => bases.some((base) => oneGlobDenies(word, base, denied))))
        return true;
    const readsEnvFile = ENV_FILE_READ.test(command);
    for (let piece of pieces) {
        piece = piece.replace(/^@/, "").replace(/\\/g, "");
        // the variable, not a file of that name
        if (piece === "" || piece === "KUBECONFIG" || piece === "TALOSCONFIG" || (ENV_OBJECT.test(piece) && !(readsEnvFile && piece.includes("os."))))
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
            return holdsLogins(v) || (isPath && deniedPath(v, cwd, denied));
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
    // once more as JSON: a manifest can come as an object
    return walk(input, false, 0) || (input !== undefined && holdsLogins(JSON.stringify(input)));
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

// True when output holds lines from a denied file, or is a login file by its content. A bare listing of its name is not a leak.
function deniedInOutput(text, cwd, privacy) {
    try {
        if (holdsLogins(String(text)))
            return true;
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

module.exports = { WITHHELD, isSensitiveName, scrubStrict, hasTokenShape, scrubValueStrict, isDenied, deniedInCall, deniedInOutput };
