"use strict";
const { posix } = require("path");

// Value-taking options of each reader: [short letters, long names].
const READERS = {
    cat: ["", []],
    head: ["nc", ["--lines", "--bytes"]],
    tail: ["ncs", ["--lines", "--bytes", "--sleep-interval", "--pid", "--max-unchanged-stats"]],
    sed: ["efl", ["--expression", "--file", "--line-length"]],
    less: ["bhjkoOpPtTxyz", []],
};
const RESERVED = new Set(["if", "then", "elif", "else", "while", "until", "do", "!", "{", "}", "time"]);
const OPERATOR = /&>>?|<<<|<<-|<<|>>|>&|<&|<>|>\||&&|\|\||;;|\|&|[;&|()<>\n]/y;
const PLAIN = /[^\s;&|()<>'"\\$`*?[\]{}]+/y;
// Words and operators read per command: each cd or file can cost a path join of up to 512 characters.
// Files named past this are not listed. Deny checks read the raw command, not this list.
const MAX_TOKENS = 10000;

// Index just past the quote that closes the one at i.
function skipQuote(text, i) {
    const quote = text[i];
    // In $'...' a backslash escapes too, so \' doesn't end it.
    const isEscaping = quote !== "'" || (text[i - 1] === "$" && text[i - 2] !== "\\" && text[i - 2] !== "$");
    for (let j = i + 1; j < text.length; j++) {
        if (text[j] === "\\" && isEscaping)
            j++;
        else if (text[j] === quote)
            return j + 1;
    }
    return text.length;
}

// Index just past the ")" that closes the "(" at i. Heredoc bodies inside are stepped over.
function skipGroup(text, i) {
    let depth = 0;
    const heredocs = [];
    for (let j = i; j < text.length; j++) {
        const c = text[j];
        if (c === "\\")
            j++;
        else if (c === "'" || c === '"' || c === "`")
            j = skipQuote(text, j) - 1;
        else if (c === "(")
            depth++;
        else if (c === ")" && --depth === 0)
            return j + 1;
        else if (c === "<" && text[j + 1] === "<" && text[j + 2] !== "<" && text[j - 1] !== "<") {
            const match = /<<(-?)[ \t]*\\?(['"]?)([A-Za-z_]\w*)\2/y;
            match.lastIndex = j;
            const found = match.exec(text);
            if (found) {
                heredocs.push({ strip: found[1] === "-", end: found[3] });
                j = match.lastIndex - 1;
            }
        }
        else if (c === "\n" && heredocs.length > 0)
            j = skipBodies(text, j + 1, heredocs) - 1;
    }
    return text.length;
}

// Index just past the heredoc bodies that start at i. Empties the queue.
function skipBodies(text, i, heredocs) {
    for (const { strip, end } of heredocs.splice(0)) {
        while (i < text.length) {
            const next = text.indexOf("\n", i);
            const stop = next === -1 ? text.length : next;
            const line = text.slice(i, stop);
            i = stop + 1;
            if ((strip ? line.replace(/^\t+/, "") : line) === end)
                break;
        }
    }
    return i;
}

// Words (quoted pieces joined) and operators. A word is dynamic when the shell would expand it.
function tokenize(text) {
    const out = [];
    const heredocs = [];
    let word = null;
    let i = 0;
    const add = (piece, dynamic = false, quoted = false) => {
        word ??= { word: "", dynamic: false, quoted: false };
        word.word += piece;
        word.dynamic ||= dynamic;
        word.quoted ||= quoted;
    };
    const end = () => {
        if (word)
            out.push(word);
        word = null;
    };
    while (i < text.length) {
        const c = text[i];
        const next = text[i + 1];
        OPERATOR.lastIndex = i;
        PLAIN.lastIndex = i;
        if (c === " " || c === "\t" || c === "\r") {
            end();
            i++;
        }
        else if (c === "#" && !word) {
            const eol = text.indexOf("\n", i);
            i = eol === -1 ? text.length : eol;
        }
        else if (c === "\\") {
            if (next !== "\n")
                add(next ?? "", false, true);
            i += 2;
        }
        else if (c === "'") {
            const stop = skipQuote(text, i);
            add(text.slice(i + 1, stop - 1), false, true);
            // An unclosed quote is not a command that can be trusted.
            if (stop - 1 === i || text[stop - 1] !== "'")
                add("", true);
            i = stop;
        }
        else if (c === '"') {
            let j = i + 1;
            add("", false, true);
            while (j < text.length && text[j] !== '"') {
                if (text[j] === "\\" && '$`"\\\n'.includes(text[j + 1])) {
                    add(text[j + 1] === "\n" ? "" : text[j + 1]);
                    j += 2;
                }
                else if (text[j] === "$" && text[j + 1] === "(") {
                    add("", true);
                    j = skipGroup(text, j + 1);
                }
                else if (text[j] === "`") {
                    add("", true);
                    j = skipQuote(text, j);
                }
                else {
                    add(text[j], text[j] === "$");
                    j++;
                }
            }
            if (j >= text.length)
                add("", true);
            i = j + 1;
        }
        else if (c === "$" && next === "(") {
            add("", true);
            i = skipGroup(text, i + 1);
        }
        else if (c === "`") {
            add("", true);
            i = skipQuote(text, i);
        }
        else if ((c === "<" || c === ">") && next === "(") {
            add("", true);
            i = skipGroup(text, i + 1);
        }
        else if (c === "(" && next === "(" && !word) {
            i = skipGroup(text, i);
        }
        else if (OPERATOR.test(text)) {
            const op = text.slice(i, OPERATOR.lastIndex);
            i = OPERATOR.lastIndex;
            // "2>file": the digits are a file descriptor, not an argument.
            if ((op[0] === "<" || op[0] === ">") && word && !word.quoted && /^\d+$/.test(word.word))
                word = null;
            end();
            out.push({ op });
            if (op === "<<" || op === "<<-") {
                const found = /[ \t]*\\?(['"]?)([^\s;&|<>'"]+)\1/y;
                found.lastIndex = i;
                const delimiter = found.exec(text);
                if (delimiter) {
                    heredocs.push({ strip: op === "<<-", end: delimiter[2] });
                    out.push({ word: delimiter[2], dynamic: false, quoted: true });
                    i = found.lastIndex;
                }
            }
            else if (op === "\n" && heredocs.length > 0)
                i = skipBodies(text, i, heredocs);
        }
        else if (PLAIN.test(text)) {
            add(text.slice(i, PLAIN.lastIndex));
            i = PLAIN.lastIndex;
        }
        else {
            // $ * ? [ ] { } outside quotes. A lone brace is a group word, not an expansion.
            const lone = (c === "{" || c === "}") && !word && /^[\s;]?$/.test(next ?? "");
            add(c, !lone);
            i++;
        }
    }
    end();
    return out;
}

function readerFiles(name, args) {
    const [short, long] = READERS[name];
    const found = [];
    let scripted = name !== "sed";
    let options = true;
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (options && arg === "--")
            options = false;
        else if (options && arg.startsWith("--")) {
            const [flag, value] = arg.split("=", 2);
            // Editing in place is not a read.
            if (name === "sed" && flag === "--in-place")
                return [];
            if (name === "sed" && (flag === "--expression" || flag === "--file"))
                scripted = true;
            if (value === undefined && long.includes(flag))
                i++;
        }
        else if (options && arg.length > 1 && arg.startsWith("-")) {
            for (let j = 1; j < arg.length; j++) {
                if (name === "sed" && arg[j] === "i")
                    return [];
                if (!short.includes(arg[j]))
                    continue;
                if (name === "sed" && arg[j] !== "l")
                    scripted = true;
                if (j === arg.length - 1)
                    i++;
                break;
            }
        }
        else if (arg === "-" || ((name === "tail" || name === "less") && arg.startsWith("+")))
            continue;
        else if (!scripted)
            scripted = true;
        else
            found.push(arg);
    }
    return found;
}

const isRooted = (file) => file.startsWith("/") || file === "~" || file.startsWith("~/");
// base is "" for the starting folder and null once a cd can't be followed.
// A base this long is no real folder, and joining onto it again and again is quadratic.
const under = (base, file) => isRooted(file) ? file : base === null || base.length > 512 ? null
    : base ? posix.join(base, file) : file;

function changeDir(base, args) {
    const target = args.find((a) => a.word === "-" || !a.word.startsWith("-"));
    if (!target)
        return "~";
    const { word, dynamic } = target;
    if (dynamic || word === "-" || (word.startsWith("~") && !isRooted(word)))
        return null;
    return under(base, word);
}

// Runs one simple command: a cd moves the base, a reader adds its files.
function run(words, state, piped, found) {
    let start = 0;
    while (start < words.length && (RESERVED.has(words[start].word) || /^[A-Za-z_]\w*\+?=/.test(words[start].word)))
        start++;
    if (start === words.length)
        return;
    const first = words[start].word;
    const name = first.startsWith("/") ? posix.basename(first) : first;
    const args = words.slice(start + 1);
    if (name === "cd" || name === "pushd" || name === "popd") {
        // In a pipeline or background job the folder change is lost.
        if (!piped)
            state.base = name === "popd" ? null : changeDir(state.base, args);
        return;
    }
    // Any expansion in the command means the real file names can't be known from the text.
    if (!Object.hasOwn(READERS, name) || args.some((a) => a.dynamic || /^~[^/]/.test(a.word)))
        return;
    for (const file of readerFiles(name, args.map((a) => a.word))) {
        const resolved = under(state.base, file);
        if (resolved !== null)
            found.add(resolved);
    }
}

// File paths from simple read commands, relative to the folder the command started in unless absolute or "~/".
function shellFiles(command) {
    if (typeof command !== "string")
        return [];
    const found = new Set();
    const outer = [];
    let state = { base: "" };
    let words = [];
    let redirect = false;
    let pipedIn = false;
    const finish = (op) => {
        const pipedOut = op === "|" || op === "|&";
        run(words, state, pipedIn || pipedOut || op === "&", found);
        pipedIn = pipedOut;
        words = [];
    };
    for (const token of tokenize(command).slice(0, MAX_TOKENS)) {
        if (token.op === undefined) {
            if (!redirect)
                words.push(token);
            redirect = false;
        }
        else if (/[<>]/.test(token.op))
            redirect = true;
        else {
            redirect = false;
            finish(token.op);
            if (token.op === "(") {
                outer.push(state);
                state = { ...state };
            }
            else if (token.op === ")")
                state = outer.pop() ?? state;
        }
    }
    finish();
    return [...found];
}

module.exports = { shellFiles, tokenize };
