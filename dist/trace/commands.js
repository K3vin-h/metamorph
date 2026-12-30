"use strict";
// What a Bash command did, in fixed words. Only this table's own strings are returned, never a word of the command.
// A chain or pipe is split into simple parts and described by the most telling one.
const { tokenize } = require("./shellFiles.js");

const MAX_COMMAND = 10_000;
const NO_MATCH = "Ran a command";
// Put before "$(" and a backtick, which the tokenizer steps over: the word that held one still shows it.
const RAN_INSIDE = "\u0003";
// For a call that was refused, blocked or broke off before the shell ran it
const NOT_RUN = "A command that didn't run";
const REDIRECTS = new Set([">", ">>", ">|", ">&", "&>", "&>>"]);
const SETTING = /^[A-Za-z_]\w*=/;
// The keys for "some script" and for any words at all
const SCRIPT = Symbol("script");
const ANY = Symbol("any");

const PROGRAM_ROWS = new Map();
// known: what a row that claims a result accepts after its words. Without it, any words.
function add(programs, words, next, known) {
    for (const name of programs.split(" ")) {
        const entry = PROGRAM_ROWS.get(name) ?? { name, rows: new Map() };
        PROGRAM_ROWS.set(name, entry);
        for (const word of next)
            entry.rows.set(word, { words, known });
    }
}

// options: the ones known to still do it; "-k=" takes the next word as its value. isArgument: which other words may stand.
function claim(options, isArgument = () => true, attached = null) {
    const all = options.split(" ");
    return {
        bare: new Set(all.filter((o) => !o.endsWith("="))),
        valued: new Set(all.filter((o) => o.endsWith("=")).map((o) => o.slice(0, -1))),
        isArgument,
        attached,
    };
}

const isPath = (word) => /[./]/.test(word);
// "@file" hands tsc, pytest and mypy more options.
const isNoOptionFile = (word) => !word.startsWith("@");
const PACKAGE_MANAGERS = "npm pnpm yarn bun";
const AFTER_RUN = new Set(["test", "build", "lint", "typecheck", "start", "dev"]);
const NOT_WITHOUT_RUN = new Set(["build", "lint", "typecheck", "dev"]); // npm only
const SCRIPT_OPTIONS = claim("-s --silent --ci --coverage --verbose --runInBand --watch=false --prefix=", isPath);
const INSTALL = claim("-s --silent -D --save-dev --save -S -P --save-prod -O --save-optional --save-peer --peer --dev -d -E --save-exact --exact "
    + "-g --global --no-save --legacy-peer-deps -f --force --no-audit --no-fund --production --omit= --frozen-lockfile --immutable "
    + "--prefer-offline --ignore-scripts -w= --workspace=");
const SYSTEM_PACKAGES = claim("-y --yes -q --quiet -U --upgrade -r= --requirement= -e= --editable= --user --no-cache-dir "
    + "--break-system-packages --cask --formula --no-install-recommends --purge");
const JEST = claim("--ci --silent --verbose --runInBand -i --coverage -w= --maxWorkers= -t= --testNamePattern= --bail --forceExit "
    + "--detectOpenHandles --no-cache -u --updateSnapshot -c= --config= --colors --watchAll=false");
// "vitest list" runs nothing, so a word that isn't a path only counts after "run".
const VITEST = claim("--run --silent --coverage -t= --testNamePattern= --reporter= --bail= -u --update",
    (word, before) => before[0] === "run" || word === "run" || isPath(word));
const MOCHA = claim("-b --bail --recursive --exit -t= --timeout= -g= --grep= -R= --reporter= -r= --require=",
    // "mocha init" writes the files for a page; it runs no test.
    (word, before) => before.length > 0 || word !== "init");
const PLAYWRIGHT = claim("--quiet --headed --debug -x --project= -g= --grep= --reporter= -j= --workers= --retries=");
const PYTEST = claim("-q -qq -v -vv -x -s -rA -ra --quiet --verbose --exitfirst -k= -m= -n= -p= -W= --maxfail= --tb= --lf --ff "
    + "--last-failed --cov --cov= --cov-report=", isNoOptionFile, /^-[qvxs]+$/);
const UNITTEST = claim("-q -v -f -b -k= -s= -p= -t=");
const ESLINT = claim("--quiet --fix --cache --no-eslintrc -c= --config= -f= --format= --ext= --max-warnings=");
const TSC = claim("--noEmit --pretty --incremental --strict --skipLibCheck -b --build -p= --project=", (word) => isPath(word) && isNoOptionFile(word));
const CARGO = claim("-q -v --quiet --verbose --release --workspace --all-targets --all-features --locked --nocapture -p= --package= --features=");
const GO = "-v -race -tags=";
const JOBS = /^-j\d+$/;
const MAKE = claim("-s --silent -k -B -j= -C= --no-print-directory", () => true, JOBS);

add(PACKAGE_MANAGERS, "Ran the tests", ["test", "t"], SCRIPT_OPTIONS);
add(PACKAGE_MANAGERS, "Ran the build", ["build"], SCRIPT_OPTIONS);
add(PACKAGE_MANAGERS, "Ran lint", ["lint"], claim("-s --silent --fix --quiet", isPath));
add(PACKAGE_MANAGERS, "Checked types", ["typecheck"], SCRIPT_OPTIONS);
add(PACKAGE_MANAGERS, "Installed packages", ["install", "i", "ci", "add"], INSTALL);
add(PACKAGE_MANAGERS, "Removed packages", ["uninstall", "remove"], INSTALL);
add(PACKAGE_MANAGERS, "Started the app", ["start", "dev"]);
add("npx", "Ran the tests", ["jest"], JEST);
add("jest", "Ran the tests", [ANY], JEST);
add("npx", "Ran the tests", ["vitest"], VITEST);
add("vitest", "Ran the tests", [ANY], VITEST);
add("npx", "Ran the tests", ["mocha"], MOCHA);
add("mocha", "Ran the tests", [ANY], MOCHA);
add("npx", "Ran the tests", ["playwright test"], PLAYWRIGHT);
add("npx", "Ran lint", ["eslint"], ESLINT);
add("eslint", "Ran lint", [ANY], ESLINT);
add("npx", "Checked types", ["tsc"], TSC);
add("tsc", "Checked types", [ANY], TSC);
add("pytest", "Ran the tests", [ANY], PYTEST);
add("ctest", "Ran the tests", [ANY], claim("-V -VV -Q --verbose --quiet --output-on-failure -j= --parallel= -R= -E= -C= --test-dir=", () => false));
add("ruff", "Ran lint", ["check"], claim("-q --quiet --fix --select= --ignore= --output-format="));
add("flake8", "Ran lint", [ANY], claim("-q -v --quiet --count --statistics --max-line-length= --select= --ignore= --exclude="));
add("mypy", "Checked types", [ANY], claim("--strict --ignore-missing-imports --no-incremental --pretty --show-error-codes -p= -m= --config-file=", isNoOptionFile));
add("node", "Ran the tests", ["--test"],
    claim("--test-only --experimental-test-coverage --test-reporter= --test-name-pattern= --test-concurrency="));
add("python python3", "Ran the tests", ["-m pytest"], PYTEST);
add("python python3", "Ran the tests", ["-m unittest"], UNITTEST);
add("python python3", "Worked with packages", ["-m pip"]);
add("node python python3 ruby deno tsx bash sh zsh", "Ran a script", [SCRIPT]);
add("pip pip3 brew apt apt-get", "Installed packages", ["install"], SYSTEM_PACKAGES);
add("pip pip3 brew apt apt-get", "Removed packages", ["uninstall", "remove"], SYSTEM_PACKAGES);
add("cargo", "Ran the tests", ["test"], CARGO);
add("cargo", "Ran the build", ["build"], CARGO);
add("cargo", "Ran lint", ["clippy"], claim("-q -v --quiet --verbose --release --workspace --all-targets --all-features --locked --fix --allow-dirty -p= --package= --features="));
add("go", "Ran the tests", ["test"], claim(`${GO} -cover -short -failfast -run= -count= -timeout=`));
add("go", "Ran the build", ["build"], claim(`${GO} -o= -ldflags=`));
add("cargo go", "Ran a script", ["run"]);
add("make", "Ran the tests", ["test"], MAKE);
add("make", "Ran the build", ["build", ""], MAKE);
add("make", "Ran lint", ["lint"], MAKE);
add("cmake", "Ran the build", ["--build"], claim("-v --verbose -j= --parallel= --config=", () => true, JOBS));
add("docker", "Ran the build", ["build"], claim("-q --quiet --no-cache --pull --load -t= --tag= -f= --file= --build-arg= --platform= --target= --progress="));
add("docker", "Worked with containers", [ANY]);
add("git", "Checked changes", ["status", "diff", "log", "show", "blame"]);
add("git", "Prepared changes", ["add"]);
add("git", "Saved the work", ["commit"], claim("-a --all --amend --no-edit -q --quiet -v --signoff -s -S --no-verify -n --allow-empty "
    + "-m= -am= --message= -F= --file= -C= --fixup= --author="));
add("git", "Sent the work", ["push"], claim("-u --set-upstream -f --force --force-with-lease --force-with-lease= --tags --follow-tags -q "
    + "--quiet -v --no-verify --atomic", (word) => !word.startsWith(":")));
add("git", "Got changes", ["pull", "fetch", "clone"]);
add("git", "Worked with branches", ["checkout", "switch", "branch", "worktree"]);
add("git", "Joined changes", ["merge", "rebase", "cherry-pick"]);
add("git", "Set changes aside or undid them", ["stash", "restore", "reset", "revert", "clean"]);
add("gh", "Used GitHub", [ANY]);
add("grep rg", "Searched text", [ANY]);
add("find fd", "Searched for files", [ANY]);
add("ls tree", "Listed files", [ANY]);
add("cat head tail less", "Read a file", [ANY]);
add("sed awk sort uniq cut jq wc", "Worked on text", [ANY]);
add("diff", "Compared files", [ANY]);
add("mkdir", "Made a folder", [ANY]);
add("touch", "Made a file", [ANY]);
add("rm rmdir", "Removed files", [ANY]);
add("mv", "Moved files", [ANY]);
add("cp", "Copied files", [ANY]);
add("chmod", "Changed permissions", [ANY]);
add("curl wget", "Asked a web address", [ANY]);
add("tar zip unzip", "Packed or unpacked files", [ANY]);
add("echo printf", "Printed text", [ANY]);
add("sleep", "Waited", [ANY]);
add("ps kill pkill", "Worked with processes", [ANY]);

const MORE = " and more";
// These say it worked, not only that it ran, so they need a command that is known to have worked.
const DONE = new Map([["Saved the work", "Tried to save the work"], ["Sent the work", "Tried to send the work"],
    ["Installed packages", "Tried to install packages"], ["Removed packages", "Tried to remove packages"]]);
const PROGRAMS = new Set(PROGRAM_ROWS.keys());
const WORDS = [...PROGRAM_ROWS.values()].flatMap((entry) => [...entry.rows.values()].map((row) => row.words));
const COMMANDS = new Set([NO_MATCH, NOT_RUN, ...[...WORDS, ...DONE.values()].flatMap((words) => [words, words + MORE])]);
// The words that claim a result: only for a part that surely ran.
const CLAIMS = new Set(["Ran the tests", "Ran the build", "Ran lint", "Checked types", "Installed packages", "Removed packages",
    "Sent the work", "Saved the work"]);
// The most telling first; words not listed come last.
const RANKS = [
    ["Ran the tests"], ["Ran the build"], ["Ran lint"], ["Checked types"], ["Installed packages", "Removed packages"], ["Sent the work"],
    ["Saved the work"],
    ["Prepared changes", "Got changes", "Worked with branches", "Joined changes", "Set changes aside or undid them"],
    ["Started the app", "Worked with processes", "Worked with containers"],
    ["Made a folder", "Made a file", "Removed files", "Moved files", "Copied files", "Changed permissions", "Packed or unpacked files"],
    ["Ran a script"], ["Checked changes"], ["Searched text", "Searched for files"], ["Read a file", "Listed files"],
];
const rankOf = (words) => {
    const at = RANKS.findIndex((same) => same.includes(words));
    return at === -1 ? RANKS.length : at;
};

const isPlain = (token) => token !== undefined && !token.quoted && !token.dynamic;
// Any other variable can make a claiming command only list or skip, as PYTEST_ADDOPTS and PIP_DRY_RUN do.
const PLAIN_VARIABLE = /^(?:CI|NODE_ENV|FORCE_COLOR|NO_COLOR)=/;
// Every word is an option known to still do it, that option's value, or an argument the row accepts.
function isKnown({ bare, valued, isArgument, attached }, words) {
    const before = [];
    for (let i = 0; i < words.length; i++) {
        const { word, dynamic } = words[i];
        const equals = word.indexOf("=");
        if (word === "--")
            continue;
        if (bare.has(word) || attached?.test(word) || (equals > 0 && word.startsWith("-") && valued.has(word.slice(0, equals))))
            continue;
        if (valued.has(word)) {
            if (++i === words.length || words[i].word.startsWith("-"))
                return false;
        }
        // What only the shell knows could be any option.
        else if (word.startsWith("-") || (dynamic && (word.startsWith("$") || word.startsWith(RAN_INSIDE) || word === "")) || !isArgument(word, before))
            return false;
        else
            before.push(word);
    }
    return true;
}

const SEPARATORS = new Set([";", "\n", "|", "|&", "&&", "||", "&", ";;"]);
// A word that opens a construct where a command can start, and the word that closes it
const OPENERS = new Map([["if", "fi"], ["for", "done"], ["while", "done"], ["until", "done"], ["select", "done"], ["case", "esac"],
    ["{", "}"], ["[[", "]]"]]);
const CLOSERS = new Set(["fi", "done", "esac", "}"]);
// Only inside a construct
const INNER = new Set(["then", "elif", "else", "do"]);
// After these, a command can start.
const LEADERS = new Set(["if", "while", "until", "{", "then", "elif", "else", "do", "!", "time"]);
// A heredoc delimiter the tokenizer would read wrongly, so that its body would pass for commands
const ODD_HEREDOC = /(?<!<)<<(?!<)-?[ \t]*(?:''|""|\\?[\w.-]+['"\\$`]|(['"])[\w.-]*(?!\1)[^\w.-]|(['"])[\w.-]+\2[\w'"\\$.-])/;

// The parts of a command between its top-level separators. A part that holds a construct is unknown as a whole.
function splitParts(tokens) {
    const parts = [];
    const open = []; // the closers still awaited
    let part = { sep: "", tokens: [], isUnknown: false };
    let canStart = true; // a command can start here, so a keyword is one
    let naming = 0; // after "function": the name, then the body
    let isStray = false; // a closer that nothing opened
    const close = () => {
        if (part.tokens.length > 0)
            parts.push(part);
    };
    for (const token of tokens) {
        const { op, word } = token;
        if (open.length === 0 && SEPARATORS.has(op)) {
            // A line break after "&&", "||" or "|" doesn't end what they join, and after "&" it says nothing new.
            const isJoined = part.tokens.length === 0 && (op === "\n" || op === ";") && /^(?:&&?|\|\|?|\|&)$/.test(part.sep);
            if (!isJoined) {
                close();
                part = { sep: op, tokens: [], isUnknown: false };
            }
            canStart = true;
            continue;
        }
        part.tokens.push(token);
        if (op === "(") {
            open.push(")");
            part.isUnknown = canStart = true;
        }
        else if (op === ")") {
            // A "case" pattern closes a ")" that nothing opened.
            if (open.at(-1) === ")")
                open.pop();
            else
                isStray ||= open.at(-1) !== "esac";
            part.isUnknown = canStart = true;
        }
        else if (op !== undefined) {
            canStart = SEPARATORS.has(op);
            part.isUnknown ||= op === "<<" || op === "<<-";
        }
        else if (naming > 0)
            canStart = --naming === 0;
        else if (!token.quoted && (canStart || word === "]]") && word === open.at(-1)) {
            open.pop();
            canStart = false;
        }
        else if (!token.quoted && canStart && open.at(-1) !== "]]") {
            isStray ||= CLOSERS.has(word) || (open.length === 0 && INNER.has(word));
            if (OPENERS.has(word)) {
                open.push(OPENERS.get(word));
                part.isUnknown = true;
            }
            if (word === "function" || word === "coproc") {
                part.isUnknown = true;
                naming = 1;
            }
            canStart = LEADERS.has(word);
        }
        else
            canStart = false;
    }
    close();
    // Bash runs nothing of a text whose constructs don't pair up.
    return open.length > 0 || isStray ? null : parts;
}

// A part's words without its output redirects, settings and "timeout N"; null for anything else.
function simpleWords(tokens) {
    const words = [];
    for (let at = 0; at < tokens.length; at++) {
        const { op } = tokens[at];
        if (op === undefined)
            words.push(tokens[at]);
        else if (!REDIRECTS.has(op) || tokens[++at]?.word === undefined)
            return null;
    }
    let hasOptionSetting = false;
    let hasQuotedSetting = false;
    let hasSubstitution = false;
    let settings = 0;
    while (settings < words.length && SETTING.test(words[settings].word)) {
        const { word, quoted, dynamic } = words[settings++];
        hasQuotedSetting ||= quoted;
        // Something the shell expands and no "$" left to show: it ran a command of its own.
        hasSubstitution ||= dynamic && (word.includes(RAN_INSIDE) || !word.includes("$"));
        hasOptionSetting ||= !PLAIN_VARIABLE.test(word);
    }
    const rest = words.slice(settings);
    if (isPlain(rest[0]) && rest[0].word === "timeout" && /^\d+[smhd]?$/.test(rest[1]?.word))
        rest.splice(0, 2);
    return { words: rest, hasOptionSetting, hasQuotedSetting, isAssignment: settings > 0 && rest.length === 0 && !hasSubstitution };
}

// git commands that here only list or only say what they would do. words: those after the command.
const onlyLooks = (key, words) => (key === "stash" && ["list", "show"].includes(words[0]?.word))
    || ((key === "add" || key === "clean") && words.some((w, i) => (w.word === "--dry-run" || /^-[A-Za-z]*n[A-Za-z]*$/.test(w.word))
        && !words.slice(0, i).some((before) => before.word === "--")));

// What one simple command did, or null.
function describe({ words, hasOptionSetting, hasQuotedSetting }) {
    // The whole word may have been quoted: 'A=b' npm test runs no test.
    const entry = !hasQuotedSetting && isPlain(words[0]) ? PROGRAM_ROWS.get(words[0].word) : undefined;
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
    while (name === "make" && JOBS.test(args[0]?.word))
        args.shift();
    const [first, second] = args;
    let key;
    let used = 1;
    if (first === undefined)
        key = "";
    else if (isPlain(first) && isPlain(second) && rows.has(`${first.word} ${second.word}`)) {
        key = `${first.word} ${second.word}`;
        used = 2;
    }
    else if (isPlain(first) && first.word !== "" && rows.has(first.word))
        key = first.word;
    else if (rows.has(SCRIPT) && !first.dynamic && (first.word === "-e"
        // "node -c" and "ruby -c" only check the syntax.
        || (first.word === "-c" && name !== "node" && name !== "ruby") || !first.word.startsWith("-")))
        key = SCRIPT;
    // These change or run things while they search or switch.
    if ((name === "find" && args.some((a) => /^-(?:delete|exec|execdir|ok|okdir|fls|fprint0?|fprintf)$/.test(a.word)))
        || (name === "fd" && args.some((a) => /^(?:-[A-Za-z]*[xX]|--exec)/.test(a.word)))
        || (key === "checkout" && args.some((a) => a.word === "--"))
        || (name === "git" && onlyLooks(key, args.slice(1)))
        // Without a folder cmake only says how it is used.
        || (name === "cmake" && key === "--build" && (args[1]?.word ?? "-").startsWith("-"))
        || (["merge", "rebase", "cherry-pick"].includes(key) && args.some((a) => a.word === "--abort" || a.word === "--quit")))
        return null;
    const isAllowed = isRun ? AFTER_RUN.has(key) : !(name === "npm" && NOT_WITHOUT_RUN.has(key));
    const isAny = !(rows.has(key) && isAllowed);
    // The any row is not for a lone -h or -V.
    if (isAny && (!rows.has(ANY) || (args.length === 1 && (first.word === "-h" || first.word === "-V"))))
        return null;
    const { words: command, known } = rows.get(isAny ? ANY : key);
    const rest = isAny ? args : args.slice(used);
    if (known ? hasOptionSetting || !isKnown(known, rest) : !isAny && rest.some((a) => a.word === "-h" || a.word === "-V"))
        return null;
    return { command, program: name };
}

// Never a description of their own when another part has one
const HELPERS = new Set(["cd", "echo", "printf", "export", "set", "true", "sleep"]);
// What a part before "&&" can be without the next one depending on it
const SURE = new Set(["cd", "export", "set", "true"]);
const FILTERS = new Set(["head", "tail", "grep", "sort", "wc", "sed", "awk", "cut", "tr", "uniq", "jq", "cat", "less", "xargs"]);
const LEAVES = new Set(["exit", "return", "exec"]);
// The words that say nothing changed: all a part may say when an "exit" that may not have run stands before it.
const LOOKS = new Set(["Checked changes", "Searched text", "Searched for files", "Listed files", "Read a file", "Worked on text",
    "Compared files", "Printed text", "Waited"]);
// Claude Code reports no error when one of these ends a command with exit code 1, whatever failed before it.
const QUIET = new Set(["grep", "rg", "find", "diff", "test", "["]);

// Does a helper do more than help: run a command of its own, or write a file?
function doesMore(tokens) {
    return tokens.some(({ op, word, dynamic }, i) => {
        if (op === undefined)
            return dynamic && word.includes(RAN_INSIDE);
        const target = tokens[i + 1]?.word;
        return REDIRECTS.has(op) && target !== "/dev/null" && !(op === ">&" && /^(?:\d+|-)$/.test(target));
    })
        // sed's "w" writes a file from inside the script.
        || (tokens[0]?.word === "sed" && tokens.some((t) => /(?:^|[;{}/,$0-9 ])[gpiIeM]*w[ \t]+\S/.test(t.word)));
}

function isFilter([first, ...args]) {
    if (first?.word === "sed")
        return args.some((a) => a.word === "-n");
    // xargs runs what it is given: a filter or printing is nothing of note.
    if (first?.word === "xargs") {
        const run = args.find(({ word }) => !/^(?:-.*|\d+|\{\})$/.test(word))?.word;
        return run === undefined || run === "echo" || (FILTERS.has(run) && run !== "sed");
    }
    return FILTERS.has(first?.word);
}

// The command's tokens, or null when a quote, a group or a heredoc in it is never closed.
function read(text) {
    const marked = text.replace(/(?<!\\)(?=\$\((?!\()|`)/g, RAN_INSIDE)
        // "((" would be stepped over unseen, and a lone "\r" is no space to the shell.
        .replace(/\((?=\()/g, "( ").replace(/\r(?!\n)/g, "\u0001");
    // A word on a line of its own at the end: whatever is left open takes it in.
    const tokens = tokenize(`${marked}\n\u0002`);
    const end = tokens.pop();
    return end?.word === "\u0002" && !end.quoted && !end.dynamic ? tokens : null;
}

// Gives a function: for a command that failed or not, every part with what it did, whether it is a helper, and whether
// it surely ran.
function readParts(tokens) {
    let hasLeft = false; // an "exit" or "return" may have ended the command before this part
    let isGone = false; // one that surely ran did
    let isStrict = false; // "set -e" stands before
    let isRisky = false; // after it, a line that failed may have ended the command
    let list = 0; // parts joined by "&&", "||" and "|" share one
    let isAfterOr = false;
    let isGuarded = false; // runs only if an earlier part did well
    let isDepending = false; // some earlier part of the list can fail
    let lastName = "";
    const orAt = new Map(); // the last part of each list that follows "||"
    const background = new Set();
    const split = splitParts(tokens);
    if (!split)
        return null;
    const parts = split.map(({ sep, tokens: own, isUnknown }, at) => {
        const starts = sep === "&" || sep === ";" || sep === "\n" || sep === ";;";
        if (sep === "&")
            background.add(list);
        if (starts) {
            list++;
            isAfterOr = isGuarded = isDepending = false;
        }
        else if (sep === "||") {
            isAfterOr = true;
            orAt.set(list, at);
        }
        else if (sep !== "|" && sep !== "|&" && sep !== "")
            isGuarded ||= isDepending;
        const simple = isUnknown ? null : simpleWords(own);
        const first = simple && isPlain(simple.words[0]) ? simple.words[0].word : "";
        const isPiped = sep === "|" || sep === "|&";
        const part = {
            at, sep, list, isPiped, isAfterOr, isGuarded,
            isHelper: simple !== null && (HELPERS.has(first) || simple.isAssignment || (isPiped && isFilter(simple.words))),
            did: simple && describe(simple),
            hasLeft, isGone, isRisky,
        };
        part.isMore = part.isHelper && doesMore(own);
        // "[" looks like a pattern to the tokenizer, so it is not plain.
        lastName = first || (simple?.words[0]?.word === "[" ? "[" : "");
        const canFail = !(simple && (SURE.has(first) || simple.isAssignment));
        isDepending ||= canFail;
        isRisky ||= isStrict && canFail;
        // "exec" with nothing but redirects leaves the shell running.
        const leaves = simple ? LEAVES.has(first) && !(first === "exec" && simple.words.length === 1)
            : own.some((t) => !t.quoted && LEAVES.has(t.word));
        hasLeft ||= leaves;
        isGone ||= leaves && simple !== null && !isAfterOr && !isGuarded;
        isStrict ||= first === "set" && simple.words.some((a) => /^(?:-[A-Za-z]*e[A-Za-z]*|errexit)$/.test(a.word));
        return part;
    });
    // "&" comes after the list it sends to the background.
    const last = parts.at(-1);
    const lastToken = tokens.findLast((t) => t.op !== "\n");
    if (last && lastToken?.op === "&")
        background.add(last.list);
    const lastOther = parts.findLastIndex((p) => p.sep !== "&&"); // only "&&" follows from here on
    const isQuiet = QUIET.has(lastName);
    return (hasFailed) => {
        const isDoubted = hasFailed || isQuiet; // an earlier part may have failed
        return parts.map((part) => ({
            ...part,
            isSure: !part.hasLeft && !part.isAfterOr && !background.has(part.list) && !(isDoubted && part.isRisky)
                && (!part.isGuarded || (!isDoubted && part.list === last.list && !(orAt.get(part.list) > part.at))),
            // Worked for sure: the command did, and only "&&" follows. A quiet end hides a failure before it.
            isDone: !hasFailed && !(isQuiet && part !== last) && part.at >= lastOther,
        }));
    };
}

// The top-level parts; null when constructs don't pair up, undefined when the text can't be read.
function partsOf(text) {
    const tokens = ODD_HEREDOC.test(text) ? null : read(text);
    return tokens ? splitParts(tokens) : undefined;
}

const NONE = { command: NO_MATCH, program: null };

// Reads a command once, and gives a function: hasFailed -> its words. hasFailed: the call ended in an error, so what
// came after "&&" may never have run.
function wordsOf(text) {
    const tokens = typeof text !== "string" || text.length > MAX_COMMAND || ODD_HEREDOC.test(text) ? null : read(text);
    const partsFor = tokens && readParts(tokens);
    return (hasFailed) => partsFor ? wordsFor(partsFor(hasFailed)) : { ...NONE };
}

const commandOf = (text, hasFailed = false) => wordsOf(text)(hasFailed);
// The words for a command that worked, and for one that failed or whose end nobody knows.
const bothOf = (text) => [false, true].map(wordsOf(text));

function wordsFor(parts) {
    // A pipe is described by its first part.
    const told = parts.filter((p) => !p.isPiped && p.did && !p.isGone
        && (p.hasLeft ? LOOKS.has(p.did.command) : p.isSure || !CLAIMS.has(p.did.command)));
    const own = told.filter((p) => !p.isHelper);
    let best;
    for (const part of own.length > 0 ? own : told) {
        if (!best || rankOf(part.did.command) < rankOf(best.did.command))
            best = part;
    }
    if (!best)
        return { ...NONE };
    const { command, program } = best.did;
    const hasMore = parts.some((p) => p.isMore || (p !== best && !p.isHelper && p.did?.command !== command));
    const words = best.isDone ? command : DONE.get(command) ?? command;
    return { command: hasMore ? words + MORE : words, program };
}

module.exports = { commandOf, bothOf, partsOf, splitParts, ODD_HEREDOC, COMMANDS, PROGRAMS, NO_MATCH, NOT_RUN };
