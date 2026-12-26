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

const PROGRAMS = new Set(PROGRAM_ROWS.keys());
const COMMANDS = new Set([NO_MATCH, ...[...PROGRAM_ROWS.values()].flatMap((entry) => [...entry.rows.values()].map((row) => row.words))]);

const isPlain = (token) => token !== undefined && !token.quoted && !token.dynamic;
// Any other variable can make a claiming command only list or skip, as PYTEST_ADDOPTS and PIP_DRY_RUN do.
const PLAIN_VARIABLE = /^(?:CI|NODE_ENV|FORCE_COLOR|NO_COLOR)=/;
// "((" starts arithmetic, which the tokenizer steps over; a lone "\r" is not a space to the shell.
const UNREADABLE = /(?:^|[ \t\n;&|<>])\(\(|\r(?!\n)/;

// Not a regular expression: one for trailing newlines is quadratic.
function withoutLastNewlines(text) {
    let end = text.length;
    while (text[end - 1] === "\n")
        end -= text[end - 2] === "\r" ? 2 : 1;
    return text.slice(0, end);
}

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
        else if (word.startsWith("-") || (dynamic && (word === "" || word.startsWith("$"))) || !isArgument(word, before))
            return false;
        else
            before.push(word);
    }
    return true;
}

// The words of one simple command, without its cd, output redirects and settings; null for anything else.
function simpleWords(text) {
    const trimmed = withoutLastNewlines(text);
    if (UNREADABLE.test(trimmed))
        return null;
    const tokens = tokenize(trimmed);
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
    let hasOptionSetting = false;
    while (words.length > 0 && SETTING.test(words[0].word)) {
        const { word, quoted } = words.shift();
        // The whole word may have been quoted: 'A=b' npm test runs no test.
        if (quoted)
            return null;
        hasOptionSetting ||= !PLAIN_VARIABLE.test(word);
    }
    return { words, hasOptionSetting };
}

function lookUp(text) {
    if (typeof text !== "string" || text.length > MAX_COMMAND)
        return null;
    const { words, hasOptionSetting } = simpleWords(text) ?? {};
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

const commandOf = (text) => lookUp(text) ?? { command: NO_MATCH, program: null };

module.exports = { commandOf, COMMANDS, PROGRAMS };
