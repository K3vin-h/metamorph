"use strict";
// What a Bash command did, in fixed words. Only this table's own strings are returned, never a word of the command.
const { tokenize } = require("./shellFiles.js");

const MAX_COMMAND = 10_000;
const NO_MATCH = "Ran a command";
const REDIRECTS = new Set([">", ">>", ">|", ">&", "&>", "&>>"]);
const SETTING = /^[A-Za-z_]\w*=/;
// The keys for "some script" and for any words at all
const SCRIPT = Symbol("script");
const ANY = Symbol("any");

const PROGRAM_ROWS = new Map();
function add(programs, words, ...next) {
    for (const name of programs.split(" ")) {
        const entry = PROGRAM_ROWS.get(name) ?? { name, rows: new Map() };
        PROGRAM_ROWS.set(name, entry);
        for (const word of next)
            entry.rows.set(word, words);
    }
}

const PACKAGE_MANAGERS = "npm pnpm yarn bun";
const AFTER_RUN = new Set(["test", "build", "lint", "typecheck", "start", "dev"]);
const NOT_WITHOUT_RUN = new Set(["build", "lint", "typecheck", "dev"]); // npm only
add(PACKAGE_MANAGERS, "Ran the tests", "test", "t");
add(PACKAGE_MANAGERS, "Ran the build", "build");
add(PACKAGE_MANAGERS, "Ran lint", "lint");
add(PACKAGE_MANAGERS, "Checked types", "typecheck");
add(PACKAGE_MANAGERS, "Installed packages", "install", "i", "ci", "add");
add(PACKAGE_MANAGERS, "Removed packages", "uninstall", "remove");
add(PACKAGE_MANAGERS, "Started the app", "start", "dev");
add("npx", "Ran the tests", "jest", "vitest", "mocha", "playwright");
add("npx", "Ran lint", "eslint");
add("npx", "Checked types", "tsc");
add("jest vitest mocha pytest ctest", "Ran the tests", ANY);
add("eslint ruff flake8", "Ran lint", ANY);
add("tsc mypy", "Checked types", ANY);
add("node", "Ran the tests", "--test");
add("python python3", "Ran the tests", "-m pytest", "-m unittest");
add("python python3", "Worked with packages", "-m pip");
add("node python python3 ruby deno tsx bash sh zsh", "Ran a script", SCRIPT);
add("pip pip3 brew apt apt-get", "Installed packages", "install");
add("pip pip3 brew apt apt-get", "Removed packages", "uninstall", "remove");
add("cargo go make", "Ran the tests", "test");
add("cargo go make", "Ran the build", "build");
add("cargo go", "Ran a script", "run");
add("cargo", "Ran lint", "clippy");
add("make", "Ran lint", "lint");
add("make", "Ran the build", "");
add("cmake", "Ran the build", "--build");
add("docker", "Ran the build", "build");
add("docker", "Worked with containers", ANY);
add("git", "Checked changes", "status", "diff", "log", "show", "blame");
add("git", "Prepared changes", "add");
add("git", "Saved the work", "commit");
add("git", "Sent the work", "push");
add("git", "Got changes", "pull", "fetch", "clone");
add("git", "Worked with branches", "checkout", "switch", "branch", "worktree");
add("git", "Joined changes", "merge", "rebase", "cherry-pick");
add("git", "Set changes aside or undid them", "stash", "restore", "reset", "revert", "clean");
add("gh", "Used GitHub", ANY);
add("grep rg", "Searched text", ANY);
add("find fd", "Searched for files", ANY);
add("ls tree", "Listed files", ANY);
add("cat head tail less", "Read a file", ANY);
add("sed awk sort uniq cut jq wc", "Worked on text", ANY);
add("diff", "Compared files", ANY);
add("mkdir", "Made a folder", ANY);
add("touch", "Made a file", ANY);
add("rm rmdir", "Removed files", ANY);
add("mv", "Moved files", ANY);
add("cp", "Copied files", ANY);
add("chmod", "Changed permissions", ANY);
add("curl wget", "Asked a web address", ANY);
add("tar zip unzip", "Packed or unpacked files", ANY);
add("echo printf", "Printed text", ANY);
add("sleep", "Waited", ANY);
add("ps kill pkill", "Worked with processes", ANY);

const PROGRAMS = new Set(PROGRAM_ROWS.keys());
const COMMANDS = new Set([NO_MATCH, ...[...PROGRAM_ROWS.values()].flatMap((entry) => [...entry.rows.values()])]);

const isPlain = (token) => token !== undefined && !token.quoted && !token.dynamic;

// The words of one simple command, without its cd, output redirects and settings; null for anything else.
function simpleWords(text) {
    const tokens = tokenize(text.replace(/[\r\n]+$/, ""));
    let at = 0;
    while (isPlain(tokens[at]) && tokens[at].word === "cd" && tokens[at + 1]?.word !== undefined && tokens[at + 2]?.op === "&&")
        at += 3;
    const words = [];
    for (; at < tokens.length; at++) {
        const { op } = tokens[at];
        if (op === undefined)
            words.push(tokens[at]);
        else if (!REDIRECTS.has(op) || tokens[++at]?.word === undefined)
            return null;
    }
    while (words.length > 0 && SETTING.test(words[0].word)) {
        // The whole word may have been quoted: 'A=b' npm test runs no test.
        if (words.shift().quoted)
            return null;
    }
    return words;
}

function lookUp(text) {
    if (typeof text !== "string" || text.length > MAX_COMMAND)
        return null;
    const words = simpleWords(text);
    const entry = words && isPlain(words[0]) ? PROGRAM_ROWS.get(words[0].word) : undefined;
    if (!entry)
        return null;
    const args = words.slice(1);
    const end = args.findIndex((a) => a.word === "--");
    if (args.slice(0, end === -1 ? args.length : end).some((a) => a.word === "--help" || a.word === "--version"))
        return null;
    const { name, rows } = entry;
    let isRun = false;
    if (name === "git") {
        while (args[0]?.word === "-C" || args[0]?.word === "--no-pager")
            args.splice(0, args[0].word === "-C" ? 2 : 1);
    }
    else if (PACKAGE_MANAGERS.split(" ").includes(name)) {
        const dropSilent = () => {
            while (args[0]?.word === "-s" || args[0]?.word === "--silent")
                args.shift();
        };
        dropSilent();
        if (args[0]?.word === "run") {
            isRun = true;
            args.shift();
            dropSilent();
        }
    }
    const [first, second] = args;
    let key;
    let used = 1;
    if (first === undefined)
        key = "";
    else if (isPlain(first) && first.word === "-m" && isPlain(second) && rows.has(`-m ${second.word}`)) {
        key = `-m ${second.word}`;
        used = 2;
    }
    else if (isPlain(first) && first.word !== "" && rows.has(first.word))
        key = first.word;
    else if (rows.has(SCRIPT) && !first.dynamic && (first.word === "-e" || first.word === "-c" || !first.word.startsWith("-")))
        key = SCRIPT;
    const isAllowed = isRun ? AFTER_RUN.has(key) : !(name === "npm" && NOT_WITHOUT_RUN.has(key));
    if (rows.has(key) && isAllowed) {
        return args.slice(used).some((a) => a.word === "-h" || a.word === "-V") ? null : { command: rows.get(key), program: name };
    }
    const isOnlyHelp = args.length === 1 && (first.word === "-h" || first.word === "-V");
    return rows.has(ANY) && !isOnlyHelp ? { command: rows.get(ANY), program: name } : null;
}

const commandOf = (text) => lookUp(text) ?? { command: NO_MATCH, program: null };

module.exports = { commandOf, COMMANDS, PROGRAMS };
