"use strict";
// Which summaries in a result can be a check's own: its output reaches the result through nothing but line filters, and
// nothing in the command prints saved output. A check that didn't run then leaves none. Keeps no text of the command.
const { tokenize } = require("./shellFiles.js");
const { partsOf, splitParts } = require("./commands.js");

const MAX_COMMAND = 10000;
// Of ";", "|", "(" and the like: far more than a command holds, so that neither groups in groups nor long pipes take long.
const MAX_OPERATORS = 400;
const MAX_PATTERN = 500;
const TESTS = ["node", "vitest", "jest", "pytest", "playwright", "unittest", "bun"];

const WRITES = new Set([">", ">|", "&>", ">>", "&>>", ">&"]);
const FRESH = new Set([">", ">|", "&>"]); // those that leave nothing of an earlier run
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

// A command's words without its assignments and "timeout N".
function restOf(words) {
    let start = 0;
    while (start < words.length && ASSIGNMENT.test(words[start].word))
        start++;
    if (words[start]?.word === "timeout" && /^\d+[smhd]?$/.test(words[start + 1]?.word))
        start += 2;
    return words.slice(start);
}
const isPackageCommand = (text) => /^(?:npm|pnpm|yarn|bun|make)\b/.test(text);

// The words of one top-level part and where its output goes; null when it can't be told.
function commandOfPart(tokens) {
    const words = [];
    const writes = [];
    for (let i = 0; i < tokens.length; i++) {
        const { op } = tokens[i];
        const target = tokens[i + 1];
        if (op === undefined)
            words.push(tokens[i]);
        else if (!WRITES.has(op) || target?.word === undefined)
            return null;
        else {
            if (!(op === ">&" && /^\d$/.test(target.word)))
                writes.push({ op, target: target.dynamic ? "$" : target.word });
            i++;
        }
    }
    return { words, writes };
}

// Whether a pattern of "grep -E" lets every line with node's "✖" through: the bare mark is one of the things looked for.
function looksForCross(pattern) {
    // "[" and "\\" can take a "|" or a bracket for a plain letter.
    if (pattern.length > MAX_PATTERN || /[[\\]/.test(pattern))
        return false;
    let depth = 0; // of "(": a "|" in one parts nothing here
    const all = [""];
    for (const letter of pattern) {
        depth += letter === "(" ? 1 : letter === ")" ? -1 : 0;
        if (depth < 0)
            return false;
        if (letter === "|" && depth === 0)
            all[all.length] = "";
        else
            all[all.length - 1] += letter;
    }
    return all.some((part) => {
        const group = /^\^?\((.*)\)$/.exec(part);
        return /^\^?✖$/.test(part) || (group !== null && looksForCross(group[1]));
    });
}

// Whether a command hands on whole lines of what is piped into it and reads no file: { isEnd, isStart, hasCross } - it
// keeps the end of what it gets, the start of it, every line with node's "✖". null otherwise.
function filterOf(words, writes) {
    // A variable as an argument can add a file to read.
    if (writes.length > 0 || words.some(({ word, dynamic }) => dynamic && /\$[\w{@*#?]/.test(word)))
        return null;
    const [name, ...args] = words.map(({ word }) => word);
    const text = args.join(" ");
    const lines = (isLines, isEnd = false, isStart = false, hasCross = false) => isLines ? { isEnd, isStart, hasCross } : null;
    if (name === "cat")
        return lines(args.length === 0, true, true);
    if (name === "tee")
        return lines(true, true, true);
    if (name === "tail" || name === "head")
        return lines(/^(?:(?:-n \+?|-n\+?|-)\d{1,9})?$/.test(text), name === "tail", name === "head");
    if (name === "grep" || name === "egrep" || name === "rg") {
        let named = 0; // patterns given by "-e"
        let bare = 0; // words that are no option
        for (let i = 0; i < args.length; i++) {
            const valued = /^-[ivEnHhaswxFPSU]*([eABCm])(.*)$/.exec(args[i]);
            if (valued) {
                named += valued[1] === "e" ? 1 : 0;
                i += valued[2] === "" ? 1 : 0;
            }
            else if (!args[i].startsWith("-"))
                bare++;
            else if (!/^(?:-[ivEnHhaswxFPSU]+|--line-buffered|--color(?:=\w+)?)$/.test(args[i]))
                return null;
        }
        const hasCross = !args.some((a) => /^-[a-zA-Z]*[vwxFm]/.test(a)) && (name !== "grep" || args.some((a) => /^-[a-zA-Z]*E/.test(a)))
            && args.some(looksForCross);
        // Without "-e" the first such word is the pattern; any other one is a file.
        return lines(named > 0 ? bare === 0 : bare === 1, false, false, hasCross);
    }
    if (name === "sed") {
        const address = String.raw`(?:\d+|\$|\/[^\/]*\/)`;
        const prints = new RegExp(`^${address}(?:,${address})?p(?:;${address}(?:,${address})?p){0,5}$`);
        const rest = args.filter((a) => a !== "-n" && a !== "-E");
        return lines(args.includes("-n") && rest.length === 1 && prints.test(rest[0]));
    }
    if (name === "sort" || name === "uniq")
        return lines(args.every((a) => /^-[urn]+$/.test(a)), false, true, true);
    // Only the start of long lines, which leaves a count whole.
    return lines(name === "cut" && /^-c ?1?-(?:[89]\d|\d{3,})$/.test(text), false, true, true);
}

// The parts with "( … )" and "{ …; }" opened up. after: what follows the groups around a part in their pipes, and so gets
// its output too.
function opened(parts, after = []) {
    return parts.flatMap((part, i) => {
        const [first, last] = [part.tokens[0], part.tokens.at(-1)];
        const isGroup = part.isUnknown && ((first.op === "(" && last.op === ")") || (first.word === "{" && last.word === "}"));
        const inner = isGroup ? splitParts(part.tokens.slice(1, -1)) : null;
        if (!inner?.length)
            return [{ ...part, after }];
        inner[0].sep = part.sep;
        return opened(inner, [...parts.slice(i + 1, pipeEnd(parts, i) + 1), ...after]).map((p) => ({ ...p, isInGroup: true }));
    });
}

// The last part of the pipe that starts at parts[at].
function pipeEnd(parts, at) {
    let end = at;
    while (parts[end + 1]?.sep === "|" || parts[end + 1]?.sep === "|&")
        end++;
    return end;
}
const filtersOf = (parts, from, to) => parts.slice(from, to + 1)
    .map((p) => p.command && filterOf(p.command.words, p.command.writes));

// Where the output of the check in parts[at] reaches the result: { at, filters, isFile }, or null.
function shownAt(parts, at) {
    const end = pipeEnd(parts, at);
    const { writes } = parts[at].command;
    if (writes.length === 0) {
        const filters = [...filtersOf(parts, at + 1, end), ...filtersOf(parts[at].after, 0, parts[at].after.length)];
        return filters.every(Boolean) ? { at: end, filters, isFile: false } : null;
    }
    const [{ op, target }] = writes;
    const isKept = writes.length === 1 && end === at && FRESH.has(op) && !/[$~*?]/.test(target)
        && target !== "/dev/null" && parts.filter((p) => p.command?.writes.some((w) => w.target === target)).length === 1;
    for (let i = at + 1; isKept && i < parts.length; i++) {
        const { sep, command } = parts[i];
        // Behind "&&" or "||" the file may not be shown, and after "cd" the same name is another file.
        if ((sep !== ";" && sep !== "\n") || (!target.startsWith("/") && command?.words[0]?.word === "cd"))
            return null;
        if (command?.words.at(-1)?.word !== target)
            continue;
        const reader = filterOf(command.words.slice(0, -1), command.writes);
        const last = pipeEnd(parts, i);
        const filters = [reader, ...filtersOf(parts, i + 1, last)];
        if (filters.every(Boolean))
            return { at: last, filters, isFile: true };
    }
    return null;
}

// Whether nothing before parts[at] may keep it from running, so that its file can't be an earlier run's.
function surelyRuns(parts, at) {
    const before = parts.slice(0, at);
    // An exit, or "set -e", can end the command before the check.
    if (before.some((p) => p.command?.words[0]?.word === "set" && p.command.words.some((w) => /^-[a-z]*e|^errexit$/.test(w.word)))
        || before.some((p) => p.tokens.some((t) => !t.quoted && /^(?:exit|exec|return|logout)$/.test(t.word ?? ""))))
        return false;
    for (let i = at; i > 0 && !["", ";", "\n"].includes(parts[i].sep); i--) {
        const { command } = parts[i - 1];
        if (parts[i].sep !== "&&" || !command || !["cd", "export", undefined].includes(restOf(command.words)[0]?.word)
            // X=$(…) fails when what it runs does.
            || command.words.some((w) => w.dynamic && ASSIGNMENT.test(w.word)))
            return false;
    }
    return true;
}

// Commands that print what they read, and whether their first word that is no option says what to look for.
const PRINTERS = new Map(["cat", "tail", "head", "less", "more", "nl", "tac", "cut", "sort", "uniq", "diff", "strings", "od",
    "bat", "zcat", "gzcat", "paste", "fold", "column", "jq", "zgrep", "grep", "egrep", "fgrep", "rg", "sed", "awk"].map((name) => [name, /^(?:jq|[efz]?grep|rg|sed|awk)$/.test(name)]));
const NAMES = [...PRINTERS.keys()].join("|");
const SAVED_INSIDE = new RegExp(String.raw`(?:\$\(|\x60)(?:[^)|\x60]{0,200}[;&\n])?\s*(?:(?:sudo|env|command|nohup|nice) )?(?:<(?!<)|(?:[\w.-]{0,40}/){0,9}(?:${NAMES}|gh|journalctl|git (?:show|log)|docker logs)\b(?!\s*<<))`);
// In a text that another shell runs.
const NAMES_ONE = new RegExp(String.raw`\b(?:${NAMES})\b`);
// Source files hold no saved runner output.
const SOURCE_FILE = /\.(?:[cm]?js|jsx|tsx?|py|css|json|html)$/;
const LEADING = new Set(["do", "then", "else", "elif", "if", "while", "until", "!", "time", "{", "}", "sudo", "env", "nohup",
    "nice", "command", "timeout"]);
const HISTORY = new Set(["show", "log", "cat-file", "blame", "reflog"]);

// Whether one simple command prints a file or history that could hold a saved summary.
function isSavedPrinter(words, ownFiles, isPiped) {
    let start = 0;
    while (start < words.length && (ASSIGNMENT.test(words[start].word) || LEADING.has(words[start].word)
        || /^\d+[smhd]?$/.test(words[start].word)))
        start++;
    const [head, ...args] = words.slice(start).map(({ word }) => word);
    // An option of "env" or "sudo" may take the next word, so the command can be any of them.
    if (start > 0 && head?.startsWith("-"))
        return args.some((a) => NAMES_ONE.test(a) || HISTORY.has(a));
    if (head === "xargs" || head === "find")
        return args.some((a) => PRINTERS.has(a) || HISTORY.has(a));
    const name = head?.slice(head.lastIndexOf("/") + 1);
    // Also what a server or another terminal kept.
    if (name === "gh" || name === "journalctl" || args.includes("capture-pane") || (/^(?:docker|kubectl)$/.test(name) && args.includes("logs")))
        return true;
    if (name === "ssh" || (/^(?:ba|z|da)?sh$/.test(name) && args.some((a) => /^-[a-z]*c$/.test(a))))
        return args.some((a) => NAMES_ONE.test(a));
    if (name === "git")
        return HISTORY.has(args.find((a, i) => !a.startsWith("-") && args[i - 1] !== "-C" && args[i - 1] !== "-c"));
    // sed -i writes the file and prints nothing.
    if (!PRINTERS.has(name) || (name === "sed" && args.some((a) => /^-[a-z]*i|^--in-place/.test(a))))
        return false;
    const looks = PRINTERS.get(name);
    const counted = /^(?:head|tail)$/.test(name) ? /^-[nc]$/ : looks ? /^-[^-efABCm]*[ABCm]$/ : /^-[dfkt]$/;
    // The first word that is no option says what to look for, unless "-e" or "-f" does, wherever it stands.
    let isNamed = !looks || args.some((a) => /^-[a-zA-Z]*[ef]|^--(?:regexp|expression|file)(?:=|$)/.test(a));
    const files = [];
    for (const [i, arg] of args.entries()) {
        const before = args[i - 1] ?? "";
        if (arg.startsWith("-") || (/^(?:head|tail)$/.test(name) && /^\+\d+$/.test(arg)) || counted.test(before)
            || (looks && /^-[^-efABCm]*[ef]$|^--(?:regexp|expression|file)$/.test(before)))
            continue;
        if (isNamed)
            files.push(arg);
        isNamed = true;
    }
    // A search of a whole folder reads whatever is in it.
    const isWide = files.length === 0 && (args.some((a) => /^-[a-zA-Z]*[rR]|^--recursive$/.test(a)) || (name === "rg" && !isPiped));
    return isWide || !files.every((f) => SOURCE_FILE.test(f) || ownFiles.has(f));
}

function printsSaved(command, ownFiles) {
    // The tokenizer steps over what "$(" and backticks run. Also behind a first command in them.
    if (SAVED_INSIDE.test(command))
        return true;
    let words = [];
    let redirect = null;
    let isPiped = false;
    for (const token of [...tokenize(command), { op: ";" }]) {
        if (token.op === undefined) {
            if (redirect === null)
                words.push(token);
            // What "<" names is read, by a command or by the loop around it.
            else if (redirect === "<" && !SOURCE_FILE.test(token.word) && !ownFiles.has(token.word))
                return true;
            redirect = null;
        }
        else if (/[<>]/.test(token.op))
            redirect = token.op;
        else {
            if (isSavedPrinter(words, ownFiles, isPiped))
                return true;
            words = [];
            redirect = null;
            isPiped = token.op === "|" || token.op === "|&";
        }
    }
    return false;
}

function runnersOf(kind, text) {
    const isPackage = isPackageCommand(text);
    if (kind === "test") {
        const runner = /^node\b/.test(text) ? "node" : /\bpytest\b/.test(text) ? "pytest"
            : /^(?:python3? -m )?unittest\b/.test(text) ? "unittest" : /^(?:npx )?jest\b/.test(text) ? "jest"
                : /^(?:npx )?vitest\b/.test(text) ? "vitest" : /^(?:npx )?playwright\b/.test(text) ? "playwright" : null;
        return isPackage ? TESTS : runner ? [runner] : [];
    }
    if (/^(?:npx )?tsc\b/.test(text))
        return ["tsc"];
    if (kind === "lint")
        return isPackage ? ["eslint", "tsc"] : /^(?:npx )?eslint\b/.test(text) ? ["eslint"] : [];
    return isPackage ? ["vite", "tsc"] : [];
}

// A package script that may run for several packages prints several summaries; --watch never ends one run.
function isManyRuns(text) {
    return /--watch|--test-reporter-destination/.test(text) || (isPackageCommand(text)
        && /(?: |^)(?:-w|-ws|-r|-F|--workspaces?|--recursive|--filter|workspaces)(?=[ =]|$)/.test(text));
}

// kind -> one plan for each check of that kind, in order, without any text of the command. kindsOf gives the kinds of
// check one command's words are.
function planOf(command, kindsOf) {
    const plans = new Map();
    const isShort = typeof command === "string" && command.length <= MAX_COMMAND
        && tokenize(command).filter((t) => t.op !== undefined).length <= MAX_OPERATORS;
    const split = isShort ? partsOf(command) : null;
    if (!split)
        return plans;
    const withCommand = (p) => ({ ...p, command: p.isUnknown ? null : commandOfPart(p.tokens) });
    const parts = opened(split).map((p) => ({ ...withCommand(p), after: p.after.map(withCommand) }));
    // Side by side, or in a group, nobody can say whether a file is written before it is read.
    const isPlain = !parts.some((p) => p.isInGroup) && !tokenize(command).some((t) => t.op === "&");
    const checks = [];
    for (const [at, part] of parts.entries()) {
        // A space inside a word was quoted, so the word can't read as two.
        const text = part.command ? restOf(part.command.words).map(({ word }) => word.replace(/\s/g, "_")).join(" ") : "";
        const kinds = kindsOf(text);
        if (kinds.length === 0)
            continue;
        checks.push({ at, text, kinds });
    }
    // A check's file may be read back when it surely ran; one that an earlier part names holds an earlier run.
    const firstAt = new Map();
    parts.forEach((p, i) => p.tokens.forEach(({ word }) => firstAt.has(word) || firstAt.set(word, i)));
    const ownFiles = new Set(checks.filter(({ at }) => isPlain && surelyRuns(parts, at)).flatMap(({ at }) => parts[at].command.writes.filter((w) => FRESH.has(w.op)).map((w) => w.target)
        .filter((target) => !(firstAt.get(target) < at))));
    if (checks.length === 0 || printsSaved(command, ownFiles))
        return plans;
    for (const kind of ["test", "build", "lint"]) {
        const own = checks.filter((c) => c.kinds.includes(kind));
        // Two test runs can be told apart by their order, when both are node's.
        const isPair = kind === "test" && isPlain && own.length === 2 && own.every((c) => /^node\b/.test(c.text) || isPackageCommand(c.text))
            && parts.slice(own[0].at + 1, own[1].at + 1).every((p) => p.sep !== "||");
        if ((own.length !== 1 && !isPair) || own.some((c) => isManyRuns(c.text)))
            continue;
        const shown = own.map((c) => shownAt(parts, c.at));
        if (!own.every((c, i) => shown[i] && (!shown[i].isFile || (isPlain && surelyRuns(parts, c.at))) && !(shown[i].at <= shown[i - 1]?.at)))
            continue;
        plans.set(kind, own.map(({ at, text }, nth) => ({
            runners: isPair ? ["node"] : runnersOf(kind, text), of: own.length, nth, isPackage: isPackageCommand(text),
            // What a silent script doesn't say can't be seen at the end either.
            isEndOnly: shown[nth].filters.every((f) => f.isEnd) && !(isPackageCommand(text) && /(?: |^)(?:-s|--silent|--loglevel)(?=[ =]|$)/.test(text)),
            // node prints "✖" before its summary and again after it, but "not ok" only before.
            isStartOnly: shown[nth].filters.every((f) => f.isStart),
            showsCross: ["isStart", "isEnd"].some((side) => shown[nth].filters.every((f) => f[side] || f.hasCross)),
            readsFile: shown[nth].isFile, isLast: pipeEnd(parts, at) === parts.length - 1, hasOther: checks.length > own.length,
            hasCoverage: /coverage/.test(command), maxWarnings: /--max-warnings/.test(command),
        })));
    }
    return plans;
}

module.exports = { planOf, TESTS };
